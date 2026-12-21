import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import {
  confirmDecision,
  confirmView,
  editStanding,
  lastEditOf,
  parseConfirmRevision,
  retireDecision,
} from '../../src/core/lessondecision.js';

// Two people for every lesson decision that changes what the gate checks
// (code review of 2026-12-21): a confirmation is for the version shown, the
// last editor does not confirm, and retiring is a project admin's act.

const A = 'acct-a';
const B = 'acct-b';
const P = 'acct-proposer';
const edit = (actor, revision, at = '2026-12-21T10:00:00.000Z', id = 1) => ({ id, at, actor, detail: revision === undefined ? {} : { revision } });

test('a confirmation names the revision it is for: a non-negative whole number, anything else is refused', () => {
  for (const revision of [0, 1, 42]) assert.equal(parseConfirmRevision(revision), revision);
  for (const revision of [undefined, null, -1, 1.5, '3', '', [3], { value: 3 }, true, Number.NaN, Infinity, 2 ** 53]) {
    assert.throws(() => parseConfirmRevision(revision), (error) => error.code === 'INVALID_INPUT' && /which version of the proposal/.test(error.message), String(revision));
  }
});

test('the last edit on record is the one that saved the highest revision, in whatever order the entries come', () => {
  assert.equal(lastEditOf(undefined), null);
  assert.equal(lastEditOf([]), null);
  assert.deepEqual(lastEditOf([edit(A, 1)]), { editor: A, revision: 1 });
  // Seconds-resolution times and IDs that do not follow time do not decide.
  assert.deepEqual(lastEditOf([edit(B, 3, '2026-12-21T10:00:00.000Z', 1), edit(A, 2, '2026-12-21T10:00:00.000Z', 9)]), { editor: B, revision: 3 });
  // Entries written before 4.6.0 carry no revision: the newest one, by time then ID.
  assert.deepEqual(lastEditOf([edit(A, undefined, '2026-12-01T10:00:00.000Z'), edit(B, undefined, '2026-12-02T10:00:00.000Z')]), { editor: B, revision: null });
  assert.deepEqual(lastEditOf([edit(A, undefined, '2026-12-01T10:00:00.000Z', 7), edit(B, undefined, '2026-12-01T10:00:00.000Z', 3)]), { editor: A, revision: null });
  // One entry with a revision is newer than every one without.
  assert.deepEqual(lastEditOf([edit(B, undefined, '2026-12-25T10:00:00.000Z'), edit(A, 1, '2026-12-21T10:00:00.000Z')]), { editor: A, revision: 1 });
  // An erased account (personal data job) reads as no editor.
  assert.deepEqual(lastEditOf([edit(null, 2)]), { editor: null, revision: 2 });
  // A revision that is not a whole number above zero counts as none.
  assert.deepEqual(lastEditOf([{ id: 1, at: null, actor: A, detail: { revision: '5' } }]), { editor: A, revision: null });
});

test('the version confirmed stands against the last recorded edit: current, newer on record, or past every record', () => {
  assert.equal(editStanding({ lastEdit: null, revision: 0 }), 'CURRENT', 'never edited');
  assert.equal(editStanding({ lastEdit: { editor: A, revision: 2 }, revision: 2 }), 'CURRENT');
  assert.equal(editStanding({ lastEdit: { editor: A, revision: null }, revision: 4 }), 'CURRENT', 'an edit recorded before 4.6.0');
  assert.equal(editStanding({ lastEdit: { editor: A, revision: 3 }, revision: 2 }), 'NEWER');
  assert.equal(editStanding({ lastEdit: { editor: A, revision: 1 }, revision: 0 }), 'NEWER');
  // An edit being saved right now, or one that failed after it claimed the proposal.
  assert.equal(editStanding({ lastEdit: { editor: A, revision: 1 }, revision: 2 }), 'UNRECORDED');
  assert.equal(editStanding({ lastEdit: null, revision: 1 }), 'UNRECORDED');
});

