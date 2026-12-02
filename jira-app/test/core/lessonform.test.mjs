// The "Check to attest" field of the panel's lesson form. A replacement that
// rewrote the lesson used to carry the check of the wording it replaced (a
// rehearsal of the README on production, 2026-11-22). The field now follows the
// Lesson text while it holds the check suggested from that text and nobody
// typed in it; a check someone typed stays theirs. The form itself is UI Kit
// and runs only in Jira, so its state is the pure functions tested here, and
// the last test holds the panel to using them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adfToBlocks } from '../../src/core/adf.js';
import { parseDraft } from '../../src/core/draft.js';
import { extractLessons, MAX_CHECK_TITLE, suggestChecks, suggestedAttestation } from '../../src/core/extract.js';
import { parseLessonEdit } from '../../src/core/input.js';
import {
  ATTESTATION_ORIGIN,
  attestationHint,
  CARRIED_HINT,
  followLesson,
  FOLLOWS_HINT,
  openAttestation,
  typeAttestation,
} from '../../src/core/lessonform.js';
import { reviewProposal } from '../../src/core/review.js';
import { postmortem } from './fixtures.mjs';

const STATEMENT = 'Every migration on payments-db sets lock_timeout.';
const REWRITTEN = 'Every migration on payments-db sets lock_timeout and statement_timeout.';

// A lesson as the panel receives it, with the checks a proposal path suggested.
const lessonOf = (statement, checks = suggestChecks(statement), title = statement) => ({ title, statement, components: ['payments-db'], checks });
const written = (title) => [{ kind: 'ATTESTATION', title, rule: null }];

// What the form sends for the field (EditLessonModal save) and what the server
// stores from it (core/input.js), so a reopened form sees what was saved.
const saved = (statement, field) =>
  parseLessonEdit({ title: 'T', statement, components: 'payments-db', checks: field.value.trim() ? [{ kind: 'ATTESTATION', title: field.value }] : [] });

test('the check is suggested from the Lesson text, cut to fit a check title, on every path that proposes a lesson', () => {
  assert.equal(suggestChecks(STATEMENT)[0].title, suggestedAttestation(STATEMENT));
  const long = `${'word '.repeat(80)}end`;
  assert.ok(suggestedAttestation(long).length <= MAX_CHECK_TITLE);
  assert.ok(suggestedAttestation(long).endsWith('…'));
  // Rules over a postmortem, a draft by an AI client or Forge LLM, a reason sent back on review: each is recognised.
  const proposals = [
    ...extractLessons(adfToBlocks(postmortem)).proposals,
    ...parseDraft(`${STATEMENT}\n${long}`).proposals,
    reviewProposal('The rollback plan was not tested before the release went out.', suggestChecks),
  ];
  assert.ok(proposals.length >= 5);
  for (const proposal of proposals) {
    assert.equal(openAttestation(proposal).origin, ATTESTATION_ORIGIN.SUGGESTED, proposal.statement);
  }
});

test('an untouched suggested check follows the Lesson text as it is rewritten', () => {
  const field = openAttestation(lessonOf(STATEMENT));
  assert.deepEqual(field, { value: STATEMENT, follows: true, origin: ATTESTATION_ORIGIN.SUGGESTED });
  const typing = [...REWRITTEN].reduce((acc, _, index) => followLesson(acc, REWRITTEN.slice(0, index + 1)), field);
  assert.equal(typing.value, REWRITTEN);
  assert.equal(typing.follows, true);
  // A long lesson: the check is cut as when the lesson was proposed.
  const long = `${REWRITTEN} ${'And the reason why, at length. '.repeat(12)}`;
  assert.equal(followLesson(field, long).value, suggestedAttestation(long.trim()));
  // White space around the text is trimmed as the server trims the lesson.
  assert.equal(followLesson(field, `  ${REWRITTEN}\n`).value, REWRITTEN);
});

test('the replacement carries the check of the new wording, and a reopened form follows again', () => {
  let field = openAttestation(lessonOf(STATEMENT));
  field = followLesson(field, REWRITTEN);
  const replacement = saved(REWRITTEN, field);
  assert.deepEqual(replacement.checks, [{ kind: 'ATTESTATION', title: REWRITTEN, rule: null }]);
  const reopened = openAttestation({ ...replacement, checks: replacement.checks });
  assert.equal(reopened.origin, ATTESTATION_ORIGIN.SUGGESTED);
  assert.equal(followLesson(reopened, STATEMENT).value, STATEMENT);
});

