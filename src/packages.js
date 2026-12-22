// Packages: the office mailroom receives packages (a barcode scanner types the tracking number and presses Enter),
// emails the resident from the members list, and records who released each package and when. Every change goes in
// the package's history. Office staff use it from the crew app (the 'packages' switch, and managers); the boss from
// the dashboard. Same routes for both, mounted twice.
const db = require('./db');
const T = require('./time');
const V = require('./validate');
const E = require('./email');
const config = require('./config');

const CARRIERS = ['UPS', 'FedEx', 'USPS', 'Amazon', 'DHL', 'Other'];
const STATUS = { received: 'Received', notified: 'Notification sent', picked: 'Picked up', returned: 'Returned' };
const DEFAULTS = { place: 'the office mailroom', hours: '9 AM to 5 PM', overdueDays: 7, notify: true, note: '' };

/* ------------------------------ barcodes ------------------------------ */
/** What a scanner sent, cleaned to the tracking number: no spaces, upper case, and the label's extra digits trimmed. */
function clean(raw) {
  let s = String(raw || '').replace(/[\u0000-\u001f\u001d]/g, '').trim().toUpperCase().replace(/[\s-]+/g, '');
  // USPS labels: the barcode starts with 420 + the ZIP (5 or 9 digits) before the 9x tracking number
  let m = /^420(\d{5}|\d{9})(9[2-5]\d{18,24})$/.exec(s);
  if (m) s = m[2];
  // FedEx Ground 96-barcode (and 34-digit Express): the tracking number is the last 12 or 15 digits
  if (/^96\d{20}$/.test(s)) s = s.slice(-15).replace(/^000/, '');
  else if (/^\d{34}$/.test(s)) s = s.slice(-12);
  return s.replace(/[^A-Z0-9]/g, '').slice(0, 60);
}
/** The carrier, from the tracking number's shape, when it's clear. */
function carrierOf(t) {
  if (/^1Z[0-9A-Z]{16}$/.test(t)) return 'UPS';
  if (/^TBA\d{9,15}$/.test(t)) return 'Amazon';
  if (/^(9[2-5]\d{18,24}|[A-Z]{2}\d{9}US)$/.test(t)) return 'USPS';
  if (/^(\d{12}|\d{15}|\d{20}|\d{22})$/.test(t)) return /^(\d{20}|\d{22})$/.test(t) && /^9/.test(t) ? 'USPS' : 'FedEx';
  if (/^(JD\d{16,18}|\d{10})$/.test(t)) return 'DHL';
  return '';
}

/* ------------------------------ settings ------------------------------ */
async function settings(companyId) {
  const r = await db.one('SELECT pkg_settings FROM companies WHERE id=$1', [companyId]);
  return { ...DEFAULTS, ...((r && r.pkg_settings) || {}) };
}
async function saveSettings(company, b) {
  const cur = await settings(company.id);
  const s = {
    place: b.place !== undefined ? String(b.place || '').trim().slice(0, 120) || DEFAULTS.place : cur.place,
    hours: b.hours !== undefined ? String(b.hours || '').trim().slice(0, 120) : cur.hours,
    overdueDays: b.overdueDays !== undefined ? (() => { const n = Number(b.overdueDays); if (!Number.isInteger(n) || n < 1 || n > 90) V.bad('Overdue after: a number of days from 1 to 90.'); return n; })() : cur.overdueDays,
    notify: b.notify !== undefined ? !!b.notify : cur.notify,
    note: b.note !== undefined ? String(b.note || '').trim().slice(0, 500) : cur.note
  };
  await db.q('UPDATE companies SET pkg_settings=$1 WHERE id=$2', [JSON.stringify(s), company.id]);
  return s;
}

/* ------------------------------ residents (the members list) ------------------------------ */
const nameOf = d => [d['First name(s)'], d['Last name']].filter(Boolean).join(' ') || d['Trust or LLC'] || '';
const emailsOf = d => /^(yes|y|true|x)$/i.test(String(d['Undeliverable email'] || '').trim()) ? []
  : [d['Email 1'], d['Email 2']].map(e => String(e || '').trim()).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
