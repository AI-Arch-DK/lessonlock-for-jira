import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InputError, parseCheck, parseComponents, parseEvidence, parseLessonEdit } from '../../src/core/input.js';

const rejects = (fn, pattern) => assert.throws(fn, (error) => error instanceof InputError && pattern.test(error.message));

test('a lesson edit is trimmed and normalised', () => {
  const edit = parseLessonEdit({
    title: '  Set lock_timeout  ',
    statement: 'Every migration sets lock_timeout.',
    components: 'Payments-DB, api, ,payments-db',
    checks: [{ kind: 'ATTESTATION', title: 'Migration sets lock_timeout' }, { kind: 'FIELD_RULE', label: 'rollback-plan' }],
  });
  assert.equal(edit.title, 'Set lock_timeout');
  assert.deepEqual(edit.components, ['api', 'payments-db']);
  assert.deepEqual(edit.checks[1], { kind: 'FIELD_RULE', title: 'Label "rollback-plan" is present', rule: { type: 'label', label: 'rollback-plan' } });
});

test('missing or oversized text is rejected', () => {
  rejects(() => parseLessonEdit({ title: ' ', statement: 'x' }), /title is required/);
  rejects(() => parseLessonEdit({ title: 'x'.repeat(256), statement: 'x' }), /longer than 255/);
  rejects(() => parseEvidence('ok'), /at least 3/);
  assert.equal(parseEvidence('  PR #12 sets it  '), 'PR #12 sets it');
});

test('checks: labels without spaces, field IDs, nothing unknown', () => {
  rejects(() => parseCheck({ kind: 'FIELD_RULE', label: 'two words' }), /cannot contain spaces/);
  assert.deepEqual(parseCheck({ kind: 'FIELD_RULE', fieldId: 'customfield_10010', title: 'Rollback plan filled in' }).rule, { type: 'field', fieldId: 'customfield_10010' });
  rejects(() => parseCheck({ kind: 'FIELD_RULE', fieldId: 'a; DROP' }), /not valid/);
  rejects(() => parseCheck({ kind: 'SCRIPT' }), /Unknown kind/);
});

test('component and check limits', () => {
  rejects(() => parseComponents(Array.from({ length: 11 }, (_, index) => `c${index}`)), /at most 10 components/);
  const checks = Array.from({ length: 11 }, () => ({ kind: 'ATTESTATION', title: 'x' }));
  rejects(() => parseLessonEdit({ title: 't', statement: 's', checks }), /at most 10 checks/);
});
