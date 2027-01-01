/* full Cloudflare copy: old records copied in (seq below 0), new phones get everything, running phones are not sent old ones,
   photos copied in, nightly-backup export with its own key, sync-speed stamps, few writes */
const BASE = 'http://127.0.0.1:8792', CID = 'FULLTEST', KEY = 'k'.repeat(24), BK = 'b'.repeat(32);
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } };
const W = ms => new Promise(r => setTimeout(r, ms));
function phone(dev, hi) { return new Promise(res => { const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws?cid=' + CID), box = { ws, got: [], docs: [] };
  ws.onmessage = e => { const m = JSON.parse(e.data); box.got.push(m); if (m.t === 'docs') box.docs.push(...m.L); if (m.t === 'doc') box.docs.push(m); };
  ws.onopen = () => { ws.send(JSON.stringify(Object.assign({ t: 'hi', k: KEY, cid: CID, p: { dev }, cur: 0, since: Date.now() - 864e5 }, hi || {}))); setTimeout(() => res(box), 600); }; }); }
const st = () => fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
const shp = b => fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify(Object.assign({ k: KEY }, b)) }).then(r => r.json());
(async () => {
  const A = await phone('DA'), t0 = Date.now();
  let tag = 0; const put = (c, id, d) => A.ws.send(JSON.stringify({ t: 'put', c, id, tag: 'a' + (++tag), d }));
  put('jobs', 'R-0500', { id: 'R-0500', n: 500, uid: 'DA~1', createdAt: t0, st: 'NEW', up: t0 });
  put('party', 'P1', { id: 'P1', name: 'KDM', up: t0 });
  await W(500);
  const ack = A.got.find(m => m.t === 'ack' && m.id === 'R-0500');
  ok('ack carries the line\'s time (for the sync-speed meter)', ack && ack.st > 0 && ack.seq === 1, ack);
  const B = await phone('DB', { cur: 2 });
  put('jobs', 'R-0501', { id: 'R-0501', n: 501, uid: 'DA~2', createdAt: t0, st: 'NEW', up: t0 }); await W(400);
  const live = B.got.find(m => m.t === 'doc' && m.id === 'R-0501');
  ok('a live change carries the line\'s time too', live && live.ts > 0, live && { ts: live.ts });
  // old records from the owner's phone, into the copy (no sheet here)
  const old = []; for (let i = 0; i < 30; i++) old.push({ c: 'jobs', id: 'R-' + (100 + i), d: { id: 'R-' + (100 + i), n: 100 + i, createdAt: t0 - 60 * 864e5, st: 'DELIVERED', up: t0 - 50 * 864e5 } });
  old.push({ c: 'jobs', id: 'R-0500', d: { id: 'R-0500', n: 500, st: 'OLDER COPY', up: t0 - 99 * 864e5 } });
  old.push({ c: 'sale', id: 'B-0100', d: { id: 'B-0100', ts: t0 - 60 * 864e5, total: 100, up: t0 - 60 * 864e5 } }, { c: 'stock', id: 'S1', d: { id: 'S1', qty: 4, up: t0 - 9e8 } }, { c: 'ph', id: 'X', d: {} });
  const s1 = await shp({ store: 1, sheet: 0, recs: old, phs: { 'OLD-PH-1': 'data:image/jpeg;base64,' + 'Z'.repeat(50), 'bad id!': 'data:image/jpeg;base64,AA' } });
  ok('old records go into the copy (the newer live R-0500 is kept; photos copied; bad ids skipped)', s1.ok === 1 && s1.stored === 33 && s1.capped === 0, s1);
  const info = await st();
  ok('the copy now holds the old records below seq 0', info.old === 32 && info.docs === 35 && info.ph === 1, info);
  const s2 = await shp({ store: 1, sheet: 0, recs: [{ c: 'jobs', id: 'R-100', d: { id: 'R-100', st: 'NEWER OLD', up: t0 - 10 * 864e5 } }, { c: 'jobs', id: 'R-101', d: { id: 'R-101', st: 'STALE', up: t0 - 90 * 864e5 } }] });
  ok('copying again: a newer old copy replaces, a staler one does not', s2.stored === 1, s2);
  const fill = []; for (let i = 0; i < 60; i++) fill.push({ c: 'msg', id: 'M' + i, d: { id: 'M' + i, up: 5 } });
  await shp({ store: 1, sheet: 0, recs: fill });
  const s3 = await shp({ store: 1, sheet: 0, recs: [{ c: 'jobs', id: 'R-0900', d: { id: 'R-0900', up: 1 } }] });
  ok('the daily limit for copying old data (200 rows in this test) stops it with a clear answer', s3.ok === 1 && s3.capped === 1 && s3.stored === 0, s3);
  // a new phone asks for everything; a running phone does not get old records
  const C = await phone('DC', { full: 1, cur: 0 });
  for (let i = 0; i < 20; i++) { const last = C.got.filter(m => m.t === 'docs').pop(); if (!last || !last.more) break; C.ws.send(JSON.stringify({ t: 'more', cur: last.seq, full: 1 })); await W(300); }
  const ids = new Set(C.docs.map(d => d.c + '/' + d.id));
  const NN = (await st()).docs;
  ok('a new phone gets every record: old ones and live ones (' + NN + ')', ids.size === NN && ids.has('jobs/R-129') && ids.has('jobs/R-0501') && ids.has('stock/S1') && ids.has('party/P1'), { n: ids.size });
  ok('…and the live R-0500, not the older copy', C.docs.find(d => d.id === 'R-0500').d.st === 'NEW');
  const B2 = await phone('DB2', { cur: 3 });
  ok('a running phone reconnecting does not get the old records', !B2.docs.some(d => d.seq < 0), B2.docs.map(d => d.id));
  const ph = await fetch(BASE + '/ph', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY, id: 'OLD-PH-1' }) }).then(r => r.json());
  ok('a copied photo is there for any phone', ph && /^data:image/.test(ph.d), ph);
  // nightly backup export
  const bad = await fetch(BASE + '/export?cid=' + CID + '&k=wrongwrongwrongwrongwrongwrong&c=jobs');
  ok('export refuses a wrong backup key', bad.status === 403);
  const hk = await fetch(BASE + '/export?cid=HASHTEST&k=' + 'h'.repeat(32)), hw = await fetch(BASE + '/export?cid=HASHTEST&k=' + 'h'.repeat(31) + 'x');
  ok('a backup key kept only as its fingerprint works, a wrong one is refused', hk.status === 200 && hw.status === 403, { hk: hk.status, hw: hw.status });
  const sum = await fetch(BASE + '/export?cid=' + CID + '&k=' + BK).then(r => r.json());
  ok('export lists what the copy holds', sum.ok === 1 && sum.colls.find(x => x.c === 'jobs').n === 32 && sum.ph === 1, sum);
  let all = [], after = '';
  for (let i = 0; i < 10; i++) { const r = await fetch(BASE + '/export?cid=' + CID + '&k=' + BK + '&c=jobs&n=7&after=' + encodeURIComponent(after)).then(r => r.json()); all.push(...r.L); if (!r.next) break; after = r.next; }
  ok('export pages through every repair', all.length === 32 && new Set(all.map(x => x.id)).size === 32 && all.every(x => x.d && x.d.id === x.id), all.length);
  const ex = await fetch(BASE + '/export?cid=' + CID + '&k=' + BK + '&c=ph').then(r => r.json());
  ok('export of photos', ex.L.length === 1 && ex.L[0].id === 'OLD-PH-1' && /^data:image/.test(ex.L[0].d.d), ex);
  const x1 = await fetch(BASE + '/export?cid=' + CID + '&k=' + BK + '&c=ph&rid=0').then(r => r.json());
  A.ws.send(JSON.stringify({ t: 'put', c: 'ph', id: 'NEW-PH-2', tag: 'p2', d: { id: 'NEW-PH-2', d: 'data:image/jpeg;base64,QQ' } })); await W(300);
  const x2 = await fetch(BASE + '/export?cid=' + CID + '&k=' + BK + '&c=ph&rid=' + x1.rid).then(r => r.json());
  ok('nightly backup: photos by arrival, the next night only the new one', x1.L.length === 1 && x1.rid > 0 && !x1.more && x2.L.length === 1 && x2.L[0].id === 'NEW-PH-2' && x2.rid > x1.rid, { x1: { n: x1.L.length, rid: x1.rid }, x2: { n: x2.L.length, rid: x2.rid } });
  // few writes: 30 screen changes do not rewrite "last seen" each time
  const w0 = (await st()).rowsToday;
  for (let i = 0; i < 30; i++) A.ws.send(JSON.stringify({ t: 'st', p: { dev: 'DA', st: 'on', scr: 'S' + i } }));
  await W(800);
  const w1 = (await st()).rowsToday;
  ok('screen changes are shared live but hardly written (rows written: ' + (w1 - w0) + ')', w1 - w0 <= 4 && B.got.filter(m => m.t === 'pr').length >= 30, { w0, w1, pr: B.got.filter(m => m.t === 'pr').length });
  ok('the line counts its rows written today', w1 > 0, w1);
  [A, B, B2, C].forEach(x => x.ws.close()); console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