/** Everyone the mailroom can receive for: name, Deerfield address, lot, whether there's an email to notify. */
async function residents(companyId) {
  const rows = await db.q(`SELECT id, data FROM members WHERE company_id=$1 AND COALESCE(data->>'Status','Active') NOT ILIKE 'inactive%' ORDER BY position, id`, [companyId]);
  return rows.map(({ id, data: d }) => ({ id, name: nameOf(d), address: d['Deerfield address'] || '', lot: d['Lot'] || d['Lot #'] || d['Parcel ID'] || '',
    email: emailsOf(d).length > 0, noNotices: !!d.__noPackageEmail })).filter(r => r.name || r.address);
}
async function resident(companyId, id) {
  const m = await db.one('SELECT id, data FROM members WHERE id=$1 AND company_id=$2', [Number(id) || 0, companyId]);
  return m ? { id: m.id, name: nameOf(m.data), address: m.data['Deerfield address'] || '', lot: m.data['Lot'] || m.data['Lot #'] || m.data['Parcel ID'] || '', emails: m.data.__noPackageEmail ? [] : emailsOf(m.data), data: m.data } : null;
}

/* ------------------------------ packages ------------------------------ */
const COLS = `p.id, p.tracking, p.carrier, p.recipient, p.member_id, p.address, p.lot, p.status, p.notes, p.received_at, p.received_by,
  p.notified_at, p.notify_count, p.notify_error, p.picked_at, p.released_by, p.picked_up_by, p.returned_at, p.updated_at, (p.photo IS NOT NULL) AS has_photo`;
function out(r, overdueDays, now) {
  const waiting = r.status === 'received' || r.status === 'notified';
  const days = Math.floor((now - new Date(r.received_at)) / 864e5);
  return { id: r.id, tracking: r.tracking, carrier: r.carrier, recipient: r.recipient, memberId: r.member_id, address: r.address, lot: r.lot,
    status: r.status, statusLabel: STATUS[r.status], notes: r.notes || '', receivedAt: r.received_at, receivedBy: r.received_by,
    notifiedAt: r.notified_at, notifyCount: r.notify_count || 0, notifyError: r.notify_error || '', pickedAt: r.picked_at, releasedBy: r.released_by || '',
    pickedUpBy: r.picked_up_by || '', returnedAt: r.returned_at, photo: !!r.has_photo, waiting, days, overdue: waiting && days >= overdueDays };
}
async function event(t, companyId, id, who, action, detail) {
  await t.q('INSERT INTO package_events (company_id, package_id, who, action, detail) VALUES ($1,$2,$3,$4,$5)', [companyId, id, who, action, detail || '']);
}
async function getRow(companyId, id) {
  return db.one(`SELECT ${COLS} FROM packages p WHERE p.id=$1 AND p.company_id=$2`, [Number(id) || 0, companyId]);
}

