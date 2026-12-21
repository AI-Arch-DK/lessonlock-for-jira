import Resolver from '@forge/resolver';
import { adfToBlocks } from '../core/adf.js';
import { intersects } from '../core/components.js';
import { pageView } from '../core/confluence.js';
import { contextStatus } from '../core/gatestatus.js';
import { approverWords, notApproverMessage, readApproverPermission, reviewPermission } from '../core/approver.js';
import { linkableElsewhere, readLessonScope, scopeProposals } from '../core/scope.js';
import { applicableLessons, approvalDecision, buildStamp, revokeDecision, stampHash } from '../core/evaluate.js';
import { CONFIRM_STALE_MESSAGE, confirmDecision, confirmView, lastEditOf, parseConfirmRevision, retireDecision } from '../core/lessondecision.js';
import { isIncident, readIncidentMarkers } from '../core/incident.js';
import { approvalToEnd, parseReason, reviewDedupeText, reviewProposal, sendBackComment, sendBackDecision, standingSendBack } from '../core/review.js';
import { overrideComment, overrideDecision, parseOverrideReason } from '../core/override.js';
import { extractLessons, suggestChecks, truncate } from '../core/extract.js';
import { describeFindings, parseEvidence, parseLessonEdit, parseQuote, parseRevision, parseStatement, scanFields, scanText, screenProposals } from '../core/input.js';
import { fieldOptions, resolveFieldRules } from '../core/fieldrule.js';
import { linkOptions, linkOptionValue, resolveLinkRules, targetTypeOptions } from '../core/linkrule.js';
import { findQuote, pendingByComponent, provenanceView, redactSource } from '../core/provenance.js';
import { queueExpiryNotices } from '../expiry';
import { ForgeLlmRefusal, forgeLlmPanelStatus, requestForgeLlmDraft } from '../forgellm';
import { accessRequestComment, askProject, parseRecipients } from '../core/appaccess.js';
import { addUserComment, appCanRead, listFields, listIssueTypes, listLinkTypes, projectAdminIds, readItem, userCanEdit, userHasPermission, userIsProjectAdmin, visibleIssueIds } from '../jira';
import { lastSightingIn, recordActivity } from '../store/sightings';
import { ensureSchema } from '../lifecycle';
import { logError, logEvent } from '../log';
import { evaluateItem } from '../service';
import { audit, auditBlocked, lessonEdits } from '../store/audit';
import { approve, attest, endClearance, endClearanceById, withdrawAttestation } from '../store/items';
import {
  addLessonSource,
  createProposal,
  declaredOf,
  getLesson,
  groundingOf,
  hasPendingReplacement,
  knowledgeVersions,
  lessonsConfirmedBy,
  lessonsFromSource,
  lessonSources,
  pagesOf,
  proposedLessonsFor,
  replacedLessonId,
  replacementLinks,
  revisionsOf,
  transitionLesson,
  updateProposal,
} from '../store/lessons';
import { addOverride, latestOverride, revokeOverride } from '../store/overrides';
import { addSendBack, lastApprovedAt, latestSendBack } from '../store/sendbacks';
import { approverPermissionStored, getSettings, incidentMarkersStored } from '../store/settings';
import { defineOn, UserError } from './common';
import { personalDetail, personalWords, refuseSecrets } from './lessoninput';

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

// The scan of what a person typed (decision J) is shared with the Confluence
// context menu (resolvers/lessoninput.js).

// Personal data in a stored lesson, shown on its card for whoever confirms
// it. Recomputed on every load, so nothing is stored for it.
const personalIn = (lesson) =>
  scanFields({ title: lesson.title, statement: lesson.statement, rationale: lesson.rationale, excerpt: lesson.source?.excerpt })
    .personal.map((hit) => hit.label);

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
  // Who confirmed is in the audit log; the panel shows only the proposer.
  confirmedAt: lesson.confirmedAt,
  retiredAt: lesson.retiredAt,
  rejectedAt: lesson.rejectedAt,
  personal: personalIn(lesson),
});

// The Confluence page a lesson was quoted from (decision R), named and linked
// on the viewer's site; nothing for a lesson whose source the viewer cannot
// see, since the page belongs to that incident's data.
const withPage = (view, pages, siteUrl) => {
  const page = pages.get(view.id);
  if (!page || view.source?.hidden) return view;
  return { ...view, page: pageView(page, siteUrl) };
};

// The panel greys Confirm out on a lesson the viewer proposed (D1).
const withMine = (view, accountId) => ({ ...view, mine: Boolean(view.proposedBy) && view.proposedBy === accountId });

// Provenance of every lesson the panel shows (decision J): the incidents that
// confirm it with their quotes, the lesson it replaces, its replacement. The
// source work items the viewer cannot see are checked once, as the user, for
// the provenance, the lessons this item confirms and the pending proposals
// (S2); their keys and texts are left out. others: lessons whose incident
// only needs that check (no provenance). Returns the provenance and the set
// of visible source IDs.
const provenanceOf = async (lessons, { itemId, proposed = [], others = [] }) => {
  const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  const ids = [...byId.keys()];
  const [sources, links] = await Promise.all([lessonSources(ids), replacementLinks(ids)]);
  const sourceIds = [
    ...lessons.map((lesson) => lesson.source?.issueId),
    ...[...sources.values()].flat().map((source) => source.issueId),
    ...proposed.map((row) => row.sourceId),
    ...others.map((lesson) => lesson.source?.issueId),
  ].filter((issueId) => issueId && String(issueId) !== String(itemId));
  const visible = await visibleIssueIds(sourceIds);
  visible.add(String(itemId));
  const provenance = Object.fromEntries(ids.map((id) => [
    id,
    provenanceView({ lesson: byId.get(id), sources: sources.get(id) ?? [], ...links.get(id), visible }),
  ]));
  return { provenance, visible };
};