test('the person who wrote the version shown does not confirm it; anyone else does, the proposer of an edited proposal included, and nothing is marked', () => {
  // Never edited: the proposer wrote it.
  assert.deepEqual(confirmDecision({ proposer: P, lastEdit: null, revision: 0, confirmer: P, allowSelfApproval: false }), { ok: false, code: 'SELF_CONFIRMATION_NOT_ALLOWED', editedLast: false });
  assert.equal(confirmDecision({ proposer: P, lastEdit: null, revision: 0, confirmer: A, allowSelfApproval: false }).ok, true);
  // A edited P's proposal: A wrote the version shown, so P may confirm it (since 2026-12-21).
  const lastEdit = { editor: A, revision: 1 };
  assert.deepEqual(confirmDecision({ proposer: P, lastEdit, revision: 1, confirmer: A, allowSelfApproval: false }), { ok: false, code: 'EDITOR_CONFIRMATION_NOT_ALLOWED' });
  assert.deepEqual(confirmDecision({ proposer: P, lastEdit, revision: 1, confirmer: P, allowSelfApproval: false }), { ok: true, code: null, selfConfirmed: false, editedLast: false });
  assert.deepEqual(confirmDecision({ proposer: P, lastEdit, revision: 1, confirmer: B, allowSelfApproval: false }), { ok: true, code: null, selfConfirmed: false, editedLast: false });
  // The proposer who edited last wrote it again: the proposer's refusal.
  assert.deepEqual(confirmDecision({ proposer: P, lastEdit: { editor: P, revision: 2 }, revision: 2, confirmer: P, allowSelfApproval: false }), { ok: false, code: 'SELF_CONFIRMATION_NOT_ALLOWED' });
  // A later edit by another person frees the earlier editor.
  assert.equal(confirmDecision({ proposer: P, lastEdit: { editor: B, revision: 2 }, revision: 2, confirmer: A, allowSelfApproval: false }).ok, true);
});

test('a draft with no proposer (MCP, Forge LLM) edited by A is confirmed by B, not by A', () => {
  const lastEdit = { editor: A, revision: 1 };
  assert.equal(confirmDecision({ proposer: null, lastEdit, revision: 1, confirmer: A, allowSelfApproval: false }).code, 'EDITOR_CONFIRMATION_NOT_ALLOWED');
  assert.equal(confirmDecision({ proposer: null, lastEdit, revision: 1, confirmer: B, allowSelfApproval: false }).ok, true);
  // Never edited: anyone who may edit the incident, as before.
  assert.equal(confirmDecision({ proposer: null, lastEdit: null, revision: 0, confirmer: A, allowSelfApproval: false }).ok, true);
  // An editor whose account was erased blocks nobody, as an erased proposer.
  assert.equal(confirmDecision({ proposer: null, lastEdit: { editor: null, revision: 1 }, revision: 1, confirmer: A, allowSelfApproval: false }).ok, true);
});

test('the single-user switch lets the last editor confirm, and marks it as self-confirmed by the person who edited it last', () => {
  const lastEdit = { editor: A, revision: 1 };
  assert.deepEqual(confirmDecision({ proposer: P, lastEdit, revision: 1, confirmer: A, allowSelfApproval: true }), { ok: true, code: null, selfConfirmed: true, editedLast: true });
  // The proposer who also edited last is marked as the proposer.
  assert.deepEqual(confirmDecision({ proposer: A, lastEdit, revision: 1, confirmer: A, allowSelfApproval: true }), { ok: true, code: null, selfConfirmed: true, editedLast: false });
  const words = (detail) => describeAudit({ action: 'LESSON_CONFIRMED', actor: A, detail: { components: ['payments-db'], versions: { 'payments-db': 3 }, ...detail } }).detail;
  assert.equal(words({ selfConfirmed: true, editedLast: true }), 'Knowledge version now payments-db v3; self-confirmed by the person who edited it last');
  assert.equal(words({ selfConfirmed: true }), 'Knowledge version now payments-db v3; self-confirmed by the proposer');
  assert.equal(words({}), 'Knowledge version now payments-db v3');
});

