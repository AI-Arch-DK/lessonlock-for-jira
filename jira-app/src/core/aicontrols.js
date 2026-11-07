// AI controls on the admin page (A1, A2, A4). Before an AI client gets
// anything, three switches and a daily limit decide whether it may ask at all:
//   aiEnabled     — every AI client (A1);
//   aiRovoEnabled — the Lessonlock agent in Rovo (A2);
//   aiMcpEnabled  — external clients through Atlassian's MCP endpoint (A2);
//   aiDailyCap    — AI requests per site per UTC day, 0 = no limit (A4).
// The privacy levels (core/privacy.js) still decide how much an allowed
// request is told. Pure: no Forge imports.

export const AI_SETTINGS = Object.freeze({
  aiEnabled: 'boolean',
  aiRovoEnabled: 'boolean',
  aiMcpEnabled: 'boolean',
  aiDailyCap: 'cap',
});

export const AI_DEFAULTS = Object.freeze({ aiEnabled: true, aiRovoEnabled: true, aiMcpEnabled: true, aiDailyCap: 0 });

export const MAX_DAILY_CAP = 100000;

export const REFUSAL_REASONS = Object.freeze({ DISABLED: 'DISABLED', CAP: 'CAP' });

// A cap as the admin page sends it: a whole number from 0 to MAX_DAILY_CAP,
// or null when it is not one.
export const parseCap = (value) => {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value.trim()) : value;
  return Number.isInteger(number) && number >= 0 && number <= MAX_DAILY_CAP ? number : null;
};

// The cap in force; a stored value that is not a valid cap means no limit
// rather than blocking every request by accident.
export const capOf = (settings) => parseCap(settings?.aiDailyCap) ?? 0;

// Whether the switches let this caller ask: { allowed: true } or
// { allowed: false, reason, scope }. A switch that is not exactly false
// counts as on, so a missing or odd value never cuts AI off silently.
export const switchVerdict = (settings, caller) => {
  if (settings?.aiEnabled === false) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: 'all' };
  if (caller === 'rovo' && settings?.aiRovoEnabled === false) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: 'rovo' };
  if (caller === 'mcp' && settings?.aiMcpEnabled === false) return { allowed: false, reason: REFUSAL_REASONS.DISABLED, scope: 'mcp' };
  return { allowed: true };
};

// The daily limit: usedToday counts the AI requests answered since 00:00 UTC.
export const capVerdict = (settings, usedToday) => {
  const cap = capOf(settings);
  if (cap > 0 && usedToday >= cap) return { allowed: false, reason: REFUSAL_REASONS.CAP, cap };
  return { allowed: true };
};

// What the client is told. It names no work item and no data, only that the
// admin turned AI off or that the limit is used up, and where to go instead.
const PANEL = 'The Lessonlock panel on the work item in Jira works without AI.';

export const refusalText = (verdict) => {
  if (verdict.reason === REFUSAL_REASONS.CAP) {
    return `Lessonlock's daily limit of ${verdict.cap} AI requests for this site is used up; it resets at 00:00 UTC. ${PANEL}`;
  }
  const which = { rovo: ' for the Lessonlock agent in Rovo', mcp: ' for external AI clients (MCP)' }[verdict.scope] ?? '';
  return `AI assistants are disabled by the Jira administrator${which}. ${PANEL}`;
};

// Start of the current UTC day as Forge SQL compares TIMESTAMP values
// ("YYYY-MM-DD 00:00:00"); the audit log is written in UTC.
export const utcDayStart = (now = new Date()) => `${now.toISOString().slice(0, 10)} 00:00:00`;
