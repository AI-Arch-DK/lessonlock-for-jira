// Adversarial tests for what people type (core/input.js), how Jira's rich text
// is read (core/adf.js), what counts as an incident (core/incident.js), the
// sample data (core/sample.js) and the expiry comment (core/notice.js).
//
// The defects these tests found are fixed; the tests that pinned them are plain
// tests now. A defect that turns up later goes in as `todo: 'DEFECT: …'`, a
// test that states what the code should do and fails on the current code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adfToBlocks } from '../../src/core/adf.js';
import { accessRequestComment } from '../../src/core/appaccess.js';
import { pageProposal } from '../../src/core/confluence.js';
import { clip, extractLessons, truncate } from '../../src/core/extract.js';
import { buildStamp, evaluate, stampHash } from '../../src/core/evaluate.js';
import {
  DEFAULT_INCIDENT_WORDS,
  describeIncidentMarkers,
  incidentAnswer,
  isIncident,
  MAX_INCIDENT_MARKER,
  MAX_INCIDENT_MARKERS,
  parseIncidentMarkers,
  readIncidentMarkers,
} from '../../src/core/incident.js';
import {
  InputError,
  LIMITS,
  parseCheck,
  parseComponents,
  parseEvidence,
  parseLessonEdit,
  parseQuote,
  parseStatement,
  scanFields,
  textInput,
} from '../../src/core/input.js';
import { noticeComment, noticeDecision, pushWithRetry, stampCovers, stampKeyNeedle } from '../../src/core/notice.js';
import { overrideComment } from '../../src/core/override.js';
import { parseReason, reviewProposal, sendBackComment } from '../../src/core/review.js';
import { SAMPLE_LABEL, sampleIssueTypes, sampleItems } from '../../src/core/sample.js';
import { bullets, cacheLesson, doc, heading, lockTimeout, paragraph, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

const refused = (fn, pattern) => assert.throws(fn, (error) => error instanceof InputError && error.code === 'INVALID_INPUT' && pattern.test(error.message));
const edit = (overrides = {}) => parseLessonEdit({ title: 't', statement: 's', components: 'a', checks: [], ...overrides });
const mention = (id = '557058:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', text = '@Jane Example') => ({ type: 'mention', attrs: { id, text } });
const textNode = (value) => ({ type: 'text', text: value });

// ---------------------------------------------------------------------------
// Input: limits at the boundary
// ---------------------------------------------------------------------------

test('the limits are the numbers the messages and the columns promise, and they cannot be changed at run time', () => {
  assert.deepEqual({ ...LIMITS }, { title: 255, statement: 2000, evidence: 2000, label: 255, components: 10, checks: 10, quote: 2000 });
  assert.ok(Object.isFrozen(LIMITS));
  assert.throws(() => { 'use strict'; LIMITS.title = 1e9; }, TypeError);
});

test('a title or a statement is accepted at its exact maximum and refused one character over', () => {
  assert.equal(edit({ title: 'x'.repeat(255) }).title.length, 255);
  refused(() => edit({ title: 'x'.repeat(256) }), /title is longer than 255/);
  assert.equal(edit({ statement: 'x'.repeat(2000) }).statement.length, 2000);
  refused(() => edit({ statement: 'x'.repeat(2001) }), /lesson is longer than 2000/);
  assert.equal(parseStatement('x'.repeat(2000)).length, 2000);
  refused(() => parseStatement('x'.repeat(2001)), /longer than 2000/);
  refused(() => parseStatement(''), /is required/);
});

test('evidence needs three characters and takes at most 2000, counted after trimming', () => {
  refused(() => parseEvidence('ab'), /at least 3 characters/);
  assert.equal(parseEvidence('abc'), 'abc');
  refused(() => parseEvidence('  ab  '), /at least 3 characters/);
  assert.equal(parseEvidence(`  ${'x'.repeat(2000)}  `).length, 2000, 'the padding does not count against the limit');
  refused(() => parseEvidence('x'.repeat(2001)), /longer than 2000/);
  refused(() => parseEvidence(''), /Evidence is required/);
});

test('a quote needs twelve characters and takes at most 2000', () => {
  refused(() => parseQuote('x'.repeat(11)), /at least 12 characters/);
  assert.equal(parseQuote('x'.repeat(12)).length, 12);
  assert.equal(parseQuote('x'.repeat(2000)).length, 2000);
  refused(() => parseQuote('x'.repeat(2001)), /longer than 2000/);
  refused(() => parseQuote('   '), /quote is required/);
});

test('check titles, labels and field IDs are accepted at their maximum and refused one over', () => {
  assert.equal(parseCheck({ kind: 'ATTESTATION', title: 'x'.repeat(255) }).title.length, 255);
  refused(() => parseCheck({ kind: 'ATTESTATION', title: 'x'.repeat(256) }), /longer than 255/);
  assert.equal(parseCheck({ kind: 'FIELD_RULE', label: 'x'.repeat(236) }).rule.label.length, 236, 'the check is titled after the label, 19 more characters');
  refused(() => parseCheck({ kind: 'FIELD_RULE', label: 'x'.repeat(237) }), /at most 236 characters/);
  refused(() => parseCheck({ kind: 'FIELD_RULE', label: 'x'.repeat(256) }), /longer than 255/);
  assert.equal(parseCheck({ kind: 'FIELD_RULE', fieldId: 'a'.repeat(64) }).rule.fieldId.length, 64);
  refused(() => parseCheck({ kind: 'FIELD_RULE', fieldId: 'a'.repeat(65) }), /longer than 64/);
  refused(() => parseCheck({ kind: 'FIELD_RULE', fieldId: 'customfield_1', title: 'x'.repeat(256) }), /longer than 255/);
});

test('ten components and ten checks pass, eleven are refused, and duplicates do not count twice', () => {
  const names = Array.from({ length: 11 }, (_, index) => `c${index}`);
  assert.equal(parseComponents(names.slice(0, 10)).length, 10);
  refused(() => parseComponents(names), /at most 10 components/);
  assert.equal(parseComponents([...names.slice(0, 10), 'C0', ' c0 ']).length, 10, 'eleven entries, ten components');
  assert.equal(parseComponents(Array.from({ length: 1000 }, () => 'a')).length, 1);
  const check = { kind: 'ATTESTATION', title: 'x' };
  assert.equal(edit({ checks: Array(10).fill(check) }).checks.length, 10);
  refused(() => edit({ checks: Array(11).fill(check) }), /at most 10 checks/);
});

test('a message about a limit is an InputError with the code INVALID_INPUT, never a plain Error', () => {
  for (const fn of [() => edit({ title: '' }), () => parseEvidence('a'), () => parseCheck({ kind: 'nope' }), () => parseComponents(Array(11).fill('a').map((a, i) => a + i))]) {
    assert.throws(fn, (error) => error instanceof InputError && error.code === 'INVALID_INPUT' && error.message.length > 0);
  }
});

test('the limits count UTF-16 code units: 127 emoji fit a title, 128 do not', () => {
  assert.equal(edit({ title: '😀'.repeat(127) }).title.length, 254);
  refused(() => edit({ title: '😀'.repeat(128) }), /longer than 255/);
});

// ---------------------------------------------------------------------------
// Input: trimming and white space
// ---------------------------------------------------------------------------

test('white space only counts as nothing, whichever white space it is', () => {
  for (const blank of ['', ' ', '\t\n\r', '\u00a0', '\u2003\u3000', '\ufeff', '\u2028']) {
    refused(() => edit({ title: blank }), /title is required/);
    refused(() => edit({ statement: blank }), /lesson is required/);
    refused(() => parseEvidence(blank), /Evidence is required/);
    refused(() => parseQuote(blank), /quote is required/);
    refused(() => parseCheck({ kind: 'ATTESTATION', title: blank }), /check is required/);
    refused(() => parseCheck({ kind: 'FIELD_RULE', label: blank }), /label is required/);
    refused(() => parseCheck({ kind: 'FIELD_RULE', fieldId: blank }), /field is required/);
  }
});

test('text is trimmed at both ends and left alone inside', () => {
  const parsed = edit({ title: '\u00a0 a  b\tc \n', statement: '\n x\n\ny ' });
  assert.equal(parsed.title, 'a  b\tc');
  assert.equal(parsed.statement, 'x\n\ny');
});

test('a label with any white space inside is refused: tab, newline, no-break and ideographic space', () => {
  for (const spaced of ['a b', 'a\tb', 'a\nb', 'a\u00a0b', 'a\u3000b', 'a\u2003b']) {
    refused(() => parseCheck({ kind: 'FIELD_RULE', label: spaced }), /cannot contain spaces/);
  }
  assert.deepEqual(parseCheck({ kind: 'FIELD_RULE', label: '  rollback-plan\n' }).rule, { type: 'label', label: 'rollback-plan' });
});

test('a field ID is letters, digits and underscores only, whatever else a client sends', () => {
  for (const bad of ['a-b', 'a b', 'a;b', 'é', '../x', 'a\u0000b', 'a.b', "x'--"]) {
    refused(() => parseCheck({ kind: 'FIELD_RULE', fieldId: bad }), /not valid/);
  }
  assert.equal(parseCheck({ kind: 'FIELD_RULE', fieldId: ' customfield_10010\n' }).rule.fieldId, 'customfield_10010', 'the trailing newline is trimmed before the pattern runs');
  assert.equal(parseCheck({ kind: 'FIELD_RULE', fieldId: 'customfield_1' }).title, 'Field customfield_1 is filled in');
  assert.equal(parseCheck({ kind: 'FIELD_RULE', fieldId: 'customfield_1', title: null }).title, 'Field customfield_1 is filled in');
  refused(() => parseCheck({ kind: 'FIELD_RULE', fieldId: 'customfield_1', title: '   ' }), /check is required/);
});

// ---------------------------------------------------------------------------
// Input: values of the wrong shape
// ---------------------------------------------------------------------------

test('where a string is expected, anything else counts as missing, never as its string form', () => {
  const impostor = { toString: () => 'sneaky', valueOf: () => 'sneaky', value: 'sneaky' };
  for (const wrong of [undefined, null, 0, 42, true, false, [], ['title'], {}, { value: 'title' }, impostor, () => 'x', Symbol('x'), 10n]) {
    refused(() => edit({ title: wrong }), /title is required/);
    refused(() => edit({ statement: wrong }), /lesson is required/);
    refused(() => parseEvidence(wrong), /Evidence is required/);
    refused(() => parseQuote(wrong), /quote is required/);
    refused(() => parseStatement(wrong), /required/);
    refused(() => parseCheck({ kind: 'ATTESTATION', title: wrong }), /check is required/);
  }
});

test('a lesson edit that is not an object, or has no title, is refused with a message, not a crash', () => {
  for (const payload of [undefined, null, 0, 'text', true, [], [1, 2]]) {
    refused(() => parseLessonEdit(payload), /title is required/);
  }
  refused(() => parseLessonEdit({ title: 't' }), /lesson is required/);
});

test('checks that are not a list count as no checks; a list of rubbish is refused element by element', () => {
  for (const notList of ['x', 5, null, undefined, { length: 3, 0: { kind: 'ATTESTATION', title: 'x' } }]) {
    assert.deepEqual(edit({ checks: notList }).checks, []);
  }
  for (const rubbish of [null, undefined, 5, 'ATTESTATION', [], { kind: 'attestation', title: 'x' }, { kind: 'SCRIPT' }, { kind: 'FIELD_RULE' }, { title: 'x' }]) {
    refused(() => edit({ checks: [rubbish] }), /Unknown kind of check/);
  }
  refused(() => parseCheck({ kind: 'FIELD_RULE', link: {} }), /link is not valid/);
});

test('components arrive as a string or a list of strings; blank entries are dropped, anything that is not a name is refused', () => {
  assert.deepEqual(parseComponents(['b', '', '  ', 'A']), ['a', 'b']);
  for (const notAName of [7, null, undefined, {}, [], { name: 'A' }, true]) {
    refused(() => parseComponents(['b', notAName]), /Every component is a name/);
  }
  assert.deepEqual(parseComponents('b, A ,,b'), ['a', 'b']);
  assert.deepEqual(parseComponents(null), []);
  assert.deepEqual(parseComponents(undefined), []);
  assert.deepEqual(parseComponents(''), []);
  assert.deepEqual(parseComponents(' payments   DB '), ['payments db']);
});

test('component names are compared as the normaliser leaves them: case, inner spaces and order', () => {
  assert.deepEqual(parseComponents(['Zed', 'alpha', 'ALPHA', 'a  l  p  h  a', 'Mid']), ['a l p h a', 'alpha', 'mid', 'zed']);
  assert.deepEqual(parseComponents(['pay\u00a0ments', 'pay ments', 'pay\tments']), ['pay ments'], 'every kind of white space is one space');
});

test('prototype-polluting keys in an incoming object change nothing: a lesson edit, a check, a text input', () => {
  const polluted = JSON.parse('{"__proto__":{"title":"smuggled","statement":"smuggled","components":"smuggled","checks":[{"kind":"ATTESTATION","title":"smuggled"}]}}');
  refused(() => parseLessonEdit(polluted), /title is required/);
  const parsed = parseLessonEdit(JSON.parse('{"title":"t","statement":"s","components":"a","checks":[],"__proto__":{"title":"smuggled"},"constructor":{"prototype":{"x":1}}}'));
  assert.deepEqual(parsed, { title: 't', statement: 's', components: ['a'], checks: [] });
  assert.equal(({}).title, undefined);
  const check = parseCheck(JSON.parse('{"kind":"ATTESTATION","title":"x","rule":{"type":"label","label":"y"},"__proto__":{"rule":"hi"}}'));
  assert.deepEqual(check, { kind: 'ATTESTATION', title: 'x', rule: null }, 'a rule smuggled into an attestation is ignored');
  refused(() => parseCheck(JSON.parse('{"kind":"__proto__"}')), /Unknown kind/);
  refused(() => parseCheck(JSON.parse('{"__proto__":{"kind":"ATTESTATION","title":"x"}}')), /Unknown kind/);
  assert.equal(textInput(JSON.parse('{"__proto__":{"value":"smuggled"}}')), undefined);
  assert.equal(textInput(JSON.parse('{"constructor":{"value":"x"}}')), undefined);
});

test('names that are properties of every object are ordinary component names', () => {
  assert.deepEqual(parseComponents('constructor, __proto__, toString, hasOwnProperty'), ['__proto__', 'constructor', 'hasownproperty', 'tostring']);
  assert.equal(stampCovers({ components: {} }, ['constructor', '__proto__', 'tostring']), false);
  assert.equal(stampCovers(JSON.parse('{"components":{"__proto__":1}}'), ['__proto__']), true, 'a stored own key of that name counts');
});

test('parsing does not change the payload it was given, and returns fresh objects', () => {
  const payload = { title: ' t ', statement: ' s ', components: ['B', 'a'], checks: [{ kind: 'FIELD_RULE', label: ' lbl ' }] };
  const before = JSON.stringify(payload);
  const first = parseLessonEdit(payload);
  assert.equal(JSON.stringify(payload), before);
  first.components.push('mutated');
  first.checks[0].rule.label = 'mutated';
  assert.deepEqual(parseLessonEdit(payload).components, ['a', 'b']);
  assert.equal(parseLessonEdit(payload).checks[0].rule.label, 'lbl');
});

test('an attestation or a field rule carries exactly the fields the store expects', () => {
  assert.deepEqual(parseCheck({ kind: 'ATTESTATION', title: '  Done  ', extra: 1 }), { kind: 'ATTESTATION', title: 'Done', rule: null });
  assert.deepEqual(parseCheck({ kind: 'FIELD_RULE', label: 'a', title: 'ignored', fieldId: 'f' }), { kind: 'FIELD_RULE', title: 'Label "a" is present', rule: { type: 'label', label: 'a' } }, 'a label wins over a field ID');
  assert.deepEqual(parseCheck({ kind: 'FIELD_RULE', label: undefined, fieldId: 'f_1' }).rule, { type: 'field', fieldId: 'f_1' });
});

test('textInput takes a string or a { value } string and nothing else', () => {
  assert.equal(textInput(''), '');
  assert.equal(textInput({ value: '' }), '');
  assert.equal(textInput({ value: 'PAY-5', extra: 1 }), 'PAY-5');
  for (const other of [{ value: { value: 'x' } }, { value: ['x'] }, new String('x'), [{ value: 'x' }], 0, NaN, () => 'x']) {
    assert.equal(textInput(other), undefined);
  }
});

// ---------------------------------------------------------------------------
// Input: invisible and control characters (defects)
// ---------------------------------------------------------------------------

test('a title or evidence of zero-width characters only is refused as empty', () => {
  const invisible = '\u200b\u200b\u200b';
  refused(() => edit({ title: invisible }), /required/);
  refused(() => edit({ statement: invisible }), /required/);
  refused(() => parseEvidence(invisible), /required|at least/);
});

test('a lesson drafted from a postmortem item of zero-width characters is not proposed', () => {
  const blocks = adfToBlocks(doc(heading('What we will do differently'), bullets('\u200b\u200b')));
  assert.deepEqual(extractLessons(blocks).proposals, []);
});

test('control characters and bidirectional overrides are refused in a title, statement, evidence, check title, label and reason', () => {
  const message = /control or text-direction characters/;
  for (const hostile of ['a\u0000b', 'a\u0007b', 'a\u001fb', 'a\u000bb', 'a\u202ab', 'a\u202eb', 'a\u2066b', 'a\u2069b']) {
    refused(() => edit({ title: hostile }), message);
    refused(() => edit({ statement: hostile }), message);
    refused(() => parseEvidence(`see ${hostile}`), message);
    refused(() => parseCheck({ kind: 'ATTESTATION', title: hostile }), message);
    refused(() => parseCheck({ kind: 'FIELD_RULE', label: hostile }), message);
    refused(() => parseReason(`needs a rollback ${hostile}`), message);
  }
});

test('tab, line feed and carriage return stay allowed in text, and so do the right-to-left and left-to-right marks', () => {
  const parsed = edit({ title: 'a\tb', statement: 'one\r\ntwo\nthree' });
  assert.deepEqual([parsed.title, parsed.statement], ['a\tb', 'one\r\ntwo\nthree']);
  assert.equal(parseEvidence('shalom \u200f\u200e done'), 'shalom \u200f\u200e done');
});

test('a quote is compared with the page as written, so a control character in it is not refused up front', () => {
  assert.equal(parseQuote('twelve chars\u202e at least').includes('\u202e'), true);
});

test('a reason for sending back needs ten visible characters, and a limit is counted as typed', () => {
  assert.throws(() => parseReason('\u200b'.repeat(12)), InputError);
  assert.throws(() => parseReason(`nine char\u200b\u200b\u200b`), InputError);
  assert.equal(parseReason('  ten chars!  '), 'ten chars!');
});

test('zero-width characters inside a text that has others are kept, so a quote or an identifier still matches as written', () => {
  assert.equal(edit({ title: 'lock\u200b_timeout' }).title, 'lock\u200b_timeout');
  assert.equal(parseEvidence('a\u200bbc'), 'a\u200bbc');
  refused(() => parseEvidence('ab\u200b'), /at least 3 characters/);
  assert.equal(parseQuote('word\u200bword word word').length, 'word\u200bword word word'.length);
  assert.deepEqual(adfToBlocks(doc(paragraph('lock\u200b_timeout'))), [{ type: 'paragraph', text: 'lock\u200b_timeout' }]);
  assert.deepEqual(adfToBlocks('- a\u200bb'), [{ type: 'item', text: 'a\u200bb' }]);
});

test('a block of zero-width characters only is no block, in a heading, paragraph, item and plain text', () => {
  const invisible = '\u200b\u2060\ufeff\u200d';
  const taskItem = { type: 'taskList', content: [{ type: 'taskItem', content: [textNode(invisible)] }] };
  assert.deepEqual(adfToBlocks(doc(heading(invisible), paragraph(invisible), bullets(invisible), taskItem)), []);
  assert.deepEqual(adfToBlocks(`# ${invisible}\n- ${invisible}\n${invisible}`), []);
});

test('a component given as anything but a string or a list is refused, not turned into "[object object]"', () => {
  for (const wrong of [{ name: 'x' }, {}, 5, true, 10n]) refused(() => parseComponents(wrong), /list of names or a comma-separated text/);
  assert.deepEqual(parseComponents(null), []);
  assert.deepEqual(parseComponents(undefined), []);
});

test('a component name over 255 characters is refused, not dropped without a word; 255 still passes', () => {
  refused(() => parseComponents(`payments-db, ${'x'.repeat(256)}`), /at most 255 characters/);
  refused(() => parseComponents(['x'.repeat(256)]), /at most 255 characters/);
  refused(() => edit({ components: 'y'.repeat(300) }), /at most 255 characters/);
  assert.equal(parseComponents(`payments-db, ${'x'.repeat(255)}`).length, 2);
  assert.deepEqual(parseComponents(`a${' '.repeat(300)}b`), ['a b'], 'the length is that of the name after its white space is collapsed');
});

test('the title of a label rule fits the 255 characters the checks column and LIMITS.title allow, at 236 and 237', () => {
  const check = parseCheck({ kind: 'FIELD_RULE', label: 'x'.repeat(236) });
  assert.equal(check.title.length, LIMITS.title);
  refused(() => parseCheck({ kind: 'FIELD_RULE', label: 'x'.repeat(237) }), /label for a check is at most 236 characters/);
  assert.ok(parseCheck({ kind: 'FIELD_RULE', label: 'rollback-plan' }).title.length < LIMITS.title);
});

// ---------------------------------------------------------------------------
// ADF to text: structure
// ---------------------------------------------------------------------------

test('headings, paragraphs and items come out in reading order through tables, panels, quotes and expands', () => {
  const table = { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [paragraph('Cause')] }, { type: 'tableCell', content: [paragraph('lock')] }] }] };
  const wrapped = (type, ...content) => ({ type, attrs: type === 'panel' ? { panelType: 'info' } : {}, content });
  const blocks = adfToBlocks(doc(heading('One'), table, wrapped('panel', paragraph('in a panel')), wrapped('blockquote', paragraph('quoted')), wrapped('expand', paragraph('folded')), bullets('last')));
  assert.deepEqual(blocks.map((block) => `${block.type}:${block.text}`), ['heading:One', 'paragraph:Cause', 'paragraph:lock', 'paragraph:in a panel', 'paragraph:quoted', 'paragraph:folded', 'item:last']);
});

