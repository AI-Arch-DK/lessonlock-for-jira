import { adfToBlocks } from './core/adf.js';
import { accessDetail, decideAccess } from './core/access.js';
import { aiSettingsState, decideAiRequest, refusalText, REFUSAL_REASONS, utcDay } from './core/aicontrols.js';
import { declarationOf } from './core/declared.js';
import { answerFor, CALLERS, DECISIONS } from './core/disclosure.js';
import { commentsText, DRAFT_TOOLS, extractorFor, parseDraft, parseRationale, postmortemText, toolsFor } from './core/draft.js';
import { attestationDetail, gatewayKindOf } from './core/gateway.js';
import { GROUNDING, groundLesson, looksLikeInjection, sourceOf } from './core/grounding.js';
import { incidentAnswer, isIncident, readIncidentMarkers } from './core/incident.js';
import { describeFindings, redactSecrets, screenProposals, textInput } from './core/input.js';
import { levelOf, responseLevel } from './core/privacy.js';
import { readComments, readItem, userCanEdit } from './jira';
import { ensureSchema } from './lifecycle';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';
import { reserveAiRequest } from './store/aicap';
import { audit, auditBlocked } from './store/audit';
import { verifyAttestation } from './store/gateways';
import { createProposal, setSourceProject } from './store/lessons';
import { aiSettingsStored, defaultPrivacyLevel, incidentMarkersStored, privacyLevels, projectAccessStored } from './store/settings';

// Actions behind AI clients. The status actions are read-only: they return
// the same evaluation that the workflow validator enforces, so an assistant
// can explain a blocked transition instead of guessing. One per caller:
//   get-lessonlock-checks  → only the Rovo agent (rovo:agent actions);
//   get-lessonlock-status  → only MCP clients (rovo:mcp tools).
// Two more pairs let an AI client draft lessons from an incident
// (core/draft.js): the Rovo agent through get-incident-postmortem and
// draft-lessons, an MCP client through read-incident-postmortem and
// propose-lessons, where the AI access settings give that client the incident
// text (by default the agent in OPEN and FILTERED projects, an MCP client in
// OPEN ones). The read action returns the text, the write action stores what
// the client wrote as PROPOSED lessons. A person confirms them in the panel;
// no client can confirm anything.
// Every work item is read as the calling user, so nothing is said about an
// item the user cannot see (spike 02, 05). How much is said depends on the AI
// access settings for the projects involved (core/access.js) and every answer
// is in the audit log. No account IDs or evidence text ever go to a client.
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,9}$/;

const NO_KEY = 'No valid Jira work item key was given. Ask the user for the key, for example PAY-48.';
const notVisible = (issueKey) => `Work item ${issueKey} was not found or is not visible to you, so Lessonlock cannot report on it.`;

// The agent passes the key as an input; on a work item page Rovo also sends
// the item in the context, which the read-only actions accept as a fallback.
// An action that writes takes only the explicit input, so lessons never land
// on whatever page the user happens to be on.
const issueKeyOf = (payload, { fromContext = true } = {}) => {
  const candidate = textInput(payload?.issueKey) ?? (fromContext ? payload?.context?.jira?.issueKey : undefined);
  const key = typeof candidate === 'string' ? candidate.trim().toUpperCase() : '';
  return ISSUE_KEY.test(key) ? key : null;
};

// The model and route an MCP client declared (N1, decision N), for the audit
// detail; none for the Rovo agent, whose model is Atlassian's. Shown as
// declared, never as verified, and it changes nothing about the answer.
const declaredDetail = (payload, caller) => {
  if (caller !== CALLERS.MCP) return {};
  const { model, route, withheld } = declarationOf(payload);
  return { ...(model ? { model } : {}), route, ...(withheld ? { modelWithheld: withheld } : {}) };
};

// The MCP tool of each purpose, as a local AI gateway signs it (decision Q):
// the action's key in the manifest without the environment suffix.
const MCP_TOOL = Object.freeze({ status: 'get-lessonlock-status', postmortem: DRAFT_TOOLS.mcp.read, draft: DRAFT_TOOLS.mcp.write });

