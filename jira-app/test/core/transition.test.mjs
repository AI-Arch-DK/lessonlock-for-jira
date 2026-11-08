import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CODES, evaluate } from '../../src/core/evaluate.js';
import { applyTransition, fieldOptions, isEmptyValue, modifiedFieldsOf } from '../../src/core/fieldrule.js';
import { doc, paragraph, rollbackPlan } from './fixtures.mjs';

// The workflow validator gets what the transition screen set as
// transition.modifiedFields, in the REST API's format; the gate decides about
// the work item as the transition leaves it.

const backoutRule = {
  id: 'L9',
  title: 'Schema changes have a backout plan.',
  state: 'CONFIRMED',
  components: ['payments-db'],
  checks: [{
    id: 'C9',
    kind: 'FIELD_RULE',
    title: 'Backout plan is filled in',
    rule: { type: 'field', fieldId: 'customfield_10050', name: 'Backout plan', fieldType: 'paragraph' },
  }],
};
// PAY-48 as read from Jira: the field empty, not on the edit screen (it is
// shown on the transition screen only), no labels.
const stored = (extra = {}) => ({
  id: '10048',
  key: 'PAY-48',
  components: ['payments-db'],
  labels: [],
  fields: { customfield_10050: null },
  availableFields: new Set(['summary', 'description']),
  ...extra,
});
const gateOf = (item, lessons = [backoutRule]) => evaluate({ item, lessons });

test('a field filled only on the transition screen passes', () => {
  assert.equal(gateOf(stored()).lessons[0].checks[0].reason, 'FIELD_UNAVAILABLE', 'without the screen: not on the edit screen');
  const after = applyTransition(stored(), { customfield_10050: doc(paragraph('Run the down migration.')) });
  const evaluation = gateOf(after);
  assert.equal(evaluation.lessons[0].checks[0].passed, true);
  assert.equal(evaluation.gate.code, CODES.APPROVAL_MISSING);
});

test('a field cleared on the transition screen is empty, not unavailable', () => {
  const filled = stored({ fields: { customfield_10050: doc(paragraph('Run the down migration.')) } });
  for (const cleared of [null, doc(paragraph()), doc(paragraph({ type: 'hardBreak' }))]) {
    const evaluation = gateOf(applyTransition(filled, { customfield_10050: cleared }));
    assert.equal(evaluation.gate.code, CODES.CHECKS_OPEN);
    assert.equal(evaluation.lessons[0].checks[0].reason, 'FIELD_EMPTY', JSON.stringify(cleared));
  }
});

test('fields the screen did not set keep their stored value; a person is filled by the account ID alone', () => {
  // Filled as read: the edit metadata is not asked for (needsAvailability).
  const filled = stored({ fields: { customfield_10050: 'Stored plan', duedate: '2026-12-01' }, availableFields: null });
  const after = applyTransition(filled, { assignee: { accountId: '5be24ba3f91c106033269289' } });
  assert.equal(after.fields.customfield_10050, 'Stored plan');
  assert.equal(after.fields.duedate, '2026-12-01');
  assert.equal(isEmptyValue(after.fields.assignee), false);
  assert.equal(gateOf(after).lessons[0].checks[0].passed, true);
  // Nothing set on the screen: the work item as read.
  const untouched = stored();
  assert.equal(applyTransition(untouched, null), untouched);
  assert.equal(applyTransition(untouched, {}), untouched);
  assert.equal(applyTransition(null, { labels: ['x'] }), null);
});

test('labels set or cleared on the transition screen count', () => {
  const lessons = [rollbackPlan];
  assert.equal(gateOf(stored(), lessons).lessons[0].checks[0].reason, 'LABEL_MISSING');
  assert.equal(gateOf(applyTransition(stored(), { labels: ['rollback-plan'] }), lessons).lessons[0].checks[0].passed, true);
  const labelled = stored({ labels: ['rollback-plan'] });
  assert.equal(gateOf(applyTransition(labelled, { labels: null }), lessons).lessons[0].checks[0].reason, 'LABEL_MISSING');
});

test('components set on the transition screen choose the lessons, and the message says where they came from', () => {
  const plain = stored({ components: [] });
  assert.equal(gateOf(plain).gate.code, CODES.NO_LESSONS);
  const added = applyTransition(plain, { components: [{ id: '10000', name: 'Payments-DB' }] });
  assert.deepEqual(added.components, ['payments-db']);
  const evaluation = gateOf(added);
  assert.equal(evaluation.gate.code, CODES.CHECKS_OPEN);
  assert.match(evaluation.gate.message, /The lesson applies through payments-db, set on the transition screen\.$/);
  // A component the work item already had: no note.
  assert.doesNotMatch(gateOf(applyTransition(stored(), { customfield_10051: 'x' })).gate.message, /transition screen/);
  // Removed on the screen: the lesson no longer applies.
  assert.equal(gateOf(applyTransition(stored(), { components: null })).gate.code, CODES.NO_LESSONS);
});

test('empty, in more shapes: line breaks only, cascading selects by their parent', () => {
  assert.equal(isEmptyValue(doc(paragraph({ type: 'hardBreak' }, ' '))), true);
  assert.equal(isEmptyValue({ value: 'Payments', id: '1', child: { value: 'Orders', id: '2' } }), false);
  assert.equal(isEmptyValue({ value: null }), true);
  assert.equal(isEmptyValue({ value: '' }), true);
  assert.equal(isEmptyValue({ accountId: 'x' }), false);
});

test('fields Jira or an app fills in are not offered for a rule', () => {
  const field = (id, custom, type = 'number') => ({ id, name: id, schema: { type, custom: `com.atlassian.jira.plugin.system.customfieldtypes:${custom}` } });
  const offered = fieldOptions([
    field('customfield_1', 'forms-open-field-cftype'),
    field('customfield_2', 'read-only-string-issue-field', 'string'),
    field('customfield_3', 'jpo-custom-field-baseline-start', 'date'),
    field('customfield_4', 'firstresponsedate', 'datetime'),
    field('customfield_5', 'sd-request-feedback-date', 'datetime'),
    field('customfield_6', 'float'),
  ]).map((option) => option.id);
  assert.deepEqual(offered, ['customfield_6']);
});

test('the screen\'s fields are read where Jira sends them: at the top of the event, or inside transition as documented', () => {
  // The event as the validator got it on the development site (2026-11-08), key names as logged.
  const live = {
    context: { cloudId: 'x', moduleKey: 'lessonlock-gate', userAccess: {} },
    issue: { id: '10048', key: 'PAY-48' },
    modifiedFields: { customfield_10015: '2026-11-20', labels: [] },
    transition: { from: { id: '10003' }, to: { id: '10005' } },
  };
  assert.deepEqual(modifiedFieldsOf(live), { customfield_10015: '2026-11-20', labels: [] });
  const documented = { issue: { key: 'PAY-48' }, transition: { from: { id: '1' }, to: { id: '2' }, modifiedFields: { labels: null } } };
  assert.deepEqual(modifiedFieldsOf(documented), { labels: null });
  for (const none of [undefined, null, {}, { transition: {} }, { modifiedFields: [] }, { modifiedFields: 'x' }]) {
    assert.equal(modifiedFieldsOf(none), null, JSON.stringify(none));
  }
  // What the gate then decides: the start date set on the screen counts.
  const after = applyTransition(stored({ fields: { customfield_10050: null, customfield_10015: null } }), modifiedFieldsOf(live));
  assert.equal(after.fields.customfield_10015, '2026-11-20');
  assert.deepEqual(after.labels, []);
});
