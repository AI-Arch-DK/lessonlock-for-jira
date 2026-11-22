// Who may approve a work item, send it back from review and revoke its
// approval (decision S3, 2026-11-09; revoking since 2026-11-22). By default anyone who may edit it (EDIT_ISSUES), as before; a
// Jira admin may instead require one Jira permission on the work item, from a
// short list that permission schemes already grant to reviewers and release
// managers. The person's permission is asked of Jira as that person
// (mypermissions), so the project's own permission scheme decides who has it.
// With a permission chosen, it replaces Edit issues for approving, sending
// back and revoking: a release manager who may resolve but not edit can
// approve and revoke. The assignee rule (decision O) applies either way.
// Everything else (attesting, proposing and deciding lessons) still needs
// Edit issues. Pure.

export const APPROVER_PERMISSIONS = Object.freeze({
  RESOLVE_ISSUES: 'Resolve issues',
  CLOSE_ISSUES: 'Close issues',
  TRANSITION_ISSUES: 'Transition issues',
  ADMINISTER_PROJECTS: 'Administer projects',
});

const EDIT = 'EDIT_ISSUES';

// A stored value that cannot be read: approval falls back to the strictest
// choice on the list, never to "anyone who may edit" (fail closed), and the
// admin page says so.
export const FALLBACK_APPROVER = 'ADMINISTER_PROJECTS';

// The admin's choice: { ok: true, permission } with null for the default, or
// { ok: false, message }.
export const parseApproverPermission = (value) => {
  if (value === null || value === undefined || value === '' || value === EDIT) return { ok: true, permission: null };
  if (typeof value === 'string' && Object.hasOwn(APPROVER_PERMISSIONS, value)) return { ok: true, permission: value };
  return { ok: false, message: 'Choose anyone who may edit the work item, or one of the listed Jira permissions.' };
};

// The stored value as the readers use it: { permission, invalid }. Nothing
// stored → the default (permission null). A value that cannot be read or is
// not on the list → FALLBACK_APPROVER, with invalid true.
export const readApproverPermission = (stored) => {
  if (stored === undefined || stored === null) return { permission: null, invalid: false };
  const parsed = parseApproverPermission(stored);
  if (!parsed.ok || parsed.permission === null) return { permission: FALLBACK_APPROVER, invalid: true };
  return { permission: parsed.permission, invalid: false };
};

// The one Jira permission a reviewer needs, to ask mypermissions for.
export const reviewPermission = (permission) => permission ?? EDIT;

// Whether the person may approve, send back and revoke, from mypermissions' answer
// ({ [key]: boolean }); a missing key is a no.
export const mayReview = (permission, granted) => granted?.[reviewPermission(permission)] === true;

// The rule in words, for the panel, the refusal, the admin page and the audit
// log.
export const approverWords = (permission) =>
  (permission ? `people with the Jira permission ${APPROVER_PERMISSIONS[permission] ?? permission} on the work item` : 'anyone who may edit the work item');

// The refusal, naming the work item and the rule.
export const notApproverMessage = (permission, key) =>
  `On this site only ${approverWords(permission)} may approve ${key ?? 'it'}, send it back or revoke its approval (a Lessonlock admin setting).` +
  ' Ask someone who has it, or a Jira admin.';

// The choices for the admin page, the default first.
export const APPROVER_OPTIONS = Object.freeze([
  { value: EDIT, label: 'Anyone who may edit the work item (default)' },
  ...Object.entries(APPROVER_PERMISSIONS).map(([value, name]) => ({ value, label: `People with ${name} on the work item` })),
]);
