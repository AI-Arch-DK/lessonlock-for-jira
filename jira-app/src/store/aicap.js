import { affected, run } from './sql';

// The daily AI limit as a counter (K3, migration v017): a request takes a
// slot before it reads anything. The UPDATE adds one only while the counter
// is below the limit, in one statement, so of several requests at the last
// free slot exactly one gets it. Forge SQL has no transactions; the first
// statement only makes sure the day's row exists.
export const reserveAiRequest = async (day, limit) => {
  await run(
    `INSERT INTO ai_daily_usage (usage_day, used) VALUES (?, 0) ON DUPLICATE KEY UPDATE used = used`,
    day,
  );
  const result = await run(`UPDATE ai_daily_usage SET used = used + 1 WHERE usage_day = ? AND used < ?`, day, limit);
  return affected(result) === 1;
};

// Requests that took a slot on a day, for the admin page.
export const aiUsedOn = async (day) => {
  const rows = await run(`SELECT used FROM ai_daily_usage WHERE usage_day = ?`, day);
  return Number(rows[0]?.used ?? 0);
};
