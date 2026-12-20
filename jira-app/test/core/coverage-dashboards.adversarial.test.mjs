import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { BYPASS_WINDOW_MS, bypassOf, GATE_RUN_KEEP_HOURS, gateJudged, gateRanAround, gateRanOn, invocationWords, OUTCOMES, statusChangeOf, subjectOf, TRIGGER_KEY } from '../../src/core/bypass.js';
import { COVERAGE, coverageRows, projectKeyOf, sightingOf, STALE_DAYS as COVERAGE_STALE_DAYS } from '../../src/core/sightings.js';
import { approvalState, CLEARANCE_READ_LIMIT, lessonMap, overrideState, sinceOf, STALE_DAYS, staleDefinition } from '../../src/core/lessonmap.js';
import { standingOverride } from '../../src/core/override.js';
import { utcDay } from '../../src/core/aicontrols.js';

// Adversarial tests of the counting and classification behind the admin
// page's coverage and lesson-map views (decisions S7 and S8, the lesson map of
// 2026-11-17). Everything is deterministic: fixed clocks, in-memory rows, no
// network. The defects the first version of this file found are fixed, and their tests
// now pass without a `todo`.

const SECOND = 1000;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-20T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
};

// Runs fn with the process time zone set, restoring it afterwards.
const inTimeZone = (zone, fn) => {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
};
const ZONES = ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Asia/Kolkata'];

// ---------------------------------------------------------------------------
// Where the gate has been seen (S7): the four states and their boundaries
// ---------------------------------------------------------------------------

const PAY = [{ id: '1', key: 'PAY', name: 'Payments' }];
const sighting = (lastSeen, extra = {}) => ({ projectKey: 'PAY', fromStatus: '1', toStatus: '10005', firstSeen: lastSeen, lastSeen, count: 1, lastCode: 'CLEARED', lastPass: true, lastIssueKey: 'PAY-1', ...extra });
const activityAt = (lastAt, extra = {}) => ({ projectKey: 'PAY', approvals: 1, attestations: 0, lastAt, ...extra });
const stateOf = (input) => coverageRows({ projects: PAY, now: NOW, ...input })[0].state;

test('S7: activity exactly seven days after the last run of the gate is still Gate seen, one second more is Gate not seen', () => {
  const seen = NOW - 20 * DAY;
  const week = COVERAGE_STALE_DAYS * DAY;
  assert.equal(COVERAGE_STALE_DAYS, 7, 'the README and decision S7 say seven days');
  assert.equal(stateOf({ sightings: [sighting(iso(seen))], activity: [activityAt(iso(seen + week - SECOND))] }), COVERAGE.SEEN, '7 days minus one second');
  assert.equal(stateOf({ sightings: [sighting(iso(seen))], activity: [activityAt(iso(seen + week))] }), COVERAGE.SEEN, 'exactly 7 days is not "more than 7 days"');
  assert.equal(stateOf({ sightings: [sighting(iso(seen))], activity: [activityAt(iso(seen + week + SECOND))] }), COVERAGE.NOT_SEEN, '7 days plus one second');
  assert.equal(stateOf({ sightings: [sighting(iso(seen))], activity: [activityAt(iso(seen + week + 1))] }), COVERAGE.NOT_SEEN, 'plus one millisecond');
});

test('S7: the staleness is measured between the last run and the last activity, not against the clock', () => {
  const seen = iso(NOW - 400 * DAY);
  assert.equal(stateOf({ sightings: [sighting(seen)], activity: [] }), COVERAGE.SEEN, 'a gate seen long ago and no activity since: nothing is being approved unchecked');
  assert.equal(stateOf({ sightings: [sighting(seen)], activity: [activityAt(iso(NOW - 399 * DAY))] }), COVERAGE.SEEN, 'activity the next day is an ordinary approval');
  const later = coverageRows({ projects: PAY, sightings: [sighting(seen)], activity: [activityAt(iso(NOW - 399 * DAY))], now: NOW + 1000 * DAY });
  assert.equal(later[0].state, COVERAGE.SEEN, 'the injected clock does not enter the state');
});

test('S7: activity in a project with no sighting is Gate not seen at day 0 already, however recent', () => {
  assert.equal(stateOf({ sightings: [], activity: [activityAt(iso(NOW))] }), COVERAGE.NOT_SEEN);
  assert.equal(stateOf({ sightings: [], activity: [activityAt(null)] }), COVERAGE.NOT_SEEN, 'the activity date is unknown, the approval still happened');
  assert.equal(stateOf({ sightings: [], activity: [activityAt('not a date')] }), COVERAGE.NOT_SEEN);
  assert.equal(stateOf({ sightings: [], activity: [activityAt(iso(NOW), { approvals: 0, attestations: 1 })] }), COVERAGE.NOT_SEEN, 'an attestation alone counts');
  assert.equal(stateOf({ sightings: [], activity: [activityAt(iso(NOW), { approvals: 0, attestations: 0 })] }), COVERAGE.NONE, 'a row with nothing counted is not use');
  assert.equal(stateOf({ sightings: [], activity: [] }), COVERAGE.NONE, 'nothing at all is Not observed yet, never covered');
});

test('S7: a sighting older than the activity by less than a week, or newer than it, keeps the project Gate seen', () => {
  assert.equal(stateOf({ sightings: [sighting(iso(NOW - 3 * DAY))], activity: [activityAt(iso(NOW - 1))] }), COVERAGE.SEEN, 'three days');
  assert.equal(stateOf({ sightings: [sighting(iso(NOW))], activity: [activityAt(iso(NOW - 30 * DAY))] }), COVERAGE.SEEN, 'the gate ran after the last approval');
  assert.equal(stateOf({ sightings: [sighting(iso(NOW + DAY))], activity: [activityAt(iso(NOW))] }), COVERAGE.SEEN, 'a database clock ahead of ours');
});

test('S7: an unreadable activity date or an unreadable sighting date cannot raise the warning, and is not dressed up as covered by the note', () => {
  const rows = coverageRows({ projects: PAY, sightings: [sighting('garbage')], activity: [activityAt(iso(NOW))], now: NOW });
  assert.equal(rows[0].state, COVERAGE.SEEN, 'a transition was recorded: the gate ran');
  assert.match(rows[0].note, /garbage/, 'the note shows the raw value it was given instead of inventing a date');
  assert.equal(rows[0].lastSeen, 'garbage');
});

test('S7: the newest transition decides the last run, whatever order the rows arrive in', () => {
  const rows = coverageRows({
    projects: PAY,
    sightings: [sighting(iso(NOW - 30 * DAY), { toStatus: '3' }), sighting(iso(NOW - 2 * DAY)), sighting(iso(NOW - 20 * DAY), { toStatus: '4' })],
    activity: [activityAt(iso(NOW - 1 * DAY))],
    now: NOW,
  });
  assert.equal(rows[0].lastSeen, iso(NOW - 2 * DAY));
  assert.equal(rows[0].state, COVERAGE.SEEN);
  assert.deepEqual(rows[0].transitions.map((transition) => transition.to), ['10005', '4', '3']);
});

test('S7: Bypassed outranks Gate not seen outranks Gate seen outranks Not observed yet, and equal states sort by key', () => {
  const projects = ['ZED', 'BEE', 'AAA', 'MID', 'NEW'].map((key, index) => ({ id: String(index), key, name: key }));
  const rows = coverageRows({
    projects,
    sightings: [
      { ...sighting(iso(NOW - DAY)), projectKey: 'ZED' },
      { ...sighting(iso(NOW - DAY)), projectKey: 'AAA' },
    ],
    activity: [{ projectKey: 'MID', approvals: 2, attestations: 0, lastAt: iso(NOW) }, { projectKey: 'ZED', approvals: 1, attestations: 0, lastAt: iso(NOW) }],
    bypasses: [{ projectKey: 'BEE', fromStatus: '1', toStatus: '2', lastSeen: iso(NOW - DAY), count: 1 }, { projectKey: 'ZED', fromStatus: '1', toStatus: '3', lastSeen: iso(NOW - DAY), count: 1 }],
    now: NOW,
  });
  assert.deepEqual(rows.map((row) => [row.key, row.state]), [
    ['BEE', COVERAGE.BYPASSED],
    ['ZED', COVERAGE.BYPASSED],
    ['MID', COVERAGE.NOT_SEEN],
    ['AAA', COVERAGE.SEEN],
    ['NEW', COVERAGE.NONE],
  ]);
});

test('S7: an open bypass wins over a stale-activity warning in the same project, and its note names the cause', () => {
  const rows = coverageRows({
    projects: PAY,
    sightings: [sighting(iso(NOW - 30 * DAY))],
    activity: [activityAt(iso(NOW))],
    bypasses: [{ projectKey: 'PAY', fromStatus: '3', toStatus: '4', lastSeen: iso(NOW - DAY), count: 3, lastIssueKey: 'PAY-9' }],
    now: NOW,
  });
  assert.equal(rows[0].state, COVERAGE.BYPASSED);
  assert.match(rows[0].note, /3 status changes/);
  assert.match(rows[0].note, /PAY-9/);
});

test('S7: the note counts with the right number words at 0, 1 and 2', () => {
  const note = (approvals, attestations) => coverageRows({ projects: PAY, sightings: [], activity: [activityAt(iso(NOW), { approvals, attestations })], now: NOW })[0].note;
  assert.match(note(1, 0), /1 approval, 0 attestations/);
  assert.match(note(0, 1), /0 approvals, 1 attestation\)/);
  assert.match(note(2, 2), /2 approvals, 2 attestations/);
  const runs = (count, transitions) => coverageRows({ projects: PAY, sightings: Array.from({ length: transitions }, (_, index) => sighting(iso(NOW - DAY), { toStatus: String(index), count })), activity: [], now: NOW })[0].note;
  assert.match(runs(2, 1), /\(2 runs on 1 transition\)/);
  assert.match(runs(1, 2), /\(2 runs on 2 transitions\)/);
});

test('S7: a project whose gate ran once reads "1 run", not "1 runs"', () => {
  const note = coverageRows({ projects: PAY, sightings: [sighting(iso(NOW - DAY), { count: 1 })], activity: [], now: NOW })[0].note;
  assert.doesNotMatch(note, /\b1 runs\b/);
});

test('S7: coverage rows come out the same under every time zone, and do not touch their input', () => {
  const input = {
    projects: PAY,
    sightings: [sighting(iso(NOW - 8 * DAY))],
    activity: [activityAt(iso(NOW - 3600 * SECOND))],
    bypasses: [{ projectKey: 'PAY', fromStatus: '3', toStatus: '4', lastSeen: iso(NOW - 2 * DAY), count: 1, lastIssueKey: 'PAY-2' }],
    statusNames: { 1: 'Open' },
    now: NOW,
  };
  deepFreeze(input);
  const outputs = ZONES.map((zone) => inTimeZone(zone, () => JSON.stringify(coverageRows(input))));
  for (const output of outputs) assert.equal(output, outputs[0]);
});

test('S7: the 7-day verdict at the boundary does not move with the time zone of the server', () => {
  const seen = NOW - 20 * DAY;
  for (const zone of ZONES) {
    inTimeZone(zone, () => {
      assert.equal(stateOf({ sightings: [sighting(iso(seen))], activity: [activityAt(iso(seen + 7 * DAY))] }), COVERAGE.SEEN, zone);
      assert.equal(stateOf({ sightings: [sighting(iso(seen))], activity: [activityAt(iso(seen + 7 * DAY + SECOND))] }), COVERAGE.NOT_SEEN, zone);
    });
  }
});

test('S7: nothing a person is identified by can reach a coverage row, even when the rows carry such fields', () => {
  const personal = { accountId: 'acct-1234567890', actor: 'acct-1234567890', userId: 'acct-1234567890', reviewer: 'acct-1234567890', displayName: 'Ada Example' };
  const rows = coverageRows({
    projects: [{ ...PAY[0], ...personal }],
    sightings: [{ ...sighting(iso(NOW - DAY)), ...personal }],
    activity: [{ ...activityAt(iso(NOW)), ...personal }],
    bypasses: [{ projectKey: 'PAY', fromStatus: '3', toStatus: '4', lastSeen: iso(NOW - 2 * DAY), count: 1, ...personal }],
    now: NOW,
  });
  assert.doesNotMatch(JSON.stringify(rows), /acct-1234567890|Ada Example|accountId|actor|userId|reviewer|displayName/);
});

