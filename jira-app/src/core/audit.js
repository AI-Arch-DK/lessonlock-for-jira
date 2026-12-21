import { changedFlags, FLAG_LABELS, FLAGS, FOLLOW, LEGACY_CELL_LABELS, ROW_LABELS, VARIANT_LABELS, VARIANTS, variantOf } from './access.js';
import { RECIPIENTS } from './appaccess.js';
import { approverWords } from './approver.js';
import { lessonScopeWords } from './scope.js';
import { parseModel, parseRoute, routeWords, UNDECLARED_ROUTE } from './declared.js';
import { GATEWAY_KIND_LABELS } from './gateway.js';
import { describeIncidentMarkers } from './incident.js';
import { parsePage } from './confluence.js';
import { stampHash } from './evaluate.js';
import { FINDING_LABELS } from './input.js';

// How the admin page shows an audit log entry. The log stores codes,
// identifiers and the names of what was decided (components, checks, lessons);
// this turns them into a short line for people.

// Actions that Lessonlock itself performs. Their actor is always empty. An AI
// client request has an empty actor when the platform does not name the user
// (MCP calls). Any other entry with an empty actor belongs to an account that
// was closed and erased by the personal data job.
const APP_ACTIONS = new Set(['CLEARANCE_EXPIRED', 'OVERRIDE_USED']);
// A Forge LLM call names the person who pressed the button; the lessons the
// model drafted have no proposer (decision O) and are stored by the app.
const APP_EXTRACTORS = new Set(['forge-llm']);
const UNNAMED_ACTIONS = new Set(['AI_ACCESS']);
// Requests of the Bitbucket companion app come over a web trigger, which
// carries no user at all.
const COMPANION_ACTIONS = new Set(['COMPANION_REQUEST']);

const CLIENTS = Object.freeze({ rovo: 'Rovo agent', mcp: 'External AI client (MCP)' });
// An MCP request signed by a registered local AI gateway (decision Q) is not
// an external client's: the entry names the gateway right after.
const clientWords = (value) =>
  (value.client === 'mcp' && value.attestation === 'valid' ? 'AI client through MCP' : CLIENTS[value.client] ?? value.client);
const DECISION_WORDS = Object.freeze({ SENT: 'full status sent', MINIMIZED: 'status code and counts only', DENIED: 'denied' });

// What an MCP client declared about its model (N1), for an entry that carries
// a route: "model qwen2.5:7b, on the user's machine (declared, not verified)",
// "model not named, …" or "model not declared". Entries without a route
// (the Rovo agent, older entries) say nothing.
// A decision where a client got more than its baseline (decision P): a
// declared row of the level table more than an external client would have,
// or a project's adjustments more than the level table ('host-local' in
// entries written under N2). A declared route is never verified;
// declaredNote says so.
const WIDENED_WORDS = Object.freeze({
  internal: "more than an external client: the admin's AI access for a declared internal model",
  local: "more than an external client: the admin's AI access for a declared model on the user's machine",
  // Since decision Q only a valid gateway signature gives these rows.
  'signed:internal': "more than an external client: the admin's AI access for a gateway inside the organisation",
  'signed:local': "more than an external client: the admin's AI access for a gateway on the user's machine",
  adjusted: "more than the level's defaults: AI access adjusted for the project by an admin",
  'host-local': "widened by the admin's policy for a declared model on the user's machine",
});

// A local AI gateway's signature on an MCP request (decision Q): entries
// written before it carry none and say nothing.
const ATTESTATION_WORDS = Object.freeze({
  bad_format: 'not in the gateway format',
  unknown_gateway: 'unknown gateway',
  revoked: 'gateway revoked',
  expired: 'older than 5 minutes',
  bad_signature: 'signature does not match',
  replayed: 'used before',
  unavailable: 'could not be checked',
});

