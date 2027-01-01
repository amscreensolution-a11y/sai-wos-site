/* the line with the older sheet script still live (v1): bills and repairs as before, photos wait, old-data push says the script needs its update */
import http from 'node:http';
const BASE = 'http://127.0.0.1:8794', CID = 'OLDSCRIPT', KEY = 'k'.repeat(24);
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } };
const W = ms => new Promise(r => setTimeout(r, ms)); const got = [];
http.createServer((req, res) => {
  if (req.method === 'POST') { let b = ''; req.on('data', c => b += c); req.on('end', () => { got.push(JSON.parse(b)); res.writeHead(302, { Location: '/r?i=' + got.length }); res.end(); }); return; }
  const i = +new URL(req.url, 'http://x').searchParams.get('i'); res.writeHead(200, { 'content-type': 'application/json' });
  res.end(i ? JSON.stringify({ ok: 1, n: got[i - 1].rows.length }) : JSON.stringify({ ok: 1, app: 'sai-sheet', v: 1 }));
}).listen(8795, '127.0.0.1');
const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws?cid=' + CID); await new Promise(r => ws.onopen = r);
ws.send(JSON.stringify({ t: 'hi', k: KEY, cid: CID, p: { dev: 'D1' }, cur: 0, since: Date.now() - 864e5 })); await W(400);
const t0 = Date.UTC(2026, 11, 31, 6);
ws.send(JSON.stringify({ t: 'put', c: 'ph', id: 'PH-9', tag: 'p', d: { id: 'PH-9', d: 'data:image/jpeg;base64,' + 'Q'.repeat(100), ts: t0 } }));
ws.send(JSON.stringify({ t: 'put', c: 'jobs', id: 'R-0001', tag: 'a', d: { id: 'R-0001', n: 1, createdAt: t0, st: 'NEW', uid: 'D1~1', pF: 'ph:PH-9', photos: [{ t: 'PART GIVEN: X', d: 'ph:PH-9b' }], parts: [{ name: 'X', qty: 1, status: 'RECEIVED' }], c: { name: 'Kaif' }, up: t0 } }));
await W(36000);
const rows = got.flatMap(g => g.rows), r = rows.find(x => x.id === 'R-0001');
ok('older sheet script: the repair goes as before (12 values, no new columns) with its main photo', r && r.v.length === 12 && r.v[11] === t0 && !('mo' in r) && r.img, r && r.v);
ok('…and no photo rows are sent to it', !rows.some(x => x.t === 'P'), rows.map(x => x.t + ':' + x.id));
const st = await fetch(BASE + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
ok('nothing waits; the photos go when the new script is live (the line then sends everything again)', st.sheet.photos === 0 && st.sheet.waiting === 0, st.sheet);
const s = await fetch(BASE + '/shp?cid=' + CID, { method: 'POST', body: JSON.stringify({ k: KEY, recs: [{ c: 'jobs', id: 'R-9', d: { id: 'R-9', createdAt: t0 } }] }) }).then(r => r.json());
ok('old-data push is refused with a clear reason until the script is updated', s.ok === 0 && s.err === 'sheet script needs its update', s);
ws.close(); console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
