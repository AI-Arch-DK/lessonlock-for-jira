import Resolver from '@forge/resolver';
import { adfToBlocks } from '../core/adf.js';
import { intersects } from '../core/components.js';
import { approvalDecision, buildStamp, stampHash } from '../core/evaluate.js';
import { extractLessons, suggestChecks, truncate } from '../core/extract.js';
import { parseEvidence, parseLessonEdit, parseStatement } from '../core/input.js';
import { queueExpiryNotices } from '../expiry';
import { readItem, userCanEdit } from '../jira';
import { ensureSchema } from '../lifecycle';
import { logEvent } from '../log';
import { evaluateItem } from '../service';
import { audit } from '../store/audit';
import { approve, attest, endClearance, withdrawAttestation } from '../store/items';
import { createProposal, getLesson, knowledgeVersions, lessonsFromSource, transitionLesson, updateProposal } from '../store/lessons';
import { getSettings } from '../store/settings';
import { defineOn, UserError } from './common';

// Resolvers behind the issue panel. The work item comes from the server-side
// context, never from the browser; the account ID too. Every write checks that
// the user may edit the work item, and every change is written to the audit
// log. Errors meant for the user carry a code and a message; anything else is
// logged (without account IDs) and reported as INTERNAL.

const resolver = new Resolver();
const define = defineOn(resolver);

const issueOf = (context) => {
  const issue = context?.extension?.issue;
  if (!issue?.id && !issue?.key) throw new UserError('NOT_VISIBLE');
  return { id: issue.id ? String(issue.id) : null, key: issue.key };
};

const requireEdit = async (issueId) => {
  if (!(await userCanEdit(issueId))) throw new UserError('NOT_ALLOWED');
};

// What the panel shows for a lesson proposed from (or written on) this item.
const lessonView = (lesson) => ({
  id: lesson.id,
  state: lesson.state,
  title: lesson.title,
  statement: lesson.statement,
  rationale: lesson.rationale,
  extractor: lesson.extractor,
  source: lesson.source,
  components: lesson.components,
  checks: lesson.checks,
  proposedBy: lesson.proposedBy,
  proposedAt: lesson.proposedAt,
  confirmedBy: lesson.confirmedBy,
  confirmedAt: lesson.confirmedAt,
  retiredAt: lesson.retiredAt,
  rejectedAt: lesson.rejectedAt,
});

define('getPanel', async ({ context, accountId }) => {
  const issue = issueOf(context);
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const result = await evaluateItem(issue.id ?? issue.key, { as: 'user' });
  if (!result) throw new UserError('NOT_VISIBLE');
  const [sourced, settings] = await Promise.all([lessonsFromSource(result.item.id), getSettings()]);
  // Lessons learned from this very item never apply to it (core-loop rule 4).
  // The panel explains that instead of saying that no lesson names its components.
  const ownLessons = sourced.filter((lesson) => lesson.state === 'CONFIRMED' && intersects(lesson.components, result.item.components)).length;
  return {
    item: {
      id: result.item.id,
      key: result.item.key,
      components: result.item.components,
      ownLessons,
      looksLikeIncident: result.item.looksLikeIncident,
      hasAssignee: Boolean(result.item.assignee),
      viewerIsAssignee: Boolean(result.item.assignee) && result.item.assignee === accountId,
    },
    evaluation: result.evaluation,
    reviewer: result.clearance?.reviewer ?? null,
    sourced: sourced.map(lessonView),
    settings,
  };
});

