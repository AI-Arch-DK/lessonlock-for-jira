import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BYPASS_WINDOW_MS, bypassOf, gateRanAround, invocationWords, OUTCOMES, statusChangeOf, subjectOf, TRIGGER_KEY } from '../../src/core/bypass.js';
import { COVERAGE, coverageRows } from '../../src/core/sightings.js';
import { describeAudit } from '../../src/core/audit.js';

// An avi:jira:updated:issue event as Jira sends it for a transition.
const transitionEvent = (overrides = {}) => ({
  eventType: 'avi:jira:updated:issue',
  selfGenerated: false,
  issue: { id: '10042', key: 'LJC-7', fields: { project: { id: '10001', key: 'LJC' }, status: { id: '10005', name: 'Done', statusCategory: { key: 'done' } } } },
  changelog: {
    id: '12345',
    items: [
      { field: 'resolution', fieldId: 'resolution', from: null, to: '10000', fromString: null, toString: 'Done' },
      { field: 'status', fieldId: 'status', from: '1', to: '10005', fromString: 'Open', toString: 'Done' },
    ],
  },
  ...overrides,
});

test('S8: the status change is read from the changelog, with the IDs the gate keys sightings by', () => {
  assert.deepEqual(statusChangeOf(transitionEvent()), { from: '1', to: '10005', fromName: 'Open', toName: 'Done', toCategory: 'done' });
  assert.equal(statusChangeOf(transitionEvent({ changelog: { items: [{ field: 'summary', from: null, to: null }] } })), null, 'an edit without a status change');
  assert.equal(statusChangeOf(transitionEvent({ changelog: undefined })), null, 'no changelog at all');
  assert.equal(statusChangeOf(transitionEvent({ changelog: { items: [{ field: 'status', from: null, to: '3' }] } })), null, 'half a change is no change');
  assert.equal(statusChangeOf(null), null);
  assert.equal(statusChangeOf(transitionEvent({ changelog: { items: [{ fieldId: 'status', from: 3, to: 4 }] } })).from, '3', 'numbers become strings, fieldId counts too');
});

test('S8: the subject is the work item and its project, with the key as the fallback for the project', () => {
  assert.deepEqual(subjectOf(transitionEvent()), { id: '10042', key: 'LJC-7', projectId: '10001', projectKey: 'LJC' });
  const bare = subjectOf({ issue: { id: 7, key: 'PAY-48' } });
  assert.deepEqual(bare, { id: '7', key: 'PAY-48', projectId: null, projectKey: 'PAY' });
  assert.deepEqual(subjectOf({}), { id: null, key: null, projectId: null, projectKey: null });
});

test('S8: the gate counts as run when a sighting on the transition lies within the window, either side', () => {
  const now = Date.parse('2026-11-10T12:00:00Z');
  assert.equal(gateRanAround(new Date(now - 2000).toISOString(), now), true, 'the validator ran two seconds before the event');
  assert.equal(gateRanAround(new Date(now + 20000).toISOString(), now), true, 'a database clock ahead of the function clock');
  assert.equal(gateRanAround(new Date(now - BYPASS_WINDOW_MS).toISOString(), now), true, 'the edge is inside');
  assert.equal(gateRanAround(new Date(now - BYPASS_WINDOW_MS - 1).toISOString(), now), false, 'an older run says nothing about this change');
  assert.equal(gateRanAround(null, now), false, 'never ran');
  assert.equal(gateRanAround('not a date', now), false);
  assert.equal(BYPASS_WINDOW_MS, 60 * 1000);
});

test('S8: a bypass row names the project, the transition and the work item, never a person', () => {
  const row = bypassOf({ subject: subjectOf(transitionEvent()), change: statusChangeOf(transitionEvent()) });
  assert.deepEqual(row, { projectKey: 'LJC', projectId: '10001', fromStatus: '1', toStatus: '10005', issueKey: 'LJC-7' });
  assert.equal(Object.keys(row).some((key) => /account|actor|user/i.test(key)), false);
  assert.equal(bypassOf({ subject: subjectOf({}), change: statusChangeOf(transitionEvent()) }), null, 'no project, nothing to record');
  assert.equal(bypassOf({ subject: subjectOf(transitionEvent()), change: null }), null);
});

test('S8: the audit log words the switch', () => {
  const line = (value) => describeAudit({ action: 'SETTING_CHANGED', detail: { setting: 'detectBypasses', value } }).detail;
  assert.match(line(true), /^Detector of transitions that bypass the gate on/);
  assert.match(line(false), /^Detector of transitions that bypass the gate off/);
});