const FORGE_LLM_HIDDEN = Object.freeze({ shown: false, available: false, text: null });

define('getPanel', async ({ context, accountId }) => {
  const issue = issueOf(context);
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const result = await evaluateItem(issue.id ?? issue.key, { as: 'user' });
  if (!result) throw new UserError('NOT_VISIBLE');
  // Whether it is an incident, by the admin's setting (TD-LL-012).
  const incident = isIncident(result.item, readIncidentMarkers(await incidentMarkersStored()).markers);
  // On a change (not an incident), proposals for its components that wait
  // for a person are a hint in the panel only: not checks, not in the gate,
  // its reason code or any AI answer (decision J, item 4).
  const [sourced, linked, settings, waiting, sendBack, approvedAt, appReads, gateSeenAt] = await Promise.all([
    lessonsFromSource(result.item.id),
    lessonsConfirmedBy(result.item.id),
    getSettings(),
    incident ? [] : proposedLessonsFor(result.item.components, result.item.id),
    // The latest send-back from review, shown until it is approved again.
    latestSendBack(result.item.id),
    lastApprovedAt(result.item.id),
    // Whether the gate, which reads as the app, can see this work item at all
    // (decision S1); the panel warns the editors when it cannot.
    appCanRead(result.item.id),
    // Whether the gate has ever run in this project (S7): when lessons apply
    // and it has not, the panel says that nothing blocks until the workflow
    // has the gate.
    lastSightingIn(result.item.projectKey),
  ]);
  // The "Draft with Forge LLM" button (core/forgellm.js), on incidents only:
  // hidden while the admin has it off, which costs no further read; a failure
  // to read its state hides it.
  const forgeLlm = incident && settings.forgeLlmEnabled === true
    ? await forgeLlmPanelStatus(result.item).catch((error) => {
      logError('forge-llm-status-error', error);
      return FORGE_LLM_HIDDEN;
    })
    : FORGE_LLM_HIDDEN;
  const viewerCanEdit = appReads === false ? await userCanEdit(result.item.id) : null;
  // Under the project scope (decision S2), only proposals from this project
  // could ever apply here, so only they are hinted at.
  const proposed = scopeProposals(waiting, { scope: readLessonScope(settings.lessonScope), projectId: result.item.projectId });
  // Under the project scope (S2), lessons learned in another project do not
  // apply here, yet an incident may confirm one with Link an existing lesson,
  // which makes it apply here too. Offered where the panel offers linking (on
  // incidents and on work items lessons were learned from), and only when the
  // viewer can see the incident it came from (core/scope.js linkableElsewhere).
  const applying = new Set(result.evaluation.lessons.map((lesson) => lesson.id));
  const elsewhere = incident || sourced.length
    ? applicableLessons(result.sitewide, result.item.components, result.item.id).filter((lesson) => !applying.has(lesson.id))
    : [];
  // Who may approve and send back (decision S3), asked only when lessons apply.
  const review = result.evaluation.lessons.length ? await reviewRule(result.item.id) : null;
  const proposals = sourced.filter((lesson) => lesson.state === 'PROPOSED').map((lesson) => lesson.id);
  const [{ provenance, visible }, grounding, declared, pages, revisions, edits] = await Promise.all([
    provenanceOf([...result.lessons, ...sourced, ...linked], { itemId: result.item.id, proposed, others: elsewhere }),
    // Whether the lessons an AI client drafted on this incident were found in
    // its text (A7): the person sees it before confirming.
    groundingOf(sourced.map((lesson) => lesson.id)),
    // The model and route an MCP client declared for its drafts (N1).
    declaredOf(sourced.map((lesson) => lesson.id)),
    // The Confluence pages lessons were quoted from (decision R).
    pagesOf([...sourced, ...linked].map((lesson) => lesson.id)),
    // The revision of each proposal, which an edit and a confirmation send
    // back (v030).
    revisionsOf(proposals),
    // Who edited each proposal last, so that the panel closes Confirm for
    // them (core/lessondecision.js). Only a hint: the confirmation reads it
    // again, so a failed read leaves Confirm open rather than the panel empty.
    lessonEdits(proposals).catch((error) => {
      logError('lesson-edits-unread', error);
      return null;
    }),
  ]);
  // The standing override, and whether this person may override the block
  // (asked of Jira only when overrides are on and there is a block). The same
  // permission retires a confirmed lesson of this incident (asked only when
  // the panel shows one).
  const overrideAllowed = settings.allowProjectAdminOverride === true;
  const blocked = !result.evaluation.gate.pass && result.evaluation.gate.code !== 'CHECKS_UNVERIFIABLE';
  const askOverride = overrideAllowed && (blocked || Boolean(result.override));
  const retirable = sourced.some((lesson) => lesson.state === 'CONFIRMED');
  const isProjectAdmin = askOverride || retirable ? await userIsProjectAdmin(result.item.id) : false;
  const viewerIsProjectAdmin = askOverride ? isProjectAdmin : false;
  // Lessons learned from this very item never apply to it (core-loop rule 4).
  // The panel explains that instead of saying that no lesson names its components.
  const ownLessons = sourced.filter((lesson) => lesson.state === 'CONFIRMED' && intersects(lesson.components, result.item.components)).length;
  return {
    item: {
      id: result.item.id,
      key: result.item.key,
      components: result.item.components,
      ownLessons,
      looksLikeIncident: incident,
      hasAssignee: Boolean(result.item.assignee),
      // new, indeterminate or done: the panel invites a postmortem only on a
      // closed incident (core/postmortem.js). Already in the read above, so
      // it costs no request of its own.
      statusCategory: result.item.statusCategory,
      viewerIsAssignee: Boolean(result.item.assignee) && result.item.assignee === accountId,
      // false: the app cannot see this work item, so the gate blocks it (S1).
      appCanRead: appReads,
      viewerCanEdit,
      // When the gate last ran in this project, or null: never (S7).
      projectKey: result.item.projectKey,
      gateSeenAt,
    },
    evaluation: withEvidenceFlags(result.evaluation),
    reviewer: result.clearance?.reviewer ?? null,
    sentBack: standingSendBack(sendBack, approvedAt),
    override: result.override
      ? {
        grantedBy: result.override.grantedBy,
        grantedAt: result.override.grantedAt,
        expiresAt: result.override.expiresAt,
        reason: result.override.reason,
        code: result.evaluation.gate.overridden ?? result.override.code,
      }
      : null,
    viewerIsProjectAdmin,
    // Whether this person may retire this incident's confirmed lessons.
    viewerMayRetire: retirable ? isProjectAdmin : false,
    review: review ? { allowed: review.allowed, restricted: review.permission !== null, rule: approverWords(review.permission) } : null,
    sourced: sourced.map((lesson) => ({
      ...withPage(withMine(lessonView(lesson), accountId), pages, context?.siteUrl),
      grounding: grounding.get(lesson.id) ?? null,
      declared: declared.get(lesson.id) ?? null,
      revision: revisions.get(lesson.id) ?? null,
      ...(lesson.state === 'PROPOSED' && edits
        ? confirmView({ lastEdit: lastEditOf(edits.get(lesson.id)), revision: revisions.get(lesson.id), viewer: accountId })
        : { editedLast: false, editedByOther: false, editUnrecorded: false }),
    })),
    linked: linked.map((lesson) => withPage(lessonView(redactSource(lesson, visible)), pages, context?.siteUrl)),
    pending: pendingByComponent(proposed, result.item.components, visible),
    // Lessons from another project this incident may confirm (S2).
    elsewhere: linkableElsewhere(elsewhere, { applying, visible }).map((lesson) => ({ id: lesson.id, title: lesson.title })),
    provenance,
    forgeLlm,
    // The panel needs only this setting; the rest is for the admin page (S2).
    settings: {
      allowSelfApproval: settings.allowSelfApproval === true,
      allowProjectAdminOverride: overrideAllowed,
      lessonScope: readLessonScope(settings.lessonScope),
    },
  };
});

