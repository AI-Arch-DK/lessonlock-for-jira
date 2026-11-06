import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToBlocks } from '../../src/core/adf.js';
import { describeAudit } from '../../src/core/audit.js';
import { draftingAllowed, EXTRACTOR, MAX_POSTMORTEM, parseDraft, parseRationale, postmortemText } from '../../src/core/draft.js';
import { extractLessons, MAX_PROPOSALS, MAX_TEXT, MAX_TITLE } from '../../src/core/extract.js';
import { postmortem } from './fixtures.mjs';

test('the Rovo agent may draft at OPEN and FILTERED, never at SEALED or an unknown level', () => {
  assert.deepEqual(['OPEN', 'FILTERED', 'SEALED', 'PUBLIC', null, undefined].map(draftingAllowed), [true, true, false, false, false, false]);
});

test('one lesson per line: bullets and numbers stripped, blanks and repeats dropped, checks suggested', () => {
  const { proposals, truncated, shortened } = parseDraft(
    '- Every migration on payments-db sets lock_timeout.\r\n\n2) Schema changes carry the label `rollback-plan` before release.\n' +
    '* every migration on payments-db sets lock_timeout.\n– Check replica lag before a backfill.\n- [ ] Keep migrations under 5 s.\n',
  );
  assert.equal(truncated, false);
  assert.equal(shortened, 0);
  assert.deepEqual(proposals.map((proposal) => proposal.statement), [
    'Every migration on payments-db sets lock_timeout.',
    'Schema changes carry the label `rollback-plan` before release.',
    'Check replica lag before a backfill.',
    'Keep migrations under 5 s.',
  ]);
  assert.equal(proposals[0].excerpt, proposals[0].statement);
  assert.deepEqual(proposals[0].checks.map((check) => check.kind), ['ATTESTATION']);
  assert.deepEqual(proposals[1].checks.map((check) => check.kind), ['ATTESTATION', 'FIELD_RULE']);
  assert.equal(proposals[1].checks[1].rule.label, 'rollback-plan');
});

test('a drafted sentence equals the same sentence the rules found, whitespace included', () => {
  const byRules = extractLessons(adfToBlocks(postmortem)).proposals.map((proposal) => proposal.excerpt);
  const drafted = parseDraft(`-   ${byRules[0].replace(' ', '   ')}`).proposals[0].excerpt;
  assert.equal(drafted, byRules[0]);
});

test('at most MAX_PROPOSALS lessons; nothing from an empty, missing or non-string draft', () => {
  const many = Array.from({ length: MAX_PROPOSALS + 3 }, (_, index) => `Lesson number ${index}`).join('\n');
  const { proposals, truncated } = parseDraft(many);
  assert.equal(proposals.length, MAX_PROPOSALS);
  assert.equal(truncated, true);
  for (const draft of ['', undefined, '   \n - \n', { a: 1 }, ['A', 'B'], 42]) {
    assert.deepEqual(parseDraft(draft), { proposals: [], truncated: false, shortened: 0 }, String(draft));
  }
});

test('a line longer than MAX_TEXT is cut and counted; the title is cut at MAX_TITLE', () => {
  const { proposals, shortened } = parseDraft(`${'word '.repeat(600)}end\nShort one.`);
  assert.equal(shortened, 1);
  assert.ok(proposals[0].statement.length <= MAX_TEXT);
  assert.ok(proposals[0].statement.endsWith('…'));
  assert.ok(proposals[0].title.length <= MAX_TITLE);
  assert.equal(proposals[1].statement, 'Short one.');
});

test('the rationale is trimmed and cut; empty or non-text means none', () => {
  assert.equal(parseRationale('  The migration locked the table. '), 'The migration locked the table.');
  assert.ok(parseRationale('x '.repeat(1500)).length <= MAX_TEXT);
  assert.equal(parseRationale(''), null);
  assert.equal(parseRationale(42), null);
});

test('the postmortem text keeps headings and list items and is cut at MAX_POSTMORTEM', () => {
  const { text, truncated } = postmortemText(adfToBlocks(postmortem));
  assert.equal(truncated, false);
  assert.match(text, /^## Summary\n/);
  assert.match(text, /\n## Root cause\n/);
  assert.match(text, /\n- /);
  assert.equal(postmortemText([{ type: 'paragraph', text: 'x'.repeat(MAX_POSTMORTEM) }]).truncated, false);
  const long = postmortemText([{ type: 'paragraph', text: 'x'.repeat(MAX_POSTMORTEM + 10) }]);
  assert.equal(long.truncated, true);
  assert.ok(long.text.length <= MAX_POSTMORTEM);
  assert.deepEqual(postmortemText(null), { text: '', truncated: false });
  assert.deepEqual(postmortemText(adfToBlocks(null)), { text: '', truncated: false });
});

test('the audit log names drafting by the agent', () => {
  assert.equal(EXTRACTOR, 'rovo');
  assert.equal(describeAudit({ action: 'LESSON_PROPOSED', actor: 'a', detail: { extractor: EXTRACTOR } }).detail, 'drafted by the Rovo agent');
  const line = (detail) => describeAudit({ action: 'AI_ACCESS', actor: 'a', detail: { client: 'rovo', ...detail } }).detail;
  assert.equal(line({ purpose: 'draft', level: 'FILTERED', decision: 'SENT', created: 2, duplicates: 1 }),
    'Rovo agent; lessons drafted by the agent; FILTERED; proposals stored; 2 proposed, 1 already there');
  assert.equal(line({ purpose: 'draft', level: 'OPEN', decision: 'SENT', created: 1, duplicates: 0, failed: true }),
    'Rovo agent; lessons drafted by the agent; OPEN; proposals stored; 1 proposed, 0 already there; the rest failed');
  assert.equal(line({ purpose: 'draft', level: 'OPEN', decision: 'DENIED', reason: 'NOT_ALLOWED' }),
    'Rovo agent; lessons drafted by the agent; OPEN; refused; no permission to edit the work item');
  assert.equal(line({ purpose: 'postmortem', level: 'SEALED', decision: 'DENIED', bytes: 120 }),
    'Rovo agent; incident text for drafting lessons; SEALED; refused; 120 characters');
  assert.equal(line({ purpose: 'postmortem', level: 'OPEN', decision: 'SENT', bytes: 900 }),
    'Rovo agent; incident text for drafting lessons; OPEN; text sent; 900 characters');
  assert.equal(line({ level: 'OPEN', decision: 'SENT', bytes: 300 }), 'Rovo agent; OPEN; full status sent; 300 characters');
});
