import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectKeys } from '../src/core/keys.js';
import { verdictFor } from '../src/core/verdict.js';

// Words that look like Jira keys but name no work item (finding K1 of the
// README review, 2026-11-17; the options are in docs/design/companion-key-false-positives.md).
// Until 2026-11-21 Jira answered NOT_FOUND for them and NOT_FOUND blocks, so a
// pull request about SHA-256 was blocked by a work item that does not exist,
// while the README says that a pull request naming no work item passes. The
// owner chose option (d): the Jira app tells a key whose project does not
// exist (UNKNOWN_PROJECT, passes) from a key it cannot read in a project that
// does (NOT_FOUND, still blocks).

// What the Jira app answers, as its static web trigger outputs say
// (jira-app/manifest.yml): the site has one project, PAY. PAY-48 exists and
// has an open check, any other PAY key is not found, and a key of any other
// project is a word that only looks like one.
const jira = (key) => {
  if (key === 'PAY-48') return { key, code: 'CHECKS_OPEN', pass: false };
  if (key.startsWith('PAY-')) return { key, code: 'NOT_FOUND', pass: false };
  return { key, code: 'UNKNOWN_PROJECT', pass: true };
};
const verdictOf = (pr, options = {}) => {
  const { keys, more } = collectKeys(pr);
  return { keys, verdict: verdictFor({ paired: true, results: keys.map(jira), more, commitsComplete: true, ...options }) };
};

const FALSE_KEYS = [
  { title: 'Switch hashing to SHA-256' },
  { branch: 'release-1', title: 'Cut the release' },
  { title: 'Read the export as text', description: 'The file is UTF-8 and the dates are ISO-8601.' },
  { title: 'Patch the XML parser', description: 'Fixes CVE-2024-1234.' },
];

for (const pr of FALSE_KEYS) {
  test(`K1: ${JSON.stringify(pr)} names no work item and is not blocked`, () => {
    const { keys, verdict } = verdictOf(pr);
    assert.ok(keys.length > 0, 'the word is still taken for a key and asked about: Jira decides, not a word list');
    assert.equal(verdict.success, true, `${keys.join(', ')}: ${verdict.message}`);
    // It reads as a pull request without a work item, and names the words so
    // a reader sees why nothing was checked for them.
    assert.equal(verdict.state, 'NO_KEYS');
    assert.match(verdict.message, /^No Jira work item is named/);
    assert.match(verdict.message, new RegExp(`Not work items: ${keys.join(', ')} \\(no such Jira project\\)\\.$`));
    assert.doesNotMatch(verdict.message, /not found in Jira/);
    assert.doesNotMatch(verdict.message, /Blocked|cleared/);
    // A workspace that requires a work item still requires one: the words do
    // not count as naming one.
    const required = verdictOf(pr, { noKeys: 'fail' }).verdict;
    assert.equal(required.success, false);
    assert.match(required.message, /requires one\. Not work items: /);
  });
}

test('a mistyped key of a project that exists still blocks: Jira knows the project, not the work item', () => {
  const { keys, verdict } = verdictOf({ title: 'PAY-99999 Fix the typo' });
  assert.deepEqual(keys, ['PAY-99999']);
  assert.equal(verdict.success, false);
  assert.equal(verdict.state, 'BLOCKED');
  assert.match(verdict.message, /^Blocked by Lessonlock: PAY-99999: not found in Jira, or not readable by Lessonlock\. Details/);
});

test('real keys stay keys, in every source, and a blocked one still blocks', () => {
  assert.deepEqual(collectKeys({ title: 'PAY-48 Add index to orders' }).keys, ['PAY-48']);
  assert.deepEqual(collectKeys({ branch: 'feature/pay-48-index' }).keys, ['PAY-48']);
  assert.deepEqual(collectKeys({ commitMessages: ['PAY-48: migration'] }).keys, ['PAY-48']);
  // Next to a word shaped like a key, the real one still decides, and the
  // word is named as what it is, not as blocked.
  const { verdict } = verdictOf({ title: 'PAY-48 Switch hashing to SHA-256', branch: 'feature/pay-48-index' });
  assert.equal(verdict.success, false);
  assert.equal(verdict.blocked, 1);
  assert.match(verdict.message, /^Blocked by Lessonlock: PAY-48: checks are open\. Not work items: SHA-256 \(no such Jira project\)\. Details/);
});

test('a cleared work item next to such a word is cleared, and the word is not counted as a work item', () => {
  const results = [{ key: 'PAY-48', code: 'CLEARED', pass: true }, { key: 'SHA-256', code: 'UNKNOWN_PROJECT', pass: true }];
  const verdict = verdictFor({ paired: true, results });
  assert.equal(verdict.success, true);
  assert.equal(verdict.state, 'CLEARED');
  assert.equal(verdict.message, 'Every work item is cleared by Lessonlock: PAY-48: cleared. Not work items: SHA-256 (no such Jira project).');
  // More keys than were checked: still not cleared, the words do not help.
  assert.equal(verdictFor({ paired: true, results, more: true }).state, 'INCOMPLETE');
  // Commits not all read: not "no work item" either.
  assert.equal(verdictFor({ paired: true, results: [results[1]], commitsComplete: false }).state, 'INCOMPLETE');
});
