import { run } from './sql';

// Counts for the getting-started checklist on the admin page.
export const counts = async () => {
  const [lessons, clearances, notices] = await Promise.all([
    run(`SELECT state, COUNT(*) AS n FROM lessons GROUP BY state`),
    run(`SELECT COUNT(*) AS n FROM clearances`),
    run(`SELECT COUNT(*) AS n FROM expiry_notices WHERE state = 'SENT'`),
  ]);
  const byState = Object.fromEntries(lessons.map((row) => [row.state, Number(row.n)]));
  return {
    proposed: byState.PROPOSED ?? 0,
    confirmed: byState.CONFIRMED ?? 0,
    approvals: Number(clearances[0]?.n ?? 0),
    notices: Number(notices[0]?.n ?? 0),
  };
};
