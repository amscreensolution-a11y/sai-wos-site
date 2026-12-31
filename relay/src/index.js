/* SAI Workshop OS — ⚡ BACKUP LINE (Cloudflare Worker + one Durable Object per shop)
   A second live-sync path next to Google's cloud. Every phone sends each change here too and gets
   everyone else's changes from here at once (WebSocket). When Google's cloud refuses (daily limit) or is
   down, the shop keeps working through this line; Google stays the permanent record.
   - docs: the newest copy of each record changed in the last KEEP_DAYS days (seq = order of arrival)
   - ph:   photos (not pushed to phones; a phone asks for one when it needs it), kept PH_DAYS days
   - nums: the shop's bill / repair number counter while Google cannot give numbers
   - pres: who is online / last seen (from the open connections)
   Free plan: if a daily limit is ever reached the call fails (no bill) and the phones keep using Google. */
import { DurableObject } from 'cloudflare:workers';

const COLS = new Set(['jobs', 'sale', 'prod', 'party', 'pay', 'msg', 'items', 'subs', 'reg', 'stock', 'rpl', 'cust', '_meta', 'ph']);
const KEEP_DAYS = 10, PH_DAYS = 4, PRES_DAYS = 60, DAY = 864e5, SHEET_EVERY = 30000, SHEET_V = '2', PH_BATCH = 40;
const PST = { WAITING: 'REQUESTED', RECEIVED: 'GIVEN', INSTALLED: 'FITTED', FITTED: 'FITTED', RETURN_REQ: 'RETURN ASKED', RETURNED: 'RETURNED', REJECTED: 'REJECTED', CANCELLED: 'CANCELLED' };
const READY = "SELECT k,c,id,t FROM pq WHERE k LIKE 'in-%' OR k LIKE 'u-%' OR EXISTS (SELECT 1 FROM ph WHERE ph.id=pq.k) ORDER BY t";
const mo = ts => new Date((+ts || Date.now()) + 19800000).toISOString().slice(0, 7);     /* month in India time, e.g. 2026-12 */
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
    if (u.pathname === '/' || u.pathname === '/health') return J({ ok: 1, app: 'sai-backup-line', v: 1 });
    if (u.pathname === '/shp' && req.method === 'POST') {      /* old records and photos on their way to the sheet: passed straight through, nothing kept */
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
    if (u.pathname === '/kick' && body) return stub.fetch(new Request('https://do/kick', { method: 'POST', body: JSON.stringify({ cid }) }));   /* wakes the sheet feed; needs no key, sends nothing back */
    return J({ err: 'not found' }, 404);
  }
};