const attestationNote = (value) => {
  if (typeof value.attestation !== 'string') return '';
  if (value.attestation === 'valid') {
    return `signed by gateway "${value.gateway ?? value.gatewayId}" (${(GATEWAY_KIND_LABELS[value.gatewayKind] ?? value.gatewayKind ?? '').toLowerCase()})`;
  }
  if (value.attestation === 'missing') return 'attestation missing: decided as an external client';
  const reason = value.attestation.startsWith('invalid:') ? value.attestation.slice('invalid:'.length) : value.attestation;
  return `attestation invalid (${ATTESTATION_WORDS[reason] ?? reason}): decided as an external client`;
};

const widenedWords = (value) =>
  (value.attestation === 'valid' && WIDENED_WORDS[`signed:${value.widened}`]) || WIDENED_WORDS[value.widened] || '';

// The first AI access table (cells), for its entries.
const accessChange = (value) => {
  if (value.reset) return 'AI access reset to the defaults';
  const row = ROW_LABELS[value.row] ?? value.row;
  if (value.sameAsExternal) return `AI access: ${row} now the same as external AI clients`;
  if (value.ownLevels) return `AI access: ${row} now have levels of their own, starting from the external AI clients' ones`;
  return `AI access: ${row} at ${value.level}: ${LEGACY_CELL_LABELS[value.from] ?? value.from} → ${LEGACY_CELL_LABELS[value.to] ?? value.to}`;
};

const variantWords = (variant) => VARIANT_LABELS[variant] ?? String(variant);
// "names on, incident text off" for the flags that differ.
const flagWords = (from, to) =>
  changedFlags(from, to).map((flag) => `${FLAG_LABELS[flag]} ${VARIANTS[to]?.[flag] ? 'on' : 'off'}`).join(', ');

// The level table (decision P, revised).
const levelsChange = (value) => {
  if (value.reset) return 'AI access reset to the defaults';
  const row = ROW_LABELS[value.row] ?? value.row;
  if (value.sameAsExternal) return `AI access: ${row} now the same as external AI clients`;
  if (value.ownLevels) return `AI access: ${row} now have levels of their own, starting from the external AI clients' ones`;
  const flags = flagWords(value.from, value.to);
  return `AI access: ${row} at ${value.level}: ${variantWords(value.from)} → ${variantWords(value.to)}${flags ? ` (${flags})` : ''}`;
};

// A project's adjustments: one client changed, or all of them back to the
// level's defaults (by the admin, or because the project's level changed).
const RESET_CAUSES = Object.freeze({
  privacyLevel: 'its privacy level changed',
  defaultPrivacyLevel: 'the privacy level of projects without their own changed',
});

const projectAccessChange = (value) => {
  const project = value.projectKey ?? value.projectId;
  if (value.reset) {
    const cause = RESET_CAUSES[value.cause];
    return `AI access of ${project} reset to the ${value.level} defaults${cause ? `: ${cause}` : ''}`;
  }
  const row = ROW_LABELS[value.row] ?? value.row;
  const side = (variant) => (variant === FOLLOW ? `Follows ${value.level} (${variantWords(value.levelVariant)})` : variantWords(variant));
  const effective = (variant) => (variant === FOLLOW ? value.levelVariant : variant);
  const flags = flagWords(effective(value.from), effective(value.to));
  return `AI access of ${project} at ${value.level}: ${row}: ${side(value.from)} → ${side(value.to)}${flags ? ` (${flags})` : ''}`;
};

// What an AI request got and from where (decision P, revised): the flags,
// then the level's defaults, the project's adjustments, or how many projects
// the answer drew on.
const accessNote = (value) => {
  if (!Array.isArray(value.flags)) return '';
  const variant = variantOf(Object.fromEntries(FLAGS.map((flag) => [flag, value.flags.includes(flag)])));
  const projects = Array.isArray(value.projects) ? value.projects : [];
  const count = (source) => projects.filter((project) => project?.source === source).length;
  const total = projects.length + (Number.isInteger(value.moreProjects) ? value.moreProjects : 0);
  const where = total > 1
    ? [`${total} projects`, count('adjusted') ? `${count('adjusted')} adjusted by an admin` : '',
      count('unknown') ? `${count('unknown')} could not be read` : '', count('invalid') ? `${count('invalid')} with adjustments that are not valid` : '']
      .filter(Boolean).join(', ')
    : value.source === 'adjusted' ? 'adjusted for the project by an admin' : "the level's defaults";
  return `AI access ${variantWords(variant ?? value.flags.join(', '))} for ${ROW_LABELS[value.row] ?? value.row} (${where})`;
};

