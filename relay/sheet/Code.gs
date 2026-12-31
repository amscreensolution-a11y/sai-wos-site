/* SAI Workshop OS → live Google Sheet.
   The shop's backup line sends every new or changed bill and repair here about every 30 seconds,
   with the phone photo; a changed record updates its own row (newest records on top).
   Every photo of every step (intake, part given / fitted / returned, ready, bill) goes to a photo book,
   one per month ("SAI Photos 2026-12"), listed on the "Photo books" tab.
   Works as a standalone script: it opens the sheet below (or makes one the first time).
   Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone. */
var SHEET_ID = '';
var TABS = {
  R: { name: 'Repairs', head: ['Repair No', 'Date', 'Customer', 'Mobile', 'Phone', 'Problem', 'Status', 'Technician', 'Estimate ₹', 'Advance ₹', 'Bill No', 'Parts used', 'Photos', 'Updated', 'Photo', 'Photo ID'], date: [1, 13], money: [8, 9], num: [12], text: [0, 3, 10], st: 6, pc: 12, pcol: 15, hide: 1, wide: { 1: 135, 2: 160, 4: 150, 5: 220, 11: 220, 12: 90, 13: 135 } },
  B: { name: 'Bills', head: ['Bill No', 'Date', 'Customer', 'Mobile', 'Phone', 'Items', 'Total ₹', 'Paid ₹', 'Due ₹', 'Mode', 'Status', 'Repair No', 'Updated', 'Photo', 'Photo ID'], date: [1, 12], money: [6, 7, 8], text: [0, 3, 11], st: 10, pcol: 14, hide: 1, wide: { 1: 135, 2: 160, 4: 150, 5: 260, 12: 135 } }
};
var PT = { name: 'Photos', head: ['Repair No', 'Bill No', 'Customer', 'Phone', 'Step', 'Photo time', 'By', 'Photo', 'Record date', 'Photo ID'], date: [5, 8], money: [], text: [0, 1], pcol: 8, hide: 2, wide: { 2: 150, 3: 150, 4: 260, 5: 135, 6: 110 } };
var LT = { name: 'Photo books', head: ['Month', 'Photo book', 'Made on'], date: [2], money: [], text: [0], wide: { 0: 90, 1: 280, 2: 135 } };
var PB = {};

function doGet() { var p = PropertiesService.getScriptProperties(); return out({ ok: 1, app: 'sai-sheet', v: 2, ready: !!p.getProperty('SAI_KEY'), last: +(p.getProperty('SAI_LAST') || 0) }); }

function doPost(e) {
  var b; try { b = JSON.parse(e.postData.contents); } catch (x) { return out({ ok: 0, err: 'json' }); }
  var p = PropertiesService.getScriptProperties(), k = p.getProperty('SAI_KEY');
  if (!b || typeof b.k !== 'string' || b.k.length < 20) return out({ ok: 0, err: 'key' });
  if (!k) { p.setProperty('SAI_KEY', b.k); k = b.k; }            /* the shop's backup line is the first to write here */
  if (b.k !== k) return out({ ok: 0, err: 'key' });
  var lock = LockService.getScriptLock(); if (!lock.tryLock(25000)) return out({ ok: 0, err: 'busy' });
  try {
    var ss = book(), n = 0, im = 0, rows = b.rows || [];
    ['R', 'B'].forEach(function (t) {
      var L = rows.filter(function (r) { return r && r.t === t && r.id; });
      if (!L.length) return; var res = upsert(ss, TABS[t], L); n += res.n; im += res.im;
    });
    var byMo = {};
    rows.forEach(function (r) { if (r && r.t === 'P' && r.id && /^\d{4}-\d{2}$/.test(r.mo || '')) (byMo[r.mo] = byMo[r.mo] || []).push(r); });
    Object.keys(byMo).sort().forEach(function (m) { var res = upsertPhotos(pbook(ss, m), byMo[m]); n += res.n; im += res.im; });
    p.setProperty('SAI_LAST', String(Date.now()));
    return out({ ok: 1, n: n, img: im });
  } catch (x) { return out({ ok: 0, err: String(x).slice(0, 300) }); }
  finally { lock.releaseLock(); }
}

