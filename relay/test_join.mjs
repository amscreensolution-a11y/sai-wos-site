/* a phone joining while Google cannot answer: request → owner sees it live → ALLOW leaves the key for that phone only;
   one-time join code and owner PIN (key left locked with them); wrong tries limited; BLOCK */
import { webcrypto as C } from 'node:crypto';
const BASE = 'http://127.0.0.1:8796', CID = 'JOINTEST', KEY = 'tg.' + 'k'.repeat(40);
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } };
const W = ms => new Promise(r => setTimeout(r, ms));
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await C.subtle.digest('SHA-256', new TextEncoder().encode(s)));
async function lock(secret, data) { const k = await C.subtle.importKey('raw', await C.subtle.digest('SHA-256', new TextEncoder().encode(secret)), 'AES-GCM', false, ['encrypt']); const iv = C.getRandomValues(new Uint8Array(12));
  return { enc: Buffer.from(await C.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(data))).toString('base64'), iv: Buffer.from(iv).toString('base64') }; }
async function unlock(secret, enc, iv) { const k = await C.subtle.importKey('raw', await C.subtle.digest('SHA-256', new TextEncoder().encode(secret)), 'AES-GCM', false, ['decrypt']);
  return new TextDecoder().decode(await C.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(iv, 'base64') }, k, Buffer.from(enc, 'base64'))); }
const dev = b => fetch(BASE + '/dev', { method: 'POST', body: JSON.stringify(Object.assign({ cid: CID }, b)) }).then(async r => Object.assign({ http: r.status }, await r.json().catch(() => ({}))));
function phone(devId) { return new Promise(res => { const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws?cid=' + CID), box = { ws, got: [] };
  ws.onmessage = e => box.got.push(JSON.parse(e.data));
  ws.onopen = () => { ws.send(JSON.stringify({ t: 'hi', k: KEY, cid: CID, p: { dev: devId }, cur: 0 })); setTimeout(() => res(box), 500); }; }); }
