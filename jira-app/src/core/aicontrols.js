// AI controls on the admin page (A1, A4, P). Before an AI client gets
// anything, the main switch, the AI access table and a daily limit decide
// whether it may ask at all:
//   aiEnabled   — every AI client (A1);
//   aiAccess    — what each kind of client gets at each privacy level
//                 (decision P, core/access.js); a row with every cell Off is
//                 a client switched off;
//   aiDailyCap  — AI requests per site per UTC day, 0 = no limit (A4).
// aiRovoEnabled and aiMcpEnabled (A2) are read only while no aiAccess row is
// stored, to translate an older installation's switches into the table.
// Pure: no Forge imports.
//
// Fail closed (K3): a stored switch or limit that cannot be read or is not a
// valid value refuses every AI request (reason SETTING_INVALID) until an
// admin sets it again; only a missing setting falls back to its default, so a
// fresh installation works. The daily limit is a reservation: the store adds
// one to the day's counter in a single conditional statement before the
// request reads anything, so parallel requests cannot all take the last slot.

import { accessFromLegacy, isValidAccess, rowDisabled, rowFor } from './access.js';

export const AI_SETTINGS = Object.freeze({
  aiEnabled: 'boolean',
  aiRovoEnabled: 'boolean',
  aiMcpEnabled: 'boolean',
  aiDailyCap: 'cap',
  aiAccess: 'access',
});

// The A2 switches, replaced by the AI access table (decision P).
export const LEGACY_SWITCHES = Object.freeze(['aiRovoEnabled', 'aiMcpEnabled']);
// What the admin page still sets through setAiControl.
export const EDITABLE_AI_SETTINGS = Object.freeze({ aiEnabled: 'boolean', aiDailyCap: 'cap' });

export const AI_DEFAULTS = Object.freeze({ aiEnabled: true, aiRovoEnabled: true, aiMcpEnabled: true, aiDailyCap: 0 });

export const MAX_DAILY_CAP = 100000;

export const REFUSAL_REASONS = Object.freeze({ DISABLED: 'DISABLED', CAP: 'CAP', SETTING_INVALID: 'SETTING_INVALID' });

// What the store passes for a stored value whose JSON cannot be read.
export const UNREADABLE = Object.freeze({ unreadable: true });

// The reservation's limit when no cap is set: the counter still counts the
// day's requests for the admin page.
export const NO_LIMIT = 2147483647;

// A cap as the admin page sends it: a whole number from 0 to MAX_DAILY_CAP,
// or null when it is not one.
export const parseCap = (value) => {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value.trim()) : value;
  return Number.isInteger(number) && number >= 0 && number <= MAX_DAILY_CAP ? number : null;
};

// A stored value is valid only as the admin page writes it: a boolean for a
// switch, a whole number from 0 to MAX_DAILY_CAP for the limit, a whole AI
// access table within its SEALED limits.
const VALID = Object.freeze({
  boolean: (value) => typeof value === 'boolean',
  cap: (value) => Number.isInteger(value) && value >= 0 && value <= MAX_DAILY_CAP,
  access: (value) => isValidAccess(value),
});

// stored: the AI settings rows that exist, key → parsed value (or
// UNREADABLE). Returns the settings in force, the AI access table in force and
// the keys that are invalid; a missing key takes its default. The A2 switches
// count only while no aiAccess row exists: after that the admin page no
// longer shows them, so a stale bad value there must not block AI for good.
export const aiSettingsState = (stored = {}) => {
  const settings = { ...AI_DEFAULTS };
  const invalid = [];
  const hasAccess = Object.hasOwn(stored, 'aiAccess');
  let access = null;
  for (const [key, kind] of Object.entries(AI_SETTINGS)) {
    if (!Object.hasOwn(stored, key)) continue;
    if (hasAccess && LEGACY_SWITCHES.includes(key)) continue;
    const value = stored[key];
    if (value === UNREADABLE || !VALID[kind](value)) invalid.push(key);
    else if (key === 'aiAccess') access = value;
    else settings[key] = value;
  }
  if (!access) access = accessFromLegacy(settings);
  return { settings, access, invalid };
};

// The limit for the reservation: the cap, or NO_LIMIT when there is none.
export const reservationLimit = (settings) => (settings.aiDailyCap > 0 ? settings.aiDailyCap : NO_LIMIT);

// Whether this client may ask at all: { allowed: true, row } or
// { allowed: false, reason, scope }. The main switch first; then the client's
// row of the AI access table (decision P): a row with every cell Off is a
// client switched off. The row comes from the caller and, for an MCP client,
// the route it declared (N1).
export const switchVerdict = (state, caller, route) => {
  if (state.settings?.aiEnabled === false) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: 'all' };
  const row = rowFor(caller, route);
  if (rowDisabled(state.access, row)) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: row };
  return { allowed: true, row };
};

// The one AI gate. state: from aiSettingsState; reserve(limit): the store's
// atomic reservation of one request for the day, true when a slot was taken.
// Order: invalid settings, then the main switch and the client's row, then
// the limit; a refused request never takes a slot. The cell for the level of
// the answer is decided after the work item is read (decideAccess).
export const decideAiRequest = async ({ state, caller, route = null, reserve }) => {
  if (state.invalid.length) return { allowed: false, reason: REFUSAL_REASONS.SETTING_INVALID, settings: [...state.invalid] };
  const verdict = switchVerdict(state, caller, route);
  if (!verdict.allowed) return verdict;
  if (await reserve(reservationLimit(state.settings))) return verdict;
  return { allowed: false, reason: REFUSAL_REASONS.CAP, cap: state.settings.aiDailyCap };
};

// What the client is told. It names no work item and no data, only that the
// admin turned AI off or that the limit is used up, and where to go instead.
const PANEL = 'The Lessonlock panel on the work item in Jira works without AI.';

export const refusalText = (verdict) => {
  if (verdict.reason === REFUSAL_REASONS.SETTING_INVALID) {
    return 'AI assistants are paused: one of Lessonlock\'s AI settings on this site is not valid, so every request is ' +
      `refused until a Jira administrator sets it again on the Lessonlock admin page. ${PANEL}`;
  }
  if (verdict.reason === REFUSAL_REASONS.CAP) {
    return `Lessonlock's daily limit of ${verdict.cap} AI requests for this site is used up; it resets at 00:00 UTC. ${PANEL}`;
  }
  const which = {
    rovo: ' for the Lessonlock agent in Rovo',
    external: ' for external AI clients',
    internal: ' for models declared inside the organisation',
    local: ' for models declared on the user\'s machine',
  }[verdict.scope] ?? '';
  return `AI assistants are disabled by the Jira administrator${which}. ${PANEL}`;
};

// Start of the current UTC day as Forge SQL compares TIMESTAMP values
// ("YYYY-MM-DD 00:00:00"); the audit log is written in UTC.
export const utcDayStart = (now = new Date()) => `${now.toISOString().slice(0, 10)} 00:00:00`;

// The UTC day as the counter of the daily limit keys it.
export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);