test('S7: a project key is read from a work item key only in the shape Jira keys have, and a sighting never keeps more than its columns hold', () => {
  assert.equal(projectKeyOf(' PAY-48 '), 'PAY', 'trimmed');
  assert.equal(projectKeyOf('PAY-0'), 'PAY');
  assert.equal(projectKeyOf('PAY-٤٨'), null, 'only ASCII digits');
  assert.equal(projectKeyOf({ toString: () => 'PAY-1' }), 'PAY', 'a string-like value is read as its string');
  const long = sightingOf({ issueKey: `${'A'.repeat(80)}-1`, projectKey: 'B'.repeat(80), transition: { from: { id: '9'.repeat(40) }, to: { id: 2 } }, code: 'X'.repeat(50), pass: 1 });
  assert.equal(long.projectKey.length, 64);
  assert.equal(long.fromStatus.length, 32, 'the status column is 32 characters wide');
  assert.equal(long.toStatus, '2');
  assert.equal(long.code.length, 32);
  assert.equal(long.pass, true);
  assert.equal(long.issueKey.length, 64);
  assert.equal(sightingOf({ issueKey: 'PAY-1', transition: { from: { id: 0 }, to: '0' }, code: undefined, pass: false }).fromStatus, '0', 'status id 0 is an id, not "unknown"');
  assert.equal(sightingOf({ issueKey: 'PAY-1', transition: { from: { id: '' }, to: null }, code: 'C', pass: true }).fromStatus, '?');
});

test('S7: a sighting for a status object that has no id is "unknown", not the text of the object', () => {
  const row = sightingOf({ issueKey: 'PAY-1', transition: { from: { name: 'Open' }, to: { id: '2' } }, code: 'CLEARED', pass: true });
  assert.equal(row.fromStatus, '?');
});

// ---------------------------------------------------------------------------
// The detector of transitions that bypass the gate (S8): window and closure
// ---------------------------------------------------------------------------

test('S8: the window is closed on both ends: exactly 60 s is inside, 60 s and one millisecond is outside, either side', () => {
  const now = Date.parse('2026-11-10T12:00:00.000Z');
  for (const sign of [-1, 1]) {
    assert.equal(gateRanAround(iso(now + sign * (BYPASS_WINDOW_MS - 1)), now), true, `${sign} 59.999 s`);
    assert.equal(gateRanAround(iso(now + sign * BYPASS_WINDOW_MS), now), true, `${sign} 60 s`);
    assert.equal(gateRanAround(iso(now + sign * (BYPASS_WINDOW_MS + 1)), now), false, `${sign} 60.001 s`);
  }
  assert.equal(gateRanAround(iso(now), now), true, 'the same instant');
  assert.equal(gateRanAround(iso(now - 1), now, 0), false, 'a window of zero keeps only the same instant');
  assert.equal(gateRanAround(iso(now), now, 0), true);
});

test('S8: a missing, empty or unreadable last-run date means the gate did not run', () => {
  const now = NOW;
  for (const lastSeen of [null, undefined, '', 'yesterday', '0000-00-00 00:00:00', {}]) {
    assert.equal(gateRanAround(lastSeen, now), false, String(lastSeen));
  }
});

test('S8: the window judgement is the same in every time zone', () => {
  for (const zone of ZONES) {
    inTimeZone(zone, () => {
      assert.equal(gateRanAround('2026-11-10T11:59:00.000Z', Date.parse('2026-11-10T12:00:00.000Z')), true, zone);
      assert.equal(gateRanAround('2026-11-10T11:58:59.999Z', Date.parse('2026-11-10T12:00:00.000Z')), false, zone);
    });
  }
});

test('S8: a run of the gate on the same transition in another project does not close a bypass, and neither does a run on another transition', () => {
  const projects = [{ id: '2', key: 'LJC', name: 'Service' }, { id: '3', key: 'OPS', name: 'Operations' }];
  const bypasses = [{ projectKey: 'LJC', fromStatus: '1', toStatus: '3', lastSeen: iso(NOW - 3 * DAY), count: 1, lastIssueKey: 'LJC-7' }];
  const otherProject = [{ projectKey: 'OPS', fromStatus: '1', toStatus: '3', lastSeen: iso(NOW - DAY), count: 1, lastCode: 'CLEARED', lastPass: true }];
  const rows = coverageRows({ projects, sightings: otherProject, activity: [], bypasses, now: NOW });
  assert.equal(rows.find((row) => row.key === 'LJC').state, COVERAGE.BYPASSED);
  assert.equal(rows.find((row) => row.key === 'OPS').state, COVERAGE.SEEN);
  const reversed = [{ projectKey: 'LJC', fromStatus: '3', toStatus: '1', lastSeen: iso(NOW - DAY), count: 1, lastCode: 'CLEARED', lastPass: true }];
  assert.equal(coverageRows({ projects, sightings: reversed, activity: [], bypasses, now: NOW })[0].state, COVERAGE.BYPASSED, 'the transition back is another transition');
});

test('S8: a run of the gate at the very instant of the last bypass does not close it; one millisecond later does', () => {
  const bypasses = [{ projectKey: 'PAY', fromStatus: '1', toStatus: '10005', lastSeen: iso(NOW - DAY), count: 1 }];
  assert.equal(stateOf({ sightings: [sighting(iso(NOW - DAY))], bypasses }), COVERAGE.BYPASSED);
  assert.equal(stateOf({ sightings: [sighting(iso(NOW - DAY + 1))], bypasses }), COVERAGE.SEEN);
  assert.equal(stateOf({ sightings: [sighting(iso(NOW - DAY - 1))], bypasses }), COVERAGE.BYPASSED);
});

test('S8: two transitions bypassed in one minute are two entries, each closed only by its own gate run', () => {
  const bypasses = [
    { projectKey: 'PAY', fromStatus: '1', toStatus: '3', lastSeen: iso(NOW - 3 * DAY), count: 1, lastIssueKey: 'PAY-1' },
    { projectKey: 'PAY', fromStatus: '3', toStatus: '4', lastSeen: iso(NOW - 3 * DAY + 20 * SECOND), count: 1, lastIssueKey: 'PAY-2' },
  ];
  const one = coverageRows({ projects: PAY, sightings: [sighting(iso(NOW - DAY), { fromStatus: '1', toStatus: '3' })], activity: [], bypasses, now: NOW })[0];
  assert.equal(one.state, COVERAGE.BYPASSED);
  assert.deepEqual(one.bypasses.map((bypass) => [bypass.from, bypass.to, bypass.open]), [['3', '4', true], ['1', '3', false]], 'newest first, one closed one open');
  assert.match(one.note, /1 status change of work items/, 'only the open one is counted');
  assert.match(one.note, /that transition/);
  const both = coverageRows({ projects: PAY, sightings: [sighting(iso(NOW - DAY), { fromStatus: '1', toStatus: '3' }), sighting(iso(NOW - DAY), { fromStatus: '3', toStatus: '4' })], activity: [], bypasses, now: NOW })[0];
  assert.equal(both.state, COVERAGE.SEEN);
  assert.deepEqual(both.bypasses.map((bypass) => bypass.open), [false, false]);
  const none = coverageRows({ projects: PAY, sightings: [], activity: [], bypasses, now: NOW })[0];
  assert.match(none.note, /2 status changes/);
  assert.match(none.note, /those transitions/);
});

test('S8: a bypass with no count or an unreadable date still yields a row and a readable note', () => {
  const rows = coverageRows({ projects: PAY, sightings: [], activity: [], bypasses: [{ projectKey: 'PAY', fromStatus: '1', toStatus: '2', lastSeen: null, count: undefined }], now: NOW });
  assert.equal(rows[0].state, COVERAGE.BYPASSED);
  assert.doesNotMatch(rows[0].note, /NaN|undefined|null/);
});

test('S8: a bypass whose count cannot be read never shows "NaN status changes" on the page', () => {
  const rows = coverageRows({ projects: PAY, sightings: [], activity: [], bypasses: [{ projectKey: 'PAY', fromStatus: '1', toStatus: '2', lastSeen: iso(NOW), count: 'many' }], now: NOW });
  assert.doesNotMatch(rows[0].note, /NaN/);
});

test('S8: the status change is the status item of the changelog, whatever comes first, and half a change is none', () => {
  const event = (items) => ({ changelog: { items } });
  assert.deepEqual(statusChangeOf(event([{ field: 'status', from: '0', to: '10', fromString: null, toString: null }])), { from: '0', to: '10', fromName: null, toName: null, toCategory: null }, 'status id 0');
  assert.equal(statusChangeOf(event([{ field: 'status', from: '', to: '3' }])), null);
  assert.equal(statusChangeOf(event([{ field: 'status', from: '1', to: undefined }])), null);
  assert.equal(statusChangeOf(event([null, undefined, 7, { field: 'status', from: '1', to: '2' }])).to, '2', 'junk items are skipped');
  assert.equal(statusChangeOf(event('status')), null, 'items that are not a list');
  assert.equal(statusChangeOf({ changelog: { items: { field: 'status' } } }), null);
  assert.equal(statusChangeOf(event([{ field: 'Status', from: '1', to: '2' }])), null, 'a field called Status is not the system field');
  assert.equal(statusChangeOf(event([{ field: 'status', from: '1', to: '2' }, { field: 'status', from: '2', to: '3' }])).to, '2', 'the first status item wins');
  assert.equal(statusChangeOf(event([{ field: 'status', from: '1', to: '2', fromString: 'x'.repeat(400) }])).fromName.length, 255);
});

test('S8: a status item that carries no toString reads with no name, not with the text of Object.prototype.toString', () => {
  const change = statusChangeOf({ changelog: { items: [{ field: 'status', from: '1', to: '2' }] } });
  assert.equal(change.toName, null);
});

test('S8: a custom field that happens to be called status is not a status change', () => {
  const change = statusChangeOf({ changelog: { items: [{ field: 'status', fieldId: 'customfield_10100', fieldtype: 'custom', from: 'a', to: 'b' }] } });
  assert.equal(change, null);
});

test('S8: the subject and the bypass row never carry an account, whatever the event carries', () => {
  const event = {
    atlassianId: 'acct-1234567890',
    user: { accountId: 'acct-1234567890', displayName: 'Ada Example' },
    associatedUsers: [{ accountId: 'acct-1234567890' }],
    issue: { id: '10042', key: 'LJC-7', fields: { project: { id: '10001', key: 'LJC' }, assignee: { accountId: 'acct-1234567890' }, creator: { accountId: 'acct-1234567890' } } },
    changelog: { items: [{ field: 'assignee', to: 'acct-1234567890' }, { field: 'status', from: '1', to: '3', fromString: 'Open', toString: 'In Progress' }] },
  };
  const row = bypassOf({ subject: subjectOf(event), change: statusChangeOf(event) });
  assert.deepEqual(row, { projectKey: 'LJC', projectId: '10001', fromStatus: '1', toStatus: '3', issueKey: 'LJC-7' });
  assert.doesNotMatch(JSON.stringify([subjectOf(event), statusChangeOf(event), row]), /acct-1234567890|Ada Example/);
});

test('S8: the measurement says status change in the singular only for exactly one, and names UTC', () => {
  assert.match(invocationWords({ today: 0, month: 1 }), /^0 status changes received today, 1 this month \(UTC\)/);
  assert.match(invocationWords({ today: 1, month: 1 }), /^1 status change received today/);
  assert.match(invocationWords({ today: 2, month: 2000 }), /^2 status changes received today, 2000 this month \(UTC\)/);
  assert.match(invocationWords({}), /^0 status changes received today, 0 this month/);
});

// ---------------------------------------------------------------------------
// The invocation counter per UTC day and month, the sightings and the detector
// itself, run against the real store modules over an in-memory database
// ---------------------------------------------------------------------------

