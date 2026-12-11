// The gate decision. One pure function serves the workflow validator, the
// issue panel and the Rovo action, so all three always say the same thing.
// The rules and their order are documented in docs/design/core-loop.md.
import { createHash } from 'node:crypto';
import { FIELD_STATES, fieldState, isEmptyValue } from './fieldrule.js';
import { evaluateLinkRule } from './linkrule.js';
import { intersects } from './components.js';
import { truncate } from './extract.js';
import { SUBTASK_NOTE } from './subtask.js';
import { CODES, OVERRIDABLE } from './codes.js';

// The reason codes and the blocks an override covers live in core/codes.js,
// which imports nothing, so the panel can use them; exported here as before.
export { CODES, OVERRIDABLE };

// What counts as an empty field, and a field the work item does not have:
// core/fieldrule.js, in one place.
export { isEmptyValue };

// The keys each kind of rule may carry, as the app writes them (core/input.js
// parseCheck, core/fieldrule.js resolveFieldRules, core/linkrule.js). A rule
// with any other key, an operator or a negation say, is one this version does
// not understand: read as the plain rule it would pass where it should not
// ({ label, negate: true } on a work item that has the label).
const RULE_KEYS = Object.freeze({
  label: new Set(['type', 'label']),
  field: new Set(['type', 'fieldId', 'name', 'fieldType']),
  link: new Set(['type', 'linkTypeId', 'linkTypeName', 'direction', 'linkLabel', 'targetTypeId', 'targetTypeName']),
});
const understood = (rule) => Object.hasOwn(RULE_KEYS, rule?.type) && Object.keys(rule).every((key) => RULE_KEYS[rule.type].has(key));

// Field rules read the work item as it is now. An unknown rule fails, so a
// rule this version does not understand blocks instead of passing silently.
const evaluateRule = (rule, item) => {
  if (!understood(rule)) return { passed: false, reason: 'UNKNOWN_RULE' };
  // A label rule names a label; one with an empty label is not understood. Only
  // text entries of the work item's labels are labels: a null or a number
  // there is not the label "null" or "7" (TD-LL-028, 2026-12-11).
  if (rule.type === 'label' && typeof rule.label === 'string') {
    if (rule.label.trim() === '') return { passed: false, reason: 'UNKNOWN_RULE' };
    const wanted = rule.label.toLowerCase();
    const labels = Array.isArray(item.labels) ? item.labels : [];
    const passed = labels.some((label) => typeof label === 'string' && label.toLowerCase() === wanted);
    return { passed, reason: passed ? null : 'LABEL_MISSING' };
  }
  if (rule.type === 'field' && typeof rule.fieldId === 'string') {
    const state = fieldState({ fields: item.fields, fieldId: rule.fieldId, available: item.availableFields ?? null, edited: item.transitionFields ?? null });
    if (state === FIELD_STATES.FILLED) return { passed: true, reason: null };
    return { passed: false, reason: state === FIELD_STATES.UNAVAILABLE ? 'FIELD_UNAVAILABLE' : 'FIELD_EMPTY' };
  }
  // A link of the given type to a work item of the given type (core/linkrule.js).
  if (rule.type === 'link') return evaluateLinkRule(rule, item.fields?.issuelinks);
  return { passed: false, reason: 'UNKNOWN_RULE' };
};

const evaluateCheck = (check, item, attestationByCheck) => {
  if (check.kind === 'ATTESTATION') {
    const attestation = attestationByCheck.get(check.id) ?? null;
    return { ...check, passed: Boolean(attestation), reason: attestation ? null : 'NOT_ATTESTED', attestation };
  }
  if (check.kind === 'FIELD_RULE') {
    return { ...check, ...evaluateRule(check.rule, item), attestation: null };
  }
  return { ...check, passed: false, reason: 'UNKNOWN_KIND', attestation: null };
};

// Lessons that apply to a work item: confirmed, sharing a component with it,
// and not learned from this very item — the incident a lesson came from is not
// a change to be checked against it.
export const applicableLessons = (lessons, components, itemId = null) =>
  (lessons ?? []).filter((lesson) =>
    lesson.state === 'CONFIRMED' &&
    intersects(lesson.components ?? [], components) &&
    !(itemId && lesson.source?.issueId === itemId));

const short = (text) => truncate(String(text ?? ''), 80);

