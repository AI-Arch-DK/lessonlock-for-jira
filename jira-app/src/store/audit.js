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

// Forge SQL rejects a bound parameter in LIMIT ("Incorrect arguments to
// LIMIT", seen live 2026-11-06), so the clamped integer goes into the text.
// Its AUTO_INCREMENT hands out IDs in batches that do not follow time, so the
// order is by time first.
export const recentAudit = async (limit = 50) => {
  const count = Math.min(Math.max(Math.trunc(Number(limit)) || 50, 1), 200);
  const rows = await run(
    `SELECT id, logged_at, actor, action, issue_id, lesson_id, detail_json FROM audit_log
     ORDER BY logged_at DESC, id DESC LIMIT ${count}`,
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
