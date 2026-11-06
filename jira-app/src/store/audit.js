import { logError } from '../log';
import { isoTime, parseJson, run } from './sql';

// Append-only audit log of lesson decisions, attestations and clearances.
// Writing it never fails the action it records: the action already happened,
// so a failed audit write is logged (without the account ID) instead.
export const audit = async ({ actor, action, issueId = null, lessonId = null, detail = null }) => {
  try {
    await run(
      `INSERT INTO audit_log (actor, action, issue_id, lesson_id, detail_json) VALUES (?, ?, ?, ?, ?)`,
      actor ?? null, action, issueId, lessonId, detail ? JSON.stringify(detail) : null,
    );
  } catch (error) {
    logError('audit-write-failed', error, { action });
  }
};

export const recentAudit = async (limit = 50) => {
  const rows = await run(
    `SELECT id, logged_at, actor, action, issue_id, lesson_id, detail_json FROM audit_log ORDER BY id DESC LIMIT ?`,
    Math.min(Math.max(Number(limit) || 50, 1), 200),
  );
  return rows.map((row) => ({
    id: Number(row.id),
    at: isoTime(row.logged_at),
    actor: row.actor ?? null,
    action: row.action,
    issueId: row.issue_id ?? null,
    lessonId: row.lesson_id ?? null,
    detail: parseJson(row.detail_json, null),
  }));
};