test('lists nested to any depth and in any mix give one item each, the outer one first and without the inner text', () => {
  const task = { type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'TODO' }, content: [textNode('c')] }] };
  const ordered = { type: 'orderedList', content: [{ type: 'listItem', content: [paragraph('b'), task] }] };
  const outer = { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('a'), ordered] }, { type: 'listItem', content: [paragraph('d')] }] };
  assert.deepEqual(adfToBlocks(doc(outer)).map((block) => block.text), ['a', 'b', 'c', 'd']);
  const onlyNested = { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('inner')] }] }] }] };
  assert.deepEqual(adfToBlocks(doc(onlyNested)), [{ type: 'item', text: 'inner' }], 'an item with only a nested list adds no empty item');
});

test('a list item with two paragraphs, bare text or a table is one item with its text joined by single spaces', () => {
  const twoParagraphs = { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('one'), paragraph('two')] }] };
  const bare = { type: 'bulletList', content: [{ type: 'listItem', content: [textNode('bare'), textNode(' text')] }] };
  const withTable = { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('x'), { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [paragraph('cell')] }] }] }] }] };
  assert.deepEqual(adfToBlocks(doc(twoParagraphs, bare, withTable)).map((block) => block.text), ['one two', 'bare text', 'x cell']);
});

test('text of a code block inside a list item is part of the item; a top-level code block gives no block', () => {
  const code = (value) => ({ type: 'codeBlock', attrs: { language: 'sql' }, content: [textNode(value)] });
  assert.deepEqual(adfToBlocks(doc(code('ALTER TABLE orders;'))), []);
  const item = { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('run'), code('make')] }] };
  assert.deepEqual(adfToBlocks(doc(item)), [{ type: 'item', text: 'run make' }]);
});

