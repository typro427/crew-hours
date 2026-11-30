// Reimbursements: a crew member pays for something for work (gas, parts, supplies), takes a picture of the receipt,
// enters the amount and what it was for. It shows on their My hours week and the boss's Crew week, and is added to
// that week's pay on the payroll sheet. The boss can turn one down (it then isn't paid) or remove it.
const db = require('./db');
const T = require('./time');
const V = require('./validate');

const today = company => T.localNow(company.timezone).date;
const weekOf = (company, date) => T.weekStartOf(date || today(company), company.week_start);
const MAX_AMOUNT = 10000;

const shape = r => ({ id: r.id, crewId: r.crew_id, day: r.day, amount: Number(r.amount), what: r.what, declined: !!r.declined, note: r.note || '' });

/** This week's receipts: for one person, or everyone ({ crewId: [..] }). */
async function week(companyId, ws, crewId) {
  const rows = await db.q(`SELECT id, crew_id, to_char(day,'YYYY-MM-DD') AS day, amount, what, declined, note FROM reimbursements
    WHERE company_id=$1 AND day BETWEEN $2 AND $3 ${crewId ? 'AND crew_id=$4' : ''} ORDER BY day, id`,
    crewId ? [companyId, ws, T.shift(ws, 6), crewId] : [companyId, ws, T.shift(ws, 6)]);
  return rows.map(shape);
}
const total = list => T.round2(list.filter(r => !r.declined).reduce((a, r) => a + r.amount, 0));

async function locked(companyId, ws) {
  const a = await db.one('SELECT approved FROM approvals WHERE company_id=$1 AND week_start=$2', [companyId, ws]);
  return !!(a && a.approved);
}

/** A crew member adds a receipt: { day, amount, what, photo } (photo is a data URL). */
async function add(company, crew, b, photoBytes) {
  const day = String(b.day || today(company));
  if (!T.isDate(day)) V.bad('Pick the day you bought it.');
  if (day > today(company)) V.bad("That day hasn't happened yet.");
  if (day < T.shift(today(company), -Math.max(7, Number(company.max_days_back) || 0))) V.bad('That day is too far back. Ask the boss to add it.');
  if (await locked(company.id, weekOf(company, day))) V.bad('That week is approved and locked. Ask the boss to add it.');
  const amount = Number(String(b.amount == null ? '' : b.amount).replace(/[$,\s]/g, ''));
  if (!isFinite(amount) || amount <= 0) V.bad('Enter how much you paid, like 42.50.');
  if (amount > MAX_AMOUNT) V.bad('That amount is too big. Check it, or ask the boss.');
  const what = String(b.what || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (what.length < 2) V.bad('Say what it was for, like "Gas for the mower" or "PVC fittings for the leak on Oak St".');
  if (!b.photo) V.bad('Take a picture of the receipt.');
  const p = photoBytes(b.photo);
  const r = await db.one(`INSERT INTO reimbursements (company_id, crew_id, day, amount, what, mime, data) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [company.id, crew.id, day, T.round2(amount), what, p.mime, p.buf]);
  return r.id;
}

/** Remove one. Crew: only their own, before the week is approved. Boss (crew = null): any. */
async function remove(company, id, crew) {
  const r = await db.one(`SELECT id, crew_id, to_char(day,'YYYY-MM-DD') AS day FROM reimbursements WHERE id=$1 AND company_id=$2`, [id, company.id]);
  if (!r || (crew && r.crew_id !== crew.id)) V.bad('That receipt was not found.');
  if (crew && await locked(company.id, weekOf(company, r.day))) V.bad('That week is approved and locked. Ask the boss.');
  await db.q('DELETE FROM reimbursements WHERE id=$1', [id]);
  return r;
}

/** The boss turns one down (not paid back), with a reason, or takes that back. */
async function decline(company, id, b) {
  const r = await db.one('SELECT id FROM reimbursements WHERE id=$1 AND company_id=$2', [id, company.id]);
  if (!r) V.bad('That receipt was not found.');
  const undo = !!(b && b.undo);
  await db.q('UPDATE reimbursements SET declined=$1, note=$2 WHERE id=$3', [!undo, undo ? '' : String((b && b.note) || '').trim().slice(0, 200), id]);
}

/** The picture. crewId limits it to that person's own (crew who aren't managers). */
const photo = (companyId, id, crewId) => db.one(`SELECT mime, data FROM reimbursements WHERE id=$1 AND company_id=$2 ${crewId ? 'AND crew_id=$3' : ''}`,
  crewId ? [id, companyId, crewId] : [id, companyId]);

/** Each person's total to pay back that week: { crewId: { total, count, items } }. */
async function byPerson(companyId, ws) {
  const out = {};
  (await week(companyId, ws)).forEach(r => {
    const p = out[r.crewId] || (out[r.crewId] = { total: 0, count: 0, items: [] });
    p.items.push(r);
    if (!r.declined) { p.total = T.round2(p.total + r.amount); p.count++; }
  });
  return out;
}

module.exports = { week, total, add, remove, decline, photo, byPerson };
