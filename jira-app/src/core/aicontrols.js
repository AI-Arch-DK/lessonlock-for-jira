// AI controls on the admin page (A1, A2, A4). Before an AI client gets
// anything, three switches and a daily limit decide whether it may ask at all:
//   aiEnabled     — every AI client (A1);
//   aiRovoEnabled — the Lessonlock agent in Rovo (A2);
//   aiMcpEnabled  — external clients through Atlassian's MCP endpoint (A2);
//   aiDailyCap    — AI requests per site per UTC day, 0 = no limit (A4).
// The privacy levels (core/privacy.js) still decide how much an allowed
// request is told. Pure: no Forge imports.
//
// Fail closed (K3): a stored switch or limit that cannot be read or is not a
// valid value refuses every AI request (reason SETTING_INVALID) until an
// admin sets it again; only a missing setting falls back to its default, so a
// fresh installation works. The daily limit is a reservation: the store adds
// one to the day's counter in a single conditional statement before the
// request reads anything, so parallel requests cannot all take the last slot.

export const AI_SETTINGS = Object.freeze({
  aiEnabled: 'boolean',
  aiRovoEnabled: 'boolean',
  aiMcpEnabled: 'boolean',
  aiDailyCap: 'cap',
});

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
// switch, a whole number from 0 to MAX_DAILY_CAP for the limit.
const VALID = Object.freeze({
  boolean: (value) => typeof value === 'boolean',
  cap: (value) => Number.isInteger(value) && value >= 0 && value <= MAX_DAILY_CAP,
});

// stored: the AI settings rows that exist, key → parsed value (or
// UNREADABLE). Returns the settings in force and the keys that are invalid; a
// missing key takes its default.
export const aiSettingsState = (stored = {}) => {
  const settings = { ...AI_DEFAULTS };
  const invalid = [];
  for (const [key, kind] of Object.entries(AI_SETTINGS)) {
    if (!Object.hasOwn(stored, key)) continue;
    const value = stored[key];
    if (value !== UNREADABLE && VALID[kind](value)) settings[key] = value;
    else invalid.push(key);
  }
  return { settings, invalid };
};

// The limit for the reservation: the cap, or NO_LIMIT when there is none.
export const reservationLimit = (settings) => (settings.aiDailyCap > 0 ? settings.aiDailyCap : NO_LIMIT);

// Whether the switches let this caller ask: { allowed: true } or
// { allowed: false, reason, scope }. The settings come from aiSettingsState,
// so every switch is a real boolean by now.
export const switchVerdict = (settings, caller) => {
  if (settings?.aiEnabled === false) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: 'all' };
  if (caller === 'rovo' && settings?.aiRovoEnabled === false) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: 'rovo' };
  if (caller === 'mcp' && settings?.aiMcpEnabled === false) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: 'mcp' };
  return { allowed: true };
};

// The one AI gate. state: from aiSettingsState; reserve(limit): the store's
// atomic reservation of one request for the day, true when a slot was taken.
// Order: invalid settings, then the switches, then the limit; a refused
// request never takes a slot.
export const decideAiRequest = async ({ state, caller, reserve }) => {
  if (state.invalid.length) return { allowed: false, reason: REFUSAL_REASONS.SETTING_INVALID, settings: [...state.invalid] };
  const verdict = switchVerdict(state.settings, caller);
  if (!verdict.allowed) return verdict;
  if (await reserve(reservationLimit(state.settings))) return { allowed: true };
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
  const which = { rovo: ' for the Lessonlock agent in Rovo', mcp: ' for external AI clients (MCP)' }[verdict.scope] ?? '';
  return `AI assistants are disabled by the Jira administrator${which}. ${PANEL}`;
};

// Start of the current UTC day as Forge SQL compares TIMESTAMP values
// ("YYYY-MM-DD 00:00:00"); the audit log is written in UTC.
export const utcDayStart = (now = new Date()) => `${now.toISOString().slice(0, 10)} 00:00:00`;

// The UTC day as the counter of the daily limit keys it.
export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);
