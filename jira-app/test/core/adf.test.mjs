import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToBlocks, hasWords } from '../../src/core/adf.js';
import { isEmptyValue } from '../../src/core/fieldrule.js';
import { bullets, doc, heading, paragraph, postmortem } from './fixtures.mjs';

test('headings, paragraphs and list items come out in reading order', () => {
  const blocks = adfToBlocks(postmortem);
  assert.deepEqual(blocks.slice(0, 6), [
    { type: 'heading', text: 'Summary' },
    { type: 'paragraph', text: 'Checkout was down for 40 minutes.' },
    { type: 'heading', text: 'Root cause' },
    { type: 'paragraph', text: 'A migration added an index without lock_timeout and locked the orders table.' },
    { type: 'heading', text: 'What we will do differently' },
    { type: 'item', text: 'Every migration on payments-db sets lock_timeout.' },
  ]);
});

test('nested list items are separate items; mentions do not copy names', () => {
  const nested = doc(bullets([
    paragraph('Review migrations with ', { type: 'mention', attrs: { id: 'abc', text: '@Real Name' } }),
    bullets('Use a checklist'),
  ]));
  assert.deepEqual(adfToBlocks(nested), [
    { type: 'item', text: 'Review migrations with @someone' },
    { type: 'item', text: 'Use a checklist' },
  ]);
});

test('task items keep inline text together', () => {
  const tasks = doc({
    type: 'taskList',
    content: [{ type: 'taskItem', attrs: { state: 'TODO' }, content: [{ type: 'text', text: 'Add ' }, { type: 'text', text: 'alerts', marks: [{ type: 'strong' }] }] }],
  });
  assert.deepEqual(adfToBlocks(tasks), [{ type: 'item', text: 'Add alerts' }]);
});

test('plain text and wiki markup fall back to line rules', () => {
  const text = 'h2. Action items\n- Set lock_timeout\n* Add alerts\n\n# Notes\nnothing';
  assert.deepEqual(adfToBlocks(text), [
    { type: 'heading', text: 'Action items' },
    { type: 'item', text: 'Set lock_timeout' },
    { type: 'item', text: 'Add alerts' },
    { type: 'heading', text: 'Notes' },
    { type: 'paragraph', text: 'nothing' },
  ]);
});

test('empty or odd input gives no blocks', () => {
  assert.deepEqual(adfToBlocks(null), []);
  assert.deepEqual(adfToBlocks(doc(heading(' '), paragraph(''))), []);
});

test('zero-width characters alone are no words, in a document or a string, as for the block list', () => {
  const zw = '\u200b\u200c\u200d\u2060\ufeff';
  const only = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: zw }] }] };
  assert.equal(hasWords(only), false);
  assert.equal(hasWords(zw), false);
  assert.equal(hasWords(` ${zw} `), false);
  assert.deepEqual(adfToBlocks(only), []);
  // A Rollback plan field of nothing but those is empty; one word next to them is filled, and a code block still counts.
  assert.equal(isEmptyValue(only), true);
  assert.equal(hasWords({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: `${zw}Revert` }] }] }), true);
  assert.equal(hasWords({ type: 'doc', version: 1, content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'DROP INDEX x;' }] }] }), true);
});