const declaredNote = (value) => {
  if (value.route === undefined) return '';
  const model = parseModel(value.model);
  const route = parseRoute(value.route);
  const withheld = value.modelWithheld === 'secret' ? 'model name withheld: it looked like a secret'
    : value.modelWithheld === 'personal' ? 'model name withheld: it held personal data' : null;
  if (!model && route === UNDECLARED_ROUTE) return withheld ?? 'model not declared';
  return `${model ? `model ${model}` : withheld ?? 'model not named'}, ${routeWords(route)} (declared, not verified)`;
};

const LABELS = Object.freeze({
  LESSON_PROPOSED: 'Lesson proposed',
  LESSON_EDITED: 'Lesson edited',
  LESSON_CONFIRMED: 'Lesson confirmed',
  LESSON_REJECTED: 'Lesson rejected',
  LESSON_RETIRED: 'Lesson retired',
  LESSON_SOURCE_ADDED: 'Lesson confirmed by another incident',
  LESSON_BLOCKED: 'Lesson not stored: it looked like it held a secret',
  CHECK_ATTESTED: 'Check attested',
  ATTESTATION_BLOCKED: 'Attestation not stored: the evidence looked like it held a secret',
  ATTESTATION_WITHDRAWN: 'Attestation withdrawn',
  CLEARANCE_APPROVED: 'Work item approved',
  CLEARANCE_REVOKED: 'Approval revoked',
  CLEARANCE_EXPIRED: 'Approval expired',
  APPROVAL_SENT_BACK: 'Sent back from review',
  OVERRIDE_GRANTED: 'Block overridden',
  OVERRIDE_USED: 'Override used',
  OVERRIDE_REVOKED: 'Override revoked',
  APP_ACCESS_REQUESTED: 'Access for the app requested',
  SETTING_CHANGED: 'Setting changed',
  SAMPLE_DATA_LOADED: 'Sample data loaded',
  AI_ACCESS: 'AI client request',
  PROVIDER_CALL: 'Forge LLM call',
  PROVIDER_REFUSED: 'Forge LLM call refused',
  COMPANION_REQUEST: 'Bitbucket companion request',
  EXPORT: 'Data exported',
});

