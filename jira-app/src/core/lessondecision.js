// Two people for every lesson decision that changes what the gate checks
// (code review of 2026-12-21; owner, the same day). Pure: no Forge imports.
//
// Confirm: the proposal is confirmed as the panel showed it (its revision,
// v030), by a person who did not write that version, unless an admin allows
// one person to confirm their own proposals (decision O). The person who
// wrote it is the one who edited it last or, if nobody edited it, the one who
// proposed it: after B edits A's proposal, A may confirm it and B may not
// (owner, 2026-12-21), so two people have read the text that is confirmed.
// Who edited last comes from the audit log (LESSON_EDITED, with the revision
// it saved since 4.6.0): no new column.
//
// Retire: only a person who administers the project of the incident the
// lesson came from (Administer Projects, asked of Jira as the person), since
// retiring takes the lesson's checks away everywhere. Retiring through a
// confirmed replacement is the two-person path for everyone else.
import { confirmationDecision } from './evaluate.js';
import { InputError } from './input.js';

// The revision of the proposal the panel showed when the person pressed
// Confirm: a non-negative whole number. Missing or anything else is refused,
// never read as "no check": a confirmation that cannot say which version it is
// for confirms nothing (the panel and the resolvers ship together).
export const parseConfirmRevision = (value) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new InputError('INVALID_INPUT', 'This confirmation does not say which version of the proposal it is for. Reload the panel and confirm it again.');
  }
  return value;
};

const revisionOf = (entry) => {
  const revision = entry?.detail?.revision;
  return Number.isSafeInteger(revision) && revision > 0 ? revision : null;
};

const timeOf = (entry) => {
  const time = Date.parse(entry?.at ?? '');
  return Number.isFinite(time) ? time : 0;
};

// The last edit of a proposal on record, from its LESSON_EDITED entries in
// any order: the one that saved the highest revision; entries written before
// 4.6.0 carry no revision, so without any that does, the newest one (by time,
// then ID). { editor, revision } with the editor's account ID (null once the
// account was erased) and the revision it saved (null for an older entry);
// null when no edit is on record.
export const lastEditOf = (entries) => {
  const edits = Array.isArray(entries) ? entries.filter((entry) => entry && typeof entry === 'object') : [];
  if (!edits.length) return null;
  const withRevision = edits.filter((entry) => revisionOf(entry) !== null);
  const last = withRevision.length
    ? withRevision.reduce((best, entry) => (revisionOf(entry) > revisionOf(best) ? entry : best))
    : edits.reduce((best, entry) => {
      const [time, bestTime] = [timeOf(entry), timeOf(best)];
      return time > bestTime || (time === bestTime && Number(entry.id) > Number(best.id)) ? entry : best;
    });
  return { editor: typeof last.actor === 'string' && last.actor ? last.actor : null, revision: revisionOf(last) };
};

// How the version being confirmed (its revision) stands against the last
// edit on record:
// - CURRENT: the last recorded edit saved this version, or the proposal was
//   never edited (revision 0), or the last recorded edit predates 4.6.0;
// - NEWER: an edit on record saved a later version than the one shown, so
//   the panel showed an older one (the confirmation's UPDATE refuses it too);
// - UNRECORDED: the version moved past every recorded edit: an edit is being
//   saved right now, or one failed after it claimed the proposal, so who made
//   it is not known (fails closed: nobody confirms it until it is edited and
//   saved again).
export const editStanding = ({ lastEdit, revision }) => {
  const recorded = lastEdit?.revision ?? null;
  if (recorded !== null && recorded > revision) return 'NEWER';
  if (revision > 0 && (lastEdit === null || lastEdit === undefined || (recorded !== null && recorded < revision))) return 'UNRECORDED';
  return 'CURRENT';
};

// Whether this person may confirm the proposal as shown (revision): the
// version first, then the rule of decision O applied to whoever wrote the
// version shown — the last editor on record or, with no edit on record (or
// one whose editor's account was erased), the proposer. selfConfirmed marks a
// confirmation the switch let through, as before; editedLast says it was the
// last editor's rather than the proposer's.
export const confirmDecision = ({ proposer, lastEdit, revision, confirmer, allowSelfApproval }) => {
  const standing = editStanding({ lastEdit, revision });
  if (standing === 'NEWER') return { ok: false, code: 'EDITED_MEANWHILE' };
  if (standing === 'UNRECORDED') return { ok: false, code: 'EDIT_NOT_RECORDED' };
  const editor = lastEdit?.editor ?? null;
  if (!editor) return { ...confirmationDecision({ proposer, confirmer, allowSelfApproval }), editedLast: false };
  if (editor !== confirmer) return { ok: true, code: null, selfConfirmed: false, editedLast: false };
  // The confirmer wrote the version shown: as its proposer, or as the person
  // who edited someone else's proposal.
  const asProposer = editor === proposer;
  if (!allowSelfApproval) return { ok: false, code: asProposer ? 'SELF_CONFIRMATION_NOT_ALLOWED' : 'EDITOR_CONFIRMATION_NOT_ALLOWED' };
  return { ok: true, code: null, selfConfirmed: true, editedLast: !asProposer };
};

// What the panel needs to close Confirm for this viewer before they press it;
// the server decides again on the press (confirmDecision). editedByOther
// opens Confirm for a proposer whose proposal someone else edited last.
export const confirmView = ({ lastEdit, revision, viewer }) => ({
  editedLast: Boolean(lastEdit?.editor) && lastEdit.editor === viewer,
  editedByOther: Boolean(lastEdit?.editor) && lastEdit.editor !== viewer,
  editUnrecorded: Number.isSafeInteger(revision) && editStanding({ lastEdit, revision }) === 'UNRECORDED',
});

// Whether this person may retire a confirmed lesson directly.
export const retireDecision = ({ isProjectAdmin }) =>
  (isProjectAdmin === true ? { ok: true, code: null } : { ok: false, code: 'RETIRE_NOT_PROJECT_ADMIN' });

// The panel's words when the server refuses a confirmation because the
// proposal changed after the panel showed it (the panel reloads after every
// refusal, so the person then sees the new version).
export const CONFIRM_STALE_MESSAGE =
  'Someone edited this proposal after the panel showed it to you, so it was not confirmed. The panel now shows their version: read it, and confirm it if it is right.';
