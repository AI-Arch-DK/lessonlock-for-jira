// Adversarial tests of the field rules and the link rules against the shapes
// Jira really sends: empties of every kind, options as { value } / { name } /
// plain strings, custom field IDs against names, links on either side, links
// added on the transition screen. Each test says what it establishes. A test
// marked `todo: 'DEFECT: …'` documents a defect in the code as it stands: it
// fails today, and the suite stays green until the code is fixed (then the
// marker comes off).
//
// The rules that exist: a label is present (case-insensitive), a field is
// filled in, a link exists. There is no "equals" operator; a rule that names
// an operator is not understood by this version, and the tests below say what
// happens to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CODES, evaluate } from '../../src/core/evaluate.js';
import {
  FIELD_STATES,
  applyTransition,
  fieldOptions,
  fieldRuleIds,
  fieldState,
  fieldTypeOf,
  isEmptyValue,
  modifiedFieldsOf,
  needsAvailability,
  resolveFieldRules,
} from '../../src/core/fieldrule.js';
import { InputError, parseCheck } from '../../src/core/input.js';
import {
  evaluateLinkRule,
  hasLinkRules,
  linkOptionValue,
  linkOptions,
  linksWithoutTargetType,
  mergeLinks,
  normalizeLinks,
  parseLinkRule,
  resolveLinkRules,
  targetTypeOptions,
  withTargetTypes,
} from '../../src/core/linkrule.js';
import { doc, paragraph } from './fixtures.mjs';

// ---------------------------------------------------------------- helpers

const textNode = (text) => ({ type: 'text', text });
const blockOf = (type, ...content) => ({ type, content });
const frozen = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozen(inner);
  }
  return value;
};

const lessonWith = (rule, kind = 'FIELD_RULE') => ({
  id: 'L1',
  title: 'Schema changes carry a rollback plan.',
  state: 'CONFIRMED',
  components: ['payments-db'],
  checks: [{ id: 'C1', kind, title: 'The rule', rule }],
});
const workItem = (fields = {}, extra = {}) => ({ id: '10048', key: 'PAY-48', components: ['payments-db'], labels: [], fields, ...extra });
// The verdict of the one check, as the gate computes it.
const check = (rule, item, kind) => evaluate({ item, lessons: [lessonWith(rule, kind)] }).lessons[0].checks[0];
const gate = (rule, item) => evaluate({ item, lessons: [lessonWith(rule)] }).gate;
const fieldRule = (fieldId = 'customfield_10050') => ({ type: 'field', fieldId, name: 'Rollback plan', fieldType: 'paragraph' });
const labelRule = (label = 'rollback-plan') => ({ type: 'label', label });

const LINK_RULE = {
  type: 'link', linkTypeId: '10010', linkTypeName: 'Rollback', direction: 'outward', linkLabel: 'has rollback plan', targetTypeId: '10020', targetTypeName: 'Rollback plan',
};
const link = ({ typeId = '10010', name = 'Rollback', side = 'outwardIssue', key = 'PAY-50', id = '10050', otherType = '10020' } = {}) => ({
  id: `L-${typeId}-${key}`,
  type: { ...(typeId === null ? {} : { id: typeId }), name },
  [side]: { id, key, fields: otherType === null ? {} : { issuetype: { id: otherType } } },
});

// ----------------------------------------------- 1. is filled: empties

const EMPTIES = {
  null: null,
  undefined,
  'empty string': '',
  'spaces and tabs and line breaks': ' \t\r\n ',
  'no-break space': ' ',
  'byte order mark': '﻿',
  'ideographic space': '　',
  'empty list': [],
  'empty object': {},
  'option with an empty value': { value: '' },
  'option with a blank value': { value: '  \n' },
  'option with a null value': { value: null },
  'option with an undefined value': { value: undefined },
  'option with an empty list as value': { value: [] },
  'option whose value is an empty option': { value: { value: '' } },
  'option with an empty value and an ID': { value: '', id: '10001', self: 'x' },
  'cascading select with an empty parent and a child chosen': { value: '', child: { value: 'child', id: '2' } },
  'an empty document': doc(),
  'a document of an empty paragraph': doc(paragraph()),
  'a document of blank paragraphs': doc(paragraph('   '), paragraph(' ')),
  'a document with no content key': { type: 'doc' },
  'a document of hard breaks only': doc(blockOf('paragraph', { type: 'hardBreak' }, { type: 'hardBreak' })),
  'a document with an empty code block': doc({ type: 'codeBlock' }),
  'a document of a ruler only': doc({ type: 'rule' }),
};

test('is filled is false for every kind of empty Jira sends: null, blanks, empty lists, empty options, empty documents', () => {
  for (const [what, value] of Object.entries(EMPTIES)) assert.equal(isEmptyValue(value), true, what);
});

test('every empty is EMPTY (not FILLED, not UNAVAILABLE) once the field is on the work item', () => {
  for (const [what, value] of Object.entries(EMPTIES)) {
    assert.equal(fieldState({ fields: { customfield_10050: value }, fieldId: 'customfield_10050' }), FIELD_STATES.EMPTY, what);
  }
});

test('the gate keeps a field check open on every empty, with the reason FIELD_EMPTY and never a pass', () => {
  for (const [what, value] of Object.entries(EMPTIES)) {
    const verdict = check(fieldRule(), workItem({ customfield_10050: value }));
    assert.equal(verdict.passed, false, what);
    assert.equal(verdict.reason, 'FIELD_EMPTY', what);
  }
});

test('an option is empty when its value is empty, whatever else it carries: the ID and a child do not make it filled', () => {
  assert.equal(isEmptyValue({ value: '', id: '10001' }), true);
  assert.equal(isEmptyValue({ value: 'High', id: '10001' }), false);
  // A cascading select is decided by its parent, in both directions.
  assert.equal(isEmptyValue({ value: 'Parent', child: { value: '' } }), false);
  assert.equal(isEmptyValue({ value: '', child: { value: 'Child' } }), true);
});

// ---------------------------------------------- 2. is filled: values

const FILLED = {
  'zero': 0,
  'a negative number': -1,
  'a decimal': 5.5,
  'the string "0"': '0',
  'the string "5"': '5',
  'the string "5.0"': '5.0',
  'the string "null"': 'null',
  'false': false,
  'true': true,
  'an option with value 0': { value: 0 },
  'an option with value false': { value: false },
  'an option given as { value }': { value: 'High', id: '10001' },
  'a date': '2026-11-08',
  'a date-time with an offset': '2026-11-08T19:50:00.000+0000',
  'a date-time in UTC': '2026-11-08T19:50:00Z',
  'a date-time with a negative offset': '2026-11-08T19:50:00.000-0800',
  'a person': { accountId: '5be24ba3f91c106033269289', displayName: 'Reviewer' },
  'a multi-select with duplicates': [{ value: 'Database' }, { value: 'Database' }],
  'a multi-select with one option': [{ value: 'Database', id: '10010' }],
  'a version list': [{ id: '10100', name: 'v2.4', released: false }],
  'a list of plain strings': ['a'],
  'a unicode text': 'Откат: удалить индекс',
  'a text of one emoji': '🔁',
  'a document with a mention': doc(blockOf('paragraph', { type: 'mention', attrs: { id: 'x' } })),
  'a document with a status lozenge': doc(blockOf('paragraph', { type: 'status', attrs: { text: 'DONE' } })),
  'a document with a table cell of text': doc(blockOf('table', blockOf('tableRow', blockOf('tableCell', paragraph('rollback'))))),
  'a document with a task item': doc(blockOf('taskList', { type: 'taskItem', attrs: { state: 'TODO' }, content: [textNode('rollback')] })),
  'a document with a panel': doc(blockOf('panel', paragraph('rollback'))),
  'a document with a quote': doc(blockOf('blockquote', paragraph('rollback'))),
  'a placeholder text such as n/a (a machine rule is a fact, not a judgement)': 'n/a',
  'a dash': '-',
};

test('is filled is true for 0, "0", "5.0", false, dates with any offset, people, lists with content, and documents with any visible text', () => {
  for (const [what, value] of Object.entries(FILLED)) assert.equal(isEmptyValue(value), false, what);
});

