/* protocol test against the local relay (wrangler dev on 127.0.0.1:8787) */
const BASE = process.env.RL_HTTP || 'http://127.0.0.1:8787', U = BASE.replace(/^http/, 'ws') + '/ws?cid=', H = BASE, SLOW = +process.env.RL_SLOW || 1;
const CID = 'T' + Date.now().toString(36).toUpperCase(), KEY = 'k'.repeat(20) + Math.random().toString(36).slice(2);
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x ? '  ' + JSON.stringify(x).slice(0, 300) : '')); } };
const W = ms => new Promise(r => setTimeout(r, ms * SLOW));
function phone(dev, key, extra) {
  return new Promise((res) => {
    const ws = new WebSocket(U + CID), box = { ws, got: [], dev };
    ws.onmessage = e => { const m = JSON.parse(e.data); box.got.push(m); };
    ws.onclose = e => { box.closed = e.code; };
    ws.onopen = () => { ws.send(JSON.stringify(Object.assign({ t: 'hi', k: key || KEY, cid: CID, p: { dev, nm: dev + '-name', role: 'billing', st: 'on' }, cur: 0, since: Date.now() - 864e5 }, extra || {}))); setTimeout(() => res(box), 400 * SLOW); };
  });
}
const last = (b, t) => b.got.filter(m => m.t === t).slice(-1)[0];
const all = (b, t) => b.got.filter(m => m.t === t);
(async () => {
  const A = await phone('DA'); const B = await phone('DB');
  ok('A says hello (first key accepted)', !!last(A, 'hello') && last(A, 'hello').fresh === true, A.got);
  ok('B joins with the same key', !!last(B, 'hello'));
  ok('A is told B came online', all(A, 'pr').some(m => m.p.dev === 'DB' && m.p.st === 'on'), A.got);
  const X = await phone('DX', 'w'.repeat(24));
  ok('a wrong key is refused', !!last(X, 'bad') && X.closed === 4003, X.got);
  A.ws.send(JSON.stringify({ t: 'put', c: 'jobs', id: 'R-0101', tag: 't1', d: { id: 'R-0101', n: 101, uid: 'DA~1', c: { name: 'Ravi' }, up: 1 } })); await W(300);
  ok('A put → ack with seq', last(A, 'ack') && last(A, 'ack').tag === 't1' && last(A, 'ack').seq === 1, A.got.slice(-2));
  ok('B gets the record at once', last(B, 'doc') && last(B, 'doc').id === 'R-0101' && last(B, 'doc').d.c.name === 'Ravi', B.got.slice(-2));
  ok('A does not get its own record back', !all(A, 'doc').length);
  ok('number counter follows R-0101', all(B, 'nums').some(m => m.N.R === 101), B.got.slice(-3));
  B.ws.send(JSON.stringify({ t: 'put', c: 'jobs', id: 'R-0101', tag: 't2', d: { id: 'R-0101', n: 101, uid: 'DB~9', c: { name: 'Sita' }, up: 2 } })); await W(300);
  const cl = last(B, 'clash');
  ok('B made the same number with another job → clash with A\'s record (B moves on)', cl && cl.id === 'R-0101' && cl.d.c.name === 'Ravi' && cl.tag === 't2', B.got.slice(-2));
  ok('A never sees B\'s clashing job', all(A, 'doc').length === 0);
  B.ws.send(JSON.stringify({ t: 'put', c: 'jobs', id: 'R-0101', tag: 't3', d: { id: 'R-0101', n: 101, uid: 'DA~1', c: { name: 'Ravi K' }, up: 3 } })); await W(300);
  ok('an edit of the same job (same uid) from B is fine', last(B, 'ack') && last(B, 'ack').tag === 't3' && last(A, 'doc') && last(A, 'doc').d.c.name === 'Ravi K');
  B.ws.send(JSON.stringify({ t: 'res', rid: 7, kind: 'R', lm: 90, hi: 0, n: 20 })); await W(300);
  const rs = last(B, 'res');
  ok('number block while Google is down starts after the highest seen (102..121)', rs && rs.rid === 7 && rs.f === 102 && rs.to === 121, rs);
  A.ws.send(JSON.stringify({ t: 'res', rid: 8, kind: 'R', lm: 101, hi: 0, n: 20 })); await W(300);
  ok('the next phone gets the next block (122..141), never the same numbers', last(A, 'res').f === 122 && last(A, 'res').to === 141, last(A, 'res'));
  A.ws.send(JSON.stringify({ t: 'blk', kind: 'B_B_', n: 2750 })); await W(200);
  ok('a block Google gave is reported → others know the counter', all(B, 'nums').some(m => m.N.B_B_ === 2750));
  A.ws.send(JSON.stringify({ t: 'put', c: 'ph', id: 'PH-abc-1', tag: 'p1', d: { id: 'PH-abc-1', d: 'data:image/jpeg;base64,AAAA', ts: 5 } })); await W(300);
  ok('photo stored, not pushed to the other phone', last(A, 'ack').tag === 'p1' && !B.got.some(m => m.t === 'doc' && m.c === 'ph'));
  const r1 = await fetch(H + '/ph', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY, id: 'PH-abc-1' }) }).then(r => r.json());
  ok('a phone fetches the photo when it needs it', r1 && r1.d === 'data:image/jpeg;base64,AAAA', r1);
  const r2 = await fetch(H + '/ph', { method: 'POST', body: JSON.stringify({ cid: CID, k: 'bad'.repeat(8), id: 'PH-abc-1' }) });
  ok('photo with a wrong key is refused', r2.status === 403);
  for (let i = 0; i < 5; i++) A.ws.send(JSON.stringify({ t: 'put', c: 'sale', id: 'B-27' + (51 + i), tag: 's' + i, d: { id: 'B-27' + (51 + i), uid: 'DA~s' + i, total: 100 + i } }));
  await W(400);
  B.ws.close(); await W(300);
  ok('B closed → A sees B offline with last seen', all(A, 'pr').some(m => m.p.dev === 'DB' && m.p.st === 'off' && m.p.ls > 0));
  A.ws.send(JSON.stringify({ t: 'put', c: 'sale', id: 'B-2760', tag: 's9', d: { id: 'B-2760', uid: 'DA~s9', total: 999 } })); await W(300);
  const B2 = await phone('DB', KEY, { cur: 1, since: 0 });
  const docs = all(B2, 'docs')[0];
  ok('B comes back: gets everything it missed (since its last record)', docs && docs.L.map(x => x.id).join(',') === 'R-0101,B-2751,B-2752,B-2753,B-2754,B-2755,B-2760' && docs.more === false, docs);
  const who = last(B2, 'who');
  ok('B is told who is online (A on)', who && who.L.some(p => p.dev === 'DA' && p.st === 'on'));
  const T = await phone('DT', KEY, { cols: ['jobs', '_meta'] });
  A.ws.send(JSON.stringify({ t: 'put', c: 'sale', id: 'B-2761', tag: 's10', d: { id: 'B-2761', uid: 'DA~s10' } }));
  A.ws.send(JSON.stringify({ t: 'put', c: 'jobs', id: 'R-0102', tag: 'j2', d: { id: 'R-0102', n: 102, uid: 'DA~2' } })); await W(300);
  ok('technician phone gets repairs but never bills', all(T, 'doc').map(m => m.id).join(',') === 'R-0102' && !(all(T, 'docs')[0].L || []).some(x => x.c === 'sale'), T.got.filter(m => m.t === 'doc' || m.t === 'docs'));
  const st = await fetch(H + '/st', { method: 'POST', body: JSON.stringify({ cid: CID, k: KEY }) }).then(r => r.json());
  ok('status: records, photos, online count', st.docs === 9 && st.ph === 1 && st.online === 3, st);
  /* a 300 KB record goes through */
  const big = 'x'.repeat(300000);
  A.ws.send(JSON.stringify({ t: 'put', c: 'jobs', id: 'R-0103', tag: 'big', d: { id: 'R-0103', uid: 'DA~3', note: big } })); await W(500);
  ok('a 300 KB record is stored and passed on', last(A, 'ack').tag === 'big' && all(B2, 'doc').some(m => m.id === 'R-0103' && m.d.note.length === 300000));
  /* the shop key changes: a phone that shows the old key moves the line over; the old key then stops */
  const K2 = 'n'.repeat(20) + Math.random().toString(36).slice(2);
  const R1 = await phone('DR', K2, { old: KEY });
  ok('new key + old key → accepted, the line moves to the new key', !!last(R1, 'hello'), R1.got);
  const R2 = await phone('DS', KEY);
  ok('after that the old key alone is refused', !!last(R2, 'bad'), R2.got);
  const R3 = await phone('DU', 'z'.repeat(22), { old: 'y'.repeat(22) });
  ok('a made-up old key cannot move the line', !!last(R3, 'bad'), R3.got);
  [A, B2, T, R1].forEach(b => b.ws.close());
  console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