const EXTRACTORS = Object.freeze({
  'rules-v1': 'from the description, by rules',
  manual: 'written by hand',
  rovo: 'drafted by the Rovo agent',
  mcp: 'drafted through an MCP client',
  'forge-llm': 'drafted by Atlassian-hosted Claude (Forge LLM)',
  confluence: 'quoted from a Confluence page',
  review: 'from a review',
});
const PURPOSES = Object.freeze({ postmortem: 'incident text for drafting lessons', draft: 'lessons drafted by an AI client', setup: 'setup status for an administrator' });
// For the drafting purposes the decision words differ from the status ones.
const DRAFT_WORDS = Object.freeze({
  postmortem: { SENT: 'text sent', DENIED: 'refused' },
  draft: { SENT: 'proposals stored', DENIED: 'refused' },
  setup: { SENT: 'setup status sent', DENIED: 'refused' },
});
const REASONS = Object.freeze({
  NOT_ALLOWED: 'no permission to edit the work item',
  NOT_ADMIN: 'not a Jira administrator',
  DISABLED: 'AI assistants switched off by an admin',
  CAP: 'daily AI limit reached',
  SETTING_INVALID: 'an AI setting is not valid, so every AI request is refused until an admin sets it again',
  PROJECT_OFF: 'this AI client is switched off for the project by an admin',
  PROJECT_NO_TEXT: 'the incident text is not granted to this AI client in the project by an admin',
  PROJECT_SETTING_INVALID: "the project's AI access adjustments are not valid, so requests about it are refused until an admin resets them",
  SOURCE_UNKNOWN: 'a project the answer draws on could not be read',
});
// The AI control settings by name, for a refusal that names invalid ones.
const AI_SETTING_WORDS = Object.freeze({
  aiEnabled: 'AI assistants switch',
  aiRovoEnabled: 'Rovo agent switch',
  aiMcpEnabled: 'external AI clients switch',
  aiDailyCap: 'daily AI limit',
  aiAccess: 'first AI access table',
  aiAccessLevels: 'AI access table',
});
// Why a Forge LLM call was refused, and how it ended (core/forgellm.js).
const PROVIDER_REFUSALS = Object.freeze({
  'DISABLED:site': 'AI switched off on the site by an admin',
  'DISABLED:provider': 'Forge LLM drafting switched off by an admin',
  'CAP:provider': 'daily limit of Forge LLM calls reached',
  'CAP:ai': 'daily AI limit reached',
  SEALED: 'the project is SEALED: its text never goes to a model',
  SETTING_INVALID: 'an AI setting is not valid, so the call is refused until an admin sets it again',
});
const PROVIDER_OUTCOMES = Object.freeze({
  OK: 'answered',
  EMPTY: 'answered with no lessons: nothing stored',
  MALFORMED: 'answer not in the expected form: nothing stored',
  ERROR: 'the call failed: nothing stored',
  STORE_FAILED: 'storing the lessons failed part way',
});
const FORGE_LLM_SETTING_WORDS = Object.freeze({ forgeLlmEnabled: 'Forge LLM switch', forgeLlmDailyCap: 'daily limit of Forge LLM calls' });

// A queued job reads the level again when it runs (core/forgellm.js
// runDraftJob): queuedLevel is what the button saw when it differs, moved
// that the incident is in another project now, unreadable that the app could
// not read the incident then, so its level counts as SEALED.
const providerRefusal = (value) =>
  [
    value.model ? `model ${value.model}` : '',
    value.level ?? '',
    typeof value.queuedLevel === 'string' ? `${value.queuedLevel} when the button was pressed` : '',
    value.moved === true ? 'the incident moved to another project after the button was pressed' : '',
    value.unreadable === true
      ? 'the app could not read the incident when the job ran, so its project is unknown and counts as SEALED'
      : PROVIDER_REFUSALS[value.scope ? `${value.reason}:${value.scope}` : value.reason] ?? PROVIDER_REFUSALS[value.reason] ?? value.reason ?? '',
    Array.isArray(value.settings) && value.settings.length
      ? `invalid: ${value.settings.map((key) => FORGE_LLM_SETTING_WORDS[key] ?? AI_SETTING_WORDS[key] ?? key).join(', ')}`
      : '',
    value.stage === 'run' ? 'refused when the queued job ran: nothing was sent' : '',
  ].filter(Boolean).join('; ');

const providerCall = (value) =>
  [
    value.model ? `model ${value.model}` : '',
    value.fallback === true ? `fallback: ${value.primaryModel ?? 'the first model'} was not available${Number.isInteger(value.primaryStatus) ? ` (status ${value.primaryStatus})` : ''}` : '',
    value.level ?? '',
    PROVIDER_OUTCOMES[value.outcome] ?? value.outcome ?? '',
    Number.isInteger(value.tokensIn) ? `${value.tokensIn} tokens in, ${value.tokensOut ?? 0} out` : '',
    Number.isInteger(value.ms) ? `${value.ms} ms` : '',
    Number.isInteger(value.status) ? `status ${value.status}` : '',
    Number.isInteger(value.created) ? `${value.created} proposed, ${value.duplicates ?? 0} already there` : '',
    value.blocked ? `${value.blocked} not stored: secret found` : '',
    Number.isInteger(value.found)
      ? `${value.found} found in the postmortem, ${value.notFound ?? 0} written by the model${value.unchecked ? `, ${value.unchecked} not checked` : ''}`
      : '',
    value.injection ? 'the incident text holds lines that give an AI orders' : '',
  ].filter(Boolean).join('; ');