test('a number given as a string is as filled as the number, and "0" and 0 both count (no coercion to false)', () => {
  for (const value of [0, '0', 5, '5', '5.0', -0, 1e21, Number.MAX_SAFE_INTEGER]) {
    assert.equal(check(fieldRule('customfield_10052'), workItem({ customfield_10052: value })).passed, true, String(value));
  }
});

test('is filled does not validate: an unparseable date or number text still counts as filled', () => {
  for (const value of ['not a date', '2026-13-45', 'NaN', '0000-00-00']) assert.equal(isEmptyValue(value), false, value);
});

test('text that is only an ADF-looking or wiki-looking marker counts by what the document walker finds', () => {
  // A plain string description is read as wiki markup: a bare list marker is a paragraph of that marker, so it counts.
  assert.equal(isEmptyValue('-'), false);
  assert.equal(isEmptyValue('#'), false);
  assert.equal(isEmptyValue('h1.'), false);
  assert.equal(isEmptyValue('\n\n   \n'), true);
});

test('documents whose only content has no text node count as empty: a lone image, date, ruler or macro', () => {
  const media = doc(blockOf('mediaSingle', { type: 'media', attrs: { id: '1', type: 'file' } }));
  const date = doc(blockOf('paragraph', { type: 'date', attrs: { timestamp: '1700000000000' } }));
  const macro = doc({ type: 'extension', attrs: { extensionKey: 'k', extensionType: 't' } });
  const card = doc(blockOf('paragraph', { type: 'inlineCard', attrs: { data: { url: 'https://example.invalid/runbook' } } }));
  // Pinned as the code behaves today: only text counts. A screenshot of a plan is "empty" to this rule.
  for (const [what, value] of Object.entries({ media, date, macro, card })) assert.equal(isEmptyValue(value), true, what);
});

test('a smart link by URL counts as text, an emoji by its text counts, an empty emoji does not', () => {
  assert.equal(isEmptyValue(doc(blockOf('paragraph', { type: 'inlineCard', attrs: { url: 'https://example.invalid/runbook' } }))), false);
  assert.equal(isEmptyValue(doc(blockOf('paragraph', { type: 'emoji', attrs: { shortName: ':x:', text: 'x' } }))), false);
  assert.equal(isEmptyValue(doc(blockOf('paragraph', { type: 'emoji', attrs: { shortName: ':x:' } }))), true);
});

// ------------------------------------ 3. DEFECTS in is filled (not empty)

test('a description that is only a code block is filled in, not empty', { todo: 'DEFECT: fieldrule.js:19 via adf.js walk(): a codeBlock is not read, so a Rollback plan written as one SQL snippet counts as EMPTY and the check never passes' }, () => {
  const sql = doc({ type: 'codeBlock', attrs: { language: 'sql' }, content: [textNode('DROP INDEX idx_orders_created;')] });
  assert.equal(isEmptyValue(sql), false);
  assert.equal(check(fieldRule(), workItem({ customfield_10050: sql })).passed, true);
});

test('a code block next to a paragraph is not what makes it filled: the paragraph does (pins the walk)', () => {
  const both = doc({ type: 'codeBlock', content: [textNode('x')] }, paragraph('Run the down migration.'));
  assert.equal(isEmptyValue(both), false);
});

test('a list whose members are all empty is empty ([null], [""], [{ value: "" }], [{}], [[]])', { todo: 'DEFECT: fieldrule.js:18 an array is empty only when it has no members; [null], [""], [{ value: "" }], [{}] count as FILLED, while the same member alone ({ value: "" }) is empty' }, () => {
  for (const value of [[null], [''], ['  '], [{ value: '' }], [{ value: null }], [{}], [[]], [undefined]]) {
    assert.equal(isEmptyValue(value), true, JSON.stringify(value));
  }
});

test('an option given as { name } is empty when the name is empty, as { value } is', { todo: 'DEFECT: fieldrule.js:20 only the key "value" is looked at; { name: "" } (a version, a component shaped option) has a key, so it counts as FILLED, but { value: "" } is EMPTY' }, () => {
  assert.equal(isEmptyValue({ value: '' }), true, 'the sibling shape is empty');
  assert.equal(isEmptyValue({ name: '' }), true);
  assert.equal(isEmptyValue({ name: '  ', id: '10100' }), true);
  assert.equal(isEmptyValue([{ id: '10100', name: '' }]), true);
});

test('text made of zero-width characters only is empty', { todo: 'DEFECT: fieldrule.js:17 String#trim does not strip U+200B, U+200D, U+2060 or U+00AD, so an invisible-only text counts as FILLED' }, () => {
  for (const value of ['​', '‍', '⁠', '­', ' ​ ']) assert.equal(isEmptyValue(value), true, JSON.stringify(value));
  assert.equal(isEmptyValue(doc(paragraph('​'))), true);
});

test('an option whose value is only invisible characters is empty, like a blank one', { todo: 'DEFECT: fieldrule.js:20 the recursion reaches the string rule, which does not strip zero-width characters' }, () => {
  assert.equal(isEmptyValue({ value: '​' }), true);
});

// -------------------------------------------- 4. the field is not there

test('a field the work item does not have is UNAVAILABLE, and the gate keeps the check open with FIELD_UNAVAILABLE', () => {
  const verdict = check(fieldRule(), workItem({ summary: 'x' }));
  assert.deepEqual([verdict.passed, verdict.reason], [false, 'FIELD_UNAVAILABLE']);
  assert.equal(gate(fieldRule(), workItem({})).code, CODES.CHECKS_OPEN);
  assert.equal(gate(fieldRule(), workItem({})).pass, false);
});

test('a rule that names a field by its display name or in another letter case finds nothing and stays open', () => {
  const fields = { customfield_10050: doc(paragraph('Run the down migration.')) };
  for (const fieldId of ['Rollback plan', 'CUSTOMFIELD_10050', 'customfield_10050 ', ' customfield_10050', 'customfield-10050', 'customfield_10050​']) {
    const verdict = check(fieldRule(fieldId), workItem(fields));
    assert.equal(verdict.passed, false, JSON.stringify(fieldId));
    assert.equal(verdict.reason, 'FIELD_UNAVAILABLE', JSON.stringify(fieldId));
  }
  assert.equal(check(fieldRule('customfield_10050'), workItem(fields)).passed, true, 'the exact ID passes');
});

test('IDs that name something every object has are not fields of the work item', () => {
  for (const fieldId of ['toString', 'constructor', 'hasOwnProperty', '__proto__', 'valueOf', 'length', '']) {
    assert.equal(fieldState({ fields: {}, fieldId }), FIELD_STATES.UNAVAILABLE, JSON.stringify(fieldId));
    assert.equal(check(fieldRule(fieldId), workItem({})).passed, false, JSON.stringify(fieldId));
  }
});

test('a work item whose fields are missing, null, an array or a primitive has no fields: UNAVAILABLE, never filled', () => {
  for (const fields of [undefined, null, [], 0, true]) {
    assert.equal(fieldState({ fields, fieldId: 'customfield_10050' }), FIELD_STATES.UNAVAILABLE, JSON.stringify(fields));
  }
});

test('the edit metadata wins over a value: a field Jira shows a value for but the edit screens do not offer is UNAVAILABLE', () => {
  const fields = { customfield_10050: 'set' };
  assert.equal(fieldState({ fields, fieldId: 'customfield_10050', available: new Set() }), FIELD_STATES.UNAVAILABLE, 'an empty set lists nothing');
  assert.equal(fieldState({ fields, fieldId: 'customfield_10050', available: new Set(['summary']) }), FIELD_STATES.UNAVAILABLE);
  assert.equal(fieldState({ fields, fieldId: 'customfield_10050', available: new Set(['customfield_10050']) }), FIELD_STATES.FILLED);
  // Case matters here too.
  assert.equal(fieldState({ fields, fieldId: 'customfield_10050', available: new Set(['CUSTOMFIELD_10050']) }), FIELD_STATES.UNAVAILABLE);
});