// The gate's status in the right-hand column of the work item
// (jira:issueContext): the same evaluation as the panel, read as the person,
// and only what the column shows: the reason code, counts and the stamp hash.
// No lesson, check or person is named, so nothing reaches the column that the
// panel would not show the same person. The two facts the panel shows as
// notices are asked only when lessons apply.
define('getContextStatus', async ({ context }) => {
  const issue = issueOf(context);
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const result = await evaluateItem(issue.id ?? issue.key, { as: 'user' });
  if (!result) throw new UserError('NOT_VISIBLE');
  const applies = result.evaluation.lessons.length > 0;
  const [appReads, gateSeenAt] = applies
    ? await Promise.all([appCanRead(result.item.id), lastSightingIn(result.item.projectKey)])
    : [undefined, undefined];
  return {
    key: result.item.key,
    status: contextStatus({ evaluation: result.evaluation, components: result.item.components, gateSeenAt, appCanRead: appReads }),
  };
});

// The request for access when the app cannot see the work item (decision S1):
// a comment posted as the person who asks, to the project administrators
// (mentioned when the app can read the role), the Jira administrators or both.
// Needs permission to edit the work item, like every write from the panel; the
// comment itself is posted as the user, so Jira's own comment permission
// applies as well.
define('requestAppAccess', async ({ payload, context, accountId }) => {
  const issue = issueOf(context);
  const item = await readItem(issue.id ?? issue.key, { as: 'user' });
  if (!item) throw new UserError('NOT_VISIBLE');
  await requireEdit(item.id);
  const recipients = parseRecipients(payload?.to);
  if (!recipients) throw new UserError('INVALID_INPUT', 'Choose who the request goes to.');
  // Nothing to ask for when the app can see the work item after all.
  if ((await appCanRead(item.id)) !== false) throw new UserError('APP_CAN_READ');
  const projectAdmins = askProject(recipients) && item.projectId ? await projectAdminIds(item.projectId) : [];
  await addUserComment(item.id, accessRequestComment({ key: item.key, recipients, projectAdmins }));
  await audit({
    actor: accountId,
    action: 'APP_ACCESS_REQUESTED',
    issueId: item.id,
    detail: { key: item.key, to: recipients, mentioned: projectAdmins.length },
  });
  logEvent('app-access-requested', { issue: item.key, to: recipients, mentioned: projectAdmins.length });
  return { to: recipients, mentioned: projectAdmins.length };
});

