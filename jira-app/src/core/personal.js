// Personal data reporting (docs/personal-data.md). Lessonlock stores Atlassian
// account IDs and nothing else about people. It reports every stored ID to
// Atlassian at most once per cycle and erases the IDs of closed accounts.

// Every column that holds an account ID, with the time column that says when
// the app got it. Account ID columns are VARCHAR(128) and nullable; a test
// checks that this list covers every such column in the schema.
export const ACCOUNT_COLUMNS = Object.freeze([
  { table: 'lessons', column: 'proposed_by', at: 'proposed_at' },
  { table: 'lessons', column: 'confirmed_by', at: 'confirmed_at' },
  { table: 'lessons', column: 'rejected_by', at: 'rejected_at' },
  { table: 'lessons', column: 'retired_by', at: 'retired_at' },
  { table: 'lesson_sources', column: 'added_by', at: 'added_at' },
  { table: 'attestations', column: 'attested_by', at: 'attested_at' },
  { table: 'attestations', column: 'withdrawn_by', at: 'withdrawn_at' },
  { table: 'clearances', column: 'reviewer', at: 'approved_at' },
  { table: 'clearances', column: 'ended_by', at: 'ended_at' },
  { table: 'review_sendbacks', column: 'reviewer', at: 'sent_at' },
  { table: 'review_overrides', column: 'granted_by', at: 'granted_at' },
  { table: 'review_overrides', column: 'revoked_by', at: 'revoked_at' },
  { table: 'audit_log', column: 'actor', at: 'logged_at' },
  { table: 'settings', column: 'updated_by', at: 'updated_at' },
]);

// Atlassian's default reporting cycle. An account is reported again only when
// a full cycle has passed since its last report, however often the job runs.
export const CYCLE_MS = 7 * 24 * 60 * 60 * 1000;

// The job runs daily and records a report a moment after it reads the clock,
// so at the same time a week later an account is a few seconds short of a full
// cycle and would wait a whole extra day (every 8 days, not 7). The job asks
// for accounts due within this slack of the cycle's end; a run is never more
// than a day apart from the next, so the gap stays between 6 and 7 days.
export const CYCLE_SLACK_MS = 6 * 60 * 60 * 1000;

// The API takes at most this many accounts per call.
export const BATCH = 90;

const toTime = (iso) => {
  const time = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(time) ? null : time;
};

// accounts: [{ accountId, firstAt }] — every stored ID with the oldest time
//           the app got it;
// reports:  [{ accountId, reportedAt, refreshedAt }] — the app's own record;
// Returns [{ accountId, updatedAt }] for the accounts due now. updatedAt is
// the age of the app's data: when it last answered "updated" (the app keeps
// no profile data, so it is current from then on), else the oldest time.
// "unknown" is never reported. slackMs shortens the cycle (default none).
export const dueForReport = ({ accounts, reports, now, slackMs = 0 }) => {
  const byId = new Map((reports ?? []).map((report) => [report.accountId, report]));
  return (accounts ?? [])
    .filter((account) => typeof account.accountId === 'string' && account.accountId && account.accountId !== 'unknown')
    .filter((account) => {
      const reportedAt = toTime(byId.get(account.accountId)?.reportedAt);
      return reportedAt === null || now - reportedAt >= CYCLE_MS - slackMs;
    })
    .map((account) => {
      const updatedAt = toTime(byId.get(account.accountId)?.refreshedAt) ?? toTime(account.firstAt) ?? now;
      return { accountId: account.accountId, updatedAt: new Date(updatedAt).toISOString() };
    });
};

// Splits Atlassian's answer for one batch. Answers about accounts the batch
// did not contain are ignored.
export const sortAnswers = (answers, batch) => {
  const sent = new Set(batch.map((account) => account.accountId));
  const closed = new Set();
  const updated = new Set();
  for (const answer of answers ?? []) {
    if (!sent.has(answer?.accountId)) continue;
    if (answer.status === 'closed') closed.add(answer.accountId);
    else if (answer.status === 'updated') updated.add(answer.accountId);
  }
  return {
    closed: [...closed],
    updated: [...updated].filter((accountId) => !closed.has(accountId)),
    kept: [...sent].filter((accountId) => !closed.has(accountId)),
  };
};

export const batches = (list, size = BATCH) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, (index + 1) * size));
