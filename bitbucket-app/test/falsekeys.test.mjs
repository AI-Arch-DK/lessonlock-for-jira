import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectKeys } from '../src/core/keys.js';
import { verdictFor } from '../src/core/verdict.js';

// Words that look like Jira keys but name no work item (finding K1 of the
// README review, 2026-11-17; the options are in docs/design/companion-key-false-positives.md).
// Jira answers NOT_FOUND for them, and NOT_FOUND blocks, so a pull request about
// SHA-256 is blocked by a work item that does not exist, while the README says
// that a pull request naming no work item passes.

// What the Jira app answers, as its static web trigger outputs say
// (jira-app/manifest.yml): PAY-48 exists and has an open check, anything else
// is not found.
const jira = (key) => (key === 'PAY-48' ? { key, code: 'CHECKS_OPEN', pass: false } : { key, code: 'NOT_FOUND', pass: false });
const verdictOf = (pr) => {
  const { keys, more } = collectKeys(pr);
  return { keys, verdict: verdictFor({ paired: true, results: keys.map(jira), more, commitsComplete: true }) };
};

const FALSE_KEYS = [
  { title: 'Switch hashing to SHA-256' },
  { branch: 'release-1', title: 'Cut the release' },
  { title: 'Read the export as text', description: 'The file is UTF-8 and the dates are ISO-8601.' },
  { title: 'Patch the XML parser', description: 'Fixes CVE-2024-1234.' },
];

for (const pr of FALSE_KEYS) {
  test(`DEFECT K1: ${JSON.stringify(pr)} names no work item and must not be blocked`, {
    todo: 'DEFECT K1: the fix waits for the owner\'s choice (docs/design/companion-key-false-positives.md)',
  }, () => {
    const { keys, verdict } = verdictOf(pr);
    assert.equal(verdict.success, true, `${keys.join(', ')}: ${verdict.message}`);
    assert.doesNotMatch(verdict.message, /not found in Jira/);
  });
}

test('real keys stay keys, in every source, and a blocked one still blocks', () => {
  assert.deepEqual(collectKeys({ title: 'PAY-48 Add index to orders' }).keys, ['PAY-48']);
  assert.deepEqual(collectKeys({ branch: 'feature/pay-48-index' }).keys, ['PAY-48']);
  assert.deepEqual(collectKeys({ commitMessages: ['PAY-48: migration'] }).keys, ['PAY-48']);
  // Next to a word shaped like a key, the real one still decides.
  const { verdict } = verdictOf({ title: 'PAY-48 Switch hashing to SHA-256', branch: 'feature/pay-48-index' });
  assert.equal(verdict.success, false);
  assert.match(verdict.message, /PAY-48: checks are open/);
});