// Runs the rule-based extractor on the description and stores what it finds
// as PROPOSED lessons. Nothing becomes a check until a person confirms it.
define('proposeLessons', async ({ context, accountId }) => {
  const issue = issueOf(context);
  const item = await readItem(issue.id ?? issue.key, { as: 'user', extraFields: ['description'] });
  if (!item) throw new UserError('NOT_VISIBLE');
  await requireEdit(item.id);
  const extraction = extractLessons(adfToBlocks(item.fields.description));
  // A proposal whose text holds a secret is not stored; a root cause that
  // holds one is stored as none.
  const screened = screenProposals({ proposals: extraction.proposals, rationale: extraction.rationale });
  if (screened.blocked || screened.rationaleBlocked) {
    await auditBlocked({
      actor: accountId,
      issueId: item.id,
      path: extraction.extractor,
      secrets: screened.secrets,
      count: screened.blocked,
      rationale: screened.rationaleBlocked,
    });
  }
  let created = 0;
  let duplicates = 0;
  const personal = new Map();
  for (const { proposal, personal: found } of screened.kept) {
    const outcome = await createProposal({
      proposal,
      source: { issueId: item.id, issueKey: item.key, projectId: item.projectId, field: 'description' },
      rationale: screened.rationale,
      extractor: extraction.extractor,
      components: item.components,
      accountId,
    });
    if (outcome.created) {
      created += 1;
      for (const hit of found) personal.set(hit.kind, hit);
      await audit({ actor: accountId, action: 'LESSON_PROPOSED', issueId: item.id, lessonId: outcome.id, detail: { extractor: extraction.extractor, ...personalDetail(found) } });
    } else {
      duplicates += 1;
    }
  }
  logEvent('lessons-proposed', { issue: item.key, found: extraction.proposals.length, created, duplicates, blocked: screened.blocked });
  return {
    found: extraction.proposals.length,
    created,
    duplicates,
    blocked: screened.blocked,
    rationaleBlocked: screened.rationaleBlocked,
    secrets: screened.secrets.length ? describeFindings(screened.secrets) : null,
    personal: personalWords([...personal.values()]),
    truncated: extraction.truncated,
    sections: extraction.sections,
    componentsMissing: item.components.length === 0,
  };
});

// Drafting with Atlassian-hosted Claude (core/forgellm.js, src/forgellm.js):
// the gate (switches, privacy level, daily caps) and the job's queueing. The
// answer comes at once; the proposals appear in the panel when the job is
// done. Needs permission to edit the incident, like the rule-based button.
define('draftWithForgeLlm', async ({ context, accountId }) => {
  const issue = issueOf(context);
  const item = await readItem(issue.id ?? issue.key, { as: 'user', extraFields: ['description'] });
  if (!item) throw new UserError('NOT_VISIBLE');
  await requireEdit(item.id);
  // The job stores whether each lesson was found in the incident (v015).
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  try {
    return await requestForgeLlmDraft({ item, accountId });
  } catch (error) {
    if (error instanceof ForgeLlmRefusal) throw new UserError(error.code, error.message);
    throw error;
  }
});

// A lesson typed by hand on this work item.
define('addLesson', async ({ payload, context, accountId }) => {
  const issue = issueOf(context);
  const item = await readItem(issue.id ?? issue.key, { as: 'user' });
  if (!item) throw new UserError('NOT_VISIBLE');
  await requireEdit(item.id);
  const statement = parseStatement(payload.statement);
  const personal = await refuseSecrets({ fields: { statement }, path: 'manual', issueId: item.id, accountId });
  const proposal = { title: truncate(statement, 120), statement, excerpt: statement, checks: suggestChecks(statement) };
  const outcome = await createProposal({
    proposal,
    source: { issueId: item.id, issueKey: item.key, projectId: item.projectId, field: 'manual' },
    extractor: 'manual',
    components: item.components,
    accountId,
  });
  if (!outcome.created) throw new UserError('DUPLICATE', 'This lesson was already written on this work item.');
  await audit({ actor: accountId, action: 'LESSON_PROPOSED', issueId: item.id, lessonId: outcome.id, detail: { extractor: 'manual', ...personalDetail(personal) } });
  return { id: outcome.id, personal: personalWords(personal) };
});

// Loads a lesson and checks that the user may edit its source work item:
// whoever may edit the incident may propose, edit and reject its lessons;
// confirming and retiring add rules of their own (decideLesson).
const lessonForEdit = async (lessonId, context) => {
  const lesson = typeof lessonId === 'string' ? await getLesson(lessonId) : null;
  if (!lesson) throw new UserError('LESSON_NOT_FOUND');
  const sourceId = lesson.source?.issueId ?? issueOf(context).id;
  const visible = await readItem(sourceId, { as: 'user' });
  if (!visible) throw new UserError('NOT_VISIBLE');
  await requireEdit(sourceId);
  return lesson;
};

// The fields a field rule may name, for the lesson form's picker.
define('listFields', async () => ({ fields: fieldOptions(await listFields()) }));

// The links a link rule may require, and the work item types it may require
// at the other end, for the lesson form's pickers.
define('listLinkOptions', async () => {
  const [linkTypes, issueTypes] = await Promise.all([listLinkTypes(), listIssueTypes()]);
  return {
    links: linkOptions(linkTypes).map((option) => ({ ...option, value: linkOptionValue(option) })),
    targets: targetTypeOptions(issueTypes),
  };
});

// A lesson edit with its field and link rules matched against the site: the
// name and type of a required field, and the names of a required link and of
// the work item type at its other end, come from Jira, never from the browser.
const withFieldRules = async (edit) => {
  let { checks } = edit;
  if (checks.some((check) => check.rule?.type === 'field')) {
    const resolved = resolveFieldRules(checks, await listFields());
    if (!resolved.ok) throw new UserError('INVALID_INPUT', resolved.message);
    checks = resolved.checks;
  }
  if (checks.some((check) => check.rule?.type === 'link')) {
    const [linkTypes, issueTypes] = await Promise.all([listLinkTypes(), listIssueTypes()]);
    const resolved = resolveLinkRules(checks, linkTypes, issueTypes);
    if (!resolved.ok) throw new UserError('INVALID_INPUT', resolved.message);
    checks = resolved.checks;
  }
  return { ...edit, checks };
};