test('a field set on the transition screen is on the work item whatever its edit screens show, and stays EMPTY when cleared there', () => {
  const available = new Set(['summary']);
  assert.equal(fieldState({ fields: { customfield_10050: 'set' }, fieldId: 'customfield_10050', available, edited: new Set(['customfield_10050']) }), FIELD_STATES.FILLED);
  assert.equal(fieldState({ fields: { customfield_10050: null }, fieldId: 'customfield_10050', available, edited: new Set(['customfield_10050']) }), FIELD_STATES.EMPTY);
  assert.equal(fieldState({ fields: { customfield_10050: 'set' }, fieldId: 'customfield_10050', available, edited: new Set() }), FIELD_STATES.UNAVAILABLE, 'an empty edited set excuses nothing');
});

test('availability given as something that is not a Set never turns into a pass: it throws or is not FILLED', () => {
  for (const available of [['customfield_10050'], { customfield_10050: true }, 'customfield_10050']) {
    let state;
    try {
      state = fieldState({ fields: { customfield_10050: 'set' }, fieldId: 'customfield_10050', available });
    } catch {
      state = 'THREW';
    }
    assert.notEqual(state, FIELD_STATES.FILLED, JSON.stringify(available));
  }
});

test('the edit metadata is asked for whenever a rule field looks empty or missing, in every empty shape, and not otherwise', () => {
  for (const value of Object.values(EMPTIES)) assert.equal(needsAvailability(['customfield_10050'], { customfield_10050: value }), true, JSON.stringify(value));
  for (const value of Object.values(FILLED)) assert.equal(needsAvailability(['customfield_10050'], { customfield_10050: value }), false, JSON.stringify(value));
  assert.equal(needsAvailability(['customfield_10050'], null), true);
  assert.equal(needsAvailability([], {}), false);
  assert.equal(needsAvailability(['a', 'b'], { a: 'set', b: null }), true, 'one of two looks empty');
});

// -------------------------------------------- 5. malformed rule definitions

test('a field rule without a usable field ID is not understood and never passes', () => {
  for (const rule of [{ type: 'field' }, { type: 'field', fieldId: null }, { type: 'field', fieldId: 10050 }, { type: 'field', fieldId: ['customfield_10050'] }, { type: 'field', fieldId: { id: 'customfield_10050' } }]) {
    const verdict = check(rule, workItem({ customfield_10050: 'set', 10050: 'set' }));
    assert.equal(verdict.passed, false, JSON.stringify(rule));
    assert.equal(verdict.reason, 'UNKNOWN_RULE', JSON.stringify(rule));
  }
});

test('a rule of an unknown type, a missing rule, or a type in another letter case never passes', () => {
  for (const rule of [null, undefined, {}, 'field', 7, [], { type: 'Field', fieldId: 'customfield_10050' }, { type: 'LABEL', label: 'x' }, { type: 'equals', fieldId: 'customfield_10050', value: 'High' }, { type: 'links' }]) {
    const verdict = check(rule, workItem({ customfield_10050: 'set' }, { labels: ['x'] }));
    assert.equal(verdict.passed, false, JSON.stringify(rule));
    assert.equal(verdict.reason, 'UNKNOWN_RULE', JSON.stringify(rule));
  }
});

test('a check of an unknown kind never passes, and neither does a lower-case field_rule', () => {
  assert.equal(check(fieldRule(), workItem({ customfield_10050: 'set' }), 'field_rule').reason, 'UNKNOWN_KIND');
  assert.equal(check(fieldRule(), workItem({ customfield_10050: 'set' }), 'SOMETHING').passed, false);
  assert.equal(gate(fieldRule(), workItem({ customfield_10050: 'set' })).code, CODES.APPROVAL_MISSING, 'sanity: the same rule as FIELD_RULE passes the check');
});

test('a field rule that names an operator this version does not know (equals, not empty with a value) is not evaluated as "is filled"', { todo: 'DEFECT: evaluate.js:28 a { type: "field" } rule is decided by the field ID alone, so { fieldId, operator: "equals", value: "High" } passes on any filled value, e.g. "Low"; the comment above promises "a rule this version does not understand blocks"' }, () => {
  const rule = { type: 'field', fieldId: 'customfield_10054', operator: 'equals', value: 'High' };
  const verdict = check(rule, workItem({ customfield_10054: { value: 'Low' } }));
  assert.equal(verdict.passed, false);
});

test('a label rule that names an operator this version does not know (absent, negate) is not evaluated as "is present"', { todo: 'DEFECT: evaluate.js:23 a { type: "label" } rule is decided by the label alone, so { label, negate: true } or { label, operator: "absent" } passes when the label IS present' }, () => {
  for (const extra of [{ negate: true }, { operator: 'absent' }, { operator: 'not' }]) {
    const verdict = check({ type: 'label', label: 'rollback-plan', ...extra }, workItem({}, { labels: ['rollback-plan'] }));
    assert.equal(verdict.passed, false, JSON.stringify(extra));
  }
});

test('a link rule that names an operator this version does not know is not evaluated as "has the link"', { todo: 'DEFECT: linkrule.js:132 evaluateLinkRule reads only the link type, direction and target type; { negate: true } or { operator: "absent" } passes when the link exists' }, () => {
  const verdict = check({ ...LINK_RULE, negate: true }, workItem({ issuelinks: [link()] }));
  assert.equal(verdict.passed, false);
});

// ----------------------------------------------------------- 6. labels

test('a label matches in any letter case, as the rule and as the work item write it', () => {
  for (const [rule, labels] of [['rollback-plan', ['Rollback-Plan']], ['ROLLBACK-PLAN', ['rollback-plan']], ['Rollback-Plan', ['ROLLBACK-PLAN', 'other']]]) {
    assert.equal(check(labelRule(rule), workItem({}, { labels })).passed, true, `${rule} vs ${labels}`);
  }
});

test('labels with unicode match across letter case and nothing else', () => {
  assert.equal(check(labelRule('откат'), workItem({}, { labels: ['ОТКАТ'] })).passed, true);
  assert.equal(check(labelRule('ÜBER-PLAN'), workItem({}, { labels: ['über-plan'] })).passed, true);
  assert.equal(check(labelRule('日本語'), workItem({}, { labels: ['日本語'] })).passed, true);
  assert.equal(check(labelRule('🚀'), workItem({}, { labels: ['🚀'] })).passed, true);
  assert.equal(check(labelRule('rollback-plan'), workItem({}, { labels: ['rollback-plan-2', 'xrollback-plan', 'rollback'] })).passed, false, 'no substring match');
});

test('a label written with a combining accent and the same label written as one character do not match: the check stays open, never passes', () => {
  const composed = 'café';
  const decomposed = 'café';
  assert.equal(check(labelRule(composed), workItem({}, { labels: [decomposed] })).passed, false);
  assert.equal(check(labelRule(decomposed), workItem({}, { labels: [composed] })).passed, false);
});

test('a label with a space around it, or in the middle, is another label than the rule names: closed, not open', () => {
  for (const label of [' rollback-plan', 'rollback-plan ', 'rollback plan', 'rollback-plan\n']) {
    assert.equal(check(labelRule(), workItem({}, { labels: [label] })).passed, false, JSON.stringify(label));
  }
});

test('the same label twice is one match, and a rule with an empty label does not pass on a work item without labels', () => {
  assert.equal(check(labelRule(), workItem({}, { labels: ['rollback-plan', 'ROLLBACK-PLAN'] })).passed, true);
  assert.equal(check(labelRule(''), workItem({}, { labels: [] })).passed, false);
  assert.equal(check(labelRule(), workItem({}, { labels: undefined })).passed, false);
  assert.equal(check(labelRule(), workItem({}, { labels: null })).passed, false);
});

test('a label rule whose label is not a string is not understood and never passes', () => {
  for (const label of [undefined, null, 7, ['rollback-plan'], { label: 'rollback-plan' }]) {
    const verdict = check({ type: 'label', label }, workItem({}, { labels: ['rollback-plan', 7, null] }));
    assert.equal(verdict.passed, false, JSON.stringify(label));
    assert.equal(verdict.reason, 'UNKNOWN_RULE', JSON.stringify(label));
  }
});

test('an empty label rule does not pass because the work item carries an empty label', { todo: 'DEFECT: evaluate.js:24 { label: "" } matches a "" entry of labels; a rule with no label should be UNKNOWN_RULE' }, () => {
  assert.equal(check(labelRule(''), workItem({}, { labels: [''] })).passed, false);
});

