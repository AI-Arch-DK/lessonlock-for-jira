import { migrationRunner } from '@forge/sql';

// Schema migrations, applied in order by the install/upgrade consumer
// (lifecycle.js). Forge SQL runs one statement per migration. Never edit or
// reorder a migration that has been deployed: add a new one instead.
// The data model is described in docs/design/core-loop.md.

// Spike 01. Kept so that installations that already applied it stay in step;
// v009 drops the table.
const V001_SPIKE_ATTESTATIONS = `CREATE TABLE IF NOT EXISTS spike_attestations (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  issue_key VARCHAR(64) NOT NULL,
  check_key VARCHAR(64) NOT NULL,
  attested_by VARCHAR(128) NOT NULL,
  attested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_issue_check (issue_key, check_key)
)`;

// A lesson and its provenance. confirmed_at stays set after retirement, so
// the knowledge version (lessons ever confirmed per component) never drops.
// Every *_by column holds an account ID and is nullable, so that the personal
// data job can erase it for closed accounts and keep the record.
const V002_LESSONS = `CREATE TABLE IF NOT EXISTS lessons (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  state VARCHAR(16) NOT NULL,
  title VARCHAR(255) NOT NULL,
  statement TEXT NOT NULL,
  rationale TEXT NULL,
  source_issue_id VARCHAR(32) NULL,
  source_issue_key VARCHAR(64) NULL,
  source_field VARCHAR(64) NULL,
  source_excerpt TEXT NULL,
  extractor VARCHAR(32) NOT NULL,
  dedupe_key VARCHAR(64) NULL,
  proposed_by VARCHAR(128) NULL,
  proposed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_by VARCHAR(128) NULL,
  confirmed_at TIMESTAMP NULL,
  rejected_by VARCHAR(128) NULL,
  rejected_at TIMESTAMP NULL,
  retired_by VARCHAR(128) NULL,
  retired_at TIMESTAMP NULL,
  UNIQUE KEY uq_lessons_dedupe (dedupe_key),
  KEY ix_lessons_source (source_issue_id),
  KEY ix_lessons_state (state)
)`;

const V003_LESSON_COMPONENTS = `CREATE TABLE IF NOT EXISTS lesson_components (
  lesson_id VARCHAR(36) NOT NULL,
  component VARCHAR(255) NOT NULL,
  PRIMARY KEY (lesson_id, component),
  KEY ix_lesson_components_component (component)
)`;

const V004_CHECKS = `CREATE TABLE IF NOT EXISTS checks (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  lesson_id VARCHAR(36) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  kind VARCHAR(16) NOT NULL,
  title VARCHAR(255) NOT NULL,
  rule_json TEXT NULL,
  KEY ix_checks_lesson (lesson_id)
)`;

// active is 1 for the current attestation and NULL once withdrawn: the UNIQUE
// key then allows one active row per (work item, check) and any number of
// withdrawn ones, which stay as history.
const V005_ATTESTATIONS = `CREATE TABLE IF NOT EXISTS attestations (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  issue_id VARCHAR(32) NOT NULL,
  check_id VARCHAR(36) NOT NULL,
  evidence TEXT NULL,
  attested_by VARCHAR(128) NULL,
  attested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  active TINYINT NULL DEFAULT 1,
  withdrawn_by VARCHAR(128) NULL,
  withdrawn_at TIMESTAMP NULL,
  UNIQUE KEY uq_attestations_active (issue_id, check_id, active)
)`;

// Same pattern: one active clearance per work item, history kept.
const V006_CLEARANCES = `CREATE TABLE IF NOT EXISTS clearances (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  issue_id VARCHAR(32) NOT NULL,
  reviewer VARCHAR(128) NULL,
  self_approved TINYINT NOT NULL DEFAULT 0,
  stamp_json TEXT NOT NULL,
  approved_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  active TINYINT NULL DEFAULT 1,
  ended_reason VARCHAR(16) NULL,
  ended_by VARCHAR(128) NULL,
  ended_at TIMESTAMP NULL,
  UNIQUE KEY uq_clearances_active (issue_id, active)
)`;

