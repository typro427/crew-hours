// Many days of the daily log at once: an Excel or CSV file, rows pasted from a spreadsheet, or a PDF with a text
// layer (an exported monthly operating report). Columns are found by their headings: date (or a day-of-month column
// with the month named above it), entry point chlorine, distribution chlorine, master meter, pump hours, notes.
// read() shows what was found and which days it would change; apply() saves the days that were kept.
const db = require('./db');
const T = require('./time');
const V = require('./validate');
const H = require('./hours');
const CI = require('./cwimport');

const MAX_DAYS = 400;
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = n => String(n).padStart(2, '0');

const COLS = {
  date: /^(date|day|sample date|reading date|dt)\b|date/i,
  ep: /entry|ep\b|plant|point of entry|poe|tap|finished|after treatment|leaving|ept?\s*cl|cl.*(ep|entry)/i,
  dist: /dist|system|residual|remote|field|cl.*dist/i,
  meter: /meter|totali[sz]er|master|reading.*gal|gal.*reading/i,
  used: /gallons? (used|pumped|produced)|usage|production|daily (gal|flow)|flow\b|gpd/i,
  pump: /pump|run ?time|hours?|hrs/i,
  notes: /note|comment|remark|action|observ/i
};

/** A spreadsheet's month: "November 2026", "Nov-26", "11/2026" in the title rows, the sheet name, or the file. */
function monthOf(text) {
  let m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?[\s,-]+(\d{4}|\d{2})\b/i.exec(text);
  if (m) return { y: m[2].length === 2 ? 2000 + +m[2] : +m[2], m: MON[m[1].toLowerCase().slice(0, 3)] };
  m = /\b(\d{1,2})[/-](\d{4})\b/.exec(text);
  if (m && +m[1] >= 1 && +m[1] <= 12) return { y: +m[2], m: +m[1] };
  return null;
}

function dateCell(v, ym, today) {
  const s = String(v == null ? '' : v).trim();
  let m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/.exec(s))) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(m[1])}-${pad(m[2])}`;
  if ((m = /^(\d{1,2})[/.-](\d{1,2})$/.exec(s))) { const y = ym ? ym.y : +today.slice(0, 4); return `${y}-${pad(m[1])}-${pad(m[2])}`; }
  if ((m = /^(?:[a-z]{3,9},?\s+)?([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(s)) && MON[m[1].toLowerCase().slice(0, 3)]) return `${m[3]}-${pad(MON[m[1].toLowerCase().slice(0, 3)])}-${pad(m[2])}`;
  if ((m = /^(\d{1,2})$/.exec(s)) && ym && +m[1] >= 1 && +m[1] <= 31) return `${ym.y}-${pad(ym.m)}-${pad(m[1])}`;
  if (/^\d{5}$/.test(s) && +s > 30000 && +s < 70000) { const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 864e5); return d.toISOString().slice(0, 10); }   // an Excel day number
  return null;
}
function numCell(v) {
  const s = String(v == null ? '' : v).trim().replace(/,/g, '').replace(/\s*(mg\/?l|ppm|gal(lons)?|hrs?|hours)\.?$/i, '');
  if (s === '' || /^(-+|n\/?a|na|none|—|–)$/i.test(s)) return null;
  const n = Number(s.replace(/^[<>]/, ''));
  return isFinite(n) && n >= 0 ? n : undefined;   // undefined = there's something there, but not a number
}

/** Find the heading row and which column is which. */
function layout(rows) {
  let best = null;
  rows.slice(0, 25).forEach((r, i) => {
    const map = {};
    r.forEach((c, j) => {
      const t = String(c || '').trim(); if (!t || t.length > 60) return;
      for (const k of ['date', 'notes', 'used', 'meter', 'dist', 'ep', 'pump']) {
        if (map[k] == null && COLS[k].test(t) && !Object.values(map).includes(j)) {
          if (k === 'pump' && /date|day\b/i.test(t)) continue;
          if (k === 'dist' && /entry|ep\b|plant/i.test(t)) continue;
          if (k === 'ep' && /dist/i.test(t)) continue;
          if (k === 'date' && /\b(cl|chlor|meter|pump)/i.test(t)) continue;
          if (k === 'meter' && COLS.used.test(t)) continue;
          map[k] = j; break;
        }
      }
    });
    // one chlorine column with no say of where: that's the distribution residual (the one the log requires)
    if (map.ep == null && map.dist == null) { const j = r.findIndex((c, j2) => /chlor|cl2|\bcl\b|free|residual/i.test(String(c || '')) && !Object.values(map).includes(j2)); if (j >= 0) map.dist = j; }
    const score = (map.date != null) * 3 + ['ep', 'dist', 'meter', 'pump'].filter(k => map[k] != null).length;
    if (map.date != null && score >= 4 && (!best || score > best.score)) best = { i, map, score };
  });
  if (best) return best;
  // no headings: date, entry point, distribution, meter, pump, notes
  return { i: -1, map: { date: 0, ep: 1, dist: 2, meter: 3, pump: 4, notes: 5 }, score: 0, guessed: true };
}

/** Rows of cells -> days. */
function understand(rows, today, hint) {
  const L = layout(rows);
  const top = rows.slice(0, Math.max(0, L.i) + 1).map(r => r.join(' ')).join(' ');
  const ym = monthOf(top) || monthOf(hint || '');
  const days = [], seen = {};
  for (const r of rows.slice(L.i + 1)) {
    const day = dateCell(r[L.map.date], ym, today);
    if (!day || !T.isDate(day)) continue;
    const d = { date: day, problems: [] };
    for (const k of ['ep', 'dist', 'meter', 'pump']) {
      if (L.map[k] == null) { d[k] = null; continue; }
      const n = numCell(r[L.map[k]]);
      if (n === undefined) { d[k] = null; d.problems.push(`“${String(r[L.map[k]]).slice(0, 20)}” isn't a number`); } else d[k] = n;
    }
    if (L.map.used != null && d.meter == null) { const u = numCell(r[L.map.used]); if (u) d.used = u; }
    d.notes = L.map.notes != null ? String(r[L.map.notes] || '').trim().slice(0, 2000) : '';
    if (d.ep == null && d.dist == null && d.meter == null && d.pump == null && !d.notes) continue;   // a blank day
    if (d.ep != null && d.ep > 20) d.problems.push('entry point chlorine over 20');
    if (d.dist != null && d.dist > 20) d.problems.push('distribution chlorine over 20');
    if (d.pump != null && d.pump > 24) d.problems.push('pump hours over 24');
    if (day > today) d.problems.push('in the future');
    if (seen[day]) { d.problems.push('this day is in the file twice; the last one is used'); seen[day].skip = true; }
    seen[day] = d;
    days.push(d);
  }
  return { days: days.filter(d => !d.skip), columns: Object.keys(L.map).filter(k => L.map[k] != null && k !== 'date'), guessed: !!L.guessed, hasUsed: L.map.used != null };
}