const AI_SWITCHES = Object.freeze({
  aiEnabled: 'AI assistants',
  aiRovoEnabled: 'The Lessonlock agent in Rovo',
  aiMcpEnabled: 'External AI clients (MCP)',
});
// Where a blocked text came from.
const BLOCKED_PATHS = Object.freeze({
  'rules-v1': 'proposed from the description, by rules',
  manual: 'written by hand',
  edit: 'edit of a proposed lesson',
  replace: 'replacement of a confirmed lesson',
  link: 'quote of a further incident',
  rovo: 'drafted by the Rovo agent',
  mcp: 'drafted through an MCP client',
  'forge-llm': 'drafted by Atlassian-hosted Claude (Forge LLM)',
  confluence: 'quoted from a Confluence page',
  review: 'reason for sending a work item back',
  override: 'reason for overriding a block',
});

// The Confluence page of a lesson proposed from one (decision R): "page 123
// in space ENG; 161 characters quoted". The audit keeps no quote.
const pageNote = (value) => {
  if (value.extractor !== 'confluence' || !value.page) return '';
  const page = parsePage(JSON.stringify(value.page));
  const space = page?.personal ? ' in a personal space' : page?.spaceKey ? ` in space ${page.spaceKey}` : '';
  return [
    page ? `${page.contentType === 'blogpost' ? 'blog post' : 'page'} ${page.contentId}${space}` : '',
    Number.isInteger(value.quoteLength) ? `${value.quoteLength} characters quoted` : '',
  ].filter(Boolean).join('; ');
};

const findings = (kinds) => (kinds ?? []).map((kind) => FINDING_LABELS[kind] ?? kind).join(', ');
const personalNote = (value) => (value.personal?.length ? `possible personal data: ${findings(value.personal)}` : '');

const versionList = (versions) =>
  Object.entries(versions ?? {})
    .map(([component, version]) =>
      (version && typeof version === 'object' ? `${component} v${version.before} → v${version.after}` : `${component} v${version}`))
    .join(', ');

// The expired approval a send-back ended, named as Revoke names one.
const endedApprovalNote = (ended) => {
  const parts = [ended.stamp ? `stamp ${ended.stamp}` : '', versionList(ended.versions) && `approved at ${versionList(ended.versions)}`].filter(Boolean);
  return parts.length ? ` (${parts.join(', ')})` : '';
};