// Runs the rule-based extractor on the description and stores what it finds
// as PROPOSED lessons. Nothing becomes a check until a person confirms it.
define('proposeLessons', async ({ context, accountId }) => {
  const issue = issueOf(context);
  const item = await readItem(issue.id ?? issue.key, { as: 'user', extraFields: ['description'] });
  if (!item) throw new UserError('NOT_VISIBLE');
  await requireEdit(item.id);
  const extraction = extractLessons(adfToBlocks(item.fields.description));
  let created = 0;
  let duplicates = 0;
  for (const proposal of extraction.proposals) {
    const outcome = await createProposal({
      proposal,
      source: { issueId: item.id, issueKey: item.key, projectId: item.projectId, field: 'description' },
      rationale: extraction.rationale,
      extractor: extraction.extractor,
      components: item.components,
      accountId,
    });
    if (outcome.created) {
      created += 1;
      await audit({ actor: accountId, action: 'LESSON_PROPOSED', issueId: item.id, lessonId: outcome.id, detail: { extractor: extraction.extractor } });
    } else {
      duplicates += 1;
    }
  }
  logEvent('lessons-proposed', { issue: item.key, found: extraction.proposals.length, created, duplicates });
  return {
    found: extraction.proposals.length,
    created,
    duplicates,
    truncated: extraction.truncated,
    sections: extraction.sections,
    componentsMissing: item.components.length === 0,
  };
});

// A lesson typed by hand on this work item.
define('addLesson', async ({ payload, context, accountId }) => {
  const issue = issueOf(context);
  const item = await readItem(issue.id ?? issue.key, { as: 'user' });
  if (!item) throw new UserError('NOT_VISIBLE');
  await requireEdit(item.id);
  const statement = parseStatement(payload.statement);
  const proposal = { title: truncate(statement, 120), statement, excerpt: statement, checks: suggestChecks(statement) };
  const outcome = await createProposal({
    proposal,
    source: { issueId: item.id, issueKey: item.key, projectId: item.projectId, field: 'manual' },
    extractor: 'manual',
    components: item.components,
    accountId,
  });
  if (!outcome.created) throw new UserError('DUPLICATE', 'This lesson was already written on this work item.');
  await audit({ actor: accountId, action: 'LESSON_PROPOSED', issueId: item.id, lessonId: outcome.id, detail: { extractor: 'manual' } });
  return { id: outcome.id };
});

// Loads a lesson and checks that the user may edit its source work item:
// whoever may edit the incident may decide about its lessons.
const lessonForEdit = async (lessonId, context) => {
  const lesson = typeof lessonId === 'string' ? await getLesson(lessonId) : null;
  if (!lesson) throw new UserError('LESSON_NOT_FOUND');
  const sourceId = lesson.source?.issueId ?? issueOf(context).id;
  const visible = await readItem(sourceId, { as: 'user' });
  if (!visible) throw new UserError('NOT_VISIBLE');
  await requireEdit(sourceId);
  return lesson;
};

define('updateLesson', async ({ payload, context, accountId }) => {
  const lesson = await lessonForEdit(payload.lessonId, context);
  if (lesson.state !== 'PROPOSED') throw new UserError('NOT_EDITABLE');
  const edit = parseLessonEdit(payload);
  if (!(await updateProposal(lesson.id, edit))) throw new UserError('NOT_EDITABLE');
  await audit({ actor: accountId, action: 'LESSON_EDITED', issueId: lesson.source?.issueId, lessonId: lesson.id });
  return { id: lesson.id };
});

const DECISIONS = { confirm: 'LESSON_CONFIRMED', reject: 'LESSON_REJECTED', retire: 'LESSON_RETIRED' };

define('decideLesson', async ({ payload, context, accountId }) => {
  const action = DECISIONS[payload.action] ? payload.action : null;
  if (!action) throw new UserError('INVALID_INPUT', 'Unknown decision.');
  const lesson = await lessonForEdit(payload.lessonId, context);
  if (action === 'confirm' && !lesson.components.length) throw new UserError('NO_COMPONENTS');
  if (action === 'confirm' && !lesson.checks.length) throw new UserError('NO_CHECKS');
  if (!(await transitionLesson(lesson.id, action, accountId))) throw new UserError('STATE_CHANGED');
  // After a confirmation the knowledge version of each component has grown;
  // the audit entry records the new numbers, and the expiry notice job
  // comments on open work items whose approval this lesson expired.
  const versions = action === 'confirm' ? await knowledgeVersions(lesson.components) : undefined;
  await audit({ actor: accountId, action: DECISIONS[action], issueId: lesson.source?.issueId, lessonId: lesson.id, detail: { components: lesson.components, versions } });
  const noticeQueued = action === 'confirm' ? await queueExpiryNotices(lesson.id) : undefined;
  logEvent('lesson-decided', { action, components: lesson.components.length, noticeQueued });
  return { id: lesson.id, versions, noticeQueued };
});