const hooks = `
const stub = (source) => 'data:text/javascript,' + encodeURIComponent(source);
export async function resolve(specifier, context, next) {
  const parent = context.parentURL ?? '';
  if (specifier === '@forge/sql') return { url: stub('export const sql = globalThis.__fakeSql;'), shortCircuit: true };
  if (parent.endsWith('/src/detector.js') && specifier === './service') return { url: stub('export const evaluateItem = (...args) => globalThis.__evaluateItem(...args);'), shortCircuit: true };
  if (parent.endsWith('/src/detector.js') && specifier === './store/settings') return { url: stub('export const getSettings = (...args) => globalThis.__getSettings(...args);'), shortCircuit: true };
  // The gate itself (gate.js), with the real store of sightings and runs: what it evaluates, audits and uses up is the test's.
  if (parent.endsWith('/src/gate.js') && specifier === './service') return { url: stub('export const evaluateItem = (...args) => globalThis.__evaluateItem(...args);'), shortCircuit: true };
  if (parent.endsWith('/src/gate.js') && specifier === './store/audit') return { url: stub('export const audit = async () => {};'), shortCircuit: true };
  if (parent.endsWith('/src/gate.js') && specifier === './store/overrides') return { url: stub('export const consumeOverride = async () => true;'), shortCircuit: true };
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !specifier.endsWith('.js')) {
    try { return await next(specifier, context); } catch (error) {
      if (error.code === 'ERR_MODULE_NOT_FOUND') return next(specifier + '.js', context);
      throw error;
    }
  }
  return next(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`, import.meta.url);