test('headings and paragraphs with nothing visible in them give no block; white space collapses', () => {
  assert.deepEqual(adfToBlocks(doc(heading(' '), paragraph(''), paragraph('\u00a0\n\t'), { type: 'paragraph' }, { type: 'heading' })), []);
  assert.deepEqual(adfToBlocks(doc(paragraph('a\u00a0\u00a0b\n\tc  ', textNode('  d')))), [{ type: 'paragraph', text: 'a b c d' }]);
});

// ---------------------------------------------------------------------------
// ADF to text: inline nodes, privacy
// ---------------------------------------------------------------------------

test('a mention reads as "@someone" everywhere, and neither its account ID nor its name reaches the text', () => {
  const taskItem = { type: 'taskList', content: [{ type: 'taskItem', content: [mention(), textNode(' fix it')] }] };
  const inHeading = { type: 'heading', attrs: { level: 2 }, content: [mention()] };
  const nested = bullets([paragraph('see ', mention()), bullets([paragraph('and ', mention('abc123', '@Other Person'))])]);
  const withContent = paragraph({ type: 'mention', attrs: { id: 'abc123' }, content: [textNode('@Hidden Name')] });
  const blocks = adfToBlocks(doc(paragraph('Ask ', mention(), ' about it'), inHeading, taskItem, nested, withContent, paragraph(textNode('x '), { type: 'mention' })));
  const all = JSON.stringify(blocks);
  assert.deepEqual(blocks.map((block) => block.text), ['Ask @someone about it', '@someone', '@someone fix it', 'see @someone', 'and @someone', '@someone', 'x @someone']);
  for (const leak of ['557058', 'aaaaaaaa', 'Jane', 'Example', 'abc123', 'Other Person', 'Hidden Name']) assert.ok(!all.includes(leak), `${leak} leaked`);
});

test('media, attachments, dates and unknown inline nodes add nothing, and their ids and file names stay out of the text', () => {
  const media = { type: 'media', attrs: { id: 'file-uuid-123', type: 'file', collection: 'secret-collection', alt: 'customer-list.png' } };
  const blocks = adfToBlocks(doc(
    { type: 'mediaSingle', content: [media] },
    { type: 'mediaGroup', content: [media] },
    paragraph('see ', media, { type: 'mediaInline', attrs: { id: 'file-uuid-456', collection: 'secret-collection' } }, ' end'),
    paragraph('on ', { type: 'date', attrs: { timestamp: '1700000000000' } }),
    paragraph('a', { type: 'placeholder', attrs: { text: 'hint' } }, 'b'),
  ));
  assert.deepEqual(blocks.map((block) => block.text), ['see end', 'on', 'ab']);
  assert.ok(!JSON.stringify(blocks).match(/uuid|collection|png/));
});