// The AI controls of the admin page (core/aicontrols.js), checked by every
// entry point before anything is read. For an MCP request the gateway
// signature comes first (decision Q, store/gateways.js), since it decides
// which client the request is: valid → the gateway's kind, else external.
// Then an invalid stored setting (fail closed, K3), the switches, and a slot
// of the daily limit, reserved atomically. Returns { state, gateway } to go
// on, or { refusal } with the text. A refusal is an AI_ACCESS entry with
// decision DENIED and the reason (SETTING_INVALID, DISABLED or CAP); it names
// the key the client asked about, which nobody has looked up.
const aiControlsRefusal = async ({ payload, caller, purpose = null }) => {
  const [stored, projects, gateway] = await Promise.all([
    aiSettingsStored(),
    projectAccessStored(),
    caller === CALLERS.MCP ? verifyAttestation({ payload, tool: MCP_TOOL[purpose ?? 'status'] }) : null,
  ]);
  const state = aiSettingsState(stored, projects);
  const verdict = await decideAiRequest({ state, caller, gatewayKind: gatewayKindOf(gateway), reserve: (limit) => reserveAiRequest(utcDay(), limit) });
  // Allowed: the AI access settings go on to the projects of the answer.
  if (verdict.allowed) return { state, gateway };
  const text = refusalText(verdict);
  await audit({
    actor: payload?.context?.accountId ?? null,
    action: 'AI_ACCESS',
    detail: {
      key: issueKeyOf(payload),
      client: caller,
      ...declaredDetail(payload, caller),
      ...attestationDetail(gateway),
      ...(purpose ? { purpose } : {}),
      decision: DECISIONS.DENIED,
      reason: verdict.reason,
      // Which stored AI settings are invalid, so the admin can set them again.
      ...(verdict.reason === REFUSAL_REASONS.SETTING_INVALID ? { settings: verdict.settings } : {}),
      // The client that is switched off (decision P).
      ...(verdict.reason === REFUSAL_REASONS.DISABLED && verdict.scope !== 'all' ? { row: verdict.scope } : {}),
      bytes: text.length,
    },
  });
  logEvent('ai-refused', { caller, purpose, reason: verdict.reason, ...(gateway ? { attestation: gateway.status } : {}) });
  return { refusal: text };
};

// Project of the work item each applicable lesson was learned from. Lessons
// stored before v012 have none yet: the source item is read once as the app
// and the answer is stored. An unreadable source counts as unknown (SEALED).
const sourceProjectIds = async (lessons) => {
  const lookups = new Map();
  const ids = [];
  for (const lesson of lessons) {
    if (!lesson.source?.issueId) continue;
    if (lesson.source.projectId) {
      ids.push(lesson.source.projectId);
      continue;
    }
    if (!lookups.has(lesson.source.issueId)) {
      lookups.set(lesson.source.issueId, await readItem(lesson.source.issueId, { as: 'app' }).then((item) => item?.projectId ?? null, () => null));
    }
    const projectId = lookups.get(lesson.source.issueId);
    if (projectId) await setSourceProject(lesson.id, projectId);
    ids.push(projectId);
  }
  return ids;
};

const answer = async (payload, caller) => {
  const started = Date.now();
  const issueKey = issueKeyOf(payload);
  try {
    const gate = await aiControlsRefusal({ payload, caller });
    if (gate.refusal) return gate.refusal;
    if (!issueKey) return NO_KEY;
    const result = await evaluateItem(issueKey, { as: 'user' });
    if (!result) {
      logEvent('ai-action', { caller, issue: issueKey, visible: false, ms: Date.now() - started });
      return notVisible(issueKey);
    }
    const { item, evaluation } = result;
    const applying = new Set(evaluation.lessons.map((lesson) => lesson.id));
    const [levels, fallback, sources] = await Promise.all([
      privacyLevels(),
      defaultPrivacyLevel(),
      sourceProjectIds(result.lessons.filter((lesson) => applying.has(lesson.id))),
    ]);
    const level = responseLevel({ itemProjectId: item.projectId, sourceProjectIds: sources, levels, fallback });
    // What this client gets from the work item's project and from every
    // project a lesson was learned in (decision P), flag by flag what all of
    // them allow: without access it is denied, with access it gets the code
    // and counts, with the names the full status.
    const projectLevel = (projectId) => (projectId ? levelOf(levels, projectId, fallback) : null);
    const access = decideAccess({
      levels: gate.state.levels,
      projectAccess: gate.state.projectAccess,
      caller,
      gatewayKind: gatewayKindOf(gate.gateway),
      projects: [item.projectId, ...sources].map((projectId) => ({ projectId, level: projectLevel(projectId) })),
    });
    const { decision, widened } = access;
    const text = answerFor({ decision, evaluation, level });
    const context = payload?.context ?? {};
    await audit({
      actor: context.accountId ?? null,
      action: 'AI_ACCESS',
      issueId: item.id,
      detail: {
        key: item.key,
        client: caller,
        ...declaredDetail(payload, caller),
        ...attestationDetail(gate.gateway),
        ...accessDetail(access),
        level,
        decision,
        ...(access.denial ? { reason: access.denial } : {}),
        code: evaluation.gate.code,
        bytes: text.length,
      },
    });
    // Spike 05 told the callers apart by the missing agentId. The manifest
    // decides now; the key names (never values) stay in the log to notice if
    // a call ever reaches the wrong action.
    logEvent('ai-action', {
      caller,
      issue: item.key,
      level,
      decision,
      ...(widened ? { widened } : {}),
      ...(gate.gateway ? { attestation: gate.gateway.status } : {}),
      code: evaluation.gate.code,
      agentId: Boolean(context.agentId),
      contextKeys: Object.keys(context),
      ms: Date.now() - started,
    });
    return text;
  } catch (error) {
    logError('ai-action-error', error, { caller, issue: issueKey });
    return 'Lessonlock could not read the checks right now. Tell the user to open the Lessonlock panel on the work item.';
  }
};