test('a null or an object among the labels is not the label "null" or "[object Object]"', { todo: 'DEFECT: evaluate.js:25 String(label) turns [null] into the label "null" and an object into "[object object]"; a rule for the label "null" passes on a work item with no labels but one null entry' }, () => {
  assert.equal(check(labelRule('null'), workItem({}, { labels: [null] })).passed, false);
  assert.equal(check(labelRule('undefined'), workItem({}, { labels: [undefined] })).passed, false);
  assert.equal(check(labelRule('7'), workItem({}, { labels: [7] })).passed, false);
});

test('labels read case-insensitively but components read with trimming and collapsed spaces: the two comparisons differ, as pinned here', () => {
  // The label rule: only letter case is folded.
  assert.equal(check(labelRule('rollback-plan'), workItem({}, { labels: [' rollback-plan'] })).passed, false);
  // The component rule: letter case, trimming and inner spaces.
  assert.equal(applyTransition(workItem(), { components: [{ name: ' Payments   DB ' }] }).components[0], 'payments db');
});

// ------------------------------------ 7. the transition screen (applyTransition)

test('a field cleared on the transition screen is empty whatever was stored: null, an empty list, undefined', () => {
  for (const cleared of [null, [], undefined, '', '   ', doc()]) {
    const after = applyTransition(workItem({ customfield_10050: 'stored text' }), { customfield_10050: cleared });
    assert.equal(check(fieldRule(), after).passed, false, JSON.stringify(cleared));
    assert.equal(check(fieldRule(), after).reason, 'FIELD_EMPTY', JSON.stringify(cleared));
  }
});

test('a field filled on the transition screen counts over an empty stored value, and an unrelated field is left as stored', () => {
  const stored = workItem({ customfield_10050: null, customfield_10052: 5 });
  const after = applyTransition(stored, { customfield_10050: doc(paragraph('Run the down migration.')) });
  assert.equal(check(fieldRule(), after).passed, true);
  assert.equal(check(fieldRule('customfield_10052'), after).passed, true, 'stored value of a field the screen did not touch');
});

test('a field the screen set counts as on the work item even when its edit metadata lacks it, and cleared there stays EMPTY, not UNAVAILABLE', () => {
  const stored = workItem({}, { availableFields: new Set(['summary']) });
  const filled = applyTransition(stored, { customfield_10050: 'set' });
  assert.equal(check(fieldRule(), filled).passed, true);
  const cleared = applyTransition(stored, { customfield_10050: null });
  assert.equal(check(fieldRule(), cleared).reason, 'FIELD_EMPTY');
});

test('modified fields that are not an object of fields change nothing', () => {
  const stored = workItem({ customfield_10050: 'stored' });
  for (const modified of [undefined, null, [], ['customfield_10050'], 'customfield_10050', 7, true, {}]) {
    assert.equal(applyTransition(stored, modified), stored, JSON.stringify(modified));
  }
  assert.equal(applyTransition(null, { a: 1 }), null);
  assert.equal(applyTransition(undefined, { a: 1 }), undefined);
});

test('applyTransition changes neither its item nor its modified fields (frozen inputs do not throw)', () => {
  const stored = frozen(workItem({ customfield_10050: 'stored', issuelinks: [link()] }, { labels: ['a'] }));
  const modified = frozen({ customfield_10050: null, labels: ['b'], components: [{ name: 'checkout-cache' }], issuelinks: [link({ key: 'PAY-51', id: '10051' })] });
  const after = applyTransition(stored, modified);
  assert.deepEqual(after.labels, ['b']);
  assert.deepEqual(after.components, ['checkout-cache']);
  assert.deepEqual(after.storedComponents, ['payments-db']);
  assert.equal(after.fields.issuelinks.length, 2);
  assert.deepEqual(stored.labels, ['a']);
  assert.equal(stored.fields.issuelinks.length, 1);
});

test('labels set on the screen replace the stored ones, a cleared or malformed list leaves none, and only strings survive', () => {
  const stored = workItem({}, { labels: ['rollback-plan'] });
  assert.deepEqual(applyTransition(stored, { labels: ['a', 7, null, { name: 'b' }, 'c'] }).labels, ['a', 'c']);
  for (const labels of [null, [], 'rollback-plan', { 0: 'rollback-plan' }, 7, undefined]) {
    assert.deepEqual(applyTransition(stored, { labels }).labels, [], JSON.stringify(labels));
    assert.equal(check(labelRule(), applyTransition(stored, { labels })).passed, false, JSON.stringify(labels));
  }
  assert.deepEqual(applyTransition(stored, { customfield_10050: 'x' }).labels, ['rollback-plan'], 'untouched when the screen does not name labels');
});

test('components set on the screen are normalised and choose the lessons: a cleared list ends the lessons, so the gate says NO_LESSONS', () => {
  const stored = workItem({});
  assert.deepEqual(applyTransition(stored, { components: [{ name: 'Checkout-Cache' }, { name: 'checkout-cache' }, { name: '  ' }, null, 'x'] }).components, ['checkout-cache', 'x']);
  const cleared = applyTransition(stored, { components: null });
  assert.deepEqual(cleared.components, []);
  assert.deepEqual(cleared.storedComponents, ['payments-db']);
  assert.equal(evaluate({ item: cleared, lessons: [lessonWith(labelRule())] }).gate.code, CODES.NO_LESSONS);
});

test('a components value that is not a list does not end the lessons that apply', { todo: 'DEFECT: fieldrule.js:162 a string or object under "components" is normalised to [], so the work item has no components, no lesson applies, and the gate passes with NO_LESSONS instead of failing closed (the label branch next to it also drops a malformed value, but there that only closes the check)' }, () => {
  const stored = workItem({});
  for (const components of ['payments-db', { name: 'payments-db' }, 7]) {
    const after = applyTransition(stored, { components });
    const result = evaluate({ item: after, lessons: [lessonWith(labelRule())] });
    assert.notEqual(result.gate.code, CODES.NO_LESSONS, JSON.stringify(components));
  }
});

test('modifiedFieldsOf reads the top of the event first, then transition, and nothing that is not a plain object', () => {
  const top = { customfield_10050: 'a' };
  const inner = { customfield_10050: 'b' };
  assert.equal(modifiedFieldsOf({ modifiedFields: top, transition: { modifiedFields: inner } }), top);
  assert.equal(modifiedFieldsOf({ transition: { modifiedFields: inner } }), inner);
  assert.equal(modifiedFieldsOf({ modifiedFields: null, transition: { modifiedFields: inner } }), inner);
  for (const event of [undefined, null, {}, { modifiedFields: [] }, { modifiedFields: 'x' }, { modifiedFields: 7 }, { transition: null }, { transition: { modifiedFields: [] } }]) {
    assert.equal(modifiedFieldsOf(event), null, JSON.stringify(event));
  }
  assert.deepEqual(modifiedFieldsOf({ modifiedFields: {} }), {}, 'an empty object is passed on and changes nothing');
});

test('a top-level modifiedFields that is malformed hides the documented one inside transition', () => {
  // `??` only falls through on null/undefined: [] or 'x' at the top wins and is then rejected, so the real values are not read.
  const inner = { customfield_10050: 'b' };
  assert.equal(modifiedFieldsOf({ modifiedFields: [], transition: { modifiedFields: inner } }), null);
});

// ---------------------------------------------------- 8. picking a field

test('the picker offers a field once by name and kind, trims the name, and drops what has no name', () => {
  const fields = [
    { id: 'customfield_1', name: '  Risk  ', schema: { type: 'option' } },
    { id: 'customfield_2', name: '', schema: { type: 'option' } },
    { id: 'customfield_3', name: '   ', schema: { type: 'option' } },
    { id: 'customfield_4', name: 7, schema: { type: 'option' } },
    { id: 'customfield_5', schema: { type: 'option' } },
    { name: 'No ID', schema: { type: 'option' } },
    null,
    undefined,
    'junk',
  ];
  assert.deepEqual(fieldOptions(fields), [{ id: 'customfield_1', name: 'Risk', fieldType: 'single choice' }]);
});