// The stamp hash: a short fingerprint of an approval that the panel, the
// expiry comment, the gate message and the AI answers all quote, so anyone can
// match what they read to the stored approval. SHA-256 of the canonical JSON
// of the stamp (object keys sorted at every level, arrays in stored order, no
// whitespace), first STAMP_HASH_LENGTH hex digits. Nothing is stored for it:
// it is recomputed from stamp_json, so it needs no migration.
export const STAMP_HASH_LENGTH = 12;

const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

export const canonicalStamp = (stamp) => canonical(stamp ?? null);

export const stampHash = (stamp) => createHash('sha256').update(canonicalStamp(stamp)).digest('hex').slice(0, STAMP_HASH_LENGTH);

const versionChange = (component, stamp, versions) => {
  const before = stamp?.components?.[component];
  const now = versions?.[component];
  const change = Number.isInteger(before) && Number.isInteger(now) ? `${component} v${before} → v${now}, ` : '';
  return ` (${change}stamp ${stampHash(stamp)})`;
};

// What to do about the first open check. Only an attestation is done in the
// Lessonlock panel; a field rule is met on the work item itself, which the
// check reads live, so sending a person to the panel for it would send them
// to a place with no button for it.
const openCheckRemedy = (check) => {
  if (check.kind === 'FIELD_RULE' && check.rule?.type === 'label') return `Add the label "${short(check.rule.label)}" to the work item, then try again.`;
  if (check.kind === 'FIELD_RULE' && check.rule?.type === 'field') return `Fill in the field ${short(check.rule.name ?? check.rule.fieldId)} on the work item, then try again.`;
  if (check.kind === 'FIELD_RULE' && check.rule?.type === 'link') return 'Add the link to the work item, then try again.';
  return 'Complete it in the Lessonlock panel, then try again.';
};

// Builds the message Jira shows when the validator blocks, and the panel shows
// as the item's status. It starts with the reason code so that people can
// search for it and the Rovo agent can explain it.
const messageFor = (code, { key, lesson, check, component, stamp, versions, extra, overridden, expiresAt, skipped }) => {
  const more = extra > 0 ? ` (and ${extra} more)` : '';
  switch (code) {
    case CODES.NO_LESSONS:
      return `No Lessonlock lessons apply to ${key}${skipped ? `: ${SUBTASK_NOTE}` : ''}.`;
    case CODES.CLEARED:
      return `${key} is cleared: every check passes and the approval is current (stamp ${stampHash(stamp)}).`;
    case CODES.OVERRIDDEN:
      return `${key} passes once: a project admin overrode the block (${overridden}) for one transition, until ${expiresAt}.`;
    case CODES.KNOWLEDGE_CHANGED:
      return `Lessonlock: KNOWLEDGE_CHANGED. The approval of ${key} expired: the lesson "${short(lesson.title)}" was confirmed for ${component} after it${versionChange(component, stamp, versions)}. Complete its checks in the Lessonlock panel and ask for a new review.`;
    case CODES.SCOPE_CHANGED:
      return `Lessonlock: SCOPE_CHANGED. The approval of ${key} expired (stamp ${stampHash(stamp)}): component ${component} was added after it, and the lesson "${short(lesson.title)}" applies to it. Ask for a new review in the Lessonlock panel.`;
    case CODES.CHECKS_OPEN:
      // A required field the work item does not have cannot be filled in: the
      // message says so instead of sending people to an empty field.
      if (check.reason === 'FIELD_UNAVAILABLE') {
        return `Lessonlock: CHECKS_OPEN. "${short(check.title)}" from the lesson "${short(lesson.title)}" cannot be checked on ${key}${more}: the field ${short(check.rule?.name ?? check.rule?.fieldId)} is not available on this work item (not on its screens, or not in its project and type). An admin adds the field, or the lesson is replaced.`;
      }
      return `Lessonlock: CHECKS_OPEN. "${short(check.title)}" from the lesson "${short(lesson.title)}" is not done on ${key}${more}. ${openCheckRemedy(check)}`;
    case CODES.APPROVAL_MISSING:
      return `Lessonlock: APPROVAL_MISSING. Every check on ${key} passes, but nobody has approved it yet. A reviewer approves it in the Lessonlock panel.`;
    case CODES.EVIDENCE_CHANGED:
      return `Lessonlock: EVIDENCE_CHANGED. "${short(check.title)}" was attested again on ${key} after the approval (stamp ${stampHash(stamp)}). Ask for a new review in the Lessonlock panel.`;
    default:
      return `Lessonlock: ${code}.`;
  }
};

// Message for the fail-closed path, when the data cannot be read at all.
export const unverifiableMessage = (key) =>
  `Lessonlock: CHECKS_UNVERIFIABLE. The checks on ${key} could not be read, so the transition is blocked. Try again in a minute.`;

