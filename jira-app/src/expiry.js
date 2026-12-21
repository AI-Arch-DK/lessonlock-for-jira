import { InvocationError, InvocationErrorCode, Queue } from '@forge/events';
import { answerLevel } from './answerlevel';
import { noticeComment, noticeDecision, pushWithRetry } from './core/notice.js';
import { addAppComment } from './jira';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';
import { audit } from './store/audit';
import { getLesson } from './store/lessons';
import { activeClearancesCovering, claimNotice, markNoticeSent, releaseNotice } from './store/notices';

// Expiry notice job (SCOPE item 7). Confirming a lesson enqueues it; the
// consumer finds approvals that the lesson expired and comments on their work
// items as the app. The validator never depends on this: it evaluates every
// transition live, whether or not a comment was posted.

const queue = new Queue({ key: 'lessonlock-expiry' });

// Called by the panel right after a confirmation. The lesson is confirmed
// either way, so a failure to enqueue (after one retry) is logged and
// reported to the panel, not thrown.
export const queueExpiryNotices = async (lessonId) => {
  const { ok, attempts, error } = await pushWithRetry(() => queue.push({ body: { lessonId } }));
  if (!ok) logError('expiry-enqueue-failed', error, { attempts });
  else if (attempts > 1) logEvent('expiry-enqueue-retried', { attempts });
  return ok;
};

// Comments on one work item if the lesson expired its approval. Returns an
// outcome word for the job summary.
const notifyOne = async (clearance, lesson) => {
  const result = await evaluateItem(clearance.issueId, { as: 'app' });
  if (!result) return 'NOT_READABLE';
  const { item, evaluation, clearance: current } = result;
  const decision = noticeDecision({ evaluation, clearanceId: clearance.id, lessonId: lesson.id, statusCategory: item.statusCategory });
  if (!decision.notify) return decision.reason;
  // What the comment may name: the privacy level of an answer about this work
  // item, decided as for the AI answers (answerlevel.js). When it cannot be
  // read, null, which the comment treats as SEALED (fail closed).
  const level = await answerLevel(result).then((decided) => decided.level, (error) => {
    logError('expiry-level-unreadable', error);
    return null;
  });
  if (!(await claimNotice({ clearanceId: clearance.id, issueId: item.id, lessonId: lesson.id }))) return 'ALREADY_NOTIFIED';
  let commentId;
  try {
    commentId = await addAppComment(item.id, noticeComment(evaluation, level));
  } catch (error) {
    await releaseNotice(clearance.id);
    throw error;
  }
  // Knowledge version per component of the lesson: at the approval and now.
  const versions = Object.fromEntries(
    lesson.components.filter((component) => evaluation.versions[component] !== undefined)
      .map((component) => [component, { before: current.stamp?.components?.[component] ?? null, after: evaluation.versions[component] }]),
  );
  await audit({
    actor: null,
    action: 'CLEARANCE_EXPIRED',
    issueId: item.id,
    lessonId: lesson.id,
    // The stamp hash of the approval that expired, as the comment quotes it.
    detail: { key: item.key, reason: evaluation.clearance.reason, clearanceId: clearance.id, stamp: evaluation.clearance.stampHash ?? null, versions, notice: 'COMMENTED' },
  });
  // Last: the comment is posted and audited by now, so if this one statement
  // fails the retry finds the claim and skips the work item. Marking first
  // would leave a comment with no audit entry, which no retry repairs.
  await markNoticeSent(clearance.id, commentId);
  logEvent('expiry-notice-sent', { issue: item.key, level: level ?? 'UNREADABLE' });
  return 'SENT';
};

// Retries after a failure: every retry runs the whole job again, and the
// notices already sent are skipped by their claim.
const MAX_RETRIES = 3;

export const runExpiryNotices = async (event) => {
  const started = Date.now();
  const lessonId = event?.body?.lessonId;
  const lesson = typeof lessonId === 'string' ? await getLesson(lessonId) : null;
  if (!lesson || lesson.state !== 'CONFIRMED') {
    logEvent('expiry-job-skipped', { reason: lesson ? lesson.state : 'LESSON_NOT_FOUND' });
    return;
  }
  const { clearances, capped } = await activeClearancesCovering(lesson.components);
  const outcomes = {};
  let failed = 0;
  for (const clearance of clearances) {
    try {
      const outcome = await notifyOne(clearance, lesson);
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    } catch (error) {
      failed += 1;
      logError('expiry-notice-failed', error);
    }
  }
  const retry = event?.retryContext?.retryCount ?? 0;
  logEvent('expiry-job-done', { candidates: clearances.length, capped, outcomes, failed, retry, ms: Date.now() - started });
  if (failed && retry < MAX_RETRIES) {
    return new InvocationError({ retryAfter: 60 * (retry + 1), retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST });
  }
};