test('two fields with the same name stay apart by ID, and the kinds follow the schema, not the name', () => {
  const options = fieldOptions([
    { id: 'customfield_20', name: 'Plan', schema: { type: 'string' } },
    { id: 'customfield_10', name: 'Plan', schema: { type: 'number' } },
  ]);
  assert.deepEqual(options.map((option) => [option.id, option.fieldType]), [['customfield_10', 'number'], ['customfield_20', 'text']]);
});

test('fields that Jira or an app fills in, or whose shape a rule cannot read, are not offered and not accepted', () => {
  const custom = (kind, type = 'string') => ({ id: 'customfield_30', name: 'X', schema: { type, custom: `com.atlassian.jira.plugin.system.customfieldtypes:${kind}` } });
  for (const kind of ['forms-total', 'read-only-text', 'jpo-ranking', 'firstresponsedate', 'sd-request-feedback-date']) assert.equal(fieldTypeOf(custom(kind)), null, kind);
  assert.equal(fieldTypeOf(custom('textfield')), 'text');
  assert.equal(fieldTypeOf(custom('textarea')), 'paragraph');
  for (const type of ['option-with-child', 'any', 'priority', 'project', 'issuelinks', 'array-of-json', undefined, null]) {
    assert.equal(fieldTypeOf({ id: 'customfield_31', name: 'X', schema: { type } }), null, String(type));
  }
  for (const items of ['component', 'string', 'json', 'group', undefined]) {
    assert.equal(fieldTypeOf({ id: 'customfield_32', name: 'X', schema: { type: 'array', items } }), null, String(items));
  }
  assert.equal(fieldTypeOf(null), null);
  assert.equal(fieldTypeOf({ name: 'no id', schema: { type: 'string' } }), null);
  assert.equal(fieldTypeOf({ id: 'customfield_33' }), null, 'no schema');
});

test('a custom field named like a system field is judged by its own ID, so only the system IDs are excluded', () => {
  assert.equal(fieldTypeOf({ id: 'customfield_40', name: 'Summary', schema: { type: 'string' } }), 'text');
  assert.equal(fieldTypeOf({ id: 'summary', name: 'Summary', schema: { type: 'string' } }), null);
  assert.equal(fieldTypeOf({ id: 'SUMMARY', name: 'Summary', schema: { type: 'string' } }), 'text', 'an excluded ID in another case is not excluded (Jira IDs are lower-case; pinned)');
});

test('the description is a paragraph field, a plain string field named description by schema.custom is too, and a system string is text', () => {
  assert.equal(fieldTypeOf({ id: 'description', name: 'Description', schema: { type: 'string' } }), 'paragraph');
  assert.equal(fieldTypeOf({ id: 'environment', name: 'Environment', schema: { type: 'string' } }), 'text');
});