const detailOf = (action, detail) => {
  const value = detail ?? {};
  switch (action) {
    case 'LESSON_PROPOSED':
      return [
        EXTRACTORS[value.extractor] ?? '',
        value.grounded === true ? 'found in the postmortem' : value.grounded === false ? 'not in the postmortem'
          : value.grounding === 'not-checked' ? 'not checked against the postmortem' : '',
        declaredNote(value),
        pageNote(value),
        value.replaces ? `to replace "${value.replaces}"` : '',
        personalNote(value),
      ].filter(Boolean).join('; ');
    case 'LESSON_EDITED':
      return personalNote(value);
    case 'LESSON_BLOCKED':
      return [
        BLOCKED_PATHS[value.path] ?? value.path,
        findings(value.kinds),
        value.fields?.length ? `in ${value.fields.join(', ')}` : '',
        value.count > 1 ? `${value.count} lessons not stored` : '',
        value.rationale ? 'root cause not stored' : '',
      ].filter(Boolean).join('; ');
    case 'LESSON_CONFIRMED':
      return [
        value.versions ? `Knowledge version now ${versionList(value.versions)}` : (value.components ?? []).join(', '),
        value.selfConfirmed ? (value.editedLast ? 'self-confirmed by the person who edited it last' : 'self-confirmed by the proposer') : '',
      ].filter(Boolean).join('; ');
    case 'LESSON_REJECTED':
      return (value.components ?? []).join(', ');
    case 'LESSON_RETIRED':
      return [(value.components ?? []).join(', '), value.replacedBy ? `replaced by "${value.replacedBy}"` : ''].filter(Boolean).join('; ');
    case 'LESSON_SOURCE_ADDED':
      return [
        value.lesson ? `"${value.lesson}"` : '',
        Number.isInteger(value.incidents) ? `now confirmed by ${value.incidents} incidents` : '',
        personalNote(value),
      ].filter(Boolean).join('; ');
    case 'CHECK_ATTESTED':
    case 'ATTESTATION_WITHDRAWN':
    case 'ATTESTATION_BLOCKED': {
      // Entries written before the names were recorded carry only the check ID.
      const what = [value.check ? `"${value.check}"` : '', value.lesson ? `from the lesson "${value.lesson}"` : ''].filter(Boolean).join(' ');
      const evidence = action === 'CHECK_ATTESTED' && value.evidence ? `evidence: ${value.evidence}` : '';
      // A refused attestation names the kinds found; its text was never kept.
      const blocked = action === 'ATTESTATION_BLOCKED' ? findings(value.kinds) : '';
      return [what, evidence, blocked, personalNote(value)].filter(Boolean).join('; ');
    }
    case 'CLEARANCE_APPROVED':
      return [
        versionList(value.stamp?.components) && `Approved at ${versionList(value.stamp.components)}`,
        value.stamp ? `stamp ${stampHash(value.stamp)}` : '',
        value.selfApproved ? 'self-approved by the assignee' : '',
      ].filter(Boolean).join('; ');
    case 'APP_ACCESS_REQUESTED':
      // The app could not see the work item (S1); the request went as the
      // person's comment to the administrators named.
      return [
        value.to ? `sent to ${RECIPIENTS[value.to] ?? value.to}` : '',
        Number.isInteger(value.mentioned) ? `${value.mentioned} project ${value.mentioned === 1 ? 'administrator' : 'administrators'} mentioned` : '',
      ].filter(Boolean).join('; ');
    case 'APPROVAL_SENT_BACK':
      return [
        value.reason ? `reason: ${value.reason}` : '',
        value.lessonId ? 'proposed as a lesson' : '',
        value.notProposed === 'NOT_EDITOR' ? 'not proposed as a lesson: the reviewer may not edit the work item' : '',
        value.endedApproval ? `expired approval ended${endedApprovalNote(value.endedApproval)}` : '',
        value.comment === false ? 'the comment could not be posted' : value.comment === true ? 'comment posted' : '',
        personalNote(value),
      ].filter(Boolean).join('; ');
    case 'OVERRIDE_GRANTED':
      return [
        value.code ? `over ${value.code}` : '',
        value.reason ? `reason: ${value.reason}` : '',
        versionList(value.versions) && `at ${versionList(value.versions)}`,
        value.expiresAt ? `until ${value.expiresAt}` : '',
        value.comment === false ? 'the comment could not be posted' : value.comment === true ? 'comment posted' : '',
        personalNote(value),
      ].filter(Boolean).join('; ');
    case 'OVERRIDE_USED':
      return [value.code ? `${value.code} let through` : '', value.from && value.to ? `transition ${value.from} → ${value.to}` : ''].filter(Boolean).join('; ');
    case 'OVERRIDE_REVOKED':
      return 'before it was used';
    case 'CLEARANCE_REVOKED':
      // Entries written before the stamp was recorded have no detail.
      return [
        value.stamp ? `stamp ${value.stamp}` : '',
        versionList(value.versions) && `approved at ${versionList(value.versions)}`,
      ].filter(Boolean).join('; ');
    case 'CLEARANCE_EXPIRED':
      return [
        value.reason,
        versionList(value.versions),
        // Entries written before the stamp was recorded have none.
        value.stamp ? `stamp ${value.stamp}` : '',
        value.notice === 'COMMENTED' ? 'comment posted' : '',
      ].filter(Boolean).join('; ');
    case 'SETTING_CHANGED':
      if (value.setting === 'allowSelfApproval') return `Self-confirmation and self-approval ${value.value ? 'allowed' : 'not allowed'}`;
      if (value.setting === 'approverPermission') return `Who may approve and send back: ${approverWords(value.value)}`;
      if (value.setting === 'lessonScope') return lessonScopeWords(value.value);
      if (value.setting === 'gateSubtasks') return `The gate ${value.value === false ? 'no longer applies' : 'applies'} to sub-tasks`;
      if (value.setting === 'allowProjectAdminOverride') return `Overrides of a block by project admins ${value.value ? 'allowed' : 'not allowed'}`;
      if (value.setting === 'detectBypasses') return `Detector of transitions that bypass the gate ${value.value ? 'on: a status change without the gate is recorded as Bypassed' : 'off: it only counts status changes'}`;
      if (value.setting === 'privacyLevel') return `Privacy level of project ${value.projectKey ?? value.projectId} set to ${value.value}`;
      if (value.setting === 'defaultPrivacyLevel') return `Privacy level of projects without their own set to ${value.value}`;
      if (value.setting === 'aiAccess') return accessChange(value);
      if (value.setting === 'aiAccessLevels') return levelsChange(value);
      if (value.setting === 'incidentMarkers') {
        return value.reset ? 'Incidents: back to the default words' : `Incidents: ${describeIncidentMarkers({ types: value.types ?? [], labels: value.labels ?? [] })}`;
      }
      if (value.setting === 'aiGateway') {
        const kind = (GATEWAY_KIND_LABELS[value.kind] ?? value.kind ?? '').toLowerCase();
        return value.revoked
          ? `Local AI gateway "${value.name}" (${kind}) revoked: its signatures no longer count`
          : `Local AI gateway "${value.name}" (${kind}) added${typeof value.publicKey === 'string' ? `, public key ${value.publicKey.slice(0, 8)}…` : ''}`;
      }
      if (value.setting === 'projectAiAccess') return projectAccessChange(value);
      // Entries written under N2, before the AI access table (P).
      if (value.setting === 'trustInternal') return `MCP clients that declare an internal model ${value.value ? 'trusted' : 'no longer trusted'} in project ${value.projectKey ?? value.projectId}`;
      if (value.setting === 'trustHostLocal') return `Drafts by a model on the user's machine ${value.value ? 'allowed' : 'no longer allowed'} in project ${value.projectKey ?? value.projectId}`;
      if (Object.hasOwn(AI_SWITCHES, value.setting ?? '')) return `${AI_SWITCHES[value.setting]} ${value.value ? 'allowed' : 'switched off'}`;
      if (value.setting === 'aiDailyCap') return value.value ? `Daily AI limit set to ${value.value} requests` : 'Daily AI limit removed';
      if (value.setting === 'forgeLlmEnabled') return `Drafting with Atlassian-hosted Claude (Forge LLM) ${value.value ? 'switched on: billed to the app developer' : 'switched off'}`;
      if (value.setting === 'forgeLlmDailyCap') return value.value ? `Daily limit of Forge LLM calls set to ${value.value}` : 'Daily limit of Forge LLM calls removed';
      if (value.setting === 'aiPrice') return `Price of ${value.model} set to $${value.input} input, $${value.output} output per 1M tokens`;
      if (value.setting === 'aiPriceRemoved') return `Price of ${value.model} removed`;
      if (value.setting === 'aiMonthlyBudget') return value.value ? `Monthly AI budget set to $${value.value}` : 'Monthly AI budget removed';
      if (value.setting === 'companionKey') return `Bitbucket companion key ${value.fingerprint} (${value.label}) ${value.value ? 'added' : 'revoked'}`;
      // Entries of the first companion protocol, which used a shared code.
      if (value.setting === 'companionSecret') return value.value ? 'Bitbucket pairing code generated; earlier codes no longer work' : 'Bitbucket pairing revoked';
      return String(value.setting ?? '');
    case 'EXPORT':
      return [
        value.kind === 'audit' ? `audit log as CSV, last ${value.days} days` : value.kind === 'lessons' ? 'lessons as JSON' : value.kind,
        Number.isInteger(value.rows) ? `${value.rows} ${value.kind === 'lessons' ? 'lessons' : 'rows'}` : '',
        value.truncated ? 'cut at the limit' : '',
      ].filter(Boolean).join('; ');
    case 'SAMPLE_DATA_LOADED':
      return (value.keys ?? []).join(', ');
    case 'COMPANION_REQUEST':
      return [
        [value.workspace, value.repository].filter(Boolean).join('/'),
        value.pullRequest ? `pull request #${value.pullRequest}` : '',
        value.code === 'NOT_FOUND'
          ? 'work item not found: reason code withheld'
          : value.code === 'UNKNOWN_PROJECT'
            ? 'no such project, so not a work item key: UNKNOWN_PROJECT sent'
            : `reason code ${value.code} sent`,
        value.companion ? `key "${value.companion}"` : '',
      ].filter(Boolean).join('; ');
    case 'PROVIDER_CALL':
      return providerCall(value);
    case 'PROVIDER_REFUSED':
      return providerRefusal(value);
    case 'AI_ACCESS':
      return [
        clientWords(value),
        declaredNote(value),
        attestationNote(value),
        PURPOSES[value.purpose] ?? '',
        value.level,
        DRAFT_WORDS[value.purpose]?.[value.decision] ?? DECISION_WORDS[value.decision] ?? value.decision,
        accessNote(value),
        widenedWords(value),
        REASONS[value.reason] ?? '',
        value.reason === 'DISABLED' && value.row ? `row ${ROW_LABELS[value.row] ?? value.row} switched off` : '',
        Array.isArray(value.settings) && value.settings.length ? `invalid: ${value.settings.map((key) => AI_SETTING_WORDS[key] ?? key).join(', ')}` : '',
        Number.isInteger(value.created) ? `${value.created} proposed, ${value.duplicates ?? 0} already there` : '',
        value.blocked ? `${value.blocked} not stored: secret found` : '',
        value.failed ? 'the rest failed' : '',
        Number.isInteger(value.comments) ? `${value.comments} comment(s)` : '',
        value.secretsRemoved ? `${value.secretsRemoved} secret(s) removed before sending` : '',
        Number.isInteger(value.found)
          ? `${value.found} found in the postmortem, ${value.notFound ?? 0} written by the AI${value.unchecked ? `, ${value.unchecked} not checked` : ''}`
          : '',
        value.injection ? 'the incident text holds lines that give an AI orders' : '',
        Number.isInteger(value.bytes) ? `${value.bytes} characters` : '',
      ].filter(Boolean).join('; ');
    default:
      return '';
  }
};