/** A PDF with a text layer (not a scan): each line split where there's a wide gap. */
async function pdfRows(buf) {
  const TR = require('./transfers');
  const ocr = TR.ocrSession();
  let t;
  try { t = await TR.extract(buf, 'application/pdf', ocr); } finally { await ocr.close(); }
  if (!t.text.replace(/\s/g, '')) V.bad("Nothing could be read off that PDF. Use the spreadsheet the log was kept in, or type the days in.");
  // headings split where there's a wide gap; a day's line on every space, with anything past the readings kept as notes
  const rows = t.text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    if (!/^(\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?|\d{4}-\d{2}-\d{2}|\d{1,2})\s/.test(l)) return l.split(/\s{2,}|\t/);
    const c = l.split(/\s+/), lead = [];
    while (c.length && (lead.length === 0 || /^[<>]?[\d,.]+$|^(-+|n\/?a|—)$/i.test(c[0]))) lead.push(c.shift());
    return c.length ? [...lead, c.join(' ')] : lead;
  });
  return { rows, text: t.text, ocr: t.ocr };
}

async function read(company, buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) V.bad('Pick a file, or paste the rows first.');
  if (buf[0] === 0xd0 && buf[1] === 0xcf) V.bad('That is an old Excel file (.xls). Open it in Excel and save it as .xlsx, then try again.');
  const today = H.today(company);
  let rows, hint = '';
  if (buf.slice(0, 4).toString() === '%PDF') { const p = await pdfRows(buf); rows = p.rows; hint = p.text.slice(0, 2000); }
  else if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buf); } catch (e) { V.bad("That file couldn't be opened. Save it as .xlsx or .csv and try again."); }
    // every sheet (a workbook often has a sheet per month); keep the ones that read as a log
    const all = [];
    wb.eachSheet(ws => {
      const rs = [];
      ws.eachRow({ includeEmpty: false }, r => {
        const vals = [];
        r.eachCell({ includeEmpty: true }, (c, n) => {
          let v = c.value;
          if (v && typeof v === 'object') v = v instanceof Date ? v : v.result !== undefined ? v.result : v.richText ? v.richText.map(t => t.text).join('') : v.text || '';
          vals[n - 1] = v instanceof Date ? v.toISOString().slice(0, 10) : String(v == null ? '' : v).trim();
        });
        rs.push(Array.from(vals, x => x || ''));
      });
      const u = understand(rs, today, ws.name);
      if (u.days.length && !u.guessed) all.push(u);
    });
    if (!all.length) V.bad("No daily readings were found. The sheet needs a Date column and at least two of: entry point chlorine, distribution chlorine, meter reading, pump hours.");
    return finish(company, merge(all));
  } else rows = CI.csvRows(buf.toString('utf8').replace(/^﻿/, ''));
  const u = understand(rows, today, hint);
  if (!u.days.length) V.bad("No daily readings were found. Put the date first, then entry point chlorine, distribution chlorine, meter reading and pump hours (a heading row helps).");
  return finish(company, u);
}
function merge(list) {
  const byDay = {};
  list.forEach(u => u.days.forEach(d => { byDay[d.date] = d; }));
  return { days: Object.values(byDay), columns: [...new Set(list.flatMap(u => u.columns))], guessed: false, hasUsed: list.some(u => u.hasUsed) };
}