// Input:
//   item:         { id, key, components: [normalised names], labels: [...], fields: { id: value } }
//   lessons:      confirmed lessons that may apply: [{ id, title, state, components, checks: [{ id, kind, title, rule }] }]
//   attestations: active attestations on the item: [{ id, checkId, attestedAt }]
//   clearance:    the active clearance or null: { id, approvedAt, selfApproved, stamp }
//   versions:     current knowledge version per component of the item (for messages)
//   override:     a standing override of a block, or null: { id, expiresAt }
// Output: per-lesson check results, the clearance status and the gate decision.
// skipped: why no lesson may apply at all (core/subtask.js SUBTASK_SKIPPED), or
// null; the caller then passes no lessons.
export const evaluate = ({ item, lessons, attestations = [], clearance = null, versions = {}, override = null, skipped = null }) => {
  const components = item.components ?? [];
  const key = item.key ?? 'this work item';
  const attestationByCheck = new Map(attestations.map((attestation) => [attestation.checkId, attestation]));
  const stamp = clearance?.stamp ?? null;
  const stampedLessons = new Set(stamp?.lessons ?? []);
  const stampedComponents = new Set(Object.keys(stamp?.components ?? {}));
  const stampedAttestations = new Set(stamp?.attestations ?? []);

  const applicable = applicableLessons(skipped ? [] : lessons, components, item.id ?? null).map((lesson) => {
    const via = (lesson.components ?? []).filter((component) => components.includes(component));
    // A lesson the approval did not cover is "new". It is new knowledge when it
    // applies through a component the reviewer already saw, and a scope change
    // when it applies only through components added after the approval.
    let novelty = null;
    if (clearance && !stampedLessons.has(lesson.id)) {
      const known = via.filter((component) => stampedComponents.has(component));
      novelty = known.length
        ? { code: CODES.KNOWLEDGE_CHANGED, component: known[0] }
        : { code: CODES.SCOPE_CHANGED, component: via[0] };
    }
    const checks = (lesson.checks ?? []).map((check) => evaluateCheck(check, item, attestationByCheck));
    return { id: lesson.id, title: lesson.title, components: lesson.components, via, novelty, checks };
  });

  const failing = applicable.flatMap((lesson) =>
    lesson.checks.filter((check) => !check.passed).map((check) => ({ lesson, check })));
  const reattested = applicable.flatMap((lesson) =>
    lesson.checks
      .filter((check) => check.attestation && !stampedAttestations.has(check.attestation.id))
      .map((check) => ({ lesson, check })));
  const knowledge = applicable.find((lesson) => lesson.novelty?.code === CODES.KNOWLEDGE_CHANGED);
  const scope = applicable.find((lesson) => lesson.novelty?.code === CODES.SCOPE_CHANGED);

  // Clearance status, independent of the checks: is the approval still about
  // what is known and attested now?
  let clearanceStatus = { status: 'NONE', reason: null };
  if (clearance) {
    if (knowledge) clearanceStatus = { status: 'EXPIRED', reason: CODES.KNOWLEDGE_CHANGED };
    else if (scope) clearanceStatus = { status: 'EXPIRED', reason: CODES.SCOPE_CHANGED };
    else if (reattested.length) clearanceStatus = { status: 'EXPIRED', reason: CODES.EVIDENCE_CHANGED };
    else clearanceStatus = { status: 'VALID', reason: null };
  }

  // A lesson that applies only through components set on the transition
  // screen (core/fieldrule.js applyTransition): the message says so, since the
  // work item does not show those components yet.
  const screenNote = (lesson) => {
    const stored = item.storedComponents;
    if (!lesson?.via?.length || !Array.isArray(stored) || lesson.via.some((component) => stored.includes(component))) return '';
    return ` The lesson applies through ${lesson.via.join(', ')}, set on the transition screen.`;
  };

  const decide = (code, details = {}) => ({
    pass: code === CODES.NO_LESSONS || code === CODES.CLEARED,
    code,
    lesson: details.lesson ? { id: details.lesson.id, title: details.lesson.title } : null,
    message: messageFor(code, { key, stamp, versions, ...details }) + screenNote(details.lesson),
  });

  let gate;
  if (!applicable.length) {
    gate = decide(CODES.NO_LESSONS, { skipped });
  } else if (knowledge) {
    gate = decide(CODES.KNOWLEDGE_CHANGED, { lesson: knowledge, component: knowledge.novelty.component });
  } else if (scope) {
    gate = decide(CODES.SCOPE_CHANGED, { lesson: scope, component: scope.novelty.component });
  } else if (failing.length) {
    gate = decide(CODES.CHECKS_OPEN, { ...failing[0], extra: failing.length - 1 });
  } else if (!clearance) {
    gate = decide(CODES.APPROVAL_MISSING);
  } else if (reattested.length) {
    gate = decide(CODES.EVIDENCE_CHANGED, reattested[0]);
  } else {
    gate = decide(CODES.CLEARED);
  }
  // A standing override (core/override.js standingOverride) lets one
  // transition through a block it may override; the block it overrides stays
  // on record as `overridden`. Checks, approval and stamp are unchanged.
  if (!gate.pass && override && OVERRIDABLE.has(gate.code)) {
    gate = {
      pass: true,
      code: CODES.OVERRIDDEN,
      lesson: null,
      overridden: gate.code,
      message: messageFor(CODES.OVERRIDDEN, { key, overridden: gate.code, expiresAt: override.expiresAt }),
    };
  }

  return {
    key,
    components,
    versions,
    lessons: applicable,
    openChecks: failing.length,
    clearance: clearance
      ? {
        id: clearance.id,
        approvedAt: clearance.approvedAt,
        selfApproved: Boolean(clearance.selfApproved),
        stampHash: stampHash(clearance.stamp),
        stampedVersions: stamp?.components && typeof stamp.components === 'object' ? { ...stamp.components } : {},
        ...clearanceStatus,
      }
      : clearanceStatus,
    gate,
    override: gate.code === CODES.OVERRIDDEN ? { id: override.id, expiresAt: override.expiresAt } : null,
    skipped,
  };
};

