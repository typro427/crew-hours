// Parts of the app the boss can turn on or off for each crew member.
// Most are on unless switched off; the members list holds private contact details, so it is off unless switched on.
const FEATURES = {
  hours:      'My hours (time sheet)',
  tasks:      'Tasks',
  roads:      'Roads mowed',
  w_sites:    'Water: sites',
  w_repairs:  'Water: leaks & repairs',
  w_meters:   'Water: meter reading',
  members:    'Members list (private contact info)',
  orders:     'Needs to order',
  jobs:       'Bill\u2019s Billables (address jobs: time in/out, costs, receipts)',
  drives:     'Roads driven checklist (managers always have it)',
  compliance: 'Compliance: daily log, samples, testing, monthly report (managers always have it)',
  gate:       'Gate log (guards: check cars in with address, type, tag photo)',
  autoclock:  'Clock in and out automatically at the guard shack (location)',
  drivein:    'Clock in when driving past the guard shack (clock out by hand)',
  equip:      'Log tractor hours, excavator hours and dump truck loads',
  packages:   'Packages: receive, scan and release packages at the mailroom'
};
const OFF_BY_DEFAULT = new Set(['members', 'orders', 'jobs', 'drives', 'compliance', 'gate', 'autoclock', 'drivein', 'equip', 'packages']);
const can = (crew, key) => OFF_BY_DEFAULT.has(key) ? !!(crew.features && crew.features[key] === true)
  : !crew.features || crew.features[key] !== false;
const forCrew = crew => Object.fromEntries(Object.keys(FEATURES).map(k => [k, can(crew, k)]));
/** Clean a {key: bool} map from the dashboard. */
function clean(f) {
  if (!f || typeof f !== 'object') return null;
  const out = {};
  Object.keys(FEATURES).forEach(k => { out[k] = OFF_BY_DEFAULT.has(k) ? f[k] === true : f[k] !== false; });
  return out;
}
/** Express middleware: 403 unless this crew member has the feature. */
const need = (...keys) => (req, res, next) => keys.some(k => can(req.crew, k)) ? next()
  : res.status(403).json({ error: "The boss hasn't turned this on for you." });
module.exports = { FEATURES, OFF_BY_DEFAULT, can, forCrew, clean, need };
