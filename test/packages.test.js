// Packages at the mailroom: office staff receive (a scan), the resident is emailed, a pickup is released and recorded,
// every change is in the history; reports and downloads; who may do what. Made-up names, places and numbers only.
process.env.DISABLE_SCHEDULER = '1';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { app } = require('../src/server');
const db = require('../src/db');
const E = require('../src/email');
const P = require('../src/packages');

const PNG = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64');
let server, base, O, slug, office, worker, sam, pat;
before(async () => {
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await require('../src/migrate').migrate();
  await new Promise(ok => { server = app.listen(0, ok); });
  base = 'http://127.0.0.1:' + server.address().port;
  let cookie = '';
  O = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'x-ch': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : ct.includes('sheet') ? Buffer.from(await r.arrayBuffer()) : await r.text(), type: ct };
  };
  await O('POST', '/api/signup', { company: 'Deerfield', name: 'Tyler', email: 'boss@example.com', password: 'LongPass1!' });
  slug = (await db.one('SELECT slug FROM companies')).slug;
  await O('POST', '/api/admin/crew', { name: 'Olive Office', pin: '4444' });
  await O('POST', '/api/admin/crew', { name: 'Jake', pin: '1111' });
  const id = (await db.one("SELECT id FROM crew WHERE name='Olive Office'")).id;
  await O('PUT', '/api/admin/crew/' + id, { features: { hours: true, packages: true, tasks: false, roads: false, w_sites: false, w_repairs: false, w_meters: false } });
  await O('POST', '/api/admin/members/import', {
    columns: ['Deerfield address', 'First name(s)', 'Last name', 'Email 1', 'Status'],
    rows: [
      { 'Deerfield address': '141 Deer Run Pt', 'First name(s)': 'Sam', 'Last name': 'Sample', 'Email 1': 'sam@example.com', Status: 'Active' },
      { 'Deerfield address': '470 Deerfield Landing', 'First name(s)': 'Pat', 'Last name': 'Example', 'Email 1': '', Status: 'Active' },
      { 'Deerfield address': '9 Elk Ridge', 'First name(s)': 'Old', 'Last name': 'Owner', Status: 'Inactive / sold' }]
  });
  const crew = tok => async (method, path, body) => {
    const r = await fetch(`${base}/api/c/${slug}${path}`, { method, headers: { 'x-ch': '1', 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text(), type: ct };
  };
  office = crew((await crew()('POST', '/login', { pin: '4444' })).body.token);
  worker = crew((await crew()('POST', '/login', { pin: '1111' })).body.token);
  const res = (await office('GET', '/packages/residents')).body.residents;
  sam = res.find(r => r.name === 'Sam Sample'); pat = res.find(r => r.name === 'Pat Example');
});
after(async () => { server.close(); await db.pool.end(); });

test('barcodes: the label’s extra digits are trimmed, the carrier is recognized', () => {
  assert.strictEqual(P.clean(' 1z 999aa1 0123456784\r'), '1Z999AA10123456784');
  assert.strictEqual(P.carrierOf('1Z999AA10123456784'), 'UPS');
  assert.strictEqual(P.clean('42037762' + '9400111899223344556677'), '9400111899223344556677', 'USPS: 420 + ZIP in front');
  assert.strictEqual(P.carrierOf('9400111899223344556677'), 'USPS');
  assert.strictEqual(P.carrierOf('TBA301234567890'), 'Amazon');
  assert.strictEqual(P.carrierOf('781234567890'), 'FedEx');
  assert.strictEqual(P.clean('9622001560000000000000781234567890'.slice(0, 34)), '781234567890', 'FedEx 34-digit: the last 12');
});

test('who can: the office (switched on), not other crew; the dashboard', async () => {
  assert.strictEqual((await worker('GET', '/packages')).status, 403);
  assert.strictEqual((await office('GET', '/packages')).status, 200);
  assert.strictEqual((await O('GET', '/api/admin/packages')).status, 200);
  assert.ok(!(await office('GET', '/packages/residents')).body.residents.some(r => r.name === 'Old Owner'), 'inactive members left out');
  assert.strictEqual((await office('PUT', '/packages/settings', { hours: 'never' })).status, 404, 'settings are the boss’s');
  const s = (await O('PUT', '/api/admin/packages/settings', { place: 'the Deerfield office mailroom', hours: '9 AM to 5 PM', overdueDays: 7 })).body;
  assert.strictEqual(s.hours, '9 AM to 5 PM');
  assert.strictEqual((await O('PUT', '/api/admin/packages/settings', { overdueDays: 0 })).status, 400);
});