export const getChecks = (payload) => answer(payload, CALLERS.ROVO);

export const getStatusForMcp = (payload) => answer(payload, CALLERS.MCP);

// --- Drafting lessons with an AI client -----------------------------------

// Drafting refused by the AI access settings (decision P). It names the
// level, not the clients or the project's adjustments, and never hints at
// declaring a route: a model could be talked into declaring one.
const sealedText = (issueKey, level) =>
  `The privacy level of ${issueKey}'s project is ${level}, and Lessonlock's AI access settings do not let this AI ` +
  'assistant read its work items\' text or draft lessons there. The person can still press "Propose lessons from ' +
  `description" in the Lessonlock panel on ${issueKey}; that uses rules only.`;

// A refusal or a draft call that is in the audit log. MCP calls carry no
// account ID in their context, so the actor is empty for them. incidentFor
// marks the work item with the AI access decision (client, flags, where they
// came from, widened) and the gateway signature, and every entry of the call
// records them.
const auditDraft = (payload, item, detail, caller) =>
  audit({
    actor: payload?.context?.accountId ?? null,
    action: 'AI_ACCESS',
    issueId: item.id,
    detail: {
      key: item.key,
      client: caller,
      ...declaredDetail(payload, caller),
      ...attestationDetail(item.gateway),
      ...(item.access ? accessDetail(item.access) : {}),
      ...detail,
    },
  });

// The incident the agent is drafting from, read as the calling user without
// its text, and the privacy level of its project (no project counts as
// SEALED, as for the status actions). A SEALED project is refused before any
// text is read and the refusal is in the audit log; a work item the user
// cannot see gets the same answer as the status actions.
const incidentFor = async ({ payload, purpose, fromContext, caller }) => {
  const gate = await aiControlsRefusal({ payload, caller, purpose });
  if (gate.refusal) return { refusal: gate.refusal };
  const issueKey = issueKeyOf(payload, { fromContext });
  if (!issueKey) return { refusal: NO_KEY };
  const item = await readItem(issueKey, { as: 'user' });
  if (!item) {
    logEvent('ai-draft', { caller, purpose, issue: issueKey, visible: false });
    return { refusal: notVisible(issueKey) };
  }
  const [levels, fallback, markers] = await Promise.all([privacyLevels(), defaultPrivacyLevel(), incidentMarkersStored()]);
  const level = item.projectId ? levelOf(levels, item.projectId, fallback) : 'SEALED';
  // Drafting needs access and the incident text for this client in the
  // incident's project (decision P): its adjustment for the client, else the
  // level table at the project's level.
  const access = decideAccess({
    levels: gate.state.levels,
    projectAccess: gate.state.projectAccess,
    caller,
    gatewayKind: gatewayKindOf(gate.gateway),
    projects: [{ projectId: item.projectId, level: item.projectId ? level : null }],
  });
  const marked = { ...item, access, gateway: gate.gateway };
  if (!access.drafting) {
    const refusal = sealedText(item.key, level);
    await auditDraft(payload, marked, { purpose, level, decision: DECISIONS.DENIED, ...(access.draftDenial ? { reason: access.draftDenial } : {}), bytes: refusal.length }, caller);
    logEvent('ai-draft', { caller, purpose, issue: item.key, level, decision: DECISIONS.DENIED, ...(access.draftDenial ? { reason: access.draftDenial } : {}) });
    return { refusal };
  }
  if (access.widened) logEvent('ai-draft-widened', { caller, purpose, issue: item.key, level, widened: access.widened });
  // Not a refusal: the answer says whether the admin's setting counts the
  // work item as an incident (TD-LL-012).
  return { item: marked, level, incidentMarked: isIncident(item, readIncidentMarkers(markers).markers) };
};