(async () => {
  const O = await phone('OWNER-PH');                                       // the owner's phone on the line
  O.ws.send(JSON.stringify({ t: 'put', c: '_meta', id: 'main', tag: 'm', d: { staff: [{ id: 'OWNER', role: 'owner', pin: '4321' }, { id: 'T1', role: 'tech', pin: '1111' }], up: Date.now() } }));
  await W(300);
  // 1. request + ALLOW
  const s1 = 'secret-of-new-phone-1-abcdef', h1 = await sha('dv:' + s1);
  const r1 = await dev({ op: 'req', dev: 'NEW-1', h: h1, p: { mdl: 'Redmi 12', v: '10.63' } });
  await W(200);
  const live = O.got.find(m => m.t === 'devreq' && m.d.id === 'NEW-1');
  ok('the new phone\'s request reaches the owner\'s phone live', r1.ok === 1 && r1.st === 'PENDING' && live && live.d.st === 'PENDING' && live.d.mdl === 'Redmi 12', { r1, live });
  const p0 = await dev({ op: 'st', dev: 'NEW-1', s: s1 });
  ok('while waiting it hears PENDING (no key)', p0.st === 'PENDING' && !p0.rk, p0);
  const O2 = await phone('OWNER-2');
  ok('a phone connecting later gets the waiting requests with its hello', (O2.got.find(m => m.t === 'devq') || { L: [] }).L.some(d => d.id === 'NEW-1' && d.st === 'PENDING'));
  O.ws.send(JSON.stringify({ t: 'devok', dev: 'NEW-1', st: 'ALLOWED', rk: KEY, by: 'Owner' })); await W(300);
  const p1 = await dev({ op: 'st', dev: 'NEW-1', s: s1 });
  ok('after ALLOW the phone picks up the line\'s key', p1.st === 'ALLOWED' && p1.rk === KEY, p1);
  const thief = await dev({ op: 'st', dev: 'NEW-1', s: 'guessed-secret-xxxxxxxxxxxx' });
  ok('…only with its own secret (anyone else: nothing)', thief.st === 'NONE' && !thief.rk, thief);
  const hij = await dev({ op: 'req', dev: 'NEW-1', h: await sha('dv:other') });
  ok('another phone cannot take over that phone\'s id', hij.ok === 0 && hij.err === 'taken', hij);
  ok('the other owner phone saw the approval', O2.got.some(m => m.t === 'devreq' && m.d.id === 'NEW-1' && m.d.st === 'ALLOWED'));
  // 2. join code (the owner's phone left the key locked with the code)
  const code = '583920', L = await lock('jck:' + CID + ':' + code, KEY);
  O.ws.send(JSON.stringify({ t: 'jc', h: await sha('jc:' + CID + ':' + code), enc: L.enc, iv: L.iv })); await W(200);
  const s2 = 'secret-of-new-phone-2-abcdef', h2 = await sha('dv:' + s2);
  const bad = await dev({ op: 'code', dev: 'NEW-2', h: h2, code: '111111' });
  ok('a wrong code is refused', bad.ok === 0 && bad.err === 'wrong' && !bad.enc, bad);
  const good = await dev({ op: 'code', dev: 'NEW-2', h: h2, code, p: { mdl: 'Vivo Y20' } });
  const k2 = good.enc ? await unlock('jck:' + CID + ':' + code, good.enc, good.iv) : '';
  ok('the right code lets the phone in and its key opens only with that code', good.ok === 1 && good.st === 'ALLOWED' && k2 === KEY, good);
  const again = await dev({ op: 'code', dev: 'NEW-3', h: await sha('dv:x3xxxxxxxxxxxxxxxx'), code });
  ok('the code works once', again.ok === 0, again);
  ok('the owner sees "joined with the code"', O.got.some(m => m.t === 'devreq' && m.d.id === 'NEW-2' && m.d.st === 'ALLOWED' && m.d.via === 'code'));
  // 3. owner PIN
  const pinL = await lock('jok:' + CID + ':4321', KEY);
  O.ws.send(JSON.stringify({ t: 'jo', h: await sha('jo:' + CID + ':4321'), enc: pinL.enc, iv: pinL.iv })); await W(200);
  const s4 = 'secret-of-owner-new-phone-xx', h4 = await sha('dv:' + s4);
  const wp = await dev({ op: 'pin', dev: 'NEW-4', h: h4, pin: '1111' });
  ok('a technician\'s PIN is not the owner PIN', wp.ok === 0, wp);
  const gp = await dev({ op: 'pin', dev: 'NEW-4', h: h4, pin: '4321', p: { mdl: 'Owner new phone' } });
  ok('the owner PIN lets the owner\'s new phone in; its key opens only with the PIN', gp.ok === 1 && (await unlock('jok:' + CID + ':4321', gp.enc, gp.iv)) === KEY, gp);
  // 4. guessing is stopped (shop-wide, kept across restarts)
  let stopped = 0; for (let i = 0; i < 12; i++) { const r = await dev({ op: 'pin', dev: 'NEW-5', h: await sha('dv:g5gggggggggggggggg'), pin: String(1000 + i) }); if (r.http === 429) stopped++; }
  ok('PIN guessing is stopped after 10 wrong tries an hour (from any caller)', stopped >= 2, stopped);
  let slow = 0; for (let i = 0; i < 14; i++) { const r = await dev({ op: 'req', dev: 'SPAM-' + i, h: await sha('dv:' + i) }); if (r.http === 429) slow++; }
  ok('one caller cannot flood requests (12 an hour)', slow >= 2, slow);
  // 5. BLOCK
  O.ws.send(JSON.stringify({ t: 'devok', dev: 'NEW-1', st: 'BLOCKED' })); await W(300);
  const pb = await dev({ op: 'st', dev: 'NEW-1', s: s1 });
  ok('BLOCK: the phone hears BLOCKED and gets no key', pb.st === 'BLOCKED' && !pb.rk, pb);
  ok('every phone on the line is told (so a blocked phone locks itself)', O2.got.some(m => m.t === 'devreq' && m.d.id === 'NEW-1' && m.d.st === 'BLOCKED'));
  [O, O2].forEach(x => x.ws.close()); console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