function book() {
  if (SHEET_ID) return SpreadsheetApp.openById(SHEET_ID);
  var ss = null; try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (x) {} if (ss) return ss;
  var p = PropertiesService.getScriptProperties(), id = p.getProperty('SAI_SHEET'); if (id) return SpreadsheetApp.openById(id);
  ss = SpreadsheetApp.create('SAI Workshop - Live Bills & Repairs'); p.setProperty('SAI_SHEET', ss.getId()); return ss;
}

/* the month's photo book: made the first time a photo of that month comes, and listed on the main sheet */
function pbook(ss, mo) {
  if (PB[mo]) return PB[mo];
  var p = PropertiesService.getScriptProperties(), id = p.getProperty('PB_' + mo), b = null;
  if (id) { try { b = SpreadsheetApp.openById(id); } catch (x) { b = null; } }
  if (!b) {
    b = SpreadsheetApp.create('SAI Photos ' + mo + ' - Shri Sai Mobile');
    p.setProperty('PB_' + mo, b.getId());
    tab(b, PT);
    var L = tab(ss, LT); L.insertRowsAfter(1, 1); look(L, LT, 2, 1);
    L.getRange(2, 1, 1, 3).setValues([[mo, '=HYPERLINK("' + b.getUrl() + '","SAI Photos ' + mo + '")', new Date()]]);
  }
  PB[mo] = b; return b;
}

function tab(ss, T) {
  var sh = ss.getSheetByName(T.name);
  if (sh) { if (T === TABS.R) migrateR(sh); return sh; }
  sh = ss.insertSheet(T.name); var w = T.head.length;
  try { ss.setSpreadsheetTimeZone('Asia/Kolkata'); } catch (x) {}
  ss.getSheets().forEach(function (o) { if (o.getName() !== T.name && /^(Sheet1|Sheet 1)$/.test(o.getName()) && o.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(o); });
  sh.getRange(1, 1, 1, w).setValues([T.head]).setFontWeight('bold').setBackground('#1f2937').setFontColor('#ffffff').setVerticalAlignment('middle');
  sh.setFrozenRows(1); sh.setRowHeight(1, 30);
  T.date.forEach(function (i) { sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).setNumberFormat('dd-mm-yyyy hh:mm'); });
  T.money.forEach(function (i) { sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).setNumberFormat('#,##0'); });
  sh.setColumnWidth(1, 90); if (T.pcol) sh.setColumnWidth(T.pcol, 120);
  Object.keys(T.wide).forEach(function (c) { sh.setColumnWidth(+c + 1, T.wide[c]); });
  if (T.hide) sh.hideColumns(w - T.hide + 1, T.hide);                 /* Photo ID (and record date): used to put late photos in place */
  return sh;
}

/* Repairs tabs made before "Parts used" and "Photos" existed get the two columns after "Bill No" */
function migrateR(sh) {
  if (String(sh.getRange(1, 12).getValue()) !== 'Updated') return;
  sh.insertColumnsAfter(11, 2);
  sh.getRange(1, 12, 1, 2).setValues([['Parts used', 'Photos']]).setFontWeight('bold').setBackground('#1f2937').setFontColor('#ffffff').setVerticalAlignment('middle');
  if (sh.getMaxRows() > 1) { sh.getRange(2, 12, sh.getMaxRows() - 1, 1).setNumberFormat('@'); sh.getRange(2, 13, sh.getMaxRows() - 1, 1).setNumberFormat('#,##0'); }
  sh.setColumnWidth(12, 220); sh.setColumnWidth(13, 90);
}