test('once the person edits the field, it is theirs: the Lesson text no longer changes it', () => {
  let field = openAttestation(lessonOf(STATEMENT));
  field = typeAttestation(field, 'The migration was run on staging with lock_timeout set');
  field = followLesson(field, REWRITTEN);
  assert.equal(field.value, 'The migration was run on staging with lock_timeout set');
  assert.equal(field.follows, false);
  // Typing the suggestion back by hand does not make it follow again.
  field = typeAttestation(field, suggestedAttestation(REWRITTEN));
  field = followLesson(field, STATEMENT);
  assert.equal(field.value, REWRITTEN);
  // Clearing the field means no attestation, and the Lesson text does not bring one back.
  field = followLesson(typeAttestation(openAttestation(lessonOf(STATEMENT)), ''), REWRITTEN);
  assert.equal(field.value, '');
  assert.deepEqual(saved(REWRITTEN, field).checks, []);
});

test('a check someone wrote is never rewritten by the Lesson text', () => {
  const own = 'Lock wait time on the orders table checked in the migration dry run';
  const field = openAttestation(lessonOf(STATEMENT, written(own)));
  assert.deepEqual(field, { value: own, follows: false, origin: ATTESTATION_ORIGIN.WRITTEN });
  assert.equal(followLesson(field, REWRITTEN).value, own);
  assert.equal(saved(REWRITTEN, followLesson(field, REWRITTEN)).checks[0].title, own);
  // A check that matches the Title rather than the Lesson was not suggested: the suggestion is made from the Lesson.
  const longer = `${STATEMENT} Statement_timeout too, since a stuck query holds the lock as long.`;
  assert.equal(openAttestation(lessonOf(longer, written(STATEMENT), STATEMENT)).origin, ATTESTATION_ORIGIN.WRITTEN);
  // An edited suggestion (one word changed) counts as written.
  assert.equal(openAttestation(lessonOf(STATEMENT, written(STATEMENT.replace('sets', 'must set')))).origin, ATTESTATION_ORIGIN.WRITTEN);
});

test('a lesson without an attestation gets none from the Lesson text', () => {
  const field = openAttestation(lessonOf(STATEMENT, [{ kind: 'FIELD_RULE', title: 'Label "rollback-plan" is present', rule: { type: 'label', label: 'rollback-plan' } }]));
  assert.deepEqual(field, { value: '', follows: false, origin: ATTESTATION_ORIGIN.NONE });
  assert.equal(followLesson(field, REWRITTEN).value, '');
  assert.equal(attestationHint(field, { replacing: true }), null);
  assert.equal(openAttestation({ statement: STATEMENT, checks: [] }).origin, ATTESTATION_ORIGIN.NONE);
});

test('the hint under the field says which way it works, and a written check gets one only in a replacement', () => {
  const suggested = openAttestation(lessonOf(STATEMENT));
  assert.equal(attestationHint(suggested, { replacing: true }), FOLLOWS_HINT);
  assert.equal(attestationHint(suggested), FOLLOWS_HINT);
  // The hint depends on how the form opened, so it stays put while the person types.
  assert.equal(attestationHint(typeAttestation(suggested, 'x'), { replacing: true }), FOLLOWS_HINT);
  const own = openAttestation(lessonOf(STATEMENT, written('Lock wait time checked in the dry run')));
  assert.equal(attestationHint(own, { replacing: true }), CARRIED_HINT);
  assert.equal(attestationHint(own), null, 'an edit of a proposal changes the lesson the person is looking at');
  for (const hint of [FOLLOWS_HINT, CARRIED_HINT]) assert.match(hint, /^[\x20-\x7e]+$/, 'plain English for the panel');
});

test('the panel keeps the field in these functions: the Lesson follows, the field types, no state of its own', () => {
  const panel = readFileSync(new URL('../../src/frontend/index.jsx', import.meta.url), 'utf8');
  const form = panel.slice(panel.indexOf('const EditLessonModal'), panel.indexOf('const LinkLessonForm'));
  assert.ok(form.length > 1000, 'the form was found');
  assert.match(form, /useState\(\(\) => openAttestation\(lesson\)\)/);
  const statement = form.slice(form.indexOf('id="lesson-statement"'), form.indexOf('<Label labelFor="lesson-components"'));
  assert.match(statement, /followLesson\(current, value\)/, 'the Lesson text feeds the field');
  const attestation = form.slice(form.indexOf('id="lesson-attestation"'), form.indexOf('<Label labelFor="lesson-label"'));
  assert.match(attestation, /typeAttestation\(current, value\)/, 'typing makes the field the person\'s');
  assert.match(attestation, /attestationHint|\{hint &&/);
  const title = form.slice(form.indexOf('id="lesson-title"'), form.indexOf('<Label labelFor="lesson-statement"'));
  assert.doesNotMatch(title, /Attestation/, 'the check is not made from the Title');
  assert.doesNotMatch(form, /setAttestationTitle/);
});