const V007_AUDIT_LOG = `CREATE TABLE IF NOT EXISTS audit_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  logged_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor VARCHAR(128) NULL,
  action VARCHAR(32) NOT NULL,
  issue_id VARCHAR(32) NULL,
  lesson_id VARCHAR(36) NULL,
  detail_json TEXT NULL,
  KEY ix_audit_logged_at (logged_at)
)`;

const V008_SETTINGS = `CREATE TABLE IF NOT EXISTS settings (
  setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by VARCHAR(128) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;

// The spike table held account IDs; the core loop does not use it.
const V009_DROP_SPIKE_ATTESTATIONS = 'DROP TABLE IF EXISTS spike_attestations';

// One expiry notice per approval (SCOPE item 7): the primary key lets only one
// job claim an approval, so a repeated or concurrent delivery of the queue
// event cannot comment twice. No account IDs.
const V010_EXPIRY_NOTICES = `CREATE TABLE IF NOT EXISTS expiry_notices (
  clearance_id VARCHAR(36) NOT NULL PRIMARY KEY,
  issue_id VARCHAR(32) NOT NULL,
  lesson_id VARCHAR(36) NOT NULL,
  state VARCHAR(16) NOT NULL,
  comment_id VARCHAR(32) NULL,
  claimed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at TIMESTAMP NULL
)`;

// When the personal data job last reported each account ID it holds, and when
// Atlassian last said the account was updated. A closed account's row goes
// once its ID is erased everywhere (docs/personal-data.md).
const V011_PERSONAL_DATA_REPORTS = `CREATE TABLE IF NOT EXISTS personal_data_reports (
  account_id VARCHAR(128) NOT NULL PRIMARY KEY,
  reported_at TIMESTAMP NULL,
  refreshed_at TIMESTAMP NULL
)`;

// The project of the work item a lesson was learned from. Its privacy level
// counts when the lesson is shown to an AI client (core/privacy.js). Lessons
// stored before this column get it when an AI client first asks about them.
const V012_LESSON_SOURCE_PROJECT = 'ALTER TABLE lessons ADD COLUMN IF NOT EXISTS source_project_id VARCHAR(32) NULL';

// Further incidents that confirm a confirmed lesson ("confirmed by N
// incidents"), each with a quote found word for word in its description. The
// lesson itself stays as it was confirmed (rule 2): only its provenance grows,
// so its knowledge version and every approval stay as they are. The incident a
// lesson was learned from is in lessons.source_* and never repeated here; the
// primary key lets an incident confirm a lesson once.
const V013_LESSON_SOURCES = `CREATE TABLE IF NOT EXISTS lesson_sources (
  lesson_id VARCHAR(36) NOT NULL,
  source_issue_id VARCHAR(32) NOT NULL,
  source_issue_key VARCHAR(64) NULL,
  source_project_id VARCHAR(32) NULL,
  source_excerpt TEXT NOT NULL,
  added_by VARCHAR(128) NULL,
  added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (lesson_id, source_issue_id),
  KEY ix_lesson_sources_issue (source_issue_id)
)`;

// A proposal written to replace a confirmed lesson points to it. Confirming
// the replacement retires the lesson it replaces; until then the old lesson
// keeps applying. Read by the panel only, never on the gate path, so the gate
// keeps working in the minute between a deploy and this migration.
const V014_LESSON_SUPERSEDES = 'ALTER TABLE lessons ADD COLUMN IF NOT EXISTS supersedes_lesson_id VARCHAR(36) NULL';

// Whether a lesson an AI client drafted was found in the incident's own text
// (A7, decision M): 1 found (source_excerpt holds the sentence), 0 not found
// (source_excerpt is null), NULL for lessons by rules or by hand and for drafts
// stored before this column. Read by the panel only, never on the gate path.
const V015_LESSON_GROUNDED = 'ALTER TABLE lessons ADD COLUMN IF NOT EXISTS source_grounded TINYINT NULL';

// The model and route an MCP client declared for a lesson it drafted (N1,
// decision N), as JSON {model, route}; NULL for every other lesson. Read by
// the panel and the export only, never on the gate path.
const V016_LESSON_DECLARED = 'ALTER TABLE lessons ADD COLUMN IF NOT EXISTS source_declared VARCHAR(255) NULL';

// The counter of the daily AI limit (K3): one row per UTC day, raised by a
// single conditional UPDATE (store/aicap.js), so parallel requests cannot all
// take the last slot. It holds counts only.
const V017_AI_DAILY_USAGE = `CREATE TABLE IF NOT EXISTS ai_daily_usage (
  usage_day CHAR(10) NOT NULL PRIMARY KEY,
  used INT NOT NULL DEFAULT 0
)`;

// Local AI gateways (decision Q, core/gateway.js): the gateways an admin
// registered, with the Ed25519 public key their signatures are checked with
// (the raw 32 bytes, base64url). No secret: the private key stays with the
// gateway. No account ID: who added or revoked a gateway is in the audit log.
const V018_AI_GATEWAYS = `CREATE TABLE IF NOT EXISTS ai_gateways (
  gateway_id CHAR(32) NOT NULL PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  public_key CHAR(43) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  last_used_at DATETIME NULL
)`;

// The nonces of validly signed requests, so a signature counts once. Written
// only after the signature checked out; the primary key rejects a replay in
// one statement. Rows older than core/gateway.js NONCE_TTL_MINUTES are removed.
const V019_AI_GATEWAY_NONCES = `CREATE TABLE IF NOT EXISTS ai_gateway_nonces (
  gateway_id CHAR(32) NOT NULL,
  nonce CHAR(22) NOT NULL,
  seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (gateway_id, nonce)
)`;

// The Bitbucket companion installations an admin paired, by the Ed25519
// public key each one created (core/companion.js). key_id is derived from the
// key (SHA-256, 32 hex digits), so both sides name it the same way; a revoked
// key stays, so the same key cannot be added again. No account IDs: who added
// or revoked a key is in the audit log.
const V020_COMPANION_KEYS = `CREATE TABLE IF NOT EXISTS companion_keys (
  key_id CHAR(32) NOT NULL PRIMARY KEY,
  label VARCHAR(80) NOT NULL,
  public_key CHAR(43) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  last_seen_at DATETIME NULL,
  last_workspace VARCHAR(64) NULL,
  last_repository VARCHAR(64) NULL,
  requests INT NOT NULL DEFAULT 0
)`;

// The nonces of validly signed companion requests, so a signature counts
// once; rows older than core/companion.js NONCE_TTL_MINUTES are removed.
const V021_COMPANION_NONCES = `CREATE TABLE IF NOT EXISTS companion_nonces (
  key_id CHAR(32) NOT NULL,
  nonce CHAR(22) NOT NULL,
  seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (key_id, nonce)
)`;

// The shared pairing code of the first companion protocol is not accepted
// any more: its secret and its last-request note go.
const V022_DROP_COMPANION_SECRET = `DELETE FROM settings WHERE setting_key IN ('companion.secret', 'companion.pairing')`;

// The Confluence page a lesson was quoted from (decision R, core/confluence.js),
// as JSON {contentId, spaceKey, contentType}; NULL for every other lesson. The
// address is built from the viewer's site when shown. Read by the panel and
// the export only, never on the gate path.
const V023_LESSON_PAGE = 'ALTER TABLE lessons ADD COLUMN IF NOT EXISTS source_page VARCHAR(255) NULL';

// Work items sent back from review (SCOPE stretch 7, core/review.js): the
// reviewer, the reason word for word, and the lesson it was proposed as, if
// any. The panel shows the latest one until the work item is approved again;
// the gate never reads it.
const V024_REVIEW_SENDBACKS = `CREATE TABLE IF NOT EXISTS review_sendbacks (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  issue_id VARCHAR(32) NOT NULL,
  reviewer VARCHAR(128) NULL,
  reason TEXT NOT NULL,
  lesson_id VARCHAR(36) NULL,
  sent_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_review_sendbacks_issue (issue_id)
)`;

// Overrides of a block by a project admin (SCOPE stretch 8, core/override.js):
// one transition, a reason, the knowledge versions at the time, and when it
// was used up or revoked.
const V025_REVIEW_OVERRIDES = `CREATE TABLE IF NOT EXISTS review_overrides (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  issue_id VARCHAR(32) NOT NULL,
  granted_by VARCHAR(128) NULL,
  reason TEXT NOT NULL,
  code_at_grant VARCHAR(32) NOT NULL,
  versions_json TEXT NOT NULL,
  granted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMP NOT NULL,
  consumed_at TIMESTAMP NULL,
  consumed_from VARCHAR(32) NULL,
  consumed_to VARCHAR(32) NULL,
  revoked_at TIMESTAMP NULL,
  revoked_by VARCHAR(128) NULL,
  KEY ix_review_overrides_issue (issue_id)
)`;

// Where the gate has been seen (decision S7, core/sightings.js): one row per
// project and transition the gate ran on. Lessonlock cannot read workflows,
// so it records where its gate actually ran. Written by the gate in one
// statement; read by the admin page and the panel.
const V026_GATE_SIGHTINGS = `CREATE TABLE IF NOT EXISTS gate_sightings (
  project_key VARCHAR(64) NOT NULL,
  from_status VARCHAR(32) NOT NULL,
  to_status VARCHAR(32) NOT NULL,
  project_id VARCHAR(32) NULL,
  first_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  seen_count INT NOT NULL DEFAULT 1,
  last_code VARCHAR(32) NOT NULL,
  last_pass TINYINT NOT NULL DEFAULT 0,
  last_issue_key VARCHAR(64) NULL,
  PRIMARY KEY (project_key, from_status, to_status)
)`;

// Lessonlock activity per project (approvals and attestations in the panel),
// so the admin page can warn where Lessonlock is used but the gate never ran.
const V027_PROJECT_ACTIVITY = `CREATE TABLE IF NOT EXISTS project_activity (
  project_key VARCHAR(64) NOT NULL PRIMARY KEY,
  project_id VARCHAR(32) NULL,
  approvals INT NOT NULL DEFAULT 0,
  attestations INT NOT NULL DEFAULT 0,
  last_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;

// Invocations of a trigger per UTC day (decision S8, core/bypass.js): the
// detector of transitions that bypass the gate is invoked once per status
// change on the site, on or off, and counts itself here so an admin can read
// the cost before switching it on. Counts only.
const V028_TRIGGER_USAGE = `CREATE TABLE IF NOT EXISTS trigger_usage (
  usage_day CHAR(10) NOT NULL,
  trigger_key VARCHAR(64) NOT NULL,
  invocations INT NOT NULL DEFAULT 0,
  PRIMARY KEY (usage_day, trigger_key)
)`;

// Status changes that went through without the gate (decision S8): one row
// per project and transition, like gate_sightings, with the last work item.
// No account ID: who moved the work item is in Jira's own history.
const V029_GATE_BYPASSES = `CREATE TABLE IF NOT EXISTS gate_bypasses (
  project_key VARCHAR(64) NOT NULL,
  from_status VARCHAR(32) NOT NULL,
  to_status VARCHAR(32) NOT NULL,
  project_id VARCHAR(32) NULL,
  first_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  seen_count INT NOT NULL DEFAULT 1,
  last_issue_key VARCHAR(64) NULL,
  PRIMARY KEY (project_key, from_status, to_status)
)`;

// The revision of a lesson (2026-11-22): an edit of a proposal claims the
// revision it was made on with one conditional UPDATE that moves it on by
// one, and only that edit rewrites components and checks (store/lessons.js
// updateProposal), so two people saving at once cannot leave a mix of both
// edits. Existing lessons start at 0. Read by the panel, never on the gate path.
const V030_LESSON_REVISION = 'ALTER TABLE lessons ADD COLUMN IF NOT EXISTS revision INT NOT NULL DEFAULT 0';

// The runs of the gate by work item (2026-12-20, core/bypass.js): one row per
// work item and transition with the time the gate last ran on it. The
// detector of decision S8 matches a status change to the run on that work
// item; gate_sightings keeps only the last work item per transition, so two
// work items through the gate seconds apart could not both be matched there.
// Written by the gate next to the sighting; rows older than
// GATE_RUN_KEEP_HOURS are removed by the daily job. No account ID.
const V031_GATE_RUNS = `CREATE TABLE IF NOT EXISTS gate_runs (
  issue_key VARCHAR(64) NOT NULL,
  from_status VARCHAR(32) NOT NULL,
  to_status VARCHAR(32) NOT NULL,
  ran_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (issue_key, from_status, to_status),
  KEY ix_gate_runs_ran_at (ran_at)
)`;

// Names of every migration above, in order; used to tell whether an
// installation has caught up with the code it runs.
export const MIGRATION_NAMES = Object.freeze([
  'v001_spike_attestations',
  'v002_lessons',
  'v003_lesson_components',
  'v004_checks',
  'v005_attestations',
  'v006_clearances',
  'v007_audit_log',
  'v008_settings',
  'v009_drop_spike_attestations',
  'v010_expiry_notices',
  'v011_personal_data_reports',
  'v012_lesson_source_project',
  'v013_lesson_sources',
  'v014_lesson_supersedes',
  'v015_lesson_grounded',
  'v016_lesson_declared',
  'v017_ai_daily_usage',
  'v018_ai_gateways',
  'v019_ai_gateway_nonces',
  'v020_companion_keys',
  'v021_companion_nonces',
  'v022_drop_companion_secret',
  'v023_lesson_page',
  'v024_review_sendbacks',
  'v025_review_overrides',
  'v026_gate_sightings',
  'v027_project_activity',
  'v028_trigger_usage',
  'v029_gate_bypasses',
  'v030_lesson_revision',
  'v031_gate_runs',
]);

export const migrations = migrationRunner
  .enqueue('v001_spike_attestations', V001_SPIKE_ATTESTATIONS)
  .enqueue('v002_lessons', V002_LESSONS)
  .enqueue('v003_lesson_components', V003_LESSON_COMPONENTS)
  .enqueue('v004_checks', V004_CHECKS)
  .enqueue('v005_attestations', V005_ATTESTATIONS)
  .enqueue('v006_clearances', V006_CLEARANCES)
  .enqueue('v007_audit_log', V007_AUDIT_LOG)
  .enqueue('v008_settings', V008_SETTINGS)
  .enqueue('v009_drop_spike_attestations', V009_DROP_SPIKE_ATTESTATIONS)
  .enqueue('v010_expiry_notices', V010_EXPIRY_NOTICES)
  .enqueue('v011_personal_data_reports', V011_PERSONAL_DATA_REPORTS)
  .enqueue('v012_lesson_source_project', V012_LESSON_SOURCE_PROJECT)
  .enqueue('v013_lesson_sources', V013_LESSON_SOURCES)
  .enqueue('v014_lesson_supersedes', V014_LESSON_SUPERSEDES)
  .enqueue('v015_lesson_grounded', V015_LESSON_GROUNDED)
  .enqueue('v016_lesson_declared', V016_LESSON_DECLARED)
  .enqueue('v017_ai_daily_usage', V017_AI_DAILY_USAGE)
  .enqueue('v018_ai_gateways', V018_AI_GATEWAYS)
  .enqueue('v019_ai_gateway_nonces', V019_AI_GATEWAY_NONCES)
  .enqueue('v020_companion_keys', V020_COMPANION_KEYS)
  .enqueue('v021_companion_nonces', V021_COMPANION_NONCES)
  .enqueue('v022_drop_companion_secret', V022_DROP_COMPANION_SECRET)
  .enqueue('v023_lesson_page', V023_LESSON_PAGE)
  .enqueue('v024_review_sendbacks', V024_REVIEW_SENDBACKS)
  .enqueue('v025_review_overrides', V025_REVIEW_OVERRIDES)
  .enqueue('v026_gate_sightings', V026_GATE_SIGHTINGS)
  .enqueue('v027_project_activity', V027_PROJECT_ACTIVITY)
  .enqueue('v028_trigger_usage', V028_TRIGGER_USAGE)
  .enqueue('v029_gate_bypasses', V029_GATE_BYPASSES)
  .enqueue('v030_lesson_revision', V030_LESSON_REVISION)
  .enqueue('v031_gate_runs', V031_GATE_RUNS);

export const listMigrations = async () => {
  const applied = await migrationRunner.list();
  return applied.map(({ name, migratedAt }) => ({ name, migratedAt: new Date(migratedAt).toISOString() }));
};
