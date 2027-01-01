/* a phone that already has everything gets only the old records copied in later: the line tells it ('low'),
   it asks for that range alone (to = below what it has); the owner's "all copied" mark */
const BASE = 'http://127.0.0.1:8794', CID = 'RANGETEST', KEY = 'r'.repeat(24);
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } };
const W = ms => new Promise(r => setTimeout(r, ms));
function phone(dev, hi) { return new Promise(res => { const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws?cid=' + CID), box = { ws, got: [], docs: [] };
  ws.onmessage = e => { const m = JSON.parse(e.data); box.got.push(m); if (m.t === 'docs') box.docs.push(...m.L); if (m.t === 'doc') box.docs.push(m); };
  ws.onopen = () => { ws.send(JSON.stringify(Object.assign({ t: 'hi', k: KEY, cid: CID, p: { dev }, cur: 0, since: Date.now() - 864e5 }, hi || {}))); setTimeout(() => res(box), 500); }; }); }
const st = () => fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
const shp = b => fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify(Object.assign({ k: KEY, sheet: 0 }, b)) }).then(r => r.json());
const seed = (from, n) => { const L = []; for (let i = 0; i < n; i++) L.push({ c: 'sale', id: 'B-' + (from + i), d: { id: 'B-' + (from + i), total: i, up: 1000 + i } }); return L; };
(async () => {
  const A = await phone('DA'); let tag = 0;
  for (let i = 1; i <= 3; i++) A.ws.send(JSON.stringify({ t: 'put', c: 'jobs', id: 'R-' + i, tag: 't' + (++tag), d: { id: 'R-' + i, up: Date.now() } }));
  await W(400);
  const B = await phone('DB', { full: 1 });
  const h = B.got.find(m => m.t === 'hello'), d1 = B.got.find(m => m.t === 'docs');
  ok('hello tells the lowest seq (none copied yet: 0)', h && h.low === 0, h);
  ok('a new phone\'s full load: all 3, the last seq, and to = 0', d1 && d1.full === 1 && d1.L.length === 3 && d1.seq === 3 && d1.to === 0 && d1.low === 0, d1);
  // the owner copies old bills in: every connected phone hears the new low at once
  const s1 = await shp({ store: 1, recs: seed(100, 10) });
  await W(300);
  const lo = B.got.filter(m => m.t === 'low').pop();
  ok('copying old records in tells the phones (low = -10)', s1.stored === 10 && lo && lo.low === -10, { s1, lo });
  // B asks for just that range: below 1 (it has everything from seq 0 up)
  const n0 = B.docs.length; B.ws.send(JSON.stringify({ t: 'more', cur: lo.low - 1, full: 1, to: 1 })); await W(400);
  const d2 = B.got.filter(m => m.t === 'docs').pop();
  ok('the range holds only the 10 old bills (no live record again)', d2 && d2.to === 1 && d2.L.length === 10 && d2.L.every(x => x.seq < 0 && x.c === 'sale') && !d2.more, d2 && { n: d2.L.length, to: d2.to, more: d2.more });
  ok('…and its last seq is the last old record (-1)', d2 && d2.seq === -1, d2 && d2.seq);
  // big range in pages (400 rows a page)
  const L = seed(1000, 290), L2 = seed(1290, 290);
  await shp({ store: 1, recs: L }); await shp({ store: 1, recs: L2 });
  const lo2 = B.got.filter(m => m.t === 'low').pop();
  ok('a second copy lowers it again (-590)', lo2 && lo2.low === -590, lo2);
  let cur = lo2.low - 1, got = 0, pages = 0;
  for (let i = 0; i < 10; i++) { B.ws.send(JSON.stringify({ t: 'more', cur, full: 1, to: -10 })); await W(300); const d = B.got.filter(m => m.t === 'docs').pop(); got += d.L.length; pages++; cur = d.seq; if (!d.more) break; }
  ok('580 old bills come in ' + pages + ' pages, none twice, none already held', got === 580 && pages === 2, { got, pages });
  // a phone that was running before any copy: range from the lowest to its own cursor
  const C = await phone('DC', { cur: 3 });
  const hc = C.got.find(m => m.t === 'hello');
  C.ws.send(JSON.stringify({ t: 'more', cur: hc.low - 1, full: 1, to: 4 })); await W(300);
  let all = 0, c2 = hc.low - 1; for (let i = 0; i < 10; i++) { const d = C.got.filter(m => m.t === 'docs').pop(); all += d.L.length; if (!d.more) break; c2 = d.seq; C.ws.send(JSON.stringify({ t: 'more', cur: c2, full: 1, to: 4 })); await W(300); }
  ok('a running phone fetching its history gets old + its own range, once (593)', all === 593, all);
  // the owner's phone says "all copied"
  const s3 = await shp({ store: 1, recs: [], done: 1 }), i3 = await st();
  ok('the "all old records copied" mark is kept', s3.ok === 1 && i3.seedDone > 0 && i3.low === -590 && i3.old === 590, i3);
  [A, B, C].forEach(x => x.ws.close()); console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
