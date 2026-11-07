import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dryRunLine, MAX_DRY_RUN_PULL_REQUESTS, summarizeDryRun } from '../src/core/dryrun.js';

const row = (state, success) => ({ verdict: { state, success } });

test('dry run counts pass, blocked, no-key and unverifiable pull requests', () => {
  const rows = [row('CLEARED', true), row('BLOCKED', false), row('NO_KEYS', true), row('NO_KEYS', false), row('CHANNEL', false), row('NOT_PAIRED', false)];
  assert.deepEqual(summarizeDryRun(rows), { pass: 1, blocked: 1, noKeys: 2, channel: 2 });
  assert.deepEqual(summarizeDryRun([]), { pass: 0, blocked: 0, noKeys: 0, channel: 0 });
});

test('the summary line reads naturally and says when the list was cut', () => {
  assert.equal(dryRunLine({ rows: [], counts: summarizeDryRun([]), more: false }), 'No open pull requests in this repository.');
  const rows = [row('CLEARED', true), row('BLOCKED', false), row('BLOCKED', false)];
  assert.equal(dryRunLine({ rows, counts: summarizeDryRun(rows), more: false }), '3 open pull requests: 1 would pass, 2 would be blocked.');
  assert.equal(dryRunLine({ rows: [row('NO_KEYS', true)], counts: summarizeDryRun([row('NO_KEYS', true)]), more: true }), '1 open pull request: 1 name no work item. Only the 1 most recently updated were checked.');
  assert.ok(MAX_DRY_RUN_PULL_REQUESTS >= 5 && MAX_DRY_RUN_PULL_REQUESTS <= 20);
});