// A lesson stored or refused through an MCP client has no actor either: the
// platform names no user for MCP calls, so the row says so instead of
// "a former user".
const appByDetail = (entry) =>
  (entry.action === 'LESSON_PROPOSED' && APP_EXTRACTORS.has(entry.detail?.extractor)) ||
  (entry.action === 'LESSON_BLOCKED' && APP_EXTRACTORS.has(entry.detail?.path));

const unnamedByDetail = (entry) =>
  (entry.action === 'LESSON_PROPOSED' && entry.detail?.extractor === 'mcp') ||
  (entry.action === 'LESSON_BLOCKED' && entry.detail?.path === 'mcp');

// A reason for sending a work item back or for overriding a block that held
// a secret was not a lesson: its entry says so.
const REASON_PATHS = new Set(['review', 'override']);
const labelOf = (entry) =>
  (entry.action === 'LESSON_BLOCKED' && REASON_PATHS.has(entry.detail?.path)
    ? 'Reason not stored: it looked like it held a secret'
    : LABELS[entry.action] ?? entry.action);

// entry: { action, actor, detail } as recentAudit() returns it.
export const describeAudit = (entry) => ({
  label: labelOf(entry),
  detail: detailOf(entry.action, entry.detail),
  by: entry.actor
    ? 'user'
    : (APP_ACTIONS.has(entry.action) || appByDetail(entry)) ? 'app'
      : COMPANION_ACTIONS.has(entry.action) ? 'companion'
        : (UNNAMED_ACTIONS.has(entry.action) || unnamedByDetail(entry)) ? 'unnamed' : 'former-user',
});
