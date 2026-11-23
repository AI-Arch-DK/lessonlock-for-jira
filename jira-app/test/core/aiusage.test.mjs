import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectKeyOf, summarizeAiUsage, USAGE_DAYS, usageSince, usageWindowText } from '../../src/core/aiusage.js';

const NOW = new Date('2026-11-07T18:30:00Z');

const entry = (at, detail) => ({ at, detail });

const ENTRIES = [
  entry('2026-11-07T15:44:00.000Z', { key: 'PAYM-4', client: 'rovo', level: 'SEALED', decision: 'MINIMIZED', code: 'KNOWLEDGE_CHANGED', bytes: 443 }),
  entry('2026-11-07T12:20:00.000Z', { key: 'PAY-5', client: 'mcp', level: 'FILTERED', decision: 'MINIMIZED', bytes: 310 }),
  entry('2026-11-07T12:22:00.000Z', { key: 'PAY-5', client: 'mcp', level: 'SEALED', decision: 'DENIED', bytes: 120 }),
  entry('2026-11-06T09:00:00.000Z', { key: 'PAYM-3', client: 'rovo', purpose: 'postmortem', level: 'FILTERED', decision: 'SENT', bytes: 1800, comments: 3 }),
  entry('2026-11-06T09:01:00.000Z', { key: 'PAYM-3', client: 'rovo', purpose: 'draft', level: 'FILTERED', decision: 'SENT', created: 2, duplicates: 0 }),
  entry('2026-11-06T09:05:00.000Z', { key: 'PAYM-3', client: 'rovo', purpose: 'draft', level: 'FILTERED', decision: 'DENIED', reason: 'NOT_ALLOWED' }),
  entry('2026-11-05T10:00:00.000Z', { key: 'MSD-1', client: 'rovo', level: 'FILTERED', decision: 'SENT', bytes: 900 }),
  entry('2026-11-05T11:00:00.000Z', { key: 'PAY-1', client: 'mcp', decision: 'DENIED', reason: 'CAP' }),
  // Outside the window or unreadable: left out.
  entry('2026-10-01T10:00:00.000Z', { key: 'PAY-1', client: 'rovo', decision: 'SENT', bytes: 5000 }),
  entry(null, { key: 'PAY-1', client: 'rovo', decision: 'SENT', bytes: 5000 }),
];

test('ai usage: the window starts 29 days before today, today included', () => {
  assert.equal(usageSince(NOW), '2026-10-09 00:00:00');
  assert.equal(usageSince(NOW, 1), '2026-11-07 00:00:00');
  assert.equal(USAGE_DAYS, 30);
});

test('ai usage: project keys come from work item keys', () => {
  assert.equal(projectKeyOf('PAY-5'), 'PAY');
  assert.equal(projectKeyOf('MY_PROJ2-48'), 'MY_PROJ2');
  assert.equal(projectKeyOf('pay-5'), null);
  assert.equal(projectKeyOf(undefined), null);
});

test('ai usage: totals, today and the decisions', () => {
  const usage = summarizeAiUsage(ENTRIES, { now: NOW });
  assert.equal(usage.since, '2026-10-09');
  assert.equal(usage.today, '2026-11-07');
  assert.deepEqual(
    { total: usage.total.total, sent: usage.total.sent, minimized: usage.total.minimized, denied: usage.total.denied, bytes: usage.total.bytes },
    { total: 8, sent: 3, minimized: 2, denied: 3, bytes: 443 + 310 + 120 + 1800 + 900 },
  );
  assert.deepEqual(
    { total: usage.todayCount.total, minimized: usage.todayCount.minimized, denied: usage.todayCount.denied, bytes: usage.todayCount.bytes },
    { total: 3, minimized: 2, denied: 1, bytes: 873 },
  );
  assert.equal(usage.truncated, false);
});