// Finds an attestation check that applies to the work item right now, with
// the lesson it belongs to: the audit log names both.
const applicableCheck = (evaluation, checkId) => {
  for (const lesson of evaluation.lessons) {
    const check = lesson.checks.find((candidate) => candidate.id === checkId && candidate.kind === 'ATTESTATION');
    if (check) return { lesson, check };
  }
  throw new UserError('CHECK_NOT_APPLICABLE');
};

const evaluated = async (context) => {
  const issue = issueOf(context);
  const result = await evaluateItem(issue.id ?? issue.key, { as: 'user' });
  if (!result) throw new UserError('NOT_VISIBLE');
  await requireEdit(result.item.id);
  return result;
};

define('attest', async ({ payload, context, accountId }) => {
  const { item, evaluation } = await evaluated(context);
  const { lesson, check } = applicableCheck(evaluation, payload.checkId);
  const evidence = parseEvidence(payload.evidence);
  const outcome = await attest({ issueId: item.id, checkId: check.id, evidence, accountId });
  if (!outcome.ok) throw new UserError(outcome.code);
  await audit({
    actor: accountId,
    action: 'CHECK_ATTESTED',
    issueId: item.id,
    lessonId: lesson.id,
    detail: { checkId: check.id, check: check.title, lesson: lesson.title, evidence },
  });
  return { id: outcome.id };
});

define('withdraw', async ({ payload, context, accountId }) => {
  const { item, evaluation } = await evaluated(context);
  const { lesson, check } = applicableCheck(evaluation, payload.checkId);
  if (!(await withdrawAttestation({ issueId: item.id, checkId: check.id, accountId }))) throw new UserError('NOT_ATTESTED');
  await audit({
    actor: accountId,
    action: 'ATTESTATION_WITHDRAWN',
    issueId: item.id,
    lessonId: lesson.id,
    detail: { checkId: check.id, check: check.title, lesson: lesson.title },
  });
  return {};
});

define('approve', async ({ context, accountId }) => {
  const { item, evaluation } = await evaluated(context);
  const settings = await getSettings();
  const decision = approvalDecision({ evaluation, reviewer: accountId, assignee: item.assignee, allowSelfApproval: settings.allowSelfApproval });
  if (!decision.ok) throw new UserError(decision.code);
  const stamp = buildStamp(evaluation);
  const outcome = await approve({ issueId: item.id, reviewer: accountId, selfApproved: decision.selfApproved, stamp });
  if (!outcome.ok) throw new UserError(outcome.code);
  await audit({ actor: accountId, action: 'CLEARANCE_APPROVED', issueId: item.id, detail: { selfApproved: decision.selfApproved, stamp } });
  logEvent('clearance-approved', { issue: item.key, selfApproved: decision.selfApproved, lessons: stamp.lessons.length });
  return { id: outcome.id, stamp: stampHash(stamp), versions: stamp.components };
});

define('revoke', async ({ context, accountId }) => {
  const { item } = await evaluated(context);
  if (!(await endClearance({ issueId: item.id, reason: 'REVOKED', accountId }))) throw new UserError('NO_APPROVAL');
  await audit({ actor: accountId, action: 'CLEARANCE_REVOKED', issueId: item.id });
  return {};
});

export const handler = resolver.getDefinitions();
