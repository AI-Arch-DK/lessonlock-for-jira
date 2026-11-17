import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COVERAGE, coverageRows, NOT_SEEN_TITLE, notSeenHint, projectKeyOf, sightingOf, STALE_DAYS } from '../../src/core/sightings.js';

const DAY = 24 * 60 * 60 * 1000;
const at = (base, days) => new Date(base + days * DAY).toISOString();
const NOW = Date.parse('2026-11-20T12:00:00Z');

test('S7: the project key is the prefix of a work item key', () => {
  assert.equal(projectKeyOf('PAY-48'), 'PAY');
  assert.equal(projectKeyOf('A2B_C-1'), 'A2B_C');
  for (const bad of ['pay-48', 'PAY', 'PAY-', '-48', '', null, undefined, 'PAY-48-1']) assert.equal(projectKeyOf(bad), null, String(bad));
});

test('S7: a sighting names the project, the transition and the outcome; the key fills in for an unreadable work item', () => {
  const transition = { from: { id: '1' }, to: { id: '10005' } };
  assert.deepEqual(sightingOf({ issueKey: 'PAY-48', projectId: '10001', projectKey: 'PAY', transition, code: 'CHECKS_OPEN', pass: false }), {
    projectKey: 'PAY', projectId: '10001', fromStatus: '1', toStatus: '10005', code: 'CHECKS_OPEN', pass: false, issueKey: 'PAY-48',
  });
  const unreadable = sightingOf({ issueKey: 'LJC-4', transition, code: 'CHECKS_UNVERIFIABLE', pass: false });
  assert.equal(unreadable.projectKey, 'LJC');
  assert.equal(unreadable.projectId, null);
  assert.equal(sightingOf({ issueKey: 'PAY-48', transition: {}, code: 'CLEARED', pass: true }).fromStatus, '?');
  assert.equal(sightingOf({ issueKey: null, transition, code: 'CLEARED', pass: true }), null, 'no work item, nothing to record');
});

test('S7: three states, and nothing observed is never shown as covered', () => {
  const projects = [{ id: '1', key: 'PAY', name: 'Payments' }, { id: '2', key: 'OPS', name: 'Operations' }, { id: '3', key: 'NEW', name: 'New' }];
  const sightings = [
    { projectKey: 'PAY', fromStatus: '1', toStatus: '10005', firstSeen: at(NOW, -3), lastSeen: at(NOW, -1), count: 4, lastCode: 'CLEARED', lastPass: true, lastIssueKey: 'PAY-48' },
    { projectKey: 'PAY', fromStatus: '3', toStatus: '10005', firstSeen: at(NOW, -2), lastSeen: at(NOW, -2), count: 1, lastCode: 'CHECKS_OPEN', lastPass: false, lastIssueKey: 'PAY-50' },
  ];
  const activity = [
    { projectKey: 'PAY', approvals: 3, attestations: 5, lastAt: at(NOW, -1) },
    { projectKey: 'OPS', approvals: 1, attestations: 2, lastAt: at(NOW, -1) },
  ];
  const rows = coverageRows({ projects, sightings, activity, statusNames: { 1: 'Open', 3: 'In Progress', 10005: 'Done' }, now: NOW });
  assert.deepEqual(rows.map((row) => [row.key, row.state]), [['OPS', COVERAGE.NOT_SEEN], ['PAY', COVERAGE.SEEN], ['NEW', COVERAGE.NONE]], 'warnings first');
  const pay = rows.find((row) => row.key === 'PAY');
  assert.equal(pay.transitions[0].fromName, 'Open', 'the newest transition first');
  assert.equal(pay.transitions[0].toName, 'Done');
  assert.equal(pay.transitions[1].fromName, 'In Progress');
  assert.match(pay.note, /5 runs on 2 transitions/);
  const ops = rows.find((row) => row.key === 'OPS');
  assert.match(ops.note, /1 approval, 2 attestations/);
  assert.match(ops.note, /never run in this project/);
  const fresh = rows.find((row) => row.key === 'NEW');
  assert.match(fresh.note, /Nothing observed yet/);
  assert.equal(fresh.activity, null);
});

test('S7: activity long after the last run of the gate is a warning too', () => {
  const projects = [{ id: '1', key: 'PAY', name: 'Payments' }];
  const sightings = [{ projectKey: 'PAY', fromStatus: '1', toStatus: '10005', lastSeen: at(NOW, -(STALE_DAYS + 2)), count: 2, lastCode: 'CLEARED', lastPass: true }];
  const recent = coverageRows({ projects, sightings, activity: [{ projectKey: 'PAY', approvals: 2, attestations: 0, lastAt: at(NOW, -1) }], now: NOW });
  assert.equal(recent[0].state, COVERAGE.NOT_SEEN);
  assert.match(recent[0].note, new RegExp(`more than ${STALE_DAYS} days after the gate last ran`));
  const withinWindow = coverageRows({ projects, sightings, activity: [{ projectKey: 'PAY', approvals: 2, attestations: 0, lastAt: at(NOW, -(STALE_DAYS + 1)) }], now: NOW });
  assert.equal(withinWindow[0].state, COVERAGE.SEEN, 'approvals a day after the last run are ordinary');
  const unknownStatus = coverageRows({ projects, sightings: [{ projectKey: 'PAY', fromStatus: '?', toStatus: '77', lastSeen: at(NOW, -1), count: 1 }], activity: [], now: NOW });
  assert.equal(unknownStatus[0].transitions[0].fromName, 'unknown status');
  assert.equal(unknownStatus[0].transitions[0].toName, 'status 77', 'an ID the site did not name');
});

test('S7: a project the admin cannot list still gets a row from its sightings', () => {
  const rows = coverageRows({ projects: [], sightings: [{ projectKey: 'HID', projectId: '9', fromStatus: '1', toStatus: '2', lastSeen: at(NOW, -1), count: 1, lastCode: 'NO_LESSONS', lastPass: true }], activity: [], now: NOW });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'HID');
  assert.equal(rows[0].name, null);
  assert.equal(rows[0].state, COVERAGE.SEEN);
});

test('S7: the panel\'s hint is one text, shown and tested: it tells the reader what to do and does not repeat its title', () => {
  const body = notSeenHint();
  assert.match(body, /Rules → Validate details → Lessonlock gate/, 'the path to the rule, or the reader does not know what to do');
  assert.match(body, /advice only/);
  assert.match(body, /admin page shows where the gate has been seen/i);
  assert.equal(body.includes(NOT_SEEN_TITLE), false, 'the title is the panel\'s, the body does not say it again');
  assert.equal(NOT_SEEN_TITLE, 'The gate has not run in this project yet');
});
