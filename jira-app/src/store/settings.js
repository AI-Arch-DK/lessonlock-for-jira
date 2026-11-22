import { AI_DEFAULTS, AI_SETTINGS, UNREADABLE } from '../core/aicontrols.js';
import { FORGE_LLM_DEFAULTS, FORGE_LLM_SETTINGS } from '../core/forgellm.js';
import { DEFAULT_PRIVACY_LEVEL, fallbackLevel } from '../core/privacy.js';
import { parseJson, run } from './sql';

// App-wide settings, edited on the admin page. Every key has a default here,
// so a fresh installation works before anyone opens the admin page.
export const DEFAULT_SETTINGS = Object.freeze({
  // Single-user trial sites (and judges) need to approve their own work items.
  allowSelfApproval: false,
  // Project admins may let a work item through one transition despite a
  // block, with a reason (core/override.js); off by default.
  allowProjectAdminOverride: false,
  // The gate applies to sub-tasks (core/subtask.js); only false turns it off.
  gateSubtasks: true,
  // Where lessons apply (core/scope.js): 'site' or 'project'.
  lessonScope: 'site',
  // The detector of transitions that bypass the gate (core/bypass.js): off,
  // it only counts the status-change events it receives.
  detectBypasses: false,
  // AI controls (core/aicontrols.js): every AI client allowed, no daily limit.
  ...AI_DEFAULTS,
  // Drafting with Atlassian-hosted Claude (core/forgellm.js): off, at most 20
  // calls a day once switched on.
  ...FORGE_LLM_DEFAULTS,
  // Privacy level of projects without their own (core/privacy.js).
  defaultPrivacyLevel: DEFAULT_PRIVACY_LEVEL,
  // Cost estimate (core/aicost.js): model → USD per 1M tokens, none at first;
  // an optional monthly budget in USD for a warning, 0 = none.
  aiPrices: {},
  aiMonthlyBudget: 0,
});

// Settings whose default is not their closed value: a row that cannot be read
// counts as this instead of the default, so a corrupt row never opens up what
// the admin had closed (the default privacy level is FILTERED, but the admin
// may have chosen SEALED).
const UNREADABLE_COUNTS_AS = Object.freeze({ defaultPrivacyLevel: 'SEALED' });

export const getSettings = async () => {
  const rows = await run('SELECT setting_key, value_json FROM settings');
  const stored = Object.fromEntries(rows.map((row) => [row.setting_key, parseJson(row.value_json, UNREADABLE)]));
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (stored[key] === UNREADABLE) {
      if (Object.hasOwn(UNREADABLE_COUNTS_AS, key)) settings[key] = UNREADABLE_COUNTS_AS[key];
    } else if (stored[key] !== undefined) settings[key] = stored[key];
  }
  return settings;
};

// The AI control rows that exist, key → parsed value, UNREADABLE when the
// JSON cannot be read (core/aicontrols.js decides what is valid). Unlike
// getSettings, a bad row is reported instead of falling back to the default.
export const aiSettingsStored = async () => {
  const keys = Object.keys(AI_SETTINGS);
  const rows = await run(`SELECT setting_key, value_json FROM settings WHERE setting_key IN (${keys.map(() => '?').join(', ')})`, ...keys);
  return Object.fromEntries(rows.map((row) => [row.setting_key, parseJson(row.value_json, UNREADABLE)]));
};

// The Forge LLM rows that exist, read as aiSettingsStored reads the AI
// controls: a row whose JSON cannot be read is UNREADABLE, so it fails closed
// (core/forgellm.js forgeLlmState).
export const forgeLlmSettingsStored = async () => {
  const keys = Object.keys(FORGE_LLM_SETTINGS);
  const rows = await run(`SELECT setting_key, value_json FROM settings WHERE setting_key IN (${keys.map(() => '?').join(', ')})`, ...keys);
  return Object.fromEntries(rows.map((row) => [row.setting_key, parseJson(row.value_json, UNREADABLE)]));
};

export const setSetting = async (key, value, accountId) => {
  if (!(key in DEFAULT_SETTINGS)) throw new Error(`Unknown setting: ${key}`);
  await run(
    `INSERT INTO settings (setting_key, value_json, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), updated_by = VALUES(updated_by), updated_at = NOW()`,
    key, JSON.stringify(value), accountId ?? null,
  );
};

// The level of projects without their own, checked: an unknown stored value,
// or one whose JSON cannot be read, reads as SEALED; no row reads as the
// built-in default. Read on its own, since every AI request asks for it.
export const defaultPrivacyLevel = async () => {
  const rows = await run('SELECT value_json FROM settings WHERE setting_key = ?', 'defaultPrivacyLevel');
  return fallbackLevel(rows.length ? parseJson(rows[0].value_json, UNREADABLE) : undefined);
};