function upsert(ss, T, L) {
  var sh = tab(ss, T), w = T.head.length, last = sh.getLastRow(), ids = {}, im = 0;
  if (last > 1) sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (r, i) { if (r[0] !== '') ids[String(r[0])] = i + 2; });
  var by = {}; L.forEach(function (r) { by[r.id] = r; });            /* the newest copy of each record in this batch */
  var fresh = [], upd = [];
  Object.keys(by).forEach(function (id) { (ids[id] ? upd : fresh).push(by[id]); });
  var vals = function (r) {
    var src = (r.v || []).slice(); if (T.pc !== undefined && src.length === 12) src.splice(11, 0, '', '');   /* rows from an older backup line */
    var v = src.slice(0, w - 2); while (v.length < w - 2) v.push('');
    T.date.forEach(function (i) { if (typeof v[i] === 'number' && v[i] > 0) v[i] = new Date(v[i]); else if (!v[i]) v[i] = ''; });
    if (T.pc !== undefined) { var c = +v[T.pc] || 0; v[T.pc] = c > 0 && /^\d{4}-\d{2}$/.test(r.mo || '') ? '=HYPERLINK("' + pbook(ss, r.mo).getUrl() + '","📷 ' + c + '")' : (c > 0 ? c : ''); }
    return v;
  };
  if (fresh.length) {
    fresh.sort(function (a, b) { return ((b.v || [])[1] || 0) - ((a.v || [])[1] || 0); });    /* newest on top */
    sh.insertRowsAfter(1, fresh.length);
    Object.keys(ids).forEach(function (id) { ids[id] += fresh.length; });
    var block = fresh.map(function (r) { var v = vals(r); v.push(''); v.push(r.ph || ''); return v; });
    look(sh, T, 2, block.length);                                     /* new rows copy the header's look: set the plain one */
    sh.getRange(2, 1, block.length, w).setValues(block);
    fresh.forEach(function (r, i) { ids[r.id] = 2 + i; });
  }
  upd.forEach(function (r) {
    var row = ids[r.id], v = vals(r); sh.getRange(row, 1, 1, w - 2).setValues([v]); sh.getRange(row, w).setValue(r.ph || '');
    if (v[T.st] !== 'DELETED') sh.getRange(row, 1, 1, w - 2).setFontColor('#111827').setFontLine('none');
  });
  Object.keys(by).forEach(function (id) {
    var r = by[id]; if (!pic(r.img)) return; var row = ids[id]; if (!row) return;
    try { sh.getRange(row, w - 1).setValue(cimg(r.img, id)); sh.setRowHeight(row, 90); im++; }
    catch (x) { sh.getRange(row, w - 1).setValue('photo could not be shown'); }
  });
  var dl = Object.keys(by).filter(function (id) { return String(((by[id].v || [])[T.st]) || '') === 'DELETED'; });
  dl.forEach(function (id) { sh.getRange(ids[id], 1, 1, w - 2).setFontColor('#9ca3af').setFontLine('line-through'); });
  if (fresh.length >= 20) order(sh, T);                              /* a big catch-up batch: put the whole tab newest-first again */
  return { n: fresh.length + upd.length, im: im };
}

/* one row per photo in the month's book: repair, bill, customer, phone, step, time, who, the picture */
function upsertPhotos(ss, L) {
  var T = PT, sh = tab(ss, T), w = T.head.length, last = sh.getLastRow(), ids = {}, im = 0;
  if (last > 1) sh.getRange(2, w, last - 1, 1).getValues().forEach(function (r, i) { if (r[0] !== '') ids[String(r[0])] = i + 2; });
  var by = {}; L.forEach(function (r) { by[r.id] = r; });
  var fresh = [], upd = [];
  Object.keys(by).forEach(function (id) { (ids[id] ? upd : fresh).push(by[id]); });
  var vals = function (r) { var v = (r.v || []).slice(0, 8); while (v.length < 8) v.push(''); return [v[0], v[1], v[2], v[3], v[4], dt(v[5]), v[6], '', dt(v[7]), String(r.id)]; };
  var put = function (row, r) { if (!pic(r.img)) return null; try { return cimg(r.img, r.id); } catch (x) { return 'photo could not be shown'; } };
  if (fresh.length) {
    fresh.sort(function (a, b) { var A = a.v || [], B = b.v || []; return ((B[7] || 0) - (A[7] || 0)) || ((A[5] || 0) - (B[5] || 0)); });   /* newest record first, its photos in order */
    sh.insertRowsAfter(1, fresh.length);
    Object.keys(ids).forEach(function (id) { ids[id] += fresh.length; });
    look(sh, T, 2, fresh.length);
    sh.getRange(2, 1, fresh.length, w).setValues(fresh.map(vals));
    var col = fresh.map(function (r, i) { var c = put(2 + i, r); if (c && typeof c === 'object') im++; return [c || '']; });
    try { sh.getRange(2, T.pcol, fresh.length, 1).setValues(col); }
    catch (x) { im = 0; col.forEach(function (c, i) { try { sh.getRange(2 + i, T.pcol).setValue(c[0]); if (c[0] && typeof c[0] === 'object') im++; } catch (y) { sh.getRange(2 + i, T.pcol).setValue('photo could not be shown'); } }); }
    sh.setRowHeights(2, fresh.length, 90);
    fresh.forEach(function (r, i) { ids[r.id] = 2 + i; });
  }
  upd.forEach(function (r) {
    var row = ids[r.id], v = vals(r); sh.getRange(row, 1, 1, 7).setValues([v.slice(0, 7)]); sh.getRange(row, 9, 1, 2).setValues([v.slice(8)]);
    var c = put(row, r); if (c) { try { sh.getRange(row, T.pcol).setValue(c); if (typeof c === 'object') im++; } catch (x) { sh.getRange(row, T.pcol).setValue('photo could not be shown'); } sh.setRowHeight(row, 90); }
  });
  if (fresh.length >= 20) orderPhotos(sh);
  return { n: fresh.length + upd.length, im: im };
}