// What the database does with the statements the stores send: MySQL TIMESTAMP
// columns hold whole seconds, CURRENT_TIMESTAMP is the clock of the test.
const db = { usage: new Map(), sightings: new Map(), runs: new Map(), bypasses: new Map(), activity: new Map(), failWrites: false };
const resetDb = () => {
  db.usage.clear();
  db.sightings.clear();
  db.runs.clear();
  db.bypasses.clear();
  db.activity.clear();
  db.failWrites = false;
};
const databaseNow = (time = Date.now()) => new Date(Math.floor(time / SECOND) * SECOND).toISOString().slice(0, 19).replace('T', ' ');
const likeToRegExp = (pattern) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`);
const upsertTransition = (table, [projectKey, fromStatus, toStatus, projectId, ...rest], extra) => {
  const key = [projectKey, fromStatus, toStatus].join('|');
  const old = table.get(key);
  const row = old
    ? { ...old, last_seen: databaseNow(), seen_count: old.seen_count + 1, project_id: projectId ?? old.project_id, ...extra(rest) }
    : { project_key: projectKey, from_status: fromStatus, to_status: toStatus, project_id: projectId, first_seen: databaseNow(), last_seen: databaseNow(), seen_count: 1, ...extra(rest) };
  table.set(key, row);
};
const statements = [
  [/^INSERT INTO trigger_usage/, ([day, key]) => {
    const id = `${day}|${key}`;
    db.usage.set(id, { usage_day: day, trigger_key: key, invocations: (db.usage.get(id)?.invocations ?? 0) + 1 });
    return [];
  }],
  [/^SELECT invocations FROM trigger_usage/, ([day, key]) => (db.usage.has(`${day}|${key}`) ? [{ invocations: db.usage.get(`${day}|${key}`).invocations }] : [])],
  [/^SELECT SUM\(invocations\) AS n FROM trigger_usage/, ([key, like]) => {
    const matching = [...db.usage.values()].filter((row) => row.trigger_key === key && likeToRegExp(like).test(row.usage_day));
    return [{ n: matching.length ? String(matching.reduce((sum, row) => sum + row.invocations, 0)) : null }];
  }],
  [/^INSERT INTO gate_sightings/, (params) => {
    upsertTransition(db.sightings, params, ([code, pass, issue]) => ({ last_code: code, last_pass: pass, last_issue_key: issue }));
    return [];
  }],
  [/^SELECT last_seen FROM gate_sightings WHERE project_key/, ([projectKey, from, to]) => (db.sightings.has([projectKey, from, to].join('|')) ? [{ last_seen: db.sightings.get([projectKey, from, to].join('|')).last_seen }] : [])],
  [/^SELECT .* FROM gate_sightings ORDER BY/s, () => [...db.sightings.values()]],
  // The gate's runs by work item (v031): the primary key is the work item and
  // the transition, a second run moves the time.
  [/^INSERT INTO gate_runs \(issue_key, from_status, to_status\) VALUES \(\?, \?, \?\)\s+ON DUPLICATE KEY UPDATE ran_at = CURRENT_TIMESTAMP$/, ([issueKey, fromStatus, toStatus]) => {
    db.runs.set([issueKey, fromStatus, toStatus].join('|'), { issue_key: issueKey, from_status: fromStatus, to_status: toStatus, ran_at: databaseNow() });
    return [];
  }],
  [/^SELECT ran_at FROM gate_runs WHERE issue_key = \? AND from_status = \? AND to_status = \?$/, (key) => (db.runs.has(key.join('|')) ? [{ ran_at: db.runs.get(key.join('|')).ran_at }] : [])],
  [/^DELETE FROM gate_runs WHERE ran_at < NOW\(\) - INTERVAL (\d+) HOUR$/, (params, text) => {
    const hours = Number(/INTERVAL (\d+) HOUR/.exec(text)[1]);
    const before = databaseNow(Date.now() - hours * 60 * 60 * SECOND);
    for (const [key, row] of db.runs) if (row.ran_at < before) db.runs.delete(key);
    return [];
  }],
  [/^INSERT INTO gate_bypasses/, (params) => {
    upsertTransition(db.bypasses, params, ([issue]) => ({ last_issue_key: issue }));
    return [];
  }],
  [/^SELECT .* FROM gate_bypasses ORDER BY/s, () => [...db.bypasses.values()]],
  [/^INSERT INTO project_activity/, ([projectKey, projectId], text) => {
    const column = /\(project_key, project_id, (\w+)\)/.exec(text)[1];
    const old = db.activity.get(projectKey) ?? { project_key: projectKey, project_id: projectId, approvals: 0, attestations: 0 };
    db.activity.set(projectKey, { ...old, project_id: projectId ?? old.project_id, [column]: old[column] + 1, last_at: databaseNow() });
    return [];
  }],
  [/^SELECT .* FROM project_activity/s, () => [...db.activity.values()]],
];
globalThis.__fakeSql = {
  prepare: (text) => {
    const run = (params) => ({
      execute: async () => {
        const trimmed = text.trim();
        const handler = statements.find(([pattern]) => pattern.test(trimmed));
        if (!handler) throw new Error(`unexpected statement: ${trimmed.slice(0, 60)}`);
        if (db.failWrites && /^(INSERT|UPDATE|DELETE)/.test(trimmed)) throw Object.assign(new Error('database unavailable'), { code: 'SQL_EXECUTION_ERROR' });
        return { rows: handler[1](params, trimmed) };
      },
    });
    return { bindParams: (...params) => run(params), execute: run([]).execute };
  },
};

const settings = { detectBypasses: false };
let evaluation = null;
const evaluated = [];
globalThis.__getSettings = async () => ({ ...settings });
globalThis.__evaluateItem = async (ref, options) => {
  evaluated.push([ref, options]);
  if (typeof evaluation === 'function') return evaluation(ref);
  return evaluation;
};

const base = (name) => import(new URL(`../../src/${name}`, import.meta.url).href);
const { countInvocation, invocationsOf, listBypasses } = await base('store/detector.js');
const { lastRunOf, listActivity, listSightings, pruneRuns, recordActivity, recordSighting, lastSightingOf, lastSightingIn } = await base('store/sightings.js');
const { detectBypass } = await base('detector.js');
const { gate } = await base('gate.js');
const { isoTime } = await base('store/sql.js');

const withClock = async (time, fn) => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(time) });
  try {
    return await fn();
  } finally {
    mock.timers.reset();
  }
};
const setClock = (time) => mock.timers.setTime(Date.parse(time));

const quietLogs = () => {
  const lines = [];
  mock.method(console, 'log', (line) => lines.push(String(line)));
  mock.method(console, 'error', (line) => lines.push(String(line)));
  return lines;
};

test('S8: the counter files a status change under the UTC day it arrives in, switching exactly at 00:00:00.000Z', async () => {
  resetDb();
  await withClock('2026-11-30T23:59:59.999Z', async () => {
    await countInvocation(TRIGGER_KEY, utcDay());
    setClock('2026-12-01T00:00:00.000Z');
    await countInvocation(TRIGGER_KEY, utcDay());
    await countInvocation(TRIGGER_KEY, utcDay());
    assert.deepEqual(await invocationsOf(TRIGGER_KEY, { day: '2026-11-30', month: '2026-11' }), { today: 1, month: 1 });
    assert.deepEqual(await invocationsOf(TRIGGER_KEY, { day: '2026-12-01', month: '2026-12' }), { today: 2, month: 2 });
  });
  assert.deepEqual([...db.usage.keys()].sort(), [`2026-11-30|${TRIGGER_KEY}`, `2026-12-01|${TRIGGER_KEY}`]);
});

test('S8: the month total spans month and year rollovers and leap days without mixing neighbours', async () => {
  resetDb();
  const times = ['2027-12-31T23:59:59.999Z', '2028-01-01T00:00:00.000Z', '2028-02-29T23:59:59.999Z', '2028-03-01T00:00:00.000Z', '2028-02-01T00:00:00.000Z'];
  await withClock(times[0], async () => {
    for (const time of times) {
      setClock(time);
      await countInvocation(TRIGGER_KEY, utcDay());
    }
  });
  const month = async (value) => (await invocationsOf(TRIGGER_KEY, { day: `${value}-15`, month: value })).month;
  assert.equal(await month('2027-12'), 1);
  assert.equal(await month('2028-01'), 1);
  assert.equal(await month('2028-02'), 2, 'the first and the leap day');
  assert.equal(await month('2028-03'), 1);
  assert.equal(await month('2028-04'), 0, 'a month without rows is zero');
});

test('S8: the counter of another trigger, and a day with no row, read as zero and never leak into this one', async () => {
  resetDb();
  await countInvocation('some-other-trigger', '2026-11-20');
  assert.deepEqual(await invocationsOf(TRIGGER_KEY, { day: '2026-11-20', month: '2026-11' }), { today: 0, month: 0 }, 'a missing counter is 0, not NaN');
  assert.match(invocationWords(await invocationsOf(TRIGGER_KEY, { day: '2026-11-20', month: '2026-11' })), /^0 status changes received today, 0 this month/);
});

test('S8: the UTC day is the same string for every time zone of the server, including the last and first millisecond of a day', () => {
  for (const zone of ZONES) {
    inTimeZone(zone, () => {
      assert.equal(utcDay(new Date('2026-11-30T23:59:59.999Z')), '2026-11-30', zone);
      assert.equal(utcDay(new Date('2026-12-01T00:00:00.000Z')), '2026-12-01', zone);
      assert.equal(utcDay(new Date('2028-02-29T00:00:00.000Z')).slice(0, 7), '2028-02', zone);
    });
  }
});

test('S7: timestamps from the database are read as UTC wherever the server runs, and unreadable ones stay as they came', () => {
  for (const zone of ZONES) {
    inTimeZone(zone, () => {
      assert.equal(isoTime('2026-11-20 12:00:00'), '2026-11-20T12:00:00.000Z', zone);
      assert.equal(isoTime('2026-11-20T12:00:00Z'), '2026-11-20T12:00:00.000Z', zone);
      assert.equal(isoTime(new Date('2026-11-20T12:00:00Z')), '2026-11-20T12:00:00.000Z', zone);
    });
  }
  assert.equal(isoTime(null), null);
  assert.equal(isoTime(''), null);
  assert.equal(isoTime('0000-00-00 00:00:00'), '0000-00-00 00:00:00');
});

test('S7: a sighting, an approval and an attestation written through the stores come back as the rows the page shows', async () => {
  resetDb();
  await withClock('2026-11-20T12:00:00.900Z', async () => {
    await recordSighting(sightingOf({ issueKey: 'PAY-1', projectId: '10001', projectKey: 'PAY', transition: { from: { id: '1' }, to: { id: '10005' } }, code: 'CLEARED', pass: true }));
    setClock('2026-11-20T12:00:30.000Z');
    await recordSighting(sightingOf({ issueKey: 'PAY-2', projectKey: 'PAY', transition: { from: { id: '1' }, to: { id: '10005' } }, code: 'CHECKS_OPEN', pass: false }));
    await recordActivity({ projectKey: 'PAY', projectId: '10001', kind: 'approval' });
    await recordActivity({ projectKey: 'PAY', kind: 'attestation' });
    await recordActivity({ projectKey: 'PAY', kind: 'rubber-stamp' });
    await recordActivity({ projectKey: '', kind: 'approval' });
  });
  const sightings = await listSightings();
  assert.equal(sightings.length, 1);
  assert.equal(sightings[0].count, 2);
  assert.equal(sightings[0].firstSeen, '2026-11-20T12:00:00.000Z', 'whole seconds, as MySQL keeps them');
  assert.equal(sightings[0].lastSeen, '2026-11-20T12:00:30.000Z');
  assert.equal(sightings[0].projectId, '10001', 'a later row without a project id keeps the one it had');
  assert.equal(sightings[0].lastPass, false);
  const activity = await listActivity();
  assert.deepEqual(activity.map((row) => [row.projectKey, row.approvals, row.attestations]), [['PAY', 1, 1]], 'unknown kinds and empty keys write nothing');
  const rows = coverageRows({ projects: PAY, sightings, activity, now: Date.parse('2026-11-20T12:01:00Z') });
  assert.equal(rows[0].state, COVERAGE.SEEN);
  assert.equal(await lastSightingOf({ projectKey: 'PAY', fromStatus: '1', toStatus: '10005' }), '2026-11-20T12:00:30.000Z');
  assert.equal(await lastSightingOf({ projectKey: 'PAY', fromStatus: '1', toStatus: '99' }), null);
  assert.equal(await lastSightingOf({ projectKey: 'PAY', fromStatus: '', toStatus: '99' }), null, 'a half-named transition is never looked up');
  assert.equal(await lastSightingIn(null), null);
});

test('S7: a failed write of a sighting or an activity is logged and never thrown at the gate or the panel', async () => {
  resetDb();
  const lines = quietLogs();
  try {
    db.failWrites = true;
    await recordSighting(sightingOf({ issueKey: 'PAY-1', transition: { from: { id: '1' }, to: { id: '2' } }, code: 'CLEARED', pass: true }));
    await recordActivity({ projectKey: 'PAY', kind: 'approval' });
    await recordSighting(null);
  } finally {
    mock.restoreAll();
  }
  assert.equal(lines.filter((line) => /sighting-write-failed|activity-write-failed/.test(line)).length, 2);
});

// The detector, event by event.

const transitionEvent = ({ from = '1', to = '10005', key = 'LJC-7', projectKey = 'LJC', category = 'done' } = {}) => ({
  eventType: 'avi:jira:updated:issue',
  user: { accountId: 'acct-1234567890' },
  issue: { id: '10042', key, fields: { project: { id: '10001', key: projectKey }, status: { id: to, name: 'Done', statusCategory: category ? { key: category } : undefined } } },
  changelog: { items: [{ field: 'status', fieldId: 'status', from, to, fromString: 'Open', toString: 'Done' }] },
});
const lessonsApply = (key = 'LJC-7', projectKey = 'LJC') => ({ item: { key, projectKey, projectId: '10001' }, evaluation: { lessons: [{ id: 'L1' }] } });

const detect = async (event, { at = '2026-11-20T12:00:00.000Z', on = true, result = lessonsApply() } = {}) => {
  settings.detectBypasses = on;
  evaluation = result;
  evaluated.length = 0;
  const lines = quietLogs();
  try {
    await withClock(at, () => detectBypass(event));
  } finally {
    mock.restoreAll();
  }
  const outcome = lines.map((line) => JSON.parse(line)).find((entry) => entry.event === 'detector' || entry.event === 'detector-error');
  return { outcome: outcome?.outcome ?? outcome?.event, lines };
};
const GATE_RAN = (at, extra = {}) => withClock(at, () => recordSighting(sightingOf({ issueKey: 'LJC-7', projectKey: 'LJC', projectId: '10001', transition: { from: { id: '1' }, to: { id: '10005' } }, code: 'CLEARED', pass: true, ...extra })));

test('S8: with the switch off the detector counts the status change, reads nothing and records nothing', async () => {
  resetDb();
  const { outcome } = await detect(transitionEvent(), { on: false });
  assert.equal(outcome, OUTCOMES.COUNTED);
  assert.equal(evaluated.length, 0, 'the work item is not read while the switch is off');
  assert.equal(db.bypasses.size, 0);
  assert.deepEqual(await invocationsOf(TRIGGER_KEY, { day: '2026-11-20', month: '2026-11' }), { today: 1, month: 1 });
});

test('S8: an event without a status change is counted all the same, since the invocation happened', async () => {
  resetDb();
  const event = { ...transitionEvent(), changelog: { items: [{ field: 'summary', from: null, to: null }] } };
  const { outcome } = await detect(event);
  assert.equal(outcome, OUTCOMES.NO_STATUS_CHANGE);
  assert.equal((await invocationsOf(TRIGGER_KEY, { day: '2026-11-20', month: '2026-11' })).today, 1);
  assert.equal(evaluated.length, 0);
  const { outcome: noChangelog } = await detect({ issue: { id: '1', key: 'A-1' } });
  assert.equal(noChangelog, OUTCOMES.NO_STATUS_CHANGE);
  const { outcome: nothing } = await detect(undefined);
  assert.equal(nothing, OUTCOMES.NO_STATUS_CHANGE);
  assert.equal((await invocationsOf(TRIGGER_KEY, { day: '2026-11-20', month: '2026-11' })).today, 3, 'three invocations, three counts');
});

test('S8: no run of the gate around the status change, with lessons applying, is recorded as bypassed with project, transition and work item only', async () => {
  resetDb();
  const { outcome, lines } = await detect(transitionEvent());
  assert.equal(outcome, OUTCOMES.BYPASSED);
  const rows = await listBypasses();
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { projectKey: rows[0].projectKey, projectId: rows[0].projectId, from: rows[0].fromStatus, to: rows[0].toStatus, issue: rows[0].lastIssueKey, count: rows[0].count },
    { projectKey: 'LJC', projectId: '10001', from: '1', to: '10005', issue: 'LJC-7', count: 1 },
  );
  assert.doesNotMatch(JSON.stringify([rows, lines]), /acct-1234567890/, 'neither the row nor the log line names the person');
  await detect(transitionEvent({ key: 'LJC-8' }), { at: '2026-11-20T13:00:00.000Z', result: lessonsApply('LJC-8') });
  const again = await listBypasses();
  assert.equal(again.length, 1, 'one row per project and transition');
  assert.equal(again[0].count, 2);
  assert.equal(again[0].lastIssueKey, 'LJC-8');
});

test('S8: a run of the gate on the same project and transition at 60 s before the event hides it; at 60 s and one second it does not', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z');
  assert.equal((await detect(transitionEvent(), { at: '2026-11-20T12:01:00.000Z' })).outcome, OUTCOMES.GATE_SEEN, 'exactly 60 s');
  assert.equal(db.bypasses.size, 0);
  assert.equal((await detect(transitionEvent(), { at: '2026-11-20T12:01:01.000Z' })).outcome, OUTCOMES.BYPASSED, '61 s');
  assert.equal(db.bypasses.size, 1);
});

test('S8: the database keeps whole seconds, so a run written at 12:00:00.999 reads as 12:00:00 and the window is measured from there', async () => {
  resetDb();
  await withClock('2026-11-20T12:00:00.999Z', () => recordSighting(sightingOf({ issueKey: 'LJC-7', projectKey: 'LJC', transition: { from: { id: '1' }, to: { id: '10005' } }, code: 'CLEARED', pass: true })));
  assert.equal((await detect(transitionEvent(), { at: '2026-11-20T12:01:00.000Z' })).outcome, OUTCOMES.GATE_SEEN, 'the stored second is 12:00:00: 60.000 s');
  assert.equal((await detect(transitionEvent(), { at: '2026-11-20T12:01:00.001Z' })).outcome, OUTCOMES.BYPASSED, 'one millisecond later it is outside');
});

test('S8: a run of the gate a few seconds after the event (clocks apart) still hides it, but one a minute and a second after does not', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:20.000Z');
  assert.equal((await detect(transitionEvent(), { at: '2026-11-20T12:00:00.000Z' })).outcome, OUTCOMES.GATE_SEEN);
  assert.equal((await detect(transitionEvent(), { at: '2026-11-20T11:58:59.000Z' })).outcome, OUTCOMES.BYPASSED);
});

test('S8: a run of the gate on the same transition in another project does not hide a status change here', async () => {
  resetDb();
  await withClock('2026-11-20T12:00:00.000Z', () => recordSighting(sightingOf({ issueKey: 'OPS-1', projectKey: 'OPS', transition: { from: { id: '1' }, to: { id: '10005' } }, code: 'CLEARED', pass: true })));
  assert.equal((await detect(transitionEvent(), { at: '2026-11-20T12:00:05.000Z' })).outcome, OUTCOMES.BYPASSED);
});

test('S8: a run of the gate on another transition of the project does not hide a status change here', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z', { transition: { from: { id: '3' }, to: { id: '10005' } } });
  assert.equal((await detect(transitionEvent(), { at: '2026-11-20T12:00:05.000Z' })).outcome, OUTCOMES.BYPASSED);
});

test('S8: nothing is recorded when the work item cannot be read or no lesson applies', async () => {
  resetDb();
  assert.equal((await detect(transitionEvent(), { result: null })).outcome, OUTCOMES.UNREADABLE);
  assert.equal((await detect(transitionEvent(), { result: { item: { key: 'LJC-7', projectKey: 'LJC' }, evaluation: { lessons: [] } } })).outcome, OUTCOMES.NO_LESSONS);
  assert.equal(db.bypasses.size, 0);
  assert.equal((await invocationsOf(TRIGGER_KEY, { day: '2026-11-20', month: '2026-11' })).today, 2, 'both were counted');
});

test('S8: a failure to read the settings or the work item is logged, never thrown, and the invocation stays counted', async () => {
  resetDb();
  settings.detectBypasses = true;
  evaluation = () => { throw Object.assign(new Error('Jira is down'), { code: 'UPSTREAM' }); };
  const lines = quietLogs();
  let returned;
  try {
    returned = await withClock('2026-11-20T12:00:00.000Z', () => detectBypass(transitionEvent()));
  } finally {
    mock.restoreAll();
  }
  assert.equal(returned, undefined);
  assert.ok(lines.some((line) => line.includes('detector-error')));
  assert.equal((await invocationsOf(TRIGGER_KEY, { day: '2026-11-20', month: '2026-11' })).today, 1);
  assert.equal(db.bypasses.size, 0);
});

test('S8: when the counter cannot be written the detector stops before reading anything, so the measurement is never silently short', async () => {
  resetDb();
  db.failWrites = true;
  const { outcome } = await detect(transitionEvent());
  assert.equal(outcome, 'detector-error');
  assert.equal(evaluated.length, 0);
  assert.equal(db.usage.size, 0);
});

test('S8: a failed write of the bypass itself is logged and not thrown', async () => {
  resetDb();
  settings.detectBypasses = true;
  evaluation = lessonsApply();
  const lines = quietLogs();
  // The counter writes first; fail only the bypass insert.
  const original = globalThis.__fakeSql.prepare;
  globalThis.__fakeSql.prepare = (text) => {
    if (/INSERT INTO gate_bypasses/.test(text)) return { bindParams: () => ({ execute: async () => { throw new Error('database unavailable'); } }) };
    return original(text);
  };
  try {
    await withClock('2026-11-20T12:00:00.000Z', () => detectBypass(transitionEvent()));
  } finally {
    globalThis.__fakeSql.prepare = original;
    mock.restoreAll();
  }
  assert.ok(lines.some((line) => line.includes('bypass-write-failed')));
});

test('S8: a status change on a transition the gate just refused is still a gate run, since the refusal is the gate judging it', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z', { code: 'CHECKS_OPEN', pass: false });
  assert.equal((await detect(transitionEvent(), { at: '2026-11-20T12:00:10.000Z' })).outcome, OUTCOMES.GATE_SEEN);
});

test('S8: a gate run on one work item does not hide a status change of another work item on the same transition within the minute', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z', { issueKey: 'LJC-6' });
  const { outcome } = await detect(transitionEvent({ key: 'LJC-77' }), { at: '2026-11-20T12:00:30.000Z' });
  assert.equal(outcome, OUTCOMES.BYPASSED);
});

test('S8: a work item the gate refused does not hide a status change of another work item on the same transition within the minute', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z', { issueKey: 'LJC-6', code: 'CHECKS_OPEN', pass: false });
  const { outcome } = await detect(transitionEvent({ key: 'LJC-77' }), { at: '2026-11-20T12:00:30.000Z' });
  assert.equal(outcome, OUTCOMES.BYPASSED);
});

// The other direction of the two tests above (found 2026-12-20 by reading the
// code): the gate judged both work items, the second one seconds after the
// first, and the first one's event arrives after the second run. The delays
// seen between a status change and its event were 3 to 16 seconds.
test('S8: a work item the gate judged is not recorded as bypassed when the gate runs on another work item on the same transition before its event arrives', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z', { issueKey: 'LJC-7' });
  await GATE_RAN('2026-11-20T12:00:03.000Z', { issueKey: 'LJC-8' });
  const first = await detect(transitionEvent({ key: 'LJC-7' }), { at: '2026-11-20T12:00:05.000Z', result: lessonsApply('LJC-7') });
  assert.equal(first.outcome, OUTCOMES.GATE_SEEN, 'the gate ran on LJC-7 five seconds before its event');
  const second = await detect(transitionEvent({ key: 'LJC-8' }), { at: '2026-11-20T12:00:08.000Z', result: lessonsApply('LJC-8') });
  assert.equal(second.outcome, OUTCOMES.GATE_SEEN);
  assert.equal(db.bypasses.size, 0, 'a gated transition is never shown as Bypassed');
});

test('S8: end to end, a bypass from the detector closes when the gate runs later and the page shows Gate seen again', async () => {
  resetDb();
  await detect(transitionEvent(), { at: '2026-11-20T12:00:00.000Z' });
  const open = coverageRows({ projects: [{ id: '10001', key: 'LJC', name: 'Service' }], sightings: await listSightings(), activity: await listActivity(), bypasses: await listBypasses(), now: NOW });
  assert.equal(open[0].state, COVERAGE.BYPASSED);
  await GATE_RAN('2026-11-20T12:05:00.000Z');
  const closed = coverageRows({ projects: [{ id: '10001', key: 'LJC', name: 'Service' }], sightings: await listSightings(), activity: await listActivity(), bypasses: await listBypasses(), now: NOW });
  assert.equal(closed[0].state, COVERAGE.SEEN);
  assert.equal(closed[0].bypasses[0].open, false);
});

// ---------------------------------------------------------------------------
// The lesson map
// ---------------------------------------------------------------------------

const NOW_MAP = Date.parse('2027-01-10T12:00:00.000Z');
const at = (days) => iso(NOW_MAP + days * DAY);
const allMigrations = [
  { name: 'v002_lessons', migratedAt: at(-400) },
  { name: 'v005_attestations', migratedAt: at(-400) },
  { name: 'v006_clearances', migratedAt: at(-400) },
  { name: 'v010_expiry_notices', migratedAt: at(-390) },
  { name: 'v013_lesson_sources', migratedAt: at(-300) },
  { name: 'v025_review_overrides', migratedAt: at(-60) },
];
const confirmed = (id, days, extra = {}) => ({ id, state: 'CONFIRMED', title: `Lesson ${id}`, confirmedAt: at(days), sourceIssueId: `inc-${id}`, components: ['payments-db'], ...extra });

test('lesson map: an installation with nothing says "no table" for every since date and zero everywhere else, and invents no date', () => {
  const map = lessonMap({ now: NOW_MAP });
  assert.deepEqual(map.since, { lessons: null, attestations: null, approvals: null, notices: null, sources: null, overrides: null });
  assert.deepEqual(map.components, []);
  assert.deepEqual(map.stale, []);
  assert.deepEqual(map.singleSource, []);
  assert.equal(map.staleWindowOpensAt, null);
  assert.equal(map.staleEligible, false);
  assert.deepEqual(map.approvals, { read: 0, total: 0, current: 0, expired: 0, ended: 0, truncated: false });
  assert.deepEqual(map.overrides, { granted: 0, used: 0, revoked: 0, lapsed: 0, standing: 0 });
  assert.deepEqual(map.totals, { lessons: 0, confirmed: 0, retired: 0, proposed: 0, components: 0 });
  assert.equal(map.blocksCounted, false);
});

test('lesson map: the since date is the migration date as UTC, null for a table not created, and an applied migration with no readable date is not read as missing data', () => {
  const since = sinceOf([{ name: 'v002_lessons', migratedAt: '2026-11-06T09:30:00Z' }, { name: 'v999_unknown', migratedAt: at(0) }, { name: 'v006_clearances', migratedAt: '2026-11-07 10:00:00' }]);
  assert.equal(since.lessons, '2026-11-06T09:30:00.000Z');
  assert.equal(since.approvals, new Date('2026-11-07 10:00:00').toISOString(), 'a zone-less string is read as the server reads it: the store always sends a zone');
  assert.equal(since.overrides, null);
  assert.equal(Object.hasOwn(since, 'v999_unknown'), false);
  assert.deepEqual(sinceOf(), sinceOf([]));
});

test('lesson map: one component, three lessons and one approval read exactly, nothing more', () => {
  const lessons = [
    confirmed('L1', -10, { sourceIssueId: '10003' }),
    { id: 'L2', state: 'PROPOSED', title: 'A draft', confirmedAt: null, sourceIssueId: '10004', components: ['payments-db'] },
    { id: 'L3', state: 'RETIRED', title: 'Old', confirmedAt: at(-50), retiredAt: at(-5), sourceIssueId: '10003', components: ['payments-db'] },
  ];
  const clearances = [{ approvedAt: at(-2), active: true, stamp: { components: { 'payments-db': 2 }, lessons: ['L1'] } }];
  const map = lessonMap({ lessons, clearances, versions: { 'payments-db': 2 }, migrations: allMigrations.slice(0, 3), now: NOW_MAP });
  assert.equal(map.components.length, 1);
  assert.deepEqual(
    { ...map.components[0], approvals: { ...map.components[0].approvals } },
    { component: 'payments-db', confirmed: 1, retired: 1, proposed: 1, version: 2, incidents: 1, lastConfirmedAt: at(-10), approvals: { read: 1, current: 1, expired: 0, ended: 0 }, expiries: 0, overrides: 0 },
  );
  assert.deepEqual(map.totals, { lessons: 3, confirmed: 1, retired: 1, proposed: 1, components: 1 });
  assert.deepEqual(map.approvals, { read: 1, total: 1, current: 1, expired: 0, ended: 0, truncated: false });
  assert.equal(map.staleEligible, false, 'the oldest confirmed lesson is 10 days old');
  assert.equal(map.staleWindowOpensAt, at(-10 + STALE_DAYS));
  assert.deepEqual(map.singleSource.map((lesson) => lesson.id), ['L1']);
  assert.equal(map.since.notices, null, 'v010 was not applied: no table, not zero');
  assert.equal(map.since.overrides, null);
});

test('lesson map: the read limit is reached at exactly 500 approvals only when more exist: 499, 500 and 501 stored', () => {
  assert.equal(CLEARANCE_READ_LIMIT, 500);
  const approvals = (stored) => {
    const read = Math.min(stored, CLEARANCE_READ_LIMIT);
    const clearances = Array.from({ length: read }, (_, index) => ({ approvedAt: at(-index), active: true, stamp: { components: { x: 1 }, lessons: [] } }));
    return lessonMap({ clearances, clearancesTotal: stored, versions: { x: 1 }, now: NOW_MAP }).approvals;
  };
  assert.deepEqual(approvals(499), { read: 499, total: 499, current: 499, expired: 0, ended: 0, truncated: false });
  assert.deepEqual(approvals(500), { read: 500, total: 500, current: 500, expired: 0, ended: 0, truncated: false }, 'all of them were read');
  assert.deepEqual(approvals(501), { read: 500, total: 501, current: 500, expired: 0, ended: 0, truncated: true });
  assert.equal(approvals(0).truncated, false);
});

test('lesson map: the limit wording of the page appears only under the truncated flag', () => {
  const page = readFileSync(new URL('../../src/frontend/admin.jsx', import.meta.url), 'utf8');
  const part = page.slice(page.indexOf('const LessonMap = '), page.indexOf('const App = '));
  const occurrences = part.match(/approvals\.truncated/g) ?? [];
  assert.equal(occurrences.length, 2, 'the header line and the stale list, both under the flag');
  assert.match(part, /approvals\.truncated \? `; the newest \$\{approvals\.read\} of \$\{approvals\.total\} read/);
  assert.match(part, /approvals\.truncated \? \(\s*<Text><Em>Approvals older than the newest \{approvals\.read\} were not read/);
});

