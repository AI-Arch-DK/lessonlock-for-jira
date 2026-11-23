// AI usage on the admin page (A5): the AI client requests of the audit log
// (action AI_ACCESS) over the last days, counted by day, client, project,
// purpose and decision, with the characters sent. The entries are written by
// rovo.js anyway; this only reads them and records nothing new.

export const USAGE_DAYS = 30;
// The most entries read for the page; a site past it sees the latest ones and
// a note that older ones were left out.
export const USAGE_ROW_LIMIT = 2000;

const DAY_MS = 86_400_000;

const dayOf = (date) => date.toISOString().slice(0, 10);

// The first UTC day of the window (today counts as one of the days), as the
// audit log's DATETIME text.
export const usageSince = (now = new Date(), days = USAGE_DAYS) =>
  `${dayOf(new Date(now.getTime() - (days - 1) * DAY_MS))} 00:00:00`;

// What the tab says about its window. The window is rolling (today and the days
// before it) and has nothing to do with when the app was installed: on a site
// installed yesterday the first day is still 29 days back, and the days before
// the installation are empty.
export const usageWindowText = ({ days, since, today }) =>
  `in the last ${days} days (UTC days ${since} to ${today}; an installation younger than that has nothing before its own first day)`;

// "PAY-5" → "PAY"; a request without a work item key counts as unknown.
export const projectKeyOf = (issueKey) => {
  const match = typeof issueKey === 'string' ? /^([A-Z][A-Z0-9_]*)-\d+$/.exec(issueKey) : null;
  return match ? match[1] : null;
};

// A refusal by the level table carries no reason; the others name theirs
// (NOT_ALLOWED, the AI controls' DISABLED, CAP and SETTING_INVALID, and the
// project's adjustments: PROJECT_OFF, PROJECT_NO_TEXT, PROJECT_SETTING_INVALID,
// SOURCE_UNKNOWN).
const denialOf = (detail) => (typeof detail.reason === 'string' && detail.reason ? detail.reason : 'PRIVACY_LEVEL');

const emptyCount = (key) => ({ key, total: 0, sent: 0, minimized: 0, denied: 0, bytes: 0 });

const add = (count, decision, bytes) => {
  count.total += 1;
  if (decision === 'SENT') count.sent += 1;
  else if (decision === 'MINIMIZED') count.minimized += 1;
  else if (decision === 'DENIED') count.denied += 1;
  count.bytes += bytes;
};

const bump = (map, key, decision, bytes) => {
  if (!map.has(key)) map.set(key, emptyCount(key));
  add(map.get(key), decision, bytes);
};

const byTotal = (left, right) => right.total - left.total || String(left.key).localeCompare(String(right.key));

// entries: [{ at: ISO time, detail: { key, client, purpose, decision, reason, bytes } }]
// as store/audit.js returns them. Entries outside the window are left out.
export const summarizeAiUsage = (entries, { now = new Date(), days = USAGE_DAYS, truncated = false } = {}) => {
  const today = dayOf(now);
  const since = usageSince(now, days).slice(0, 10);
  const total = emptyCount('total');
  const todayCount = emptyCount(today);
  const perDay = new Map();
  const perClient = new Map();
  const perProject = new Map();
  const perPurpose = new Map();
  const perDenial = new Map();
  // Requests that got more than their baseline (decision P): a declared row of
  // the level table more than an external client, or a project's adjustments
  // more than the level table ('adjusted'); N2 entries say 'host-local'.
  const perWidened = new Map();

  for (const entry of entries ?? []) {
    const day = typeof entry?.at === 'string' ? entry.at.slice(0, 10) : null;
    if (!day || day < since || day > today) continue;
    const detail = entry.detail && typeof entry.detail === 'object' ? entry.detail : {};
    const decision = typeof detail.decision === 'string' ? detail.decision : null;
    const bytes = Number.isInteger(detail.bytes) && detail.bytes > 0 ? detail.bytes : 0;
    add(total, decision, bytes);
    if (day === today) add(todayCount, decision, bytes);
    bump(perDay, day, decision, bytes);
    // MCP requests signed by a registered local AI gateway (decision Q) are
    // counted apart from external clients.
    const client = typeof detail.client === 'string' ? detail.client : 'unknown';
    bump(perClient, client === 'mcp' && detail.attestation === 'valid' ? 'mcp-signed' : client, decision, bytes);
    // The setup status concerns the whole site and names no work item: it has
    // no project by design ('site'); any other request without one is 'unknown'.
    bump(perProject, projectKeyOf(detail.key) ?? (detail.purpose === 'setup' ? 'site' : 'unknown'), decision, bytes);
    bump(perPurpose, typeof detail.purpose === 'string' ? detail.purpose : 'status', decision, bytes);
    if (decision === 'DENIED') {
      const reason = denialOf(detail);
      perDenial.set(reason, (perDenial.get(reason) ?? 0) + 1);
    }
    if (typeof detail.widened === 'string') {
      // An entry from before the AI access table (N2) has no row; its
      // 'internal' meant any declared internal or local model, so it is kept
      // apart from the row 'internal' of decision P.
      const kind = detail.row === undefined && detail.widened === 'internal' ? 'n2-internal' : detail.widened;
      perWidened.set(kind, (perWidened.get(kind) ?? 0) + 1);
    }
  }

  return {
    days,
    since,
    today,
    truncated: Boolean(truncated),
    total,
    todayCount,
    byDay: [...perDay.values()].sort((left, right) => right.key.localeCompare(left.key)),
    byClient: [...perClient.values()].sort(byTotal),
    byProject: [...perProject.values()].sort(byTotal),
    byPurpose: [...perPurpose.values()].sort(byTotal),
    denials: [...perDenial.entries()].map(([reason, count]) => ({ reason, total: count })).sort((left, right) => right.total - left.total || left.reason.localeCompare(right.reason)),
    widened: [...perWidened.entries()].map(([kind, count]) => ({ kind, total: count })).sort((left, right) => right.total - left.total || left.kind.localeCompare(right.kind)),
  };
};
