import { CELL_LABELS, ROW_LABELS } from './access.js';
import { parseModel, parseRoute, routeWords, UNDECLARED_ROUTE } from './declared.js';
import { stampHash } from './evaluate.js';
import { FINDING_LABELS } from './input.js';

// How the admin page shows an audit log entry. The log stores codes,
// identifiers and the names of what was decided (components, checks, lessons);
// this turns them into a short line for people.

// Actions that Lessonlock itself performs. Their actor is always empty. An AI
// client request has an empty actor when the platform does not name the user
// (MCP calls). Any other entry with an empty actor belongs to an account that
// was closed and erased by the personal data job.
const APP_ACTIONS = new Set(['CLEARANCE_EXPIRED']);
const UNNAMED_ACTIONS = new Set(['AI_ACCESS']);
// Requests of the Bitbucket companion app come over a web trigger, which
// carries no user at all.
const COMPANION_ACTIONS = new Set(['COMPANION_REQUEST']);

const CLIENTS = Object.freeze({ rovo: 'Rovo agent', mcp: 'External AI client (MCP)' });
const DECISION_WORDS = Object.freeze({ SENT: 'full status sent', MINIMIZED: 'status code and counts only', DENIED: 'denied' });

// What an MCP client declared about its model (N1), for an entry that carries
// a route: "model qwen2.5:7b, on the user's machine (declared, not verified)",
// "model not named, …" or "model not declared". Entries without a route
// (the Rovo agent, older entries) say nothing.
// A decision where a declared row of the AI access table gave more than the
// external row would have (decision P; 'host-local' in entries written under
// N2). The route it relied on is declared, never verified; declaredNote says so.
const WIDENED_WORDS = Object.freeze({
  internal: "more than an external client: the admin's AI access for a declared internal model",
  local: "more than an external client: the admin's AI access for a declared model on the user's machine",
  'host-local': "widened by the admin's policy for a declared model on the user's machine",
});

const accessChange = (value) => {
  if (value.reset) return 'AI access reset to the defaults';
  const row = ROW_LABELS[value.row] ?? value.row;
  if (value.sameAsExternal) return `AI access: ${row} now the same as external AI clients`;
  if (value.ownLevels) return `AI access: ${row} now have levels of their own, starting from the external AI clients' ones`;
  return `AI access: ${row} at ${value.level}: ${CELL_LABELS[value.from] ?? value.from} → ${CELL_LABELS[value.to] ?? value.to}`;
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
  SETTING_CHANGED: 'Setting changed',
  SAMPLE_DATA_LOADED: 'Sample data loaded',
  AI_ACCESS: 'AI client request',
  COMPANION_REQUEST: 'Bitbucket companion request',
  EXPORT: 'Data exported',
});

const EXTRACTORS = Object.freeze({
  'rules-v1': 'from the description, by rules',
  manual: 'written by hand',
  rovo: 'drafted by the Rovo agent',
  mcp: 'drafted through an MCP client',
});
const PURPOSES = Object.freeze({ postmortem: 'incident text for drafting lessons', draft: 'lessons drafted by an AI client' });
// For the drafting purposes the decision words differ from the status ones.
const DRAFT_WORDS = Object.freeze({
  postmortem: { SENT: 'text sent', DENIED: 'refused' },
  draft: { SENT: 'proposals stored', DENIED: 'refused' },
});
const REASONS = Object.freeze({
  NOT_ALLOWED: 'no permission to edit the work item',
  DISABLED: 'AI assistants switched off by an admin',
  CAP: 'daily AI limit reached',
  SETTING_INVALID: 'an AI setting is not valid, so every AI request is refused until an admin sets it again',
});
// The AI control settings by name, for a refusal that names invalid ones.
const AI_SETTING_WORDS = Object.freeze({
  aiEnabled: 'AI assistants switch',
  aiRovoEnabled: 'Rovo agent switch',
  aiMcpEnabled: 'external AI clients switch',
  aiDailyCap: 'daily AI limit',
});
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
});

