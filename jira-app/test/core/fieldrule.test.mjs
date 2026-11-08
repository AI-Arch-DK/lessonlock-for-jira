import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerFor, DECISIONS } from '../../src/core/disclosure.js';
import { CODES, evaluate } from '../../src/core/evaluate.js';
import {
  FIELD_STATES,
  fieldOptions,
  fieldRuleIds,
  fieldState,
  fieldTypeOf,
  isEmptyValue,
  needsAvailability,
  resolveFieldRules,
} from '../../src/core/fieldrule.js';
import { doc, paragraph } from './fixtures.mjs';

// Values of each field type as Jira's REST API returns them: one empty, one
// filled. The rule must find the filled one and miss the empty one.
const VALUES = {
  'text (single line)': { empty: ['', '   ', null], filled: ['Rollback: drop the index.'] },
  'paragraph (ADF)': { empty: [doc(), doc(paragraph()), doc(paragraph('   ')), null], filled: [doc(paragraph('Run the down migration.'))] },
  number: { empty: [null], filled: [0, 3.5, -1] },
  date: { empty: [null], filled: ['2026-11-08', '2026-11-08T19:50:00.000+0000'] },
  'single choice': { empty: [null], filled: [{ self: 'x', value: 'High', id: '10001' }] },
  'multiple choice': { empty: [[], null], filled: [[{ value: 'Database', id: '10010' }]] },
  person: { empty: [null], filled: [{ accountId: '5be24ba3f91c106033269289', displayName: 'Reviewer' }] },
  people: { empty: [[], null], filled: [[{ accountId: '5be24ba3f91c106033269289' }]] },
  'anything else': { empty: [undefined, {}], filled: [true, false] },
};

test('empty and filled, for every kind of field', () => {
  for (const [kind, { empty, filled }] of Object.entries(VALUES)) {
    for (const value of empty) assert.equal(isEmptyValue(value), true, `${kind}: ${JSON.stringify(value)} is empty`);
    for (const value of filled) assert.equal(isEmptyValue(value), false, `${kind}: ${JSON.stringify(value)} is filled`);
  }
});

test('a field the work item does not have is unavailable, not empty', () => {
  const fields = { customfield_10050: null, customfield_10051: 'set' };
  assert.equal(fieldState({ fields, fieldId: 'customfield_10051' }), FIELD_STATES.FILLED);
  assert.equal(fieldState({ fields, fieldId: 'customfield_10050' }), FIELD_STATES.EMPTY);
  // Jira left the field out of the work item: not in its project or type.
  assert.equal(fieldState({ fields, fieldId: 'customfield_99999' }), FIELD_STATES.UNAVAILABLE);
  // Jira answered null, but the edit metadata does not list the field.
  assert.equal(fieldState({ fields, fieldId: 'customfield_10050', available: new Set(['customfield_10051']) }), FIELD_STATES.UNAVAILABLE);
  assert.equal(fieldState({ fields, fieldId: 'customfield_10050', available: new Set(['customfield_10050']) }), FIELD_STATES.EMPTY);
  // No edit metadata (Jira did not answer): the work item's own fields decide.
  assert.equal(fieldState({ fields, fieldId: 'customfield_10050', available: null }), FIELD_STATES.EMPTY);
});

test('the edit metadata is asked for only when a field rule looks empty', () => {
  const lessons = [{ checks: [{ kind: 'FIELD_RULE', rule: { type: 'field', fieldId: 'customfield_10050' } }, { kind: 'ATTESTATION' }] }];
  assert.deepEqual(fieldRuleIds(lessons), ['customfield_10050']);
  assert.equal(needsAvailability(['customfield_10050'], { customfield_10050: 'set' }), false);
  assert.equal(needsAvailability(['customfield_10050'], { customfield_10050: null }), true);
  assert.equal(needsAvailability(['customfield_10050'], {}), true);
  assert.deepEqual(fieldRuleIds([{ checks: [{ kind: 'FIELD_RULE', rule: { type: 'label', label: 'x' } }] }]), []);
});

const rollbackField = {
  id: 'L9',
  title: 'Schema changes have a rollback plan.',
  state: 'CONFIRMED',
  components: ['payments-db'],
  checks: [{
    id: 'C9',
    kind: 'FIELD_RULE',
    title: 'Rollback plan is filled in',
    rule: { type: 'field', fieldId: 'customfield_10050', name: 'Rollback plan', fieldType: 'paragraph' },
  }],
};
const change = (fields, extra = {}) => ({ key: 'PAY-48', components: ['payments-db'], labels: [], fields, ...extra });

test('the gate: a filled field passes, an empty one is open, a missing one is open with its own reason', () => {
  const filled = evaluate({ item: change({ customfield_10050: doc(paragraph('Run the down migration.')) }), lessons: [rollbackField] });
  assert.equal(filled.lessons[0].checks[0].passed, true);
  assert.equal(filled.gate.code, CODES.APPROVAL_MISSING);

  const empty = evaluate({ item: change({ customfield_10050: doc(paragraph()) }), lessons: [rollbackField] });
  assert.equal(empty.gate.code, CODES.CHECKS_OPEN);
  assert.equal(empty.lessons[0].checks[0].reason, 'FIELD_EMPTY');
  assert.match(empty.gate.message, /"Rollback plan is filled in" from the lesson .* is not done on PAY-48/);

  const missing = evaluate({ item: change({}), lessons: [rollbackField] });
  assert.equal(missing.gate.code, CODES.CHECKS_OPEN, 'still fail closed: no new reason code');
  assert.equal(missing.gate.pass, false);
  assert.equal(missing.lessons[0].checks[0].reason, 'FIELD_UNAVAILABLE');
  assert.match(missing.gate.message, /cannot be checked on PAY-48: the field Rollback plan is not available on this work item/);

  const hidden = evaluate({ item: change({ customfield_10050: null }, { availableFields: new Set(['summary']) }), lessons: [rollbackField] });
  assert.equal(hidden.lessons[0].checks[0].reason, 'FIELD_UNAVAILABLE');
});

