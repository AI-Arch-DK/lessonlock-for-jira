import { privacy } from '@forge/api';
import { batches, dueForReport, sortAnswers } from './core/personal.js';
import { logError, logEvent } from './log';
import { accountsInUse, eraseAccount, markRefreshed, markReported, reportLog } from './store/personal';

// Scheduled daily (manifest: lessonlock-personal-data). Each run reports the
// account IDs whose last report is a full cycle old, so every account is
// reported once every 7 days, however often the trigger fires, and a new
// account within a day. Closed accounts are erased from every record. Logs
// carry counts only, never an account ID.
export const reportPersonalData = async () => {
  const started = Date.now();
  const [accounts, reports] = await Promise.all([accountsInUse(), reportLog()]);
  const due = dueForReport({ accounts, reports, now: Date.now() });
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
    await markRefreshed(updated);
    await markReported(kept);
    totals.closed += closed.length;
    totals.updated += updated.length;
    totals.reported += batch.length;
  }
  logEvent('personal-data-reported', { accounts: accounts.length, due: due.length, ...totals, stopped, ms: Date.now() - started });
};