/** Sort, cap, and compare with what's already logged. */
async function finish(company, u) {
  let days = u.days.sort((a, b) => a.date.localeCompare(b.date));
  const tooMany = days.length > MAX_DAYS;
  if (tooMany) days = days.slice(-MAX_DAYS);
  const have = await db.q(`SELECT to_char(day,'YYYY-MM-DD') AS date, ep, dist, meter, pump, notes FROM cw_logs WHERE company_id=$1 AND day BETWEEN $2 AND $3`,
    [company.id, days[0].date, days[days.length - 1].date]);
  const H2 = Object.fromEntries(have.map(h => [h.date, h]));
  const n = v => (v == null ? null : Number(v));
  days.forEach(d => {
    const h = H2[d.date];
    if (!h) { d.action = 'new'; return; }
    const same = ['ep', 'dist', 'meter', 'pump'].every(k => n(h[k]) === d[k] || d[k] == null) && (!d.notes || d.notes === h.notes);
    d.action = same ? 'same' : 'update';
    d.was = { ep: n(h.ep), dist: n(h.dist), meter: n(h.meter), pump: n(h.pump), notes: h.notes };
  });
  return { days, columns: u.columns, guessed: u.guessed, hasUsed: u.hasUsed, tooMany };
}

/** Save the days kept. A blank reading in the file leaves what was already logged for that day. */
async function apply(company, who, b) {
  const list = Array.isArray(b && b.days) ? b.days.slice(0, MAX_DAYS) : [];
  if (!list.length) V.bad('Nothing to import.');
  const today = H.today(company);
  const rd = (v, what, max) => { if (v === '' || v == null) return null; const x = Number(v); if (!isFinite(x) || x < 0 || x > max) V.bad(`${what} must be a number.`); return x; };
  let added = 0, updated = 0;
  await db.tx(async t => {
    for (const d of list) {
      if (!T.isDate(String(d.date)) || d.date > today) V.bad(`${d.date || 'A day'}: pick a date that isn't in the future.`);
      const v = [company.id, d.date, rd(d.ep, `${d.date}: entry point chlorine`, 20), rd(d.dist, `${d.date}: distribution chlorine`, 20), rd(d.meter, `${d.date}: the meter reading`, 1e12),
        rd(d.pump, `${d.date}: pump hours`, 24), String(d.notes || '').trim().slice(0, 2000), who];
      const r = await t.q(`INSERT INTO cw_logs (company_id, day, ep, dist, meter, pump, notes, by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (company_id, day) DO UPDATE SET ep=COALESCE($3, cw_logs.ep), dist=COALESCE($4, cw_logs.dist), meter=COALESCE($5, cw_logs.meter),
          pump=COALESCE($6, cw_logs.pump), notes=CASE WHEN $7='' THEN cw_logs.notes ELSE $7 END, by_name=$8, updated_at=now()
        RETURNING (xmax = 0) AS inserted`, v);
      if (r[0].inserted) added++; else updated++;
    }
  });
  return { added, updated };
}

module.exports = { read, apply, understand, monthOf, dateCell };
