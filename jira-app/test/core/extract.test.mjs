import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToBlocks } from '../../src/core/adf.js';
import { extractLessons, labelIn, MAX_PROPOSALS, MAX_RULE_LABEL, suggestChecks, truncate } from '../../src/core/extract.js';
import { parseCheck } from '../../src/core/input.js';
import { bullets, doc, heading, paragraph, postmortem } from './fixtures.mjs';

test('the demo postmortem yields two proposals with rationale and checks', () => {
  const result = extractLessons(adfToBlocks(postmortem));
  assert.equal(result.extractor, 'rules-v1');
  assert.equal(result.proposals.length, 2);
  assert.equal(result.rationale, 'A migration added an index without lock_timeout and locked the orders table.');
  assert.deepEqual(result.sections.map((section) => section.kind), ['rationale', 'lesson']);

  const [first, second] = result.proposals;
  assert.equal(first.statement, 'Every migration on payments-db sets lock_timeout.');
  assert.equal(first.excerpt, first.statement);
  assert.deepEqual(first.checks.map((check) => check.kind), ['ATTESTATION']);
  assert.deepEqual(second.checks[1], {
    kind: 'FIELD_RULE',
    title: 'Label "rollback-plan" is present',
    rule: { type: 'label', label: 'rollback-plan' },
  });
});

test('a timeline list outside lesson sections is ignored', () => {
  const result = extractLessons(adfToBlocks(postmortem));
  assert.ok(result.proposals.every((proposal) => !proposal.statement.includes('deploy')));
});

test('a paragraph can open a section, with content after the colon', () => {
  const blocks = adfToBlocks(doc(
    paragraph('Root cause: the cache was cold.'),
    paragraph('Action items:'),
    bullets('Warm the cache before switching traffic'),
  ));
  const result = extractLessons(blocks);
  assert.equal(result.rationale, 'the cache was cold.');
  assert.deepEqual(result.proposals.map((proposal) => proposal.statement), ['Warm the cache before switching traffic']);
});

test('prose counts only when the section has no list', () => {
  const prose = extractLessons(adfToBlocks(doc(heading('Lessons learned'), paragraph('Next time we page the DB owner first.'))));
  assert.equal(prose.proposals.length, 1);
  const mixed = extractLessons(adfToBlocks(doc(heading('Lessons learned'), paragraph('We agreed on:'), bullets('Page the DB owner first'))));
  assert.deepEqual(mixed.proposals.map((proposal) => proposal.statement), ['Page the DB owner first']);
});

test('numbered headings with colons are recognised; duplicates collapse', () => {
  const result = extractLessons(adfToBlocks(doc(heading('3. Follow-ups:'), bullets('Add alerts', 'add alerts', 'Add dashboards'))));
  assert.deepEqual(result.proposals.map((proposal) => proposal.statement), ['Add alerts', 'Add dashboards']);
});

test('no sections, no proposals — and the panel can say why', () => {
  const result = extractLessons(adfToBlocks(doc(heading('Summary'), bullets('Something happened'))));
  assert.deepEqual(result.proposals, []);
  assert.deepEqual(result.sections, []);
  assert.equal(result.rationale, null);
});

test('proposals are capped and the cut is reported', () => {
  const many = Array.from({ length: MAX_PROPOSALS + 3 }, (_, index) => `Lesson number ${index + 1}`);
  const result = extractLessons(adfToBlocks(doc(heading('Lessons'), bullets(...many))));
  assert.equal(result.proposals.length, MAX_PROPOSALS);
  assert.equal(result.truncated, true);
});

test('titles are cut at a word boundary', () => {
  const long = 'word '.repeat(60).trim();
  const result = extractLessons(adfToBlocks(doc(heading('Lessons'), bullets(long))));
  const { title } = result.proposals[0];
  assert.ok(title.length <= 120);
  assert.ok(title.endsWith('word…'));
  assert.equal(truncate('short', 10), 'short');
});

test('labels are found only in unambiguous forms', () => {
  assert.equal(labelIn('Add the label `rollback-plan` to the ticket'), 'rollback-plan');
  assert.equal(labelIn('labelled "db"'), 'db');
  assert.equal(labelIn('Label: rollback_plan before release'), 'rollback_plan');
  assert.equal(labelIn('label rollback-plan'), 'rollback-plan');
  assert.equal(labelIn('Label it clearly'), null);
  assert.equal(labelIn('No labels here'), null);
});

test('a label rule suggested from a statement fits the 255 characters of a check title, as the lesson form allows', () => {
  assert.equal(MAX_RULE_LABEL, 236);
  const fits = suggestChecks(`Schema changes carry the label "${'x'.repeat(236)}" before release.`);
  assert.equal(fits[1].rule.label.length, 236);
  assert.ok(fits[1].title.length <= 255, String(fits[1].title.length));
  // The same title as the lesson form gives the same label.
  assert.equal(fits[1].title, parseCheck({ kind: 'FIELD_RULE', label: 'x'.repeat(236) }).title);
  // One character more: no label rule (a title of 256 would not fit), the attestation stays.
  const long = suggestChecks(`Schema changes carry the label "${'x'.repeat(237)}" before release.`);
  assert.deepEqual(long.map((check) => check.kind), ['ATTESTATION']);
  assert.ok(long[0].title.length <= 255);
});

const sectionKinds = (...blocks) => extractLessons(adfToBlocks(doc(...blocks))).sections.map((section) => section.kind);

test('a heading in another language with the English name in parentheses or beside a slash is read', () => {
  const result = extractLessons(adfToBlocks(doc(
    heading('Краткое резюме инцидента'),
    paragraph('Short summary.'),
    heading('Первопричина (Root Cause)'),
    paragraph('Блокировка таблицы.'),
    heading('Извлечённые уроки (Lessons learned)'),
    bullets('Every migration sets lock_timeout'),
    heading('Maßnahmen (Action items):'),
    bullets('Warm the cache'),
    heading('Уроки / Lessons learned'),
    bullets('Review rollbacks'),
    heading('Prevention / Профилактика'),
    bullets('Add an alert'),
  )));
  assert.deepEqual(result.sections.map((section) => section.kind), ['rationale', 'lesson', 'lesson', 'lesson', 'lesson']);
  assert.equal(result.rationale, 'Блокировка таблицы.');
  assert.deepEqual(result.proposals.map((proposal) => proposal.statement), [
    'Every migration sets lock_timeout',
    'Warm the cache',
    'Review rollbacks',
    'Add an alert',
  ]);
});

test('other headings stay unread: only an exact known name beside another language qualifies', () => {
  for (const text of [
    'Not the root cause (really)',
    'Root cause analysis (RCA)',
    'The root cause of the outage was a migration',
    'What the root cause / was it?',
    'Первопричина (Root cause) и ещё',
    'Причина (Root cause (maybe))',
    'Первопричина ()',
    '(Root cause)',
    'a / root cause / b',
    'Root cause /',
    'Lessons (learned lessons)',
    'Уроки / Lessons learned / Ещё',
  ]) {
    assert.deepEqual(sectionKinds(heading(text), bullets('Warm the cache')), [], text);
  }
  assert.deepEqual(sectionKinds(heading('Root cause (really)')), []);
});

test('a bilingual form opens a section from a heading only, not from a paragraph', () => {
  assert.deepEqual(sectionKinds(paragraph('Первопричина (Root cause)'), bullets('x')), []);
  assert.deepEqual(sectionKinds(paragraph('Prevention / detection'), bullets('x')), []);
  assert.deepEqual(sectionKinds(paragraph('Root cause: a cold cache')), ['rationale']);
});