test('resolving field rules refuses an ID that is not on the site, in another case, a name, an object, a list, and keeps other kinds as sent', () => {
  const fields = [{ id: 'customfield_10050', name: 'Rollback plan', schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea' } }];
  for (const fieldId of ['Rollback plan', 'CUSTOMFIELD_10050', ' customfield_10050', ['customfield_10050'], { toString: () => 'customfield_10050' }, 10050, null, undefined, 'constructor', '__proto__']) {
    const resolved = resolveFieldRules([{ kind: 'FIELD_RULE', rule: { type: 'field', fieldId } }], fields);
    assert.equal(resolved.ok, false, JSON.stringify(fieldId));
  }
  assert.deepEqual(resolveFieldRules(null, fields), { ok: true, checks: [] });
  assert.deepEqual(resolveFieldRules([], null), { ok: true, checks: [] });
  assert.equal(resolveFieldRules([{ kind: 'FIELD_RULE', rule: { type: 'field', fieldId: 'customfield_10050' } }], null).ok, false, 'no field list: nothing resolves');
  const label = { kind: 'FIELD_RULE', title: 'Label "x" is present', rule: { type: 'label', label: 'x' } };
  assert.deepEqual(resolveFieldRules([label], fields).checks, [label]);
});

test('the field IDs a lesson names are listed once, only for field rules with a string ID', () => {
  const lessons = [
    { checks: [{ kind: 'FIELD_RULE', rule: { type: 'field', fieldId: 'a' } }, { kind: 'FIELD_RULE', rule: { type: 'field', fieldId: 'a' } }] },
    { checks: [{ kind: 'FIELD_RULE', rule: { type: 'field', fieldId: 'b' } }, { kind: 'ATTESTATION', rule: { type: 'field', fieldId: 'c' } }, { kind: 'FIELD_RULE', rule: { type: 'field', fieldId: '' } }, { kind: 'FIELD_RULE', rule: { type: 'field' } }] },
    {},
    { checks: null },
  ];
  assert.deepEqual(fieldRuleIds(lessons), ['a', 'b']);
  assert.deepEqual(fieldRuleIds(null), []);
});

// ----------------------------------------------- 9. what the panel may send

test('a check the browser sends must be one of the known kinds: a ready-made rule, an empty label or a blank field ID is refused', () => {
  const refused = [
    {},
    null,
    { kind: 'FIELD_RULE' },
    { kind: 'FIELD_RULE', rule: { type: 'field', fieldId: 'customfield_10050' } },
    { kind: 'field_rule', label: 'x' },
    { kind: 'FIELD_RULE', label: '' },
    { kind: 'FIELD_RULE', label: '   ' },
    { kind: 'FIELD_RULE', label: null },
    { kind: 'FIELD_RULE', label: 'two words' },
    { kind: 'FIELD_RULE', label: 'tab\there' },
    { kind: 'FIELD_RULE', label: 'a'.repeat(256) },
    { kind: 'FIELD_RULE', fieldId: '' },
    { kind: 'FIELD_RULE', fieldId: 'customfield_1; DROP' },
    { kind: 'FIELD_RULE', fieldId: 'customfield-1' },
    { kind: 'FIELD_RULE', fieldId: 'ü' },
    { kind: 'FIELD_RULE', fieldId: 12345 },
    { kind: 'FIELD_RULE', link: null },
    { kind: 'FIELD_RULE', link: 'x' },
    { kind: 'FIELD_RULE', link: [] },
  ];
  for (const sent of refused) assert.throws(() => parseCheck(sent), InputError, JSON.stringify(sent));
});

test('a label is stored trimmed and as written, a field ID by its characters, and the label wins when a check names both', () => {
  assert.deepEqual(parseCheck({ kind: 'FIELD_RULE', label: '  Rollback-Plan ' }).rule, { type: 'label', label: 'Rollback-Plan' });
  assert.deepEqual(parseCheck({ kind: 'FIELD_RULE', label: 'откат-🚀' }).rule, { type: 'label', label: 'откат-🚀' });
  assert.deepEqual(parseCheck({ kind: 'FIELD_RULE', fieldId: 'customfield_12345' }).rule, { type: 'field', fieldId: 'customfield_12345' });
  assert.deepEqual(parseCheck({ kind: 'FIELD_RULE', label: 'x', fieldId: 'customfield_1', link: { linkTypeId: '1' } }).rule, { type: 'label', label: 'x' });
});

test('a label with a no-break or ideographic space is refused like one with a plain space', () => {
  for (const label of ['a b', 'a　b', 'a b']) assert.throws(() => parseCheck({ kind: 'FIELD_RULE', label }), InputError, JSON.stringify(label));
});

// --------------------------------------------------- 10. link types, options

test('link options: the two directions, one when they read the same in any letter case, and nothing for a broken type', () => {
  const options = linkOptions([
    { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
    { id: '2', name: 'Relates', inward: 'Relates To', outward: 'relates to' },
    { id: '3', name: 'Padded', inward: '  duplicates ', outward: 'duplicates' },
    { id: 4, name: 'Numeric ID', inward: 'a', outward: 'b' },
    { id: '5', name: 'No outward', inward: 'a', outward: '' },
    { id: '6', name: 'No inward', inward: '   ', outward: 'b' },
    { id: '7', name: '', inward: 'a', outward: 'b' },
    { id: '8', inward: 'a', outward: 'b' },
    { id: 'abc', name: 'Letters', inward: 'a', outward: 'b' },
    { id: '', name: 'No id', inward: 'a', outward: 'b' },
    { id: '1'.repeat(19), name: 'Too long', inward: 'a', outward: 'b' },
    { id: '9', name: 'Unicode', inward: 'ÉQUIPE', outward: 'équipe' },
    null,
    'junk',
    {},
  ]);
  assert.deepEqual(options.map(linkOptionValue).sort(), ['1:inward', '1:outward', '2:any', '3:any', '4:inward', '4:outward', '9:any']);
  assert.equal(linkOptions(undefined).length, 0);
  assert.equal(linkOptions({ id: '1' }).length, 0, 'not a list');
});

test('target type options keep types of the same name apart by ID, drop what has no numeric ID or name, and list each ID once', () => {
  const options = targetTypeOptions([
    { id: '2', name: 'Task' },
    { id: 1, name: 'Task' },
    { id: '1', name: 'Dup of the number' },
    { id: '3', name: '  ' },
    { id: 'x', name: 'Letters' },
    { name: 'No ID' },
    null,
  ]);
  assert.deepEqual(options, [{ id: '1', name: 'Task' }, { id: '2', name: 'Task' }]);
});

test('a link rule the browser sent as IDs: a number or a numeric string for the IDs is read, anything else is refused', () => {
  assert.deepEqual(parseLinkRule({ linkTypeId: 10010, direction: 'outward', targetTypeId: 10020 }), { type: 'link', linkTypeId: '10010', direction: 'outward', targetTypeId: '10020' });
  assert.deepEqual(parseLinkRule({ linkTypeId: '10003' }), { type: 'link', linkTypeId: '10003', direction: null, targetTypeId: null });
  assert.deepEqual(parseLinkRule({ linkTypeId: '10003', targetTypeId: '' }), { type: 'link', linkTypeId: '10003', direction: null, targetTypeId: null }, 'an empty target is "any type"');
  for (const link of [
    undefined, null, {}, 'x', [], { linkTypeId: '' }, { linkTypeId: 'abc' }, { linkTypeId: '-1' }, { linkTypeId: '1.5' }, { linkTypeId: ' 10010' }, { linkTypeId: '1'.repeat(19) },
    { linkTypeId: '10010', direction: '' }, { linkTypeId: '10010', direction: 'any' }, { linkTypeId: '10010', direction: 'OUTWARD' }, { linkTypeId: '10010', direction: 'sideways' }, { linkTypeId: '10010', direction: 0 }, { linkTypeId: '10010', direction: false },
    { linkTypeId: '10010', targetTypeId: 'x' }, { linkTypeId: '10010', targetTypeId: false }, { linkTypeId: '10010', targetTypeId: '1 2' },
  ]) {
    assert.equal(parseLinkRule(link), null, JSON.stringify(link));
  }
});

const LINK_TYPES = [
  { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' },
  { id: '10010', name: 'Rollback', inward: 'is the rollback plan for', outward: 'has rollback plan' },
];
const ISSUE_TYPES = [{ id: '10020', name: 'Rollback plan' }, { id: '10001', name: 'Task' }];

test('resolving a link rule: the direction must be one the type offers (any only for a symmetric type), the target must be on the site', () => {
  const resolve = (rule) => resolveLinkRules([{ kind: 'FIELD_RULE', rule: { type: 'link', ...rule } }], LINK_TYPES, ISSUE_TYPES);
  assert.equal(resolve({ linkTypeId: '10003', direction: null }).ok, true);
  assert.equal(resolve({ linkTypeId: '10003', direction: 'any' }).ok, true, 'the string "any" is how a symmetric option is keyed');
  assert.equal(resolve({ linkTypeId: '10003', direction: 'any' }).checks[0].rule.direction, null, 'and is stored as null');
  assert.equal(resolve({ linkTypeId: '10010', direction: 'any' }).ok, false);
  assert.equal(resolve({ linkTypeId: '10010', direction: undefined }).ok, false);
  assert.equal(resolve({ linkTypeId: '10010', direction: 'INWARD' }).ok, false);
  assert.equal(resolve({ linkTypeId: 10010, direction: 'outward' }).ok, true, 'a numeric ID is keyed by its text');
  assert.equal(resolve({ linkTypeId: '10010', direction: 'outward', targetTypeId: 10020 }).ok, false, 'a numeric target ID is not found in the string-keyed list');
  assert.equal(resolve({ linkTypeId: '10010', direction: 'outward', targetTypeId: 0 }).ok, true, '0 and "" mean any type: pinned');
  assert.equal(resolve({ linkTypeId: '10010', direction: 'outward', targetTypeId: '' }).checks[0].rule.targetTypeId, null);
  assert.equal(resolve({ linkTypeId: '10010', direction: 'outward', targetTypeId: ' 10020' }).ok, false);
  assert.equal(resolveLinkRules([{ kind: 'FIELD_RULE', rule: { type: 'link', linkTypeId: '10010', direction: 'outward' } }], null, null).ok, false, 'no link types: nothing resolves');
  assert.deepEqual(resolveLinkRules(null, LINK_TYPES, ISSUE_TYPES), { ok: true, checks: [] });
});

test('resolved link rules take names from Jira and drop what the browser added', () => {
  const resolved = resolveLinkRules([{ kind: 'FIELD_RULE', title: 'Forged', rule: { type: 'link', linkTypeId: '10010', direction: 'outward', targetTypeId: '10020', linkTypeName: 'Forged', linkLabel: 'forged', targetTypeName: 'Forged', negate: true } }], LINK_TYPES, ISSUE_TYPES);
  assert.deepEqual(resolved.checks[0].rule, LINK_RULE);
  assert.equal(resolved.checks[0].title, 'Linked to a work item of type Rollback plan (has rollback plan)');
});

// --------------------------------------------------------- 11. link evaluation

test('a link on the right side of a non-symmetric type counts, and the same link read from the other end does not', () => {
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ side: 'outwardIssue' })]).passed, true);
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ side: 'inwardIssue' })]).passed, false);
  const inward = { ...LINK_RULE, direction: 'inward' };
  assert.equal(evaluateLinkRule(inward, [link({ side: 'inwardIssue' })]).passed, true);
  assert.equal(evaluateLinkRule(inward, [link({ side: 'outwardIssue' })]).passed, false);
});

test('direction any (null) matches either side, for a symmetric type and for a rule that does not name one', () => {
  const any = { ...LINK_RULE, direction: null, targetTypeId: null };
  for (const side of ['outwardIssue', 'inwardIssue']) assert.equal(evaluateLinkRule(any, [link({ side, otherType: '10001' })]).passed, true, side);
  assert.equal(evaluateLinkRule({ ...any, direction: undefined }, [link({ side: 'inwardIssue' })]).passed, true);
});

test('a direction that is not outward, inward or empty matches nothing: a rule saved with a typo is closed, not open', () => {
  for (const direction of ['sideways', 'OUTWARD', 'Outward', ' outward', 'any', 1, true, {}, []]) {
    assert.equal(evaluateLinkRule({ ...LINK_RULE, direction }, [link({ side: 'outwardIssue' }), link({ side: 'inwardIssue' })]).passed, false, JSON.stringify(direction));
  }
});

test('a direction that is empty but not null (empty string, 0, false) is not read as "any direction"', { todo: 'DEFECT: linkrule.js:136 (!rule.direction) treats "", 0 and false as no direction, so a malformed direction passes on a link of either side instead of being UNKNOWN_RULE; parseLinkRule refuses them on input, a stored or imported rule is not checked again' }, () => {
  for (const direction of ['', 0, false]) {
    assert.equal(evaluateLinkRule({ ...LINK_RULE, direction }, [link({ side: 'inwardIssue' })]).passed, false, JSON.stringify(direction));
  }
});

test('a target type must be the very type: another type, no type read, a type given by name only, or a lookalike ID do not match', () => {
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ otherType: '10001' })]).passed, false, 'a link to a Task');
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ otherType: null })]).passed, false, 'its type was not read');
  const byName = { type: { id: '10010' }, outwardIssue: { key: 'PAY-50', fields: { issuetype: { name: 'Rollback plan' } } } };
  assert.equal(evaluateLinkRule(LINK_RULE, [byName]).passed, false, 'the name of the other work item type is never matched');
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ otherType: '1002' })]).passed, false);
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ otherType: '100200' })]).passed, false);
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ otherType: 10020 })]).passed, true, 'a numeric type ID reads as its text');
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ otherType: 'null' })]).passed, false);
});