test('emoji, status lozenges, hard breaks and inline cards read as their visible text', () => {
  const blocks = adfToBlocks(doc(
    paragraph('fire ', { type: 'emoji', attrs: { shortName: ':fire:', text: '🔥' } }),
    paragraph('x', { type: 'emoji', attrs: { shortName: ':fire:' } }),
    paragraph({ type: 'status', attrs: { text: 'IN PROGRESS', color: 'blue' } }),
    paragraph('a', { type: 'hardBreak' }, { type: 'hardBreak' }, 'b'),
    paragraph({ type: 'hardBreak' }),
    paragraph('see ', { type: 'inlineCard', attrs: { url: 'https://example.test/browse/OPS-1' } }),
    paragraph('see ', { type: 'inlineCard', attrs: { data: { name: 'private title' } } }),
  ));
  assert.deepEqual(blocks.map((block) => block.text), ['fire 🔥', 'x', 'IN PROGRESS', 'a b', 'see https://example.test/browse/OPS-1', 'see']);
});

test('link marks, text colours and other marks change nothing; the link address is not copied', () => {
  const link = { type: 'text', text: 'the runbook', marks: [{ type: 'link', attrs: { href: 'https://user:pass1234@example.test/runbook' } }, { type: 'strong' }] };
  assert.deepEqual(adfToBlocks(doc(paragraph('read ', link))), [{ type: 'paragraph', text: 'read the runbook' }]);
});

test('a person\'s profile pasted as a smart link does not carry the account ID into the text', () => {
  const url = 'https://example.test/jira/people/557058:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const [block] = adfToBlocks(doc(paragraph('owner ', { type: 'inlineCard', attrs: { url } })));
  assert.ok(!block.text.includes('557058'), block.text);
});

test('a mention written as wiki markup in a plain-text description is neutralised like an ADF mention', () => {
  const [block] = adfToBlocks('- [~accountid:557058:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee] will add the alert');
  assert.ok(!block.text.includes('557058'), block.text);
});

// ---------------------------------------------------------------------------
// ADF to text: malformed documents
// ---------------------------------------------------------------------------

test('whatever is not a document gives no blocks and no exception', () => {
  for (const nothing of [undefined, null, 0, 5, true, false, [], [paragraph('x')], '', {}, { type: 'doc' }, { type: 'doc', content: 'abc' }, { type: 'doc', content: [] }, { type: 'doc', content: [null, 5, 'x', [], true] }]) {
    assert.deepEqual(adfToBlocks(nothing), [], JSON.stringify(nothing));
  }
});

test('nodes with missing or wrongly typed fields are skipped where they stand, the rest is still read', () => {
  const blocks = adfToBlocks(doc(
    { type: 'paragraph', content: [null, 3, 'x', textNode('kept'), { type: 'text', text: 5 }, { type: 'text' }] },
    { type: 7, content: [paragraph('numeric type')] },
    { content: [paragraph('no type')] },
    paragraph('after'),
  ));
  assert.deepEqual(blocks.map((block) => block.text), ['kept', 'numeric type', 'no type', 'after']);
});

test('a "content" or a "type" that smuggles a prototype is not followed', () => {
  const smuggled = JSON.parse('{"type":"doc","content":[{"type":"paragraph","__proto__":{"content":[{"type":"text","text":"smuggled"}]}}]}');
  assert.deepEqual(adfToBlocks(smuggled), []);
  assert.equal(({}).content, undefined);
});

test('a document nested a few thousand levels deep is read', () => {
  let node = paragraph('deep');
  for (let level = 0; level < 2000; level += 1) node = { type: 'blockquote', content: [node] };
  assert.deepEqual(adfToBlocks(doc(node)), [{ type: 'paragraph', text: 'deep' }]);
});

test('a node whose content is not a list does not abort the reading of the whole document', () => {
  assert.deepEqual(adfToBlocks({ type: 'doc', content: { type: 'paragraph' } }), []);
  assert.deepEqual(adfToBlocks({ type: 'doc', content: 5 }), []);
});

test('a list item with a null child does not abort the reading of the whole document', () => {
  const broken = { type: 'bulletList', content: [{ type: 'listItem', content: [null, paragraph('kept')] }] };
  assert.deepEqual(adfToBlocks(doc(broken)).map((block) => block.text), ['kept']);
});

// ---------------------------------------------------------------------------
// Plain text and wiki markup
// ---------------------------------------------------------------------------

test('plain text: "#" and "h1." to "h6." are headings, "-", "*", "•", "1." and "1)" start items, nothing else does', () => {
  const blocks = adfToBlocks('# One\n## Two\nH3.  Three\nh6. Six\nh7. Seven\n#NoSpace\n- a\n* b\n• c\n1. d\n2) e\n10. f\n1.5 seconds\n-x\n--\n-\n*bold* word\n99 problems');
  assert.deepEqual(blocks.map((block) => `${block.type}:${block.text}`), [
    'heading:One', 'heading:Two', 'heading:Three', 'heading:Six', 'paragraph:h7. Seven', 'paragraph:#NoSpace',
    'item:a', 'item:b', 'item:c', 'item:d', 'item:e', 'item:f',
    'paragraph:1.5 seconds', 'paragraph:-x', 'paragraph:--', 'paragraph:-', 'paragraph:*bold* word', 'paragraph:99 problems',
  ]);
});

test('plain text: any line ending, blank lines, indentation and empty markers', () => {
  assert.deepEqual(adfToBlocks('a\r\nb\n\n\n   c\t\n\u00a0\n').map((block) => block.text), ['a', 'b', 'c']);
  assert.deepEqual(adfToBlocks('#   \n##\n# \n'), [{ type: 'paragraph', text: '#' }, { type: 'paragraph', text: '##' }, { type: 'paragraph', text: '#' }], 'a marker with no text is a paragraph of the marker');
  assert.deepEqual(adfToBlocks('   '), []);
  assert.deepEqual(adfToBlocks('•\u00a0bullet'), [{ type: 'item', text: 'bullet' }]);
});

test('plain text of two million characters is one block and does not hang', () => {
  const started = Date.now();
  const blocks = adfToBlocks('x'.repeat(2e6));
  assert.equal(blocks.length, 1);
  assert.ok(Date.now() - started < 2000);
});

// ---------------------------------------------------------------------------
// ADF round trips
// ---------------------------------------------------------------------------

const lessonWorld = () => {
  const attested = [{ id: 'A1', checkId: 'C1' }];
  const before = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions: { 'payments-db': 2 } });
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', selfApproved: false, stamp: buildStamp(before) };
  const after = (lessons = [lockTimeout, rollbackPlan, replicaLag], versions = { 'payments-db': 3 }, item = pay48({ id: '10048' }), stamped = clearance) =>
    evaluate({ item, lessons, attestations: attested, clearance: stamped, versions });
  return { clearance, after };
};

const flat = (node) => (node.type === 'text' ? node.text : (node.content ?? []).map(flat).join('\n'));

// What Jira's editor accepts, as far as the comments of this app can break it.
const MARKS = new Set(['strong', 'em', 'code', 'underline', 'strike']);
const assertValidAdf = (root) => {
  assert.equal(root.type, 'doc');
  assert.equal(root.version, 1);
  const visit = (node, parent) => {
    assert.equal(typeof node.type, 'string');
    if (node.type === 'text') {
      assert.equal(typeof node.text, 'string');
      assert.ok(node.text.length > 0, 'Jira rejects an empty text node');
      assert.ok(node.text.isWellFormed(), 'a lone surrogate is not text');
      for (const mark of node.marks ?? []) assert.ok(MARKS.has(mark.type), mark.type);
      return;
    }
    if (node.type === 'bulletList') for (const child of node.content) assert.equal(child.type, 'listItem');
    if (node.type === 'listItem') {
      assert.equal(parent.type === 'bulletList' || parent.type === 'orderedList', true);
      assert.equal(node.content[0].type, 'paragraph', 'a list item starts with a paragraph');
    }
    if (node.type === 'mention') assert.equal(typeof node.attrs.id, 'string');
    for (const child of node.content ?? []) visit(child, node);
  };
  for (const child of root.content) visit(child, root);
};

test('the expiry comment is valid ADF and reads back through adfToBlocks without losing its parts', () => {
  const { after } = lessonWorld();
  const comment = noticeComment(after(), 'FILTERED');
  assertValidAdf(comment);
  const blocks = adfToBlocks(comment);
  const texts = blocks.map((block) => block.text);
  assert.match(texts[0], /^Lessonlock: KNOWLEDGE_CHANGED\. The approval of PAY-48 expired/);
  assert.ok(texts.some((text) => /its stamp is [0-9a-f]{12}\./.test(text)));
  assert.deepEqual(blocks.filter((block) => block.type === 'item').map((block) => block.text), ['Check replica lag before a backfill. (payments-db)', 'Open: Replica lag checked before backfill'], 'the lesson, then its check as a nested item');
  assert.match(texts.at(-1), /this comment is only a notice\.$/);
});

test('every comment the app writes from a person\'s words is valid ADF, with no empty text node', () => {
  assertValidAdf(sendBackComment('The rollback plan is missing for the second migration.'));
  assertValidAdf(overrideComment('Customer escalation, approved by the head of support.', '2026-11-21T10:00:00Z'));
  assertValidAdf(accessRequestComment({ key: 'PAY-1', recipients: 'both', projectAdmins: ['acct-1', 'acct-2'] }));
  assertValidAdf(accessRequestComment({ key: 'PAY-1', recipients: 'jira' }));
  assertValidAdf(accessRequestComment({ key: 'PAY-1', recipients: 'project' }));
});

