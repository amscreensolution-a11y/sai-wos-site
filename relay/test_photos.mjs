/* backup line → sheet: every photo of every step, parts used, and the old-data pass-through (/shp) */
import http from 'node:http';
const BASE = process.env.RL_HTTP || 'http://127.0.0.1:8793', CID = 'PHOTOTEST', KEY = 'k'.repeat(24);
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } };
const W = ms => new Promise(r => setTimeout(r, ms));
const got = [], VER = { v: +(process.env.SV || 2), n: 0 };
http.createServer((req, res) => {
  if (req.method === 'POST') { let b = ''; req.on('data', c => b += c); req.on('end', () => { const j = JSON.parse(b); got.push(j); res.writeHead(302, { Location: '/r?i=' + got.length }); res.end(); }); return; }
  const i = +new URL(req.url, 'http://x').searchParams.get('i'); res.writeHead(200, { 'content-type': 'application/json' });
  if (!i) { VER.n++; res.end(JSON.stringify({ ok: 1, app: 'sai-sheet', v: VER.v })); return; }
  res.end(JSON.stringify({ ok: 1, n: (got[i - 1].rows || []).length, img: (got[i - 1].rows || []).filter(r => r.img).length }));
}).listen(8797, '127.0.0.1');
const rows = () => got.flatMap(g => g.rows || []);
const last = id => { const L = rows().filter(r => r.id === id); return L[L.length - 1] || null; };
const count = id => rows().filter(r => r.id === id).length;
function phone(dev) { return new Promise(res => { const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws?cid=' + CID), box = { ws, got: [] };
  ws.onmessage = e => box.got.push(JSON.parse(e.data)); ws.onopen = () => { ws.send(JSON.stringify({ t: 'hi', k: KEY, cid: CID, p: { dev }, cur: 0, since: Date.now() - 864e5 })); setTimeout(() => res(box), 500); }; }); }
