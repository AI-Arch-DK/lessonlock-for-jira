import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adfToBlocks } from '../../src/core/adf.js';
import { describeAudit } from '../../src/core/audit.js';
import { InputError, parseQuote } from '../../src/core/input.js';
import {
  MIN_QUOTE,
  SHOWN_PROPOSALS,
  SHOWN_QUOTE,
  findQuote,
  pendingByComponent,
  provenanceView,
  redactSource,
  REPLACED_LINE,
  replacedLine,
  replacementDedupeText,
} from '../../src/core/provenance.js';
import { postmortem } from './fixtures.mjs';

const blocks = adfToBlocks(postmortem);

test('a quote is found word for word and returned as the description has it', () => {
  assert.equal(findQuote(blocks, 'Every migration on payments-db sets lock_timeout.'), 'Every migration on payments-db sets lock_timeout.');
  // Case and whitespace may differ; the stored text is the description's.
  assert.equal(findQuote(blocks, '  every   MIGRATION on payments-db\nsets lock_timeout  '), 'Every migration on payments-db sets lock_timeout');
  // Quote marks and a list bullet copied along are dropped.
  assert.equal(findQuote(blocks, '“locked the orders table.”'), 'locked the orders table.');
  assert.equal(findQuote(blocks, '- Schema changes carry the label'), 'Schema changes carry the label');
  // A quote may run across a block boundary, as when it is copied from the page.
  assert.equal(findQuote(blocks, 'Checkout was down for 40 minutes. Root cause'), 'Checkout was down for 40 minutes. Root cause');
});

test('anything not in the description, or too short, is not a quote', () => {
  assert.equal(findQuote(blocks, 'Every migration on orders-db sets lock_timeout.'), null);
  assert.equal(findQuote(blocks, 'the orders'), null, `shorter than ${MIN_QUOTE} characters`);
  assert.equal(findQuote(blocks, 'lock_timeout'), 'lock_timeout', `exactly ${MIN_QUOTE} characters`);
  assert.equal(findQuote([], 'Every migration on payments-db sets lock_timeout.'), null);
  assert.equal(findQuote(null, 'anything at all here'), null);
  assert.equal(findQuote(blocks, null), null);
  // When lower-casing changes the length, only an exact match counts.
  const turkish = [{ type: 'paragraph', text: 'İstanbul deploys need a freeze window.' }];
  assert.equal(findQuote(turkish, 'İstanbul deploys need a freeze'), 'İstanbul deploys need a freeze');
  assert.equal(findQuote(turkish, 'istanbul deploys need a freeze'), null);
});

test('the typed quote is validated before it is searched', () => {
  assert.throws(() => parseQuote('short'), (error) => error instanceof InputError && /at least 12/.test(error.message));
  assert.throws(() => parseQuote('x'.repeat(2001)), (error) => error instanceof InputError && /longer than 2000/.test(error.message));
  assert.equal(parseQuote('  locked the orders table  '), 'locked the orders table');
});

test('a replacement is told apart from the lesson it replaces by the dedupe text', () => {
  assert.notEqual(replacementDedupeText('L1', 'Set lock_timeout.'), replacementDedupeText('L2', 'Set lock_timeout.'));
  assert.notEqual(replacementDedupeText('L1', 'Set lock_timeout.'), 'Set lock_timeout.');
});

const lesson = { id: 'L1', source: { issueKey: 'OPS-12', excerpt: 'Every migration on payments-db sets lock_timeout.' } };

test('provenance: the source incident first, then further incidents in order', () => {
  const view = provenanceView({
    lesson,
    sources: [{ issueKey: 'OPS-19', excerpt: 'Again a migration without lock_timeout held the orders table.', addedAt: '2026-11-07T10:00:00.000Z' }],
  });
  assert.equal(view.incidents, 2);
  assert.deepEqual(view.sources.map((source) => [source.issueKey, source.first]), [['OPS-12', true], ['OPS-19', false]]);
  assert.equal(view.sources[1].quote, 'Again a migration without lock_timeout held the orders table.');
  assert.equal(view.previously, null);
  assert.equal(view.replacement, null);

  assert.equal(provenanceView({ lesson: { id: 'L9', source: null } }).incidents, 0);
  const long = provenanceView({ lesson: { source: { issueKey: 'OPS-1', excerpt: 'word '.repeat(200) } } });
  assert.ok(long.sources[0].quote.length <= SHOWN_QUOTE && long.sources[0].quote.endsWith('…'));
});