let first;
test('receive: scan, resident, carrier, photo; emailed; a second scan of the same label is caught', async () => {
  E.send.outbox.length = 0;
  // what's needed
  assert.match((await office('POST', '/packages', { tracking: '12', carrier: 'UPS', memberId: sam.id })).body.error, /Scan the shipping label/);
  assert.match((await office('POST', '/packages', { tracking: '1Z999AA10123456784', memberId: sam.id })).body.error, /carrier/);
  assert.match((await office('POST', '/packages', { tracking: '1Z999AA10123456784', carrier: 'UPS' })).body.error, /recipient/);
  // the scan, checked as it comes in
  let c = (await office('GET', '/packages/check?code=' + encodeURIComponent('1z999aa10123456784'))).body;
  assert.deepStrictEqual([c.tracking, c.carrier, c.duplicate], ['1Z999AA10123456784', 'UPS', null]);
  let r = await office('POST', '/packages', { tracking: '1z999aa10123456784', carrier: 'UPS', memberId: sam.id, photo: PNG, notes: 'Large box' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  first = r.body.package;
  assert.deepStrictEqual([first.recipient, first.address, first.status, first.receivedBy, first.photo], ['Sam Sample', '141 Deer Run Pt', 'notified', 'Olive Office', true]);
  assert.deepStrictEqual(r.body.notice.to, ['sam@example.com']);
  const mail = E.send.outbox.find(m => m.to.includes('sam@example.com'));
  assert.match(mail.subject, /^Your UPS package is waiting at the Deerfield office mailroom$/);
  assert.match(mail.html, /Hello Sam Sample/); assert.match(mail.html, /9 AM to 5 PM/); assert.match(mail.text, /Carrier: UPS/);
  // the same label again
  c = (await office('GET', '/packages/check?code=1Z999AA10123456784')).body;
  assert.strictEqual(c.duplicate.id, first.id);
  r = await office('POST', '/packages', { tracking: '1Z999AA10123456784', carrier: 'UPS', memberId: sam.id });
  assert.strictEqual(r.status, 409); assert.match(r.body.error, /already in: Sam Sample/); assert.strictEqual(r.body.duplicate, first.id);
  // no email on file: saved, not emailed, and it says why
  r = await office('POST', '/packages', { tracking: 'TBA301234567890', carrier: 'Amazon', memberId: pat.id });
  assert.strictEqual(r.body.notice.sent, false); assert.match(r.body.notice.why, /no email address/);
  assert.strictEqual(r.body.package.status, 'received');
  // someone not in the members list, typed in
  r = await office('POST', '/packages', { tracking: '9400111899223344556677', carrier: 'USPS', recipient: 'Guest of Lot 12', address: 'Lot 12' });
  assert.strictEqual(r.body.package.recipient, 'Guest of Lot 12');
});

test('dashboard counts, search by name, lot and partial tracking number', async () => {
  let d = (await office('GET', '/packages')).body;
  assert.deepStrictEqual(d.counts, { waiting: 3, receivedToday: 3, pickedToday: 0, overdue: 0 });
  assert.strictEqual((await office('GET', '/packages?q=sample')).body.packages.length, 1);
  assert.strictEqual((await office('GET', '/packages?q=lot 12')).body.packages.length, 1);
  assert.strictEqual((await office('GET', '/packages?q=10123456784')).body.packages[0].id, first.id, 'end of the tracking number');
  assert.strictEqual((await office('GET', '/packages/lookup?code=1Z999AA10123456784')).body.packages[0].id, first.id);
  // overdue
  await db.q("UPDATE packages SET received_at = now() - interval '8 days' WHERE id=$1", [first.id]);
  d = (await office('GET', '/packages')).body;
  assert.strictEqual(d.counts.overdue, 1); assert.ok(d.packages.find(p => p.id === first.id).overdue);
  assert.strictEqual((await office('GET', '/packages?status=overdue')).body.packages.length, 1);
});

test('resend, edit, pick up (who released it, who took it), undo, return; the whole history', async () => {
  E.send.outbox.length = 0;
  let r = await office('POST', `/packages/${first.id}/notify`, {});
  assert.strictEqual(r.body.notice.sent, true); assert.strictEqual(r.body.package.notifyCount, 2);
  r = await office('POST', `/packages/${first.id}/notify`, { email: 'other@example.com' });
  assert.deepStrictEqual(E.send.outbox.map(m => m.to[0]), ['sam@example.com', 'other@example.com']);
  r = await office('PUT', `/packages/${first.id}`, { notes: 'Large box, heavy' });
  assert.strictEqual(r.body.notes, 'Large box, heavy');
  // released
  assert.match((await office('POST', `/packages/${first.id}/pickup`, {})).body.error, /name of the person/);
  r = await office('POST', `/packages/${first.id}/pickup`, { pickedUpBy: 'Sam Sample', note: 'showed ID' });
  assert.deepStrictEqual([r.body.status, r.body.pickedUpBy, r.body.releasedBy], ['picked', 'Sam Sample', 'Olive Office']);
  assert.ok(r.body.pickedAt);
  assert.match((await office('POST', `/packages/${first.id}/pickup`, { pickedUpBy: 'Again' })).body.error, /Already picked up by Sam Sample/);
  assert.strictEqual((await office('GET', '/packages')).body.counts.pickedToday, 1);
  // a mistake: put back
  r = await O('POST', `/api/admin/packages/${first.id}/undo`);
  assert.strictEqual(r.body.status, 'notified');
  await office('POST', `/packages/${first.id}/pickup`, { pickedUpBy: 'Sam Sample' });
  // returned to the carrier
  const amazon = (await office('GET', '/packages?q=TBA3012')).body.packages[0];
  r = await office('POST', `/packages/${amazon.id}/return`, { reason: 'Refused' });
  assert.strictEqual(r.body.status, 'returned');
  // the history, in order
  const h = (await office('GET', `/packages/${first.id}`)).body.history.map(x => x.action);
  assert.deepStrictEqual(h, ['Received', 'Notification sent', 'Notification sent again', 'Notification sent again', 'Changed', 'Picked up', 'Back to waiting', 'Picked up']);
  // the photo
  const ph = await fetch(`${base}/api/admin/packages/${first.id}/photo`, { headers: { 'x-ch': '1' } });
  assert.strictEqual(ph.status, 401, 'not signed in');
});

test('reports: by date range, picked up, waiting, by carrier and property; Excel and CSV', async () => {
  let r = (await O('GET', '/api/admin/packages/report?kind=received')).body;
  assert.strictEqual(r.total, 3); assert.deepStrictEqual(r.byCarrier, { UPS: 1, Amazon: 1, USPS: 1 });
  assert.strictEqual((await O('GET', '/api/admin/packages/report?kind=picked')).body.total, 1);
  assert.strictEqual((await O('GET', '/api/admin/packages/report?kind=waiting')).body.total, 1);
  assert.strictEqual((await O('GET', '/api/admin/packages/report?kind=all&carrier=USPS')).body.total, 1);
  assert.strictEqual((await O('GET', '/api/admin/packages/report?kind=all&property=deer run')).body.total, 1);
  assert.strictEqual((await O('GET', '/api/admin/packages/report?kind=received&from=2020-01-01&to=2020-01-31')).body.total, 0);
  assert.strictEqual((await O('GET', '/api/admin/packages/report?from=2026-02-01&to=2026-01-01')).status, 400);
  const csv = await office('GET', '/packages/report.csv?kind=all');
  assert.match(csv.type, /text\/csv/); assert.match(csv.body, /Tracking number,Carrier,Recipient/); assert.match(csv.body, /1Z999AA10123456784,UPS,Sam Sample/);
  const x = await O('GET', '/api/admin/packages/report.xlsx?kind=all');
  assert.strictEqual(x.status, 200);
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.body);
  assert.deepStrictEqual(wb.worksheets.map(w => w.name), ['Packages', 'By carrier', 'Package history']);
  assert.strictEqual(wb.getWorksheet('Packages').rowCount, 4);
});

test('a resident who asked for no package emails isn’t emailed', async () => {
  await O('POST', `/api/admin/packages/residents/${sam.id}/notices`, { on: false });
  E.send.outbox.length = 0;
  const r = await office('POST', '/packages', { tracking: '781234567890', carrier: 'FedEx', memberId: sam.id });
  assert.strictEqual(r.body.notice.sent, false); assert.match(r.body.notice.why, /asked not to get package emails/);
  assert.strictEqual(E.send.outbox.length, 0);
  await O('POST', `/api/admin/packages/residents/${sam.id}/notices`, { on: true });
  assert.strictEqual((await office('POST', `/packages/${r.body.id}/notify`, {})).body.notice.sent, true);
});

test('pages load', async () => {
  assert.match((await O('GET', '/packages')).body, /Packages · Crew Hours/);
  assert.match((await O('GET', `/c/${slug}/packages`)).body, new RegExp(`data-slug="${slug}"`));
});