test('ai usage: by day newest first, by client, project and purpose by count', () => {
  const usage = summarizeAiUsage(ENTRIES, { now: NOW, truncated: true });
  assert.deepEqual(usage.byDay.map((row) => [row.key, row.total]), [['2026-11-07', 3], ['2026-11-06', 3], ['2026-11-05', 2]]);
  assert.deepEqual(usage.byClient.map((row) => [row.key, row.total]), [['rovo', 5], ['mcp', 3]]);
  assert.deepEqual(usage.byProject.map((row) => [row.key, row.total]), [['PAYM', 4], ['PAY', 3], ['MSD', 1]]);
  assert.deepEqual(usage.byPurpose.map((row) => [row.key, row.total]), [['status', 5], ['draft', 2], ['postmortem', 1]]);
  assert.equal(usage.truncated, true);
});

test('ai usage: denials by reason; a refusal for the privacy level has none', () => {
  const usage = summarizeAiUsage(ENTRIES, { now: NOW });
  assert.deepEqual(usage.denials, [
    { reason: 'CAP', total: 1 },
    { reason: 'NOT_ALLOWED', total: 1 },
    { reason: 'PRIVACY_LEVEL', total: 1 },
  ]);
});

test('ai usage: nothing to count, odd entries do not break it', () => {
  const empty = summarizeAiUsage([], { now: NOW });
  assert.equal(empty.total.total, 0);
  assert.deepEqual(empty.byDay, []);
  assert.deepEqual(empty.denials, []);
  const odd = summarizeAiUsage([entry('2026-11-07T01:00:00.000Z', null), entry('2026-11-07T02:00:00.000Z', { bytes: -5, decision: 7 })], { now: NOW });
  assert.equal(odd.total.total, 2);
  assert.equal(odd.total.bytes, 0);
  assert.deepEqual(odd.byClient.map((row) => row.key), ['unknown']);
  assert.deepEqual(odd.byProject.map((row) => row.key), ['unknown']);
  assert.equal(summarizeAiUsage(undefined, { now: NOW }).total.total, 0);
});

// A rehearsal on a site installed on 2026-11-22 read "since 2026-10-24" on this
// tab. The date is not the installation's: it is the first day of the rolling
// 30-day window (today and the 29 days before). The text must say so, and must
// not read as "the app has been counting since then".
test('ai usage: the window text names a rolling window, not a start of counting', () => {
  const usage = summarizeAiUsage([], { now: new Date('2026-11-22T09:00:00Z') });
  assert.equal(usage.since, '2026-10-24');
  const text = usageWindowText(usage);
  assert.match(text, /last 30 days/);
  assert.match(text, /2026-10-24/);
  assert.match(text, /2026-11-22/);
  assert.doesNotMatch(text, /\bsince\b/);
  assert.match(text, /installation younger than that has nothing before its own first day/);
});

test('ai usage: the setup status counts under the site, a status request without a project stays unknown', () => {
  const usage = summarizeAiUsage([
    entry('2026-11-07T10:00:00.000Z', { client: 'mcp', purpose: 'setup', decision: 'SENT', bytes: 200 }),
    entry('2026-11-07T10:01:00.000Z', { client: 'mcp', purpose: 'setup', decision: 'SENT', bytes: 200 }),
    entry('2026-11-07T10:02:00.000Z', { client: 'mcp', decision: 'MINIMIZED', bytes: 50 }),
    entry('2026-11-07T10:03:00.000Z', { client: 'mcp', purpose: 'draft', decision: 'DENIED', reason: 'NOT_ALLOWED' }),
    entry('2026-11-07T10:04:00.000Z', { key: 'PAY-5', client: 'mcp', decision: 'SENT', bytes: 10 }),
  ], { now: NOW });
  const row = (key) => usage.byProject.find((r) => r.key === key);
  assert.equal(row('site').total, 2);
  assert.equal(row('unknown').total, 2);
  assert.equal(row('PAY').total, 1);
});