/** The dashboard: counts, and the packages that match a search. */
async function list(company, q) {
  const s = await settings(company.id), now = Date.now();
  const tz = company.timezone || 'America/New_York', today = T.localNow(tz).date;
  const counts = await db.one(`SELECT
      count(*) FILTER (WHERE status IN ('received','notified')) AS waiting,
      count(*) FILTER (WHERE (received_at AT TIME ZONE $2)::date = $3) AS received_today,
      count(*) FILTER (WHERE status='picked' AND (picked_at AT TIME ZONE $2)::date = $3) AS picked_today,
      count(*) FILTER (WHERE status IN ('received','notified') AND received_at < now() - make_interval(days => $4)) AS overdue
    FROM packages WHERE company_id=$1`, [company.id, tz, today, s.overdueDays]);
  const where = ['p.company_id=$1'], args = [company.id];
  const text = String((q && q.q) || '').trim().slice(0, 80);
  if (text) {
    args.push('%' + text.toLowerCase().replace(/[%_\\]/g, '\\$&') + '%', '%' + clean(text) + '%');
    where.push(`(lower(p.recipient) LIKE $${args.length - 1} OR lower(p.address) LIKE $${args.length - 1} OR lower(p.lot) LIKE $${args.length - 1} OR (length($${args.length}) > 4 AND p.tracking LIKE $${args.length}))`);
  }
  const st = String((q && q.status) || 'waiting');
  if (st === 'waiting') where.push("p.status IN ('received','notified')");
  else if (st === 'overdue') { args.push(s.overdueDays); where.push(`p.status IN ('received','notified') AND p.received_at < now() - make_interval(days => $${args.length})`); }
  else if (STATUS[st]) { args.push(st); where.push(`p.status=$${args.length}`); }
  if (q && q.memberId) { args.push(Number(q.memberId) || 0); where.push(`p.member_id=$${args.length}`); }
  const rows = await db.q(`SELECT ${COLS} FROM packages p WHERE ${where.join(' AND ')} ORDER BY p.received_at DESC LIMIT 300`, args);
  return { counts: { waiting: +counts.waiting, receivedToday: +counts.received_today, pickedToday: +counts.picked_today, overdue: +counts.overdue },
    packages: rows.map(r => out(r, s.overdueDays, now)), settings: s, carriers: CARRIERS, statuses: STATUS, emailOn: !config.mail.logOnly };
}

/** One package with its whole history. */
async function one(company, id) {
  const r = await getRow(company.id, id);
  if (!r) V.bad('That package was not found.');
  const s = await settings(company.id);
  const history = await db.q('SELECT at, who, action, detail FROM package_events WHERE package_id=$1 ORDER BY at, id', [r.id]);
  return { ...out(r, s.overdueDays, Date.now()), history };
}

/** A scan at the pickup counter: the packages waiting with that tracking number (or ending in it). */
async function lookup(company, code) {
  const t = clean(code);
  if (t.length < 4) V.bad('Scan the barcode, or type at least 4 characters of the tracking number.');
  const s = await settings(company.id);
  const rows = await db.q(`SELECT ${COLS} FROM packages p WHERE p.company_id=$1 AND (p.tracking=$2 OR p.tracking LIKE $3 OR $2 LIKE '%' || p.tracking)
    ORDER BY (p.status IN ('received','notified')) DESC, p.received_at DESC LIMIT 20`, [company.id, t, '%' + t]);
  return { code: t, packages: rows.map(r => out(r, s.overdueDays, Date.now())) };
}

/** Is this tracking number already in? (checked as it's scanned, before saving) */
async function duplicate(companyId, tracking, exceptId) {
  return db.one(`SELECT ${COLS} FROM packages p WHERE p.company_id=$1 AND p.tracking=$2 AND p.id<>$3 ORDER BY p.received_at DESC LIMIT 1`, [companyId, tracking, exceptId || 0]);
}

function photoOf(photoBytes, data) {
  if (!data) return null;
  const p = photoBytes(data);
  return p;
}

