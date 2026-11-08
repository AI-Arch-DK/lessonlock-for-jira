// AI controls on the admin page (A1, A4, P). Before an AI client gets
// anything, the main switch, the AI access settings and a daily limit decide
// whether it may ask at all:
//   aiEnabled       — every AI client (A1);
//   aiAccessLevels  — what each kind of client gets at each privacy level, and
//                     the adjustments per project (decision P,
//                     core/access.js); a client Off at every level and in
//                     every project is switched off;
//   aiDailyCap      — AI requests per site per UTC day, 0 = no limit (A4).
// aiAccess (the first table of decision P, cells instead of flags) is read
// only while no aiAccessLevels row is stored, and aiRovoEnabled and
// aiMcpEnabled (A2) only while neither is: an older installation's choices
// are translated, so an upgrade opens nothing. Pure: no Forge imports.
//
// Fail closed (K3): a stored switch, limit or table that cannot be read or is
// not a valid value refuses every AI request (reason SETTING_INVALID) until an
// admin sets it again; only a missing setting falls back to its default, so a
// fresh installation works. A project's adjustments that are not valid refuse
// the requests about that project only (core/access.js). The daily limit is a
// reservation: the store adds one to the day's counter in a single
// conditional statement before the request reads anything, so parallel
// requests cannot all take the last slot.

import { isValidLevels, levelsFromCells, levelsFromLegacy, readProjectAccess, rowDisabled, rowFor } from './access.js';

export const AI_SETTINGS = Object.freeze({
  aiEnabled: 'boolean',
  aiRovoEnabled: 'boolean',
  aiMcpEnabled: 'boolean',
  aiDailyCap: 'cap',
  aiAccess: 'cells',
  aiAccessLevels: 'levels',
});

// The A2 switches and the first AI access table, replaced by the level table
// (decision P).
export const LEGACY_SWITCHES = Object.freeze(['aiRovoEnabled', 'aiMcpEnabled']);
export const LEGACY_TABLE = 'aiAccess';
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
// level table within its SEALED limits, a first table that translates.
const VALID = Object.freeze({
  boolean: (value) => typeof value === 'boolean',
  cap: (value) => Number.isInteger(value) && value >= 0 && value <= MAX_DAILY_CAP,
  cells: (value) => levelsFromCells(value) !== null,
  levels: (value) => isValidLevels(value),
});

// stored: the AI settings rows that exist, key → parsed value (or
// UNREADABLE); projects: the projects' adjustment rows, project ID → parsed
// value (or UNREADABLE). Returns the settings in force, the level table in
// force, the adjustments by project (core/access.js readProjectAccess), the
// keys that are invalid and the projects whose adjustments are; a missing key
// takes its default. A replaced key counts only while its replacement is not
// stored: the admin page no longer shows it, so a stale bad value there must
// not block AI for good.
export const aiSettingsState = (stored = {}, projects = {}) => {
  const settings = { ...AI_DEFAULTS };
  const invalid = [];
  const hasLevels = Object.hasOwn(stored, 'aiAccessLevels');
  const hasTable = hasLevels || Object.hasOwn(stored, LEGACY_TABLE);
  let levels = null;
  for (const [key, kind] of Object.entries(AI_SETTINGS)) {
    if (!Object.hasOwn(stored, key)) continue;
    if (hasTable && LEGACY_SWITCHES.includes(key)) continue;
    if (hasLevels && key === LEGACY_TABLE) continue;
    const value = stored[key];
    if (value === UNREADABLE || !VALID[kind](value)) invalid.push(key);
    else if (key === 'aiAccessLevels') levels = value;
    else if (key === LEGACY_TABLE) levels = levelsFromCells(value);
    else settings[key] = value;
  }
  if (!levels) levels = levelsFromLegacy(settings);
  const projectAccess = readProjectAccess(projects);
  const invalidProjects = Object.keys(projectAccess).filter((projectId) => !projectAccess[projectId].ok);
  return { settings, levels, projectAccess, invalid, invalidProjects };
};

// The limit for the reservation: the cap, or NO_LIMIT when there is none.
export const reservationLimit = (settings) => (settings.aiDailyCap > 0 ? settings.aiDailyCap : NO_LIMIT);

// Whether this client may ask at all: { allowed: true, row } or
// { allowed: false, reason, scope }. The main switch first; then the client:
// Off at every level of the level table and in every project's adjustments
// (decision P), it is switched off. The row comes from the caller and, for an
// MCP client, the kind of the gateway that signed it (decision Q).
export const switchVerdict = (state, caller, gatewayKind = null) => {
  if (state.settings?.aiEnabled === false) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: 'all' };
  const row = rowFor(caller, gatewayKind);
  if (rowDisabled(state.levels, row, state.projectAccess)) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: row };
  return { allowed: true, row };
};

// The one AI gate. state: from aiSettingsState; reserve(limit): the store's
// atomic reservation of one request for the day, true when a slot was taken.
// Order: invalid settings, then the main switch and the client, then the
// limit; a refused request never takes a slot. What the client gets from the
// projects involved is decided after the work item is read (decideAccess).
export const decideAiRequest = async ({ state, caller, gatewayKind = null, reserve }) => {
  if (state.invalid.length) return { allowed: false, reason: REFUSAL_REASONS.SETTING_INVALID, settings: [...state.invalid] };
  const verdict = switchVerdict(state, caller, gatewayKind);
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
    internal: ' for AI gateways inside the organisation',
    local: ' for AI gateways on the user\'s machine',
  }[verdict.scope] ?? '';
  return `AI assistants are disabled by the Jira administrator${which}. ${PANEL}`;
};

// Start of the current UTC day as Forge SQL compares TIMESTAMP values
// ("YYYY-MM-DD 00:00:00"); the audit log is written in UTC.
export const utcDayStart = (now = new Date()) => `${now.toISOString().slice(0, 10)} 00:00:00`;

// The UTC day as the counter of the daily limit keys it.
export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);
