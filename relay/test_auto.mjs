/* automatic filling: one phone at a time gets the turn; the nightly job may push with its GitHub token; "complete up to" time */
const BASE = 'http://127.0.0.1:8789', CID = 'AUTOTEST', KEY = 'tg.' + 'a'.repeat(40);
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } };
const W = ms => new Promise(r => setTimeout(r, ms));
function phone(dev) { return new Promise(res => { const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws?cid=' + CID), box = { ws, got: [] };
  ws.onmessage = e => box.got.push(JSON.parse(e.data)); ws.onopen = () => { ws.send(JSON.stringify({ t: 'hi', k: KEY, cid: CID, p: { dev }, cur: 0 })); setTimeout(() => res(box), 400); }; }); }
const last = (b, t) => b.got.filter(m => m.t === t).pop();
const st = () => fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
(async () => {
  const A = await phone('PH-A'), B = await phone('PH-B');
  A.ws.send(JSON.stringify({ t: 'lease', k: 'seed' })); await W(200); B.ws.send(JSON.stringify({ t: 'lease', k: 'seed' })); await W(200);
  ok('the first phone gets the turn, the second waits (and hears who has it)', last(A, 'lease').ok === 1 && last(B, 'lease').ok === 0 && last(B, 'lease').by === 'PH-A');
  A.ws.send(JSON.stringify({ t: 'lease', k: 'seed' })); await W(200);
  ok('the phone with the turn keeps it by asking again', last(A, 'lease').ok === 1);
  A.ws.send(JSON.stringify({ t: 'lease', k: 'seed', drop: 1 })); await W(150); B.ws.send(JSON.stringify({ t: 'lease', k: 'seed' })); await W(200);
  ok('when it is done (or gone) the other phone gets the turn', last(B, 'lease').ok === 1);
  const gh = await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', headers: { 'x-gh': 'ghs_' + 'g'.repeat(36) }, body: JSON.stringify({ store: 1, sheet: 0, recs: [{ c: 'jobs', id: 'R-1', d: { id: 'R-1', up: 5 } }] }) }).then(r => r.json());
  ok('the nightly job can push with its GitHub token', gh.ok === 1 && gh.stored === 1, gh);
  const bad = await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', headers: { 'x-gh': 'ghs_' + 'b'.repeat(36) }, body: JSON.stringify({ store: 1, sheet: 0, recs: [] }) });
  ok('…a token that does not open the repository cannot', bad.status === 403);
  const t1 = Date.now() - 3600e3; await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify({ k: KEY, store: 1, sheet: 0, recs: [], done: 1, from: t1 }) });
  const s1 = await st();
  ok('"complete up to" time is kept as given', s1.seedDone === t1, s1.seedDone);
  A.ws.send(JSON.stringify({ t: 'lease', k: 'top' })); await W(200);
  ok('the turn answer carries the copy\'s complete-up-to time (no status call needed)', last(A, 'lease').sd === t1, last(A, 'lease'));
  await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify({ k: KEY, store: 1, sheet: 0, recs: [], done: 1, from: t1 - 864e5 }) });
  ok('…an older one never moves it back', (await st()).seedDone === t1);
  /* probe: what the line lacks — nothing written */
  const post = b => fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify(Object.assign({ k: KEY }, b)) }).then(r => r.json());
  await post({ store: 1, sheet: 0, recs: [{ c: 'jobs', id: 'R-7', d: { id: 'R-7', up: 50 } }], phs: { PX1: 'data:image/jpeg;base64,AAAA' } });
  A.ws.send(JSON.stringify({ t: 'put', c: 'jobs', id: 'R-8', d: { id: 'R-8', up: 10 } })); await W(300);
  const r0 = (await st()).rowsToday;
  const pr = await post({ probe: 1, recs: [{ c: 'jobs', id: 'R-7', up: 50 }, { c: 'jobs', id: 'R-7b', up: 1 }, { c: 'jobs', id: 'R-7', up: 60 }, { c: 'jobs', id: 'R-8', up: 99 }, { c: 'vault', id: 'x', up: 1 }], phs: ['PX1', 'PX2', '../bad'] });
  ok('probe: says which records the line lacks or holds older (a live copy is never asked for)', JSON.stringify(pr.need) === JSON.stringify(['jobs/R-7b', 'jobs/R-7']), pr);
  ok('probe: says which photos the line lacks', JSON.stringify(pr.ph) === JSON.stringify(['PX2']), pr);
  ok('probe writes nothing', (await st()).rowsToday === r0);
  const np = await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify({ probe: 1, recs: [] }) });
  ok('probe needs the key', np.status === 403);
  [A, B].forEach(x => x.ws.close()); console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
