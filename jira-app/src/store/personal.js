import { ACCOUNT_COLUMNS } from '../core/personal.js';
import { isoTime, placeholders, run } from './sql';

// Account IDs for the personal data job: which ones the app holds, when it
// reported them, and erasing them. One statement per call, no transactions:
// a closed account is erased column by column, and only once every column is
// done does its report row go, so a failure halfway is retried next run.

// Every stored account ID with the oldest time the app got it.
export const accountsInUse = async () => {
  const parts = ACCOUNT_COLUMNS.map(
    ({ table, column, at }) => `SELECT ${column} AS account_id, ${at} AS got_at FROM ${table} WHERE ${column} IS NOT NULL`,
  );
  const rows = await run(
    `SELECT account_id, MIN(got_at) AS first_at FROM (${parts.join(' UNION ALL ')}) AS ids GROUP BY account_id`,
  );
  return rows.map((row) => ({ accountId: row.account_id, firstAt: isoTime(row.first_at) }));
};

export const reportLog = async () => {
  const rows = await run('SELECT account_id, reported_at, refreshed_at FROM personal_data_reports');
  return rows.map((row) => ({ accountId: row.account_id, reportedAt: isoTime(row.reported_at), refreshedAt: isoTime(row.refreshed_at) }));
};

export const markReported = async (accountIds) => {
  if (!accountIds.length) return;
  await run(
    `INSERT INTO personal_data_reports (account_id, reported_at)
     VALUES ${accountIds.map(() => '(?, NOW())').join(', ')}
     ON DUPLICATE KEY UPDATE reported_at = NOW()`,
    ...accountIds,
  );
};

// Atlassian answered "updated": the app keeps no profile data to refresh, so
// its data is current as of now.
export const markRefreshed = async (accountIds) => {
  if (!accountIds.length) return;
  await run(
    `UPDATE personal_data_reports SET refreshed_at = NOW() WHERE account_id IN (${placeholders(accountIds.length)})`,
    ...accountIds,
  );
};

// Removes a closed account's ID from every record. The records stay: an
// attestation or approval of a former user still counts, as in Jira.
export const eraseAccount = async (accountId) => {
  for (const { table, column } of ACCOUNT_COLUMNS) {
    await run(`UPDATE ${table} SET ${column} = NULL WHERE ${column} = ?`, accountId);
  }
  await run('DELETE FROM personal_data_reports WHERE account_id = ?', accountId);
};
