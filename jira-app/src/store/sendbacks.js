import { randomUUID } from 'node:crypto';
import { isoTime, run } from './sql';

// Work items sent back from review (migration v024, core/review.js).

export const addSendBack = async ({ issueId, reviewer, reason, lessonId }) => {
  const id = randomUUID();
  await run(
    'INSERT INTO review_sendbacks (id, issue_id, reviewer, reason, lesson_id) VALUES (?, ?, ?, ?, ?)',
    id, issueId, reviewer ?? null, reason, lessonId ?? null,
  );
  return id;
};

// The latest send-back of a work item, or null.
export const latestSendBack = async (issueId) => {
  const rows = await run(
    'SELECT reviewer, reason, lesson_id, sent_at FROM review_sendbacks WHERE issue_id = ? ORDER BY sent_at DESC LIMIT 1',
    issueId,
  );
  const row = rows[0];
  return row ? { reviewer: row.reviewer ?? null, reason: row.reason, lessonId: row.lesson_id ?? null, sentAt: isoTime(row.sent_at) } : null;
};

// When the work item was last approved, whether that approval is current or
// not; null when it never was.
export const lastApprovedAt = async (issueId) => {
  const rows = await run('SELECT MAX(approved_at) AS at FROM clearances WHERE issue_id = ?', issueId);
  return rows[0]?.at ? isoTime(rows[0].at) : null;
};