export class Relay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.env = env; this.sql = ctx.storage.sql; this.N = null; this.keyH = undefined; this.alarmOk = 0;
    this.sql.exec('CREATE TABLE IF NOT EXISTS docs(c TEXT NOT NULL, id TEXT NOT NULL, d TEXT NOT NULL, uid TEXT, dev TEXT, t INTEGER, seq INTEGER, PRIMARY KEY(c,id))');
    this.sql.exec('CREATE INDEX IF NOT EXISTS docs_seq ON docs(seq)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS ph(id TEXT PRIMARY KEY, d TEXT NOT NULL, t INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS nums(k TEXT PRIMARY KEY, n INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS pres(dev TEXT PRIMARY KEY, j TEXT, t INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS sq(c TEXT NOT NULL, id TEXT NOT NULL, t INTEGER, PRIMARY KEY(c,id))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS phref(ph TEXT NOT NULL, c TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(ph,c,id))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS pq(k TEXT PRIMARY KEY, c TEXT NOT NULL, id TEXT NOT NULL, t INTEGER)');      /* photos waiting to go to the sheet */
    this.sql.exec('CREATE TABLE IF NOT EXISTS psent(k TEXT PRIMARY KEY)');                                                /* photos the sheet already has */
    const m = this.one('SELECT MAX(seq) AS m FROM docs'), s = this.kv('seq');
    this.seq = Math.max((m && m.m) || 0, +s || 0);
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}')); } catch (e) {}
  }
  one(q, ...a) { const r = this.sql.exec(q, ...a).toArray(); return r.length ? r[0] : null; }
  kv(k, v) { if (v === undefined) { const r = this.one('SELECT v FROM kv WHERE k=?', k); return r ? r.v : null; } this.sql.exec('INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)', k, String(v)); }
  att(ws) { try { return ws.deserializeAttachment() || {}; } catch (e) { return {}; } }
  live() { return this.ctx.getWebSockets().filter(w => this.att(w).a); }
  send(ws, o) { try { ws.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch (e) {} }
  bcast(o, except) { const s = typeof o === 'string' ? o : JSON.stringify(o); for (const w of this.live()) if (w !== except) this.send(w, s); }

  /* the shop's key: the first phone that connects with the key from the shop's settings sets it (or KEYS from the deploy) */
  envKey(cid) { try { const K = this.env.KEYS ? JSON.parse(this.env.KEYS) : null; return !!(K && cid && K[cid]); } catch (e) { return false; } }
  async auth(k, cid) {
    if (typeof k !== 'string' || k.length < 16 || k.length > 200) return false;
    const h = await sha('sai-rl:' + k);
    try { const K = this.env.KEYS ? JSON.parse(this.env.KEYS) : null; if (K && cid && K[cid]) return K[cid] === h; } catch (e) {}
    if (this.keyH === undefined) this.keyH = this.kv('key');
    if (!this.keyH) { this.kv('key', h); if (cid) this.kv('cid', cid); this.keyH = h; return true; }
    return this.keyH === h;
  }

  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/ws') {
      const pair = new WebSocketPair(); this.ctx.acceptWebSocket(pair[1]); pair[1].serializeAttachment({ a: 0 });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (u.pathname === '/shp') {
      let s = {}; try { s = await req.json(); } catch (e) { return J({ err: 'bad json' }, 400); }
      const cid = u.searchParams.get('cid');
      if (!(await this.auth(s.k, cid))) return J({ err: 'key' }, 403);
      if (okCid(cid) && !this.kv('cid')) this.kv('cid', cid);
      return J(await this.sheetPush(s));
    }
    let b = {}; try { b = await req.json(); } catch (e) {}
    if (u.pathname === '/kick') { if (okCid(b.cid) && !this.kv('cid')) this.kv('cid', b.cid); if (this.sheetUrl()) await this.sheetKick(); return J({ ok: 1 }); }
    if (!(await this.auth(b.k, b.cid))) return J({ err: 'key' }, 403);
    if (u.pathname === '/ph') { const r = this.one('SELECT d FROM ph WHERE id=?', str(b.id, 120)); return r ? new Response(r.d, { headers: { ...H, 'content-type': 'application/json' } }) : J({ err: 'none' }, 404); }
    if (u.pathname === '/st') {
      const d = this.one('SELECT COUNT(*) AS n FROM docs'), p = this.one('SELECT COUNT(*) AS n FROM ph');
      const q = this.one('SELECT COUNT(*) AS n FROM sq'), pw = this.one('SELECT COUNT(*) AS n FROM pq');
      return J({ ok: 1, seq: this.seq, docs: d ? d.n : 0, ph: p ? p.n : 0, online: this.live().length, now: Date.now(), sheet: { on: !!this.sheetUrl(), waiting: q ? q.n : 0, photos: pw ? pw.n : 0, last: +this.kv('sheetOk') || 0, err: this.kv('sheetErr') || '' } });
    }
    return J({ err: 'not found' }, 404);
  }

  async webSocketMessage(ws, raw) {
    let m; try { m = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    const a = this.att(ws);
    if (m.t === 'hi') {
      if (!(await this.auth(m.k, m.cid))) {
        /* the shop's key changed (new Telegram bot): a phone that shows the old key moves the line to the new one */
        if (typeof m.old === 'string' && m.old !== m.k && typeof m.k === 'string' && m.k.length >= 16 && (await this.auth(m.old, m.cid)) && !this.envKey(m.cid)) { this.keyH = await sha('sai-rl:' + m.k); this.kv('key', this.keyH); }
        else { this.send(ws, { t: 'bad' }); try { ws.close(4003, 'key'); } catch (e) {} return; }
      }
      if (okCid(m.cid) && !this.kv('cid')) this.kv('cid', m.cid);
      const p = this.presIn(m.p, 'on'); p.on = Date.now();
      a.a = 1; a.dev = p.dev; a.p = p; a.cols = Array.isArray(m.cols) ? m.cols.filter(c => COLS.has(c)).slice(0, 20) : null; ws.serializeAttachment(a);
      this.presSave(p);
      this.send(ws, { t: 'hello', seq: this.seq, now: Date.now(), nums: this.nums(), fresh: this.seq === 0 });
      this.send(ws, { t: 'who', L: this.who(), now: Date.now() });
      this.backlog(ws, a, +m.cur || 0, +m.since || 0);
      this.bcast({ t: 'pr', p }, ws);
      this.alarm0();
      if (this.sheetUrl() && (this.kv('sheetFor') !== this.sheetUrl() || this.kv('sheetV') !== SHEET_V || this.sheetMore())) this.sheetKick();
      return;
    }
    if (!a.a) return;
    try {
      if (m.t === 'put') return this.put(ws, a, m);
      if (m.t === 'more') return this.backlog(ws, a, +m.cur || 0, 0);
      if (m.t === 'res') return this.res(ws, m);
      if (m.t === 'blk') { if (okKind(m.kind)) this.numUp(m.kind, +m.n || 0, ws); return; }
      if (m.t === 'st') { const p = this.presIn(m.p, (m.p && m.p.st) || 'on'); p.on = (a.p && a.p.on) || Date.now(); a.p = p; a.dev = p.dev; ws.serializeAttachment(a); this.presSave(p); this.bcast({ t: 'pr', p }, ws); return; }
      if (m.t === 'drop') { const c = str(m.c, 20), id = str(m.id, 120), r = this.one('SELECT uid FROM docs WHERE c=? AND id=?', c, id); if (r && r.uid && r.uid === m.uid) { this.sql.exec('DELETE FROM docs WHERE c=? AND id=?', c, id); this.bcast({ t: 'drop', c, id, uid: m.uid }, ws); } return; }
    } catch (e) { this.send(ws, { t: 'err', m: str(e && e.message, 200), tag: m.tag, c: m.c, id: m.id }); }
  }

  put(ws, a, m) {
    const c = str(m.c, 20), id = str(m.id, 120), d = m.d;
    if (!COLS.has(c) || !id || !d || typeof d !== 'object') return;
    const js = JSON.stringify(d), t = Date.now();
    if (js.length > 1900000) { this.send(ws, { t: 'ack', c, id, tag: m.tag, big: 1 }); return; }
    if (c === 'ph') { this.sql.exec('INSERT OR REPLACE INTO ph(id,d,t) VALUES(?,?,?)', id, js, t); this.send(ws, { t: 'ack', c, id, tag: m.tag }); this.sheetQ(c, id, d); return; }
    /* two phones made the same bill / repair number: the first one here keeps it (Google's own check wins: ncl) */
    if ((c === 'jobs' || c === 'sale') && d.uid) {
      const r = this.one('SELECT uid,d FROM docs WHERE c=? AND id=?', c, id);
      if (r && r.uid && r.uid !== d.uid && !d.ncl) { this.send(ws, '{"t":"clash","c":' + JSON.stringify(c) + ',"id":' + JSON.stringify(id) + ',"tag":' + JSON.stringify(m.tag || '') + ',"d":' + r.d + '}'); return; }
    }
    const seq = ++this.seq;
    this.sql.exec('INSERT OR REPLACE INTO docs(c,id,d,uid,dev,t,seq) VALUES(?,?,?,?,?,?,?)', c, id, js, d.uid ? String(d.uid) : null, a.dev || '', t, seq);
    this.send(ws, { t: 'ack', c, id, tag: m.tag, seq });
    const s = '{"t":"doc","c":' + JSON.stringify(c) + ',"id":' + JSON.stringify(id) + ',"seq":' + seq + ',"d":' + js + '}';
    for (const w of this.live()) { if (w === ws) continue; const x = this.att(w); if (x.cols && x.cols.indexOf(c) < 0) continue; this.send(w, s); }
    this.numSeen(c, id, d, ws);
    if (c === 'jobs' || c === 'sale' || c === 'items' || c === 'rpl') this.sheetQ(c, id, d);
  }

  /* records changed since this phone's last one (or in the last 36 hours for a phone that is new here) */
  backlog(ws, a, cur, since) {
    const rows = cur > 0 ? this.sql.exec('SELECT c,id,d,seq FROM docs WHERE seq>? ORDER BY seq LIMIT 400', cur).toArray()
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
    if (!rows.length) last = Math.max(cur, since ? this.seq : cur);
    this.send(ws, '{"t":"docs","more":' + more + ',"seq":' + (last || 0) + ',"L":[' + parts.join(',') + ']}');
  }

  nums() { if (!this.N) { this.N = {}; for (const r of this.sql.exec('SELECT k,n FROM nums').toArray()) this.N[r.k] = r.n; } return this.N; }
  numUp(k, n, except) { const N = this.nums(); if (!(n > (N[k] || 0))) return; N[k] = n; this.sql.exec('INSERT OR REPLACE INTO nums(k,n) VALUES(?,?)', k, n); this.bcast({ t: 'nums', N: { [k]: n } }, except); }
  numSeen(c, id, d, ws) {
    let k = '', n = 0;
    if (c === 'jobs') { k = 'R'; n = +d.n || +((String(id).match(/(\d+)$/) || [])[1] || 0); }
    else if (c === 'sale') { const p = (String(id).match(/^\D*/) || [''])[0], r = String(id).slice(p.length); if (p && /^\d+$/.test(r)) { k = 'B_' + p.replace(/[^A-Za-z0-9]/g, '_'); n = +r; } }
    if (k && n > 0 && n < 1e9) this.numUp(k, n, null);
  }
  /* new numbers while Google cannot give them: from the highest number anyone has seen or been given */
  res(ws, m) {
    if (!okKind(m.kind)) return;
    const n = Math.max(1, Math.min(100, +m.n || 1)), N = this.nums(), cur = Math.max(N[m.kind] || 0, +m.lm || 0, +m.hi || 0);
    N[m.kind] = cur + n; this.sql.exec('INSERT OR REPLACE INTO nums(k,n) VALUES(?,?)', m.kind, cur + n);
    this.send(ws, { t: 'res', rid: m.rid, kind: m.kind, f: cur + 1, to: cur + n });
    this.bcast({ t: 'nums', N: { [m.kind]: cur + n } }, ws);
  }

  presIn(p, st) {
    p = p || {}; const o = {};
    ['dev', 'mdl', 'lab', 'sid', 'nm', 'role', 'v', 'nv', 'scr'].forEach(k => { o[k] = str(p[k], 60); });
    o.app = p.app ? 1 : 0; o.st = ['on', 'bg', 'off'].indexOf(st) >= 0 ? st : 'on'; o.t = Date.now();
    if (o.st !== 'on') o.ls = o.t;
    return o;
  }
  presSave(p) { if (p && p.dev) this.sql.exec('INSERT OR REPLACE INTO pres(dev,j,t) VALUES(?,?,?)', p.dev, JSON.stringify(p), p.t || Date.now()); }
  who() {
    const L = {}, t0 = Date.now() - 30 * DAY;
    for (const r of this.sql.exec('SELECT j FROM pres WHERE t>?', t0).toArray()) { try { const p = JSON.parse(r.j); if (p.dev) { if (p.st !== 'off') { p.st = 'off'; p.ls = p.ls || p.t; } L[p.dev] = p; } } catch (e) {} }
    for (const w of this.live()) { const x = this.att(w); if (x.p && x.p.dev) L[x.p.dev] = x.p; }
    return Object.values(L);
  }
  async webSocketClose(ws) { this.gone(ws); }
  async webSocketError(ws) { this.gone(ws); }
  gone(ws) {
    const a = this.att(ws); if (!a.a || !a.dev) return;
    a.a = 0; try { ws.serializeAttachment(a); } catch (e) {}
    if (this.live().some(w => w !== ws && this.att(w).dev === a.dev)) return;   /* the same phone is still connected */
    const p = Object.assign({}, a.p || { dev: a.dev }, { st: 'off', ls: Date.now(), t: Date.now() });
    this.presSave(p); this.bcast({ t: 'pr', p }, ws);
  }
  alarm0() { if (this.alarmOk) return; this.alarmOk = 1; this.ctx.storage.getAlarm().then(t => { if (!t) this.ctx.storage.setAlarm(Date.now() + 6 * 36e5); }).catch(() => {}); }
  async alarm() {
    const t = Date.now(); let ret = +this.kv('retAt') || 0;
    if (!ret || ret <= t) {
      this.kv('seq', this.seq);
      this.sql.exec('DELETE FROM docs WHERE t<?', t - KEEP_DAYS * DAY);
      this.sql.exec('DELETE FROM ph WHERE t<?', t - PH_DAYS * DAY);
      this.sql.exec('DELETE FROM pres WHERE t<?', t - PRES_DAYS * DAY);
      this.sql.exec('DELETE FROM phref WHERE NOT EXISTS (SELECT 1 FROM docs WHERE docs.c=phref.c AND docs.id=phref.id)');
      this.sql.exec('DELETE FROM pq WHERE t<?', t - KEEP_DAYS * DAY);         /* photos whose picture never reached the line */
      ret = t + DAY; this.kv('retAt', ret);
    }
    let next = ret;
    if (this.sheetUrl()) {
      const ok = await this.sheetFlush();
      if (this.sheetMore()) next = Math.min(next, Date.now() + (ok ? (this._big ? 5000 : SHEET_EVERY) : 4 * SHEET_EVERY));
    }
    await this.ctx.storage.setAlarm(next);
  }
  /* ---------- live Google Sheet: bills, repairs, and every photo of every step ---------- */
  cidK() { if (this._cid === undefined || !this._cid) this._cid = this.kv('cid') || ''; return this._cid; }
  sheetUrl() { try { const S = this.env.SHEETS ? JSON.parse(this.env.SHEETS) : null, c = this.cidK(); const u = (S && c && S[c]) || ''; return /^https:\/\/script\.google(usercontent)?\.com\//.test(u) || /^http:\/\/127\.0\.0\.1:\d+\//.test(u) ? u : ''; } catch (e) { return ''; } }
  sheetKey() { let k = this.kv('sheetk'); if (!k) { k = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join(''); this.kv('sheetk', k); } return k; }
  sheetMore() { return !!(this.one('SELECT 1 AS x FROM sq LIMIT 1') || (this._sv >= 2 && this.one(READY + ' LIMIT 1'))); }
  /* which sheet script is deployed: 2 knows photo books and the Parts used / Photos columns; 1 only bills and repairs */
  async sheetVer(url) {
    const at = +this.kv('svAt') || 0; let v = +this.kv('sv') || 0;
    if (v && Date.now() - at < (v >= 2 ? 6 * 36e5 : 10 * 6e4)) return (this._sv = v);
    try { const r = await fetch(url, { redirect: 'follow' }); const j = JSON.parse(await r.text()); v = +j.v || 1; } catch (e) { return (this._sv = v || 1); }
    this.kv('sv', v); this.kv('svAt', Date.now()); return (this._sv = v);
  }
  doc(c, id) { const r = this.one('SELECT d FROM docs WHERE c=? AND id=?', c, String(id)); if (!r) return null; try { return JSON.parse(r.d); } catch (e) { return null; } }
  /* every photo a record carries, with the step it shows: a photo kept on its own (ph:…), one inside the record, or a web address */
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
  mainKey(c, d) { let P = this.photosIn(c, d); if (!P.length && c === 'sale' && d.job) { const j = this.doc('jobs', d.job); if (j) P = this.photosIn('jobs', j); } return P[0] && P[0].src === 'ph' ? P[0].k : ''; }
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
  attach(row, phs) { const e = row.pe; delete row.pe; if (!e) return 0; const img = this.imgOf(e, phs); if (!img) return 0; row.img = img; return img.length; }
  sheetQ(c, id, d) {
    try {
      if (!this.sheetUrl()) return;
      const t = Date.now();
      if (c === 'ph') {
        for (const r of this.sql.exec('SELECT c,id FROM phref WHERE ph=?', id).toArray()) this.sql.exec('INSERT OR REPLACE INTO sq(c,id,t) VALUES(?,?,?)', r.c, r.id, t);
        if (!this.one('SELECT 1 AS x FROM pq WHERE k=?', id) && !this.one('SELECT 1 AS x FROM phref WHERE ph=?', id)) return;
      } else {
        if (c === 'jobs' || c === 'sale') {
          this.sql.exec('INSERT OR REPLACE INTO sq(c,id,t) VALUES(?,?,?)', c, id, t);
          const m = this.mainKey(c, d); if (m) this.sql.exec('INSERT OR IGNORE INTO phref(ph,c,id) VALUES(?,?,?)', m, c, id);
        }
        for (const e of this.photosIn(c, d)) this.sql.exec('INSERT OR IGNORE INTO pq(k,c,id,t) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM psent WHERE k=?)', e.k, c, id, t, e.k);
      }
      this.sheetKick();
    } catch (e) {}
  }
  sheetKick() { if (this._kick) return this._kick; const want = Date.now() + SHEET_EVERY;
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
  async sheetFlush() {
    const url = this.sheetUrl(); if (!url) return true;
    const sv = await this.sheetVer(url);
    if (this.kv('sheetFor') !== url || (sv >= 2 && this.kv('sheetV') !== SHEET_V)) {     /* a new sheet or a new layout: everything the line holds goes in once */
      for (const r of this.sql.exec("SELECT c,id,d,t FROM docs WHERE c IN ('jobs','sale','items','rpl')").toArray()) {
        try {
          const d = JSON.parse(r.d);
          if (r.c === 'jobs' || r.c === 'sale') { this.sql.exec('INSERT OR IGNORE INTO sq(c,id,t) VALUES(?,?,?)', r.c, r.id, r.t); const m = this.mainKey(r.c, d); if (m) this.sql.exec('INSERT OR IGNORE INTO phref(ph,c,id) VALUES(?,?,?)', m, r.c, r.id); }
          for (const e of this.photosIn(r.c, d)) this.sql.exec('INSERT OR IGNORE INTO pq(k,c,id,t) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM psent WHERE k=?)', e.k, r.c, r.id, r.t, e.k);
        } catch (e) {}
      }
      this.kv('sheetFor', url); if (sv >= 2) this.kv('sheetV', SHEET_V);
    }
    const Q = this.sql.exec('SELECT c,id,t FROM sq ORDER BY t LIMIT 60').toArray(), PQ = sv >= 2 ? this.sql.exec(READY + ' LIMIT ' + PH_BATCH).toArray() : [];
    this._big = Q.length >= 60 || PQ.length >= PH_BATCH;
    if (!Q.length && !PQ.length) return true;
    const S = this.staffMap(), J = id => this.doc('jobs', id), rows = [], done = [], sent = [], gone = []; let size = 0;
    for (const q of Q) {
      if (size > 5000000) break;
      done.push(q);
      const d = this.doc(q.c, q.id); if (!d) continue;
      const row = q.c === 'jobs' ? this.rowJob(d, S) : this.rowBill(d, J);
      if (sv < 2 && row.t === 'R') { row.v.splice(11, 2); delete row.mo; }      /* the older sheet script has no Parts used / Photos columns */
      size += this.attach(row, null); rows.push(row);
    }
    for (const q of PQ) {
      if (size > 5000000) break;
      const d = this.doc(q.c, q.id); if (!d) { gone.push(q); continue; }
      const e = this.photosIn(q.c, d).find(x => x.k === q.k); if (!e) { gone.push(q); continue; }
      const img = this.imgOf(e, null); if (!img) continue;
      const row = this.photoRow(q.c, d, e, J); row.img = img; size += img.length; rows.push(row); sent.push(q);
    }
    try {
      if (rows.length) { const j = await this.sheetPost(url, this.sheetKey(), rows); if (!j.ok) { this.kv('sheetErr', j.err); return false; } }
      for (const q of done) this.sql.exec('DELETE FROM sq WHERE c=? AND id=? AND t=?', q.c, q.id, q.t);
      for (const q of gone) this.sql.exec('DELETE FROM pq WHERE k=? AND t=?', q.k, q.t);
      for (const q of sent) { this.sql.exec('DELETE FROM pq WHERE k=? AND t=?', q.k, q.t); this.sql.exec('INSERT OR IGNORE INTO psent(k) VALUES(?)', q.k); }
      this.kv('sheetOk', Date.now()); this.kv('sheetErr', ''); return true;
    } catch (e) { this.kv('sheetErr', String((e && e.message) || e).slice(0, 200)); return false; }
  }
  /* old records and their photos, sent by the owner's phone: turned into rows and passed to the sheet at once — nothing is kept here */
  async sheetPush(b) {
    const url = this.sheetUrl(); if (!url) return { ok: 0, err: 'no sheet' };
    if ((await this.sheetVer(url)) < 2) return { ok: 0, err: 'sheet script needs its update' };
    const recs = Array.isArray(b.recs) ? b.recs.slice(0, 300) : [], phs = (b.phs && typeof b.phs === 'object') ? b.phs : {};
    const B = {}, X = {}; recs.forEach(r => { if (r && r.d && typeof r.d === 'object') { B[r.c + '/' + r.id] = r.d; const s = r.d._job; if (s && typeof s === 'object' && s.id) X[s.id] = s; delete r.d._job; } });   /* _job: a short copy of the repair a part or bill belongs to */
    const S = Object.assign({}, this.staffMap(), (b.staff && typeof b.staff === 'object') ? b.staff : {}), J = id => B['jobs/' + id] || X[id] || this.doc('jobs', id), rows = [], miss = [];
    for (const r of recs) {
      if (!r || !r.d || typeof r.d !== 'object' || ['jobs', 'sale', 'items', 'rpl'].indexOf(r.c) < 0) continue;
      const d = r.d; if (!d.id) d.id = String(r.id || '');
      if (r.c === 'jobs' || r.c === 'sale') { const row = r.c === 'jobs' ? this.rowJob(d, S) : this.rowBill(d, J); this.attach(row, phs); rows.push(row); }
      for (const e of this.photosIn(r.c, d)) { const img = this.imgOf(e, phs); if (!img) { miss.push(e.k); continue; } const row = this.photoRow(r.c, d, e, J); row.img = img; rows.push(row); }
    }
    if (!rows.length) return { ok: 1, n: 0, miss };
    try { const j = await this.sheetPost(url, this.sheetKey(), rows); return j.ok ? { ok: 1, n: rows.length, img: +j.img || 0, miss } : { ok: 0, err: j.err, miss }; }
    catch (e) { return { ok: 0, err: String((e && e.message) || e).slice(0, 200), miss }; }
  }
}
