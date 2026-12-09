// The gate's status at a glance: the issue panel's banner title, and the short
// status in the right-hand column of the work item (jira:issueContext). Both
// come from the one evaluation the workflow gate and the panel use
// (service.js evaluateItem), so the column cannot say something the gate
// would not. Pure, and bundle-safe: the panel and the context view import it,
// and so do the resolver and the dynamic status behind them.

import { CODES } from './codes.js';
import { SUBTASK_SKIPPED } from './subtask.js';

// The event the issue panel emits after each of its own actions, so the
// column on the same page reloads (Forge bridge events reach the app's other
// modules on the page).
export const PANEL_CHANGED = 'lessonlock:panel-changed';

// The banner title of the issue panel for each reason code; the column shows
// the same title under its lozenge.
export const GATE_TITLES = Object.freeze({
  CLEARED: 'Ready: every check passes and the approval is current',
  NO_LESSONS: 'No lessons apply to this work item',
  CHECKS_OPEN: 'Blocked: checks are open',
  APPROVAL_MISSING: 'Blocked: waiting for approval',
  KNOWLEDGE_CHANGED: 'Blocked: the approval expired — the team learned something new',
  SCOPE_CHANGED: 'Blocked: the approval expired — the components changed',
  EVIDENCE_CHANGED: 'Blocked: the approval expired — evidence changed',
  CHECKS_UNVERIFIABLE: 'Blocked: the checks could not be read',
  OVERRIDDEN: 'Passes once: a project admin overrode the block',
});

// The lozenge of a reason code, as the panel colours it: green lets the
// transition through, red blocks it, and an override is neither.
export const gateAppearance = (code, pass) => {
  if (code === CODES.OVERRIDDEN) return 'moved';
  if (code === CODES.NO_LESSONS) return 'default';
  return pass ? 'success' : 'removed';
};

// Where the details are. The panel may not be on the work item yet (Jira
// shows an app's panel only where someone put it), so the hint says how to
// put it there, in the words of the README.
export const PANEL_HINT = 'Checks, evidence and approval are in the Lessonlock panel on this work item. Not there yet? View app actions (under the title) → Lessonlock.';

export const NO_LESSONS_LINE = Object.freeze({
  NO_COMPONENT: 'Lessons apply through components, and this work item has none.',
  SUBTASK: 'On this site the gate does not apply to sub-tasks.',
  NONE: 'No confirmed lesson names a component of this work item, so the gate lets it pass. This is not an approval.',
});

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

// What the column says about the checks: how many lessons apply and how many
// of their checks are still open. Counts only, never a lesson's name.
export const checksLine = (evaluation) => {
  const lessons = evaluation.lessons ?? [];
  const total = lessons.reduce((sum, lesson) => sum + (lesson.checks?.length ?? 0), 0);
  const open = Number(evaluation.openChecks) || 0;
  const applying = `${plural(lessons.length, 'lesson')} ${lessons.length === 1 ? 'applies' : 'apply'}`;
  if (!total) return `${applying}, with no checks.`;
  if (!open) return `${applying}; all ${plural(total, 'check')} done.`;
  return `${applying}; ${open} of ${plural(total, 'check')} open.`;
};

// What the column says about the approval, with its stamp hash when there is
// one: the hash names nothing, and the gate message, the expiry comment and
// the audit log quote the same one.
export const approvalLine = (clearance) => {
  if (!clearance || clearance.status === 'NONE' || !clearance.status) return 'Not approved yet.';
  const stamp = clearance.stampHash ? ` · stamp ${clearance.stampHash}` : '';
  if (clearance.status === 'VALID') return `Approved${stamp}.`;
  return `Approval expired${stamp}; it stays in the history.`;
};

// The expanded view in the right-hand column. Input: the evaluation as
// service.js evaluateItem returns it, and two facts the panel shows as
// notices too: whether the gate ever ran in this project (gateSeenAt, null:
// never; undefined: not asked) and whether the app can read the work item
// (appCanRead, false: it cannot, so the gate blocks it). Returns
// { code, appearance, title, lines, hint }: on a work item no lesson applies
// to, one neutral line and no lozenge.
export const contextStatus = ({ evaluation, components = [], gateSeenAt, appCanRead } = {}) => {
  const gate = evaluation?.gate ?? {};
  const code = gate.code ?? CODES.CHECKS_UNVERIFIABLE;
  if (code === CODES.NO_LESSONS) {
    const why = evaluation?.skipped === SUBTASK_SKIPPED ? 'SUBTASK' : components.length ? 'NONE' : 'NO_COMPONENT';
    return { code, appearance: null, title: GATE_TITLES.NO_LESSONS, lines: [NO_LESSONS_LINE[why]], hint: null };
  }
  const lines = [];
  if (code === CODES.OVERRIDDEN && gate.overridden) lines.push(`Overridden block: ${gate.overridden}. Nothing is approved.`);
  lines.push(checksLine(evaluation), approvalLine(evaluation.clearance));
  if (appCanRead === false) lines.push('Lessonlock cannot see this work item as an app, so the gate blocks its transitions.');
  if (gateSeenAt === null) lines.push('The gate has not run in this project yet: until the workflow has it, these checks are advice.');
  return { code, appearance: gateAppearance(code, gate.pass), title: GATE_TITLES[code] ?? code, lines, hint: PANEL_HINT };
};

// The word beside the collapsed panel's title (the module's dynamic
// properties). Not the reason code: in a column of about 370 px the longest
// codes (KNOWLEDGE_CHANGED, CHECKS_UNVERIFIABLE) cut the title to "Lessonlo"
// (seen on development 2026-12-09). One word says what the gate does with the
// work item now, and an expired approval keeps its own word, since that is
// what Lessonlock adds; the code is one click away, in the expanded view and
// the panel. No word where no lesson applies, so the column stays quiet on
// most work items and nothing there is taken for an approval.
export const GLANCE = Object.freeze({
  CLEARED: 'Ready',
  CHECKS_OPEN: 'Blocked',
  APPROVAL_MISSING: 'Blocked',
  // The gate blocks a work item whose checks it cannot read (fail closed).
  CHECKS_UNVERIFIABLE: 'Blocked',
  KNOWLEDGE_CHANGED: 'Expired',
  SCOPE_CHANGED: 'Expired',
  EVIDENCE_CHANGED: 'Expired',
  OVERRIDDEN: 'Passes once',
});

// A work item the app cannot read is CHECKS_UNVERIFIABLE, as the gate answers it.
export const dynamicStatus = (evaluation) => {
  if (!evaluation) return { status: lozenge(GLANCE.CHECKS_UNVERIFIABLE, 'removed') };
  const { code, pass } = evaluation.gate;
  if (code === CODES.NO_LESSONS) return {};
  return { status: lozenge(GLANCE[code] ?? GLANCE.CHECKS_UNVERIFIABLE, GLANCE[code] ? gateAppearance(code, pass) : 'removed') };
};

const lozenge = (label, type) => ({ type: 'lozenge', value: { label, type } });