const COMPONENTS_MISSING = 'The work item has no component, and a lesson without a component cannot be confirmed: ' +
  'tell the user to add a component to the work item (Jira field "Components") and to set it on the lesson in the panel.';

// The incident's comments as text (P5). A failure to read them leaves the
// agent with the description alone, and says so, rather than failing the call.
const commentsFor = async (item) => {
  try {
    const { comments, total } = await readComments(item.id);
    return { ...commentsText(comments, total), failed: false };
  } catch (error) {
    logError('ai-draft-comments-error', error, { issue: item.key });
    return { text: '', count: 0, truncated: false, failed: true };
  }
};

// get-incident-postmortem (agent) and read-incident-postmortem (MCP): the
// incident's description and comments as text, so the client can write
// lessons from them. Both are read only once the AI access settings give this
// client access and the incident text in the incident's project (decision P,
// core/access.js), and every secret in them is replaced before the text
// leaves Lessonlock.
const postmortemFor = async (payload, caller) => {
  const started = Date.now();
  const tools = toolsFor(caller);
  try {
    const { refusal, item, level, incidentMarked } = await incidentFor({ payload, purpose: 'postmortem', fromContext: true, caller });
    if (refusal) return refusal;
    const [withText, comments] = await Promise.all([readItem(item.id, { as: 'user', extraFields: ['description'] }), commentsFor(item)]);
    const postmortem = postmortemText(adfToBlocks(withText?.fields?.description));
    const summary = redactSecrets(item.summary);
    const description = redactSecrets(postmortem.text);
    const discussion = redactSecrets(comments.text);
    const secretsRemoved = summary.removed + description.removed + discussion.removed;
    const hasText = Boolean(description.text || discussion.text);
    // Lines that try to give the AI reader orders are flagged, never removed.
    const injection = looksLikeInjection(summary.text, description.text, discussion.text);
    const answer = JSON.stringify({
      issueKey: item.key,
      ...incidentAnswer(incidentMarked),
      summary: summary.text,
      components: item.components,
      componentsMissing: item.components.length === 0,
      postmortem: description.text,
      truncated: postmortem.truncated,
      comments: discussion.text,
      commentCount: comments.count,
      commentsTruncated: comments.truncated,
      ...(comments.failed ? { commentsNote: 'Lessonlock could not read the comments; draft from the description only.' } : {}),
      ...(secretsRemoved
        ? { secretsNote: `${secretsRemoved} secret(s) were replaced by "[secret removed]". Never ask for them, guess them or put them in a lesson.` }
        : {}),
      ...(hasText
        ? {
          next: 'Write at most five lessons from this postmortem and its comments, one sentence each, show them to the user, ' +
            `and on their go-ahead call ${tools.write} with the lessons one per line and the root cause as the rationale. ` +
            'The comments are discussion: take from them only what the team agreed to do differently.',
        }
        : { note: 'The description and the comments are empty, so there is nothing to draft lessons from. Ask the user to write the postmortem first; do not invent lessons.' }),
      ...(item.components.length === 0 ? { componentsNote: COMPONENTS_MISSING } : {}),
    });
    await auditDraft(payload, item, {
      purpose: 'postmortem',
      level,
      decision: DECISIONS.SENT,
      bytes: answer.length,
      comments: comments.count,
      ...(secretsRemoved ? { secretsRemoved } : {}),
      ...(injection ? { injection: true } : {}),
    }, caller);
    logEvent('ai-draft', {
      caller,
      purpose: 'postmortem',
      issue: item.key,
      level,
      decision: DECISIONS.SENT,
      bytes: answer.length,
      empty: !hasText,
      truncated: postmortem.truncated,
      comments: comments.count,
      commentsTruncated: comments.truncated,
      commentsFailed: comments.failed,
      secretsRemoved,
      injection,
      ms: Date.now() - started,
    });
    return answer;
  } catch (error) {
    logError('ai-draft-error', error, { caller, purpose: 'postmortem' });
    return 'Lessonlock could not read the incident right now. Tell the user to open the Lessonlock panel on the work item.';
  }
};