/** Receive a package. b: { tracking, carrier, memberId, recipient, address, lot, notes, photo, allowDuplicate } */
async function receive(company, who, b, photoBytes) {
  const tracking = clean(b.tracking);
  if (tracking.length < 4) V.bad('Scan the shipping label, or type the tracking number.');
  const carrier = CARRIERS.includes(b.carrier) ? b.carrier : V.bad('Pick the carrier.');
  const dup = await duplicate(company.id, tracking);
  if (dup && !b.allowDuplicate) {
    const e = new T.InputError(`This tracking number is already in: ${dup.recipient}, received ${new Date(dup.received_at).toLocaleDateString('en-US', { timeZone: company.timezone || 'America/New_York' })} (${STATUS[dup.status]}).`);
    e.extra = { duplicate: dup.id }; throw e;
  }
  let res = null;
  if (b.memberId) { res = await resident(company.id, b.memberId); if (!res) V.bad('That resident was not found. Search again.'); }
  const recipient = String(b.recipient || (res && res.name) || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (recipient.length < 2) V.bad("Type the recipient's name, or pick them from the list.");
  const address = String(b.address != null && b.address !== '' ? b.address : (res && res.address) || '').trim().slice(0, 200);
  const lot = String(b.lot != null && b.lot !== '' ? b.lot : (res && res.lot) || '').trim().slice(0, 40);
  if (!address && !lot) V.bad('Pick the property address or lot.');
  const p = photoOf(photoBytes, b.photo);
  const notes = String(b.notes || '').trim().slice(0, 500);
  const id = await db.tx(async t => {
    const r = await t.one(`INSERT INTO packages (company_id, tracking, carrier, recipient, member_id, address, lot, notes, received_by, photo, photo_mime)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [company.id, tracking, carrier, recipient, res ? res.id : null, address, lot, notes, who, p ? p.buf : null, p ? p.mime : null]);
    await event(t, company.id, r.id, who, 'Received', `${carrier} ${tracking} for ${recipient}${address ? ', ' + address : ''}${lot ? ' (lot ' + lot + ')' : ''}${dup ? ' · scanned again although already in' : ''}`);
    return r.id;
  });
  const s = await settings(company.id);
  let notice = null;
  if (s.notify && b.notify !== false) notice = await notify(company, id, who, { auto: true });
  return { id, notice, package: await one(company, id) };
}

/** Change the recipient, property, carrier or notes. */
async function edit(company, who, id, b) {
  const r = await getRow(company.id, id);
  if (!r) V.bad('That package was not found.');
  const ch = [], set = {};
  if (b.memberId !== undefined && b.memberId) {
    const res = await resident(company.id, b.memberId); if (!res) V.bad('That resident was not found.');
    Object.assign(set, { member_id: res.id, recipient: res.name || r.recipient, address: res.address, lot: res.lot });
  }
  for (const [k, col, max] of [['recipient', 'recipient', 120], ['address', 'address', 200], ['lot', 'lot', 40], ['notes', 'notes', 500]]) {
    if (b[k] !== undefined) set[col] = String(b[k] || '').trim().slice(0, max);
  }
  if (b.carrier !== undefined) set.carrier = CARRIERS.includes(b.carrier) ? b.carrier : V.bad('Pick the carrier.');
  if (b.tracking !== undefined) {
    const t = clean(b.tracking); if (t.length < 4) V.bad('The tracking number is too short.');
    if (t !== r.tracking && await duplicate(company.id, t, r.id) && !b.allowDuplicate) V.bad('Another package already has that tracking number.');
    set.tracking = t;
  }
  if (set.recipient !== undefined && set.recipient.length < 2) V.bad("Type the recipient's name.");
  const keys = Object.keys(set).filter(k => String(set[k] ?? '') !== String(r[k] ?? ''));
  if (!keys.length) return one(company, id);
  const names = { recipient: 'recipient', address: 'address', lot: 'lot', notes: 'notes', carrier: 'carrier', tracking: 'tracking number', member_id: 'resident' };
  keys.forEach(k => { if (k !== 'member_id') ch.push(`${names[k]}: “${r[k] || ''}” → “${set[k] || ''}”`); });
  await db.tx(async t => {
    await t.q(`UPDATE packages SET ${keys.map((k, i) => `${k}=$${i + 3}`).join(', ')}, updated_at=now() WHERE id=$1 AND company_id=$2`, [r.id, company.id, ...keys.map(k => set[k])]);
    await event(t, company.id, r.id, who, 'Changed', ch.join('; '));
  });
  return one(company, id);
}

/** Email the resident that the package is in. Again ("resend") whenever asked. */
async function notify(company, id, who, opts) {
  const r = await getRow(company.id, id);
  if (!r) V.bad('That package was not found.');
  if (r.status === 'picked' || r.status === 'returned') V.bad(`That package was already ${r.status === 'picked' ? 'picked up' : 'returned'}.`);
  const res = r.member_id ? await resident(company.id, r.member_id) : null;
  const to = (opts && opts.email) ? [String(opts.email).trim()] : res ? res.emails : [];
  if (opts && opts.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to[0])) V.bad('That email address doesn’t look right.');
  if (!to.length) {
    const why = !res ? 'No resident from the members list is picked for this package, so there is no email to send to.' : res.data.__noPackageEmail ? `${res.name} asked not to get package emails.` : `${res.name} has no email address in the members list.`;
    await db.tx(t => event(t, company.id, r.id, who, 'Not notified', why));
    await db.q('UPDATE packages SET notify_error=$1 WHERE id=$2', [why, r.id]);
    if (opts && opts.auto) return { sent: false, why };
    V.bad(why + ' Add an email on the Members page, or type one here.');
  }
  const s = await settings(company.id), tz = company.timezone || 'America/New_York';
  const when = new Date(r.received_at).toLocaleString('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const subject = `Your ${r.carrier === 'Other' ? '' : r.carrier + ' '}package is waiting at ${s.place}`;
  const pick = `Pick it up at ${s.place}${s.hours ? `, open ${s.hours}` : ''}.`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2328;max-width:560px;font-size:15px;line-height:1.5">
    <p>Hello ${E.esc(r.recipient)},</p>
    <p>A package came in for you.</p>
    <table style="border-collapse:collapse;margin:8px 0 14px">
      <tr><td style="padding:3px 14px 3px 0;color:#666">Carrier</td><td><b>${E.esc(r.carrier)}</b></td></tr>
      <tr><td style="padding:3px 14px 3px 0;color:#666">Received</td><td><b>${E.esc(when)}</b></td></tr>
      ${r.address ? `<tr><td style="padding:3px 14px 3px 0;color:#666">For</td><td>${E.esc(r.address)}${r.lot ? ' (lot ' + E.esc(r.lot) + ')' : ''}</td></tr>` : ''}
      <tr><td style="padding:3px 14px 3px 0;color:#666">Tracking</td><td style="font-family:monospace">…${E.esc(r.tracking.slice(-6))}</td></tr>
    </table>
    <p style="font-size:16px"><b>${E.esc(pick)}</b></p>
    ${s.note ? `<p>${E.esc(s.note)}</p>` : ''}
    <p style="color:#888;font-size:12px;margin-top:22px">${E.esc(company.name)} · sent by the mailroom's package system. Please don't reply to this email.</p></div>`;
  const text = `Hello ${r.recipient},\n\nA package came in for you.\nCarrier: ${r.carrier}\nReceived: ${when}\n${r.address ? 'For: ' + r.address + '\n' : ''}Tracking: ...${r.tracking.slice(-6)}\n\n${pick}\n${s.note ? '\n' + s.note + '\n' : ''}`;
  let ok = true;
  try { await E.send({ to, subject, html, text, fromName: company.name + ' Mailroom' }); } catch (e) { ok = false; }
  await db.tx(async t => {
    if (ok) await t.q(`UPDATE packages SET status=CASE WHEN status='received' THEN 'notified' ELSE status END, notified_at=now(), notify_count=notify_count+1, notify_error=NULL, updated_at=now() WHERE id=$1`, [r.id]);
    else await t.q('UPDATE packages SET notify_error=$1 WHERE id=$2', ['The email could not be sent. Try again.', r.id]);
    await event(t, company.id, r.id, who, ok ? ((r.notify_count || 0) ? 'Notification sent again' : 'Notification sent') : 'Notification failed', `Email to ${to.join(', ')}`);
  });
  if (!ok && !(opts && opts.auto)) V.bad('The email could not be sent. Try again in a minute.');
  return { sent: ok, to };
}

/** Release a package to the resident (after the confirmation screen). */
async function pickup(company, who, id, b) {
  const r = await getRow(company.id, id);
  if (!r) V.bad('That package was not found.');
  if (r.status === 'picked') V.bad(`Already picked up${r.picked_up_by ? ' by ' + r.picked_up_by : ''}, released by ${r.released_by}.`);
  if (r.status === 'returned') V.bad('That package was returned to the carrier.');
  const by = String((b && b.pickedUpBy) || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (by.length < 2) V.bad('Type the name of the person picking it up.');
  await db.tx(async t => {
    await t.q("UPDATE packages SET status='picked', picked_at=now(), released_by=$1, picked_up_by=$2, updated_at=now() WHERE id=$3", [who, by, r.id]);
    await event(t, company.id, r.id, who, 'Picked up', `Released by ${who} to ${by}${b && b.note ? ' · ' + String(b.note).slice(0, 200) : ''}`);
  });
  return one(company, id);
}

/** Returned to the carrier (refused, wrong address, never picked up). */
async function returned(company, who, id, b) {
  const r = await getRow(company.id, id);
  if (!r) V.bad('That package was not found.');
  if (r.status === 'picked' || r.status === 'returned') V.bad(`That package was already ${r.status === 'picked' ? 'picked up' : 'returned'}.`);
  const why = String((b && b.reason) || '').trim().slice(0, 200);
  await db.tx(async t => {
    await t.q("UPDATE packages SET status='returned', returned_at=now(), released_by=$1, updated_at=now() WHERE id=$2", [who, r.id]);
    await event(t, company.id, r.id, who, 'Returned', why || 'Returned to the carrier');
  });
  return one(company, id);
}

/** Undo a pickup or return made by mistake: back to waiting. */
async function undo(company, who, id) {
  const r = await getRow(company.id, id);
  if (!r) V.bad('That package was not found.');
  if (r.status !== 'picked' && r.status !== 'returned') V.bad('That package is still waiting.');
  await db.tx(async t => {
    await t.q("UPDATE packages SET status=CASE WHEN notified_at IS NULL THEN 'received' ELSE 'notified' END, picked_at=NULL, returned_at=NULL, released_by=NULL, picked_up_by=NULL, updated_at=now() WHERE id=$1", [r.id]);
    await event(t, company.id, r.id, who, 'Back to waiting', `Undid “${STATUS[r.status]}”${r.picked_up_by ? ' (' + r.picked_up_by + ')' : ''}`);
  });
  return one(company, id);
}

/* ------------------------------ reports ------------------------------ */
/** Rows for a report. kind: received | picked | waiting | all. from/to: dates. Also by carrier, resident or property. */
async function report(company, q) {
  const tz = company.timezone || 'America/New_York', today = T.localNow(tz).date;
  const from = T.isDate(String(q.from || '')) ? q.from : T.shift(today, -30), to = T.isDate(String(q.to || '')) ? q.to : today;
  if (from > to) V.bad('The start date is after the end date.');
  const kind = ['received', 'picked', 'waiting', 'all'].includes(q.kind) ? q.kind : 'received';
  const where = ['p.company_id=$1'], args = [company.id, tz, from, to];
  if (kind === 'received' || kind === 'all') where.push('(p.received_at AT TIME ZONE $2)::date BETWEEN $3 AND $4');
  if (kind === 'picked') where.push("p.status='picked' AND (p.picked_at AT TIME ZONE $2)::date BETWEEN $3 AND $4");
  if (kind === 'waiting') where.push("p.status IN ('received','notified') AND $2::text IS NOT NULL AND $3::date IS NOT NULL AND $4::date IS NOT NULL");
  if (q.carrier && CARRIERS.includes(q.carrier)) { args.push(q.carrier); where.push(`p.carrier=$${args.length}`); }
  if (q.memberId) { args.push(Number(q.memberId) || 0); where.push(`p.member_id=$${args.length}`); }
  if (q.property) { args.push('%' + String(q.property).toLowerCase().replace(/[%_\\]/g, '\\$&') + '%'); where.push(`(lower(p.address) LIKE $${args.length} OR lower(p.lot) LIKE $${args.length})`); }
  const rows = await db.q(`SELECT ${COLS} FROM packages p WHERE ${where.join(' AND ')} ORDER BY p.received_at`, args);
  const s = await settings(company.id), now = Date.now();
  const list = rows.map(r => out(r, s.overdueDays, now));
  const byCarrier = {}; list.forEach(p => { byCarrier[p.carrier] = (byCarrier[p.carrier] || 0) + 1; });
  return { from, to, kind, packages: list, byCarrier, total: list.length };
}
const fmtAt = (d, tz) => d ? new Date(d).toLocaleString('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit' }) : '';
const HEAD = ['Tracking number', 'Carrier', 'Recipient', 'Property', 'Lot', 'Status', 'Received', 'Received by', 'Notified', 'Notices sent', 'Picked up', 'Released by', 'Picked up by', 'Returned', 'Days waiting', 'Notes'];
const rowOf = (p, tz) => [p.tracking, p.carrier, p.recipient, p.address, p.lot, p.statusLabel, fmtAt(p.receivedAt, tz), p.receivedBy, fmtAt(p.notifiedAt, tz), p.notifyCount,
  fmtAt(p.pickedAt, tz), p.releasedBy, p.pickedUpBy, fmtAt(p.returnedAt, tz), p.waiting ? p.days : '', p.notes];
async function csv(company, q) {
  const r = await report(company, q), tz = company.timezone || 'America/New_York';
  const cell = v => { let s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [HEAD, ...r.packages.map(p => rowOf(p, tz))].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
async function xlsx(company, q) {
  const r = await report(company, q), tz = company.timezone || 'America/New_York';
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Packages');
  ws.columns = HEAD.map(h => ({ header: h, width: /Tracking|Recipient|Property|Notes/.test(h) ? 26 : 15 }));
  ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }];
  r.packages.forEach(p => ws.addRow(rowOf(p, tz)));
  ws.autoFilter = { from: 'A1', to: { row: 1, column: HEAD.length } };
  const c = wb.addWorksheet('By carrier');
  c.columns = [{ header: 'Carrier', width: 14 }, { header: 'Packages', width: 12 }]; c.getRow(1).font = { bold: true };
  Object.entries(r.byCarrier).sort((a, b) => b[1] - a[1]).forEach(([k, n]) => c.addRow([k, n]));
  c.addRow(['Total', r.total]).font = { bold: true };
  const h = wb.addWorksheet('Package history');
  h.columns = [{ header: 'When', width: 20 }, { header: 'Tracking number', width: 26 }, { header: 'Who', width: 18 }, { header: 'What', width: 22 }, { header: 'Detail', width: 60 }];
  h.getRow(1).font = { bold: true };
  if (r.packages.length) {
    const ev = await db.q(`SELECT e.at, p.tracking, e.who, e.action, e.detail FROM package_events e JOIN packages p ON p.id=e.package_id WHERE e.package_id = ANY($1::int[]) ORDER BY e.at, e.id`, [r.packages.map(p => p.id)]);
    ev.forEach(e => h.addRow([fmtAt(e.at, tz), e.tracking, e.who, e.action, e.detail]));
  }
  return { buf: await wb.xlsx.writeBuffer(), name: `packages-${r.kind}-${r.from}-to-${r.to}.xlsx` };
}

/** A resident asks not to get package emails (or wants them again). */
async function setNoNotices(company, memberId, off) {
  const m = await db.one('SELECT id FROM members WHERE id=$1 AND company_id=$2', [Number(memberId) || 0, company.id]);
  if (!m) V.bad('That resident was not found.');
  await db.q(`UPDATE members SET data = CASE WHEN $1 THEN data || '{"__noPackageEmail": true}'::jsonb ELSE data - '__noPackageEmail' END WHERE id=$2`, [!!off, m.id]);
}

/* ------------------------------ routes ------------------------------ */
function mount(r, prefix, guard, who) {
  const g = guard ? (Array.isArray(guard) ? guard : [guard]) : [];
  const K = require('./tasks');
  r.get(prefix, ...g, async (req, res) => res.json(await list(req.company, req.query)));
  r.get(prefix + '/residents', ...g, async (req, res) => res.json({ residents: await residents(req.company.id) }));
  r.get(prefix + '/lookup', ...g, async (req, res) => res.json(await lookup(req.company, req.query.code)));
  r.get(prefix + '/check', ...g, async (req, res) => {
    const t = clean(req.query.code), d = t.length >= 4 ? await duplicate(req.company.id, t) : null, s = await settings(req.company.id);
    res.json({ tracking: t, carrier: carrierOf(t), duplicate: d ? out(d, s.overdueDays, Date.now()) : null });
  });
  r.get(prefix + '/report', ...g, async (req, res) => res.json(await report(req.company, req.query)));
  r.get(prefix + '/report.csv', ...g, async (req, res) => {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="packages-${req.query.kind || 'received'}.csv"` }).send('\uFEFF' + await csv(req.company, req.query));
  });
  r.get(prefix + '/report.xlsx', ...g, async (req, res) => {
    const x = await xlsx(req.company, req.query);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${x.name}"` }).send(Buffer.from(x.buf));
  });
  r.get(prefix + '/settings', ...g, async (req, res) => res.json(await settings(req.company.id)));
  r.get(prefix + '/:id(\\d+)', ...g, async (req, res) => res.json(await one(req.company, req.params.id)));
  r.get(prefix + '/:id(\\d+)/photo', ...g, async (req, res) => {
    const p = await db.one('SELECT photo, photo_mime FROM packages WHERE id=$1 AND company_id=$2', [Number(req.params.id), req.company.id]);
    if (!p || !p.photo) return res.status(404).end();
    res.set({ 'Content-Type': p.photo_mime, 'Cache-Control': 'private, max-age=86400' }).send(p.photo);
  });
  r.post(prefix, ...g, async (req, res) => {
    try { res.json(await receive(req.company, who(req), req.body || {}, K.photoBytes)); }
    catch (e) { if (e.extra) return res.status(409).json({ error: e.message, ...e.extra }); throw e; }
  });
  r.put(prefix + '/:id(\\d+)', ...g, async (req, res) => res.json(await edit(req.company, who(req), req.params.id, req.body || {})));
  r.post(prefix + '/:id(\\d+)/notify', ...g, async (req, res) => { const n = await notify(req.company, req.params.id, who(req), { email: (req.body || {}).email }); res.json({ notice: n, package: await one(req.company, req.params.id) }); });
  r.post(prefix + '/:id(\\d+)/pickup', ...g, async (req, res) => res.json(await pickup(req.company, who(req), req.params.id, req.body || {})));
  r.post(prefix + '/:id(\\d+)/return', ...g, async (req, res) => res.json(await returned(req.company, who(req), req.params.id, req.body || {})));
  r.post(prefix + '/:id(\\d+)/undo', ...g, async (req, res) => res.json(await undo(req.company, who(req), req.params.id)));
}
/** The boss only: settings and residents' email choice. */
function mountAdmin(r, prefix) {
  r.put(prefix + '/settings', async (req, res) => res.json(await saveSettings(req.company, req.body || {})));
  r.post(prefix + '/residents/:id/notices', async (req, res) => { await setNoNotices(req.company, req.params.id, !(req.body || {}).on); res.json({ residents: await residents(req.company.id) }); });
}

module.exports = { clean, carrierOf, settings, saveSettings, residents, list, one, lookup, receive, edit, notify, pickup, returned, undo, report, csv, xlsx, mount, mountAdmin, CARRIERS, STATUS };
