import { logError } from '../log';
import { isoTime, run } from './sql';

// The detector of transitions that bypass the gate (decision S8,
// core/bypass.js): its invocation count per UTC day, which is the
// measurement an admin reads before switching it on, and the transitions it
// saw go through without the gate. Both writes are one statement each.

// One more invocation of a trigger on a day. Thrown errors reach the caller:
// the detector logs them and stops, since without the count the measurement
// would be wrong anyway.
export const countInvocation = async (triggerKey, day) => {
  await run(
    `INSERT INTO trigger_usage (usage_day, trigger_key, invocations) VALUES (?, ?, 1)
     ON DUPLICATE KEY UPDATE invocations = invocations + 1`,
    day, triggerKey,
  );
};

// Invocations of a trigger on one day and since the first day of a month
// (month: "YYYY-MM"), for the admin page.
export const invocationsOf = async (triggerKey, { day, month }) => {
  const [today, thisMonth] = await Promise.all([
    run(`SELECT invocations FROM trigger_usage WHERE usage_day = ? AND trigger_key = ?`, day, triggerKey),
    run(`SELECT SUM(invocations) AS n FROM trigger_usage WHERE trigger_key = ? AND usage_day LIKE ?`, triggerKey, `${month}-%`),
  ]);
  return { today: Number(today[0]?.invocations ?? 0), month: Number(thisMonth[0]?.n ?? 0) };
};

// A status change that went through without the gate. Like a sighting: one
// row per project and transition, raised in one statement; a failed write is
// logged, the event is over either way.
export const recordBypass = async (bypass) => {
  if (!bypass) return;
  try {
    await run(
      `INSERT INTO gate_bypasses (project_key, from_status, to_status, project_id, last_issue_key)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         last_seen = CURRENT_TIMESTAMP,
         seen_count = seen_count + 1,
         project_id = COALESCE(VALUES(project_id), project_id),
         last_issue_key = VALUES(last_issue_key)`,
      bypass.projectKey, bypass.fromStatus, bypass.toStatus, bypass.projectId, bypass.issueKey,
    );
  } catch (error) {
    logError('bypass-write-failed', error);
  }
};

export const listBypasses = async () => {
  const rows = await run(
    `SELECT project_key, from_status, to_status, project_id, first_seen, last_seen, seen_count, last_issue_key
     FROM gate_bypasses ORDER BY last_seen DESC`,
  );
  return rows.map((row) => ({
    projectKey: row.project_key,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    projectId: row.project_id ?? null,
    firstSeen: isoTime(row.first_seen),
    lastSeen: isoTime(row.last_seen),
    count: Number(row.seen_count),
    lastIssueKey: row.last_issue_key ?? null,
  }));
};
