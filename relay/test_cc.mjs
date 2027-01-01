/* company code / staff invites on the line */
import { createHash } from 'node:crypto';
const BASE = process.env.RL_HTTP || 'http://127.0.0.1:8789', CID = 'CCTEST', KEY = 'k'.repeat(24), sha = t => createHash('sha256').update(t).digest('hex'); let P = 0, F = 0;
const ok = (n, c, x) => { c ? P++ : F++; console.log((c ? '  ok  ' : '  FAIL ') + n + (c ? '' : ' ' + JSON.stringify(x))); }, W = ms => new Promise(r => setTimeout(r, ms));
const dev = b => fetch(BASE + '/dev', { method: 'POST', body: JSON.stringify(Object.assign({ cid: CID }, b)) }).then(r => r.json());
const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws?cid=' + CID), got = []; ws.onmessage = e => got.push(JSON.parse(e.data)); await new Promise(r => ws.onopen = r);
const H = sha('company'), I = sha('invite'), X = sha('old'), L = [[H, 0], [I, Date.now() + 1e6], [X, Date.now() - 1e3]].map(([h, exp]) => ({ h: sha('cc:' + CID + ':' + h), enc: 'E' + exp, iv: 'iv', exp }));
ws.send(JSON.stringify({ t: 'cc', L })); await W(200); const n0 = await dev({ op: 'cc', dev: 'P-0', h: sha('dv:0'), ch: H }); ok('a phone without the key cannot leave codes', n0.err === 'none', n0);
ws.send(JSON.stringify({ t: 'hi', k: KEY, cid: CID, p: { dev: 'O' }, cur: 0 })); await W(400); ws.send(JSON.stringify({ t: 'cc', L })); await W(300);
const a = await dev({ op: 'cc', dev: 'P-1', h: sha('dv:1'), ch: H }), a2 = await dev({ op: 'cc', dev: 'P-2', h: sha('dv:2'), ch: H }); ok('company code works, again and again', a.ok && a.via === 'companycode' && a2.ok, a);
const i = await dev({ op: 'cc', dev: 'P-3', h: sha('dv:3'), ch: I }); ws.send(JSON.stringify({ t: 'cc', L })); await W(300); const i2 = await dev({ op: 'cc', dev: 'P-4', h: sha('dv:4'), ch: I }); ok('an invite works once, also after the office phone leaves the list again', i.ok && i.via === 'joincode' && i2.err === 'wrong', [i, i2]);
ok('an expired invite is refused', (await dev({ op: 'cc', dev: 'P-5', h: sha('dv:5'), ch: X })).err === 'wrong'); ok('a wrong code is refused', (await dev({ op: 'cc', dev: 'P-6', h: sha('dv:6'), ch: sha('zz') })).err === 'wrong');
ws.send(JSON.stringify({ t: 'cc', L: [] })); await W(300); ok('a changed company code stops working', (await dev({ op: 'cc', dev: 'P-7', h: sha('dv:7'), ch: H })).err === 'none'); let s = 0; for (let k = 0; k < 12; k++) if ((await dev({ op: 'cc', dev: 'P-8', h: sha('dv:8'), ch: sha('g' + k) })).err === 'slow') s++; ok('guessing is stopped', s > 0, s);
ok('the owner sees who joined', got.some(m => m.t === 'devreq' && m.d.id === 'P-1' && m.d.st === 'ALLOWED')); console.log('PASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