test('a person\'s reason is posted as one plain text node: markup in it stays text, and it is bold only in the lead-in', () => {
  const reason = '**not bold** [~accountid:abc] {code}x{code} <script>';
  for (const body of [sendBackComment(reason), overrideComment(reason, '2026-11-21T10:00:00Z')]) {
    const [lead, said] = body.content[0].content;
    assert.deepEqual(lead.marks, [{ type: 'strong' }]);
    assert.equal(said.text, reason);
    assert.equal(said.marks, undefined);
    assert.ok(!JSON.stringify(body).includes('"mention"'));
  }
});

test('a mention is written only in the access request, only for project administrators, and only for real IDs', () => {
  const mentions = (comment) => JSON.stringify(comment).match(/"type":"mention","attrs":\{"id":"[^"]*"\}/g) ?? [];
  assert.deepEqual(mentions(accessRequestComment({ key: 'PAY-1', recipients: 'project', projectAdmins: ['acct-1', 'acct-1', '', null, 7, 'acct-2'] })).length, 2, 'duplicates, empty and non-string entries are dropped');
  assert.deepEqual(mentions(accessRequestComment({ key: 'PAY-1', recipients: 'jira', projectAdmins: ['acct-1'] })), [], 'administrators of Jira are addressed by role, nobody is mentioned');
  assert.deepEqual(mentions(accessRequestComment({ key: 'PAY-1', recipients: 'project' })), []);
  const joined = (node) => (node.type === 'text' ? node.text : (node.content ?? []).map(joined).join(''));
  assert.match(joined(accessRequestComment({ key: 'PAY-1', recipients: 'project' }).content[0]), /^Project administrators: Lessonlock cannot see this work item as an app, so the Lessonlock gate blocks the transitions of PAY-1/);
  for (const comment of [sendBackComment('twelve chars or more'), overrideComment('twelve chars or more', 'x'), noticeComment(lessonWorld().after(), 'FILTERED')]) {
    assert.deepEqual(mentions(comment), []);
  }
});

test('the sample incident\'s description reads back as the postmortem its headings promise', () => {
  const [incident] = sampleItems({ projectId: '1', component: { id: '2', name: 'payments-db' }, types: [{ id: '3', name: 'Bug' }, { id: '4', name: 'Task' }] });
  const blocks = adfToBlocks(incident.fields.description);
  assert.deepEqual(blocks.filter((block) => block.type === 'heading').map((block) => block.text), ['Summary', 'Root cause', 'What we will do differently', 'Timeline']);
  assert.equal(blocks.filter((block) => block.type === 'item').length, 5);
  assert.match(blocks[1].text, /schema migration on payments-db locked/, 'the component name sits in a code-marked run and reads as plain text');
});

// ---------------------------------------------------------------------------
// Incident detection
// ---------------------------------------------------------------------------

const work = (issueType, labels = []) => ({ issueType, labels });

test('the default words match in the type or in a label, in any letter case, as a part of a longer word', () => {
  assert.deepEqual(DEFAULT_INCIDENT_WORDS, ['incident', 'postmortem', 'post-mortem', 'post-incident']);
  for (const word of DEFAULT_INCIDENT_WORDS) {
    assert.equal(isIncident(work(word.toUpperCase())), true, `type ${word}`);
    assert.equal(isIncident(work('Task', [`Q4-${word}-review`])), true, `label ${word}`);
  }
  assert.equal(isIncident(work('Task', ['sev1', 'billing'])), false);
  assert.equal(isIncident(work('Bug', ['post', 'mortem'])), false, 'the words are not matched across two labels');
  assert.equal(isIncident(work('inci', ['dent'])), false, 'nor across the type and a label');
  assert.equal(isIncident(work('Post mortem')), false, 'a space is not a hyphen');
});

test('a work item with no type, no labels, odd labels or nothing at all is not an incident, whatever the markers', () => {
  const markers = parseIncidentMarkers({ types: ['Incident'], labels: ['sev1'] }).markers;
  for (const odd of [undefined, null, {}, work(''), work(undefined, undefined), work(null, null), work('Task', 'incident'), work('Task', [null, 5, {}, { name: 'incident' }]), { issueType: 5 }]) {
    assert.equal(isIncident(odd, null), false, JSON.stringify(odd));
    assert.equal(isIncident(odd, markers), false, JSON.stringify(odd));
  }
});

test('the admin\'s markers replace the default words and match whole names, in any letter case, in the type or a label', () => {
  const markers = parseIncidentMarkers({ types: 'Major Incident, Outage', labels: ['SEV1', 'sev2'] }).markers;
  assert.equal(isIncident(work('major incident'), markers), true);
  assert.equal(isIncident(work('OUTAGE'), markers), true);
  assert.equal(isIncident(work('Task', ['x', 'Sev2']), markers), true);
  assert.equal(isIncident(work('Incident'), markers), false, 'the default words no longer count');
  assert.equal(isIncident(work('Task', ['postmortem']), markers), false);
  assert.equal(isIncident(work('Major Incident Review'), markers), false, 'a part of a name is not the name');
  assert.equal(isIncident(work('Major  Incident'), markers), false, 'inner white space is compared as it is');
  assert.equal(isIncident(work('Task', ['sev']), markers), false);
  assert.equal(isIncident(work('Sev1'), markers), false, 'a label marker is not a type marker');
  assert.equal(isIncident(work('Outage', ['unrelated']), parseIncidentMarkers({ labels: ['sev1'] }).markers), false, 'labels only: the type is ignored');
  assert.equal(isIncident(work('Task', ['sev1']), parseIncidentMarkers({ types: ['Outage'] }).markers), false, 'types only: the labels are ignored');
});

test('what the admin types is cleaned: trimmed, without empty entries or repeats in any letter case', () => {
  assert.deepEqual(parseIncidentMarkers({ types: ' A , a,,B ,  ', labels: { value: 'x,X, y' } }).markers, { types: ['A', 'B'], labels: ['x', 'y'] });
  assert.deepEqual(parseIncidentMarkers({ types: [' A ', 'a', '', null, 5, {}, ['A'], 'B'] }).markers, { types: ['A', 'B'], labels: [] });
  assert.deepEqual(parseIncidentMarkers({ types: { value: 'A' }, labels: { value: ['not', 'text'] } }).markers, { types: ['A'], labels: [] });
});

test('the number and length of markers are limited at the exact boundary, counted after the repeats are gone', () => {
  const names = (count) => Array.from({ length: count }, (_, index) => `n${index}`);
  assert.equal(parseIncidentMarkers({ types: names(MAX_INCIDENT_MARKERS) }).ok, true);
  assert.match(parseIncidentMarkers({ types: names(MAX_INCIDENT_MARKERS + 1) }).message, /At most 20 work item types\./);
  assert.match(parseIncidentMarkers({ labels: names(MAX_INCIDENT_MARKERS + 1) }).message, /At most 20 labels\./);
  assert.equal(parseIncidentMarkers({ types: [...names(MAX_INCIDENT_MARKERS), 'N0', ' n1 '] }).ok, true, 'repeats do not count');
  assert.equal(parseIncidentMarkers({ types: ['x'.repeat(MAX_INCIDENT_MARKER)] }).ok, true);
  assert.match(parseIncidentMarkers({ types: ['x'.repeat(MAX_INCIDENT_MARKER + 1)] }).message, /at most 255 characters/);
  assert.match(parseIncidentMarkers({ labels: ['x'.repeat(MAX_INCIDENT_MARKER + 1)] }).message, /at most 255 characters/);
  assert.match(parseIncidentMarkers({ types: names(100000) }).message, /At most 20/, 'a huge list is refused, not walked slowly');
});

test('a label with any white space is refused with its own text in the message; a work item type may have spaces', () => {
  for (const spaced of ['a b', 'a\tb', 'a\u00a0b', 'a\u3000b']) {
    const outcome = parseIncidentMarkers({ labels: [spaced] });
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /not a Jira label: labels have no spaces/);
  }
  assert.equal(parseIncidentMarkers({ types: ['Major incident'] }).ok, true);
});

test('with nothing to go on the admin is told to choose or go back to the default', () => {
  for (const nothing of [undefined, {}, { types: [] }, { types: [''], labels: ' , ' }, { types: [null, 5], labels: [{}] }, { types: 5, labels: true }]) {
    const outcome = parseIncidentMarkers(nothing);
    assert.equal(outcome.ok, false, JSON.stringify(nothing));
    assert.match(outcome.message, /Choose at least one/);
  }
});