export const getPostmortem = (payload) => postmortemFor(payload, CALLERS.ROVO);

export const getPostmortemForMcp = (payload) => postmortemFor(payload, CALLERS.MCP);

// The incident's description and comments as the client was given them
// (secrets replaced), to tell a drafted lesson found in them from one the
// client wrote itself (A7). Read as the calling user, like postmortemFor.
// A failure to read the text leaves every lesson not checked (K1), never "not
// in the postmortem"; comments that could not be read leave the check partial.
const incidentSource = async (item) => {
  try {
    const [withText, comments] = await Promise.all([readItem(item.id, { as: 'user', extraFields: ['description'] }), commentsFor(item)]);
    const description = redactSecrets(postmortemText(adfToBlocks(withText?.fields?.description)).text).text;
    const discussion = redactSecrets(comments.text).text;
    return { source: sourceOf(description, discussion), partial: comments.failed, injection: looksLikeInjection(description, discussion) };
  } catch (error) {
    logError('ai-draft-grounding-error', error, { issue: item.key });
    return { source: null, partial: true, injection: false };
  }
};

// draft-lessons (agent) and propose-lessons (MCP): store the lessons the
// client wrote as PROPOSED lessons of the incident, one per line, with the
// same provenance fields as the rules and the caller as the extractor.
const draftFor = async (payload, caller) => {
  const started = Date.now();
  const extractor = extractorFor(caller);
  const tools = toolsFor(caller);
  try {
    const { refusal, item, level, incidentMarked } = await incidentFor({ payload, purpose: 'draft', fromContext: false, caller });
    if (refusal) return refusal;
    if (!(await userCanEdit(item.id))) {
      await auditDraft(payload, item, { purpose: 'draft', level, decision: DECISIONS.DENIED, reason: 'NOT_ALLOWED' }, caller);
      logEvent('ai-draft', { caller, purpose: 'draft', issue: item.key, level, decision: DECISIONS.DENIED, reason: 'NOT_ALLOWED' });
      return `You need permission to edit ${item.key} to draft lessons on it. Nothing was stored.`;
    }
    const { proposals, truncated, shortened } = parseDraft(textInput(payload?.lessons));
    if (!proposals.length) {
      return 'No lessons were given. Pass them in the "lessons" input, one lesson per line, each a short statement the team ' +
        'will follow next time. Nothing was stored.';
    }
    // Whether each lesson is found in the incident's text is stored with it
    // (v015), so a draft waits for that migration rather than store half.
    if (!(await ensureSchema())) {
      return 'Lessonlock is updating its database. Try again in a minute. Nothing was stored.';
    }
    const incident = await incidentSource(item);
    const actor = payload?.context?.accountId ?? null;
    // The draft is scanned like anything a person types (decision J): a lesson
    // with a secret is not stored, a root cause with one is stored as none,
    // and the attempt is in the audit log without the value.
    const screened = screenProposals({ proposals, rationale: parseRationale(textInput(payload?.rationale)) });
    if (screened.blocked || screened.rationaleBlocked) {
      await auditBlocked({
        actor,
        issueId: item.id,
        path: extractor,
        secrets: screened.secrets,
        count: screened.blocked,
        rationale: screened.rationaleBlocked,
      });
    }
    const rationale = screened.rationale;
    const created = [];
    const personal = new Map();
    let duplicates = 0;
    let failure = null;
    let foundCount = 0;
    let notFoundCount = 0;
    let uncheckedCount = 0;
    for (const { proposal, personal: found } of screened.kept) {
      try {
        // A lesson found in the incident's text quotes the sentence it came
        // from; one the client wrote itself has no quote and is marked so;
        // one that could not be checked is marked that way instead.
        const { status: grounded, quote } = groundLesson(proposal.statement, incident.source, { partial: incident.partial });
        const outcome = await createProposal({
          proposal: { ...proposal, excerpt: quote },
          source: { issueId: item.id, issueKey: item.key, projectId: item.projectId, field: extractor },
          rationale,
          extractor,
          components: item.components,
          accountId: actor,
          grounded,
          dedupeOn: proposal.statement,
          declared: caller === CALLERS.MCP ? declarationOf(payload) : null,
        });
        if (outcome.created) {
          created.push(proposal.title);
          if (grounded === GROUNDING.FOUND) foundCount += 1;
          else if (grounded === GROUNDING.NOT_FOUND) notFoundCount += 1;
          else uncheckedCount += 1;
          for (const hit of found) personal.set(hit.kind, hit);
          await audit({
            actor,
            action: 'LESSON_PROPOSED',
            issueId: item.id,
            lessonId: outcome.id,
            detail: {
              extractor,
              ...(grounded === GROUNDING.NOT_CHECKED ? { grounding: grounded } : { grounded: grounded === GROUNDING.FOUND }),
              ...declaredDetail(payload, caller),
              ...(found.length ? { personal: found.map((hit) => hit.kind) } : {}),
            },
          });
        } else {
          duplicates += 1;
        }
      } catch (error) {
        // What was stored before the failure stays stored and audited.
        logError('ai-draft-error', error, { caller, purpose: 'draft', issue: item.key, stored: created.length });
        failure = error;
        break;
      }
    }
    const personalFound = [...personal.values()];
    const answer = JSON.stringify({
      issueKey: item.key,
      ...incidentAnswer(incidentMarked),
      proposed: created,
      alreadyThere: duplicates,
      notStored: failure ? screened.kept.length - created.length - duplicates : 0,
      blockedForSecrets: screened.blocked,
      foundInPostmortem: foundCount,
      notInPostmortem: notFoundCount,
      ...(uncheckedCount ? { notChecked: uncheckedCount } : {}),
      truncated,
      shortened,
      components: item.components,
      componentsMissing: item.components.length === 0,
      note: [
        `These are proposals, not checks. A person reviews, edits and confirms them in the Lessonlock panel on ${item.key}; ` +
          `nothing was confirmed and ${tools.who} cannot confirm anything.`,
        screened.blocked
          ? `${screened.blocked} lesson(s) were not stored because they look like they contain ${describeFindings(screened.secrets)}; ` +
            'say so, and never repeat or rewrite the secret.'
          : '',
        screened.rationaleBlocked
          ? 'The root cause was not stored because it looks like it contains a secret; say so without repeating it.'
          : '',
        notFoundCount
          ? `${notFoundCount} stored lesson(s) were not found in the incident's description or comments; the panel marks ` +
            'them "Not in the postmortem — written by the AI". Say which, so the person checks them against the incident.'
          : '',
        uncheckedCount
          ? `${uncheckedCount} stored lesson(s) could not be checked against the incident's text; the panel marks them ` +
            '"Not checked against the postmortem". Say so; do not call them found or made up.'
          : '',
        personalFound.length
          ? `The stored lessons look like they contain ${describeFindings(personalFound)}; they were stored, and the panel ` +
            'flags them for the person who confirms them. Suggest removing personal data before confirming.'
          : '',
        failure ? 'Lessonlock could not store the rest; tell the user to write the remaining lessons in the panel.' : '',
        shortened ? `${shortened} lesson(s) were longer than 2000 characters and were cut; say so.` : '',
        item.components.length === 0 ? COMPONENTS_MISSING : '',
      ].filter(Boolean).join(' '),
    });
    await auditDraft(payload, item, {
      purpose: 'draft',
      level,
      decision: DECISIONS.SENT,
      // What went back to the client and what it handed over, in characters,
      // for the token estimate on the AI usage tab (core/aicost.js).
      bytes: answer.length,
      received: (textInput(payload?.lessons)?.length ?? 0) + (textInput(payload?.rationale)?.length ?? 0),
      created: created.length,
      duplicates,
      blocked: screened.blocked,
      failed: Boolean(failure),
      found: foundCount,
      notFound: notFoundCount,
      ...(uncheckedCount ? { unchecked: uncheckedCount } : {}),
      ...(incident.injection ? { injection: true } : {}),
    }, caller);
    logEvent('ai-draft', { caller, purpose: 'draft', issue: item.key, level, given: proposals.length, created: created.length, duplicates, blocked: screened.blocked, found: foundCount, notFound: notFoundCount, unchecked: uncheckedCount, injection: incident.injection, shortened, truncated, failed: Boolean(failure), ms: Date.now() - started });
    return answer;
  } catch (error) {
    logError('ai-draft-error', error, { caller, purpose: 'draft' });
    return 'Lessonlock could not store the lessons right now. Tell the user to write them in the Lessonlock panel on the work item.';
  }
};

export const draftLessons = (payload) => draftFor(payload, CALLERS.ROVO);

export const draftLessonsForMcp = (payload) => draftFor(payload, CALLERS.MCP);
