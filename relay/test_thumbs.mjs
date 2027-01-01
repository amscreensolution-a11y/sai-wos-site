/* photo previews: a phone puts one → every other phone gets it live; a new phone gets all of them in pages; the owner's
   old-data push brings previews too; previews never go into the records table; wrong ones refused */
const BASE = 'http://127.0.0.1:8790', CID = 'THUMBTEST', KEY = 'tg.' + 't'.repeat(40);
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } };
const W = ms => new Promise(r => setTimeout(r, ms));
const img = (c, n) => 'data:image/jpeg;base64,' + c.repeat(n || 3000);
function phone(dev, hi) { return new Promise(res => { const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws?cid=' + CID), box = { ws, got: [] };
  ws.onmessage = e => box.got.push(JSON.parse(e.data));
  ws.onopen = () => { ws.send(JSON.stringify(Object.assign({ t: 'hi', k: KEY, cid: CID, p: { dev }, cur: 0 }, hi || {}))); setTimeout(() => res(box), 500); }; }); }
const st = () => fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
(async () => {
  const A = await phone('A'), B = await phone('B');
  ok('hello says there are no previews yet', A.got.find(m => m.t === 'hello').thTop === 0);
  A.ws.send(JSON.stringify({ t: 'put', c: 'th', id: 'PH-1', tag: 'x1', d: { id: 'PH-1', d: img('A') } })); await W(300);
  const ack = A.got.find(m => m.t === 'ack' && m.id === 'PH-1'), live = B.got.find(m => m.t === 'th');
  ok('a preview put by one phone reaches the others live', ack && !ack.big && live && live.L[0].id === 'PH-1' && live.L[0].d === img('A'), { ack, live: live && live.L.length });
  A.ws.send(JSON.stringify({ t: 'put', c: 'th', id: 'BIG', tag: 'x2', d: { id: 'BIG', d: img('Z', 40000) } }));
  A.ws.send(JSON.stringify({ t: 'put', c: 'th', id: 'BAD', tag: 'x3', d: { id: 'BAD', d: 'hello' } })); await W(300);
  ok('a preview that is too big or not a picture is refused', A.got.filter(m => m.t === 'ack' && m.big && (m.id === 'BIG' || m.id === 'BAD')).length === 2);
  for (let i = 0; i < 450; i++) A.ws.send(JSON.stringify({ t: 'put', c: 'th', id: 'PH-B' + i, tag: 'b' + i, d: { id: 'PH-B' + i, d: img('B', 2500) } }));
  await W(1500);
  const sh = await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify({ k: KEY, store: 1, sheet: 0, recs: [{ c: 'th', id: 'X', d: { id: 'X' } }], phs: {}, ths: { 'PH-OLD1': img('O'), 'PH-OLD2': img('Q'), 'bad id!': img('R') } }) }).then(r => r.json());
  await W(300);
  ok('the owner\'s old-data push brings previews (bad ids skipped), and live phones get them', sh.ok === 1 && B.got.some(m => m.t === 'th' && m.L.some(x => x.id === 'PH-OLD2')), sh);
  const C = await phone('C'); const h = C.got.find(m => m.t === 'hello');
  ok('a new phone\'s hello says how far the previews go', h.thTop >= 453, h.thTop);
  let rid = 0, all = [], pages = 0;
  for (let i = 0; i < 20; i++) { C.ws.send(JSON.stringify({ t: 'thm', rid })); await W(250); const p = C.got.filter(m => m.t === 'ths').pop(); all.push(...p.L); pages++; rid = p.rid; if (!p.more) break; }
  const ids = new Set(all.map(x => x.id));
  ok('…and gets every preview in ' + pages + ' pages (453), none twice', ids.size === 453 && all.length === 453 && ids.has('PH-1') && ids.has('PH-OLD1') && !ids.has('BIG'), { n: all.length, u: ids.size, pages });
  const C2 = await phone('C2'); C2.ws.send(JSON.stringify({ t: 'thm', rid })); await W(250);
  ok('a phone that has them all gets nothing again', C2.got.filter(m => m.t === 'ths').pop().L.length === 0);
  const s = await st();
  ok('the line counts the previews; none went into the records', s.th === 453 && s.docs === 0, s);
  [A, B, C, C2].forEach(x => x.ws.close()); console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