// Privacy level per Jira project, one row each in the same table. Projects
// without a row are at the default level above.
const PRIVACY_PREFIX = 'privacy.project.';

// A row whose JSON cannot be read is kept as UNREADABLE, never as null: null
// would read as a project without a level, at the default, while UNREADABLE is
// not a level and so counts as SEALED (core/privacy.js levelOf).
export const privacyLevels = async () => {
  const rows = await run(`SELECT setting_key, value_json FROM settings WHERE setting_key LIKE 'privacy.project.%'`);
  return Object.fromEntries(rows.map((row) => [row.setting_key.slice(PRIVACY_PREFIX.length), parseJson(row.value_json, UNREADABLE)]));
};

export const setPrivacyLevel = async (projectId, level, accountId) => {
  await run(
    `INSERT INTO settings (setting_key, value_json, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), updated_by = VALUES(updated_by), updated_at = NOW()`,
    `${PRIVACY_PREFIX}${projectId}`, JSON.stringify(level), accountId ?? null,
  );
};

// The Bitbucket companion is paired by its public key (store/companionKeys.js);
// the shared pairing code of the first protocol is gone (migration v022).

const writeSetting = (key, value, accountId) =>
  run(
    `INSERT INTO settings (setting_key, value_json, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), updated_by = VALUES(updated_by), updated_at = NOW()`,
    key, JSON.stringify(value), accountId ?? null,
  );

// The AI access level table (decision P, core/access.js), stored whole as one
// row; core/aicontrols.js checks it on every read. The first table of
// decision P (aiAccess) stays where it is and is read only until this row
// exists. The per-project trust rows of N2 (trust.internal.project.<id>,
// trust.hostlocal.project.<id>) are no longer read or written; they may stay
// in the table, unused.
export const setAiAccessLevels = (levels, accountId) => writeSetting('aiAccessLevels', levels, accountId);

// A project's AI access adjustments (decision P), one row per project in the
// same table; a project without a row follows the level table. Read as the
// gate reads the AI settings: a row whose JSON cannot be read is reported as
// UNREADABLE, never dropped, so it fails closed for that project.
const PROJECT_ACCESS_PREFIX = 'aiAccess.project.';

export const projectAccessStored = async () => {
  const rows = await run(`SELECT setting_key, value_json FROM settings WHERE setting_key LIKE 'aiAccess.project.%'`);
  return Object.fromEntries(rows.map((row) => [row.setting_key.slice(PROJECT_ACCESS_PREFIX.length), parseJson(row.value_json, UNREADABLE)]));
};

// value null removes the row: every client of the project follows the level
// table again.
export const setProjectAccess = async (projectId, value, accountId) => {
  if (value === null) {
    await run('DELETE FROM settings WHERE setting_key = ?', `${PROJECT_ACCESS_PREFIX}${projectId}`);
    return;
  }
  await writeSetting(`${PROJECT_ACCESS_PREFIX}${projectId}`, value, accountId);
};

// What counts as an incident (core/incident.js): one row, {types, labels};
// no row means the default words. Read with UNREADABLE for JSON that cannot
// be parsed, so the admin page can say so; readers fall back to the default.
const INCIDENT_MARKERS = 'incidentMarkers';

export const incidentMarkersStored = async () => {
  const rows = await run('SELECT value_json FROM settings WHERE setting_key = ?', INCIDENT_MARKERS);
  return rows.length ? parseJson(rows[0].value_json, UNREADABLE) : undefined;
};

// markers null removes the row: back to the default words.
export const setIncidentMarkers = async (markers, accountId) => {
  if (markers === null) {
    await run('DELETE FROM settings WHERE setting_key = ?', INCIDENT_MARKERS);
    return;
  }
  await writeSetting(INCIDENT_MARKERS, markers, accountId);
};

// Who may approve and send back (core/approver.js): one row with a Jira
// permission key; no row means anyone who may edit. Read with UNREADABLE for
// JSON that cannot be parsed, so it fails closed and the admin page says so.
const APPROVER_PERMISSION = 'approverPermission';

export const approverPermissionStored = async () => {
  const rows = await run('SELECT value_json FROM settings WHERE setting_key = ?', APPROVER_PERMISSION);
  return rows.length ? parseJson(rows[0].value_json, UNREADABLE) : undefined;
};

// permission null removes the row: back to anyone who may edit.
export const setApproverPermission = async (permission, accountId) => {
  if (permission === null) {
    await run('DELETE FROM settings WHERE setting_key = ?', APPROVER_PERMISSION);
    return;
  }
  await writeSetting(APPROVER_PERMISSION, permission, accountId);
};