test('provenance: what a replacement replaces, and what replaced a lesson', () => {
  const pending = provenanceView({
    lesson,
    predecessor: { id: 'L0', title: 'Set a timeout', statement: 'Set a timeout on migrations.', state: 'CONFIRMED', retiredAt: null },
  });
  assert.deepEqual(pending.previously, { id: 'L0', title: 'Set a timeout', statement: 'Set a timeout on migrations.', state: 'CONFIRMED', retiredAt: null });

  const done = provenanceView({
    lesson,
    predecessor: { id: 'L0', title: 'Set a timeout', statement: 'Set a timeout on migrations.', state: 'RETIRED', retiredAt: '2026-11-07T11:00:00.000Z' },
  });
  assert.equal(done.previously.state, 'RETIRED');
  assert.equal(done.previously.retiredAt, '2026-11-07T11:00:00.000Z');

  const replaced = provenanceView({ lesson, successor: { id: 'L2', title: 'Every migration sets lock_timeout=5s.', state: 'PROPOSED' } });
  assert.deepEqual(replaced.replacement, { id: 'L2', title: 'Every migration sets lock_timeout=5s.', state: 'PROPOSED' });
});

test('provenance: a rejected replacement says nothing about the lesson it was written to replace', () => {
  const predecessor = { id: 'L0', title: 'Set a timeout', statement: 'Set a timeout on migrations.', state: 'CONFIRMED', retiredAt: null };
  const retired = { ...predecessor, state: 'RETIRED', retiredAt: '2026-11-07T11:00:00.000Z' };
  const line = (state, before = predecessor) => replacedLine(state, provenanceView({ lesson: { ...lesson, state }, predecessor: before }).previously);
  // Seen on the development site, 2026-12-02: a rejected replacement still read "Replaces … once confirmed".
  assert.equal(line('PROPOSED'), REPLACED_LINE.REPLACES, 'proposed: it replaces that lesson once confirmed');
  assert.equal(line('REJECTED'), null);
  assert.equal(line('REJECTED', retired), null, 'the old lesson retired another way: the rejected one still replaced nothing');
  assert.equal(line('PROPOSED', retired), REPLACED_LINE.PREVIOUSLY, 'as before: the old lesson no longer applies');
  for (const state of ['CONFIRMED', 'RETIRED']) assert.equal(line(state, retired), REPLACED_LINE.PREVIOUSLY, `${state}: it did replace that lesson`);
  // The panel's list of checks passes no state: its lessons are confirmed, and keep their line.
  assert.equal(line(undefined, retired), REPLACED_LINE.PREVIOUSLY);
  assert.equal(replacedLine('PROPOSED', null), null, 'no predecessor, no line');
  // The link itself stays: the card's source line says the lesson was written to replace an earlier one
  // (a first version of this fix dropped it and the card read "drafted through an MCP client" instead).
  assert.equal(provenanceView({ lesson: { ...lesson, state: 'REJECTED' }, predecessor }).previously.id, 'L0');

  // The panel picks both lines through replacedLine with the card's own state, and the source words by the link.
  const panel = readFileSync(new URL('../../src/frontend/index.jsx', import.meta.url), 'utf8');
  const start = panel.indexOf('const ProvenanceLines');
  const lines = panel.slice(start, panel.indexOf('</Stack>', start));
  assert.match(lines, /const replaced = replacedLine\(state, previously\);/);
  assert.match(lines, /\{replaced === REPLACED_LINE\.REPLACES && \(\s*<Text>Replaces “/);
  assert.match(lines, /\{replaced === REPLACED_LINE\.PREVIOUSLY && \(\s*<Text>Previously: “/);
  assert.doesNotMatch(lines, /previously\.state [!=]==/, 'no second rule beside replacedLine');
  const card = panel.slice(panel.indexOf('const LessonCard'), panel.indexOf('const EditLessonModal'));
  assert.match(card, /<ProvenanceLines provenance=\{provenance\} state=\{lesson\.state\}/);
  assert.match(card, /provenance\?\.previously\s*\? '\(rewritten by hand to replace an earlier lesson\)'/);
});

test('audit lines: further incidents and replacements', () => {
  assert.deepEqual(describeAudit({ action: 'LESSON_SOURCE_ADDED', actor: 'a', detail: { lesson: 'Set lock_timeout.', incidents: 2 } }), {
    label: 'Lesson confirmed by another incident',
    detail: '"Set lock_timeout."; now confirmed by 2 incidents',
    by: 'user',
  });
  assert.equal(
    describeAudit({ action: 'LESSON_PROPOSED', actor: 'a', detail: { extractor: 'manual', replaces: 'Set a timeout' } }).detail,
    'written by hand; to replace "Set a timeout"',
  );
  assert.equal(
    describeAudit({ action: 'LESSON_RETIRED', actor: 'a', detail: { components: ['payments-db'], replacedBy: 'Set lock_timeout.' } }).detail,
    'payments-db; replaced by "Set lock_timeout."',
  );
  assert.equal(describeAudit({ action: 'LESSON_RETIRED', actor: 'a', detail: { components: ['payments-db'] } }).detail, 'payments-db');
});

test('the gate path reads no column or table added for provenance', () => {
  // The validator reads lessons through LESSON_COLUMNS (confirmedLessonsFor)
  // and knowledgeVersions. A minor deploy runs its migrations only when a
  // panel or the admin page notices the schema is behind, so the gate must not
  // depend on v013 or v014, or it would fail closed until then.
  const store = readFileSync(new URL('../../src/store/lessons.js', import.meta.url), 'utf8');
  const columns = store.match(/const LESSON_COLUMNS = `([^`]*)`/)[1];
  assert.doesNotMatch(columns, /supersedes|lesson_sources/);
  const gatePath = store.slice(store.indexOf('export const confirmedLessonsFor'), store.indexOf('export const setSourceProject'));
  assert.doesNotMatch(gatePath, /supersedes|lesson_sources/);
  const service = readFileSync(new URL('../../src/service.js', import.meta.url), 'utf8');
  assert.doesNotMatch(service, /lessonSources|replacementLinks|lessonsConfirmedBy/);
  // The one exception (decision S2): the projects of further incidents, read
  // only under the project scope, and every lesson applies when that fails.
  assert.match(service, /if \(scope !== 'project'\) return lessons;[\s\S]*linkedProjects\([\s\S]*catch \(error\) \{[\s\S]*return lessons;/);
});

test('pending proposals are grouped by the work item\'s components, at most five named', () => {
  const rows = [
    ...Array.from({ length: 7 }, (_, index) => ({ id: `P${index}`, title: `Proposal ${index}`, sourceKey: 'OPS-12', component: 'payments-db' })),
    { id: 'Q1', title: 'Warm the cache', sourceKey: null, component: 'checkout-cache' },
    { id: 'Q2', title: 'Elsewhere', sourceKey: 'OPS-3', component: 'search' },
  ];
  const groups = pendingByComponent(rows, ['checkout-cache', 'payments-db', 'api']);
  assert.deepEqual(groups.map((group) => [group.component, group.count, group.lessons.length]), [
    ['checkout-cache', 1, 1],
    ['payments-db', 7, SHOWN_PROPOSALS],
  ]);
  assert.deepEqual(groups[0].lessons[0], { id: 'Q1', title: 'Warm the cache', sourceKey: null });
  assert.deepEqual(pendingByComponent([], ['payments-db']), []);
  assert.deepEqual(pendingByComponent(rows, []), []);
});

test('proposals never reach the gate or an AI answer', () => {
  // The hint is the panel's alone (decision J, item 4): the shared evaluation
  // and the AI actions must not read proposals.
  for (const file of ['../../src/service.js', '../../src/rovo.js', '../../src/gate.js', '../../src/core/evaluate.js', '../../src/core/disclosure.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /proposedLessonsFor|pendingByComponent/, file);
  }
  const store = readFileSync(new URL('../../src/store/lessons.js', import.meta.url), 'utf8');
  const gatePath = store.slice(store.indexOf('export const confirmedLessonsFor'), store.indexOf('export const proposedLessonsFor'));
  assert.match(gatePath, /l\.state = 'CONFIRMED'/);
  assert.doesNotMatch(gatePath, /PROPOSED/);
});

test('a pasted quote: typographic marks may differ, four words anchor it, fewer do not', () => {
  // Typographic quotes and dashes in the description match plain ones typed.
  const typographic = [{ type: 'paragraph', text: 'Don’t run a backfill — page the on-call first.' }];
  assert.equal(findQuote(typographic, "Don't run a backfill - page the on-call first."), 'Don’t run a backfill — page the on-call first.');
  // A quote with a word left out is anchored by its first and last words, and the description's text is stored.
  assert.equal(findQuote(blocks, 'A migration added an index without lock_timeout and locked orders table.'), 'migration added an index without lock_timeout and locked the orders table');
  // Anchors too far apart, or a quote of fewer than four significant words, are not a quote.
  assert.equal(findQuote(blocks, 'Checkout migration index orders'), null);
  assert.equal(findQuote(blocks, 'migration added index'), null);
});

test('S2: a source the viewer cannot see shows neither key nor quote; the lesson stays', () => {
  const visible = new Set(['10003']);
  const lesson = { id: 'L1', title: 'Set lock_timeout', source: { issueId: '20001', issueKey: 'OPS-12', field: 'description', excerpt: 'The orders table was locked for 40 minutes.' }, rationale: 'A migration without lock_timeout.' };
  const view = provenanceView({
    lesson,
    sources: [
      { issueId: '10003', issueKey: 'PAY-3', excerpt: 'lock_timeout was missing again', addedAt: '2026-11-07T08:00:00.000Z' },
      { issueId: '20002', issueKey: 'OPS-15', excerpt: 'secret incident text', addedAt: '2026-11-07T09:00:00.000Z' },
    ],
    visible,
  });
  assert.equal(view.incidents, 3);
  assert.equal(view.hidden, 2);
  assert.deepEqual(view.sources[0], { issueKey: null, quote: null, first: true, addedAt: null, hidden: true });
  assert.equal(view.sources[1].issueKey, 'PAY-3');
  assert.equal(view.sources[1].quote, 'lock_timeout was missing again');
  assert.ok(!JSON.stringify(view).includes('OPS-'));
  assert.ok(!JSON.stringify(view).includes('secret incident text'));
  // Without a visibility set every source is shown, as before.
  assert.equal(provenanceView({ lesson, sources: [] }).sources[0].issueKey, 'OPS-12');

  const redacted = redactSource(lesson, visible);
  assert.deepEqual(redacted.source, { field: 'description', issueKey: null, excerpt: null, hidden: true });
  assert.equal(redacted.rationale, null, 'the root cause is that incident\'s text');
  assert.equal(redacted.title, 'Set lock_timeout');
  assert.equal(redactSource(lesson, new Set(['20001'])), lesson);
  assert.equal(redactSource(lesson, null), lesson);
  assert.equal(redactSource({ ...lesson, source: null }, visible).source, null);
});

test('S2: proposals from work items the viewer cannot see are only counted', () => {
  const rows = [
    { id: 'P1', title: 'Seen proposal', sourceId: '10003', sourceKey: 'PAY-3', component: 'payments-db' },
    { id: 'P2', title: 'Hidden proposal text', sourceId: '20001', sourceKey: 'OPS-12', component: 'payments-db' },
    { id: 'P3', title: 'No source', sourceId: null, sourceKey: null, component: 'payments-db' },
  ];
  const [group] = pendingByComponent(rows, ['payments-db'], new Set(['10003']));
  assert.equal(group.count, 3);
  assert.equal(group.hidden, 1);
  assert.deepEqual(group.lessons.map((lesson) => lesson.id), ['P1', 'P3']);
  assert.ok(!JSON.stringify(group).includes('Hidden proposal text'));
  assert.ok(!JSON.stringify(group).includes('OPS-12'));
  assert.equal(pendingByComponent(rows, ['payments-db'])[0].hidden, 0);
});

test('S2: the panel gets only the self-approval and override switches and where lessons apply', () => {
  const source = readFileSync(new URL('../../src/resolvers/index.js', import.meta.url), 'utf8');
  const start = source.indexOf("define('getPanel'");
  const body = source.slice(start, source.indexOf('\n});\n', start));
  assert.match(body, /settings: \{\s+allowSelfApproval: settings\.allowSelfApproval === true,\s+allowProjectAdminOverride: overrideAllowed,\s+lessonScope: readLessonScope\(settings\.lessonScope\),\s+\}/);
  assert.match(body, /const overrideAllowed = settings\.allowProjectAdminOverride === true;/);
  assert.doesNotMatch(body, /^\s+settings,$/m);
});
