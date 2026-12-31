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
const KEEP_DAYS = 10, PH_DAYS = 4, PRES_DAYS = 60, DAY = 864e5;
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
    let cid = u.searchParams.get('cid'), body = null;
    if (req.method === 'POST') { try { body = await req.json(); } catch (e) { return J({ err: 'bad json' }, 400); } cid = body && body.cid; }
    if (!okCid(cid)) return J({ err: 'bad cid' }, 400);
    const stub = env.RELAY.get(env.RELAY.idFromName(cid));
    if (u.pathname === '/ws') {
      if ((req.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return J({ err: 'websocket only' }, 426);
      return stub.fetch(req);
    }
    if ((u.pathname === '/ph' || u.pathname === '/st') && body) return stub.fetch(new Request('https://do' + u.pathname, { method: 'POST', body: JSON.stringify(body) }));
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
    let b = {}; try { b = await req.json(); } catch (e) {}
    if (!(await this.auth(b.k, b.cid))) return J({ err: 'key' }, 403);
    if (u.pathname === '/ph') { const r = this.one('SELECT d FROM ph WHERE id=?', str(b.id, 120)); return r ? new Response(r.d, { headers: { ...H, 'content-type': 'application/json' } }) : J({ err: 'none' }, 404); }
    if (u.pathname === '/st') {
      const d = this.one('SELECT COUNT(*) AS n FROM docs'), p = this.one('SELECT COUNT(*) AS n FROM ph');
      return J({ ok: 1, seq: this.seq, docs: d ? d.n : 0, ph: p ? p.n : 0, online: this.live().length, now: Date.now() });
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
      const p = this.presIn(m.p, 'on'); p.on = Date.now();
      a.a = 1; a.dev = p.dev; a.p = p; a.cols = Array.isArray(m.cols) ? m.cols.filter(c => COLS.has(c)).slice(0, 20) : null; ws.serializeAttachment(a);
      this.presSave(p);
      this.send(ws, { t: 'hello', seq: this.seq, now: Date.now(), nums: this.nums(), fresh: this.seq === 0 });
      this.send(ws, { t: 'who', L: this.who(), now: Date.now() });
      this.backlog(ws, a, +m.cur || 0, +m.since || 0);
      this.bcast({ t: 'pr', p }, ws);
      this.alarm0();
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
    if (c === 'ph') { this.sql.exec('INSERT OR REPLACE INTO ph(id,d,t) VALUES(?,?,?)', id, js, t); this.send(ws, { t: 'ack', c, id, tag: m.tag }); return; }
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
    const t = Date.now();
    this.kv('seq', this.seq);
    this.sql.exec('DELETE FROM docs WHERE t<?', t - KEEP_DAYS * DAY);
    this.sql.exec('DELETE FROM ph WHERE t<?', t - PH_DAYS * DAY);
    this.sql.exec('DELETE FROM pres WHERE t<?', t - PRES_DAYS * DAY);
    await this.ctx.storage.setAlarm(t + DAY);
  }
}
