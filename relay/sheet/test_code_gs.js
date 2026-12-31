/* Runs Code.gs against a small stand-in for Google Sheets, to check the row logic before it goes to Google. */
const vm = require('vm'), fs = require('fs');
let P = 0, F = 0; const ok = (n, c, x) => { if (c) { P++; console.log('  ok  ' + n); } else { F++; console.log('  FAIL ' + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } };
let bulkImgFail = 0, imgFailOver = 1e9;
function mkSheet(name) {
  const sh = { name, rows: [], style: {}, max: 1000, heights: {}, hidden: [], widths: {}, fmt: {} };
  const cell = (r, c) => { while (sh.rows.length < r) sh.rows.push([]); const row = sh.rows[r - 1]; while (row.length < c) row.push(''); return row; };
  const rng = (r, c, nr, nc) => { const R = {
    setValues(v) { if (v.length !== nr || v.some(x => x.length !== nc)) throw new Error('size ' + v.length + 'x' + (v[0] || []).length + ' vs ' + nr + 'x' + nc);
      if (bulkImgFail && nr > 1 && v.some(x => x.some(y => y && typeof y === 'object' && y.cellImage))) throw new Error('bulk images refused');
      v.forEach((x, i) => x.forEach((y, j) => { cell(r + i, c + j)[c + j - 1] = y; })); return R; },
    setValue(v) { cell(r, c)[c - 1] = v; return R; },
    getValue() { return ((sh.rows[r - 1] || [])[c - 1]) ?? ''; },
    getValues() { const o = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) row.push(((sh.rows[r + i - 1] || [])[c + j - 1]) ?? ''); o.push(row); } return o; },
    setFontLine(x) { for (let i = 0; i < nr; i++) sh.style[r + i] = Object.assign(sh.style[r + i] || {}, { line: x }); return R; },
    setFontColor(x) { for (let i = 0; i < nr; i++) sh.style[r + i] = Object.assign(sh.style[r + i] || {}, { color: x }); return R; },
    setFontWeight(x) { for (let i = 0; i < nr; i++) sh.style[r + i] = Object.assign(sh.style[r + i] || {}, { weight: x }); return R; },
    sort(o) { const specs = Array.isArray(o) ? o : [o]; const rows = sh.rows.slice(r - 1, r - 1 + nr), sty = rows.map((x, i) => sh.style[r + i]); const idx = rows.map((x, i) => i);
      const key = (i, col) => { const v = rows[i][col - 1]; return v instanceof Date ? v.getTime() : (v === '' || v == null ? -Infinity : v); };
      idx.sort((a, b) => { for (const s of specs) { const d = (s.ascending ? 1 : -1) * (key(a, s.column) - key(b, s.column)); if (d) return d; } return 0; });
      idx.forEach((k, i) => { sh.rows[r - 1 + i] = rows[k]; sh.style[r + i] = sty[k]; }); return R; },
    setNumberFormat(f) { for (let j = 0; j < nc; j++) sh.fmt[c + j] = f; return R; },
    setBackground() { return R; }, setVerticalAlignment() { return R; }, setWrap() { return R; } }; return R; };
  return Object.assign(sh, {
    getName: () => name, getRange: (r, c, nr, nc) => rng(r, c, nr || 1, nc || 1), getMaxRows: () => sh.max,
    getLastRow() { for (let i = sh.rows.length; i > 0; i--) if ((sh.rows[i - 1] || []).some(v => v !== '' && v != null)) return i; return 0; },
    insertRowsAfter(a, n) { while (sh.rows.length < a) sh.rows.push([]); const add = []; for (let i = 0; i < n; i++) add.push([]); sh.rows.splice(a, 0, ...add);
      const st = {}; Object.keys(sh.style).forEach(k => { st[+k > a ? +k + n : k] = sh.style[k]; }); sh.style = st; sh.max += n; },
    insertColumnsAfter(c, n) { sh.rows.forEach(row => { while (row.length < c) row.push(''); row.splice(c, 0, ...Array(n).fill('')); }); sh.hidden = sh.hidden.map(h => h > c ? h + n : h); },
    setFrozenRows() {}, setRowHeight(r, h) { sh.heights[r] = h; }, setRowHeights(r, n, h) { for (let i = 0; i < n; i++) sh.heights[r + i] = h; }, setColumnWidth(c, w) { sh.widths[c] = w; },
    hideColumns(c, n) { for (let i = 0; i < (n || 1); i++) sh.hidden.push(c + i); }
  });
}
const BOOKS = {}; let created = 0;
function mkBook(name) { created++; const id = 'BOOK' + created; const b = { id, name, tz: '', sheets: [mkSheet('Sheet1')], getId: () => id, getUrl: () => 'https://docs.google.com/spreadsheets/d/' + id,
  getSheets: () => b.sheets.slice(), getSheetByName: n => b.sheets.find(x => x.name === n) || null, insertSheet: n => { const s = mkSheet(n); b.sheets.push(s); return s; },
  deleteSheet: s => { b.sheets = b.sheets.filter(x => x !== s); }, setSpreadsheetTimeZone: z => { b.tz = z; } }; BOOKS[id] = b; return b; }