test('with no target type named, a link of the right type and side passes whatever the other end is', () => {
  const noTarget = { ...LINK_RULE, targetTypeId: null, targetTypeName: null };
  for (const otherType of ['10001', '10020', null]) assert.equal(evaluateLinkRule(noTarget, [link({ otherType })]).passed, true, String(otherType));
});

test('one matching link among others is enough, and a wrong link of the right type does not hide it', () => {
  const links = [link({ typeId: '10000', name: 'Blocks' }), link({ otherType: '10001', key: 'PAY-51', id: '10051' }), link({ side: 'inwardIssue', key: 'PAY-52', id: '10052' }), link({ key: 'PAY-53', id: '10053' })];
  assert.equal(evaluateLinkRule(LINK_RULE, links).passed, true);
  assert.equal(evaluateLinkRule(LINK_RULE, links.slice(0, 3)).passed, false);
});

test('the link type is decided by ID when the link has one: the same name with another ID, or the right ID with another name, behaves by ID', () => {
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ typeId: '10000', name: 'Rollback' })]).passed, false, 'same name, other ID');
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ typeId: '10010', name: 'Renamed' })]).passed, true, 'renamed type, same ID');
  assert.equal(evaluateLinkRule(LINK_RULE, [link({ typeId: 10010 })]).passed, true, 'a numeric ID reads as its text');
});

test('a link with only a type name matches by that name exactly: another letter case or padding does not, and no name matches nothing', () => {
  const named = (name) => ({ type: { name }, outwardIssue: { key: 'PAY-50', fields: { issuetype: { id: '10020' } } } });
  assert.equal(evaluateLinkRule(LINK_RULE, [named('Rollback')]).passed, true);
  assert.equal(evaluateLinkRule(LINK_RULE, [named('  Rollback ')]).passed, true, 'padding is trimmed');
  assert.equal(evaluateLinkRule(LINK_RULE, [named('rollback')]).passed, false);
  assert.equal(evaluateLinkRule(LINK_RULE, [named('')]).passed, false);
  assert.equal(evaluateLinkRule(LINK_RULE, [named(undefined)]).passed, false);
  assert.equal(evaluateLinkRule({ ...LINK_RULE, linkTypeName: undefined }, [named(undefined)]).passed, false, 'a rule without a name does not match a link without one');
  assert.equal(evaluateLinkRule({ ...LINK_RULE, linkTypeName: '' }, [named('')]).passed, false);
  assert.equal(evaluateLinkRule(LINK_RULE, [{ outwardIssue: { key: 'PAY-50' } }]).passed, false, 'a link with no type at all');
});

test('a link rule with a missing or malformed link type ID is UNKNOWN_RULE and never passes, whatever the links', () => {
  const links = [link(), link({ side: 'inwardIssue' })];
  for (const linkTypeId of [undefined, null, '', ' 10010', '10010 ', '10.010', '-10010', 'abc', '1'.repeat(19), {}, [], false]) {
    const verdict = evaluateLinkRule({ ...LINK_RULE, linkTypeId }, links);
    assert.deepEqual(verdict, { passed: false, reason: 'UNKNOWN_RULE' }, JSON.stringify(linkTypeId));
  }
  assert.deepEqual(evaluateLinkRule(null, links), { passed: false, reason: 'UNKNOWN_RULE' });
  assert.deepEqual(evaluateLinkRule(undefined, links), { passed: false, reason: 'UNKNOWN_RULE' });
});

test('a link rule whose type ID is a number is closed, not open: the guard reads it as text but the comparison is strict', () => {
  const verdict = evaluateLinkRule({ ...LINK_RULE, linkTypeId: 10010 }, [link()]);
  assert.equal(verdict.passed, false);
  assert.equal(verdict.reason, 'LINK_MISSING', 'not UNKNOWN_RULE: pinned');
  assert.equal(evaluateLinkRule({ ...LINK_RULE, targetTypeId: 10020 }, [link()]).passed, false);
});

test('a target type ID that is empty is "any type" for a stored rule too, and 0 or false are as well', () => {
  for (const targetTypeId of ['', 0, false, null, undefined]) {
    assert.equal(evaluateLinkRule({ ...LINK_RULE, targetTypeId }, [link({ otherType: '10001' })]).passed, true, JSON.stringify(targetTypeId));
  }
});

test('links Jira did not send in a list never pass: undefined, null, an object, a string, a list of junk', () => {
  for (const links of [undefined, null, {}, 'link', 7, [null], [undefined], [[]], ['x'], [{}], [{ type: { id: '10010' } }], [{ add: null }], [{ add: 'x' }], [{ remove: link() }]]) {
    assert.equal(evaluateLinkRule(LINK_RULE, links).passed, false, JSON.stringify(links));
  }
});

test('a link that names no work item at the other end does not count', { todo: 'DEFECT: linkrule.js:118 an outwardIssue/inwardIssue object with no id and no key still counts as a link, so a rule with no target type passes on { type: { id }, outwardIssue: {} }' }, () => {
  const noTarget = { ...LINK_RULE, targetTypeId: null, targetTypeName: null };
  for (const other of [{}, { key: '' }, { id: '', key: '' }, { fields: {} }]) {
    assert.equal(evaluateLinkRule(noTarget, [{ type: { id: '10010' }, outwardIssue: other }]).passed, false, JSON.stringify(other));
  }
});

test('a link whose only other end is null or not an object is not a link', () => {
  const noTarget = { ...LINK_RULE, targetTypeId: null, targetTypeName: null };
  for (const bad of [{ type: { id: '10010' }, outwardIssue: null }, { type: { id: '10010' }, outwardIssue: 'PAY-50' }, { type: { id: '10010' }, outwardIssue: 7 }, { type: { id: '10010' } }]) {
    assert.equal(evaluateLinkRule(noTarget, [bad]).passed, false, JSON.stringify(bad));
  }
  assert.deepEqual(normalizeLinks([{ type: { id: '10010' }, outwardIssue: [] }]).length, 1, 'an array is an object: it counts as an end without an identity (see the DEFECT above)');
});

test('a link rule through the gate: missing, wrongly placed or wrongly typed links keep CHECKS_OPEN with LINK_MISSING, never a pass', () => {
  for (const issuelinks of [undefined, null, [], {}, 'x', [link({ side: 'inwardIssue' })], [link({ otherType: '10001' })], [link({ typeId: '10000', name: 'Blocks' })]]) {
    const result = evaluate({ item: workItem(issuelinks === undefined ? {} : { issuelinks }), lessons: [lessonWith(LINK_RULE)] });
    assert.equal(result.gate.code, CODES.CHECKS_OPEN, JSON.stringify(issuelinks));
    assert.equal(result.lessons[0].checks[0].reason, 'LINK_MISSING', JSON.stringify(issuelinks));
  }
  assert.equal(evaluate({ item: workItem({ issuelinks: [link()] }), lessons: [lessonWith(LINK_RULE)] }).gate.code, CODES.APPROVAL_MISSING);
});

test('a link rule is looked for in the links of the work item, not in a field that happens to hold links', () => {
  const verdict = check(LINK_RULE, workItem({ customfield_10050: [link()], links: [link()] }, { issuelinks: [link()] }));
  assert.equal(verdict.passed, false);
});

test('whether any lesson has a link rule is decided by type link only, not by kind or by other rules', () => {
  assert.equal(hasLinkRules([{ checks: [{ kind: 'FIELD_RULE', rule: { type: 'link' } }] }]), true);
  assert.equal(hasLinkRules([{ checks: [{ kind: 'ATTESTATION', rule: { type: 'link' } }] }]), false);
  assert.equal(hasLinkRules([{ checks: [{ kind: 'FIELD_RULE', rule: { type: 'label' } }, { kind: 'FIELD_RULE', rule: null }] }]), false);
  assert.equal(hasLinkRules([{}, { checks: null }]), false);
  assert.equal(hasLinkRules(undefined), false);
});

// ------------------------------------- 12. links on the transition screen

test('a screen adds links and removes none: an edit that names a remove entry, null, an empty list or junk leaves every stored link', () => {
  const stored = workItem({ issuelinks: [link()] });
  for (const added of [null, undefined, [], {}, [{ remove: link() }], { remove: link() }, [{ remove: { id: 'L-10010-PAY-50' } }], 'x', 7]) {
    const after = applyTransition(stored, { issuelinks: added });
    assert.equal(after.fields.issuelinks.length, 1, JSON.stringify(added));
    assert.equal(evaluateLinkRule(LINK_RULE, after.fields.issuelinks).passed, true, JSON.stringify(added));
  }
});