test('prototype keys in the admin\'s input are ignored', () => {
  const polluted = JSON.parse('{"__proto__":{"types":["smuggled"]},"labels":"a"}');
  assert.deepEqual(parseIncidentMarkers(polluted).markers, { types: [], labels: ['a'] });
  assert.equal(isIncident(work('smuggled'), parseIncidentMarkers(polluted).markers), false);
  assert.equal(parseIncidentMarkers({ types: ['__proto__', 'constructor'] }).ok, true);
  assert.equal(isIncident(work('constructor'), parseIncidentMarkers({ types: ['constructor'] }).markers), true);
  assert.equal(isIncident(work('toString'), parseIncidentMarkers({ types: ['Incident'] }).markers), false);
});

test('a stored value that is missing is the default; one that cannot be read or is not valid is the default too, and says so', () => {
  assert.deepEqual(readIncidentMarkers(undefined), { markers: null, invalid: false });
  assert.deepEqual(readIncidentMarkers(null), { markers: null, invalid: false });
  const bad = [
    [], 'incident', '{"types":["A"],"labels":[]}', 0, false, '', 5, {}, { types: [], labels: [] }, { types: ['A'] }, { labels: ['a'] },
    { types: 'A', labels: [] }, { types: [1], labels: [] }, { types: [null], labels: [] }, { types: ['A'], labels: [], extra: 1 },
    { types: ['A', 'a'], labels: [] }, { types: [''], labels: [] }, { types: [], labels: ['a b'] }, { value: { types: ['A'], labels: [] } },
    { types: Array.from({ length: 21 }, (_, index) => `t${index}`), labels: [] }, { types: ['x'.repeat(256)], labels: [] },
    JSON.parse('{"types":["A"],"labels":[],"__proto__":{"x":1}}'),
  ];
  for (const stored of bad) {
    assert.deepEqual(readIncidentMarkers(stored), { markers: null, invalid: true }, JSON.stringify(stored));
  }
  assert.deepEqual(readIncidentMarkers({ types: ['A'], labels: ['b'] }), { markers: { types: ['A'], labels: ['b'] }, invalid: false });
  assert.deepEqual(readIncidentMarkers({ types: [' A '], labels: [] }).markers, { types: ['A'], labels: [] }, 'padding is trimmed on the way out');
});

test('a malformed stored setting falls back to the default words, so the classification never fails closed on a work item that says "incident"', () => {
  for (const stored of ['garbage', [], { types: 5 }]) {
    const { markers } = readIncidentMarkers(stored);
    assert.equal(markers, null);
    assert.equal(isIncident(work('Incident'), markers), true);
  }
});

test('the rule in words names the default words, the types and the labels, and the answer for an AI client says when it is not an incident', () => {
  assert.match(describeIncidentMarkers(null), /incident, postmortem, post-mortem, post-incident \(the default\)/);
  assert.equal(describeIncidentMarkers({ types: ['A', 'B'], labels: [] }), 'work item types A, B');
  assert.equal(describeIncidentMarkers({ types: [], labels: ['x'] }), 'labels x');
  assert.equal(describeIncidentMarkers({ types: ['A'], labels: ['x', 'y'] }), 'work item types A; labels x, y');
  assert.deepEqual(incidentAnswer(true), { incident: true });
  for (const not of [false, undefined, null, 0, '']) {
    const answer = incidentAnswer(not);
    assert.equal(answer.incident, false);
    assert.match(answer.incidentNote, /not marked as an incident/);
  }
});

// ---------------------------------------------------------------------------
// Sample data
// ---------------------------------------------------------------------------

const TYPES = [
  { id: '1', name: 'Sub-task', subtask: true },
  { id: '2', name: 'Story', subtask: false },
  { id: '3', name: 'Bug', subtask: false },
  { id: '4', name: 'Task', subtask: false },
];
const sample = (component = { id: '10010', name: 'payments-db' }, types = TYPES, projectId = '10000') => sampleItems({ projectId, component, types });

test('the sample is an incident and a change, in that order, with their roles, project, types, component and labels', () => {
  const [incident, change] = sample();
  assert.deepEqual([incident.role, change.role], ['incident', 'change']);
  assert.equal(SAMPLE_LABEL, 'lessonlock-sample');
  for (const { fields } of [incident, change]) {
    assert.deepEqual(fields.project, { id: '10000' });
    assert.deepEqual(fields.components, [{ id: '10010' }]);
    assert.ok(fields.labels.includes(SAMPLE_LABEL));
    assert.ok(fields.summary.length > 0 && fields.summary.length <= 255);
    assert.ok(fields.labels.every((label) => /^\S{1,255}$/.test(label)), 'a Jira label has no spaces');
    assert.equal(new Set(Object.keys(fields)).size, 6);
  }
  assert.deepEqual(incident.fields.labels, [SAMPLE_LABEL, 'incident', 'postmortem']);
  assert.deepEqual(change.fields.labels, [SAMPLE_LABEL]);
  assert.deepEqual([incident.fields.issuetype, change.fields.issuetype], [{ id: '3' }, { id: '4' }]);
});

test('ids are sent to Jira as strings even when the caller has numbers', () => {
  const [incident] = sample({ id: 10010, name: 'x' }, [{ id: 3, name: 'Bug' }, { id: 4, name: 'Task' }], 10000);
  assert.deepEqual(incident.fields.project, { id: '10000' });
  assert.deepEqual(incident.fields.components, [{ id: '10010' }]);
  assert.deepEqual(incident.fields.issuetype, { id: '3' });
});

test('by the default rule the sample incident is an incident and the sample change is not', () => {
  const [incident, change] = sample();
  assert.equal(isIncident({ issueType: 'Bug', labels: incident.fields.labels }, null), true);
  assert.equal(isIncident({ issueType: 'Task', labels: change.fields.labels }, null), false);
});

test('the sample incident turns into the three checks of the README: two attestations and the rollback-plan label', () => {
  const [incident, change] = sample();
  const extraction = extractLessons(adfToBlocks(incident.fields.description));
  assert.equal(extraction.proposals.length, 2, 'the timeline is not a lesson');
  const checks = extraction.proposals.flatMap((proposal) => proposal.checks);
  assert.deepEqual(checks.map((check) => check.kind), ['ATTESTATION', 'ATTESTATION', 'FIELD_RULE']);
  assert.deepEqual(checks.filter((check) => check.rule).map((check) => check.rule), [{ type: 'label', label: 'rollback-plan' }]);
  assert.ok(!change.fields.labels.includes('rollback-plan'), 'the label check starts open on the change');
  assert.ok(extraction.rationale.length > 0, 'the root cause becomes the rationale');
  assert.deepEqual(extraction.sections.map((section) => section.kind), ['rationale', 'lesson']);
});

test('no lesson is written by the sample and nothing in it would be refused by the secret and personal data scan', () => {
  const items = sample();
  for (const { fields } of items) {
    const texts = [fields.summary, ...adfToBlocks(fields.description).map((block) => block.text)];
    const found = scanFields({ texts });
    assert.deepEqual(found.secrets, [], 'a secret would block the sample\'s own lessons');
    assert.deepEqual(found.personal, []);
  }
  for (const item of items) assert.ok(!('lessons' in item) && !('lessons' in item.fields));
});

test('nothing in the sample belongs to a site: no address, e-mail, account ID, path or host name', () => {
  const everything = JSON.stringify(sample());
  assert.doesNotMatch(everything, /https?:|www\.|@[a-z]|\d{5,}:[0-9a-f-]{8,}|[0-9a-f]{24}|\/home\/|\/Users\/|\.atlassian\.|localhost/i);
});

test('only the component\'s name and ids differ between two samples; the rest is the same text', () => {
  const one = JSON.stringify(sample({ id: '1', name: 'zz-first' }, TYPES, '100'));
  const two = JSON.stringify(sample({ id: '2', name: 'zz-second' }, TYPES, '200'));
  assert.equal(one.replaceAll('zz-first', 'N').replace(/"id":"(1|100)"/g, '"id":"I"'), two.replaceAll('zz-second', 'N').replace(/"id":"(2|200)"/g, '"id":"I"'));
  assert.equal(one.split('zz-first').length - 1, 3, 'the name is in three places: the summary paragraph and the lesson of the incident, and the change');
});

