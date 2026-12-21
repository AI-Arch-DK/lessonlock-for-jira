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

// The approval the comment is about: when it was given, at which knowledge
// versions, and its stamp. Nothing in it comes from a lesson.
const approvalParagraph = (evaluation) => paragraph(text(
  `The approval this refers to was given on ${evaluation.clearance.approvedAt ?? 'an unknown date'}` +
  `${versionList(evaluation.clearance.stampedVersions) ? ` at ${versionList(evaluation.clearance.stampedVersions)}` : ''}; ` +
  `its stamp is ${evaluation.clearance.stampHash}. The Lessonlock panel and the audit log quote the same stamp.`,
));

// The privacy levels at which the comment names the new lessons and their
// checks (owner, 2026-12-21). Lessonlock's levels govern what its own agent
// and MCP tools tell an AI client, but a comment is read by Atlassian's own AI
// like any other (the general Rovo chat, Atlassian's Rovo MCP server). So at
// SEALED, and at a level that is not known (fail closed: the job passes null
// when it could not read it), the comment names no lesson and no check.
const NAMING_LEVELS = new Set(['OPEN', 'FILTERED']);

// The gate's message without the lesson's title: the component the knowledge
// changed for and its version change (components are fields of the work item
// itself), the stamp, and what to do. It opens with the same words as the
// gate's message, which the Jira Automation template matches
// (docs/automation/lessonlock-approval-expired.json).
const sealedOpening = (evaluation) => {
  const knowledge = evaluation.lessons.find((lesson) => lesson.novelty?.code === CODES.KNOWLEDGE_CHANGED);
  const component = knowledge?.novelty.component ?? null;
  const before = component === null ? undefined : evaluation.clearance.stampedVersions?.[component];
  const now = component === null ? undefined : evaluation.versions?.[component];
  const change = Number.isInteger(before) && Number.isInteger(now) ? `${component} v${before} → v${now}, ` : '';
  return `Lessonlock: ${CODES.KNOWLEDGE_CHANGED}. The approval of ${evaluation.key} expired: a new lesson was confirmed` +
    `${component === null ? '' : ` for ${component}`} after it (${change}stamp ${evaluation.clearance.stampHash}). ` +
    'Complete its checks in the Lessonlock panel and ask for a new review.';
};

const sealedComment = (evaluation, level) => ({
  type: 'doc',
  version: 1,
  content: [
    paragraph(text(sealedOpening(evaluation))),
    approvalParagraph(evaluation),
    paragraph(text(level === 'SEALED'
      ? 'At the SEALED privacy level this comment names no lesson and no check; the Lessonlock panel on this work item ' +
        'shows them. The level is the strictest of this work item\'s project and the projects of the incidents its ' +
        'lessons came from.'
      : 'Lessonlock could not read the privacy level for this work item, so this comment names no lesson and no check, ' +
        'as at SEALED; the Lessonlock panel on this work item shows them.')),
    paragraph(text(
      'Where the workflow has the Lessonlock gate, the release transition stays blocked until the new checks pass and ' +
      'someone approves the work item again: there, Lessonlock checks every transition live; this comment is only a notice.',
      [{ type: 'em' }],
    )),
  ],
});

// The comment, in Atlassian Document Format. It says what the validator would
// say, then lists the lessons new since the approval with their checks. It
// names no incident and no person: everyone who can see the work item already
// sees the same lessons in the Lessonlock panel. level: the privacy level of
// an answer about the work item (answerlevel.js); at any level but OPEN and
// FILTERED it names no lesson and no check either (sealedComment).
export const noticeComment = (evaluation, level) => {
  if (!NAMING_LEVELS.has(level)) return sealedComment(evaluation, level);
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
      approvalParagraph(evaluation),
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