test('a version other than the last recorded edit is not confirmed, the switch notwithstanding', () => {
  for (const allowSelfApproval of [false, true]) {
    assert.equal(confirmDecision({ proposer: P, lastEdit: { editor: A, revision: 3 }, revision: 2, confirmer: B, allowSelfApproval }).code, 'EDITED_MEANWHILE');
    assert.equal(confirmDecision({ proposer: P, lastEdit: { editor: A, revision: 1 }, revision: 2, confirmer: B, allowSelfApproval }).code, 'EDIT_NOT_RECORDED');
    assert.equal(confirmDecision({ proposer: P, lastEdit: null, revision: 1, confirmer: B, allowSelfApproval }).code, 'EDIT_NOT_RECORDED');
  }
});

test('the panel closes Confirm for the last editor and for a proposal whose last edit is not on record, and opens it for a proposer someone else edited after', () => {
  assert.deepEqual(confirmView({ lastEdit: { editor: A, revision: 1 }, revision: 1, viewer: A }), { editedLast: true, editedByOther: false, editUnrecorded: false });
  assert.deepEqual(confirmView({ lastEdit: { editor: A, revision: 1 }, revision: 1, viewer: B }), { editedLast: false, editedByOther: true, editUnrecorded: false });
  assert.deepEqual(confirmView({ lastEdit: { editor: A, revision: 1 }, revision: 2, viewer: B }), { editedLast: false, editedByOther: true, editUnrecorded: true });
  assert.deepEqual(confirmView({ lastEdit: null, revision: null, viewer: B }), { editedLast: false, editedByOther: false, editUnrecorded: false }, 'no revision read: the server decides');
});

test('retiring a lesson needs Administer Projects; anything but a plain yes is no', () => {
  assert.deepEqual(retireDecision({ isProjectAdmin: true }), { ok: true, code: null });
  for (const isProjectAdmin of [false, undefined, null, 'true', 1]) assert.equal(retireDecision({ isProjectAdmin }).code, 'RETIRE_NOT_PROJECT_ADMIN');
});

// --- Who can change a lesson's state at all -----------------------------------

const SRC = new URL('../../src/', import.meta.url);
const sources = (dir = SRC) => readdirSync(dir).flatMap((name) => {
  const url = new URL(name, dir);
  if (statSync(url).isDirectory()) return sources(new URL(`${name}/`, dir));
  return /\.jsx?$/.test(name) ? [{ path: url.pathname.slice(SRC.pathname.length), text: readFileSync(url, 'utf8') }] : [];
});

test('no Rovo action, MCP tool, job or other resolver confirms or retires a lesson: only the panel\'s decideLesson and the retirement of a confirmed replacement change its state', () => {
  for (const { path, text } of sources()) {
    if (path === 'store/lessons.js' || path === 'resolvers/index.js') continue;
    assert.doesNotMatch(text, /transitionLesson|UPDATE lessons SET state/, path);
  }
  const resolvers = readFileSync(new URL('resolvers/index.js', SRC), 'utf8');
  const calls = [...resolvers.matchAll(/await transitionLesson\(([^)]*)\)/g)].map((match) => match[1]);
  assert.deepEqual(calls, ["replaced.id, 'retire', accountId", 'lesson.id, action, accountId, revision']);
  // The manifest's actions (Rovo and MCP) only read, draft or propose.
  const manifest = readFileSync(new URL('../manifest.yml', SRC), 'utf8');
  const verbs = [...manifest.matchAll(/actionVerb: (\w+)/g)].map((match) => match[1]);
  assert.ok(verbs.length > 0);
  assert.ok(verbs.every((verb) => verb === 'GET' || verb === 'CREATE'), verbs.join(', '));
});

test('the panel sends the revision it shows with Confirm, and closes Confirm and Retire with a reason', () => {
  const panel = readFileSync(new URL('frontend/index.jsx', SRC), 'utf8');
  assert.match(panel, /act\('decideLesson', \{ lessonId: lesson\.id, action: 'confirm', revision: lesson\.revision \}/);
  assert.match(panel, /isDisabled=\{Boolean\(busy\) \|\| ownProposal \|\| ownEdit \|\| editUnrecorded\}/);
  assert.match(panel, /You edited this proposal last, so another person confirms it\./);
  assert.match(panel, /isDisabled=\{Boolean\(busy\) \|\| !mayRetire\} onClick=\{\(\) => act\('decideLesson', \{ lessonId: lesson\.id, action: 'retire' \}/);
  assert.match(panel, /mayRetire=\{panel\.viewerMayRetire === true\}/);
});