test('lesson map: the 180-day window is closed at exactly 180 days on every side of the definition', () => {
  assert.equal(STALE_DAYS, 180);
  const run = (lessons, extra = {}) => lessonMap({ lessons, versions: { 'payments-db': 1 }, migrations: allMigrations, now: NOW_MAP, ...extra });
  const ids = (map) => map.stale.map((lesson) => lesson.id);
  assert.deepEqual(ids(run([confirmed('A', -180)])), ['A'], 'confirmed exactly 180 days ago, never exercised: stale');
  assert.deepEqual(ids(run([confirmed('A', -180 + 1 / 86400)])), [], 'confirmed 179 d 23 h 59 m 59 s ago: too young');
  assert.equal(run([confirmed('A', -180)]).staleEligible, true);
  assert.equal(run([confirmed('A', -180 + 1 / 86400)]).staleEligible, false);
  assert.deepEqual(ids(run([confirmed('A', -300)], { attestations: [{ lessonId: 'A', lastAt: at(-180) }] })), [], 'attested exactly 180 days ago still counts as in the window');
  assert.deepEqual(ids(run([confirmed('A', -300)], { attestations: [{ lessonId: 'A', lastAt: at(-180 - 1 / 86400) }] })), ['A'], 'attested one second earlier does not');
  const stamp = { components: { 'payments-db': 1 }, lessons: ['A'] };
  assert.deepEqual(ids(run([confirmed('A', -300)], { clearances: [{ approvedAt: at(-180), active: true, stamp }] })), [], 'approved exactly 180 days ago');
  assert.deepEqual(ids(run([confirmed('A', -300)], { clearances: [{ approvedAt: at(-180 - 1 / 86400), active: true, stamp }] })), ['A']);
  assert.match(staleDefinition(), /at least 180 days ago.*last 180 days.*last 180 days/s, 'the printed definition says the same three 180s');
});

test('lesson map: only confirmed lessons can be stale, a withdrawn attestation and an ended approval still count as the lesson being exercised', () => {
  const lessons = [
    confirmed('OLD', -300),
    { ...confirmed('RET', -300), state: 'RETIRED' },
    { ...confirmed('PROP', -300), state: 'PROPOSED' },
    confirmed('ATT', -300),
    confirmed('APP', -300),
  ];
  const map = lessonMap({
    lessons,
    attestations: [{ lessonId: 'ATT', lastAt: at(-2) }],
    clearances: [{ approvedAt: at(-1), active: false, endedReason: 'REVOKED', stamp: { components: { 'payments-db': 1 }, lessons: ['APP'] } }],
    versions: { 'payments-db': 1 },
    migrations: allMigrations,
    now: NOW_MAP,
  });
  assert.deepEqual(map.stale.map((lesson) => lesson.id), ['OLD']);
});

test('lesson map: stale and single-incident lists are oldest first and carry the incident count, further incidents of any lesson included', () => {
  const lessons = [confirmed('B', -250), confirmed('A', -300), confirmed('C', -260)];
  const sources = [{ lessonId: 'C', sourceIssueId: 'x1', addedAt: at(-1) }, { lessonId: 'C', sourceIssueId: 'x2', addedAt: at(-1) }, { lessonId: 'GONE', sourceIssueId: 'x3', addedAt: at(-1) }];
  const map = lessonMap({ lessons, sources, versions: { 'payments-db': 3 }, migrations: allMigrations, now: NOW_MAP });
  assert.deepEqual(map.stale.map((lesson) => [lesson.id, lesson.incidents]), [['A', 1], ['C', 3], ['B', 1]]);
  assert.deepEqual(map.singleSource.map((lesson) => lesson.id), ['A', 'B'], 'C has two further incidents; a source of a lesson that is not there is ignored');
});