test('by design, a link the transition itself removes still counts for the gate (documented in the README: removal is not prevented)', () => {
  // The event has no "remove" the gate could act on: the stored link counts, the remove entry is dropped as unreadable.
  const after = applyTransition(workItem({ issuelinks: [link()] }), { issuelinks: [{ remove: link() }] });
  assert.equal(check(LINK_RULE, after).passed, true);
});

test('links added on the screen count as added, in the REST format, wrapped as an edit, or as one object, and with no stored links read', () => {
  for (const added of [[link()], [{ add: link() }], link(), { add: link() }]) {
    assert.equal(check(LINK_RULE, applyTransition(workItem({ issuelinks: [] }), { issuelinks: added })).passed, true, JSON.stringify(added));
    assert.equal(check(LINK_RULE, applyTransition(workItem({}), { issuelinks: added })).passed, true, `${JSON.stringify(added)} with nothing stored`);
  }
});

test('a link added on the screen that does not satisfy the rule does not hide the stored one that does, nor stand in for it', () => {
  const wrong = link({ otherType: '10001', key: 'PAY-60', id: '10060' });
  assert.equal(check(LINK_RULE, applyTransition(workItem({ issuelinks: [link()] }), { issuelinks: [wrong] })).passed, true);
  assert.equal(check(LINK_RULE, applyTransition(workItem({ issuelinks: [] }), { issuelinks: [wrong] })).passed, false);
});

test('merging the same link twice counts it once, also when it is written by key in one place and by ID in the other', { todo: 'DEFECT: linkrule.js:150 the merge key uses id ?? key of the other work item, so a stored link (id and key) and the same link added by key only stay two entries, against the promise "entries that name the same other work item … count once"' }, () => {
  const stored = link({ key: 'PAY-50', id: '10050' });
  const addedByKey = { type: { id: '10010', name: 'Rollback' }, outwardIssue: { key: 'PAY-50' } };
  assert.equal(mergeLinks([stored], [addedByKey]).length, 1);
});

test('merging keeps a link of another type, direction or other end apart, and drops entries that are not links', () => {
  const a = link();
  assert.equal(mergeLinks([a], [link({ side: 'inwardIssue' })]).length, 2, 'the other direction');
  assert.equal(mergeLinks([a], [link({ typeId: '10000', name: 'Blocks' })]).length, 2, 'the other type');
  assert.equal(mergeLinks([a], [link({ key: 'PAY-51', id: '10051' })]).length, 2, 'the other work item');
  assert.deepEqual(mergeLinks([a, null, 'x', {}, { remove: a }], undefined), [a]);
  assert.deepEqual(mergeLinks('stored', 'added'), []);
});

test('links added on the screen name only the other work item: they need its type read before a target type counts', () => {
  const bare = { type: { id: '10010', name: 'Rollback' }, outwardIssue: { key: 'PAY-50' } };
  const after = applyTransition(workItem({ issuelinks: [] }), { issuelinks: [bare] });
  assert.deepEqual(linksWithoutTargetType(after.fields.issuelinks), ['PAY-50']);
  assert.equal(check(LINK_RULE, after).passed, false, 'not read yet: not a pass');
  const typed = withTargetTypes(after.fields.issuelinks, new Map([['PAY-50', '10020']]));
  assert.equal(check(LINK_RULE, { ...after, fields: { ...after.fields, issuelinks: typed } }).passed, true);
  // The lookup found another type, no type, or null: the rule stays open.
  for (const found of ['10001', undefined, null, '']) {
    const map = new Map([['PAY-50', found]]);
    const result = withTargetTypes(after.fields.issuelinks, map);
    assert.equal(check(LINK_RULE, { ...after, fields: { ...after.fields, issuelinks: result } }).passed, false, JSON.stringify(found));
  }
});

test('which links need their type read: only those with a reference and no type ID, once each, and a type given by name does not count as read', () => {
  const links = [
    link({ key: 'PAY-1', id: '1' }),
    { type: { id: '10010' }, outwardIssue: { key: 'PAY-2' } },
    { type: { id: '10010' }, outwardIssue: { key: 'PAY-2' } },
    { type: { id: '10010' }, inwardIssue: { id: '77', fields: { issuetype: { name: 'Task' } } } },
    { type: { id: '10010' }, outwardIssue: {} },
    { add: { type: { id: '10010' }, outwardIssue: { key: 'PAY-3' } } },
  ];
  assert.deepEqual(linksWithoutTargetType(links), ['PAY-2', '77', 'PAY-3']);
  assert.deepEqual(linksWithoutTargetType(undefined), []);
});

test('filling in a type changes only the links that lacked one and does not touch its input', () => {
  const typedAlready = link({ key: 'PAY-1', id: '1', otherType: '10001' });
  const bare = { type: { id: '10010' }, outwardIssue: { key: 'PAY-2' } };
  const wrapped = { add: { type: { id: '10010' }, inwardIssue: { id: '77' } } };
  const input = frozen([typedAlready, bare, wrapped, 'junk', null]);
  const out = withTargetTypes(input, new Map([['PAY-1', '10099'], ['PAY-2', '10020'], ['77', '10021']]));
  assert.equal(out[0], typedAlready, 'a link with a type is left as it is, whatever the map says');
  assert.equal(out[1].outwardIssue.fields.issuetype.id, '10020');
  assert.equal(out[2].inwardIssue.fields.issuetype.id, '10021');
  assert.deepEqual(out.slice(3), ['junk', null]);
  assert.equal(bare.outwardIssue.fields, undefined);
  assert.deepEqual(withTargetTypes(undefined, new Map()), []);
});

// -------------------------------------------------- 13. what the gate says

test('the gate message for an unavailable field names the field by its Jira name and, without a name, by its ID, and never says "empty"', () => {
  const named = gate(fieldRule(), workItem({}));
  assert.match(named.message, /the field Rollback plan is not available on this work item/);
  const bare = gate({ type: 'field', fieldId: 'customfield_10050' }, workItem({}));
  assert.match(bare.message, /the field customfield_10050 is not available/);
  assert.doesNotMatch(named.message, /is not done on/);
});

test('a lesson with a field rule, a label rule and a link rule is cleared only when all three pass', () => {
  const lesson = {
    ...lessonWith(fieldRule()),
    checks: [
      { id: 'C1', kind: 'FIELD_RULE', title: 'Rollback plan is filled in', rule: fieldRule() },
      { id: 'C2', kind: 'FIELD_RULE', title: 'Label', rule: labelRule() },
      { id: 'C3', kind: 'FIELD_RULE', title: 'Link', rule: LINK_RULE },
    ],
  };
  const everything = workItem({ customfield_10050: doc(paragraph('Run the down migration.')), issuelinks: [link()] }, { labels: ['Rollback-Plan'] });
  assert.equal(evaluate({ item: everything, lessons: [lesson] }).gate.code, CODES.APPROVAL_MISSING);
  const noLabel = { ...everything, labels: [] };
  const noLink = { ...everything, fields: { ...everything.fields, issuelinks: [] } };
  const emptyField = { ...everything, fields: { ...everything.fields, customfield_10050: doc(paragraph('  ')) } };
  for (const item of [noLabel, noLink, emptyField]) {
    const result = evaluate({ item, lessons: [lesson] });
    assert.equal(result.gate.code, CODES.CHECKS_OPEN);
    assert.equal(result.lessons[0].checks.filter((c) => !c.passed).length, 1);
  }
});

test('a lesson that no longer applies (the component was removed on the screen) is not held to its field rule', () => {
  const stored = workItem({}, { components: ['payments-db'] });
  const after = applyTransition(stored, { components: [{ name: 'other' }] });
  assert.equal(evaluate({ item: after, lessons: [lessonWith(fieldRule())] }).gate.code, CODES.NO_LESSONS);
  assert.equal(evaluate({ item: stored, lessons: [lessonWith(fieldRule())] }).gate.code, CODES.CHECKS_OPEN);
});
