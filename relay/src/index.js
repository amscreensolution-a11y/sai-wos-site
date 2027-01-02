/* SAI Workshop OS — ⚡ BACKUP LINE (Cloudflare Worker + one Durable Object per shop)
   A second live-sync path next to Google's cloud, and a full copy of the shop's records.
   Every phone sends each change here too and gets everyone else's changes from here at once (WebSocket).
   When Google's cloud refuses (daily limit) or is down, the shop keeps working through this line.
   - docs: the newest copy of every record, kept for good (seq = order of arrival; old records copied in from the
           owner's phone get seq below 0, so phones already running never receive them again)
   - ph:   photos (a phone asks for one when it needs it); the oldest are dropped only when the store nears PH_CAP
   - nums: the shop's bill / repair number counter while Google cannot give numbers
   - pres: who is online / last seen
   Free plan limits watched here: 100,000 rows written a day (writes are kept few; old-data copying stops at
   SEED_CAP a day) and 5 GB stored (photos trimmed first). */
import { DurableObject } from 'cloudflare:workers';

const COLS = new Set(['jobs', 'sale', 'prod', 'party', 'pay', 'msg', 'items', 'subs', 'reg', 'stock', 'rpl', 'cust', '_meta', 'ph', 'th']);
const TH_MAX = 30000;   /* a photo's small preview (about 4 KB; never more than 30 KB) */
const PRES_DAYS = 60, DAY = 864e5, SHEET_EVERY = 30000, SHEET_V = '2', PH_BATCH = 40;
const PH_CAP = 3.8e9, SEED_CAP = 30000, DAY_SOFT = 70000;          /* bytes kept before old photos go; seed rows a day; stop seeding above this many rows today */
const PST = { WAITING: 'REQUESTED', RECEIVED: 'GIVEN', INSTALLED: 'FITTED', FITTED: 'FITTED', RETURN_REQ: 'RETURN ASKED', RETURNED: 'RETURNED', REJECTED: 'REJECTED', CANCELLED: 'CANCELLED' };
const SHC = "c IN ('jobs','sale','items','rpl')";
const READY = "SELECT k,c,id,t FROM pq WHERE k LIKE 'in-%' OR k LIKE 'u-%' OR EXISTS (SELECT 1 FROM ph WHERE ph.id=pq.k) ORDER BY t";
const mo = ts => new Date((+ts || Date.now()) + 19800000).toISOString().slice(0, 7);     /* month in India time, e.g. 2026-12 */
const utcDay = () => new Date().toISOString().slice(0, 10);
const ST = { NEW: 'WAITING', ASSIGNED: 'ACCEPTED', REPAIR: 'IN REPAIR', PARTS: 'WAITING PARTS', DONE: 'AT COUNTER', READY: 'READY', DELIVERED: 'DELIVERED' };
const H = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Cache-Control': 'no-store' };
const J = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { ...H, 'content-type': 'application/json' } });
const okCid = c => typeof c === 'string' && /^[A-Za-z0-9_-]{2,40}$/.test(c);
const okKind = k => typeof k === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(k);
const str = (v, n) => (v === undefined || v === null) ? '' : String(v).slice(0, n || 80);
async function sha(s) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: H });
    if (u.pathname === '/' || u.pathname === '/health') return J({ ok: 1, app: 'sai-backup-line', v: 2 });
    if ((u.pathname === '/shp' && req.method === 'POST') || u.pathname === '/export') {   /* body / answer can be large: passed through unread */
      const c = u.searchParams.get('cid'); if (!okCid(c)) return J({ err: 'bad cid' }, 400);
      return env.RELAY.get(env.RELAY.idFromName(c)).fetch(req);
    }
    let cid = u.searchParams.get('cid'), body = null;
    if (req.method === 'POST') { try { body = await req.json(); } catch (e) { return J({ err: 'bad json' }, 400); } cid = body && body.cid; }
    if (!okCid(cid)) return J({ err: 'bad cid' }, 400);
    const stub = env.RELAY.get(env.RELAY.idFromName(cid));
    if (u.pathname === '/ws') {
      if ((req.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return J({ err: 'websocket only' }, 426);
      return stub.fetch(req);
    }
    if ((u.pathname === '/ph' || u.pathname === '/st') && body) return stub.fetch(new Request('https://do' + u.pathname, { method: 'POST', body: JSON.stringify(body) }));
    if (u.pathname === '/dev' && body) return stub.fetch(new Request('https://do/dev', { method: 'POST', body: JSON.stringify(Object.assign(body, { ip: req.headers.get('CF-Connecting-IP') || '' })) }));
    if (u.pathname === '/kick' && body) return stub.fetch(new Request('https://do/kick', { method: 'POST', body: JSON.stringify({ cid }) }));   /* wakes the sheet feed; needs no key, sends nothing back */
    return J({ err: 'not found' }, 404);
  }
};