// Whether a reviewer may approve now. The reviewer must not be the assignee
// unless an admin allows self-approval; an unassigned item can be approved by
// anyone with access.
export const approvalDecision = ({ evaluation, reviewer, assignee, allowSelfApproval }) => {
  if (!evaluation.lessons.length) return { ok: false, code: 'NOTHING_TO_APPROVE' };
  if (evaluation.clearance.status === 'VALID') return { ok: false, code: 'ALREADY_CLEARED' };
  if (evaluation.openChecks > 0) return { ok: false, code: CODES.CHECKS_OPEN };
  const selfApproved = Boolean(assignee) && reviewer === assignee;
  if (selfApproved && !allowSelfApproval) return { ok: false, code: 'SELF_APPROVAL_NOT_ALLOWED' };
  return { ok: true, code: null, selfApproved };
};

// Whether a person may revoke the approval of a work item (owner, 2026-11-22):
// whoever may approve it, so the assignee does not revoke the approval of
// their own work item unless an admin allows self-approval, as they do not
// approve it. Revoking needs no applicable lesson and no open check.
export const revokeDecision = ({ reviewer, assignee, allowSelfApproval }) => {
  if (Boolean(assignee) && reviewer === assignee && !allowSelfApproval) return { ok: false, code: 'SELF_APPROVAL_NOT_ALLOWED' };
  return { ok: true, code: null };
};

// Whether a person may confirm a proposed lesson (decision D1, 2026-11-08):
// like an assignee and their own work item, the person who proposed a lesson
// does not confirm it — whoever pressed Propose, Write a lesson or Propose
// replacement, or asked the Rovo agent to draft it — unless an admin allows it
// (the same switch as self-approval, for single-user sites). A proposal with
// no known proposer (drafted through an MCP client, whose calls name no user,
// or of an account closed since) may be confirmed by anyone who may edit the
// incident. Rejecting one's own proposal is always allowed: it is a withdrawal.
export const confirmationDecision = ({ proposer, confirmer, allowSelfApproval }) => {
  const selfConfirmed = Boolean(proposer) && proposer === confirmer;
  if (selfConfirmed && !allowSelfApproval) return { ok: false, code: 'SELF_CONFIRMATION_NOT_ALLOWED' };
  return { ok: true, code: null, selfConfirmed };
};

// What the approval covers: every component of the item with its knowledge
// version, the lessons that applied and the attestations that satisfied them.
export const buildStamp = (evaluation) => ({
  components: Object.fromEntries(evaluation.components.map((component) => [component, evaluation.versions?.[component] ?? 0])),
  lessons: evaluation.lessons.map((lesson) => lesson.id),
  attestations: evaluation.lessons.flatMap((lesson) =>
    lesson.checks.filter((check) => check.attestation).map((check) => check.attestation.id)),
});