test('lesson map: the incident count of a component is distinct incidents, whatever the type of the id, and proposals count for none', () => {
  const lessons = [
    confirmed('A', -100, { sourceIssueId: 10003 }),
    confirmed('B', -90, { sourceIssueId: '10003' }),
    { id: 'P', state: 'PROPOSED', title: 'draft', confirmedAt: null, sourceIssueId: '10099', components: ['payments-db'] },
    confirmed('C', -80, { sourceIssueId: null }),
  ];
  const map = lessonMap({ lessons, sources: [{ lessonId: 'C', sourceIssueId: 10003 }, { lessonId: 'C', sourceIssueId: '10050' }, { lessonId: 'C', sourceIssueId: null }, { lessonId: 'P', sourceIssueId: '10098' }], versions: { 'payments-db': 3 }, migrations: allMigrations, now: NOW_MAP });
  assert.equal(map.components[0].incidents, 2, '10003 and 10050; the draft and its source are not counted; a null id is nothing');
});

test('lesson map: an approval that expired because the team learned something is a state now, and a notice is an event that stays counted after the approval is approved again', () => {
  const lessons = [confirmed('L1', -100), confirmed('L2', -5)];
  const clearances = [
    { approvedAt: at(-1), active: true, stamp: { components: { 'payments-db': 2 }, lessons: ['L1', 'L2'] } },    // approved again after the expiry: current
    { approvedAt: at(-50), active: false, endedReason: 'SUPERSEDED', stamp: { components: { 'payments-db': 1 }, lessons: ['L1'] } },
  ];
  const notices = [{ lessonId: 'L2', sentAt: at(-4) }];
  const map = lessonMap({ lessons, clearances, notices, versions: { 'payments-db': 2 }, migrations: allMigrations, now: NOW_MAP });
  assert.equal(map.approvals.expired, 0, 'nothing is expired as the stamps stand now');
  assert.equal(map.approvals.current, 1);
  assert.equal(map.components[0].expiries, 1, 'the event is still counted');
  assert.deepEqual({ ...map.components[0].approvals }, { read: 2, current: 1, expired: 0, ended: 1 });
});

test('lesson map: a notice is counted once for each component of its lesson, and not at all for a lesson with none or an unknown lesson', () => {
  const lessons = [confirmed('L1', -10, { components: ['a', 'b'] }), confirmed('L2', -10, { components: [] })];
  const map = lessonMap({ lessons, notices: [{ lessonId: 'L1' }, { lessonId: 'L2' }, { lessonId: 'NOPE' }], versions: { a: 1, b: 1 }, migrations: allMigrations, now: NOW_MAP });
  assert.deepEqual(map.components.map((row) => [row.component, row.expiries]), [['a', 1], ['b', 1]], 'one event shows once per component, so a column total can exceed the events');
});

test('lesson map: the words for a state and the words for a count of events do not share a verb on the page', () => {
  const page = readFileSync(new URL('../../src/frontend/admin.jsx', import.meta.url), 'utf8');
  const part = page.slice(page.indexOf('const LessonMap = '), page.indexOf('const App = '));
  assert.match(part, /Approvals, as they stand now/, 'the state is said as it stands now');
  assert.match(part, /\{approvals\.expired\} expired because\s+the team learned something/);
  assert.match(part, /key: 'expiries', content: 'Expiry notices sent'/, 'the events are notices sent');
  assert.match(part, /Approvals now \(current \/ expired \/ ended\)/);
  assert.doesNotMatch(part, /key: 'expiries', content: '[^']*[Ee]xpired[^']*'/, 'the events column is not headed with the state word');
});

test('lesson map: the approval state follows the knowledge version strictly, a component missing from the versions counts as 0', () => {
  const approval = (components, extra = {}) => ({ approvedAt: at(-1), active: true, stamp: { components, lessons: [] }, ...extra });
  assert.equal(approvalState(approval({ a: 2 }), { a: 2 }), 'current', 'same version');
  assert.equal(approvalState(approval({ a: 2 }), { a: 3 }), 'expired');
  assert.equal(approvalState(approval({ a: 2, b: 5 }), { a: 2, b: 6 }), 'expired', 'one component moving on is enough');
  assert.equal(approvalState(approval({ a: 0 }), {}), 'current');
  assert.equal(approvalState(approval({ a: 2 }), undefined), 'current');
  assert.equal(approvalState(approval({ a: 2 }), { a: 1 }), 'current', 'a version below the stamp is not "the team learned something"');
  assert.equal(approvalState(approval({ a: 1 }, { active: false }), { a: 9 }), 'ended', 'an ended approval stays ended however much was learned since');
  assert.equal(approvalState(approval({ a: 1 }, { active: null }), { a: 9 }), 'ended');
});

test('lesson map: an active approval whose stamp could not be read is not counted as current', () => {
  for (const stamp of [undefined, null, {}, { lessons: ['L1'] }]) {
    assert.notEqual(approvalState({ active: true, approvedAt: at(-1), stamp }, { 'payments-db': 4 }), 'current', JSON.stringify(stamp));
  }
});

// The override state on the page must agree with the rule the gate applies.
const gateReason = (override, versions, now) => standingOverride({ ...override, versions: override.versions ?? {} }, versions, now).reason;
const PAGE_OF = { USED: 'used', REVOKED: 'revoked', EXPIRED: 'lapsed', null: 'standing' };

test('lesson map: the override states used, revoked, lapsed and standing agree with the gate away from every boundary', () => {
  const grant = { grantedAt: at(-1), expiresAt: at(1), consumedAt: null, revokedAt: null, components: ['a'] };
  for (const override of [
    grant,
    { ...grant, consumedAt: at(0) },
    { ...grant, revokedAt: at(0) },
    { ...grant, consumedAt: at(0), revokedAt: at(0) },
    { ...grant, expiresAt: at(-1) },
    { ...grant, consumedAt: at(0), expiresAt: at(-1) },
  ]) {
    assert.equal(overrideState(override, NOW_MAP), PAGE_OF[gateReason(override, {}, NOW_MAP)], JSON.stringify(override));
  }
});

test('lesson map: an override at the very millisecond of its expiry is lapsed, as the gate reads it', () => {
  const override = { grantedAt: at(-1), expiresAt: iso(NOW_MAP), consumedAt: null, revokedAt: null, components: ['a'] };
  assert.equal(gateReason(override, {}, NOW_MAP), 'EXPIRED');
  assert.equal(overrideState(override, NOW_MAP), 'lapsed');
});

test('lesson map: an override whose expiry cannot be read is not counted as standing, as the gate fails closed on it', () => {
  for (const expiresAt of [null, undefined, 'garbage']) {
    const override = { grantedAt: at(-1), expiresAt, consumedAt: null, revokedAt: null, components: ['a'] };
    assert.equal(gateReason(override, {}, NOW_MAP), 'EXPIRED');
    assert.notEqual(overrideState(override, NOW_MAP), 'standing', String(expiresAt));
  }
});

test('lesson map: an override made void by a lesson confirmed after the grant is not standing now', () => {
  const override = { grantedAt: at(-0.5), expiresAt: at(0.5), consumedAt: null, revokedAt: null, components: ['a'], versions: { a: 1 } };
  assert.equal(gateReason(override, { a: 2 }, NOW_MAP), 'KNOWLEDGE_CHANGED');
  assert.notEqual(overrideState(override, NOW_MAP, { a: 2 }), 'standing');
  const map = lessonMap({ lessons: [confirmed('L', -1, { components: ['a'] })], overrides: [override], versions: { a: 2 }, migrations: allMigrations, now: NOW_MAP });
  assert.equal(map.overrides.standing, 0);
});

test('lesson map: the components of the overrides, notices and approvals are rows even when no lesson names them', () => {
  const map = lessonMap({
    overrides: [{ grantedAt: at(-1), expiresAt: at(1), components: ['ghost'] }],
    clearances: [{ approvedAt: at(-1), active: true, stamp: { components: { phantom: 1 }, lessons: [] } }],
    versions: { versioned: 2 },
    migrations: allMigrations,
    now: NOW_MAP,
  });
  assert.deepEqual(map.components.map((row) => row.component), ['versioned', 'ghost', 'phantom'], 'by confirmed, then version, then name');
  assert.deepEqual(map.totals.components, 3);
});

test('lesson map: the components sort deterministically for equal counts', () => {
  const lessons = ['m', 'b', 'z', 'a'].map((name, index) => confirmed(`L${index}`, -10, { components: [name] }));
  const map = lessonMap({ lessons, versions: { m: 1, b: 1, z: 2, a: 1 }, migrations: allMigrations, now: NOW_MAP });
  assert.deepEqual(map.components.map((row) => row.component), ['z', 'a', 'b', 'm']);
});

test('lesson map: partial rows never throw: no components, no dates, no stamp, no sources, no ids', () => {
  const map = lessonMap({
    lessons: [{ id: 'L1', state: 'CONFIRMED' }, { id: 'L2', state: 'PROPOSED', components: undefined }, { id: 'L3', state: 'WEIRD', components: ['x'], confirmedAt: 'garbage' }],
    sources: [{ lessonId: 'L1' }, {}],
    attestations: [{ lessonId: 'L1' }, { lessonId: 'L9', lastAt: 'garbage' }],
    clearances: [{ active: true }, { active: true, stamp: { components: null, lessons: null } }, { approvedAt: 'garbage', stamp: { components: { x: 'one' } } }],
    overrides: [{}],
    notices: [{}, { lessonId: 'L3' }],
    versions: { x: 'two', y: null },
    migrations: [{ name: 'v002_lessons' }],
    now: NOW_MAP,
  });
  assert.equal(map.totals.lessons, 3);
  assert.equal(map.since.lessons, null);
  assert.ok(Number.isInteger(map.approvals.read));
});

test('lesson map: every dated field comes out as UTC ISO whatever the zone of the server, and the whole result is identical', () => {
  const lessons = [confirmed('A', -300), confirmed('B', -20)];
  const input = { lessons, sources: [{ lessonId: 'A', sourceIssueId: 'x' }], attestations: [{ lessonId: 'B', lastAt: at(-3) }], clearances: [{ approvedAt: at(-2), active: true, stamp: { components: { 'payments-db': 1 }, lessons: ['A'] } }], overrides: [{ grantedAt: at(-1), expiresAt: at(0.5), components: ['payments-db'] }], versions: { 'payments-db': 2 }, migrations: allMigrations, now: NOW_MAP };
  deepFreeze(input);
  const outputs = ZONES.map((zone) => inTimeZone(zone, () => JSON.stringify(lessonMap(input))));
  for (const output of outputs) assert.equal(output, outputs[0]);
  assert.match(outputs[0], /"staleWindowOpensAt":"[^"]*Z"/);
});

test('lesson map: no account or person can reach the page, even when the stored rows carry such fields', () => {
  const personal = { accountId: 'acct-1234567890', reviewer: 'acct-1234567890', proposedBy: 'acct-1234567890', confirmedBy: 'acct-1234567890', grantedBy: 'acct-1234567890', addedBy: 'acct-1234567890', attestedBy: 'acct-1234567890', actor: 'acct-1234567890', reason: 'because Ada said so' };
  const map = lessonMap({
    lessons: [{ ...confirmed('A', -300), ...personal }],
    sources: [{ lessonId: 'A', sourceIssueId: 'x', ...personal }],
    attestations: [{ lessonId: 'A', lastAt: at(-300), ...personal }],
    clearances: [{ approvedAt: at(-2), active: true, stamp: { components: { 'payments-db': 1 }, lessons: ['A'], attestations: ['acct-1234567890'] }, ...personal }],
    overrides: [{ grantedAt: at(-1), expiresAt: at(1), components: ['payments-db'], ...personal }],
    notices: [{ lessonId: 'A', ...personal }],
    versions: { 'payments-db': 1 },
    migrations: allMigrations,
    now: NOW_MAP,
  });
  assert.doesNotMatch(JSON.stringify(map), /acct-1234567890|Ada said|accountId|reviewer|proposedBy|confirmedBy|grantedBy|addedBy|attestedBy|actor/);
});

