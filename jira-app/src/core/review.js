// Sending a work item back from review (SCOPE stretch 7, 2026-11-09). A
// reviewer who would rather not approve a change says why; the reason is kept
// with the work item, shown in its panel until it is approved again, posted
// as the reviewer's own comment, and, unless the reviewer unticks it,
// proposed as a lesson: the reason becomes a PROPOSED lesson of this work
// item for its components, which another person confirms. The gate does not
// change: the work item stays where it was (no approval). Pure: no Forge
// imports.
import { clip } from './extract.js';
import { hostileCharacters, InputError, LIMITS, visibleLength } from './input.js';

export const MIN_REASON = 10;
export const MAX_REASON = LIMITS.statement;
const MAX_TITLE = 120;

// Who may send a work item back: whoever may approve it. Lessons must apply
// (else there is no review); a current approval is revoked first; open checks
// do not stop it (a reviewer may send back unfinished work); the assignee
// does not review their own work item unless an admin allows it.
export const sendBackDecision = ({ evaluation, reviewer, assignee, allowSelfApproval }) => {
  if (!evaluation.lessons.length) return { ok: false, code: 'NOTHING_TO_APPROVE' };
  if (evaluation.clearance.status === 'VALID') return { ok: false, code: 'SEND_BACK_APPROVED' };
  if (Boolean(assignee) && reviewer === assignee && !allowSelfApproval) return { ok: false, code: 'SELF_APPROVAL_NOT_ALLOWED' };
  return { ok: true, code: null };
};

// The reason as the reviewer typed it, ends trimmed; it is kept word for
// word (the lesson's quote, the comment, the audit entry).
export const parseReason = (value) => {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (visibleLength(reason) < MIN_REASON) {
    throw new InputError('INVALID_INPUT', `Say why in at least ${MIN_REASON} characters: the reason is what the team learns from.`);
  }
  if (reason.length > MAX_REASON) throw new InputError('INVALID_INPUT', `The reason has at most ${MAX_REASON} characters.`);
  if (hostileCharacters(reason)) throw new InputError('INVALID_INPUT', 'The reason contains control or text-direction characters, which cannot be shown.');
  return reason;
};

// The proposed lesson: the reason as its statement and its quote, a title cut
// short, the checks suggested from the text as for a lesson typed by hand.
export const reviewProposal = (reason, suggestChecks) => ({
  title: clip(reason, MAX_TITLE),
  statement: reason,
  excerpt: reason,
  checks: suggestChecks(reason),
});

// The same reason proposed on the same work item is one lesson.
export const reviewDedupeText = (reason) => `review:${reason}`;

// Whether the latest send-back still stands: only until the work item is
// approved again (any approval made after it, current or not).
export const standingSendBack = (sendBack, lastApprovedAt) => {
  if (!sendBack) return null;
  if (!lastApprovedAt) return sendBack;
  return Date.parse(sendBack.sentAt) > Date.parse(lastApprovedAt) ? sendBack : null;
};

// The reviewer's comment on the work item, in Atlassian Document Format.
export const sendBackComment = (reason) => ({
  type: 'doc',
  version: 1,
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Sent back in Lessonlock: ', marks: [{ type: 'strong' }] }, { type: 'text', text: reason }] },
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'The work item can be approved again once this is addressed; the Lessonlock panel has the details.' }],
    },
  ],
});