test('a component name with quotes, markdown or line breaks is data in a text node, not markup', () => {
  const name = 'a"b`c`\n*d*';
  const [incident, change] = sample({ id: '1', name });
  assertValidAdf(incident.fields.description);
  assertValidAdf(change.fields.description);
  const extraction = extractLessons(adfToBlocks(incident.fields.description));
  assert.match(extraction.proposals[0].statement, /Every migration on a"b`c` \*d\* sets lock_timeout\./);
});

test('sample descriptions are valid ADF with no empty text node', () => {
  for (const { fields } of sample()) assertValidAdf(fields.description);
});

test('work item types: sub-tasks never qualify, an incident type beats a bug beats a task, a task beats a story for the change', () => {
  const pickBy = (names) => sampleIssueTypes(names.map((name, index) => ({ id: String(index + 1), name, subtask: false })));
  assert.equal(pickBy(['Story', 'Task', 'Bug', 'Major incident']).incident.name, 'Major incident');
  assert.equal(pickBy(['Story', 'Task', 'Bug']).incident.name, 'Bug');
  assert.equal(pickBy(['Story', 'Task', 'Debugging']).incident.name, 'Debugging');
  assert.equal(pickBy(['Story', 'Task']).incident.name, 'Task');
  assert.equal(pickBy(['Story', 'Task']).change.name, 'Task');
  assert.equal(pickBy(['Story', 'Change request']).change.name, 'Story');
  assert.equal(pickBy(['Change request', 'Epic']).change.name, 'Change request');
  assert.deepEqual(sampleIssueTypes([{ id: '1', name: 'Incident', subtask: true }]), { incident: null, change: null });
});

test('with no usable work item type there is no sample, and rubbish in the list is ignored', () => {
  for (const none of [[], null, undefined, [null, undefined], [{ name: 'Bug' }], [{ id: '', name: 'Bug' }], [{ id: '1', name: 'Bug', subtask: true }]]) {
    assert.deepEqual(sampleIssueTypes(none), { incident: null, change: null });
    assert.equal(sampleItems({ projectId: '1', component: { id: '1', name: 'x' }, types: none }), null);
  }
  assert.equal(sampleIssueTypes([null, { id: '1', name: null }, { id: '2' }]).incident.id, '1', 'a type without a name can still be the fallback');
});

// ---------------------------------------------------------------------------
// The expiry notice
// ---------------------------------------------------------------------------

test('the comment quotes the stamp hash of the expired approval, in the same form as the gate message', () => {
  const { clearance, after } = lessonWorld();
  const evaluation = after();
  const body = flat(noticeComment(evaluation, 'FILTERED'));
  const hash = stampHash(clearance.stamp);
  assert.match(hash, /^[0-9a-f]{12}$/);
  assert.ok(body.includes(`its stamp is ${hash}.`), body);
  assert.ok(evaluation.gate.message.includes(`stamp ${hash})`), 'the gate message quotes the same hash');
  assert.equal(body.split(hash).length - 1, 2, 'the hash is in the first paragraph and in the second, and nowhere else');
  assert.ok(!body.includes('undefined') && !body.includes('null') && !body.includes('NaN') && !body.includes('[object'));
});

test('the comment names the date and the versions of the approval, and says so when it does not know them', () => {
  const { after } = lessonWorld();
  const evaluation = after();
  assert.match(flat(noticeComment(evaluation, 'FILTERED')), /given on 2026-11-20T11:00:00Z at payments-db v2; its stamp/);
  const unknown = { ...evaluation, clearance: { ...evaluation.clearance, approvedAt: null, stampedVersions: {} } };
  assert.match(flat(noticeComment(unknown, 'FILTERED')), /given on an unknown date; its stamp is/);
  const missing = { ...evaluation, clearance: { ...evaluation.clearance, approvedAt: undefined, stampedVersions: undefined } };
  assert.match(flat(noticeComment(missing, 'FILTERED')), /given on an unknown date; its stamp is/);
});

test('one new lesson reads "New since the approval:", several read "(all of them apply)" and each is listed with its checks', () => {
  const { after } = lessonWorld();
  const one = flat(noticeComment(after(), 'FILTERED'));
  assert.match(one, /New since the approval:\n/);
  assert.doesNotMatch(one, /all of them apply/);
  const second = { ...replicaLag, id: 'L9', title: 'Drain the queue before a backfill.', checks: [{ id: 'C9', kind: 'ATTESTATION', title: 'Queue drained', rule: null }] };
  const several = flat(noticeComment(after([lockTimeout, rollbackPlan, replicaLag, second], { 'payments-db': 4 }), 'FILTERED'));
  assert.match(several, /New since the approval \(all of them apply\):/);
  assert.ok(several.includes('Check replica lag before a backfill.') && several.includes('Drain the queue before a backfill.'));
  assert.ok(several.includes('Open: Replica lag checked before backfill') && several.includes('Open: Queue drained'));
  assert.ok(!several.includes('lock_timeout'), 'a lesson the approval covered is not listed');
  assert.match(several, /payments-db v2 → v4/);
});

test('a new lesson without checks is listed without a check list, and a passed check reads "Done"', () => {
  const { after } = lessonWorld();
  const bare = { ...replicaLag, checks: [] };
  const body = noticeComment(after([lockTimeout, rollbackPlan, bare]), 'FILTERED');
  assertValidAdf(body);
  const [list] = body.content.filter((node) => node.type === 'bulletList');
  assert.equal(list.content[0].content.length, 1, 'only the lesson, no nested list');
  const labelled = { ...replicaLag, id: 'L7', title: 'Label it', checks: [{ id: 'C7', kind: 'FIELD_RULE', title: 'Label "rollback-plan" is present', rule: { type: 'label', label: 'rollback-plan' } }] };
  assert.match(flat(noticeComment(after([lockTimeout, rollbackPlan, labelled]), 'FILTERED')), /Done: Label "rollback-plan" is present/, 'pay48 carries the label');
});

test('an item with several components names, per new lesson, the component it came in through', () => {
  const item = pay48({ id: '10048', components: ['payments-db', 'checkout-cache'] });
  const attested = [{ id: 'A1', checkId: 'C1' }, { id: 'A4', checkId: 'C4' }];
  const before = evaluate({ item, lessons: [lockTimeout, cacheLesson], attestations: attested, versions: { 'payments-db': 1, 'checkout-cache': 1 } });
  const clearance = { id: 'K', approvedAt: '2026-11-20T11:00:00Z', stamp: buildStamp(before) };
  const later = evaluate({ item, lessons: [lockTimeout, cacheLesson, replicaLag, { ...cacheLesson, id: 'L8', title: 'Evict stale keys first.' }], attestations: attested, clearance, versions: { 'payments-db': 2, 'checkout-cache': 2 } });
  const body = flat(noticeComment(later, 'FILTERED'));
  assert.match(body, /at payments-db v1, checkout-cache v1; its stamp is/);
  assert.match(body, /Check replica lag before a backfill\.\n \(payments-db\)/);
  assert.match(body, /Evict stale keys first\.\n \(checkout-cache\)/);
  assert.ok(!body.includes('Warm the cache before switching traffic'), 'the lesson the approval covered is not repeated');
});

test('the comment names no incident, no person and no account ID, whatever else the evaluation carries', () => {
  const { after } = lessonWorld();
  const evaluation = after();
  const acct = '557058:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const loaded = {
    ...evaluation,
    clearance: { ...evaluation.clearance, approvedBy: acct, reviewer: acct, accountId: acct },
    lessons: evaluation.lessons.map((lesson) => ({ ...lesson, proposedBy: acct, confirmedBy: acct, source: { issueKey: 'OPS-12', issueId: '9999', excerpt: 'quoted excerpt' } })),
  };
  const body = JSON.stringify(noticeComment(loaded, 'FILTERED'));
  for (const leak of [acct, '557058', 'OPS-12', '9999', 'quoted excerpt']) assert.ok(!body.includes(leak), `${leak} leaked`);
  assert.doesNotMatch(body, /@|"mention"|accountid/i);
});

test('a lesson title is quoted whole to 120 characters and cut with an ellipsis beyond', () => {
  const { after } = lessonWorld();
  const titled = (title) => flat(noticeComment({ ...after(), lessons: after().lessons.map((lesson) => (lesson.novelty ? { ...lesson, title } : lesson)) }, 'FILTERED'));
  assert.ok(titled('x'.repeat(120)).includes(`\n${'x'.repeat(120)}\n`));
  const cut = titled('x'.repeat(121)).split('\n').find((line) => line.startsWith('xxx'));
  assert.ok(cut.length <= 120 && cut.endsWith('…'), cut);
  assert.ok(titled('word '.repeat(60)).split('\n').find((line) => line.startsWith('word')).endsWith('word…'), 'a long title is cut at a word');
});

test('a lesson title cut for the comment stays valid text', () => {
  const { after } = lessonWorld();
  const evaluation = after();
  const emoji = { ...evaluation, lessons: evaluation.lessons.map((lesson) => (lesson.novelty ? { ...lesson, title: '😀'.repeat(100) } : lesson)) };
  assertValidAdf(noticeComment(emoji, 'FILTERED'));
});

test('a proposed lesson of a send-back, cut for its title, stays valid text', () => {
  const proposal = reviewProposal('😀'.repeat(100), () => []);
  assert.ok(proposal.title.isWellFormed(), 'the title ends in half an emoji');
});

test('a lesson drafted from a postmortem item of emoji gets a title that stays valid text', () => {
  const blocks = adfToBlocks(doc(heading('What we will do differently'), bullets('😀'.repeat(150))));
  for (const proposal of extractLessons(blocks).proposals) assert.ok(proposal.title.isWellFormed());
});

test('the comment always ends with the line that says it is only a notice, in italics, and starts with the gate message', () => {
  const { after } = lessonWorld();
  const evaluation = after();
  const comment = noticeComment(evaluation, 'FILTERED');
  assert.equal(comment.content[0].content[0].text, evaluation.gate.message);
  const last = comment.content.at(-1).content[0];
  assert.deepEqual(last.marks, [{ type: 'em' }]);
  assert.match(last.text, /Lessonlock checks every transition live; this comment is only a notice\.$/);
});