// An edit names the revision of the proposal it was made on (v030): one
// saved by someone else since is not overwritten (EDITED_MEANWHILE), and an
// edit without a revision is refused.
define('updateLesson', async ({ payload, context, accountId }) => {
  const lesson = await lessonForEdit(payload.lessonId, context);
  if (lesson.state !== 'PROPOSED') throw new UserError('NOT_EDITABLE');
  const revision = parseRevision(payload.revision);
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const edit = await withFieldRules(parseLessonEdit(payload));
  const personal = await refuseSecrets({
    fields: { title: edit.title, statement: edit.statement, checks: edit.checks.map((check) => check.title) },
    path: 'edit',
    issueId: lesson.source?.issueId,
    lessonId: lesson.id,
    accountId,
  });
  // true saved, 'STALE' (store/lessons.js STALE) overtaken, false not editable.
  const saved = await updateProposal(lesson.id, edit, revision);
  if (saved === 'STALE') throw new UserError('EDITED_MEANWHILE');
  if (saved !== true) throw new UserError('NOT_EDITABLE');
  // The entry names the revision this edit saved: the person who made the
  // last edit does not confirm the proposal (core/lessondecision.js).
  await audit({
    actor: accountId,
    action: 'LESSON_EDITED',
    issueId: lesson.source?.issueId,
    lessonId: lesson.id,
    detail: { revision: revision + 1, ...personalDetail(personal) },
  });
  return { id: lesson.id, personal: personalWords(personal) };
});

// A confirmed lesson is frozen (rule 2). Replace proposes a new wording that
// points to it; the old lesson keeps applying until a person confirms the
// replacement, and that confirmation retires it (decideLesson below). The
// replacement keeps the provenance of the lesson it replaces: same source
// work item, field, excerpt and rationale.
define('replaceLesson', async ({ payload, context, accountId }) => {
  const lesson = await lessonForEdit(payload.lessonId, context);
  if (lesson.state !== 'CONFIRMED') throw new UserError('NOT_REPLACEABLE');
  const edit = await withFieldRules(parseLessonEdit(payload));
  const personal = await refuseSecrets({
    fields: { title: edit.title, statement: edit.statement, checks: edit.checks.map((check) => check.title) },
    path: 'replace',
    issueId: lesson.source?.issueId,
    lessonId: lesson.id,
    accountId,
  });
  if (await hasPendingReplacement(lesson.id)) throw new UserError('REPLACEMENT_PENDING');
  const outcome = await createProposal({
    proposal: { title: edit.title, statement: edit.statement, excerpt: lesson.source?.excerpt ?? edit.statement, checks: edit.checks },
    source: lesson.source,
    rationale: lesson.rationale,
    extractor: 'manual',
    components: edit.components,
    accountId,
    supersedes: lesson.id,
  });
  if (!outcome.created) {
    throw new UserError('DUPLICATE', 'This wording was already proposed as a replacement of this lesson, and it may have been rejected. Change the wording.');
  }
  await audit({
    actor: accountId,
    action: 'LESSON_PROPOSED',
    issueId: lesson.source?.issueId,
    lessonId: outcome.id,
    detail: { extractor: 'manual', replaces: lesson.title, replacesId: lesson.id, ...personalDetail(personal) },
  });
  logEvent('lesson-replacement-proposed', { components: edit.components.length });
  return { id: outcome.id, personal: personalWords(personal) };
});

// Retires the lesson a just-confirmed replacement replaces. It runs after the
// confirmation, so if it fails both lessons apply for a while: stricter, never
// looser. Retiring expires no approval (rule 7); the confirmation already
// raised the knowledge version, and that expires them.
const retireReplaced = async (replacement, accountId) => {
  try {
    const replacedId = await replacedLessonId(replacement.id);
    const replaced = replacedId ? await getLesson(replacedId) : null;
    if (!replaced || !(await transitionLesson(replaced.id, 'retire', accountId))) return null;
    await audit({
      actor: accountId,
      action: 'LESSON_RETIRED',
      issueId: replaced.source?.issueId,
      lessonId: replaced.id,
      detail: { components: replaced.components, replacedBy: replacement.title, replacedById: replacement.id },
    });
    return replaced.title;
  } catch (error) {
    logError('replaced-lesson-not-retired', error);
    return null;
  }
};

const DECISIONS = { confirm: 'LESSON_CONFIRMED', reject: 'LESSON_REJECTED', retire: 'LESSON_RETIRED' };