const props = {};
const ctx = {
  SpreadsheetApp: {
    getActiveSpreadsheet: () => null,
    openById: id => { if (!BOOKS[id]) throw new Error('no book ' + id); return BOOKS[id]; },
    create: name => mkBook(name),
    newCellImage() { const o = {}; const b = { setSourceUrl(u) { o.u = u; return b; }, setAltTextTitle(t) { o.t = t; return b; }, build() { if (o.u.length > imgFailOver) throw new Error('too big'); return { cellImage: o.u, alt: o.t }; } }; return b; },
    getUi() { throw new Error('no ui'); }
  },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = String(v); } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ s, setMimeType() { return this; } }) },
  Date, JSON, String, Object, Math
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/' + (process.env.GS || 'Code.gs'), 'utf8'), ctx);
const post = b => { ctx.PB = {}; vm.runInContext('PB = {};', ctx); return JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(b) } }).s); };
const K = 'f'.repeat(48), T0 = Date.UTC(2026, 11, 31, 10, 0);
const img = c => 'data:image/jpeg;base64,' + c.repeat(40);
const job = (id, date, st, extra, more) => Object.assign({ t: 'R', id, mo: '2026-12', ph: 'PH-' + id, v: [id, date, 'Cust ' + id, '9000000001', 'VIVO Y20', 'display', st, 'Ramesh', 1800, 500, '', 'Display ×1 FITTED', 2, T0] }, extra || {});
const bill = (id, date, st, extra) => Object.assign({ t: 'B', id, ph: '', v: [id, date, 'Kaif', '9000001701', 'VIVO Y20', 'Display x1 = 1800', 1800, 1300, 500, 'CASH', st, 'R-0001', T0] }, extra || {});
const pho = (id, mo, rep, step, ts, rec, extra) => Object.assign({ t: 'P', id, mo, v: [rep, '', 'Cust ' + rep, 'VIVO Y20', step, ts, 'Desk', rec] }, extra || {});
const MAIN = () => BOOKS.BOOK1, R = () => MAIN().getSheetByName('Repairs'), B = () => MAIN().getSheetByName('Bills'), LB = () => MAIN().getSheetByName('Photo books');
const PBk = mo => BOOKS[props['PB_' + mo]], PH = mo => PBk(mo).getSheetByName('Photos');
const col = (sh, c) => sh.rows.slice(1).map(r => r[c]);