test('lesson map: the totals say how many lessons are confirmed, matching the component rows', () => {
  const lessons = [confirmed('A', -30), { id: 'B', state: 'CONFIRMED', title: 'No date', confirmedAt: null, components: ['payments-db'] }];
  const map = lessonMap({ lessons, versions: { 'payments-db': 1 }, migrations: allMigrations, now: NOW_MAP });
  const rowTotal = map.components.reduce((sum, row) => sum + row.confirmed, 0);
  assert.equal(map.totals.confirmed, rowTotal);
});

test('lesson map: the page says an empty table is empty instead of printing zeros, as it promises in its own first paragraph', () => {
  const page = readFileSync(new URL('../../src/frontend/admin.jsx', import.meta.url), 'utf8');
  const part = page.slice(page.indexOf('const LessonMap = '), page.indexOf('const App = '));
  assert.match(part, /never as zero/, 'the promise is on the page');
  assert.ok(/(approvals\.(read|total) === 0|!approvals\.(read|total)|totals\.lessons === 0|!totals\.lessons)/.test(part), 'some branch for the empty table');
});

test('lesson map: the list of lessons confirmed by one incident does not claim every lesson has two incidents on a site with no confirmed lesson', () => {
  const page = readFileSync(new URL('../../src/frontend/admin.jsx', import.meta.url), 'utf8');
  const part = page.slice(page.indexOf('const LessonMap = '), page.indexOf('const App = '));
  const section = part.slice(part.indexOf('Lessons confirmed by one incident only'), part.indexOf('Overrides of a block'));
  assert.ok(/totals\.confirmed|since\.sources/.test(section), 'the empty message depends on there being something to count');
  const map = lessonMap({ migrations: allMigrations, now: NOW_MAP });
  assert.deepEqual(map.singleSource, []);
  assert.equal(map.totals.confirmed, 0);
});

// What the fixes added.

test('S8: a gate run closes the window only for the work item it judged; a sighting without a work item counts as before', () => {
  const now = Date.parse('2026-11-20T12:00:30.000Z');
  const row = (extra = {}) => ({ projectKey: 'LJC', fromStatus: '1', toStatus: '10005', lastSeen: '2026-11-20T12:00:00.000Z', lastIssueKey: 'LJC-7', ...extra });
  const ask = (rows, issueKey = 'LJC-7', extra = {}) => gateRanOn(rows, { projectKey: 'LJC', fromStatus: '1', toStatus: '10005', issueKey, ...extra }, now);
  assert.equal(ask([row()]), true);
  assert.equal(ask([row()], 'LJC-8'), false, 'another work item');
  assert.equal(ask([row({ lastIssueKey: null })], 'LJC-8'), true, 'a sighting that names no work item cannot be compared');
  assert.equal(ask([row()], null), true, 'nor can an event that names none');
  assert.equal(ask([row({ lastSeen: '2026-11-20T11:59:29.999Z' })]), false, 'the window still applies');
  assert.equal(ask([row({ projectKey: 'OPS' })]), false);
  assert.equal(ask([row({ toStatus: '3' })]), false);
  assert.equal(ask([]), false);
  assert.equal(ask(undefined), false);
});

// The gate's runs by work item (v031, 2026-12-20): the sighting keeps the last
// work item per transition, the run is kept for each.

test('S8: the gate judged a status change when it ran on that work item within the window, whatever work item the sighting names', () => {
  const now = Date.parse('2026-11-20T12:00:30.000Z');
  const transition = { projectKey: 'LJC', fromStatus: '1', toStatus: '10005', issueKey: 'LJC-7' };
  const other = [{ projectKey: 'LJC', fromStatus: '1', toStatus: '10005', lastSeen: '2026-11-20T12:00:25.000Z', lastIssueKey: 'LJC-8' }];
  const same = [{ ...other[0], lastIssueKey: 'LJC-7' }];
  assert.equal(gateJudged({ ranAt: '2026-11-20T12:00:20.000Z', sightings: other }, transition, now), true, 'its own run, although the sighting names a later work item');
  assert.equal(gateJudged({ ranAt: null, sightings: other }, transition, now), false, 'no run on it: a run on another work item hides nothing');
  assert.equal(gateJudged({ ranAt: '2026-11-20T11:59:29.999Z', sightings: other }, transition, now), false, 'its own run, but older than the window');
  assert.equal(gateJudged({ ranAt: '2026-11-20T12:01:30.000Z', sightings: [] }, transition, now), true, 'the edge of the window ahead, clocks apart');
  assert.equal(gateJudged({ ranAt: '2026-11-20T12:01:30.001Z', sightings: [] }, transition, now), false);
  assert.equal(gateJudged({ ranAt: null, sightings: same }, transition, now), true, 'a run whose own row was not written still shows in the sighting');
  assert.equal(gateJudged({ ranAt: 'soon', sightings: [] }, transition, now), false, 'a time that is not a date is no run');
  assert.equal(gateJudged({}, transition, now), false);
  assert.equal(gateJudged(undefined, transition, now), false);
});

test('S8: the gate writes its run by work item next to the sighting, and a run that names no work item writes none', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z', { issueKey: 'LJC-7' });
  await GATE_RAN('2026-11-20T12:00:03.000Z', { issueKey: 'LJC-8' });
  await GATE_RAN('2026-11-20T12:00:09.900Z', { issueKey: 'LJC-7' });
  await GATE_RAN('2026-11-20T12:00:10.000Z', { issueKey: undefined });
  assert.equal(db.sightings.size, 1, 'one sighting per project and transition, as before');
  assert.equal((await listSightings())[0].count, 4);
  assert.deepEqual([...db.runs.keys()].sort(), ['LJC-7|1|10005', 'LJC-8|1|10005']);
  const transition = { fromStatus: '1', toStatus: '10005' };
  assert.equal(await lastRunOf({ ...transition, issueKey: 'LJC-7' }), '2026-11-20T12:00:09.000Z', 'the last run, in whole seconds');
  assert.equal(await lastRunOf({ ...transition, issueKey: 'LJC-8' }), '2026-11-20T12:00:03.000Z');
  assert.equal(await lastRunOf({ ...transition, issueKey: 'LJC-9' }), null);
  assert.equal(await lastRunOf({ ...transition, toStatus: '3', issueKey: 'LJC-7' }), null, 'another transition of the same work item');
  assert.equal(await lastRunOf({ ...transition, issueKey: null }), null, 'a half-named run is never looked up');
  assert.equal(await lastRunOf({ issueKey: 'LJC-7', fromStatus: '', toStatus: '10005' }), null);
});

test('S8: work items changed in bulk through the gate are all matched, in whatever order their events arrive, and an ungated one among them is still recorded', async () => {
  resetDb();
  const keys = Array.from({ length: 12 }, (unused, index) => `LJC-${index + 1}`);
  for (const [index, issueKey] of keys.entries()) await GATE_RAN(iso(Date.parse('2026-11-20T12:00:00.000Z') + index * 500), { issueKey });
  // Events of the first, the last and the middle ones, then the rest backwards.
  const order = [keys[0], keys.at(-1), keys[5], ...keys.slice(1, 5).reverse(), ...keys.slice(6, -1).reverse()];
  for (const [index, key] of order.entries()) {
    const { outcome } = await detect(transitionEvent({ key }), { at: iso(Date.parse('2026-11-20T12:00:09.000Z') + index * 700), result: lessonsApply(key) });
    assert.equal(outcome, OUTCOMES.GATE_SEEN, key);
  }
  assert.equal(db.bypasses.size, 0);
  const stray = await detect(transitionEvent({ key: 'LJC-77' }), { at: '2026-11-20T12:00:12.000Z', result: lessonsApply('LJC-77') });
  assert.equal(stray.outcome, OUTCOMES.BYPASSED, 'twelve runs of the gate on other work items do not hide it');
  assert.equal((await listBypasses())[0].lastIssueKey, 'LJC-77');
});

test('S8: the gate\'s run on a work item counts only for that transition and only within the window', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z', { issueKey: 'LJC-7', transition: { from: { id: '3' }, to: { id: '10005' } } });
  await GATE_RAN('2026-11-20T12:00:02.000Z', { issueKey: 'LJC-8', transition: { from: { id: '3' }, to: { id: '10005' } } });
  assert.equal((await detect(transitionEvent({ key: 'LJC-7' }), { at: '2026-11-20T12:00:05.000Z' })).outcome, OUTCOMES.BYPASSED, 'the gate ran on LJC-7 from another status');
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z', { issueKey: 'LJC-7' });
  await GATE_RAN('2026-11-20T12:00:50.000Z', { issueKey: 'LJC-8' });
  assert.equal((await detect(transitionEvent({ key: 'LJC-7' }), { at: '2026-11-20T12:01:00.000Z' })).outcome, OUTCOMES.GATE_SEEN, 'exactly 60 s after its own run');
  assert.equal((await detect(transitionEvent({ key: 'LJC-7' }), { at: '2026-11-20T12:01:01.000Z' })).outcome, OUTCOMES.BYPASSED, '61 s after its own run, 11 s after the run on LJC-8');
});

test('S8: a run row that cannot be written is logged and not thrown at the gate, the sighting is written all the same, and the other way round', async () => {
  const failing = (pattern) => {
    const original = globalThis.__fakeSql.prepare;
    globalThis.__fakeSql.prepare = (text) => (pattern.test(text) ? { bindParams: () => ({ execute: async () => { throw new Error('database unavailable'); } }) } : original(text));
    return () => { globalThis.__fakeSql.prepare = original; };
  };
  for (const [pattern, logged, kept] of [[/INSERT INTO gate_runs/, 'gate-run-write-failed', 'sightings'], [/INSERT INTO gate_sightings/, 'sighting-write-failed', 'runs']]) {
    resetDb();
    const lines = quietLogs();
    const restore = failing(pattern);
    try {
      await GATE_RAN('2026-11-20T12:00:00.000Z');
    } finally {
      restore();
      mock.restoreAll();
    }
    assert.equal(lines.filter((line) => line.includes(logged)).length, 1, logged);
    assert.equal(db[kept].size, 1, `${kept} still written`);
    assert.doesNotMatch(lines.join('\n'), /LJC-7/, 'the log line of a failed write names no work item');
    // Either trace of the gate on this work item is enough for the detector.
    assert.equal((await detect(transitionEvent(), { at: '2026-11-20T12:00:05.000Z' })).outcome, OUTCOMES.GATE_SEEN, kept);
  }
});

// The gate's own answer, with the real gate.js over the real store: the run by
// work item is a trace, never part of the decision.
const gateEvent = (key = 'LJC-7') => ({
  issue: { id: '10042', key },
  transition: { from: { id: '1' }, to: { id: '10005' } },
  user: { accountId: 'acct-1234567890' },
  context: { accountId: 'acct-1234567890' },
});
const decisions = {
  cleared: { pass: true, code: 'CLEARED', message: 'Lessonlock: CLEARED.' },
  open: { pass: false, code: 'CHECKS_OPEN', message: 'Lessonlock: CHECKS_OPEN. 2 checks are open.' },
};
const runGate = async (decision, { at = '2026-11-20T12:00:00.000Z', key = 'LJC-7', result } = {}) => {
  evaluation = result === undefined ? { item: { id: '10042', key, projectKey: 'LJC', projectId: '10001' }, evaluation: { gate: decision, lessons: [{ id: 'L1' }] } } : result;
  const lines = quietLogs();
  try {
    return { answer: await withClock(at, () => gate(gateEvent(key))), lines };
  } finally {
    mock.restoreAll();
  }
};
// The fake database, failing or holding back the statements a pattern names.
const withSql = async (wrap, fn) => {
  const original = globalThis.__fakeSql.prepare;
  globalThis.__fakeSql.prepare = (text) => wrap(text, original);
  try {
    return await fn();
  } finally {
    globalThis.__fakeSql.prepare = original;
  }
};
const failingOn = (pattern, message) => (text, original) => (pattern.test(text) ? { bindParams: () => ({ execute: async () => { throw Object.assign(new Error(message), { code: 'SQL_EXECUTION_ERROR' }); } }) } : original(text));