const put = (b, c, id, d) => b.ws.send(JSON.stringify({ t: 'put', c, id, tag: 't' + Math.random(), d }));
const img = ch => 'data:image/jpeg;base64,' + ch.repeat(300);
(async () => {
  const A = await phone('DA'), t0 = Date.UTC(2026, 11, 31, 6, 0);
  put(A, '_meta', 'main', { staff: [{ id: 'T1', name: 'Ramesh' }], up: t0 });
  put(A, 'jobs', 'R-0001', { id: 'R-0001', n: 1, createdAt: t0, st: 'REPAIR', tech: 'T1', by: 'Desk', uid: 'DA~1', pF: 'ph:PH-1', pB: img('B'),
    photos: [{ t: 'PART GIVEN: Display', ts: t0 + 6e4, by: 'Desk', d: 'ph:PH-2' }, { t: 'READY PHOTO', ts: t0 + 9e4, by: 'Ramesh', d: 'https://example.com/ready.jpg' }],
    parts: [{ name: 'Display', qty: 1, status: 'INSTALLED' }, { name: 'Battery', qty: 2, status: 'RETURN_REQ' }], c: { name: 'Kaif', mob: '9000001701', brand: 'VIVO', model: 'Y20' }, billed: 'B-0001', up: t0 });
  put(A, 'ph', 'PH-2', { id: 'PH-2', d: img('2'), ts: t0 });
  put(A, 'items', 'I-0001', { id: 'I-0001', name: 'Battery', qty: 1, jid: 'R-0001', by: 'Desk', out: t0 + 1e5, photo: img('I'), photoRecv: '', photoBack: '', up: t0 });
  put(A, 'sale', 'B-0001', { id: 'B-0001', ts: t0 + 2e5, cust: 'Kaif', items: [{ name: 'Display', qty: 1, rate: 1800 }], total: 1800, paid: 1800, due: 0, job: 'R-0001', photo: 'ph:PH-3', uid: 'DA~b1', up: t0 });
  put(A, 'rpl', 'RP-1', { id: 'RP-1', name: 'Combo', brand: 'OPPO', qty: 1, party: 'KDM', ph: ['ph:PH-4'], ts: t0 + 3e5, by: 'Desk', up: t0 });
  put(A, 'ph', 'PH-4', { id: 'PH-4', d: img('4'), ts: t0 });
  console.log('   waiting for the 30 s send…'); await W(36000);
  const r1 = last('R-0001');
  ok('repair row: parts used with their step, and the photo count', r1 && r1.v[11] === 'Display ×1 FITTED\nBattery ×2 RETURN ASKED' && r1.v[12] === 4 && r1.v[13] === t0 && r1.mo === '2026-12', r1 && r1.v.slice(10));
  const pB = last('in-jobs-R-0001-B'), p2 = last('PH-2'), pu = last('u-jobs-R-0001-1');
  ok('photo kept inside the record goes as its own row (INTAKE BACK)', pB && pB.t === 'P' && pB.v[4] === 'INTAKE BACK' && pB.v[0] === 'R-0001' && pB.v[1] === 'B-0001' && pB.v[2] === 'Kaif' && pB.v[3] === 'VIVO Y20' && pB.img === img('B') && pB.mo === '2026-12', pB && pB.v);
  ok('part photo row: step, time, who, and its picture', p2 && p2.v[4] === 'PART GIVEN: Display' && p2.v[5] === t0 + 6e4 && p2.v[6] === 'Desk' && p2.v[7] === t0 && p2.img === img('2'), p2 && p2.v);
  ok('a photo kept at a web address goes with that address', pu && pu.img === 'https://example.com/ready.jpg' && pu.v[4] === 'READY PHOTO', pu);
  ok('photo whose picture has not reached the line waits (intake front, bill photo)', !last('PH-1') && !last('PH-3'));
  const it = last('in-items-I-0001-S');
  ok('part sent inside: its photo row carries the repair, customer and phone', it && it.v[0] === 'R-0001' && it.v[2] === 'Kaif' && it.v[3] === 'VIVO Y20' && it.v[4] === 'PART SENT: Battery ×1' && it.img === img('I'), it && it.v);
  const rp = last('PH-4');
  ok('replacement part photo row', rp && rp.v[4] === 'REPLACEMENT RP-1: Combo ×1' && rp.v[2] === 'KDM', rp && rp.v);
  const b1 = last('B-0001');
  ok('bill row keeps its own first photo id (PH-3) even before the picture comes', b1 && b1.ph === 'PH-3' && !b1.img, b1 && { ph: b1.ph, img: !!b1.img });
  const before = rows().length;
  put(A, 'ph', 'PH-1', { id: 'PH-1', d: img('1'), ts: t0 }); put(A, 'ph', 'PH-3', { id: 'PH-3', d: img('3'), ts: t0 });
  put(A, 'jobs', 'R-0001', { id: 'R-0001', n: 1, createdAt: t0, st: 'READY', tech: 'T1', by: 'Desk', uid: 'DA~1', pF: 'ph:PH-1', pB: img('B'),
    photos: [{ t: 'PART GIVEN: Display', ts: t0 + 6e4, by: 'Desk', d: 'ph:PH-2' }, { t: 'READY PHOTO', ts: t0 + 9e4, by: 'Ramesh', d: 'https://example.com/ready.jpg' }],
    parts: [{ name: 'Display', qty: 1, status: 'INSTALLED' }], c: { name: 'Kaif', mob: '9000001701', brand: 'VIVO', model: 'Y20' }, billed: 'B-0001', up: t0 + 5 });
  await W(36000);
  const f1 = last('PH-1'), f3 = last('PH-3');
  ok('late pictures arrive → their photo rows go (INTAKE FRONT, BILL)', f1 && f1.v[4] === 'INTAKE FRONT' && f1.img === img('1') && f3 && f3.v[4] === 'BILL B-0001' && f3.img === img('3'), { f1: f1 && f1.v, f3: f3 && f3.v });
  ok('the repair row now has its main photo, and its new status', last('R-0001').img === img('1') && last('R-0001').v[6] === 'READY');
  ok('photos already in the sheet are not sent again when the repair changes', count('PH-2') === 1 && count('in-jobs-R-0001-B') === 1, { ph2: count('PH-2'), inB: count('in-jobs-R-0001-B') });
  const st = await fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
  ok('nothing left waiting on the line', st.sheet.waiting === 0 && st.sheet.photos === 0, st.sheet);
  // old data from the owner's phone: passed straight through
  const n0 = got.length;
  const old = { id: 'R-0100', n: 100, createdAt: Date.UTC(2026, 10, 3, 6), st: 'DELIVERED', tech: 'T9', by: 'Desk', pF: 'ph:OLD-1', photos: [{ t: 'PART INSTALLED: Battery', ts: Date.UTC(2026, 10, 3, 9), by: 'Raj', d: img('O') }, { t: 'READY PHOTO', ts: 1, by: 'Raj', d: 'ph:OLD-GONE' }], parts: [{ name: 'Battery', qty: 1, status: 'INSTALLED' }], c: { name: 'Old cust', brand: 'REDMI', model: '9A' } };
  const r = await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify({ k: KEY, staff: { T9: 'Raj' }, recs: [{ c: 'jobs', id: 'R-0100', d: old }, { c: 'sale', id: 'B-0100', d: { id: 'B-0100', ts: Date.UTC(2026, 10, 4), cust: 'Old cust', total: 500, due: 0, job: 'R-0100' } }], phs: { 'OLD-1': img('X') } }) }).then(r => r.json());
  ok('/shp answers at once: rows sent, and which photos it did not get', r.ok === 1 && r.n === 4 && JSON.stringify(r.miss) === '["OLD-GONE"]', r);
  const g = got[n0], ids = (g && g.rows || []).map(x => x.id + ':' + x.t).join();
  ok('…one send to the sheet: the repair, its bill, and its two photos', got.length === n0 + 1 && ids === 'R-0100:R,OLD-1:P,in-jobs-R-0100-0:P,B-0100:B', ids);
  const or = g.rows[0], ob = g.rows[3];
  ok('old repair row: technician name from the phone, November month, main photo', or.v[7] === 'Raj' && or.mo === '2026-11' && or.img === img('X') && or.v[11] === 'Battery ×1 FITTED' && or.v[12] === 3, or.v);
  ok('old bill row takes its repair\'s photo from the same send', ob.img === img('X') && ob.ph === 'OLD-1', { ph: ob.ph, img: !!ob.img });
  const st2 = await fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
  ok('/shp keeps nothing on the line', st2.docs === st.docs && st2.sheet.waiting === 0 && st2.sheet.photos === 0, { before: st.docs, after: st2.docs, s: st2.sheet });
  const bad = await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify({ k: 'x'.repeat(24), recs: [] }) });
  ok('/shp with a wrong key is refused', bad.status === 403);
  // old record copied AND sent to the sheet while one of its photos is nowhere yet: it goes to the sheet by itself when it arrives
  const n1 = got.length;
  const r3 = await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify({ k: KEY, store: 1, recs: [{ c: 'jobs', id: 'R-0200', d: { id: 'R-0200', n: 200, createdAt: Date.UTC(2026, 10, 5), st: 'DELIVERED', photos: [{ t: 'READY PHOTO', ts: 2, by: 'Raj', d: 'ph:OLD-G2' }], up: 5 } }] }) }).then(r => r.json());
  const st3 = await fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
  ok('a photo nobody has yet waits on the line for the sheet', r3.ok === 1 && JSON.stringify(r3.miss) === '["OLD-G2"]' && st3.sheet.photos === 1, { r3, s: st3.sheet });
  await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify({ k: KEY, store: 1, sheet: 0, recs: [], phs: { 'OLD-G2': img('G') } }) });
  for (let i = 0; i < 50 && !rows().some(x => x.id === 'OLD-G2' && x.img); i++) await W(1000);
  const g2 = rows().find(x => x.id === 'OLD-G2' && x.img), r2 = rows().filter(x => x.id === 'R-0200').pop();
  const st4 = await fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
  ok('…when the nightly job brings it, the sheet gets the photo row by itself (and the repair row its photo)', !!g2 && g2.img === img('G') && r2 && r2.img === img('G'), g2 ? { id: g2.id, v: g2.v } : { sends: got.length - n1, ids: got.slice(n1).map(x => (x.rows || []).map(r => r.id)), s: st4.sheet });
  A.ws.close(); console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
