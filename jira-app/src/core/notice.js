// Expiry notice (SCOPE item 7). When a lesson is confirmed, approvals of open
// work items that share a component with it expire; Lessonlock tells people
// with a comment on each such work item. The notice is for people only: the
// workflow validator evaluates every transition live and never reads it.
import { CODES } from './codes.js';
import { truncate } from './extract.js';

// Enqueueing the notice job: one more try after a failure, after a short
// pause. A single platform error (a 400 with no body, seen once on the
// development site on 2026-11-08, between successful pushes of the same
// body) should not cost the notices. Returns { ok, attempts, error }.
export const pushWithRetry = async (push, { attempts = 2, pauseMs = 500 } = {}) => {
  let error = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await push();
      return { ok: true, attempts: attempt, error: null };
    } catch (caught) {
      error = caught;
      if (attempt < attempts && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
  return { ok: false, attempts, error };
};

// A stamp is stored as JSON.stringify(buildStamp(...)), so a component in it
// appears as its JSON string followed by a colon. The store uses this as a
// cheap substring prefilter; stampCovers() then decides on the parsed stamp.
export const stampKeyNeedle = (component) => `${JSON.stringify(component)}:`;

// True when the stamp was given for at least one of the components.
export const stampCovers = (stamp, components) => {
  const stamped = stamp?.components && typeof stamp.components === 'object' ? stamp.components : {};
  return components.some((component) => Object.hasOwn(stamped, component));
};

// Whether the job should comment on a work item after a lesson was confirmed.
// It comments only when the gate itself would now say KNOWLEDGE_CHANGED for
// the same approval the job found, and the confirmed lesson is one of the
// lessons new since that approval. Work items already done are left alone.
export const noticeDecision = ({ evaluation, clearanceId, lessonId, statusCategory }) => {
  if (statusCategory === 'done') return { notify: false, reason: 'ITEM_DONE' };
  if (evaluation.clearance?.id !== clearanceId) return { notify: false, reason: 'APPROVAL_REPLACED' };
  if (evaluation.clearance.status !== 'EXPIRED' || evaluation.clearance.reason !== CODES.KNOWLEDGE_CHANGED) {
    return { notify: false, reason: 'NOT_EXPIRED' };
  }
  const lesson = evaluation.lessons.find((candidate) => candidate.id === lessonId);
  if (lesson?.novelty?.code !== CODES.KNOWLEDGE_CHANGED) return { notify: false, reason: 'LESSON_NOT_NEW' };
  return { notify: true, reason: null };
};

const text = (value, marks) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const paragraph = (...content) => ({ type: 'paragraph', content });
const short = (value) => truncate(String(value ?? ''), 120);
const versionList = (versions) => Object.entries(versions ?? {}).map(([component, version]) => `${component} v${version}`).join(', ');

// The comment, in Atlassian Document Format. It says what the validator would
// say, then lists the lessons new since the approval with their checks. It
// names no incident and no person: everyone who can see the work item already
// sees the same lessons in the Lessonlock panel.
export const noticeComment = (evaluation) => {
  const fresh = evaluation.lessons.filter((lesson) => lesson.novelty);
  const items = fresh.map((lesson) => ({
    type: 'listItem',
    content: [
      paragraph(
        text(short(lesson.title), [{ type: 'strong' }]),
        text(` (${lesson.via.join(', ')})`),
      ),
      ...(lesson.checks.length
        ? [{
          type: 'bulletList',
          content: lesson.checks.map((check) => ({
            type: 'listItem',
            content: [paragraph(text(`${check.passed ? 'Done' : 'Open'}: ${short(check.title)}`))],
          })),
        }]
        : []),
    ],
  }));
  return {
    type: 'doc',
    version: 1,
    content: [
      paragraph(text(evaluation.gate.message)),
      paragraph(text(
        `The approval this refers to was given on ${evaluation.clearance.approvedAt ?? 'an unknown date'}` +
        `${versionList(evaluation.clearance.stampedVersions) ? ` at ${versionList(evaluation.clearance.stampedVersions)}` : ''}; ` +
        `its stamp is ${evaluation.clearance.stampHash}. The Lessonlock panel and the audit log quote the same stamp.`,
      )),
      ...(items.length
        ? [paragraph(text(fresh.length === 1 ? 'New since the approval:' : 'New since the approval (all of them apply):')), { type: 'bulletList', content: items }]
        : []),
      // The job comments whether or not a workflow carries the gate (README,
      // "Install now, gate later"), so the block is promised only where it is.
      paragraph(text(
        'Where the workflow has the Lessonlock gate, the release transition stays blocked until these checks pass and ' +
        'someone approves the work item again: there, Lessonlock checks every transition live; this comment is only a notice.',
        [{ type: 'em' }],
      )),
    ],
  };
};