test('gate: its answer is the same, pass or block, whether the run by work item is written, fails, or its table is not there yet (v031 pending)', async () => {
  for (const [name, decision] of Object.entries(decisions)) {
    resetDb();
    const plain = await runGate(decision);
    assert.deepEqual(plain.answer, decision.pass ? { result: true } : { result: false, errorMessage: decision.message }, name);
    assert.equal(db.runs.size, 1);
    for (const [pattern, logged] of [[/INSERT INTO gate_runs/, ['gate-run-write-failed']], [/INSERT INTO gate_(runs|sightings)/, ['gate-run-write-failed', 'sighting-write-failed']]]) {
      resetDb();
      const failed = await withSql(failingOn(pattern, "Table 'lessonlock.gate_runs' doesn't exist (session of 5b10ac8d82e05b22cc7d4ef5)"), () => runGate(decision));
      assert.deepEqual(failed.answer, plain.answer, `${name}: the same answer`);
      const errors = failed.lines.map((line) => JSON.parse(line)).filter((entry) => entry.event !== 'gate');
      assert.deepEqual(errors.map((entry) => entry.event).sort(), logged, name);
      const gateLine = failed.lines.map((line) => JSON.parse(line)).find((entry) => entry.event === 'gate');
      assert.deepEqual([gateLine.code, gateLine.pass], [decision.code, decision.pass], 'the log line of the gate carries the same code');
      // The statement carries no account ID; even one the database quoted in its message would be masked (log.js).
      assert.doesNotMatch(failed.lines.join('\n'), /acct-1234567890|5b10ac8d82e05b22cc7d4ef5/, 'no account ID in the log');
      assert.equal(db.runs.size, 0);
    }
  }
});

test('gate: a run adds one statement to the one the sighting already was, both sent before either is answered, and nothing else', async () => {
  resetDb();
  const sent = [];
  const release = [];
  const held = (text, original) => {
    const statement = original(text);
    return {
      bindParams: (...params) => ({
        execute: async () => {
          sent.push(text.trim().split(/\s+/).slice(0, 3).join(' '));
          await new Promise((resolve) => release.push(resolve));
          return statement.bindParams(...params).execute();
        },
      }),
    };
  };
  let answered = false;
  const running = withSql(held, () => runGate(decisions.cleared)).then((value) => { answered = true; return value; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, ['INSERT INTO gate_sightings', 'INSERT INTO gate_runs'], 'both are on their way at once');
  assert.equal(answered, false, 'the gate waits for its traces, as it waited for the sighting before');
  release.splice(0).forEach((resolve) => resolve());
  const { answer } = await running;
  assert.deepEqual(answer, { result: true });
  assert.equal(sent.length, 2, 'two statements for a run of the gate');
  assert.equal(db.sightings.size, 1);
  assert.equal(db.runs.size, 1);
});

test('gate: a work item the app cannot read is refused as before and its run is recorded by the key of the event', async () => {
  resetDb();
  const { answer } = await runGate(null, { result: null });
  assert.equal(answer.result, false);
  assert.match(answer.errorMessage, /LJC-7/);
  assert.equal((await listSightings())[0].lastCode, 'CHECKS_UNVERIFIABLE');
  assert.equal(await lastRunOf({ issueKey: 'LJC-7', fromStatus: '1', toStatus: '10005' }), '2026-11-20T12:00:00.000Z');
});

test('gate, then detector: two work items through the real gate seconds apart, events afterwards, nothing recorded as bypassed; a third that never met the gate is', async () => {
  resetDb();
  await runGate(decisions.cleared, { at: '2026-11-20T12:00:00.000Z', key: 'LJC-7' });
  await runGate(decisions.cleared, { at: '2026-11-20T12:00:02.000Z', key: 'LJC-8' });
  assert.equal((await detect(transitionEvent({ key: 'LJC-7' }), { at: '2026-11-20T12:00:06.000Z', result: lessonsApply('LJC-7') })).outcome, OUTCOMES.GATE_SEEN);
  assert.equal((await detect(transitionEvent({ key: 'LJC-8' }), { at: '2026-11-20T12:00:07.000Z', result: lessonsApply('LJC-8') })).outcome, OUTCOMES.GATE_SEEN);
  assert.equal(db.bypasses.size, 0);
  assert.equal((await detect(transitionEvent({ key: 'LJC-9' }), { at: '2026-11-20T12:00:08.000Z', result: lessonsApply('LJC-9') })).outcome, OUTCOMES.BYPASSED);
});

test('S8: when the runs cannot be read (the table of v031 is not there yet) the detector records nothing instead of guessing', async () => {
  resetDb();
  await GATE_RAN('2026-11-20T12:00:00.000Z', { issueKey: 'LJC-8' });
  const original = globalThis.__fakeSql.prepare;
  globalThis.__fakeSql.prepare = (text) => {
    if (/FROM gate_runs/.test(text)) return { bindParams: () => ({ execute: async () => { throw Object.assign(new Error("Table 'gate_runs' doesn't exist"), { code: 'SQL_EXECUTION_ERROR' }); } }) };
    return original(text);
  };
  let result;
  try {
    result = await detect(transitionEvent({ key: 'LJC-7' }), { at: '2026-11-20T12:00:05.000Z' });
  } finally {
    globalThis.__fakeSql.prepare = original;
  }
  assert.equal(result.outcome, 'detector-error');
  assert.equal(db.bypasses.size, 0);
  assert.equal((await invocationsOf(TRIGGER_KEY, { day: '2026-11-20', month: '2026-11' })).today, 1, 'the invocation stays counted');
});

test('S8: runs older than a day are removed, newer ones stay, and a failed removal is logged and not thrown', async () => {
  assert.ok(GATE_RUN_KEEP_HOURS * 60 * 60 * 1000 >= 60 * BYPASS_WINDOW_MS, 'kept far longer than the window the detector reads them in');
  resetDb();
  await GATE_RAN('2026-11-19T11:59:59.000Z', { issueKey: 'LJC-1' });
  await GATE_RAN('2026-11-19T12:00:00.000Z', { issueKey: 'LJC-2' });
  await GATE_RAN('2026-11-20T11:59:00.000Z', { issueKey: 'LJC-3' });
  await withClock('2026-11-20T12:00:00.000Z', () => pruneRuns());
  assert.deepEqual([...db.runs.keys()].sort(), ['LJC-2|1|10005', 'LJC-3|1|10005'], 'exactly a day old stays, a second older goes');
  assert.equal(db.sightings.size, 1, 'the sighting of the transition is never removed');
  db.failWrites = true;
  const lines = quietLogs();
  try {
    await pruneRuns();
  } finally {
    mock.restoreAll();
  }
  assert.equal(lines.filter((line) => line.includes('gate-run-prune-failed')).length, 1);
  assert.equal(db.runs.size, 2);
});

test('lesson map: an approval whose stamp cannot be read is counted apart, so current, expired and ended still add up to what could be read', () => {
  const clearances = [
    { approvedAt: at(-1), active: true, stamp: { components: { a: 1 }, lessons: [] } },
    { approvedAt: at(-2), active: true, stamp: {} },
    { approvedAt: at(-3), active: true, stamp: { components: [] } },
    { approvedAt: at(-4), active: false, stamp: {} },
  ];
  const map = lessonMap({ clearances, versions: { a: 1 }, migrations: allMigrations, now: NOW_MAP });
  assert.deepEqual(map.approvals, { read: 4, total: 4, current: 1, expired: 0, ended: 1, truncated: false });
  assert.equal(map.unreadableApprovals, 2);
});

test('lesson map: an override voided by a later lesson is counted with the lapsed, not as standing, and an override without stamped versions is judged by its expiry alone', () => {
  const grant = { grantedAt: at(-0.5), expiresAt: at(0.5), consumedAt: null, revokedAt: null, components: ['a'] };
  assert.equal(overrideState({ ...grant, versions: { a: 1 } }, NOW_MAP, { a: 1 }), 'standing');
  assert.equal(overrideState({ ...grant, versions: { a: 1 } }, NOW_MAP, { a: 2 }), 'void');
  assert.equal(overrideState({ ...grant, versions: { a: 1 } }, NOW_MAP, { b: 9 }), 'standing', 'a component the override does not name');
  assert.equal(overrideState(grant, NOW_MAP, { a: 2 }), 'standing', 'no stamped versions: nothing to compare');
  const map = lessonMap({ overrides: [{ ...grant, versions: { a: 1 } }, { ...grant, versions: { a: 2 } }], versions: { a: 2 }, migrations: allMigrations, now: NOW_MAP });
  assert.deepEqual(map.overrides, { granted: 2, used: 0, revoked: 0, lapsed: 1, standing: 1 });
});

test('S8: the field ID decides which changelog item is the status, and a status named only by its field still reads', () => {
  const items = [{ field: 'status', fieldId: 'customfield_1', from: 'x', to: 'y' }, { field: 'status', fieldId: 'status', from: '1', to: '2', fromString: 'Open', toString: 'Done' }];
  assert.deepEqual(statusChangeOf({ changelog: { items } }), { from: '1', to: '2', fromName: 'Open', toName: 'Done', toCategory: null });
  assert.equal(statusChangeOf({ changelog: { items: [{ field: 'status', from: '1', to: '2' }] } }).from, '1');
});

// A bypass is a status change into a done status only (decision of 2026-11-21).

test('S8: only a status change into a status of the done category is recorded; every other category is counted and left alone', async () => {
  for (const category of ['new', 'indeterminate', 'undefined', 'something-new']) {
    resetDb();
    const { outcome } = await detect(transitionEvent({ from: '10000', to: '3', category }));
    assert.equal(outcome, OUTCOMES.NOT_CLOSING, category);
    assert.equal(evaluated.length, 0, 'the work item is not even read for a change that does not close it');
    assert.equal(db.bypasses.size, 0, category);
    assert.equal((await invocationsOf(TRIGGER_KEY, { day: '2026-11-20', month: '2026-11' })).today, 1, 'the invocation counter still counts it');
  }
  for (const category of ['done', 'DONE']) {
    resetDb();
    assert.equal((await detect(transitionEvent({ category }))).outcome, OUTCOMES.BYPASSED, category);
    assert.equal(db.bypasses.size, 1);
  }
});

test('S8: an event that does not carry the category records nothing and the log says the category was absent', async () => {
  resetDb();
  const { outcome, lines } = await detect(transitionEvent({ category: null }));
  assert.equal(outcome, OUTCOMES.CATEGORY_ABSENT);
  assert.equal(db.bypasses.size, 0);
  assert.equal(evaluated.length, 0);
  assert.ok(lines.some((line) => line.includes('category-absent')));
  const other = transitionEvent();
  other.issue.fields.status.id = '99';
  assert.equal((await detect(other)).outcome, OUTCOMES.CATEGORY_ABSENT, 'the category of a status the work item is not in says nothing about the one it moved to');
  const noFields = transitionEvent();
  delete noFields.issue.fields.status;
  assert.equal((await detect(noFields)).outcome, OUTCOMES.CATEGORY_ABSENT);
  assert.equal(db.bypasses.size, 0);
});

test('S8: the category may also come on the changelog item, and is read in lower case', () => {
  const change = statusChangeOf({ changelog: { items: [{ field: 'status', fieldId: 'status', from: '1', to: '2', toStatusCategory: 'Done' }] } });
  assert.equal(change.toCategory, 'done');
  assert.equal(statusChangeOf({ changelog: { items: [{ field: 'status', from: '1', to: '2' }] }, issue: { fields: { status: { id: '2', statusCategory: { key: 'indeterminate' } } } } }).toCategory, 'indeterminate');
  assert.equal(statusChangeOf({ changelog: { items: [{ field: 'status', from: '1', to: '2' }] }, issue: { fields: { status: { id: '2', statusCategory: {} } } } }).toCategory, null);
});

test('S8: the note says the transition closes the work item, since that is the only kind the detector records', () => {
  const note = coverageRows({ projects: PAY, sightings: [], activity: [], bypasses: [{ projectKey: 'PAY', fromStatus: '3', toStatus: '4', lastSeen: iso(NOW), count: 1, lastIssueKey: 'PAY-9' }], now: NOW })[0].note;
  assert.match(note, /Add the Lessonlock gate to that transition in the workflow: it closes the work item/);
  assert.match(note, /only transitions that close a work item are recorded/);
});