test('with no lesson new since the approval the comment has no list and no empty heading', () => {
  const { after } = lessonWorld();
  const evaluation = after();
  const none = { ...evaluation, lessons: evaluation.lessons.map((lesson) => ({ ...lesson, novelty: null })) };
  const comment = noticeComment(none, 'FILTERED');
  assertValidAdf(comment);
  assert.equal(comment.content.length, 3);
  assert.doesNotMatch(flat(comment), /New since the approval/);
});

test('the comment is a pure function of the evaluation: the same input twice, the same ADF, the input untouched', () => {
  const { after } = lessonWorld();
  const evaluation = after();
  const snapshot = JSON.stringify(evaluation);
  assert.deepEqual(noticeComment(evaluation, 'FILTERED'), noticeComment(evaluation, 'FILTERED'));
  assert.equal(JSON.stringify(evaluation), snapshot);
});

test('the README promise about the cap holds in the code: 500 most recently approved, done items skipped, the gate blocks regardless', () => {
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.match(readme, /at most the 500 most recently approved work items on those components and skips done ones/);
  const store = readFileSync(new URL('../../src/store/notices.js', import.meta.url), 'utf8');
  assert.match(store, /const MAX_CANDIDATES = 500;/);
  assert.match(store, /ORDER BY approved_at DESC/);
  assert.match(store, /LIMIT \$\{MAX_CANDIDATES \+ 1\}/, 'one more row is read, to know that the list was cut');
  assert.match(store, /capped: rows\.length > MAX_CANDIDATES/);
  const { after } = lessonWorld();
  assert.equal(noticeDecision({ evaluation: after(), clearanceId: 'K1', lessonId: 'L3', statusCategory: 'done' }).reason, 'ITEM_DONE');
  assert.equal(after().gate.code, 'KNOWLEDGE_CHANGED', 'whether a comment goes out or not, the gate evaluates live');
});

test('a done item is skipped by its status category only; any other value, or none, still gets the notice', () => {
  const { after } = lessonWorld();
  const decide = (statusCategory) => noticeDecision({ evaluation: after(), clearanceId: 'K1', lessonId: 'L3', statusCategory });
  for (const open of ['new', 'indeterminate', undefined, null, '', 'unknown']) assert.equal(decide(open).notify, true, String(open));
  assert.equal(decide('done').notify, false);
});

test('the needle for a stored stamp finds every component name a stamp can hold, and only as a key', () => {
  const names = ['payments-db', 'a"b', 'back\\slash', 'with: colon', '{braces}', 'ünï-cödé', '😀', 'new\nline', '__proto__', 'constructor'];
  const stored = JSON.stringify({ components: JSON.parse(`{${names.map((name) => `${JSON.stringify(name)}:1`).join(',')}}`), lessons: ['x'], attestations: [] });
  for (const name of names) assert.ok(stored.includes(stampKeyNeedle(name)), name);
  assert.ok(!stored.includes(stampKeyNeedle('payments')), 'a part of a name is not a key');
  assert.ok(!stored.includes(stampKeyNeedle('db')));
  const valueOnly = JSON.stringify({ components: { other: 1 }, lessons: ['payments-db'], attestations: [] });
  assert.ok(!valueOnly.includes(stampKeyNeedle('payments-db')), 'a lesson ID equal to a name is not a key');
});

test('stampCovers reads only the parsed components of a stamp and any shape other than that covers nothing', () => {
  for (const stamp of [undefined, null, 5, 'x', [], {}, { components: null }, { components: 'payments-db' }, { components: 5 }, { lessons: ['payments-db'] }, { attestations: ['payments-db'] }]) {
    assert.equal(stampCovers(stamp, ['payments-db']), false, JSON.stringify(stamp));
  }
  assert.equal(stampCovers({ components: { 'payments-db': 0 } }, ['payments-db']), true, 'version zero is still a component');
  assert.equal(stampCovers({ components: { a: 1 } }, []), false);
  assert.equal(stampCovers({ components: { a: 1 } }, ['b', 'a']), true);
});

test('the notice job is enqueued once, retried up to the attempts given and then reported, never thrown', async () => {
  const flaky = (failures, error = new Error('boom')) => {
    let calls = 0;
    return { push: async () => { calls += 1; if (calls <= failures) throw error; }, calls: () => calls };
  };
  const first = flaky(0);
  assert.deepEqual(await pushWithRetry(first.push, { pauseMs: 0 }), { ok: true, attempts: 1, error: null });
  assert.equal(first.calls(), 1);
  const single = flaky(5);
  assert.equal((await pushWithRetry(single.push, { attempts: 1, pauseMs: 0 })).ok, false);
  assert.equal(single.calls(), 1, 'one attempt means no retry');
  const third = flaky(2);
  assert.deepEqual(await pushWithRetry(third.push, { attempts: 3, pauseMs: 0 }), { ok: true, attempts: 3, error: null });
  const thrown = flaky(9, 'a string, not an Error');
  const failed = await pushWithRetry(thrown.push, { pauseMs: 0 });
  assert.deepEqual([failed.ok, failed.attempts, failed.error], [false, 2, 'a string, not an Error']);
});

// ---------------------------------------------------------------------------
// Account IDs in links and wiki markup; cutting texts without cutting characters
// ---------------------------------------------------------------------------

test('a smart link to a person reads as a mention; any other smart link keeps its address', () => {
  const card = (url) => adfToBlocks(doc(paragraph('see ', { type: 'inlineCard', attrs: { url } })))[0].text;
  for (const person of [
    'https://example.test/jira/people/557058:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    'https://example.test/wiki/people/557058:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee?ref=x',
    'https://example.test/jira/people/557058:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/',
    'https://example.test/some/page?x=1&accountId=557058:aaaaaaaa',
    'https://example.test/some/page?accountid=557058:aaaaaaaa',
    'https://EXAMPLE.test/JIRA/People/557058:aaaaaaaa',
  ]) assert.equal(card(person), 'see @someone', person);
  for (const other of [
    'https://example.test/browse/OPS-1',
    'https://example.test/wiki/spaces/ENG/pages/98765/Postmortem',
    'https://example.test/jira/software/projects/OPS/boards/1',
    'https://example.test/browse/OPS-1?focusedCommentId=10001',
    'https://example.test/peoples/whatever',
  ]) assert.equal(card(other), `see ${other}`, other);
});

test('a wiki mention is "@someone" wherever it stands in a plain-text line, in any shape', () => {
  const texts = (value) => adfToBlocks(value).map((block) => block.text);
  const id = '557058:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  assert.deepEqual(texts(`[~accountid:${id}] will add the alert`), ['@someone will add the alert']);
  assert.deepEqual(texts(`- ask [~accountid:${id}] and [~jdoe] to review`), ['ask @someone and @someone to review']);
  assert.deepEqual(adfToBlocks(`# Owner: [~accountid:${id}]`), [{ type: 'heading', text: 'Owner: @someone' }]);
  assert.deepEqual(texts('see [the runbook] and [~ unfinished and [x~y]'), ['see [the runbook] and [~ unfinished and [x~y]'], 'other brackets stay');
  assert.ok(!JSON.stringify(adfToBlocks(`[~accountid:${id}]\n- [~accountid:${id}]`)).includes('557058'));
});

test('truncate and clip cut between characters, never inside one, whatever the cut falls on', () => {
  const text = `${'a'.repeat(7)}😀${'b'.repeat(7)}😀😀 ${'c'.repeat(5)}😀`;
  for (let max = 2; max <= text.length + 1; max += 1) {
    for (const cut of [truncate(text, max), clip(text, max)]) {
      assert.ok(cut.isWellFormed(), `max ${max}: ${JSON.stringify(cut)}`);
      assert.ok(cut.length <= max, `max ${max}: ${cut.length}`);
    }
  }
  assert.equal(clip('x'.repeat(120), 120), 'x'.repeat(120));
  assert.equal(clip('x'.repeat(121), 120), `${'x'.repeat(119)}…`);
  assert.equal(truncate('x'.repeat(121), 120), `${'x'.repeat(119)}…`);
  assert.equal(truncate('one two three four five six', 20), 'one two three four…', 'a word boundary is still preferred');
  assert.equal(clip('😀'.repeat(3), 6), '😀😀😀', 'a text that fits is returned as it is');
  assert.equal(clip('😀'.repeat(4), 6), '😀😀…', 'the pair that would be cut in two is left out');
});

test('a title made of a longer text by a send-back, a Confluence selection or an extraction never ends in half an emoji', () => {
  const emoji = '😀'.repeat(100);
  assert.ok(reviewProposal(emoji, () => []).title.isWellFormed());
  assert.equal(reviewProposal('x'.repeat(130), () => []).title, `${'x'.repeat(119)}…`);
  const extension = { content: { id: '5', type: 'page' }, space: { key: 'ENG' }, selectedText: 'a sentence picked on the page' };
  const proposal = pageProposal({ extension, payload: { statement: emoji }, item: { key: 'OPS-1', components: [] }, canEdit: true });
  assert.equal(proposal.ok, true);
  assert.ok(proposal.title.isWellFormed() && proposal.title.length <= 120);
  assertValidAdf(noticeComment(lessonWorld().after([lockTimeout, rollbackPlan, { ...replicaLag, title: emoji }]), 'FILTERED'));
});