test('S8: the measurement is worded for the admin page and the trigger key matches the manifest', () => {
  assert.equal(TRIGGER_KEY, 'lessonlock-issue-updated');
  assert.match(invocationWords({ today: 1, month: 14 }), /^1 status change received today, 14 this month \(UTC\)/);
  assert.match(invocationWords({ today: 0, month: 0 }), /^0 status changes received today, 0 this month/);
  assert.match(invocationWords({}), /0 status changes received today, 0 this month/);
  assert.deepEqual(Object.values(OUTCOMES).sort(), ['bypassed', 'category-absent', 'counted', 'gate-seen', 'item-unreadable', 'no-lessons', 'no-status-change', 'not-closing']);
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-20T12:00:00Z');
const at = (days) => new Date(NOW + days * DAY).toISOString();

test('S8: a bypass the gate has not run on since makes the project Bypassed, sorted first', () => {
  const projects = [{ id: '1', key: 'PAY', name: 'Payments' }, { id: '2', key: 'LJC', name: 'Service' }, { id: '3', key: 'OPS', name: 'Operations' }];
  const sightings = [{ projectKey: 'PAY', fromStatus: '1', toStatus: '10005', lastSeen: at(-1), count: 4, lastCode: 'CLEARED', lastPass: true, lastIssueKey: 'PAY-48' }];
  const activity = [{ projectKey: 'OPS', approvals: 1, attestations: 0, lastAt: at(-1) }];
  const bypasses = [{ projectKey: 'LJC', projectId: '2', fromStatus: '1', toStatus: '3', firstSeen: at(-2), lastSeen: at(-1), count: 2, lastIssueKey: 'LJC-7' }];
  const rows = coverageRows({ projects, sightings, activity, bypasses, statusNames: { 1: 'Open', 3: 'In Progress', 10005: 'Done' }, now: NOW });
  assert.deepEqual(rows.map((row) => [row.key, row.state]), [['LJC', COVERAGE.BYPASSED], ['OPS', COVERAGE.NOT_SEEN], ['PAY', COVERAGE.SEEN]], 'failures first, then warnings');
  const ljc = rows[0];
  assert.equal(ljc.bypasses.length, 1);
  assert.equal(ljc.bypasses[0].fromName, 'Open');
  assert.equal(ljc.bypasses[0].toName, 'In Progress');
  assert.equal(ljc.bypasses[0].open, true);
  assert.match(ljc.note, /2 status changes of work items that lessons apply to went through without the gate/);
  assert.match(ljc.note, /LJC-7, Open → In Progress/);
  assert.match(ljc.note, /Add the Lessonlock gate to that transition/);
  assert.deepEqual(rows[2].bypasses, [], 'a project without bypasses has an empty list, not undefined');
});

test('S8: a run of the gate on the transition after the last bypass closes it; the row is Gate seen again', () => {
  const projects = [{ id: '2', key: 'LJC', name: 'Service' }];
  const bypasses = [{ projectKey: 'LJC', fromStatus: '1', toStatus: '3', lastSeen: at(-3), count: 1, lastIssueKey: 'LJC-7' }];
  const later = [{ projectKey: 'LJC', fromStatus: '1', toStatus: '3', lastSeen: at(-1), count: 1, lastCode: 'CHECKS_OPEN', lastPass: false, lastIssueKey: 'LJC-8' }];
  const closed = coverageRows({ projects, sightings: later, activity: [], bypasses, now: NOW });
  assert.equal(closed[0].state, COVERAGE.SEEN);
  assert.equal(closed[0].bypasses[0].open, false, 'listed as history');
  const other = [{ projectKey: 'LJC', fromStatus: '3', toStatus: '10005', lastSeen: at(-1), count: 1, lastCode: 'CLEARED', lastPass: true }];
  const stillOpen = coverageRows({ projects, sightings: other, activity: [], bypasses, now: NOW });
  assert.equal(stillOpen[0].state, COVERAGE.BYPASSED, 'the gate on another transition does not cover this one');
  const earlier = [{ projectKey: 'LJC', fromStatus: '1', toStatus: '3', lastSeen: at(-5), count: 1, lastCode: 'CLEARED', lastPass: true }];
  assert.equal(coverageRows({ projects, sightings: earlier, activity: [], bypasses, now: NOW })[0].state, COVERAGE.BYPASSED, 'a run before the bypass means the gate was lost since');
});

test('S8: a project the admin cannot list still gets a row from its bypasses', () => {
  const rows = coverageRows({ projects: [], sightings: [], activity: [], bypasses: [{ projectKey: 'HID', projectId: '9', fromStatus: '1', toStatus: '2', lastSeen: at(-1), count: 1 }], now: NOW });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'HID');
  assert.equal(rows[0].state, COVERAGE.BYPASSED);
  assert.match(rows[0].note, /a work item, status 1 → status 2/);
});
