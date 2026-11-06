import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACCOUNT_COLUMNS, BATCH, batches, CYCLE_MS, dueForReport, sortAnswers } from '../../src/core/personal.js';

const NOW = Date.parse('2026-11-20T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const iso = (time) => new Date(time).toISOString();

test('every account ID column in the schema is erased and reported', () => {
  // Account ID columns are VARCHAR(128) by convention. Tables that the job
  // itself owns, or that a later migration drops, are not records to erase.
  const schema = readFileSync(new URL('../../src/store/schema.js', import.meta.url), 'utf8');
  const notRecords = new Set(['spike_attestations', 'personal_data_reports']);
  const found = [];
  for (const [, table, body] of schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\)`/g)) {
    if (notRecords.has(table)) continue;
    for (const [, column] of body.matchAll(/^\s+(\w+) VARCHAR\(128\)/gm)) found.push(`${table}.${column}`);
  }
  const listed = ACCOUNT_COLUMNS.map(({ table, column }) => `${table}.${column}`);
  assert.deepEqual([...found].sort(), [...listed].sort());
  // Each one must be nullable, or erasing it would fail.
  for (const [, table, body] of schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\)`/g)) {
    if (notRecords.has(table)) continue;
    assert.doesNotMatch(body, /VARCHAR\(128\) NOT NULL/, `${table} has a NOT NULL account ID column`);
  }
});

test('new accounts are due, with the oldest time as their age', () => {
  const due = dueForReport({ accounts: [{ accountId: 'a1', firstAt: '2026-11-01T08:00:00.000Z' }], reports: [], now: NOW });
  assert.deepEqual(due, [{ accountId: 'a1', updatedAt: '2026-11-01T08:00:00.000Z' }]);
});

test('an account is reported again only after a full cycle', () => {
  const accounts = [{ accountId: 'a1', firstAt: iso(NOW - 30 * DAY) }, { accountId: 'a2', firstAt: iso(NOW - 30 * DAY) }];
  const reports = [
    { accountId: 'a1', reportedAt: iso(NOW - CYCLE_MS + 60000), refreshedAt: null },
    { accountId: 'a2', reportedAt: iso(NOW - CYCLE_MS), refreshedAt: iso(NOW - 10 * DAY) },
  ];
  const due = dueForReport({ accounts, reports, now: NOW });
  assert.deepEqual(due, [{ accountId: 'a2', updatedAt: iso(NOW - 10 * DAY) }], 'a1 waits; a2 sends the time of its last refresh');
});

test('never reports unknown or empty IDs; a missing time counts as now', () => {
  const due = dueForReport({
    accounts: [{ accountId: 'unknown', firstAt: null }, { accountId: '', firstAt: null }, { accountId: null }, { accountId: 'a3', firstAt: null }],
    reports: [],
    now: NOW,
  });
  assert.deepEqual(due, [{ accountId: 'a3', updatedAt: iso(NOW) }]);
});

test('answers: closed wins over updated, strangers are ignored, the rest is kept', () => {
  const batch = [{ accountId: 'a1' }, { accountId: 'a2' }, { accountId: 'a3' }];
  const answers = [
    { accountId: 'a1', status: 'closed' },
    { accountId: 'a1', status: 'updated' },
    { accountId: 'a2', status: 'updated' },
    { accountId: 'x9', status: 'closed' },
  ];
  assert.deepEqual(sortAnswers(answers, batch), { closed: ['a1'], updated: ['a2'], kept: ['a2', 'a3'] });
  assert.deepEqual(sortAnswers([], batch), { closed: [], updated: [], kept: ['a1', 'a2', 'a3'] });
});

test('batches of at most 90', () => {
  const list = Array.from({ length: 181 }, (_, index) => index);
  assert.deepEqual(batches(list).map((batch) => batch.length), [BATCH, BATCH, 1]);
  assert.deepEqual(batches([]), []);
});
