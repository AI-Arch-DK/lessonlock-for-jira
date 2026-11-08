import { AI_DEFAULTS, AI_SETTINGS, UNREADABLE } from '../core/aicontrols.js';
import { DEFAULT_PRIVACY_LEVEL, fallbackLevel } from '../core/privacy.js';
import { parseJson, run } from './sql';

// App-wide settings, edited on the admin page. Every key has a default here,
// so a fresh installation works before anyone opens the admin page.
export const DEFAULT_SETTINGS = Object.freeze({
  // Single-user trial sites (and judges) need to approve their own work items.
  allowSelfApproval: false,
  // AI controls (core/aicontrols.js): every AI client allowed, no daily limit.
  ...AI_DEFAULTS,
  // Privacy level of projects without their own (core/privacy.js).
  defaultPrivacyLevel: DEFAULT_PRIVACY_LEVEL,
  // Cost estimate (core/aicost.js): model → USD per 1M tokens, none at first;
  // an optional monthly budget in USD for a warning, 0 = none.
  aiPrices: {},
  aiMonthlyBudget: 0,
});

export const getSettings = async () => {
  const rows = await run('SELECT setting_key, value_json FROM settings');
  const stored = Object.fromEntries(rows.map((row) => [row.setting_key, parseJson(row.value_json, undefined)]));
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (stored[key] !== undefined) settings[key] = stored[key];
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

export const setSetting = async (key, value, accountId) => {
  if (!(key in DEFAULT_SETTINGS)) throw new Error(`Unknown setting: ${key}`);
  await run(
    `INSERT INTO settings (setting_key, value_json, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), updated_by = VALUES(updated_by), updated_at = NOW()`,
    key, JSON.stringify(value), accountId ?? null,
  );
};

// The level of projects without their own, checked: an unknown stored value
// reads as SEALED.
export const defaultPrivacyLevel = async () => fallbackLevel((await getSettings()).defaultPrivacyLevel);

// Privacy level per Jira project, one row each in the same table. Projects
// without a row are at the default level above.
const PRIVACY_PREFIX = 'privacy.project.';

export const privacyLevels = async () => {
  const rows = await run(`SELECT setting_key, value_json FROM settings WHERE setting_key LIKE 'privacy.project.%'`);
  return Object.fromEntries(rows.map((row) => [row.setting_key.slice(PRIVACY_PREFIX.length), parseJson(row.value_json, null)]));
};

export const setPrivacyLevel = async (projectId, level, accountId) => {
  await run(
    `INSERT INTO settings (setting_key, value_json, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), updated_by = VALUES(updated_by), updated_at = NOW()`,
    `${PRIVACY_PREFIX}${projectId}`, JSON.stringify(level), accountId ?? null,
  );
};

// Pairing with the Bitbucket companion (core/companion.js). The pairing code
// is kept in the same table under its own keys, which getSettings() never
// returns: the admin page sees only its fingerprint. Forge KVS would need the
// storage:app scope, and the scopes are frozen.
const COMPANION_SECRET = 'companion.secret';
const COMPANION_PAIRING = 'companion.pairing';

const settingValue = async (key) => {
  const rows = await run('SELECT value_json FROM settings WHERE setting_key = ?', key);
  return rows.length ? parseJson(rows[0].value_json, null) : null;
};

const writeSetting = (key, value, accountId) =>
  run(
    `INSERT INTO settings (setting_key, value_json, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), updated_by = VALUES(updated_by), updated_at = NOW()`,
    key, JSON.stringify(value), accountId ?? null,
  );

export const companionSecret = async () => {
  const value = await settingValue(COMPANION_SECRET);
  return typeof value === 'string' && value ? value : null;
};

// null revokes the pairing: the companion's requests are refused from then on.
export const setCompanionSecret = async (secret, accountId) => {
  await writeSetting(COMPANION_SECRET, secret ?? null, accountId);
  await writeSetting(COMPANION_PAIRING, null, accountId);
};

// What the companion said about itself on its last accepted request.
export const companionPairing = async () => {
  const value = await settingValue(COMPANION_PAIRING);
  return value && typeof value === 'object' ? value : null;
};

export const setCompanionPairing = (pairing) => writeSetting(COMPANION_PAIRING, pairing, null);

// Trust in a declared internal model (decision N, N2; core/trust.js): two
// switches per project, one row each in the same table, true when on. A
// missing row, or anything but true, is off.
const TRUST_PREFIX = { internal: 'trust.internal.project.', hostLocal: 'trust.hostlocal.project.' };

// { internal: { projectId: true }, hostLocal: { projectId: true } }, in one query.
export const trustPolicy = async () => {
  const rows = await run(`SELECT setting_key, value_json FROM settings WHERE setting_key LIKE 'trust.%'`);
  const policy = { internal: {}, hostLocal: {} };
  for (const row of rows) {
    for (const [kind, prefix] of Object.entries(TRUST_PREFIX)) {
      if (row.setting_key.startsWith(prefix) && parseJson(row.value_json, false) === true) {
        policy[kind][row.setting_key.slice(prefix.length)] = true;
      }
    }
  }
  return policy;
};

export const setTrust = async (kind, projectId, value, accountId) => {
  if (!Object.hasOwn(TRUST_PREFIX, kind)) throw new Error(`Unknown trust switch: ${kind}`);
  await writeSetting(`${TRUST_PREFIX[kind]}${projectId}`, value === true, accountId);
};
