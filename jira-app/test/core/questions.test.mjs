import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { POSTMORTEM_QUESTIONS } from '../../src/core/postmortem.js';
import { plainWords, quotesQuestions } from './fixtures.mjs';

// The three postmortem questions are written in five places outside the module
// that owns them. The words come from POSTMORTEM_QUESTIONS and nowhere else, so
// this test holds no copy of them: it imports the module and looks for its
// words in each file. A sixth place was a paraphrase in the README's list of
// Automation rules; it is a pointer now, so that one file carries one wording.
//
// The comparison (fixtures.mjs, plainWords) drops decoration, letter case and
// trailing punctuation, because each medium writes the same words its own way.

const FILES = [
  'README.md',
  'docs/pitch/product-value.md',
  'docs/automation/README.md',
  'docs/automation/lessonlock-postmortem-questions.json',
  'docs/design/core-loop.md',
];

const read = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

test('every place that writes the postmortem questions uses the module\'s words', () => {
  assert.equal(POSTMORTEM_QUESTIONS.length, 3);
  for (const path of FILES) quotesQuestions(read(path), POSTMORTEM_QUESTIONS, path, assert);
});

test('the README names the questions once, and points at that place from elsewhere', () => {
  const readme = plainWords(read('README.md'));
  const first = plainWords(POSTMORTEM_QUESTIONS[0].question);
  assert.equal(readme.split(first).length - 1, 1, 'the first question appears more than once in the README');
  assert.ok(readme.includes(plainWords('the three questions quoted under')), 'the pointer to the section is gone');
});