function orderPhotos(sh) {                                           /* newest record first; each record's photos in the order they were taken */
  var n = sh.getLastRow() - 1; if (n < 2) return;
  sh.getRange(2, 1, n, PT.head.length).sort([{ column: 9, ascending: false }, { column: 6, ascending: true }]);
  sh.setRowHeights(2, n, 90);
}

function pic(s) { s = String(s || ''); return s.indexOf('data:image') === 0 || /^https:\/\//.test(s); }
function cimg(src, id) { return SpreadsheetApp.newCellImage().setSourceUrl(src).setAltTextTitle(String(id)).build(); }
function dt(x) { return typeof x === 'number' && x > 0 ? new Date(x) : ''; }

function look(sh, T, row, n) {
  var w = T.head.length;
  sh.getRange(row, 1, n, w).setFontWeight('normal').setBackground(null).setFontColor('#111827').setFontLine('none').setVerticalAlignment('middle').setWrap(true);
  sh.setRowHeights(row, n, 24);
  T.text.forEach(function (i) { sh.getRange(row, i + 1, n, 1).setNumberFormat('@'); });
  T.date.forEach(function (i) { sh.getRange(row, i + 1, n, 1).setNumberFormat('dd-mm-yyyy hh:mm'); });
  T.money.concat(T.num || []).forEach(function (i) { sh.getRange(row, i + 1, n, 1).setNumberFormat('#,##0'); });
}

function order(sh, T) {                                              /* newest first by date; photo rows tall, deleted rows grey */
  var n = sh.getLastRow() - 1, w = T.head.length; if (n < 2) return;
  sh.getRange(2, 1, n, w).sort({ column: 2, ascending: false });
  var ph = sh.getRange(2, w - 1, n, 1).getValues(), st = sh.getRange(2, T.st + 1, n, 1).getValues();
  sh.setRowHeights(2, n, 24); sh.getRange(2, 1, n, w - 2).setFontColor('#111827').setFontLine('none');
  ph.forEach(function (r, i) { if (r[0] && typeof r[0] === 'object') sh.setRowHeight(i + 2, 90); });
  st.forEach(function (r, i) { if (r[0] === 'DELETED') sh.getRange(i + 2, 1, 1, w - 2).setFontColor('#9ca3af').setFontLine('line-through'); });
}

function sortNewest() {                                              /* run by hand: both tabs newest-first */
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try { var ss = book(); ['R', 'B'].forEach(function (t) { var sh = ss.getSheetByName(TABS[t].name); if (sh) order(sh, TABS[t]); }); return 'ok'; }
  finally { lock.releaseLock(); }
}

function fitCols() {                                                 /* widens the date columns on tabs made before */
  var ss = book();
  ['R', 'B'].forEach(function (t) { var T = TABS[t], sh = ss.getSheetByName(T.name); if (sh) Object.keys(T.wide).forEach(function (c) { sh.setColumnWidth(+c + 1, T.wide[c]); }); });
  return 'ok';
}

function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function setup() {                                                   /* optional: run once to make the tabs before the first bill arrives */
  var ss = book(); tab(ss, TABS.R); tab(ss, TABS.B);
  return ss.getUrl();
}
