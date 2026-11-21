// Overriding a block (SCOPE stretch 8, 2026-11-09). A project admin lets one
// work item through its next transition despite the block, with a written
// reason: off by default (an admin turns it on in Settings), once (the gate
// uses it up when it lets the transition through), for 24 hours at most, and
// void as soon as the team confirms a lesson for one of the work item's
// components after it (the same rule that expires an approval). Outside it
// shows as its own reason code, OVERRIDDEN; the approval, the checks and the
// stamp do not change. Pure: no Forge imports.
import { CODES, OVERRIDABLE } from './codes.js';
import { hostileCharacters, InputError, LIMITS, visibleLength } from './input.js';

export const OVERRIDE_HOURS = 24;
export const MIN_REASON = 10;
export const MAX_REASON = LIMITS.evidence;

// Whether this person may override the block now. A project admin
// (Administer Projects on the work item's project) with the setting on; not
// on their own work item unless self-approval is allowed (decision O); only a
// block that may be overridden, and not twice.
export const overrideDecision = ({ enabled, isProjectAdmin, admin, assignee, allowSelfApproval, evaluation, standing }) => {
  if (!enabled) return { ok: false, code: 'OVERRIDE_DISABLED' };
  if (!isProjectAdmin) return { ok: false, code: 'NOT_PROJECT_ADMIN' };
  if (standing) return { ok: false, code: 'OVERRIDE_STANDING' };
  if (evaluation.gate.pass || !OVERRIDABLE.has(evaluation.gate.code)) return { ok: false, code: 'NOT_BLOCKED' };
  if (Boolean(assignee) && admin === assignee && !allowSelfApproval) return { ok: false, code: 'SELF_APPROVAL_NOT_ALLOWED' };
  return { ok: true, code: null };
};

// The reason as the admin typed it, ends trimmed; kept word for word.
export const parseOverrideReason = (value) => {
  const reason = typeof value === 'string' ? value.trim() : '';
  // As for every text typed into the panel (core/input.js): zero-width
  // characters do not count towards the minimum, and control or
  // text-direction characters are refused, since the reason is posted as a
  // comment and kept in the audit log as typed.
  if (visibleLength(reason) < MIN_REASON) {
    throw new InputError('INVALID_INPUT', `Say why in at least ${MIN_REASON} characters: an override is on record with its reason.`);
  }
  if (reason.length > MAX_REASON) throw new InputError('INVALID_INPUT', `The reason has at most ${MAX_REASON} characters.`);
  if (hostileCharacters(reason)) {
    throw new InputError('INVALID_INPUT', 'The reason contains control or text-direction characters, which cannot be shown.');
  }
  return reason;
};

// The override that still stands, or null with why not: used, revoked,
// expired, or stale (a component of the work item gained a lesson after it,
// by knowledge version; a component added since counts when it has any).
export const standingOverride = (override, versions, now) => {
  if (!override) return { override: null, reason: null };
  if (override.consumedAt) return { override: null, reason: 'USED' };
  if (override.revokedAt) return { override: null, reason: 'REVOKED' };
  if (!(Date.parse(override.expiresAt) > now)) return { override: null, reason: 'EXPIRED' };
  const granted = override.versions ?? {};
  // A recorded version that is not a whole number counts as 0, as a recorded
  // set that is not an object does: any lesson since then voids the override
  // (fails closed; comparing with NaN would let it stand).
  const recorded = (component) => (Number.isInteger(granted[component]) ? granted[component] : 0);
  const grew = Object.entries(versions ?? {}).some(([component, version]) => Number(version) > recorded(component));
  if (grew) return { override: null, reason: 'KNOWLEDGE_CHANGED' };
  return { override, reason: null };
};

// The admin's comment on the work item, in Atlassian Document Format.
export const overrideComment = (reason, expiresAt) => ({
  type: 'doc',
  version: 1,
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Lessonlock block overridden for one transition: ', marks: [{ type: 'strong' }] }, { type: 'text', text: reason }] },
    {
      type: 'paragraph',
      content: [{ type: 'text', text: `The override is used up by the next transition through the gate and lapses at ${expiresAt}; the checks and the approval stay as they are.` }],
    },
  ],
});

export const isOverridden = (evaluation) => evaluation?.gate?.code === CODES.OVERRIDDEN;
