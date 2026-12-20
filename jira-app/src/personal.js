import { privacy } from '@forge/api';
import { batches, CYCLE_SLACK_MS, dueForReport, sortAnswers } from './core/personal.js';
import { ensureSchema } from './lifecycle';
import { logError, logEvent } from './log';
import { accountsInUse, eraseAccount, markRefreshed, markReported, reportLog } from './store/personal';
import { pruneRuns } from './store/sightings';

// Scheduled daily (manifest: lessonlock-personal-data). Each run reports the
// account IDs whose last report is a full cycle old, so every account is
// reported once every 7 days (a few hours early rather than a day late, see
// CYCLE_SLACK_MS), however often the trigger fires, and a new
// account within a day. Closed accounts are erased from every record. Logs
// carry counts only, never an account ID. Being the app's one daily job, it
// also removes the gate's runs by work item that are older than a day
// (store/sightings.js pruneRuns), which hold no account ID.
export const reportPersonalData = async () => {
  const started = Date.now();
  // The job reads every table that holds an account ID. After a deploy that
  // did not send the upgrade event, a table may not exist yet: the check then
  // queues the migrations and this run waits for the next day, instead of
  // failing on a missing table every day until someone opens a panel.
  if (!(await ensureSchema())) {
    logEvent('personal-data-reported', { stopped: 'SCHEMA_PENDING', ms: Date.now() - started });
    return;
  }
  // Never stops the report: a failure is logged there and waits for tomorrow.
  await pruneRuns();
  const [accounts, reports] = await Promise.all([accountsInUse(), reportLog()]);
  const due = dueForReport({ accounts, reports, now: Date.now(), slackMs: CYCLE_SLACK_MS });
  const totals = { closed: 0, updated: 0, reported: 0 };
  let stopped = null;
  for (const batch of batches(due)) {
    let answers;
    try {
      answers = await privacy.reportPersonalData(batch);
    } catch (failure) {
      // The helper rejects with Jira's response; on 429 the rest waits for the
      // next run, which is at most a day away.
      stopped = failure?.status === 429 ? 'RATE_LIMITED' : 'ERROR';
      if (stopped === 'ERROR') logError('personal-data-report-failed', failure instanceof Error ? failure : { message: `status ${failure?.status}` });
      break;
    }
    const { closed, updated, kept } = sortAnswers(answers, batch);
    for (const accountId of closed) await eraseAccount(accountId);
    // The report row first: markRefreshed only updates rows that exist, so for
    // an account never reported before it would find none and the refresh time
    // would be lost.
    await markReported(kept);
    await markRefreshed(updated);
    totals.closed += closed.length;
    totals.updated += updated.length;
    totals.reported += batch.length;
  }
  logEvent('personal-data-reported', { accounts: accounts.length, due: due.length, ...totals, stopped, ms: Date.now() - started });
};