test('AI answers name the check at most, never the field ID or type', () => {
  const evaluation = evaluate({ item: change({}), lessons: [rollbackField] });
  const sent = answerFor({ decision: DECISIONS.SENT, evaluation, level: 'OPEN' });
  assert.match(sent, /Rollback plan is filled in/, 'the check name, at the level that names checks');
  for (const decision of [DECISIONS.SENT, DECISIONS.MINIMIZED, DECISIONS.DENIED]) {
    const answer = answerFor({ decision, evaluation, level: decision === DECISIONS.SENT ? 'OPEN' : 'SEALED' });
    assert.doesNotMatch(answer, /customfield_10050|"fieldType"|paragraph/, decision);
  }
  for (const decision of [DECISIONS.MINIMIZED, DECISIONS.DENIED]) {
    assert.doesNotMatch(answerFor({ decision, evaluation, level: 'SEALED' }), /Rollback plan/, `${decision} names no check`);
  }
});

// Fields as /rest/api/3/field lists them.
const FIELDS = [
  { id: 'summary', name: 'Summary', schema: { type: 'string', system: 'summary' } },
  { id: 'description', name: 'Description', schema: { type: 'string', system: 'description' } },
  { id: 'duedate', name: 'Due date', schema: { type: 'date', system: 'duedate' } },
  { id: 'assignee', name: 'Assignee', schema: { type: 'user', system: 'assignee' } },
  { id: 'fixVersions', name: 'Fix versions', schema: { type: 'array', items: 'version', system: 'fixVersions' } },
  { id: 'labels', name: 'Labels', schema: { type: 'array', items: 'string', system: 'labels' } },
  { id: 'components', name: 'Components', schema: { type: 'array', items: 'component', system: 'components' } },
  { id: 'priority', name: 'Priority', schema: { type: 'priority', system: 'priority' } },
  { id: 'customfield_10050', name: 'Rollback plan', schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea' } },
  { id: 'customfield_10051', name: 'Runbook URL', schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:url' } },
  { id: 'customfield_10052', name: 'Blast radius', schema: { type: 'number' } },
  { id: 'customfield_10053', name: 'Change window', schema: { type: 'datetime' } },
  { id: 'customfield_10054', name: 'Risk', schema: { type: 'option' } },
  { id: 'customfield_10055', name: 'Affected systems', schema: { type: 'array', items: 'option' } },
  { id: 'customfield_10056', name: 'Approvers', schema: { type: 'array', items: 'user' } },
  { id: 'customfield_10057', name: 'Tags', schema: { type: 'array', items: 'string' } },
  { id: 'customfield_10058', name: 'Sprint', schema: { type: 'array', items: 'json' } },
];

test('the picker offers the fields a rule can name, with their kind', () => {
  assert.deepEqual(fieldOptions(FIELDS).map((option) => [option.name, option.fieldType]), [
    ['Affected systems', 'multiple choice'],
    ['Approvers', 'people'],
    ['Assignee', 'person'],
    ['Blast radius', 'number'],
    ['Change window', 'date and time'],
    ['Description', 'paragraph'],
    ['Due date', 'date'],
    ['Fix versions', 'versions'],
    ['Risk', 'single choice'],
    ['Rollback plan', 'paragraph'],
    ['Runbook URL', 'text'],
  ]);
  for (const id of ['summary', 'labels', 'components', 'priority', 'customfield_10057', 'customfield_10058']) {
    assert.equal(fieldTypeOf(FIELDS.find((field) => field.id === id)), null, id);
  }
  assert.deepEqual(fieldOptions(null), []);
});

test('a field rule takes its name and kind from Jira, never from the browser', () => {
  const sent = [
    { kind: 'ATTESTATION', title: 'Migration sets lock_timeout', rule: null },
    { kind: 'FIELD_RULE', title: 'Anything the browser says', rule: { type: 'field', fieldId: 'customfield_10050', name: 'Forged' } },
  ];
  const resolved = resolveFieldRules(sent, FIELDS);
  assert.equal(resolved.ok, true);
  assert.deepEqual(resolved.checks[1], {
    kind: 'FIELD_RULE',
    title: 'Rollback plan is filled in',
    rule: { type: 'field', fieldId: 'customfield_10050', name: 'Rollback plan', fieldType: 'paragraph' },
  });
  assert.deepEqual(resolved.checks[0], sent[0]);
  for (const fieldId of ['customfield_00000', 'summary', 'labels']) {
    assert.equal(resolveFieldRules([{ kind: 'FIELD_RULE', rule: { type: 'field', fieldId } }], FIELDS).ok, false, fieldId);
  }
});