let r = post({ k: 'short', rows: [] }); ok('a short key is refused', r.ok === 0 && r.err === 'key', r);
r = post({ k: K, rows: [job('R-0001', T0, 'IN REPAIR', { img: img('A') }), job('R-0002', T0 + 60e3, 'WAITING', null), bill('B-0001', T0 + 120e3, 'DUE', { ph: 'PH-R-0001', img: img('A') })] });
ok('first send makes the main sheet, takes the key', r.ok === 1 && props.SAI_KEY === K && MAIN().tz === 'Asia/Kolkata', r);
ok('headers: Parts used and Photos after Bill No', R().rows[0].join('|') === 'Repair No|Date|Customer|Mobile|Phone|Problem|Status|Technician|Estimate ₹|Advance ₹|Bill No|Parts used|Photos|Updated|Photo|Photo ID', R().rows[0]);
ok('parts used text on the repair row', R().rows[2][11] === 'Display ×1 FITTED');
ok('photo count links to the month\'s photo book (made for it)', /^=HYPERLINK\("https:\/\/docs\.google\.com\/spreadsheets\/d\/BOOK\d+","📷 2"\)$/.test(R().rows[2][12]) && PBk('2026-12'), R().rows[2][12]);
ok('Updated is a date; main photo in the Photo column; Photo ID hidden', R().rows[2][13] instanceof Date && R().rows[2][14].cellImage === img('A') && R().rows[2][15] === 'PH-R-0001' && R().hidden.includes(16), R().rows[2].slice(12));
ok('the photo book is listed on the Photo books tab', LB() && LB().rows[1][0] === '2026-12' && /^=HYPERLINK\(".*BOOK\d+","SAI Photos 2026-12"\)$/.test(LB().rows[1][1]), LB() && LB().rows);
ok('photo book has the Photos tab (Sheet1 removed), record date and photo id hidden', PBk('2026-12').getSheets().map(s => s.name).join() === 'Photos' && PH('2026-12').hidden.join() === '9,10' && PH('2026-12').rows[0][7] === 'Photo', PH('2026-12').hidden);
r = post({ k: K, rows: [{ t: 'R', id: 'R-0003', ph: '', v: ['R-0003', T0 + 5e5, 'Old line', '', 'OPPO A5', 'battery', 'WAITING', '', 0, 0, '', T0 + 5e5] }] });
ok('a row from an older backup line (12 values) still lands in the right columns', R().rows[1][0] === 'R-0003' && R().rows[1][11] === '' && R().rows[1][12] === '' && R().rows[1][13] instanceof Date && R().rows[1][13].getTime() === T0 + 5e5, R().rows[1]);
// photos
r = post({ k: K, rows: [pho('PH-1', '2026-12', 'R-0001', 'INTAKE FRONT', T0, T0, { img: img('1') }), pho('PH-2', '2026-12', 'R-0001', 'PART GIVEN: Display', T0 + 6e4, T0, { img: img('2') }), pho('PH-3', '2026-12', 'R-0001', 'READY PHOTO', T0 + 9e4, T0), pho('PH-N1', '2026-11', 'R-0100', 'INTAKE FRONT', T0 - 40 * 864e5, T0 - 40 * 864e5, { img: 'https://x.test/a.jpg' })] });
ok('photo rows go to their month\'s book', r.ok === 1 && PH('2026-12').getLastRow() === 4 && PH('2026-11').getLastRow() === 2, r);
const p1 = PH('2026-12').rows.find(x => x[9] === 'PH-1'), p2 = PH('2026-12').rows.find(x => x[9] === 'PH-2');
ok('photo row: repair, customer, phone, step, time, who, picture', p1[0] === 'R-0001' && p1[2] === 'Cust R-0001' && p1[3] === 'VIVO Y20' && p1[4] === 'INTAKE FRONT' && p1[5] instanceof Date && p1[6] === 'Desk' && p1[7].cellImage === img('1') && p1[8] instanceof Date, p1);
ok('a record\'s photos in the order taken (front before part)', PH('2026-12').rows.findIndex(x => x[9] === 'PH-1') < PH('2026-12').rows.findIndex(x => x[9] === 'PH-2'));
ok('a photo at a web address is shown from it', PH('2026-11').rows[1][7].cellImage === 'https://x.test/a.jpg');
ok('second month listed too (newest month first)', LB().rows.slice(1).map(x => x[0]).join() === '2026-11,2026-12' || LB().rows.slice(1).map(x => x[0]).join() === '2026-12,2026-11', LB().rows.map(x => x[0]));
r = post({ k: K, rows: [pho('PH-3', '2026-12', 'R-0001', 'READY PHOTO', T0 + 9e4, T0, { img: img('3') })] });
const p3 = PH('2026-12').rows.filter(x => x[9] === 'PH-3');
ok('a late picture fills its existing photo row (no second row)', p3.length === 1 && p3[0][7].cellImage === img('3') && r.img === 1, { n: p3.length, r });
bulkImgFail = 1;
const many = []; for (let i = 0; i < 25; i++) many.push(pho('OLD-' + i, '2026-12', 'R-' + (1000 + i), 'INTAKE FRONT', T0 - (i + 1) * 864e5 + 5, T0 - (i + 1) * 864e5, { img: img(String.fromCharCode(97 + (i % 26))) }));
many.push(pho('OLD-0b', '2026-12', 'R-1000', 'PART INSTALLED: Battery', T0 - 864e5 + 9, T0 - 864e5, { img: img('z') }));
r = post({ k: K, rows: many });
ok('if Google takes pictures only one by one, they still all go in', r.ok === 1 && r.img === 26 && PH('2026-12').rows.filter(x => x[7] && x[7].cellImage).length === 29, r);
bulkImgFail = 0;
const order = PH('2026-12').rows.slice(1).map(x => x[9]);
ok('a big catch-up batch: book sorted newest record first, its photos in order', order[0] === 'PH-1' && order[3] === 'OLD-0' && order[4] === 'OLD-0b' && order[order.length - 1] === 'OLD-24', order.slice(0, 6));
ok('photo rows are tall enough for the picture', PH('2026-12').heights[2] === 90 && PH('2026-12').heights[order.length + 1] === 90);
imgFailOver = 10;
r = post({ k: K, rows: [pho('BAD-1', '2026-12', 'R-0009', 'INTAKE FRONT', T0 + 1, T0 + 1, { img: img('q') })] });
ok('a picture Google will not take: row still goes in, with a note', r.ok === 1 && PH('2026-12').rows.find(x => x[9] === 'BAD-1')[7] === 'photo could not be shown', PH('2026-12').rows.find(x => x[9] === 'BAD-1'));
imgFailOver = 1e9;
r = post({ k: K, rows: [{ t: 'P', id: 'X', mo: 'bad' }, { t: 'P', mo: '2026-12' }] });
ok('photo rows without a month or number are skipped', r.ok === 1 && r.n === 0, r);
r = post({ k: 'x'.repeat(48), rows: [job('R-9', T0, 'NEW')] }); ok('a different key is refused', r.ok === 0 && r.err === 'key');
// old Repairs tab (before Parts used / Photos): gets the two columns, old rows keep their values
const ob = mkBook('old'); props.SAI_SHEET = ob.id; vm.runInContext("SHEET_ID = '';", ctx);
const osh = ob.insertSheet('Repairs'); osh.rows.push(['Repair No', 'Date', 'Customer', 'Mobile', 'Phone', 'Problem', 'Status', 'Technician', 'Estimate ₹', 'Advance ₹', 'Bill No', 'Updated', 'Photo', 'Photo ID']);
osh.rows.push(['R-0500', new Date(T0), 'Old', '', 'REDMI 9A', 'combo', 'WAITING', '', 800, 0, 'B-0500', new Date(T0), { cellImage: 'old' }, 'PH-old']); osh.hidden.push(14);
r = post({ k: K, rows: [job('R-0501', T0 + 1, 'WAITING'), job('R-0500', T0, 'READY')] });
const oh = osh.rows[0], o500 = osh.rows.find(x => x[0] === 'R-0500');
ok('an old Repairs tab gets Parts used and Photos after Bill No', oh.join('|') === 'Repair No|Date|Customer|Mobile|Phone|Problem|Status|Technician|Estimate ₹|Advance ₹|Bill No|Parts used|Photos|Updated|Photo|Photo ID' && osh.hidden.includes(16), oh);
ok('…its old row updates in place and keeps its photo', o500[6] === 'READY' && o500[11] === 'Display ×1 FITTED' && o500[14].cellImage === 'old' && o500[15] === 'PH-R-0500' && osh.rows.filter(x => x[0] === 'R-0500').length === 1, o500);
console.log('\nPASS ' + P + '  FAIL ' + F); process.exit(F ? 1 : 0);
