import { stampHash } from './evaluate.js';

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

const LABELS = Object.freeze({
  LESSON_PROPOSED: 'Lesson proposed',
  LESSON_EDITED: 'Lesson edited',
  LESSON_CONFIRMED: 'Lesson confirmed',
  LESSON_REJECTED: 'Lesson rejected',
  LESSON_RETIRED: 'Lesson retired',
  LESSON_SOURCE_ADDED: 'Lesson confirmed by another incident',
  CHECK_ATTESTED: 'Check attested',
  ATTESTATION_WITHDRAWN: 'Attestation withdrawn',
  CLEARANCE_APPROVED: 'Work item approved',
  CLEARANCE_REVOKED: 'Approval revoked',
  CLEARANCE_EXPIRED: 'Approval expired',
  SETTING_CHANGED: 'Setting changed',
  SAMPLE_DATA_LOADED: 'Sample data loaded',
  AI_ACCESS: 'AI client request',
  COMPANION_REQUEST: 'Bitbucket companion request',
});

const EXTRACTORS = Object.freeze({ 'rules-v1': 'from the description, by rules', manual: 'written by hand', rovo: 'drafted by the Rovo agent' });
const PURPOSES = Object.freeze({ postmortem: 'incident text for drafting lessons', draft: 'lessons drafted by the agent' });
// For the drafting purposes the decision words differ from the status ones.
const DRAFT_WORDS = Object.freeze({
  postmortem: { SENT: 'text sent', DENIED: 'refused' },
  draft: { SENT: 'proposals stored', DENIED: 'refused' },
});
const REASONS = Object.freeze({ NOT_ALLOWED: 'no permission to edit the work item' });

const versionList = (versions) =>
  Object.entries(versions ?? {})
    .map(([component, version]) =>
      (version && typeof version === 'object' ? `${component} v${version.before} → v${version.after}` : `${component} v${version}`))
    .join(', ');

const detailOf = (action, detail) => {
  const value = detail ?? {};
  switch (action) {
    case 'LESSON_PROPOSED':
      return [EXTRACTORS[value.extractor] ?? '', value.replaces ? `to replace "${value.replaces}"` : ''].filter(Boolean).join('; ');
    case 'LESSON_CONFIRMED':
      return value.versions ? `Knowledge version now ${versionList(value.versions)}` : (value.components ?? []).join(', ');
    case 'LESSON_REJECTED':
      return (value.components ?? []).join(', ');
    case 'LESSON_RETIRED':
      return [(value.components ?? []).join(', '), value.replacedBy ? `replaced by "${value.replacedBy}"` : ''].filter(Boolean).join('; ');
    case 'LESSON_SOURCE_ADDED':
      return [
        value.lesson ? `"${value.lesson}"` : '',
        Number.isInteger(value.incidents) ? `now confirmed by ${value.incidents} incidents` : '',
      ].filter(Boolean).join('; ');
    case 'CHECK_ATTESTED':
    case 'ATTESTATION_WITHDRAWN': {
      // Entries written before the names were recorded carry only the check ID.
      const what = [value.check ? `"${value.check}"` : '', value.lesson ? `from the lesson "${value.lesson}"` : ''].filter(Boolean).join(' ');
      const evidence = action === 'CHECK_ATTESTED' && value.evidence ? `evidence: ${value.evidence}` : '';
      return [what, evidence].filter(Boolean).join('; ');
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
        value.notice === 'COMMENTED' ? 'comment posted' : '',
      ].filter(Boolean).join('; ');
    case 'SETTING_CHANGED':
      if (value.setting === 'allowSelfApproval') return `Self-approval ${value.value ? 'allowed' : 'not allowed'}`;
      if (value.setting === 'privacyLevel') return `Privacy level of project ${value.projectKey ?? value.projectId} set to ${value.value}`;
      if (value.setting === 'companionSecret') return value.value ? 'Bitbucket pairing code generated; earlier codes no longer work' : 'Bitbucket pairing revoked';
      return String(value.setting ?? '');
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
        PURPOSES[value.purpose] ?? '',
        value.level,
        DRAFT_WORDS[value.purpose]?.[value.decision] ?? DECISION_WORDS[value.decision] ?? value.decision,
        REASONS[value.reason] ?? '',
        Number.isInteger(value.created) ? `${value.created} proposed, ${value.duplicates ?? 0} already there` : '',
        value.failed ? 'the rest failed' : '',
        Number.isInteger(value.bytes) ? `${value.bytes} characters` : '',
      ].filter(Boolean).join('; ');
    default:
      return '';
  }
};

// entry: { action, actor, detail } as recentAudit() returns it.
export const describeAudit = (entry) => ({
  label: LABELS[entry.action] ?? entry.action,
  detail: detailOf(entry.action, entry.detail),
  by: entry.actor
    ? 'user'
    : APP_ACTIONS.has(entry.action) ? 'app' : COMPANION_ACTIONS.has(entry.action) ? 'companion' : UNNAMED_ACTIONS.has(entry.action) ? 'unnamed' : 'former-user',
});