define('decideLesson', async ({ payload, context, accountId }) => {
  // Own keys of a string only: a property lookup would take "constructor" for
  // a decision, and ["confirm"] for "confirm" while the checks below, which
  // compare with the string, were skipped.
  const action = typeof payload.action === 'string' && Object.hasOwn(DECISIONS, payload.action) ? payload.action : null;
  if (!action) throw new UserError('INVALID_INPUT', 'Unknown decision.');
  const lesson = await lessonForEdit(payload.lessonId, context);
  if (action === 'confirm' && !lesson.components.length) throw new UserError('NO_COMPONENTS');
  if (action === 'confirm' && !lesson.checks.length) throw new UserError('NO_CHECKS');
  // A confirmation is for the proposal as the panel showed it (its revision,
  // v030), by a person who did not write that version — the last editor, or
  // the proposer if nobody else edited it (D1) — unless an admin allows it
  // (core/lessondecision.js); a replacement is confirmed through here too.
  let revision = null;
  let selfConfirmed = false;
  let editedLast = false;
  if (action === 'confirm') {
    revision = parseConfirmRevision(payload.revision);
    if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
    const [settings, edits] = await Promise.all([getSettings(), lessonEdits([lesson.id])]);
    const decision = confirmDecision({
      proposer: lesson.proposedBy,
      lastEdit: lastEditOf(edits.get(lesson.id)),
      revision,
      confirmer: accountId,
      allowSelfApproval: settings.allowSelfApproval === true,
    });
    if (!decision.ok) throw new UserError(decision.code, decision.code === 'EDITED_MEANWHILE' ? CONFIRM_STALE_MESSAGE : undefined);
    selfConfirmed = decision.selfConfirmed;
    editedLast = decision.editedLast;
  }
  // Retiring takes the lesson's checks away everywhere, so it is a project
  // admin's act: Administer Projects on the incident it came from, asked of
  // Jira as the person (as for an override). Anyone else replaces it, and
  // another person confirms the replacement (retireReplaced).
  if (action === 'retire') {
    const decision = retireDecision({ isProjectAdmin: await userIsProjectAdmin(lesson.source?.issueId ?? issueOf(context).id) });
    if (!decision.ok) throw new UserError(decision.code);
  }
  // true changed, 'STALE' (store/lessons.js STALE) edited since it was shown,
  // false not (or no longer) in the state this decision needs.
  const moved = await transitionLesson(lesson.id, action, accountId, revision);
  if (moved === 'STALE') throw new UserError('EDITED_MEANWHILE', CONFIRM_STALE_MESSAGE);
  if (moved !== true) throw new UserError('STATE_CHANGED');
  // After a confirmation the knowledge version of each component has grown;
  // the audit entry records the new numbers, and the expiry notice job
  // comments on open work items whose approval this lesson expired.
  const versions = action === 'confirm' ? await knowledgeVersions(lesson.components) : undefined;
  await audit({
    actor: accountId,
    action: DECISIONS[action],
    issueId: lesson.source?.issueId,
    lessonId: lesson.id,
    detail: { components: lesson.components, versions, ...(selfConfirmed ? { selfConfirmed: true } : {}), ...(editedLast ? { editedLast: true } : {}) },
  });
  const noticeQueued = action === 'confirm' ? await queueExpiryNotices(lesson.id) : undefined;
  const replaced = action === 'confirm' ? await retireReplaced(lesson, accountId) : null;
  logEvent('lesson-decided', { action, components: lesson.components.length, noticeQueued, replaced: Boolean(replaced) });
  return { id: lesson.id, versions, noticeQueued, replaced };
});