export class Relay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.env = env; this.sql = ctx.storage.sql; this.N = null; this.keyH = undefined; this.alarmOk = 0; this.pw = {};
    this.sql.exec('CREATE TABLE IF NOT EXISTS docs(c TEXT NOT NULL, id TEXT NOT NULL, d TEXT NOT NULL, uid TEXT, dev TEXT, t INTEGER, seq INTEGER, PRIMARY KEY(c,id))');
    this.sql.exec('CREATE INDEX IF NOT EXISTS docs_seq ON docs(seq)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS ph(id TEXT PRIMARY KEY, d TEXT NOT NULL, t INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS nums(k TEXT PRIMARY KEY, n INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS pres(dev TEXT PRIMARY KEY, j TEXT, t INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS sq(c TEXT NOT NULL, id TEXT NOT NULL, t INTEGER, PRIMARY KEY(c,id))');            /* records to send to the sheet again (their main picture came late) */
    this.sql.exec('CREATE TABLE IF NOT EXISTS phref(ph TEXT NOT NULL, c TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(ph,c,id))'); /* records waiting for their main picture */
    this.sql.exec('CREATE TABLE IF NOT EXISTS pq(k TEXT PRIMARY KEY, c TEXT NOT NULL, id TEXT NOT NULL, t INTEGER)');           /* photos waiting for their picture */
    this.sql.exec('CREATE TABLE IF NOT EXISTS psent(k TEXT PRIMARY KEY)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS devq(dev TEXT PRIMARY KEY, j TEXT, st TEXT, h TEXT, rk TEXT, t INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS th(id TEXT PRIMARY KEY, d TEXT NOT NULL, t INTEGER)');                                                     /* photos the sheet already has */
    const m = this.one('SELECT MAX(seq) AS m FROM docs'), s = this.kv('seq'), n = this.one('SELECT MIN(seq) AS n FROM docs');
    this.seq = Math.max((m && m.m) || 0, +s || 0); this.low = Math.min((n && n.n) || 0, 0);
    const wd = this.kv('wd') || ''; this.wDay = wd.slice(0, 10); this.wn = this.wDay === utcDay() ? (+wd.slice(11) || 0) : 0; this.wSaved = this.wn;
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}')); } catch (e) {}
  }
  one(q, ...a) { const r = this.sql.exec(q, ...a).toArray(); return r.length ? r[0] : null; }
  /* every write goes through here, so the line knows how many rows it wrote today (free plan: 100,000) */
  w(q, ...a) {
    const c = this.sql.exec(q, ...a); let n = 0; try { n = c.rowsWritten || 0; } catch (e) {}
    const d = utcDay(); if (d !== this.wDay) { this.wDay = d; this.wn = 0; this.wSaved = 0; }
    this.wn += n; if (this.wn - this.wSaved >= 400) { this.wSaved = this.wn; this.sql.exec('INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)', 'wd', d + ' ' + this.wn); }
    return n;
  }
  today() { if (utcDay() !== this.wDay) { this.wDay = utcDay(); this.wn = 0; this.wSaved = 0; } return this.wn; }
  kv(k, v) { if (v === undefined) { const r = this.one('SELECT v FROM kv WHERE k=?', k); return r ? r.v : null; } this.w('INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)', k, String(v)); }
  att(ws) { try { return ws.deserializeAttachment() || {}; } catch (e) { return {}; } }
  live() { return this.ctx.getWebSockets().filter(w => this.att(w).a); }
  send(ws, o) { try { ws.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch (e) {} }
  bcast(o, except) { const s = typeof o === 'string' ? o : JSON.stringify(o); for (const w of this.live()) if (w !== except) this.send(w, s); }
  envKey(cid) { try { const K = this.env.KEYS ? JSON.parse(this.env.KEYS) : null; return !!(K && cid && K[cid]); } catch (e) { return false; } }
  async auth(k, cid) {
    if (typeof k !== 'string' || k.length < 16 || k.length > 200) return false;
    const h = await sha('sai-rl:' + k);
    try { const K = this.env.KEYS ? JSON.parse(this.env.KEYS) : null; if (K && cid && K[cid]) return K[cid] === h; } catch (e) {}
    if (this.keyH === undefined) this.keyH = this.kv('key');
    if (!this.keyH) { this.kv('key', h); if (cid) this.kv('cid', cid); this.keyH = h; return true; }
    return this.keyH === h;
  }
  /* the nightly backup's own key: BKEYS holds it, or only its fingerprint ("sha256:<hex>") so the key itself is kept nowhere but GitHub */
  /* …or the backup job's own GitHub token (made fresh for every run): it must open the shop's private repository (GHREPO) */
  async ghOk(tok, cid) {
    let R = null; try { R = this.env.GHREPO ? JSON.parse(this.env.GHREPO) : null; } catch (e) {}
    const repo = R && cid ? String(R[cid] || '') : ''; if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || typeof tok !== 'string' || tok.length < 20 || tok.length > 400) return false;
    const h = await sha('gh:' + tok); this._gh = this._gh || {}; if (this._gh[h] > Date.now()) return true;
    try {
      const r = await fetch((this.env.GH_API || 'https://api.github.com') + '/repos/' + repo, { headers: { Authorization: 'Bearer ' + tok, 'User-Agent': 'sai-backup-line', Accept: 'application/vnd.github+json' } });
      if (!r.ok) return false; const j = await r.json();
      if (String(j.full_name || '').toLowerCase() !== repo.toLowerCase()) return false;
      this._gh[h] = Date.now() + 36e5; return true;
    } catch (e) { return false; }
  }
  async bkeyOk(k, cid) {
    try { const B = this.env.BKEYS ? JSON.parse(this.env.BKEYS) : null, v = B && cid ? B[cid] : null;
      if (typeof v !== 'string' || typeof k !== 'string' || k.length < 24 || k.length > 200) return false;
      return v.indexOf('sha256:') === 0 ? (await sha(k)) === v.slice(7) : v === k; } catch (e) { return false; } }
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/ws') {
      const pair = new WebSocketPair(); this.ctx.acceptWebSocket(pair[1]); pair[1].serializeAttachment({ a: 0 });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (u.pathname === '/export') return this.exportDocs(u, req);
    if (u.pathname === '/shp') {
      let s = {}; try { s = await req.json(); } catch (e) { return J({ err: 'bad json' }, 400); }
      const cid = u.searchParams.get('cid');
      if (!(await this.auth(s.k, cid)) && !(await this.ghOk(req.headers.get('x-gh'), cid))) return J({ err: 'key' }, 403);   /* a phone, or the nightly backup job */
      if (okCid(cid) && !this.kv('cid')) this.kv('cid', cid);
      if (s.probe) return J(this.probe(s));
      return J(await this.sheetPush(s));
    }
    let b = {}; try { b = await req.json(); } catch (e) {}
    if (u.pathname === '/kick') { if (okCid(b.cid) && !this.kv('cid')) this.kv('cid', b.cid); if (this.sheetUrl()) await this.sheetKick(); return J({ ok: 1 }); }
    if (u.pathname === '/dev') return this.devHttp(b);
    if (!(await this.auth(b.k, b.cid))) return J({ err: 'key' }, 403);
    if (u.pathname === '/ph') { const r = this.one('SELECT d FROM ph WHERE id=?', str(b.id, 120)); return r ? new Response(r.d, { headers: { ...H, 'content-type': 'application/json' } }) : J({ err: 'none' }, 404); }
    if (u.pathname === '/st') {
      const d = this.one('SELECT COUNT(*) AS n FROM docs'), o = this.one('SELECT COUNT(*) AS n FROM docs WHERE seq<0'), p = this.one('SELECT COUNT(*) AS n FROM ph'), tn = this.one('SELECT COUNT(*) AS n FROM th');
      const q = this.one('SELECT COUNT(*) AS n FROM sq'), pw = this.one('SELECT COUNT(*) AS n FROM pq'), f = +this.kv('shSeq') || 0;
      const lag = this.one('SELECT COUNT(*) AS n FROM docs WHERE seq>? AND ' + SHC, f);
      let size = 0; try { size = this.sql.databaseSize; } catch (e) {}
      return J({ ok: 1, seq: this.seq, docs: d ? d.n : 0, old: o ? o.n : 0, ph: p ? p.n : 0, th: tn ? tn.n : 0, bytes: size, rowsToday: this.today(), online: this.live().length, now: Date.now(), low: this.low, seedDone: +this.kv('seedDone') || 0, seedToday: this.kv('seedDay') === utcDay() ? +this.kv('seedN') || 0 : 0,
        sheet: { on: !!this.sheetUrl(), waiting: (q ? q.n : 0) + (lag ? lag.n : 0), photos: pw ? pw.n : 0, last: +(this._shOk || this.kv('sheetOk')) || 0, err: this.kv('sheetErr') || '' } });
    }
    return J({ err: 'not found' }, 404);
  }
  async webSocketMessage(ws, raw) {
    let m; try { m = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    const a = this.att(ws);
    if (m.t === 'hi') {
      if (!(await this.auth(m.k, m.cid))) {
        if (typeof m.old === 'string' && m.old !== m.k && typeof m.k === 'string' && m.k.length >= 16 && (await this.auth(m.old, m.cid)) && !this.envKey(m.cid)) { this.keyH = await sha('sai-rl:' + m.k); this.kv('key', this.keyH); }
        else { this.send(ws, { t: 'bad' }); try { ws.close(4003, 'key'); } catch (e) {} return; }
      }
      if (okCid(m.cid) && !this.kv('cid')) this.kv('cid', m.cid);
      const p = this.presIn(m.p, 'on'); p.on = Date.now();
      a.a = 1; a.dev = p.dev; a.p = p; a.cols = Array.isArray(m.cols) ? m.cols.filter(c => COLS.has(c)).slice(0, 20) : null; ws.serializeAttachment(a);
      this.presSave(p, 1);
      const tt = this.one('SELECT MAX(rowid) AS m FROM th');
      this.send(ws, { t: 'hello', seq: this.seq, low: this.low, thTop: (tt && tt.m) || 0, now: Date.now(), nums: this.nums(), fresh: this.seq === 0 });
      this.send(ws, { t: 'who', L: this.who(), now: Date.now() });
      this.send(ws, { t: 'devq', L: this.devList() });
      if (m.nt) this.send(ws, { t: 'ntl', now: Date.now(), L: this.ntGet().filter(x => x.at > (+m.nt || 0)), K: this.ntK(), W: this.ntW() });
      this.backlog(ws, a, +m.cur || 0, +m.since || 0, !!m.full);
      this.bcast({ t: 'pr', p }, ws);
      this.alarm0();
      if (this.sheetUrl() && (this.kv('sheetFor') !== this.sheetUrl() || this.kv('sheetV') !== SHEET_V || this.sheetMore())) this.sheetKick();
      return;
    }
    if (m.t === 'hl') return this.ntHello(ws, a, m);
    if (a.l) { if (m.t === 'ntk') this.ntAck(a, m); return; }
    if (!a.a) return;
    try {
      if (m.t === 'ntf') return this.ntIn(ws, a, m);
      if (m.t === 'ntk') return this.ntAck(a, m);
      if (m.t === 'put') return this.put(ws, a, m);
      if (m.t === 'more') return this.backlog(ws, a, +m.cur || 0, 0, !!m.full, +m.to || 0);
      if (m.t === 'res') return this.res(ws, m);
      if (m.t === 'devok') return this.devOk(ws, m);
      if (m.t === 'thm') return this.thPage(ws, +m.rid || 0);
      if (m.t === 'lease') return this.lease(ws, a, m);
      if (m.t === 'chk') return this.chk(ws, a, m);
      if (m.t === 'get') return this.getDocs(ws, a, m);
      if (m.t === 'cc') {                                                            /* the company code and open staff invites, each locked with its own code */
        const L = (Array.isArray(m.L) ? m.L : []).slice(0, 40).filter(x => x && /^[0-9a-f]{64}$/.test(x.h) && typeof x.enc === 'string' && x.enc.length <= 600 && typeof x.iv === 'string' && x.iv.length <= 40)
          .map(x => ({ h: x.h, enc: x.enc, iv: x.iv, exp: +x.exp || 0 }));
        let U = []; try { U = JSON.parse(this.kv('ccU') || '[]'); } catch (e) {}       /* invites already used here stay used */
        this.kv('ccL', JSON.stringify(L.filter(x => U.indexOf(x.h) < 0))); return;
      }
      if (m.t === 'jc' || m.t === 'jo') { if (typeof m.h === 'string' && m.h.length <= 64 && typeof m.enc === 'string' && m.enc.length <= 600 && typeof m.iv === 'string' && m.iv.length <= 40) this.kv(m.t, JSON.stringify({ h: m.h, enc: m.enc, iv: m.iv, t: Date.now() })); return; }
      if (m.t === 'blk') { if (okKind(m.kind)) this.numUp(m.kind, +m.n || 0, ws); return; }
      if (m.t === 'st') { const p = this.presIn(m.p, (m.p && m.p.st) || 'on'); p.on = (a.p && a.p.on) || Date.now(); a.p = p; a.dev = p.dev; ws.serializeAttachment(a); this.presSave(p, 0); this.bcast({ t: 'pr', p }, ws); return; }
      if (m.t === 'drop') { const c = str(m.c, 20), id = str(m.id, 120), r = this.one('SELECT uid FROM docs WHERE c=? AND id=?', c, id); if (r && r.uid && r.uid === m.uid) { this.w('DELETE FROM docs WHERE c=? AND id=?', c, id); this.bcast({ t: 'drop', c, id, uid: m.uid }, ws); } return; }
    } catch (e) { this.send(ws, { t: 'err', m: str(e && e.message, 200), tag: m.tag, c: m.c, id: m.id }); }
  }
  /* ---------- shop alerts (a new phone came in …): straight to every open app and every phone's background page.
     The last 6 hours are kept (40 at most, the newest 8 with their photo) so a phone that was away still gets them.
     The line also makes the alert by itself from the changed repair, when the phone that made it did not send one. ---------- */
  ntGet() { let L = []; try { L = JSON.parse(this.kv('ntf') || '[]'); } catch (e) {} const t = Date.now() - 216e5; return L.filter(x => x && x.at > t); }
  ntK() { let K = {}; try { K = JSON.parse(this.kv('ntk') || '{}'); } catch (e) {} return K; }
  ntLs() { return this.ctx.getWebSockets().filter(w => this.att(w).l); }
  async ntHello(ws, a, m) {
    if (!(await this.auth(m.k, m.cid))) { this.send(ws, { t: 'bad' }); try { ws.close(4003, 'key'); } catch (e) {} return; }
    a.l = 1; a.a = 0; a.dev = str(m.dev, 40); a.lv = str(m.v, 10); a.bx = m.bx === undefined ? -1 : m.bx ? 1 : 0; ws.serializeAttachment(a);
    const same = this.ntLs().filter(w => w !== ws && this.att(w).dev === a.dev); while (same.length > 3) { try { same.shift().close(4000, 'newer'); } catch (e) {} }
    this.bcast({ t: 'ntw', W: this.ntW() });
    const s = +m.since || 0; this.send(ws, { t: 'ntl', now: Date.now(), L: this.ntGet().filter(x => x.at > s) });
  }
  /* which phones listen with the app closed: {device: {v: phone app, bx: battery limit lifted}} */
  ntW(not) { const W = {}; for (const w of this.ntLs()) { if (w === not) continue; const a = this.att(w); if (!a.dev) continue; const o = W[a.dev]; if (!o || (a.lv && !o.v)) W[a.dev] = { v: a.lv || '', bx: a.bx === undefined ? -1 : a.bx }; } return W; }
  /* what changed in a repair (same ids as the app makes, so one thing never rings twice) */
  ntEv(o, d) {
    const E = [], t = Date.now(); if (!d || d.del || !(+d.up > t - 9e5)) return E;
    const key = x => { let h = 0; x = String(x); for (let i = 0; i < x.length; i++) h = ((h << 5) - h + x.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
    const c = d.c || {}, tm = d.tm || {}, lg = Array.isArray(d.log) && d.log.length ? d.log[d.log.length - 1] : {};
    const mk = (id, k, x) => E.push(Object.assign({ id: id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 140), k, jid: str(d.id, 40), md: str(((c.brand || '') + ' ' + (c.model || '')).trim(), 60), cn: str(String(c.name || '').trim().split(/\s+/)[0], 30), by: str(lg && lg.by, 30) }, x || {}));
    if (!o) { if (+d.createdAt > t - 9e5) mk('in-' + d.id, 'in', { note: str(c.prob, 60) }); return E; }
    if (o.st !== d.st) { const k = { DONE: 'fix', DELIVERED: 'out' }[d.st]; if (k) mk('s-' + d.id + '-' + d.st + '-' + key(tm.finished || tm.ready || tm.delivered || ''), k); }
    const rb = d.rtn && d.rtn.back && d.rtn.back.ts; if (rb && !(o.rtn && o.rtn.back && o.rtn.back.ts === rb)) mk('rb-' + d.id + '-' + key(rb), 'back', { note: str(d.rtn.reason, 60) });
    const ok = {}, pk = p => (p.ts || 0) + '|' + (p.name || ''); (Array.isArray(o.parts) ? o.parts : []).forEach(p => { if (p && p.name) ok[pk(p)] = p.status; });
    (Array.isArray(d.parts) ? d.parts : []).forEach(p => { if (!p || !p.name) return; const os = ok[pk(p)], ns = p.status; if (os === ns) return;
      const k = os === undefined ? { WAITING: 'pask', RECEIVED: 'pgive' }[ns] : { RECEIVED: 'pgive', RETURN_REQ: 'pretq', RETURNED: 'pret' }[ns]; if (k) mk('p-' + d.id + '-' + key(pk(p)) + '-' + ns, k, { pt: str(p.name, 60), q: +p.qty || 1 }); });
    return E;
  }
  ntLater(dev, E) {
    setTimeout(() => { try {
      const nj = (this.doc('_meta', 'main') || {}).settings; const c = (nj && nj.nj) || {}; if (c.on === 0) return;
      const have = this.ntGet(); for (const e of E) { if (have.some(x => x.id === e.id)) continue;
        const g = { pretq: 'pask', pret: 'pgive', back: 'out' }[e.k] || e.k, D = {}; for (const v in (c.d || {})) { const x = c.d[v] && c.d[v][g]; if (x === 0 || x === 1) D[v] = x; }
        this.ntPut(null, dev, Object.assign({ dev, ts: Date.now(), d: D, vol: +c.vol || 100, tone: g === 'in' ? +c.tone || 0 : g === 'out' ? 4 : 3, srv: 1 }, e)); }
    } catch (x) {} }, 1800);
  }
  ntIn(ws, a, m) { this.ntPut(ws, a.dev, m.n); }
  ntPut(ws, dev, n) {
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id || n.id.length > 140) return;
    if (typeof n.im !== 'string' || n.im.length > 120000) delete n.im;
    if (JSON.stringify(n).length > 130000) return;
    const L = this.ntGet(), o = L.find(x => x.id === n.id); let up = 0;
    if (o) { if (o.im || o.ni || !n.im) { if (ws) this.send(ws, { t: 'nto', id: n.id }); return; } n.at = o.at; Object.assign(o, n); up = 1; }
    else { n.at = Math.max(Date.now(), (L.length ? L[L.length - 1].at : 0) + 1); L.push(n); }
    while (L.length > 40) L.shift();
    let im = 0; for (let i = L.length - 1; i >= 0; i--) if (L[i].im && ++im > 8) { delete L[i].im; L[i].ni = 1; }
    this.kv('ntf', JSON.stringify(L)); if (ws) this.send(ws, { t: 'nto', id: n.id });
    /* b: this phone's background page is listening · a: its app is connected (so only one of them rings) */
    const A = this.live(), B = this.ntLs(), da = {}, db = {}; A.forEach(w => { da[this.att(w).dev] = 1; }); B.forEach(w => { db[this.att(w).dev] = 1; });
    const js = JSON.stringify(n), mk = (x, y) => '{"t":"ntf","u":' + up + ',"a":' + x + ',"b":' + y + ',"n":' + js + '}';
    for (const w of A) if (w !== ws && !(n.srv && this.att(w).dev === dev)) this.send(w, mk(1, db[this.att(w).dev] ? 1 : 0));
    for (const w of B) { const d = this.att(w).dev; if (d !== dev) this.send(w, mk(da[d] ? 1 : 0, 1)); }
  }
  ntAck(a, m) {
    const id = str(m.id, 140), d = a.dev; if (!id || !d) return; const K = this.ntK(), o = K[id] || (K[id] = {}); if (o[d]) return;
    o[d] = Date.now(); const ks = Object.keys(K); while (ks.length > 30) delete K[ks.shift()];
    this.kv('ntk', JSON.stringify(K)); this.bcast({ t: 'ntk', id, dev: d, at: o[d] });
  }
  put(ws, a, m) {
    const c = str(m.c, 20), id = str(m.id, 120), d = m.d;
    if (!COLS.has(c) || !id || !d || typeof d !== 'object') return;
    const js = JSON.stringify(d), t = Date.now();
    if (js.length > 1900000) { this.send(ws, { t: 'ack', c, id, tag: m.tag, big: 1 }); return; }
    if (c === 'th') {
      const v = typeof d.d === 'string' ? d.d : '';
      if (v.indexOf('data:image') !== 0 || v.length > TH_MAX) { this.send(ws, { t: 'ack', c, id, tag: m.tag, big: 1 }); return; }
      this.w('INSERT INTO th(id,d,t) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET d=excluded.d, t=excluded.t', id, v, t);
      this.send(ws, { t: 'ack', c, id, tag: m.tag, st: t });
      this.bcast('{"t":"th","L":[{"id":' + JSON.stringify(id) + ',"d":' + JSON.stringify(v) + '}]}', ws); return;
    }
    if (c === 'ph') {
      this.w('INSERT INTO ph(id,d,t) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET d=excluded.d, t=excluded.t', id, js, t);
      this.send(ws, { t: 'ack', c, id, tag: m.tag, st: t }); this.sheetPic(id); return;
    }
    if ((c === 'jobs' || c === 'sale') && d.uid) {
      const r = this.one('SELECT uid,d FROM docs WHERE c=? AND id=?', c, id);
      if (r && r.uid && r.uid !== d.uid && !d.ncl) { this.send(ws, '{"t":"clash","c":' + JSON.stringify(c) + ',"id":' + JSON.stringify(id) + ',"tag":' + JSON.stringify(m.tag || '') + ',"d":' + r.d + '}'); return; }
    }
    if (c !== '_meta' && c !== 'cust') {                                          /* an old copy never replaces a newer one; the same copy again costs nothing */
      const o = this.one("SELECT d, seq, uid, json_extract(d,'$.up') AS up FROM docs WHERE c=? AND id=?", c, id), ou = o ? +o.up || 0 : 0, nu = +d.up || 0;
      if (o && ou > nu && !(d.ncl && d.uid && o.uid !== d.uid)) { this.send(ws, { t: 'ack', c, id, tag: m.tag, seq: o.seq, st: t, old: 1 }); this.send(ws, '{"t":"doc","c":' + JSON.stringify(c) + ',"id":' + JSON.stringify(id) + ',"seq":0,"d":' + o.d + '}'); return; }
      if (o && ou === nu && o.d.length === js.length && o.d === js) { this.send(ws, { t: 'ack', c, id, tag: m.tag, seq: o.seq, st: t }); return; }
    }
    let ev = []; if (c === 'jobs' && a.a) try { const q = this.one('SELECT d FROM docs WHERE c=? AND id=?', c, id); ev = this.ntEv(q ? JSON.parse(q.d) : null, d); } catch (e) {}
    const seq = ++this.seq;
    this.w('INSERT INTO docs(c,id,d,uid,dev,t,seq) VALUES(?,?,?,?,?,?,?) ON CONFLICT(c,id) DO UPDATE SET d=excluded.d, uid=excluded.uid, dev=excluded.dev, t=excluded.t, seq=excluded.seq', c, id, js, d.uid ? String(d.uid) : null, a.dev || '', t, seq);
    this.send(ws, { t: 'ack', c, id, tag: m.tag, seq, st: t });
    const s = '{"t":"doc","c":' + JSON.stringify(c) + ',"id":' + JSON.stringify(id) + ',"seq":' + seq + ',"ts":' + t + ',"d":' + js + '}';
    for (const w of this.live()) { if (w === ws) continue; const x = this.att(w); if (x.cols && x.cols.indexOf(c) < 0) continue; this.send(w, s); }
    this.numSeen(c, id, d, ws); if (ev.length) this.ntLater(a.dev, ev);
    if (c === 'jobs' || c === 'sale' || c === 'items' || c === 'rpl') this.sheetKick();
  }
  /* records a phone has not got yet: by arrival (cur = last seq it has); a new phone asks for everything (full);
     to = stop below this seq (a phone fetching only the old records it is missing) */
  backlog(ws, a, cur, since, full, to) {
    const bySeq = full || cur !== 0, from = full && !cur ? -1e15 : cur, top = bySeq && to > from ? to : 0;
    const rows = bySeq ? (top ? this.sql.exec('SELECT c,id,d,seq FROM docs WHERE seq>? AND seq<? ORDER BY seq LIMIT 400', from, top).toArray()
        : this.sql.exec('SELECT c,id,d,seq FROM docs WHERE seq>? ORDER BY seq LIMIT 400', from).toArray())
      : this.sql.exec('SELECT c,id,d,seq FROM docs WHERE t>? ORDER BY seq LIMIT 400', since || (Date.now() - 36 * 36e5)).toArray();
    const parts = []; let size = 0, last = cur, cut = false;
    for (const r of rows) {
      if (size > 600000) { cut = true; break; }
      last = r.seq;
      if (a.cols && a.cols.indexOf(r.c) < 0) continue;
      const p = '{"c":' + JSON.stringify(r.c) + ',"id":' + JSON.stringify(r.id) + ',"seq":' + r.seq + ',"d":' + r.d + '}';
      parts.push(p); size += p.length;
    }
    const more = cut || rows.length === 400;
    if (!rows.length) last = bySeq ? (top ? top - 1 : Math.max(from, this.seq)) : Math.max(cur, since ? this.seq : cur);
    this.send(ws, '{"t":"docs","more":' + more + ',"full":' + (full ? 1 : 0) + ',"to":' + (top || 0) + ',"seq":' + (last || 0) + ',"top":' + this.seq + ',"low":' + this.low + ',"L":[' + parts.join(',') + ']}');
  }
  /* ---------- a phone joining while Google cannot answer ----------
     the new phone asks here (no key: it has none yet); the owner's phone sees it live and taps ALLOW, which leaves the
     line's key for that phone only (it proves itself with a secret only it holds). Or the phone types the owner's one-time
     JOIN CODE / the owner PIN: the owner's phone left the key here locked with that code / PIN, so it is never stored open.
     Wrong codes and PINs are limited for the whole shop (and each caller), so guessing cannot work. */
  rate(k, max, win, peek) { this.rl = this.rl || {}; const t = Date.now(); let e = this.rl[k]; if (!e || t - e.t > win) e = this.rl[k] = { t, n: 0 }; if (e.n >= max) return false; if (!peek) e.n++; return true; }
  fails(k, max, add) {                                   /* wrong codes / PINs for the whole shop this hour, kept across restarts */
    const h = Math.floor(Date.now() / 36e5), v = String(this.kv(k) || '').split(' '), n = v[0] === String(h) ? +v[1] || 0 : 0;
    if (add) { this.kv(k, h + ' ' + (n + 1)); return n + 1 < max; } return n < max;
  }
  devInfo(p, dev, t) { p = p || {}; const o = { id: dev, req: t }; ['mdl', 'nm', 'ua', 'v'].forEach(k => { o[k] = str(p[k], 60); }); return o; }
  devList() {
    const L = []; for (const r of this.sql.exec('SELECT j,st,t FROM devq WHERE t>? ORDER BY t DESC LIMIT 40', Date.now() - 7 * DAY).toArray()) { try { const d = JSON.parse(r.j); d.st = r.st; d.u = r.t; L.push(d); } catch (e) {} }
    return L;
  }
  devSave(dev, p, st, h, rk) {
    this.w('INSERT OR REPLACE INTO devq(dev,j,st,h,rk,t) VALUES(?,?,?,?,?,?)', dev, JSON.stringify(p), st, h || null, rk || null, Date.now());
    this.bcast({ t: 'devreq', d: Object.assign({}, p, { st, u: Date.now() }) });
  }
  async devHttp(b) {
    const dev = str(b.dev, 60), op = String(b.op || ''), ip = str(b.ip, 60) || '?', t = Date.now();
    if (!/^[A-Za-z0-9_.:-]{3,60}$/.test(dev) || ['req', 'st', 'code', 'pin', 'cc'].indexOf(op) < 0) return J({ err: 'bad' }, 400);
    if (!this.rate(ip + '|' + op, op === 'st' ? 900 : 12, 36e5)) return J({ err: 'slow' }, 429);
    const row = this.one('SELECT j,st,h,rk FROM devq WHERE dev=?', dev), hOk = typeof b.h === 'string' && /^[0-9a-f]{64}$/.test(b.h);
    if (op === 'st') {
      if (!row || !row.h || typeof b.s !== 'string' || b.s.length < 16 || b.s.length > 100 || (await sha('dv:' + b.s)) !== row.h) return J({ ok: 1, st: 'NONE' });
      return J(row.st === 'ALLOWED' && row.rk ? { ok: 1, st: row.st, rk: row.rk } : { ok: 1, st: row.st });
    }
    if (!hOk) return J({ err: 'h' }, 400);
    if (row && row.h && row.h !== b.h) return J({ ok: 0, err: 'taken' });          /* another phone's id: left alone */
    if (op === 'req') {
      if (row && row.st !== 'PENDING') return J({ ok: 1, st: row.st });
      const n = this.one("SELECT COUNT(*) AS n FROM devq WHERE st='PENDING'"); if (!row && n && n.n >= 30) return J({ err: 'full' }, 429);
      this.devSave(dev, this.devInfo(b.p, dev, t), 'PENDING', b.h, null);
      return J({ ok: 1, st: 'PENDING' });
    }
    if (op === 'cc') {                                                             /* company code / staff invite: the phone sends the code's fingerprint */
      if (!this.fails('ccfail', 30, 0)) return J({ ok: 0, err: 'slow' }, 429);
      let L = []; try { L = JSON.parse(this.kv('ccL') || '[]'); } catch (e) {}
      const ch = String(b.ch || ''), h = /^[0-9a-f]{64}$/.test(ch) ? await sha('cc:' + (this.cidK() || str(b.cid, 40)) + ':' + ch) : '', d = L.find(x => x.h === h && (!x.exp || x.exp > t));
      if (!d) { this.fails('ccfail', 30, 1); return J({ ok: 0, err: L.length ? 'wrong' : 'none' }); }
      if (d.exp) { let U = []; try { U = JSON.parse(this.kv('ccU') || '[]'); } catch (e) {} this.kv('ccU', JSON.stringify(U.concat([d.h]).slice(-80))); this.kv('ccL', JSON.stringify(L.filter(x => x !== d))); }   /* an invite works once */
      const q = this.devInfo(b.p, dev, t); q.via = d.exp ? 'joincode' : 'companycode';
      this.devSave(dev, q, 'ALLOWED', b.h, null);
      return J({ ok: 1, st: 'ALLOWED', enc: d.enc, iv: d.iv, via: q.via });
    }
    const cid = this.cidK() || str(b.cid, 40), fk = op === 'code' ? 'jcfail' : 'jofail', max = op === 'code' ? 30 : 10;
    if (!this.fails(fk, max, 0)) return J({ ok: 0, err: 'slow' }, 429);
    let dep = null; try { dep = JSON.parse(this.kv(op === 'code' ? 'jc' : 'jo') || 'null'); } catch (e) {}
    let good = false;
    if (op === 'code') { const code = String(b.code || '').replace(/\D/g, ''); good = !!(dep && code.length === 6 && (await sha('jc:' + cid + ':' + code)) === dep.h); }
    else {
      const pin = String(b.pin || ''); let own = '';
      try { const m = this.doc('_meta', 'main'); const o = ((m && m.staff) || []).filter(x => x && x.role === 'owner')[0]; own = o && o.pin ? String(o.pin) : ''; } catch (e) {}
      good = !!(dep && own && pin && pin === own && (await sha('jo:' + cid + ':' + pin)) === dep.h);
    }
    if (!good) { this.fails(fk, max, 1); return J({ ok: 0, err: dep ? 'wrong' : 'none' }); }
    if (op === 'code') this.kv('jc', '');                                          /* a join code works once */
    const p = this.devInfo(b.p, dev, t); p.via = op === 'code' ? 'code' : 'ownerpin';
    this.devSave(dev, p, 'ALLOWED', b.h, null);
    return J({ ok: 1, st: 'ALLOWED', enc: dep.enc, iv: dep.iv });
  }
  /* the owner's phone decided (ALLOW leaves the line's key for that phone; BLOCK tells it to lock) */
  devOk(ws, m) {
    const dev = str(m.dev, 60), st = m.st === 'BLOCKED' ? 'BLOCKED' : (m.st === 'ALLOWED' ? 'ALLOWED' : '');
    if (!/^[A-Za-z0-9_.:-]{3,60}$/.test(dev) || !st) return;
    const row = this.one('SELECT j,h FROM devq WHERE dev=?', dev); let p = { id: dev, req: Date.now() };
    if (row) { try { p = JSON.parse(row.j); } catch (e) {} }
    const rk = st === 'ALLOWED' && typeof m.rk === 'string' && m.rk.length >= 16 && m.rk.length <= 200 ? m.rk : null;
    p.by = str(m.by, 40); p.via = p.via || 'line';
    this.devSave(dev, p, st, row ? row.h : null, rk);
  }
  /* which of these records / photos the line does not hold yet (or holds an older copy of) — reads only, writes nothing,
     so a phone never uploads what is already here */
  probe(s) {
    const need = [], ph = [];
    for (const r of (Array.isArray(s.recs) ? s.recs.slice(0, 2000) : [])) {
      if (!r || !COLS.has(r.c) || r.c === 'ph' || r.c === 'th' || !r.id) continue;
      const o = this.one('SELECT seq,t FROM docs WHERE c=? AND id=?', r.c, str(r.id, 120));
      if (!o || (o.seq < 0 && (+r.up || 0) > (+o.t || 0))) need.push(r.c + '/' + r.id);
    }
    for (const k of (Array.isArray(s.phs) ? s.phs.slice(0, 3000) : [])) if (typeof k === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(k) && !this.one('SELECT 1 AS x FROM ph WHERE id=?', k)) ph.push(k);
    return { ok: 1, need, ph };
  }
  /* self-check: what the line holds (id + when it last changed) — the phone compares and asks for what it lacks, sends what is missing here */
  chk(ws, a, m) {
    const n = Math.max(0, Math.min(500, +m.n || 0)), L = [], q = "SELECT c,id,uid,json_extract(d,'$.up') AS up,CASE WHEN json_extract(d,'$.arch')=2 THEN 1 ELSE 0 END AS x FROM docs";
    for (const r of (n ? this.sql.exec(q + ' ORDER BY seq DESC LIMIT ?', n) : this.sql.exec(q))) {
      if (r.c === '_meta' || r.c === 'cust' || (a.cols && a.cols.indexOf(r.c) < 0)) continue;
      L.push([r.c, r.id, +r.up || 0, r.uid || '', r.x]);
    }
    this.send(ws, { t: 'chk', n, L });
  }
  getDocs(ws, a, m) {
    const out = [], rest = []; let size = 0;
    for (const x of (Array.isArray(m.L) ? m.L.slice(0, 5000) : [])) {
      if (!Array.isArray(x) || !COLS.has(x[0]) || x[0] === 'ph' || x[0] === 'th' || (a.cols && a.cols.indexOf(x[0]) < 0)) continue;
      if (size > 600000 || out.length >= 400) { rest.push([x[0], str(x[1], 120)]); continue; }
      const o = this.one('SELECT d,seq FROM docs WHERE c=? AND id=?', x[0], str(x[1], 120)); if (!o) continue;
      out.push('{"c":' + JSON.stringify(x[0]) + ',"id":' + JSON.stringify(str(x[1], 120)) + ',"seq":' + o.seq + ',"d":' + o.d + '}'); size += o.d.length;
    }
    this.send(ws, '{"t":"got","rest":' + JSON.stringify(rest) + ',"L":[' + out.join(',') + ']}');
  }
  /* one phone at a time does a long background job (filling the copy): it asks for the turn and keeps it by asking again */
  lease(ws, a, m) {
    const k = str(m.k, 20), t = Date.now(); this.leases = this.leases || {}; const L = this.leases[k];
    if (m.drop) { if (L && L.dev === a.dev) delete this.leases[k]; return; }
    const ok = !L || L.dev === a.dev || L.exp < t;
    if (ok) this.leases[k] = { dev: a.dev || '', exp: t + 5 * 60000 };
    this.send(ws, { t: 'lease', k, ok: ok ? 1 : 0, by: ok ? a.dev : L.dev, sd: +this.kv('seedDone') || 0 });   /* sd: the copy is complete up to this time */
  }
  /* every photo's small preview, in arrival order (a phone keeps them all: pictures show at once, also offline) */
  thPage(ws, rid) {
    const L = []; let size = 0, last = rid, more = false;
    for (const r of this.sql.exec('SELECT rowid AS r, id, d FROM th WHERE rowid>? ORDER BY rowid LIMIT 400', rid)) {
      if (size > 800000) { more = true; break; }
      L.push('{"id":' + JSON.stringify(r.id) + ',"d":' + JSON.stringify(r.d) + '}'); size += r.d.length + 60; last = r.r;
    }
    if (!more && L.length === 400) more = true;
    this.send(ws, '{"t":"ths","rid":' + last + ',"more":' + more + ',"L":[' + L.join(',') + ']}');
  }
  nums() { if (!this.N) { this.N = {}; for (const r of this.sql.exec('SELECT k,n FROM nums').toArray()) this.N[r.k] = r.n; } return this.N; }
  numUp(k, n, except) { const N = this.nums(); if (!(n > (N[k] || 0))) return; N[k] = n; this.w('INSERT OR REPLACE INTO nums(k,n) VALUES(?,?)', k, n); this.bcast({ t: 'nums', N: { [k]: n } }, except); }
  numSeen(c, id, d, ws) {
    let k = '', n = 0;
    if (c === 'jobs') { k = 'R'; n = +d.n || +((String(id).match(/(\d+)$/) || [])[1] || 0); }
    else if (c === 'sale') { const p = (String(id).match(/^\D*/) || [''])[0], r = String(id).slice(p.length); if (p && /^\d+$/.test(r)) { k = 'B_' + p.replace(/[^A-Za-z0-9]/g, '_'); n = +r; } }
    if (k && n > 0 && n < 1e9) this.numUp(k, n, null);
  }
  res(ws, m) {
    if (!okKind(m.kind)) return;
    const n = Math.max(1, Math.min(100, +m.n || 1)), N = this.nums(), cur = Math.max(N[m.kind] || 0, +m.lm || 0, +m.hi || 0);
    /* the same phone asks again and has used nothing of its last block (it lost it): the same block, so numbers do not run away */
    const dev = (this.att(ws) || {}).dev, pf = m.kind === 'R' ? ['jobs', 'R-'] : m.kind === 'B_B_' ? ['sale', 'B-'] : null, bk = dev && pf && n >= 10 ? 'nb ' + dev + ' ' + m.kind : '';
    if (bk) {
      const o = String(this.kv(bk) || '').split(' ').map(Number);
      if (o[0] > 0 && o[1] - o[0] + 1 >= n && Date.now() - o[2] < 108e5) {
        let used = false; for (let i = o[0]; i <= o[1] && !used; i++) used = !!this.one('SELECT 1 AS x FROM docs WHERE c=? AND id=?', pf[0], pf[1] + String(i).padStart(4, '0'));
        if (!used) { this.send(ws, { t: 'res', rid: m.rid, kind: m.kind, f: o[0], to: o[1] }); return; }
      }
    }
    N[m.kind] = cur + n; this.w('INSERT OR REPLACE INTO nums(k,n) VALUES(?,?)', m.kind, cur + n);
    this.send(ws, { t: 'res', rid: m.rid, kind: m.kind, f: cur + 1, to: cur + n });
    if (bk) this.kv(bk, (cur + 1) + ' ' + (cur + n) + ' ' + Date.now());
    this.bcast({ t: 'nums', N: { [m.kind]: cur + n } }, ws);
  }
  presIn(p, st) {
    p = p || {}; const o = {};
    ['dev', 'mdl', 'lab', 'sid', 'nm', 'role', 'v', 'nv', 'scr'].forEach(k => { o[k] = str(p[k], 60); });
    o.app = p.app ? 1 : 0; o.st = ['on', 'bg', 'off'].indexOf(st) >= 0 ? st : 'on'; o.t = Date.now();
    if (o.st !== 'on') o.ls = o.t;
    const lat = +p.lat; if (lat >= 0 && lat < 6e5) o.lat = Math.round(lat);       /* the phone's own sync delay, ms */
    return o;
  }
  /* the open connections already carry who is online: the table (for "last seen") is written on a change of state, at most every 10 minutes otherwise */
  presSave(p, force) {
    if (!p || !p.dev) return; const o = this.pw[p.dev], t = Date.now();
    if (!force && o && o.st === p.st && o.v === p.v && t - o.t < 6e5) return;
    this.pw[p.dev] = { st: p.st, v: p.v, t };
    this.w('INSERT OR REPLACE INTO pres(dev,j,t) VALUES(?,?,?)', p.dev, JSON.stringify(p), p.t || t);
  }
  who() {
    const L = {}, t0 = Date.now() - 30 * DAY;
    for (const r of this.sql.exec('SELECT j FROM pres WHERE t>?', t0).toArray()) { try { const p = JSON.parse(r.j); if (p.dev) { if (p.st !== 'off') { p.st = 'off'; p.ls = p.ls || p.t; } L[p.dev] = p; } } catch (e) {} }
    for (const w of this.live()) { const x = this.att(w); if (x.p && x.p.dev) L[x.p.dev] = x.p; }
    return Object.values(L);
  }
  async webSocketClose(ws) { this.gone(ws); }
  async webSocketError(ws) { this.gone(ws); }
  gone(ws) {
    const a = this.att(ws); if (a.l) { a.l = 0; try { ws.serializeAttachment(a); } catch (e) {} this.bcast({ t: 'ntw', W: this.ntW(ws) }); return; }
    if (!a.a || !a.dev) return;
    a.a = 0; try { ws.serializeAttachment(a); } catch (e) {}
    if (this.live().some(w => w !== ws && this.att(w).dev === a.dev)) return;
    const p = Object.assign({}, a.p || { dev: a.dev }, { st: 'off', ls: Date.now(), t: Date.now() });
    this.presSave(p, 1); this.bcast({ t: 'pr', p }, ws);
  }
  alarm0() { if (this.alarmOk) return; this.alarmOk = 1; this.ctx.storage.getAlarm().then(t => { if (!t) this.ctx.storage.setAlarm(Date.now() + 6 * 36e5); }).catch(() => {}); }
  async alarm() {
    const t = Date.now(); let ret = +this.kv('retAt') || 0;
    if (!ret || ret <= t) {                                  /* once a day: records stay for good; old presence goes; photos only if the store is nearly full */
      this.kv('seq', this.seq);
      this.w('DELETE FROM pres WHERE t<?', t - PRES_DAYS * DAY);
      this.w('DELETE FROM phref WHERE NOT EXISTS (SELECT 1 FROM docs WHERE docs.c=phref.c AND docs.id=phref.id)');
      this.w('DELETE FROM pq WHERE t<?', t - 10 * DAY);
      this.w('DELETE FROM devq WHERE t<?', t - 30 * DAY);
      this.w('UPDATE devq SET rk=NULL WHERE rk IS NOT NULL AND t<?', t - 2 * DAY);
      ret = t + DAY; this.kv('retAt', ret);
    }
    this.phTrim();
    let next = ret;
    if (this.sheetUrl()) {
      const ok = await this.sheetFlush();
      if (this.sheetMore()) next = Math.min(next, Date.now() + (ok ? (this._big ? 5000 : SHEET_EVERY) : 4 * SHEET_EVERY));
    }
    await this.ctx.storage.setAlarm(next);
  }
  /* near the free 5 GB: the oldest photos leave this copy (they stay in Telegram, the Sheet photo books and the GitHub backup) */
  phTrim() {
    let size = 0; try { size = this.sql.databaseSize; } catch (e) { return; }
    if (size < PH_CAP || this.today() > DAY_SOFT) return;
    this.w('DELETE FROM ph WHERE id IN (SELECT id FROM ph ORDER BY t LIMIT 500)');
  }
  /* ---------- a full copy for the nightly backup (GitHub), with its own key ---------- */
  async exportDocs(u, req) {
    const cid = u.searchParams.get('cid');
    if (!(await this.bkeyOk(u.searchParams.get('k'), cid)) && !(await this.ghOk(req.headers.get('x-gh'), cid))) return J({ err: 'key' }, 403);
    const c = str(u.searchParams.get('c'), 20), after = str(u.searchParams.get('after'), 200), n = Math.max(1, Math.min(c === 'ph' ? 100 : 1000, +u.searchParams.get('n') || 500));
    if (c === 'ph' && u.searchParams.has('rid')) {               /* the nightly backup: only photos added since its last run (by arrival) */
      const rid = +u.searchParams.get('rid') || 0, out = []; let size = 0, last = rid, more = false;
      for (const r of this.sql.exec('SELECT rowid AS r, id, d, t FROM ph WHERE rowid>? ORDER BY rowid LIMIT ?', rid, n)) {
        if (size > 8e6) { more = true; break; }
        out.push('{"id":' + JSON.stringify(r.id) + ',"t":' + (r.t || 0) + ',"d":' + r.d + '}'); size += r.d.length; last = r.r;
      }
      if (!more && out.length === n) more = true;
      return new Response('{"c":"ph","rid":' + last + ',"more":' + more + ',"L":[' + out.join(',') + ']}', { headers: { ...H, 'content-type': 'application/json' } });
    }
    if (c === 'ph') {                                        /* photos: at most about 8 MB per answer */
      const out = []; let size = 0, next = '';
      for (const r of this.sql.exec('SELECT id,d,t FROM ph WHERE id>? ORDER BY id LIMIT ?', after, n)) {
        if (size > 8e6) { next = out.length ? out[out.length - 1].id : ''; break; }
        out.push({ id: r.id, s: '{"id":' + JSON.stringify(r.id) + ',"t":' + (r.t || 0) + ',"d":' + r.d + '}' }); size += r.d.length;
      }
      if (!next && out.length === n) next = out[out.length - 1].id;
      return new Response('{"c":"ph","next":' + JSON.stringify(next) + ',"L":[' + out.map(x => x.s).join(',') + ']}', { headers: { ...H, 'content-type': 'application/json' } });
    }
    if (c === '') { const L = this.sql.exec('SELECT c, COUNT(*) AS n FROM docs GROUP BY c').toArray(); const p = this.one('SELECT COUNT(*) AS n FROM ph'); return J({ ok: 1, colls: L, ph: p ? p.n : 0, seq: this.seq }); }
    const L = this.sql.exec('SELECT id,d,t,seq FROM docs WHERE c=? AND id>? ORDER BY id LIMIT ?', c, after, n).toArray();
    return new Response('{"c":' + JSON.stringify(c) + ',"next":' + JSON.stringify(L.length === n ? L[L.length - 1].id : '') + ',"L":[' + L.map(r => '{"id":' + JSON.stringify(r.id) + ',"t":' + (r.t || 0) + ',"seq":' + r.seq + ',"d":' + r.d + '}').join(',') + ']}', { headers: { ...H, 'content-type': 'application/json' } });
  }
  /* ---------- live Google Sheet: bills, repairs, and every photo of every step ---------- */
  cidK() { if (this._cid === undefined || !this._cid) this._cid = this.kv('cid') || ''; return this._cid; }
  sheetUrl() { try { const S = this.env.SHEETS ? JSON.parse(this.env.SHEETS) : null, c = this.cidK(); const u = (S && c && S[c]) || ''; return /^https:\/\/script\.google(usercontent)?\.com\//.test(u) || /^http:\/\/127\.0\.0\.1:\d+\//.test(u) ? u : ''; } catch (e) { return ''; } }
  sheetKey() { let k = this.kv('sheetk'); if (!k) { k = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join(''); this.kv('sheetk', k); } return k; }
  shFrom() {
    let f = this.kv('shSeq');
    if (f === null) { f = this.kv('sheetV') === SHEET_V ? this.seq : 0; this.kv('shSeq', f); }      /* the older line sent everything up to now */
    return +f || 0;
  }
  sheetMore() { if (!this.sheetUrl()) return false; return !!(this.one('SELECT 1 AS x FROM docs WHERE seq>? AND ' + SHC + ' LIMIT 1', this.shFrom()) || this.one('SELECT 1 AS x FROM sq LIMIT 1') || (this._sv >= 2 && this.one(READY + ' LIMIT 1'))); }
  async sheetVer(url) {
    const at = +this.kv('svAt') || 0; let v = +this.kv('sv') || 0;
    if (v && Date.now() - at < (v >= 2 ? 6 * 36e5 : 10 * 6e4)) return (this._sv = v);
    try { const r = await fetch(url, { redirect: 'follow' }); const j = JSON.parse(await r.text()); v = +j.v || 1; } catch (e) { return (this._sv = v || 1); }
    this.kv('sv', v); this.kv('svAt', Date.now()); return (this._sv = v);
  }
  doc(c, id) { const r = this.one('SELECT d FROM docs WHERE c=? AND id=?', c, String(id)); if (!r) return null; try { return JSON.parse(r.d); } catch (e) { return null; } }
  photosIn(c, d) {
    const L = [], id = String((d && d.id) || ''), add = (v, key, lab, ts, by) => {
      const s = typeof v === 'string' ? v : ''; let e = null;
      if (s.indexOf('ph:') === 0) e = { k: s.slice(3, 123), src: 'ph' };
      else if (s.indexOf('data:image') === 0) e = { k: 'in-' + c + '-' + id + '-' + key, src: 'in', val: s };
      else if (/^https:\/\//.test(s)) e = { k: 'u-' + c + '-' + id + '-' + key, src: 'url', val: s.slice(0, 2000) };
      if (e && e.k && !L.some(x => x.k === e.k)) { e.lab = String(lab || 'PHOTO').slice(0, 120); e.ts = +ts || 0; e.by = String(by || '').slice(0, 40); L.push(e); }
    };
    if (!d || typeof d !== 'object') return L;
    if (c === 'jobs') { add(d.pF, 'F', 'INTAKE FRONT', d.createdAt, d.by); add(d.pB, 'B', 'INTAKE BACK', d.createdAt, d.by); (d.photos || []).forEach((p, i) => { if (p) add(p.d, i, p.t, p.ts, p.by); }); }
    else if (c === 'sale') { add(d.photo, 0, 'BILL ' + id, d.ts, d.by); (d.photos || []).forEach((p, i) => add(typeof p === 'string' ? p : p && p.d, i + 1, 'BILL ' + id + ' · ' + (i + 2), d.ts, d.by)); }
    else if (c === 'items') { const n = (d.name || '') + ' ×' + (+d.qty || 1); add(d.photo, 'S', 'PART SENT: ' + n, d.out, d.by); add(d.photoRecv, 'R', 'PART RECEIVED BY TECH: ' + n, d.recv, ''); add(d.photoBack, 'K', 'PART RETURNED: ' + n, d.back, d.backBy); }
    else if (c === 'rpl') { (d.ph || []).forEach((p, i) => add(p, i, 'REPLACEMENT ' + id + ': ' + (d.name || '') + ' ×' + (+d.qty || 1), d.ts, d.by)); }
    return L;
  }
  imgOf(e, phs) {
    let s = '';
    if (e.src === 'ph') {
      s = phs && typeof phs[e.k] === 'string' ? phs[e.k] : '';
      if (!s) { const p = this.one('SELECT d FROM ph WHERE id=?', e.k); if (p) { try { const pd = JSON.parse(p.d); s = (pd && typeof pd.d === 'string') ? pd.d : ''; } catch (x) {} } }
    } else s = e.val || '';
    if (typeof s !== 'string' || s.length >= 1500000) return '';
    s = s.replace(/^data:application\/octet-stream/, 'data:image/jpeg');
    return s.indexOf('data:image') === 0 || (e.src === 'url' && /^https:\/\//.test(s)) ? s : '';
  }
  attach(row, phs) { const e = row.pe; delete row.pe; if (!e) return { n: 0 }; const img = this.imgOf(e, phs); if (!img) return { n: 0, wait: e.src === 'ph' ? e.k : '' }; row.img = img; return { n: img.length }; }
  /* a picture came: records waiting for it as their main photo go again, photo rows waiting for it can go */
  sheetPic(id) {
    try {
      if (!this.sheetUrl()) return;
      const R = this.sql.exec('SELECT c,id FROM phref WHERE ph=?', id).toArray();
      for (const r of R) this.w('INSERT OR REPLACE INTO sq(c,id,t) VALUES(?,?,?)', r.c, r.id, Date.now());
      if (R.length) this.w('DELETE FROM phref WHERE ph=?', id);
      if (R.length || this.one('SELECT 1 AS x FROM pq WHERE k=?', id)) this.sheetKick();
    } catch (e) {}
  }
  sheetKick() { if (!this.sheetUrl()) return; if (this._kick) return this._kick; const want = Date.now() + SHEET_EVERY;
    return (this._kick = this.ctx.storage.getAlarm().then(a => { if (!a || a > want) return this.ctx.storage.setAlarm(want); }).catch(() => {}).then(() => { this._kick = 0; })); }
  staffMap() {
    const r = this.one('SELECT d,seq FROM docs WHERE c=? AND id=?', '_meta', 'main'); if (!r) return {};
    if (this._staff && this._staffSeq === r.seq) return this._staff;
    const S = {}; try { (JSON.parse(r.d).staff || []).forEach(x => { if (x && x.id) S[x.id] = x.name || x.id; }); } catch (e) {}
    this._staff = S; this._staffSeq = r.seq; return S;
  }
  rowJob(d, S) {
    const c = d.c || {}, st = (d.del || d.arch === 2) ? 'DELETED' : (ST[d.st] || d.st || ''), P = this.photosIn('jobs', d);
    const parts = (d.parts || []).filter(p => p && p.name).map(p => p.name + ' ×' + (+p.qty || 1) + ' ' + (PST[p.status] || p.status || '')).join('\n');
    return { t: 'R', id: d.id, mo: mo(d.createdAt), pe: P[0] || null, ph: P[0] ? P[0].k : '', v: [d.id, +d.createdAt || 0, c.name || '', c.mob || '', [c.brand, c.model, c.color].filter(Boolean).join(' '), c.prob || '', st, S[d.tech] || d.tech || '', +c.est || 0, +c.adv || 0, d.billed || '', parts, P.length, +d.up || Date.now()] };
  }
  rowBill(d, J) {
    const items = (d.items || []).map(i => (i.name || '') + ' x' + (+i.qty || 1) + ' = ' + ((+i.qty || 1) * (+i.rate || 0))).join('\n');
    const st = (d.del || d.arch === 2) ? 'DELETED' : ((+d.due) > 0 ? 'DUE' : 'PAID');
    let P = this.photosIn('sale', d);
    if (!P.length && d.job) { const j = J(String(d.job)); if (j) P = this.photosIn('jobs', j); }
    return { t: 'B', id: d.id, mo: mo(d.ts), pe: P[0] || null, ph: P[0] ? P[0].k : '', v: [d.id, +d.ts || 0, d.cust || '', d.mob || '', [d.model, d.color].filter(Boolean).join(' '), items, +d.total || 0, +d.paid || 0, +d.due || 0, d.mode || '', st, d.job || '', +d.up || Date.now()] };
  }
  recInfo(c, d, J) {
    if (c === 'jobs') { const x = d.c || {}; return { rep: d.id, bill: d.billed || '', cust: x.name || '', phone: [x.brand, x.model, x.color].filter(Boolean).join(' '), rec: +d.createdAt || 0 }; }
    if (c === 'sale') return { rep: d.job || '', bill: d.id, cust: d.cust || '', phone: [d.model, d.color].filter(Boolean).join(' '), rec: +d.ts || 0 };
    if (c === 'items') { const j = d.jid ? J(String(d.jid)) : null, x = (j && j.c) || {}; return { rep: d.jid || '', bill: (j && j.billed) || '', cust: x.name || '', phone: [x.brand, x.model, x.color].filter(Boolean).join(' '), rec: (j && +j.createdAt) || +d.out || 0 }; }
    return { rep: '', bill: '', cust: d.party || '', phone: [d.brand, d.name].filter(Boolean).join(' '), rec: +d.ts || 0 };
  }
  photoRow(c, d, e, J) { const r = this.recInfo(c, d, J); return { t: 'P', id: e.k, mo: mo(r.rec || e.ts), v: [r.rep, r.bill, r.cust, r.phone, e.lab, e.ts, e.by, r.rec || e.ts] }; }
  async sheetPost(url, k, rows) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ k, shop: this.cidK(), rows }), redirect: 'follow' });
    const txt = await res.text(); let j = null; try { j = JSON.parse(txt); } catch (e) {}
    return j && j.ok ? j : { ok: 0, err: String((j && j.err) || ('http ' + res.status)).slice(0, 200) };
  }
  /* what to send is found by arrival order (seq), so a change costs no extra writes here: only photos sent are noted */
  async sheetFlush() {
    const url = this.sheetUrl(); if (!url) return true;
    const sv = await this.sheetVer(url);
    if (this.kv('sheetFor') !== url || (sv >= 2 && this.kv('sheetV') !== SHEET_V)) { this.kv('shSeq', 0); this.kv('sheetFor', url); if (sv >= 2) this.kv('sheetV', SHEET_V); }   /* a new sheet or layout: everything again */
    const from = this.shFrom();
    const D = this.sql.exec('SELECT c,id,d,seq FROM docs WHERE seq>? AND ' + SHC + ' ORDER BY seq LIMIT 80', from).toArray();
    const Q = this.sql.exec('SELECT c,id,t FROM sq ORDER BY t LIMIT 40').toArray();
    const PQ = sv >= 2 ? this.sql.exec(READY + ' LIMIT ' + PH_BATCH).toArray() : [];
    this._big = D.length >= 80 || Q.length >= 40 || PQ.length >= PH_BATCH;
    if (!D.length && !Q.length && !PQ.length) return true;
    const S = this.staffMap(), J = id => this.doc('jobs', id), rows = [], sent = [], pdone = [], waitP = [], waitR = [], seen = new Set(); let size = 0, last = from, nph = 0;
    const rec = (c, id, d) => {
      if (c === 'jobs' || c === 'sale') {
        const row = c === 'jobs' ? this.rowJob(d, S) : this.rowBill(d, J);
        if (sv < 2 && row.t === 'R') { row.v.splice(11, 2); delete row.mo; }
        const a = this.attach(row, null); size += a.n; if (a.wait) waitR.push([a.wait, c, id]); rows.push(row);
      }
      if (sv < 2) return;
      for (const e of this.photosIn(c, d)) {
        if (seen.has(e.k) || this.one('SELECT 1 AS x FROM psent WHERE k=?', e.k)) continue; seen.add(e.k);
        if (nph >= PH_BATCH * 2) { waitP.push([e.k, c, id]); continue; }             /* too many for one send: they wait in the photo queue */
        const img = this.imgOf(e, null);
        if (!img) { if (e.src === 'ph') waitP.push([e.k, c, id]); continue; }
        const row = this.photoRow(c, d, e, J); row.img = img; size += img.length; rows.push(row); sent.push(e.k); nph++;
      }
    };
    for (const r of D) { if (size > 5000000) break; last = r.seq; let d; try { d = JSON.parse(r.d); } catch (e) { continue; } rec(r.c, r.id, d); }
    const qdone = [];
    for (const q of Q) { if (size > 5000000) break; qdone.push(q); const d = this.doc(q.c, q.id); if (d) rec(q.c, q.id, d); }
    for (const q of PQ) {
      if (size > 5000000) break;
      const d = this.doc(q.c, q.id); if (!d) { pdone.push(q); continue; }
      const e = this.photosIn(q.c, d).find(x => x.k === q.k); if (!e || seen.has(e.k)) { pdone.push(q); continue; }
      const img = this.imgOf(e, null); if (!img) continue;
      seen.add(e.k); const row = this.photoRow(q.c, d, e, J); row.img = img; size += img.length; rows.push(row); sent.push(e.k); pdone.push(q);
    }
    try {
      if (rows.length) { const j = await this.sheetPost(url, this.sheetKey(), rows); if (!j.ok) { if (this.kv('sheetErr') !== j.err) this.kv('sheetErr', j.err); return false; } }
      if (last !== from) this.kv('shSeq', last);
      for (const q of qdone) this.w('DELETE FROM sq WHERE c=? AND id=? AND t=?', q.c, q.id, q.t);
      for (const q of pdone) this.w('DELETE FROM pq WHERE k=? AND t=?', q.k, q.t);
      for (const k of sent) this.w('INSERT OR IGNORE INTO psent(k) VALUES(?)', k);
      for (const x of waitP) this.w('INSERT OR IGNORE INTO pq(k,c,id,t) VALUES(?,?,?,?)', x[0], x[1], x[2], Date.now());
      for (const x of waitR) this.w('INSERT OR IGNORE INTO phref(ph,c,id) VALUES(?,?,?)', x[0], x[1], x[2]);
      this._shOk = Date.now(); if (Date.now() - (+this.kv('sheetOk') || 0) > 6e5) this.kv('sheetOk', this._shOk);
      if (this.kv('sheetErr')) this.kv('sheetErr', '');
      return true;
    } catch (e) { this.kv('sheetErr', String((e && e.message) || e).slice(0, 200)); return false; }
  }
  /* old records and their photos from the owner's phone: to the sheet at once, and (store) into this copy —
     never over a newer copy, with seq below 0 so phones already running are not sent them again */
  async sheetPush(b) {
    const url = this.sheetUrl(), toSheet = b.sheet !== 0 && b.sheet !== false, store = !!b.store;
    if (toSheet && !url) return { ok: 0, err: 'no sheet' };
    if (toSheet && (await this.sheetVer(url)) < 2) return { ok: 0, err: 'sheet script needs its update' };
    const recs = Array.isArray(b.recs) ? b.recs.slice(0, 300) : [], phs = (b.phs && typeof b.phs === 'object') ? b.phs : {};
    const B = {}, X = {}; recs.forEach(r => { if (r && r.d && typeof r.d === 'object') { B[r.c + '/' + r.id] = r.d; const s = r.d._job; if (s && typeof s === 'object' && s.id) X[s.id] = s; delete r.d._job; } });
    const S = Object.assign({}, this.staffMap(), (b.staff && typeof b.staff === 'object') ? b.staff : {}), J = id => B['jobs/' + id] || X[id] || this.doc('jobs', id), rows = [], miss = [];
    let waitP = [], waitR = [];
    let stored = 0, capped = 0;
    if (store) {
      const day = utcDay(); let used = this.kv('seedDay') === day ? +this.kv('seedN') || 0 : 0;
      if (used >= (+this.env.SEED_CAP || SEED_CAP) || this.today() >= DAY_SOFT) capped = 1;
      else {
        let n = 0; const low0 = this.low;
        for (const r of recs) {
          if (!r || !r.d || typeof r.d !== 'object' || !COLS.has(r.c) || r.c === 'ph' || r.c === 'th' || !r.id) continue;
          const id = str(r.id, 120), js = JSON.stringify(r.d); if (js.length > 1900000) continue;
          const o = this.one('SELECT seq,d FROM docs WHERE c=? AND id=?', r.c, id);
          if (o && o.seq > 0) continue;                                  /* the live copy is newer */
          if (o) { let od = null; try { od = JSON.parse(o.d); } catch (e) {} if (od && (+od.up || 0) >= (+r.d.up || 0)) continue; }
          const seq = o ? o.seq : --this.low;
          n += this.w('INSERT INTO docs(c,id,d,uid,dev,t,seq) VALUES(?,?,?,?,?,?,?) ON CONFLICT(c,id) DO UPDATE SET d=excluded.d, t=excluded.t', r.c, id, js, r.d.uid ? String(r.d.uid) : null, 'seed', +r.d.up || +r.d.createdAt || +r.d.ts || Date.now(), seq);
          stored++;
        }
        for (const k of Object.keys(phs)) {
          const s = phs[k]; if (typeof s !== 'string' || s.indexOf('data:image') !== 0 || s.length > 1500000 || !/^[A-Za-z0-9_.:-]{1,120}$/.test(k)) continue;
          if (this.one('SELECT 1 AS x FROM ph WHERE id=?', k)) continue;
          n += this.w('INSERT OR IGNORE INTO ph(id,d,t) VALUES(?,?,?)', k, JSON.stringify({ id: k, d: s }), 1); stored++;      /* t=1: old photos are the first to go if the store fills */
          this.sheetPic(k);
        }
        const ths = (b.ths && typeof b.ths === 'object') ? b.ths : {}, TL = [];
        for (const k of Object.keys(ths)) {
          const v = ths[k]; if (typeof v !== 'string' || v.indexOf('data:image') !== 0 || v.length > TH_MAX || !/^[A-Za-z0-9_.:-]{1,120}$/.test(k)) continue;
          if (this.one('SELECT 1 AS x FROM th WHERE id=?', k)) continue;
          n += this.w('INSERT OR IGNORE INTO th(id,d,t) VALUES(?,?,?)', k, v, Date.now()); TL.push('{"id":' + JSON.stringify(k) + ',"d":' + JSON.stringify(v) + '}');
        }
        if (TL.length) this.bcast('{"t":"th","L":[' + TL.join(',') + ']}');
        if (n) { this.kv('seedDay', day); this.kv('seedN', used + n); }   /* nothing new: nothing written */
        if (this.low < low0) this.bcast({ t: 'low', low: this.low });
      }
      if (b.done && !capped) { const f = Math.min(+b.from || Date.now(), Date.now()), o = +this.kv('seedDone') || 0; if (f > o) this.kv('seedDone', f); }   /* the copy holds everything up to this time */
    }
    if (!toSheet) return { ok: 1, n: 0, stored, capped, miss };
    for (const r of recs) {
      if (!r || !r.d || typeof r.d !== 'object' || ['jobs', 'sale', 'items', 'rpl'].indexOf(r.c) < 0) continue;
      const d = r.d; if (!d.id) d.id = String(r.id || '');
      if (r.c === 'jobs' || r.c === 'sale') { const row = r.c === 'jobs' ? this.rowJob(d, S) : this.rowBill(d, J), a = this.attach(row, phs); if (a.wait) waitR.push([a.wait, r.c, String(r.id || d.id)]); rows.push(row); }
      for (const e of this.photosIn(r.c, d)) { const img = this.imgOf(e, phs); if (!img) { miss.push(e.k); if (e.src === 'ph') waitP.push([e.k, r.c, String(r.id || d.id)]); continue; } const row = this.photoRow(r.c, d, e, J); row.img = img; rows.push(row); }
    }
    const later = () => { try { const onLine = x => !!this.one('SELECT 1 AS x FROM docs WHERE c=? AND id=?', x[1], x[2]); waitP = waitP.filter(onLine); waitR = waitR.filter(onLine); for (const x of waitP) this.w('INSERT OR IGNORE INTO pq(k,c,id,t) VALUES(?,?,?,?)', x[0], x[1], x[2], Date.now()); for (const x of waitR) this.w('INSERT OR IGNORE INTO phref(ph,c,id) VALUES(?,?,?)', x[0], x[1], x[2]); } catch (e) {} };   /* they go to the sheet by themselves when the photo reaches the line */
    if (!rows.length) { later(); return { ok: 1, n: 0, stored, capped, miss }; }
    try { const j = await this.sheetPost(url, this.sheetKey(), rows); if (j.ok) later(); return j.ok ? { ok: 1, n: rows.length, img: +j.img || 0, stored, capped, miss } : { ok: 0, err: j.err, stored, capped, miss }; }
    catch (e) { return { ok: 0, err: String((e && e.message) || e).slice(0, 200), stored, capped, miss }; }
  }
}
