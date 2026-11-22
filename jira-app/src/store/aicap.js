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

// A request that took a slot and then did not go on (the Forge LLM job could
// not be queued) hands it back. Never below zero.
export const releaseAiRequest = async (day) => {
  await run(`UPDATE ai_daily_usage SET used = used - 1 WHERE usage_day = ? AND used > 0`, day);
};

// The daily cap of Forge LLM calls (core/forgellm.js), counted in the table of
// the detector's invocations (v028 trigger_usage) under its own key, so no
// migration is needed. Reserved like the AI limit above: the row first, then
// one conditional UPDATE, so of several requests at the last free slot exactly
// one gets it. limit null: no cap, the call is only counted.
export const PROVIDER_COUNTER = 'forge-llm-calls';

export const reserveProviderCall = async (day, limit) => {
  await run(
    `INSERT INTO trigger_usage (usage_day, trigger_key, invocations) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE invocations = invocations`,
    day, PROVIDER_COUNTER,
  );
  const result = limit === null
    ? await run(`UPDATE trigger_usage SET invocations = invocations + 1 WHERE usage_day = ? AND trigger_key = ?`, day, PROVIDER_COUNTER)
    : await run(`UPDATE trigger_usage SET invocations = invocations + 1 WHERE usage_day = ? AND trigger_key = ? AND invocations < ?`, day, PROVIDER_COUNTER, limit);
  return affected(result) === 1;
};

export const releaseProviderCall = async (day) => {
  await run(`UPDATE trigger_usage SET invocations = invocations - 1 WHERE usage_day = ? AND trigger_key = ? AND invocations > 0`, day, PROVIDER_COUNTER);
};

// Forge LLM calls that took a slot on a day, for the panel and the admin page.
export const providerCallsOn = async (day) => {
  const rows = await run(`SELECT invocations FROM trigger_usage WHERE usage_day = ? AND trigger_key = ?`, day, PROVIDER_COUNTER);
  return Number(rows[0]?.invocations ?? 0);
};
