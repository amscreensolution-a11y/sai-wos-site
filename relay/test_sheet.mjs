/* backup line → Google Sheet feed, against a stand-in for the Apps Script web app (POST → 302 → JSON, like Google) */
import http from 'node:http';
const BASE = process.env.RL_HTTP || 'http://127.0.0.1:8791', CID = process.env.RL_CID || 'SHEETTEST', KEY = 'k'.repeat(24);
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } };
const W = ms => new Promise(r => setTimeout(r, ms));
const got = []; let failNext = 0;
http.createServer((req, res) => {
  if (req.method === 'POST') { let b = ''; req.on('data', c => b += c); req.on('end', () => { const j = JSON.parse(b); const n = got.push(j); res.writeHead(302, { Location: '/echo?i=' + n }); res.end(); }); return; }
  const i = +new URL(req.url, 'http://x').searchParams.get('i'); res.writeHead(200, { 'content-type': 'application/json' });
  if (!i) { res.end(JSON.stringify({ ok: 1, app: 'sai-sheet', v: 2 })); return; }
  if (failNext) { failNext--; res.end(JSON.stringify({ ok: 0, err: 'busy' })); return; }
  res.end(JSON.stringify({ ok: 1, n: (got[i - 1].rows || []).length }));
}).listen(8799, '127.0.0.1');
function phone(dev) { return new Promise(res => { const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws?cid=' + CID), box = { ws, got: [] };
  ws.onmessage = e => box.got.push(JSON.parse(e.data)); ws.onopen = () => { ws.send(JSON.stringify({ t: 'hi', k: KEY, cid: CID, p: { dev }, cur: 0, since: Date.now() - 864e5 })); setTimeout(() => res(box), 500); }; }); }
const put = (b, c, id, d) => b.ws.send(JSON.stringify({ t: 'put', c, id, tag: 't' + Math.random(), d }));
const rowOf = (id) => { for (let i = got.length - 1; i >= 0; i--) { const r = (got[i].rows || []).find(x => x.id === id); if (r) return r; } return null; };
(async () => {
  const A = await phone('DA');
  const t0 = Date.now();
  put(A, '_meta', 'main', { staff: [{ id: 'T1', name: 'Ramesh' }], settings: {}, up: t0 });
  put(A, 'ph', 'PH-a', { id: 'PH-a', d: 'data:image/jpeg;base64,' + 'A'.repeat(800), ts: t0 });
  put(A, 'jobs', 'R-0001', { id: 'R-0001', n: 1, createdAt: t0, st: 'REPAIR', tech: 'T1', pF: 'ph:PH-a', uid: 'DA~1', c: { name: 'Kaif', mob: '9000001701', brand: 'VIVO', model: 'Y20', prob: 'display', est: 1800, adv: 500 }, billed: 'B-0001', up: t0 });
  put(A, 'sale', 'B-0001', { id: 'B-0001', ts: t0, cust: 'Kaif', mob: '9000001701', model: 'VIVO Y20', items: [{ name: 'Display', qty: 1, rate: 1800 }], total: 1800, paid: 1300, due: 500, mode: 'CASH', job: 'R-0001', uid: 'DA~b1', up: t0 });
  put(A, 'jobs', 'R-0002', { id: 'R-0002', n: 2, createdAt: t0 + 1, st: 'NEW', pF: 'ph:PH-b', uid: 'DA~2', c: { name: 'Sagar', mob: '9000002222', brand: 'OPPO', model: 'A5', prob: 'battery' }, up: t0 });
  console.log('   waiting for the 30 s send…'); await W(36000);
  const r1 = rowOf('R-0001'), b1 = rowOf('B-0001'), r2 = rowOf('R-0002');
  ok('first send: both repairs and the bill reach the sheet with the shop key', got.length >= 1 && got[0].k && got[0].k.length >= 40 && r1 && b1 && r2, got.map(g => (g.rows || []).map(r => r.id)));
  ok('repair row: number, customer, mobile, phone, problem, status words, technician name, estimate, advance, bill', r1 && JSON.stringify(r1.v.slice(2, 11)) === JSON.stringify(['Kaif', '9000001701', 'VIVO Y20', 'display', 'IN REPAIR', 'Ramesh', 1800, 500, 'B-0001']), r1);
  ok('repair row carries its photo', r1 && r1.ph === 'PH-a' && /^data:image\/jpeg;base64,A+$/.test(r1.img || ''), r1 && { ph: r1.ph, img: (r1.img || '').slice(0, 30) });
  ok('bill row: items, total, paid, due, mode, DUE, repair no — and the repair\'s photo', b1 && b1.v[5] === 'Display x1 = 1800' && b1.v[6] === 1800 && b1.v[8] === 500 && b1.v[10] === 'DUE' && b1.v[11] === 'R-0001' && b1.ph === 'PH-a' && !!b1.img, b1 && b1.v);
  ok('a repair whose photo has not come yet goes without it', r2 && r2.ph === 'PH-b' && !r2.img, r2);
  const n1 = got.length;
  put(A, 'ph', 'PH-b', { id: 'PH-b', d: 'data:image/jpeg;base64,' + 'B'.repeat(500), ts: t0 });
  put(A, 'jobs', 'R-0001', { id: 'R-0001', n: 1, createdAt: t0, st: 'READY', tech: 'T1', pF: 'ph:PH-a', uid: 'DA~1', c: { name: 'Kaif', mob: '9000001701', brand: 'VIVO', model: 'Y20', prob: 'display', est: 1800, adv: 500 }, billed: 'B-0001', up: t0 + 5 });
  await W(36000);
  const u1 = rowOf('R-0001'), u2 = rowOf('R-0002');
  ok('a changed repair is sent again (status READY) — the sheet updates its row', got.length > n1 && u1 && u1.v[6] === 'READY', got.slice(n1).map(g => (g.rows || []).map(r => r.id + ':' + r.v[6])));
  ok('the late photo arrives → that repair is sent again with it', u2 && /^data:image\/jpeg;base64,B+$/.test(u2.img || ''), u2 && (u2.img || '').slice(0, 30));
  failNext = 1; const n2 = got.length;
  put(A, 'sale', 'B-0002', { id: 'B-0002', ts: t0 + 9, cust: 'Walk-in', items: [{ name: 'Glass', qty: 2, rate: 100 }], total: 200, paid: 200, due: 0, mode: 'UPI', uid: 'DA~b2', up: t0 + 9 });
  await W(36000);
  const st = await fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
  ok('sheet says no (busy): the bill stays waiting and the error is shown in the line\'s status', got.length > n2 && st.sheet && st.sheet.waiting >= 1 && st.sheet.err === 'busy', st.sheet);
  console.log('   waiting for the retry (2 min)…'); await W(130000);
  const st2 = await fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
  ok('…and goes in on the next try', st2.sheet.waiting === 0 && st2.sheet.err === '' && rowOf('B-0002') && rowOf('B-0002').v[10] === 'PAID', st2.sheet);
  A.ws.close(); console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
