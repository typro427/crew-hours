// Creates or updates the database tables. Safe to run every time the app starts.
const { pool } = require('./db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS companies (
  id               SERIAL PRIMARY KEY,
  name             TEXT NOT NULL,
  slug             TEXT NOT NULL UNIQUE,
  timezone         TEXT NOT NULL DEFAULT 'America/New_York',
  week_start       SMALLINT NOT NULL DEFAULT 1,          -- 0=Sun .. 6=Sat
  main_label       TEXT NOT NULL DEFAULT 'Work time',
  other_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  other_label      TEXT NOT NULL DEFAULT 'Other time',
  other_options    JSONB NOT NULL DEFAULT '["Shop time","Drive time","Pickup / delivery"]',
  overtime_after   NUMERIC NOT NULL DEFAULT 40,
  max_days_back    INTEGER NOT NULL DEFAULT 14,
  workdays         JSONB NOT NULL DEFAULT '[1,2,3,4,5]',
  summary_hour     SMALLINT NOT NULL DEFAULT 7,
  missing_hour     SMALLINT NOT NULL DEFAULT 18,
  report_emails    TEXT NOT NULL DEFAULT '',
  plan_status      TEXT NOT NULL DEFAULT 'trialing',     -- trialing | active | past_due | canceled
  trial_ends_at    TIMESTAMPTZ,
  stripe_customer_id     TEXT,
  stripe_subscription_id TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS owners (
  id            SERIAL PRIMARY KEY,
  company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS owner_sessions (
  token_hash TEXT PRIMARY KEY,
  owner_id   INTEGER NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  owner_id   INTEGER NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used       BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS crew (
  id          SERIAL PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  pin_hmac    TEXT NOT NULL,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  is_manager  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, pin_hmac)
);

CREATE TABLE IF NOT EXISTS crew_sessions (
  token_hash TEXT PRIMARY KEY,
  crew_id    INTEGER NOT NULL REFERENCES crew(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS entries (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id    INTEGER NOT NULL REFERENCES crew(id) ON DELETE CASCADE,
  day        DATE NOT NULL,
  start_t TEXT NOT NULL DEFAULT '', end_t TEXT NOT NULL DEFAULT '', out_t TEXT NOT NULL DEFAULT '', back_t TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  o_job TEXT NOT NULL DEFAULT '',
  o_start TEXT NOT NULL DEFAULT '', o_end TEXT NOT NULL DEFAULT '', o_out TEXT NOT NULL DEFAULT '', o_back TEXT NOT NULL DEFAULT '',
  o_summary TEXT NOT NULL DEFAULT '',
  hours   NUMERIC NOT NULL DEFAULT 0,
  o_hours NUMERIC NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (crew_id, day)
);
CREATE INDEX IF NOT EXISTS entries_company_day ON entries (company_id, day);

CREATE TABLE IF NOT EXISTS approvals (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  week_start DATE NOT NULL,
  approved   BOOLEAN NOT NULL DEFAULT FALSE,
  changed_by TEXT NOT NULL DEFAULT '',
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, week_start)
);

CREATE TABLE IF NOT EXISTS email_log (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  period     DATE NOT NULL,
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, kind, period)
);
`;

// Changes added after launch (each is safe to run again).
const UPGRADES = `
ALTER TABLE companies ADD COLUMN IF NOT EXISTS plan_tier TEXT NOT NULL DEFAULT 'starter';
-- Old crew links keep working after a company changes its link.
-- Tasks the boss gives the crew; the crew marks them done with notes and photos.
CREATE TABLE IF NOT EXISTS tasks (
  id          SERIAL PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  details     TEXT NOT NULL DEFAULT '',
  assigned_to INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  due         DATE,
  status      TEXT NOT NULL DEFAULT 'open',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at     TIMESTAMPTZ,
  done_by     INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  done_notes  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS tasks_company ON tasks (company_id, status);
CREATE TABLE IF NOT EXISTS task_photos (
  id         SERIAL PRIMARY KEY,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  mime       TEXT NOT NULL,
  data       BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_photos_task ON task_photos (task_id);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES crew(id) ON DELETE SET NULL;
-- Roads the crew mows, with each time they were mowed (date, who, notes, photos).
CREATE TABLE IF NOT EXISTS roads (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (company_id, name)
);
ALTER TABLE roads ADD COLUMN IF NOT EXISTS length_mi NUMERIC;
ALTER TABLE roads ADD COLUMN IF NOT EXISTS p_road SMALLINT;
ALTER TABLE roads ADD COLUMN IF NOT EXISTS p_ditch SMALLINT;
ALTER TABLE roads ADD COLUMN IF NOT EXISTS p_trees SMALLINT;
ALTER TABLE roads ADD COLUMN IF NOT EXISTS surface TEXT NOT NULL DEFAULT '';
ALTER TABLE roads ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
-- Roads and water system sites share one table: kind is 'road' or 'water'.
ALTER TABLE roads ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'road';
ALTER TABLE roads DROP CONSTRAINT IF EXISTS roads_company_id_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS roads_kind_name ON roads (company_id, kind, name);
-- Tasks and water repairs share one table: kind is 'task' or 'repair'.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'task';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS cost NUMERIC;   -- rough cost, for "needs to order" items
-- Leaks & repairs: where it is, and the owner there from the members list.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS owner TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS owner_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS owner_checked BOOLEAN NOT NULL DEFAULT FALSE;
-- Address jobs billing settings: labor rate, markups, visit charge, QuickBooks item names.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS job_billing JSONB;
-- Address-job invoices: drafts made monthly, approved by the boss, then emailed to the client.
CREATE TABLE IF NOT EXISTS job_invoices (
  id           SERIAL PRIMARY KEY,
  company_id   INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id      INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  month        TEXT NOT NULL,
  number       TEXT NOT NULL,
  address      TEXT NOT NULL DEFAULT '',
  customer     TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL DEFAULT '',
  from_name    TEXT NOT NULL DEFAULT '',
  detail       JSONB NOT NULL DEFAULT '{}',
  total        NUMERIC NOT NULL DEFAULT 0,
  invoice_date DATE,
  due_date     DATE,
  status       TEXT NOT NULL DEFAULT 'draft',
  sent_at      TIMESTAMPTZ,
  sent_to      TEXT NOT NULL DEFAULT '',
  approved_by  TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS job_invoices_month ON job_invoices (company_id, month);
-- A crew member's own email: they get a weekly email of their hours and address jobs.
ALTER TABLE crew ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '';
-- Needs to order: ordered (status done) -> arrived, with the real cost.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS arrived_by INTEGER REFERENCES crew(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS actual_cost NUMERIC;
-- Priority tag on tasks, leaks & repairs: urgent, high, normal, low.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'normal';
-- Offline: the phone gives each report an id, so sending it twice never makes two.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS client_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_client_ref ON tasks (company_id, client_ref) WHERE client_ref IS NOT NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS qty TEXT NOT NULL DEFAULT '';   -- how many to order: "4", "2 boxes", "100 ft"
-- Progress updates while a job is underway: a note and/or photos, before it's marked done.
CREATE TABLE IF NOT EXISTS task_updates (
  id         SERIAL PRIMARY KEY,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id    INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  by_name    TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_updates_task ON task_updates (task_id);
ALTER TABLE task_updates ADD COLUMN IF NOT EXISTS client_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS task_updates_client_ref ON task_updates (company_id, client_ref) WHERE client_ref IS NOT NULL;
ALTER TABLE task_photos ADD COLUMN IF NOT EXISTS update_id INTEGER REFERENCES task_updates(id) ON DELETE CASCADE;
-- Which parts of the app each crew member can use (null = everything).
ALTER TABLE crew ADD COLUMN IF NOT EXISTS features JSONB;
-- Members list (searchable database): rows are {column: value}; the column list is kept on the company.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS member_columns JSONB;
CREATE TABLE IF NOT EXISTS members (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  data       JSONB NOT NULL DEFAULT '{}',
  search     TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS members_company ON members (company_id, position);
-- Customer water meters, read in route order each month.
CREATE TABLE IF NOT EXISTS meters (
  id          SERIAL PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL DEFAULT 0,
  account     TEXT NOT NULL DEFAULT '',
  meter_no    TEXT NOT NULL DEFAULT '',
  name        TEXT NOT NULL DEFAULT '',
  address     TEXT NOT NULL DEFAULT '',
  notes       TEXT NOT NULL DEFAULT '',
  start_reading NUMERIC,            -- the last reading from the old sheet, before any reads in the app
  name_check  BOOLEAN NOT NULL DEFAULT FALSE,   -- name not confirmed against the members list
  old_name    TEXT NOT NULL DEFAULT '',
  active      BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX IF NOT EXISTS meters_company ON meters (company_id, seq);
ALTER TABLE meters ADD COLUMN IF NOT EXISTS qb_customer TEXT NOT NULL DEFAULT '';   -- the customer's name exactly as in QuickBooks
-- Properties the boss marked "not needed" on the "not on the route" list.
CREATE TABLE IF NOT EXISTS meter_skips (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  address    TEXT NOT NULL,
  PRIMARY KEY (company_id, address)
);
CREATE TABLE IF NOT EXISTS meter_reads (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  meter_id   INTEGER NOT NULL REFERENCES meters(id) ON DELETE CASCADE,
  reading    NUMERIC NOT NULL,
  month      TEXT NOT NULL,         -- YYYY-MM billing month
  read_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  crew_id    INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  notes      TEXT NOT NULL DEFAULT '',
  UNIQUE (meter_id, month)
);
-- "Can't read" a meter this quarter (type * in the reading box): no reading, a reason in the notes.
ALTER TABLE meter_reads ALTER COLUMN reading DROP NOT NULL;
ALTER TABLE meter_reads ADD COLUMN IF NOT EXISTS cant_read BOOLEAN NOT NULL DEFAULT FALSE;
-- High-usage alerts: the leak report made from a read, or "not a leak" from the boss.
ALTER TABLE meter_reads ADD COLUMN IF NOT EXISTS leak_task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL;
ALTER TABLE meter_reads ADD COLUMN IF NOT EXISTS flag_ok BOOLEAN NOT NULL DEFAULT FALSE;
-- QuickBooks billing settings: rate, item names, base charge, days until due.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS billing JSONB;
-- Address jobs: one entry per visit (time in/out, chemical and material cost, receipts). Separate from hours.
CREATE TABLE IF NOT EXISTS jobs (
  id            SERIAL PRIMARY KEY,
  company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id       INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  day           DATE NOT NULL,
  address       TEXT NOT NULL DEFAULT '',
  owner         TEXT NOT NULL DEFAULT '',
  time_in       TEXT,
  time_out      TEXT,
  chem_cost     NUMERIC,
  material_cost NUMERIC,
  notes         TEXT NOT NULL DEFAULT '',
  client_ref    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS jobs_company ON jobs (company_id, day);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_client_ref ON jobs (company_id, client_ref) WHERE client_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS job_receipts (
  id         SERIAL PRIMARY KEY,
  job_id     INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  mime       TEXT NOT NULL,
  data       BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS job_receipts_job ON job_receipts (job_id);
-- Owner portal (water customers): sign-in links, sessions, who can see which property, notices, documents.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS portal_on BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS portal_users (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email      TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen  TIMESTAMPTZ,
  UNIQUE (company_id, email)
);
CREATE TABLE IF NOT EXISTS portal_access (
  user_id  INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  meter_id INTEGER NOT NULL REFERENCES meters(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, meter_id)
);
CREATE TABLE IF NOT EXISTS portal_tokens (
  token_hash TEXT PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email      TEXT NOT NULL,
  meter_id   INTEGER REFERENCES meters(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used       BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS portal_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS portal_requests (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  meter_id   INTEGER NOT NULL REFERENCES meters(id) ON DELETE CASCADE,
  email      TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  phone      TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS portal_notices (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  kind       TEXT NOT NULL DEFAULT 'info',
  starts     DATE NOT NULL,
  ends       DATE,
  emailed_to INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS portal_docs (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  meter_id   INTEGER REFERENCES meters(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  mime       TEXT NOT NULL,
  data       BYTEA NOT NULL,
  size       INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- App-wide settings (e.g. the phone-notification keys), and the phones that turned notifications on.
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
CREATE TABLE IF NOT EXISTS push_subs (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id    INTEGER NOT NULL REFERENCES crew(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  ua         TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_ok    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS push_subs_crew ON push_subs (crew_id);
-- iPhone app phones (Apple push) sit alongside web-push phones: endpoint 'apns:<device token>'.
ALTER TABLE push_subs ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'web';
ALTER TABLE push_subs ADD COLUMN IF NOT EXISTS sandbox BOOLEAN NOT NULL DEFAULT FALSE;
-- Weather reminders: the company's location, and rules (low below 40°F -> check the well house heaters...).
ALTER TABLE companies ADD COLUMN IF NOT EXISTS weather_lat NUMERIC;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS weather_lon NUMERIC;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS weather_label TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS weather_grid TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS weather_seeded BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS weather_rules (
  id            SERIAL PRIMARY KEY,
  company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  metric        TEXT NOT NULL,
  threshold     NUMERIC NOT NULL,
  hours         INTEGER NOT NULL DEFAULT 24,
  title         TEXT NOT NULL,
  details       TEXT NOT NULL DEFAULT '',
  assigned_to   INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  priority      TEXT NOT NULL DEFAULT 'high',
  email_crew    BOOLEAN NOT NULL DEFAULT FALSE,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  position      INTEGER NOT NULL DEFAULT 0,
  last_fired_at TIMESTAMPTZ,
  last_note     TEXT NOT NULL DEFAULT ''
);
-- QuickBooks Online: the connection (tokens sealed), customers (name + balance), and which customer each meter is.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS qbo_realm TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS qbo_refresh TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS qbo_access TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS qbo_access_exp TIMESTAMPTZ;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS qbo_company TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS qbo_synced_at TIMESTAMPTZ;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS qbo_error TEXT;
CREATE TABLE IF NOT EXISTS qbo_customers (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  qb_id      TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  balance    NUMERIC NOT NULL DEFAULT 0,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (company_id, qb_id)
);
ALTER TABLE meters ADD COLUMN IF NOT EXISTS qbo_id TEXT;
ALTER TABLE meters ADD COLUMN IF NOT EXISTS qbo_manual BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS portal_meter_id INTEGER REFERENCES meters(id) ON DELETE SET NULL;
-- Meters are read quarterly: turn any monthly keys (YYYY-MM) into quarters (YYYY-Q#), keeping the latest read per quarter.
DELETE FROM meter_reads a USING meter_reads b
  WHERE a.month ~ '^[0-9]{4}-[0-9]{2}$' AND b.month ~ '^[0-9]{4}-[0-9]{2}$' AND a.meter_id=b.meter_id
    AND substr(a.month,1,4)=substr(b.month,1,4) AND (substr(a.month,6,2)::int-1)/3=(substr(b.month,6,2)::int-1)/3
    AND (a.month < b.month OR (a.month=b.month AND a.id<b.id));
UPDATE meter_reads SET month = substr(month,1,4) || '-Q' || ((substr(month,6,2)::int-1)/3+1) WHERE month ~ '^[0-9]{4}-[0-9]{2}$';
-- Nightly backup to the owner's Google Drive.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS gdrive_token TEXT;          -- encrypted refresh token
ALTER TABLE companies ADD COLUMN IF NOT EXISTS gdrive_email TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS gdrive_folder TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS gdrive_photos_folder TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS gdrive_last_at TIMESTAMPTZ;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS gdrive_error TEXT;
CREATE TABLE IF NOT EXISTS gdrive_uploaded (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  photo_id   INTEGER NOT NULL,
  PRIMARY KEY (company_id, kind, photo_id)
);
-- Water system readings: the boss picks what to record; the crew logs values.
CREATE TABLE IF NOT EXISTS reading_types (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  unit       TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (company_id, name)
);
CREATE TABLE IF NOT EXISTS readings (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id    INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  taken_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  vals       JSONB NOT NULL DEFAULT '{}',
  notes      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS readings_company ON readings (company_id, taken_at);
CREATE TABLE IF NOT EXISTS road_mows (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  road_id    INTEGER NOT NULL REFERENCES roads(id) ON DELETE CASCADE,
  crew_id    INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  day        DATE NOT NULL,
  notes      TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS road_mows_road ON road_mows (road_id, day);
CREATE TABLE IF NOT EXISTS road_mow_photos (
  id         SERIAL PRIMARY KEY,
  mow_id     INTEGER NOT NULL REFERENCES road_mows(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  mime       TEXT NOT NULL,
  data       BYTEA NOT NULL
);
CREATE INDEX IF NOT EXISTS road_mow_photos_mow ON road_mow_photos (mow_id);
-- Readings taken at a water site, as part of a site check.
ALTER TABLE readings ADD COLUMN IF NOT EXISTS site_id INTEGER REFERENCES roads(id) ON DELETE SET NULL;
ALTER TABLE readings ADD COLUMN IF NOT EXISTS mow_id INTEGER REFERENCES road_mows(id) ON DELETE CASCADE;
-- Which readings apply at each site (null = all of them).
ALTER TABLE roads ADD COLUMN IF NOT EXISTS reading_ids JSONB;
-- Photos the crew adds to a day's hours.
CREATE TABLE IF NOT EXISTS day_photos (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id    INTEGER NOT NULL REFERENCES crew(id) ON DELETE CASCADE,
  day        DATE NOT NULL,
  mime       TEXT NOT NULL,
  data       BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS day_photos_day ON day_photos (company_id, day);
CREATE TABLE IF NOT EXISTS slug_redirects (old_slug TEXT PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE);
-- Board reports: a week or month of what the crew did, with photos. The boss adds notes and picks the photos;
-- the board opens it with a private link (token).
CREATE TABLE IF NOT EXISTS board_reports (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  start_day  DATE NOT NULL,
  end_day    DATE NOT NULL,
  intro      TEXT NOT NULL DEFAULT '',
  notes      JSONB NOT NULL DEFAULT '{}',
  hidden     JSONB NOT NULL DEFAULT '[]',
  token      TEXT NOT NULL,
  sent_at    TIMESTAMPTZ,
  sent_to    TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, start_day, end_day)
);
CREATE UNIQUE INDEX IF NOT EXISTS board_reports_token ON board_reports (token);
ALTER TABLE companies ADD COLUMN IF NOT EXISTS board_emails TEXT NOT NULL DEFAULT '';
-- Roads driven: a checklist a manager ticks off while driving the roads (one row per road per day), with a note.
CREATE TABLE IF NOT EXISTS road_drives (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  road_id    INTEGER NOT NULL REFERENCES roads(id) ON DELETE CASCADE,
  day        DATE NOT NULL,
  crew_id    INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  done       BOOLEAN NOT NULL DEFAULT TRUE,
  note       TEXT NOT NULL DEFAULT '',
  task_id    INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (road_id, day)
);
CREATE INDEX IF NOT EXISTS road_drives_day ON road_drives (company_id, day);
-- GPS: the route recorded while driving (only between Start drive and Stop), each road's shape for ticking it by GPS.
ALTER TABLE road_drives ADD COLUMN IF NOT EXISTS auto BOOLEAN NOT NULL DEFAULT FALSE;
-- Compliance (water system): daily operating log, sampling schedule, testing & maintenance, the system's details.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS cw_system JSONB;
CREATE TABLE IF NOT EXISTS cw_logs (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  day        DATE NOT NULL,
  ep         NUMERIC,                 -- free chlorine at the entry point, mg/L
  dist       NUMERIC,                 -- free chlorine in distribution, mg/L
  meter      NUMERIC,                 -- master meter, gallons
  pump       NUMERIC,                 -- well pump run time, hours
  notes      TEXT NOT NULL DEFAULT '',
  by_name    TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, day)
);
CREATE TABLE IF NOT EXISTS cw_items (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  list       TEXT NOT NULL,           -- samples | assets
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT '',
  months     INTEGER NOT NULL DEFAULT 12,
  last       DATE,
  note       TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS cw_history (
  id         SERIAL PRIMARY KEY,
  item_id    INTEGER NOT NULL REFERENCES cw_items(id) ON DELETE CASCADE,
  day        DATE NOT NULL,
  result     TEXT NOT NULL DEFAULT '',
  lab        TEXT NOT NULL DEFAULT '',
  by_name    TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cw_history_item ON cw_history (item_id, day);
-- Payroll: each person's rate (or a flat weekly amount) and how their main pay goes out; extras per week per job;
-- what check each other job is paid with.
ALTER TABLE crew ADD COLUMN IF NOT EXISTS pay_rate NUMERIC;
ALTER TABLE crew ADD COLUMN IF NOT EXISTS pay_flat NUMERIC;
ALTER TABLE crew ADD COLUMN IF NOT EXISTS pay_method TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS payroll JSONB;
CREATE TABLE IF NOT EXISTS payroll_extras (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  week_start DATE NOT NULL,
  crew_id    INTEGER NOT NULL REFERENCES crew(id) ON DELETE CASCADE,
  job        TEXT NOT NULL,           -- '' = the main job (Deerfield), else the other job's name
  amount     NUMERIC NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (company_id, week_start, crew_id, job)
);
-- The services contract: the budget (from the pricing workbook) and what was actually paid (payroll history,
-- equipment pay, expenses entered by hand). Crew Hours' own payroll is added on top for the weeks after the history.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS contract JSONB;
CREATE TABLE IF NOT EXISTS contract_actuals (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  day        DATE NOT NULL,
  source     TEXT NOT NULL,            -- history | equipment | manual
  person     TEXT NOT NULL DEFAULT '',
  job        TEXT NOT NULL DEFAULT 'Deerfield',
  hours      NUMERIC,
  amount     NUMERIC NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  est        BOOLEAN NOT NULL DEFAULT FALSE,   -- pay worked out from hours x their usual rate (older weeks had no pay column)
  line_key   TEXT,                             -- set for expenses entered by hand
  line_hint  TEXT
);
CREATE INDEX IF NOT EXISTS contract_actuals_day ON contract_actuals (company_id, day);
-- Property transfers: each published county transfer list (WLAF) that's been read, and possible owner changes found
-- on the members list, for the boss to approve or dismiss.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS transfers JSONB;
CREATE TABLE IF NOT EXISTS transfer_sources (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  url        TEXT NOT NULL,
  day        DATE,
  status     TEXT NOT NULL,             -- read | failed
  chars      INTEGER NOT NULL DEFAULT 0,
  ocr        BOOLEAN NOT NULL DEFAULT FALSE,
  error      TEXT NOT NULL DEFAULT '',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, url)
);
CREATE TABLE IF NOT EXISTS property_changes (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  day        DATE,
  url        TEXT NOT NULL,
  excerpt    TEXT NOT NULL,
  key        TEXT NOT NULL,
  reasons    JSONB NOT NULL DEFAULT '[]',
  member_ids INTEGER[] NOT NULL DEFAULT '{}',
  old_owner  TEXT NOT NULL DEFAULT '',
  new_owner  TEXT NOT NULL DEFAULT '',
  address    TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'new',    -- new | approved | dismissed
  emailed_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, key)
);
CREATE TABLE IF NOT EXISTS road_shapes (
  road_id    INTEGER PRIMARY KEY REFERENCES roads(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  source     TEXT NOT NULL,              -- osm | learned
  shape      JSONB NOT NULL,             -- [[ [lat,lon], ... ], ...]
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS drive_trips (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id    INTEGER REFERENCES crew(id) ON DELETE CASCADE,
  ref        TEXT NOT NULL,
  day        DATE NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at   TIMESTAMPTZ,
  UNIQUE (company_id, ref)
);
CREATE INDEX IF NOT EXISTS drive_trips_day ON drive_trips (company_id, day);
CREATE TABLE IF NOT EXISTS drive_points (
  trip_id INTEGER NOT NULL REFERENCES drive_trips(id) ON DELETE CASCADE,
  t       TIMESTAMPTZ NOT NULL,
  lat     DOUBLE PRECISION NOT NULL,
  lon     DOUBLE PRECISION NOT NULL,
  acc     REAL,
  PRIMARY KEY (trip_id, t)
);
ALTER TABLE weather_rules ADD COLUMN IF NOT EXISTS last_fire_day DATE;
ALTER TABLE weather_rules ADD COLUMN IF NOT EXISTS fire_streak INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS gate_entries (
  id          SERIAL PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id     INTEGER REFERENCES crew(id) ON DELETE SET NULL,
  guard       TEXT NOT NULL DEFAULT '',
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  address     TEXT NOT NULL,
  member_id   INTEGER REFERENCES members(id) ON DELETE SET NULL,
  owner       TEXT NOT NULL DEFAULT '',
  kinds       TEXT[] NOT NULL DEFAULT '{}',
  description TEXT NOT NULL DEFAULT '',
  photo       BYTEA,
  photo_mime  TEXT,
  client_ref  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, client_ref)
);
CREATE INDEX IF NOT EXISTS gate_entries_at ON gate_entries (company_id, at DESC);
ALTER TABLE companies ADD COLUMN IF NOT EXISTS gate_fence JSONB;
ALTER TABLE gate_entries ADD COLUMN IF NOT EXISTS photo2 BYTEA;
ALTER TABLE gate_entries ADD COLUMN IF NOT EXISTS photo2_mime TEXT;
ALTER TABLE gate_entries ADD COLUMN IF NOT EXISTS edited_by TEXT NOT NULL DEFAULT '';
ALTER TABLE gate_entries ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS fence_events (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id    INTEGER NOT NULL REFERENCES crew(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  at         TIMESTAMPTZ NOT NULL,
  did        TEXT NOT NULL DEFAULT 'none',
  note       TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fence_events_crew ON fence_events (crew_id, at DESC);
CREATE TABLE IF NOT EXISTS cw_results (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  day        DATE NOT NULL,
  point      TEXT NOT NULL DEFAULT '',
  test       TEXT NOT NULL,
  raw_name   TEXT NOT NULL DEFAULT '',
  result     TEXT NOT NULL,
  value      NUMERIC,
  qual       TEXT NOT NULL DEFAULT '',
  units      TEXT NOT NULL DEFAULT '',
  lab        TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT '',
  batch      TEXT NOT NULL DEFAULT '',
  by_name    TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, key)
);
CREATE INDEX IF NOT EXISTS cw_results_test ON cw_results (company_id, test, day);
ALTER TABLE companies ADD COLUMN IF NOT EXISTS cw_limits JSONB;
CREATE TABLE IF NOT EXISTS mail_accounts (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email      TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  refresh    TEXT NOT NULL,
  access     TEXT,
  access_exp TIMESTAMPTZ,
  synced_at  TIMESTAMPTZ,
  error      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, email)
);
CREATE TABLE IF NOT EXISTS mail_items (
  id          SERIAL PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  account_id  INTEGER NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
  msg_id      TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  sender      TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  subject     TEXT NOT NULL DEFAULT '',
  preview     TEXT NOT NULL DEFAULT '',
  web_link    TEXT NOT NULL DEFAULT '',
  has_attach  BOOLEAN NOT NULL DEFAULT FALSE,
  kind        TEXT NOT NULL DEFAULT '',
  reasons     JSONB NOT NULL DEFAULT '[]',
  due         DATE,
  attention   BOOLEAN NOT NULL DEFAULT FALSE,
  urgent      BOOLEAN NOT NULL DEFAULT FALSE,
  status      TEXT NOT NULL DEFAULT 'fyi',
  done_by     TEXT,
  done_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, msg_id)
);
CREATE INDEX IF NOT EXISTS mail_items_company ON mail_items (company_id, received_at DESC);
ALTER TABLE companies ADD COLUMN IF NOT EXISTS mail_rules JSONB;
ALTER TABLE mail_accounts ADD COLUMN IF NOT EXISTS sort_v INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mail_items ADD COLUMN IF NOT EXISTS docs_done BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS mail_docs (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  item_id    INTEGER NOT NULL REFERENCES mail_items(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL DEFAULT 'application/octet-stream',
  size       INTEGER NOT NULL DEFAULT 0,
  kind       TEXT NOT NULL DEFAULT 'Other',
  data       BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_docs_company ON mail_docs (company_id, created_at DESC);
CREATE TABLE IF NOT EXISTS cw_pending (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  doc_id     INTEGER UNIQUE REFERENCES mail_docs(id) ON DELETE CASCADE,
  name       TEXT NOT NULL DEFAULT '',
  sender     TEXT NOT NULL DEFAULT '',
  received   TIMESTAMPTZ,
  rows       JSONB NOT NULL DEFAULT '[]',
  schedule   JSONB NOT NULL DEFAULT '[]',
  how        TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'ready',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Bank statements on the contract tab: each transaction saved carries a fingerprint, so a statement uploaded twice
-- isn't counted twice. line_key 'received' = money in (payments received), not spending.
ALTER TABLE contract_actuals ADD COLUMN IF NOT EXISTS ref TEXT;
-- Bill's invoices: marked paid, and how (Venmo, check, cash)
ALTER TABLE job_invoices ADD COLUMN IF NOT EXISTS paid_on DATE;
ALTER TABLE job_invoices ADD COLUMN IF NOT EXISTS paid_how TEXT;
ALTER TABLE job_invoices ADD COLUMN IF NOT EXISTS paid_note TEXT;
ALTER TABLE job_invoices ADD COLUMN IF NOT EXISTS paid_prev TEXT;
-- Reimbursements: a receipt picture, the amount and what it was for; paid back with that week's pay.
CREATE TABLE IF NOT EXISTS reimbursements (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  crew_id    INTEGER NOT NULL REFERENCES crew(id) ON DELETE CASCADE,
  day        DATE NOT NULL,
  amount     NUMERIC(10,2) NOT NULL,
  what       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  data       BYTEA NOT NULL,
  declined   BOOLEAN NOT NULL DEFAULT false,
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reimbursements_week ON reimbursements (company_id, day);
-- Equipment on a day (for whoever has it switched on): { tractor: hours, excavator: hours, loads: dump truck loads }
ALTER TABLE entries ADD COLUMN IF NOT EXISTS equip JSONB;
-- Packages: received at the mailroom, the resident emailed, released at pickup. Every change is in package_events.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS pkg_settings JSONB;
UPDATE companies SET pkg_settings = '{"place": "the Deerfield office mailroom", "hours": "9 AM to 5 PM", "overdueDays": 7, "notify": true}'
  WHERE slug = 'deerfield-managment-co' AND pkg_settings IS NULL;
CREATE TABLE IF NOT EXISTS packages (
  id           SERIAL PRIMARY KEY,
  company_id   INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  tracking     TEXT NOT NULL,
  carrier      TEXT NOT NULL,
  recipient    TEXT NOT NULL,
  member_id    INTEGER REFERENCES members(id) ON DELETE SET NULL,
  address      TEXT NOT NULL DEFAULT '',
  lot          TEXT NOT NULL DEFAULT '',
  notes        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'received',
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_by  TEXT NOT NULL DEFAULT '',
  notified_at  TIMESTAMPTZ,
  notify_count INTEGER NOT NULL DEFAULT 0,
  notify_error TEXT,
  picked_at    TIMESTAMPTZ,
  released_by  TEXT,
  picked_up_by TEXT,
  returned_at  TIMESTAMPTZ,
  photo        BYTEA,
  photo_mime   TEXT,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS packages_company ON packages (company_id, status, received_at DESC);
CREATE INDEX IF NOT EXISTS packages_tracking ON packages (company_id, tracking);
CREATE TABLE IF NOT EXISTS package_events (
  id         SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  who        TEXT NOT NULL DEFAULT '',
  action     TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS package_events_pkg ON package_events (package_id, at);
CREATE INDEX IF NOT EXISTS contract_actuals_ref ON contract_actuals (company_id, ref) WHERE ref IS NOT NULL;
`;

async function migrate() { await pool.query(SCHEMA); await pool.query(UPGRADES); }

module.exports = { migrate };

if (require.main === module) {
  migrate().then(() => { console.log('Database is up to date.'); return pool.end(); })
    .catch(e => { console.error(e); process.exit(1); });
}