const findings = (kinds) => (kinds ?? []).map((kind) => FINDING_LABELS[kind] ?? kind).join(', ');
const personalNote = (value) => (value.personal?.length ? `possible personal data: ${findings(value.personal)}` : '');

const versionList = (versions) =>
  Object.entries(versions ?? {})
    .map(([component, version]) =>
      (version && typeof version === 'object' ? `${component} v${version.before} → v${version.after}` : `${component} v${version}`))
    .join(', ');

const detailOf = (action, detail) => {
  const value = detail ?? {};
  switch (action) {
    case 'LESSON_PROPOSED':
      return [
        EXTRACTORS[value.extractor] ?? '',
        value.grounded === true ? 'found in the postmortem' : value.grounded === false ? 'not in the postmortem'
          : value.grounding === 'not-checked' ? 'not checked against the postmortem' : '',
        declaredNote(value),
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
        value.selfConfirmed ? 'self-confirmed by the proposer' : '',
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
      if (value.setting === 'privacyLevel') return `Privacy level of project ${value.projectKey ?? value.projectId} set to ${value.value}`;
      if (value.setting === 'defaultPrivacyLevel') return `Privacy level of projects without their own set to ${value.value}`;
      if (value.setting === 'aiAccess') return accessChange(value);
      // Entries written under N2, before the AI access table (P).
      if (value.setting === 'trustInternal') return `MCP clients that declare an internal model ${value.value ? 'trusted' : 'no longer trusted'} in project ${value.projectKey ?? value.projectId}`;
      if (value.setting === 'trustHostLocal') return `Drafts by a model on the user's machine ${value.value ? 'allowed' : 'no longer allowed'} in project ${value.projectKey ?? value.projectId}`;
      if (Object.hasOwn(AI_SWITCHES, value.setting ?? '')) return `${AI_SWITCHES[value.setting]} ${value.value ? 'allowed' : 'switched off'}`;
      if (value.setting === 'aiDailyCap') return value.value ? `Daily AI limit set to ${value.value} requests` : 'Daily AI limit removed';
      if (value.setting === 'aiPrice') return `Price of ${value.model} set to $${value.input} input, $${value.output} output per 1M tokens`;
      if (value.setting === 'aiPriceRemoved') return `Price of ${value.model} removed`;
      if (value.setting === 'aiMonthlyBudget') return value.value ? `Monthly AI budget set to $${value.value}` : 'Monthly AI budget removed';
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
        value.code === 'NOT_FOUND' ? 'work item not found: reason code withheld' : `reason code ${value.code} sent`,
      ].filter(Boolean).join('; ');
    case 'AI_ACCESS':
      return [
        CLIENTS[value.client] ?? value.client,
        declaredNote(value),
        PURPOSES[value.purpose] ?? '',
        value.level,
        DRAFT_WORDS[value.purpose]?.[value.decision] ?? DECISION_WORDS[value.decision] ?? value.decision,
        WIDENED_WORDS[value.widened] ?? '',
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
const unnamedByDetail = (entry) =>
  (entry.action === 'LESSON_PROPOSED' && entry.detail?.extractor === 'mcp') ||
  (entry.action === 'LESSON_BLOCKED' && entry.detail?.path === 'mcp');

// entry: { action, actor, detail } as recentAudit() returns it.
export const describeAudit = (entry) => ({
  label: LABELS[entry.action] ?? entry.action,
  detail: detailOf(entry.action, entry.detail),
  by: entry.actor
    ? 'user'
    : APP_ACTIONS.has(entry.action) ? 'app'
      : COMPANION_ACTIONS.has(entry.action) ? 'companion'
        : (UNNAMED_ACTIONS.has(entry.action) || unnamedByDetail(entry)) ? 'unnamed' : 'former-user',
});