// This work item is a further incident that confirms a lesson learned
// elsewhere. Provenance: the lesson, its checks and the knowledge version stay
// as they are. The gate reads lesson_sources only under the project scope
// (S2), where a link can only make the lesson apply in one more project, so
// linking never takes a check away from any work item, this one included.
// The quote must stand word for word in the description; what is stored is
// the text found there, not what was typed.
define('linkLesson', async ({ payload, context, accountId }) => {
  const issue = issueOf(context);
  const item = await readItem(issue.id ?? issue.key, { as: 'user', extraFields: ['description'] });
  if (!item) throw new UserError('NOT_VISIBLE');
  await requireEdit(item.id);
  const lesson = typeof payload.lessonId === 'string' ? await getLesson(payload.lessonId) : null;
  if (!lesson) throw new UserError('LESSON_NOT_FOUND');
  // The lessons offered are the ones that would apply here across the site:
  // confirmed, sharing a component, learned from another work item.
  if (!applicableLessons([lesson], item.components, item.id).length) throw new UserError('NOT_LINKABLE');
  const quote = findQuote(adfToBlocks(item.fields.description), parseQuote(payload.quote));
  if (!quote) throw new UserError('QUOTE_NOT_FOUND');
  const personal = await refuseSecrets({ fields: { quote }, path: 'link', issueId: item.id, lessonId: lesson.id, accountId });
  const outcome = await addLessonSource({
    lessonId: lesson.id,
    source: { issueId: item.id, issueKey: item.key, projectId: item.projectId },
    excerpt: quote,
    accountId,
  });
  if (outcome.duplicate) throw new UserError('ALREADY_LINKED');
  if (!outcome.added) throw new UserError('STATE_CHANGED');
  const further = (await lessonSources([lesson.id])).get(lesson.id)?.length ?? 0;
  const incidents = (lesson.source?.issueId ? 1 : 0) + further;
  await audit({ actor: accountId, action: 'LESSON_SOURCE_ADDED', issueId: item.id, lessonId: lesson.id, detail: { lesson: lesson.title, incidents, ...personalDetail(personal) } });
  logEvent('lesson-linked', { issue: item.key, incidents });
  return { id: lesson.id, incidents, personal: personalWords(personal) };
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

// Who may approve and send back (decision S3, core/approver.js): the admin's
// rule, and whether this person holds its Jira permission on the work item,
// asked of Jira as the person.
const reviewRule = async (issueId) => {
  const { permission } = readApproverPermission(await approverPermissionStored());
  return { permission, allowed: await userHasPermission(issueId, reviewPermission(permission)) };
};

// Approve, Send back and Revoke approval check that rule in place of Edit
// issues: with a permission chosen, a release manager who may resolve but not
// edit reviews, and an editor who may not approve does not revoke.
const reviewed = async (context) => {
  const issue = issueOf(context);
  const result = await evaluateItem(issue.id ?? issue.key, { as: 'user' });
  if (!result) throw new UserError('NOT_VISIBLE');
  const rule = await reviewRule(result.item.id);
  if (!rule.allowed) throw new UserError('NOT_APPROVER', notApproverMessage(rule.permission, result.item.key));
  return result;
};

// The evidence of an attestation is shown in the panel to everyone who can see
// the work item and kept word for word in the audit log and its export, so it
// is scanned like a lesson (decision J, E1): a secret refuses the attestation,
// audited with the kinds found and never the text; personal data is stored
// and flagged.
const refuseSecretEvidence = async ({ evidence, item, lesson, check, accountId }) => {
  const scan = scanText(evidence);
  if (scan.secrets.length) {
    await audit({
      actor: accountId,
      action: 'ATTESTATION_BLOCKED',
      issueId: item.id,
      lessonId: lesson.id,
      detail: { checkId: check.id, check: check.title, lesson: lesson.title, kinds: scan.secrets.map((hit) => hit.kind) },
    });
    logEvent('attestation-blocked', { issue: item.key, kinds: scan.secrets.map((hit) => hit.kind) });
    throw new UserError(
      'SECRET_FOUND',
      `This evidence looks like it contains ${describeFindings(scan.secrets)}. Remove it and try again: Lessonlock never ` +
        'stores a secret, because the evidence is shown to everyone who can see this work item and kept in the audit log.',
    );
  }
  return scan.personal;
};

// Personal data in the evidence of each attestation, flagged next to it in the
// panel. Recomputed on every load, like a lesson's, so nothing is stored for it.
const withEvidenceFlags = (evaluation) => ({
  ...evaluation,
  lessons: evaluation.lessons.map((lesson) => ({
    ...lesson,
    checks: lesson.checks.map((check) =>
      (check.attestation
        ? { ...check, attestation: { ...check.attestation, personal: scanText(check.attestation.evidence).personal.map((hit) => hit.label) } }
        : check)),
  })),
});

define('attest', async ({ payload, context, accountId }) => {
  const { item, evaluation } = await evaluated(context);
  const { lesson, check } = applicableCheck(evaluation, payload.checkId);
  const evidence = parseEvidence(payload.evidence);
  const personal = await refuseSecretEvidence({ evidence, item, lesson, check, accountId });
  const outcome = await attest({ issueId: item.id, checkId: check.id, evidence, accountId });
  if (outcome.ok) await recordActivity({ projectKey: item.projectKey, projectId: item.projectId, kind: 'attestation' });
  if (!outcome.ok) throw new UserError(outcome.code);
  await audit({
    actor: accountId,
    action: 'CHECK_ATTESTED',
    issueId: item.id,
    lessonId: lesson.id,
    detail: { checkId: check.id, check: check.title, lesson: lesson.title, evidence, ...personalDetail(personal) },
  });
  return { id: outcome.id, personal: personalWords(personal) };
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
  const { item, evaluation } = await reviewed(context);
  const settings = await getSettings();
  const decision = approvalDecision({ evaluation, reviewer: accountId, assignee: item.assignee, allowSelfApproval: settings.allowSelfApproval === true });
  if (!decision.ok) throw new UserError(decision.code);
  const stamp = buildStamp(evaluation);
  const outcome = await approve({ issueId: item.id, reviewer: accountId, selfApproved: decision.selfApproved, stamp });
  if (!outcome.ok) throw new UserError(outcome.code);
  await audit({ actor: accountId, action: 'CLEARANCE_APPROVED', issueId: item.id, detail: { selfApproved: decision.selfApproved, stamp } });
  logEvent('clearance-approved', { issue: item.key, selfApproved: decision.selfApproved, lessons: stamp.lessons.length });
  // Lessonlock is used in this project (S7): the admin page warns when the
  // gate never runs where people approve.
  await recordActivity({ projectKey: item.projectKey, projectId: item.projectId, kind: 'approval' });
  return { id: outcome.id, stamp: stampHash(stamp), versions: stamp.components };
});

// Sends the work item back from review (SCOPE stretch 7, core/review.js):
// the reason is kept and shown in the panel until the next approval, posted
// as the reviewer's own comment, and proposed as a lesson of this work item
// unless the reviewer unticks it or may not edit the work item. An expired
// approval ends with it. The gate does not change.
define('sendBack', async ({ payload, context, accountId }) => {
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const { item, evaluation } = await reviewed(context);
  const settings = await getSettings();
  const decision = sendBackDecision({ evaluation, reviewer: accountId, assignee: item.assignee, allowSelfApproval: settings.allowSelfApproval === true });
  if (!decision.ok) throw new UserError(decision.code);
  const reason = parseReason(payload.reason);
  const personal = await refuseSecrets({ fields: { reason }, path: 'review', issueId: item.id, accountId });
  // Who may approve may name a permission without Edit issues (S3); the
  // lesson is proposed, as every other one, only by a person who may edit the
  // work item, asked of Jira as the person. Without it the work item is still
  // sent back, with no lesson.
  const wanted = payload.propose !== false;
  const mayPropose = wanted && (await userCanEdit(item.id));
  let lessonId = null;
  if (mayPropose) {
    const outcome = await createProposal({
      proposal: reviewProposal(reason, suggestChecks),
      source: { issueId: item.id, issueKey: item.key, projectId: item.projectId, field: 'review' },
      extractor: 'review',
      components: item.components,
      accountId,
      dedupeOn: reviewDedupeText(reason),
    });
    // The same reason proposed on this work item before: no second lesson.
    if (outcome.created) {
      lessonId = outcome.id;
      await audit({ actor: accountId, action: 'LESSON_PROPOSED', issueId: item.id, lessonId, detail: { extractor: 'review', ...personalDetail(personal) } });
    }
  }
  await addSendBack({ issueId: item.id, reviewer: accountId, reason, lessonId });
  // An expired approval ends here, as Revoke ends one, so that retiring the
  // lesson that expired it cannot make it current again. Only the approval
  // judged above: one approved in the meantime is not touched.
  const expired = approvalToEnd(evaluation);
  const approvalEnded = expired ? await endClearanceById({ issueId: item.id, id: expired, reason: 'SENT_BACK', accountId }) : false;
  let commented = true;
  try {
    await addUserComment(item.id, sendBackComment(reason));
  } catch (error) {
    commented = false;
    logError('send-back-comment', error, { issue: item.key });
  }
  // The reason is kept word for word, as the evidence of an attestation is;
  // the approval it ended is named as Revoke names one.
  await audit({
    actor: accountId,
    action: 'APPROVAL_SENT_BACK',
    issueId: item.id,
    lessonId,
    detail: {
      reason,
      ...(lessonId ? { lessonId } : {}),
      ...(wanted && !mayPropose ? { notProposed: 'NOT_EDITOR' } : {}),
      ...(approvalEnded ? { endedApproval: { stamp: evaluation.clearance.stampHash, versions: evaluation.clearance.stampedVersions ?? {} } } : {}),
      comment: commented,
      ...personalDetail(personal),
    },
  });
  logEvent('sent-back', { issue: item.key, proposed: Boolean(lessonId), notEditor: wanted && !mayPropose, approvalEnded, commented });
  return { lessonId, notProposed: wanted && !mayPropose, approvalEnded, commented, personal: personalWords(personal) };
});

// Overrides a block for one transition (SCOPE stretch 8, core/override.js): a
// project admin with the setting on, with a reason that is scanned like
// evidence, kept word for word in the audit log, shown in the panel and
// posted as their own comment. The gate uses it up.
define('overrideBlock', async ({ payload, context, accountId }) => {
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const { item, evaluation, versions, override } = await evaluated(context);
  const settings = await getSettings();
  const decision = overrideDecision({
    enabled: settings.allowProjectAdminOverride === true,
    isProjectAdmin: await userIsProjectAdmin(item.id),
    admin: accountId,
    assignee: item.assignee,
    allowSelfApproval: settings.allowSelfApproval === true,
    evaluation,
    standing: override,
  });
  if (!decision.ok) throw new UserError(decision.code);
  const reason = parseOverrideReason(payload.reason);
  const personal = await refuseSecrets({ fields: { reason }, path: 'override', issueId: item.id, accountId });
  await addOverride({ issueId: item.id, grantedBy: accountId, reason, code: evaluation.gate.code, versions });
  const granted = await latestOverride(item.id);
  let commented = true;
  try {
    await addUserComment(item.id, overrideComment(reason, granted?.expiresAt ?? 'in 24 hours'));
  } catch (error) {
    commented = false;
    logError('override-comment', error, { issue: item.key });
  }
  // The reason is kept word for word, as the evidence of an attestation is.
  await audit({
    actor: accountId,
    action: 'OVERRIDE_GRANTED',
    issueId: item.id,
    detail: { key: item.key, code: evaluation.gate.code, reason, versions, expiresAt: granted?.expiresAt ?? null, comment: commented, ...personalDetail(personal) },
  });
  logEvent('override-granted', { issue: item.key, code: evaluation.gate.code, commented });
  return { expiresAt: granted?.expiresAt ?? null, commented, personal: personalWords(personal) };
});

// Revokes a standing override before the gate uses it: any project admin.
define('revokeOverride', async ({ context, accountId }) => {
  const { item, override } = await evaluated(context);
  if (!(await userIsProjectAdmin(item.id))) throw new UserError('NOT_PROJECT_ADMIN');
  if (!override || !(await revokeOverride(override.id, accountId))) throw new UserError('NO_OVERRIDE');
  await audit({ actor: accountId, action: 'OVERRIDE_REVOKED', issueId: item.id, detail: { key: item.key } });
  logEvent('override-revoked', { issue: item.key });
  return {};
});

const REVOKE_AS_ASSIGNEE = 'You are the assignee. Another person who may approve revokes the approval, unless an admin allows self-approval.';

// Whoever may approve may revoke (owner, 2026-11-22): the rule of Who may
// approve and the assignee rule, as for Approve. The entry names the approval
// it ended, as the expiry entry does: its stamp hash and the knowledge
// versions it was given at.
define('revoke', async ({ context, accountId }) => {
  const { item, clearance } = await reviewed(context);
  const settings = await getSettings();
  const decision = revokeDecision({ reviewer: accountId, assignee: item.assignee, allowSelfApproval: settings.allowSelfApproval === true });
  if (!decision.ok) throw new UserError(decision.code, REVOKE_AS_ASSIGNEE);
  if (!(await endClearance({ issueId: item.id, reason: 'REVOKED', accountId }))) throw new UserError('NO_APPROVAL');
  await audit({
    actor: accountId,
    action: 'CLEARANCE_REVOKED',
    issueId: item.id,
    detail: clearance ? { stamp: stampHash(clearance.stamp), versions: clearance.stamp?.components ?? {} } : null,
  });
  return {};
});

export const handler = resolver.getDefinitions();
