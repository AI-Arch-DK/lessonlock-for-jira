import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { POSTMORTEM_QUESTIONS } from '../../src/core/postmortem.js';

// The three postmortem questions are written in five places: the panel (from
// core/postmortem.js), the Jira Automation template and its page, the README
// and the pitch document. The words come from POSTMORTEM_QUESTIONS and nowhere
// else, so this test holds no copy of them: it imports the module and looks for
// its words in each file. A fifth place was a paraphrase in the README's list of
// Automation rules; it is a pointer now, so that one file carries one wording.
//
// Each medium decorates differently — the panel shows the hint as its own line,
// the Jira comment italicises with asterisks, Markdown numbers the list and
// emboldens the question — so the comparison drops the decoration (*, _, `, >,
// line breaks) and letter case, and asks only that the words be there in order.
// A test that insisted on the decoration would break at the next place that
// needs its own, and somebody would "fix" it by bending the text.

const FILES = [
  'README.md',
  'docs/pitch/product-value.md',
  'docs/automation/README.md',
  'docs/automation/lessonlock-postmortem-questions.json',
];

const plain = (text) =>
  String(text)
    .replace(/\\n/g, ' ') // the JSON template keeps the comment on one line
    .replace(/[*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();

const read = (path) => plain(readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8'));

test('every place that writes the postmortem questions uses the module\'s words', () => {
  assert.equal(POSTMORTEM_QUESTIONS.length, 3);
  for (const path of FILES) {
    const text = read(path);
    for (const { question, hint } of POSTMORTEM_QUESTIONS) {
      assert.ok(text.includes(plain(question)), `${path}: ${question}`);
      assert.ok(text.includes(plain(hint)), `${path}: ${hint}`);
    }
  }
});

test('each hint follows its own question, not another one', () => {
  for (const path of FILES) {
    const text = read(path);
    for (const { question, hint } of POSTMORTEM_QUESTIONS) {
      const q = plain(question);
      const window = text.slice(text.indexOf(q) + q.length, text.indexOf(q) + q.length + plain(hint).length + 8);
      assert.ok(window.includes(plain(hint)), `${path}: "${hint}" does not follow "${question}"`);
    }
  }
});

test('the README names the questions once, and points at that place from elsewhere', () => {
  const readme = read('README.md');
  const first = plain(POSTMORTEM_QUESTIONS[0].question);
  assert.equal(readme.split(first).length - 1, 1, 'the first question appears more than once in the README');
  assert.ok(readme.includes(plain('the three questions quoted under')), 'the pointer to the section is gone');
});
