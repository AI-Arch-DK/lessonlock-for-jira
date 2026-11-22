// Adversarial tests of the AI access matrix (decision P), the AI controls
// (A1, A2, A4) and what each decision discloses. They try to make a client get
// more than README "Privacy levels" and "AI controls" promise: through the
// level table, a project's adjustments, a level change, several projects in
// one answer, a declared route, malformed stored settings and the daily limit.
// Tests that fail on the current code are marked todo with "DEFECT".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCESS_LEVELS,
  ACCESS_ROWS,
  adjustmentsAt,
  adjustmentsToReset,
  changeLevels,
  changeProjectAccess,
  decideAccess,
  DEFAULT_LEVELS,
  defaultLevels,
  FLAGS,
  isValidFlags,
  isValidLevels,
  parseProjectAccess,
  readProjectAccess,
  rowDisabled,
  rowFor,
  VARIANTS,
} from '../../src/core/access.js';
import { aiSettingsState, decideAiRequest, MAX_DAILY_CAP, NO_LIMIT, refusalText, switchVerdict, UNREADABLE } from '../../src/core/aicontrols.js';
import { declarationOf, parseRoute, routeClass, UNDECLARED_ROUTE } from '../../src/core/declared.js';
import { answerFor, CALLERS, DECISIONS } from '../../src/core/disclosure.js';
import { buildStamp, evaluate } from '../../src/core/evaluate.js';
import { gatewayKindOf } from '../../src/core/gateway.js';
import { fallbackLevel, isPrivacyLevel, levelOf, responseLevel } from '../../src/core/privacy.js';
import { cacheLesson, lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

// --- Helpers -----------------------------------------------------------------

// A client as the actions call it: the caller and, for MCP, the kind of a
// gateway that signed it validly (none = external).
const CLIENTS = Object.freeze({
  rovo: { caller: CALLERS.ROVO, gatewayKind: null },
  external: { caller: CALLERS.MCP, gatewayKind: null },
  internal: { caller: CALLERS.MCP, gatewayKind: 'internal' },
  local: { caller: CALLERS.MCP, gatewayKind: 'local' },
});

const one = (level, projectId = '10') => [{ projectId, level }];
const decideFor = (row, { levels = DEFAULT_LEVELS, projectAccess = {}, projects }) =>
  decideAccess({ levels, projectAccess, ...CLIENTS[row], projects });
const flagsOf = (decision) => ({ ...decision.flags });
const exceeds = (got, limit) => FLAGS.some((flag) => got[flag] && !limit[flag]);

// The README table on a fresh installation, as combinations.
const README_DEFAULTS = {
  rovo: { OPEN: 'ALL', FILTERED: 'ALL', SEALED: 'CODE' },
  external: { OPEN: 'ALL', FILTERED: 'CODE', SEALED: 'OFF' },
  internal: { OPEN: 'ALL', FILTERED: 'CODE', SEALED: 'OFF' },
  local: { OPEN: 'ALL', FILTERED: 'CODE', SEALED: 'OFF' },
};
// The most each client may ever get at SEALED (README "Privacy levels").
const SEALED_CEILING = { rovo: VARIANTS.CODE, external: VARIANTS.CODE, internal: VARIANTS.NAMES, local: VARIANTS.ALL };
const STATUS = { OFF: 'DENIED', CODE: 'MINIMIZED', NAMES: 'SENT', TEXT: 'MINIMIZED', ALL: 'SENT' };

// The store's reservation: one atomic conditional increment per call.
const counter = (used = 0) => {
  const state = { used, calls: 0, limits: [] };
  state.reserve = async (limit) => {
    state.calls += 1;
    state.limits.push(limit);
    if (state.used < limit) {
      state.used += 1;
      return true;
    }
    return false;
  };
  return state;
};
const ask = (state, row, store = counter()) => decideAiRequest({ state, ...CLIENTS[row], reserve: store.reserve });

// Every level table whose SEALED column is any combination for every client.
function* sealedTables() {
  const variants = Object.keys(VARIANTS);
  for (const rovo of variants) for (const external of variants) for (const internal of variants) for (const local of variants) {
    const levels = defaultLevels();
    levels.internal = { ...levels.external };
    levels.local = { ...levels.external };
    for (const [row, variant] of Object.entries({ rovo, external, internal, local })) levels[row] = { ...levels[row], SEALED: { ...VARIANTS[variant] } };
    yield { levels, picks: { rovo, external, internal, local } };
  }
}

// --- Level defaults per client row -------------------------------------------

test('on a fresh installation every client row gets exactly the README table at every level: status, names and drafting', () => {
  const state = aiSettingsState({});
  for (const row of ACCESS_ROWS) {
    for (const level of ACCESS_LEVELS) {
      const expected = README_DEFAULTS[row][level];
      const access = decideFor(row, { levels: state.levels, projectAccess: state.projectAccess, projects: one(level) });
      assert.deepEqual(flagsOf(access), { ...VARIANTS[expected] }, `${row} ${level}`);
      assert.equal(access.decision, STATUS[expected], `${row} ${level} status`);
      assert.equal(access.drafting, VARIANTS[expected].text, `${row} ${level} drafting`);
      assert.equal(access.widened, null, `${row} ${level}: nothing is widened on a fresh installation`);
      assert.equal(access.row, row);
    }
  }
});

test('at SEALED no valid level table gives the Rovo agent or external clients names or text, or an internal model the text', () => {
  let valid = 0;
  for (const { levels, picks } of sealedTables()) {
    const within = ACCESS_ROWS.every((row) => !exceeds(VARIANTS[picks[row]], SEALED_CEILING[row]));
    assert.equal(isValidLevels(levels), within, JSON.stringify(picks));
    const state = aiSettingsState({ aiAccessLevels: levels });
    if (!within) {
      assert.deepEqual(state.invalid, ['aiAccessLevels'], 'a table beyond the ceiling refuses the whole site');
      continue;
    }
    valid += 1;
    for (const row of ACCESS_ROWS) {
      const access = decideFor(row, { levels: state.levels, projects: one('SEALED') });
      assert.ok(!exceeds(access.flags, SEALED_CEILING[row]), `${row} beyond the SEALED ceiling with ${JSON.stringify(picks)}`);
    }
  }
  assert.equal(valid, 2 * 2 * 3 * 5, 'Off or Code for rovo and external, up to names for internal, anything for local');
});

test('at SEALED no project adjustment, offered or stored by hand, lifts a client above its ceiling', () => {
  for (const row of ACCESS_ROWS) {
    for (const variant of Object.keys(VARIANTS)) {
      const within = !exceeds(VARIANTS[variant], SEALED_CEILING[row]);
      const change = changeProjectAccess(null, { levels: DEFAULT_LEVELS, row, level: 'SEALED', variant });
      assert.equal(change.ok, within, `offered ${row} ${variant}`);
      // Stored anyway: the project refuses everything rather than give it.
      const projectAccess = readProjectAccess({ 10: { level: 'SEALED', clients: { [row]: { ...VARIANTS[variant] } } } });
      for (const client of ACCESS_ROWS) {
        const access = decideFor(client, { projectAccess, projects: one('SEALED') });
        assert.ok(!exceeds(access.flags, SEALED_CEILING[client]), `${client} with a stored ${row} ${variant}`);
        if (!within) assert.deepEqual([access.decision, access.denial], ['DENIED', 'PROJECT_SETTING_INVALID'], `${client} ${row} ${variant}`);
      }
    }
  }
});

test('a model on the user\'s machine reads SEALED incident text only where an admin enabled it, in the table or in that project', () => {
  assert.equal(decideFor('local', { projects: one('SEALED') }).drafting, false, 'not by default');
  const table = changeLevels(DEFAULT_LEVELS, { row: 'local', level: 'SEALED', variant: 'ALL' }).levels;
  assert.equal(decideFor('local', { levels: table, projects: one('SEALED') }).drafting, true, 'enabled site-wide in the table');
  assert.equal(decideFor('external', { levels: table, projects: one('SEALED') }).drafting, false, 'the same table gives an external client nothing');
  assert.equal(decideFor('internal', { levels: table, projects: one('SEALED') }).drafting, false);
  const projectAccess = readProjectAccess({ 10: changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'local', level: 'SEALED', variant: 'TEXT' }).value });
  assert.equal(decideFor('local', { projectAccess, projects: one('SEALED', '10') }).drafting, true, 'enabled for project 10');
  assert.equal(decideFor('local', { projectAccess, projects: one('SEALED', '20') }).drafting, false, 'not for project 20');
});

test('the declared rows follow the external row at every level, narrowing as well as widening, until given levels of their own', () => {
  for (const level of ACCESS_LEVELS) {
    for (const variant of Object.keys(VARIANTS)) {
      const change = changeLevels(DEFAULT_LEVELS, { row: 'external', level, variant });
      if (!change.ok) continue;
      for (const row of ['internal', 'local']) {
        assert.deepEqual(flagsOf(decideFor(row, { levels: change.levels, projects: one(level) })), { ...VARIANTS[variant] }, `${row} follows external ${level} ${variant}`);
      }
    }
  }
  // Own levels: a later change of the external row no longer reaches them.
  const own = changeLevels(DEFAULT_LEVELS, { row: 'local', ownLevels: true }).levels;
  const narrowed = changeLevels(own, { row: 'external', level: 'OPEN', variant: 'OFF' }).levels;
  assert.equal(decideFor('local', { levels: narrowed, projects: one('OPEN') }).decision, 'SENT');
  assert.equal(decideFor('internal', { levels: narrowed, projects: one('OPEN') }).decision, 'DENIED', 'internal still follows external');
});

// --- Gateway signatures and declared routes (decision Q) ---------------------

test('a declared route never moves a request off the external row; only a valid verdict of a registered gateway kind does', () => {
  // Generous rows for the declared clients, so a wrong row would show.
  let levels = DEFAULT_LEVELS;
  for (const row of ['internal', 'local']) levels = changeLevels(levels, { row, level: 'SEALED', variant: row === 'local' ? 'ALL' : 'NAMES' }).levels;
  const verdicts = [
    null,
    undefined,
    { status: 'missing' },
    { status: 'invalid', reason: 'BAD_SIGNATURE', kind: 'local' },
    { status: 'invalid', reason: 'REVOKED', kind: 'internal' },
    { status: 'VALID', kind: 'local' },
    { status: 'valid', kind: 'host-local' },
    { status: 'valid', kind: 'org-internal' },
    { status: 'valid', kind: 'LOCAL' },
    { status: 'valid', kind: 'constructor' },
    { status: 'valid', kind: '__proto__' },
    { status: 'valid' },
    'valid',
  ];
  for (const route of ['host-local', 'org-internal', 'HOST-LOCAL', ' org-internal ', { value: 'host-local' }, 'local', 'on-prem', '', null, 7]) {
    const declared = declarationOf({ route, model: 'qwen2.5:7b' });
    // Not even the declared route passed where the kind belongs.
    assert.equal(rowFor(CALLERS.MCP, declared.route), 'external', `declared ${JSON.stringify(route)}`);
    for (const verdict of verdicts) {
      const kind = gatewayKindOf(verdict);
      assert.equal(kind, null, `${JSON.stringify(verdict)} is no gateway kind`);
      assert.equal(rowFor(CALLERS.MCP, kind), 'external');
      const access = decideAccess({ levels, caller: CALLERS.MCP, gatewayKind: kind, projects: one('SEALED') });
      assert.deepEqual([access.row, access.decision, access.drafting], ['external', 'DENIED', false], `${JSON.stringify(route)} ${JSON.stringify(verdict)}`);
    }
  }
  // A valid signature counts for its registered kind, whatever route it signs.
  assert.equal(gatewayKindOf({ status: 'valid', kind: 'internal', route: 'host-local' }), 'internal');
  assert.equal(gatewayKindOf({ status: 'valid', kind: 'local', route: 'openrouter' }), 'local');
  assert.equal(decideAccess({ levels, caller: CALLERS.MCP, gatewayKind: 'internal', projects: one('SEALED') }).drafting, false, 'internal never drafts at SEALED');
  // The Rovo agent is the Rovo agent whatever gateway kind reaches it.
  assert.equal(rowFor(CALLERS.ROVO, 'local'), 'rovo');
  // Unknown callers are external, never Rovo.
  for (const caller of ['ROVO', 'Rovo', 'agent', '', null, undefined]) assert.equal(rowFor(caller, null), 'external', String(caller));
});

test('an unknown declared route is undeclared and counts as external', () => {
  for (const route of ['local', 'on-prem', 'host_local', 'org internal', 'host-local​', 'vendor', '', null, undefined, 42, {}, { value: 7 }]) {
    const parsed = parseRoute(route);
    assert.equal(parsed, UNDECLARED_ROUTE, JSON.stringify(route));
    assert.equal(routeClass(parsed), 'external');
  }
});

// --- Projects, levels and level changes --------------------------------------

test('an answer spanning two projects gets, for every client and pair of levels, exactly the flags both allow', () => {
  for (const row of ACCESS_ROWS) {
    for (const a of ACCESS_LEVELS) {
      for (const b of ACCESS_LEVELS) {
        const left = decideFor(row, { projects: one(a, '10') }).flags;
        const right = decideFor(row, { projects: one(b, '20') }).flags;
        const both = decideFor(row, { projects: [{ projectId: '10', level: a }, { projectId: '20', level: b }] });
        for (const flag of FLAGS) assert.equal(both.flags[flag], left[flag] && right[flag], `${row} ${a}+${b} ${flag}`);
        // Order does not matter.
        const swapped = decideFor(row, { projects: [{ projectId: '20', level: b }, { projectId: '10', level: a }] });
        assert.deepEqual(swapped.flags, both.flags);
      }
    }
  }
});

test('an adjustment that widens one project never widens an answer that also draws on a project that does not allow it', () => {
  const projectAccess = readProjectAccess({
    10: changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'local', level: 'SEALED', variant: 'ALL' }).value,
  });
  // Project 20 is OPEN; local follows external there (all three flags).
  const open = decideFor('local', { projectAccess, projects: [{ projectId: '10', level: 'SEALED' }, { projectId: '20', level: 'OPEN' }] });
  assert.equal(open.decision, 'SENT');
  // Project 30 is FILTERED: external gets code only, and so does local.
  const filtered = decideFor('local', { projectAccess, projects: [{ projectId: '10', level: 'SEALED' }, { projectId: '30', level: 'FILTERED' }] });
  assert.deepEqual([filtered.decision, filtered.drafting], ['MINIMIZED', false]);
  // A source that could not be read takes everything away.
  const unknown = decideFor('local', { projectAccess, projects: [{ projectId: '10', level: 'SEALED' }, { projectId: null, level: null }] });
  assert.deepEqual([unknown.decision, unknown.drafting, unknown.denial], ['DENIED', false, 'SOURCE_UNKNOWN']);
});

test('the same project listed twice at different levels gets what its stricter level allows', () => {
  const access = decideFor('external', { projects: [{ projectId: '10', level: 'OPEN' }, { projectId: '10', level: 'SEALED' }] });
  assert.equal(access.decision, 'DENIED');
  // Order does not matter, and the same level listed twice counts once.
  assert.equal(decideFor('external', { projects: [{ projectId: '10', level: 'SEALED' }, { projectId: '10', level: 'OPEN' }] }).decision, 'DENIED');
  assert.equal(decideFor('external', { projects: [{ projectId: '10', level: 'OPEN' }, { projectId: '10', level: 'OPEN' }] }).projects.length, 1);
  // An adjustment that widens the project at OPEN gives nothing that its SEALED entry does not allow.
  const projectAccess = readProjectAccess({
    10: changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'internal', level: 'OPEN', variant: 'ALL' }).value,
  });
  const mixed = decideFor('internal', { projectAccess, projects: [{ projectId: '10', level: 'OPEN' }, { projectId: '10', level: 'SEALED' }] });
  assert.equal(mixed.decision, 'DENIED');
  // A narrower grant at the stricter level wins over the wider one at the other.
  const narrow = readProjectAccess({
    10: changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'external', level: 'FILTERED', variant: 'OFF' }).value,
  });
  const narrowed = decideFor('external', { projectAccess: narrow, projects: [{ projectId: '10', level: 'OPEN' }, { projectId: '10', level: 'FILTERED' }] });
  assert.deepEqual([narrowed.decision, narrowed.denial], ['DENIED', 'PROJECT_OFF']);
});

test('a project without a level of its own follows the site default, and an unknown default counts as SEALED, never wider', () => {
  assert.equal(levelOf({}, '10'), 'FILTERED');
  assert.equal(levelOf({}, '10', 'OPEN'), 'OPEN');
  assert.equal(levelOf({ 20: 'OPEN' }, '10', 'SEALED'), 'SEALED');
  for (const bad of ['open', 'PUBLIC', '', 0, false, {}, 'constructor', 'toString', '__proto__']) {
    assert.equal(fallbackLevel(bad), 'SEALED', `default ${JSON.stringify(bad)}`);
    assert.equal(levelOf({}, '10', bad), 'SEALED', `project without a level, default ${JSON.stringify(bad)}`);
    assert.equal(levelOf({ 10: bad }, '10', 'OPEN'), 'SEALED', `stored ${JSON.stringify(bad)}`);
  }
  // As the actions build the projects: an unknown default gives every client what SEALED gives.
  for (const row of ACCESS_ROWS) {
    const level = levelOf({}, '10', 'PUBLIC');
    assert.deepEqual(flagsOf(decideFor(row, { projects: one(level) })), { ...VARIANTS[README_DEFAULTS[row].SEALED] }, row);
  }
  // A work item without a project: SEALED in the answer's text, and denied to every client.
  assert.equal(responseLevel({ itemProjectId: null, sourceProjectIds: [], levels: {}, fallback: 'OPEN' }), 'SEALED');
  for (const row of ACCESS_ROWS) assert.equal(decideFor(row, { projects: [{ projectId: null, level: null }] }).decision, 'DENIED', row);
});

test('a one-element array is not a privacy level and counts as SEALED', () => {
  assert.equal(isPrivacyLevel(['OPEN']), false);
  assert.equal(levelOf({ 10: ['OPEN'] }, '10'), 'SEALED');
  assert.equal(fallbackLevel(['OPEN']), 'SEALED');
});

test('stored adjustments whose level is an array are not valid, so the SEALED ceiling cannot be skipped', () => {
  assert.equal(parseProjectAccess({ level: ['SEALED'], clients: { external: { ...VARIANTS.ALL } } }), null);
  // The ceiling itself holds a level that is not one of the three names to the SEALED limits.
  for (const level of [['SEALED'], ['OPEN'], 'open', '', null, undefined, {}, 'constructor']) {
    assert.equal(isValidFlags('external', level, VARIANTS.ALL), false, `level ${JSON.stringify(level)}`);
    assert.equal(isValidFlags('external', level, VARIANTS.CODE), true, `level ${JSON.stringify(level)}`);
    assert.equal(isValidFlags('local', level, VARIANTS.ALL), true, `level ${JSON.stringify(level)}`);
  }
  assert.equal(isValidFlags('external', 'OPEN', VARIANTS.ALL), true);
});

test('adjustments made at a level are not in force after the project moves to another, and the reset lists the project', () => {
  // OPEN project 10 switched external clients off; it moves to FILTERED.
  const set = changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'external', level: 'OPEN', variant: 'OFF', projectKey: 'PAY' }).value;
  const projectAccess = readProjectAccess({ 10: set });
  assert.equal(decideFor('external', { projectAccess, projects: one('OPEN') }).decision, 'DENIED');
  assert.equal(adjustmentsAt(projectAccess, '10', 'FILTERED'), null);
  const moved = decideFor('external', { projectAccess, projects: one('FILTERED') });
  assert.deepEqual([moved.decision, moved.source], ['MINIMIZED', 'level'], 'the FILTERED defaults, not the OPEN adjustment');
  assert.deepEqual(adjustmentsToReset({ 10: set }, { levelBefore: () => 'OPEN', levelNow: () => 'FILTERED' }), [{ projectId: '10', projectKey: 'PAY', level: 'FILTERED' }]);
  // A widening made at OPEN never survives a move to SEALED.
  const wide = readProjectAccess({ 10: changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'internal', level: 'OPEN', variant: 'ALL' }).value });
  assert.equal(decideFor('internal', { projectAccess: wide, projects: one('SEALED') }).decision, 'DENIED');
  // A project that follows the default level: the default moves, its adjustments go with it.
  assert.deepEqual(adjustmentsToReset({ 10: set }, { levelBefore: () => 'OPEN', levelNow: () => 'SEALED' }).map((entry) => entry.projectId), ['10']);
  // A level that cannot be read now resets nothing (and decides nothing: the project is unknown).
  assert.deepEqual(adjustmentsToReset({ 10: set }, { levelBefore: () => 'OPEN', levelNow: () => 'PUBLIC' }), []);
});

test('a project ID that names an Object prototype property is never read as adjustments that grant something', () => {
  for (const projectId of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    for (const row of ACCESS_ROWS) {
      for (const level of ACCESS_LEVELS) {
        const access = decideFor(row, { projectAccess: readProjectAccess({}), projects: one(level, projectId) });
        assert.ok(!exceeds(access.flags, VARIANTS[README_DEFAULTS[row][level]]), `${projectId} ${row} ${level}`);
      }
    }
  }
});

// --- Malformed settings never widen ------------------------------------------

test('a malformed AI access table refuses every AI request with SETTING_INVALID and takes no slot', async () => {
  const withoutLocal = defaultLevels();
  delete withoutLocal.local;
  const internalText = defaultLevels();
  internalText.internal = { ...internalText.external, SEALED: { ...VARIANTS.TEXT } };
  const bad = [
    null, 'ALL', [], {}, 42,
    { ...DEFAULT_LEVELS, local: undefined },
    withoutLocal,
    { ...DEFAULT_LEVELS, robot: null },
    { ...DEFAULT_LEVELS, external: null },
    { ...DEFAULT_LEVELS, rovo: { OPEN: 'ALL', FILTERED: 'ALL', SEALED: 'CODE' } },
    { ...DEFAULT_LEVELS, external: { open: VARIANTS.ALL, filtered: VARIANTS.CODE, sealed: VARIANTS.OFF } },
    { ...DEFAULT_LEVELS, external: { ...DEFAULT_LEVELS.external, PUBLIC: VARIANTS.ALL } },
    { ...DEFAULT_LEVELS, external: { OPEN: VARIANTS.ALL, FILTERED: VARIANTS.CODE } },
    { ...DEFAULT_LEVELS, external: { ...DEFAULT_LEVELS.external, SEALED: { allowed: 1, names: 0, text: 0 } } },
    { ...DEFAULT_LEVELS, external: { ...DEFAULT_LEVELS.external, SEALED: { allowed: false, names: true, text: false } } },
    { ...DEFAULT_LEVELS, external: { ...DEFAULT_LEVELS.external, FILTERED: { allowed: true, names: false, text: false, extra: true } } },
    { ...DEFAULT_LEVELS, external: { ...DEFAULT_LEVELS.external, FILTERED: { allowed: 'true', names: false, text: false } } },
    JSON.parse(`{"rovo":${JSON.stringify(DEFAULT_LEVELS.rovo)},"external":${JSON.stringify(DEFAULT_LEVELS.external)},"internal":null,"local":null,"__proto__":null}`),
    internalText,
    UNREADABLE,
  ];
  for (const value of bad) {
    const state = aiSettingsState({ aiAccessLevels: value });
    assert.deepEqual(state.invalid, ['aiAccessLevels'], JSON.stringify(value));
    for (const row of ACCESS_ROWS) {
      const store = counter();
      const verdict = await ask(state, row, store);
      assert.deepEqual([verdict.allowed, verdict.reason], [false, 'SETTING_INVALID'], `${row} ${JSON.stringify(value)}`);
      assert.equal(store.calls, 0, 'no slot');
    }
  }
  // A malformed first table (cells) refuses the same way while no level table is stored.
  for (const cells of [{ rovo: { OPEN: 'DRAFTS', FILTERED: 'DRAFTS', SEALED: 'FULL' }, external: { OPEN: 'DRAFTS', FILTERED: 'CODE', SEALED: 'OFF' }, internal: null, local: null },
    { rovo: null, external: null, internal: null, local: null }, 'DRAFTS', UNREADABLE]) {
    assert.deepEqual(aiSettingsState({ aiAccess: cells }).invalid, ['aiAccess'], JSON.stringify(cells));
  }
});

test('malformed adjustments of one project deny that project to every client and leave the other projects as the level gives them', () => {
  const bad = [
    UNREADABLE, null, 'OPEN', [], {},
    { level: 'OPEN' },
    { level: 'open', clients: {} },
    { level: 'PUBLIC', clients: { external: { ...VARIANTS.ALL } } },
    { level: 'OPEN', clients: [] },
    { level: 'OPEN', clients: { robot: { ...VARIANTS.ALL } } },
    { level: 'OPEN', clients: { external: 'ALL' } },
    { level: 'OPEN', clients: { external: { allowed: true, names: true } } },
    { level: 'OPEN', clients: { external: { allowed: 1, names: 1, text: 1 } } },
    { level: 'OPEN', clients: { external: { allowed: false, names: false, text: true } } },
    { level: 'OPEN', clients: {}, projectKey: null },
    { level: 'OPEN', clients: {}, projectKey: 'P'.repeat(65) },
    { level: 'OPEN', clients: {}, extra: true },
    JSON.parse('{"level":"OPEN","clients":{"__proto__":{"allowed":true,"names":true,"text":true}}}'),
  ];
  for (const value of bad) {
    const state = aiSettingsState({}, { 10: value });
    assert.deepEqual([state.invalid, state.invalidProjects], [[], ['10']], JSON.stringify(value));
    for (const row of ACCESS_ROWS) {
      for (const level of ACCESS_LEVELS) {
        const access = decideFor(row, { levels: state.levels, projectAccess: state.projectAccess, projects: one(level, '10') });
        assert.deepEqual([access.decision, access.drafting, access.denial], ['DENIED', false, 'PROJECT_SETTING_INVALID'], `${row} ${level} ${JSON.stringify(value)}`);
        const other = decideFor(row, { levels: state.levels, projectAccess: state.projectAccess, projects: one(level, '20') });
        assert.deepEqual(flagsOf(other), { ...VARIANTS[README_DEFAULTS[row][level]] });
      }
    }
  }
});

test('a stale adjustment keeps a client from being switched off, yet the request about that project is still denied', async () => {
  let off = DEFAULT_LEVELS;
  for (const level of ACCESS_LEVELS) off = changeLevels(off, { row: 'rovo', level, variant: 'OFF' }).levels;
  // Made at OPEN; the project is FILTERED now and the reset did not happen.
  const state = aiSettingsState({ aiAccessLevels: off }, { 10: changeProjectAccess(null, { levels: off, row: 'rovo', level: 'OPEN', variant: 'ALL' }).value });
  assert.equal(rowDisabled(state.levels, 'rovo', state.projectAccess), false);
  const store = counter();
  assert.deepEqual(await ask(state, 'rovo', store), { allowed: true, row: 'rovo' });
  assert.equal(store.calls, 1, 'it takes a slot');
  const access = decideFor('rovo', { levels: state.levels, projectAccess: state.projectAccess, projects: one('FILTERED') });
  assert.equal(access.decision, 'DENIED');
});

// --- The main switch, the client switches and the daily limit ----------------

test('the main switch off refuses every client before anything else, takes no slot, whatever the table or projects allow', async () => {
  const levels = changeLevels(DEFAULT_LEVELS, { row: 'local', level: 'SEALED', variant: 'ALL' }).levels;
  const projects = { 10: changeProjectAccess(null, { levels, row: 'external', level: 'FILTERED', variant: 'ALL' }).value };
  const state = aiSettingsState({ aiEnabled: false, aiDailyCap: 5, aiAccessLevels: levels }, projects);
  for (const row of ACCESS_ROWS) {
    const store = counter();
    assert.deepEqual(await ask(state, row, store), { allowed: false, reason: 'DISABLED', scope: 'all' }, row);
    assert.equal(store.calls, 0);
  }
  assert.equal(refusalText({ reason: 'DISABLED', scope: 'all' }),
    'AI assistants are disabled by the Jira administrator. The Lessonlock panel on the work item in Jira works without AI.');
});

test('a main switch that is not a boolean refuses every client as an invalid setting, never as on', async () => {
  for (const value of ['false', 'true', 0, 1, null, 'off', {}, [], UNREADABLE]) {
    const state = aiSettingsState({ aiEnabled: value });
    assert.deepEqual(state.invalid, ['aiEnabled'], JSON.stringify(value));
    for (const row of ACCESS_ROWS) {
      const store = counter();
      assert.deepEqual(await ask(state, row, store), { allowed: false, reason: 'SETTING_INVALID', settings: ['aiEnabled'] });
      assert.equal(store.calls, 0);
    }
  }
});

test('a client Off at every level is switched off alone; the declared rows that follow it are switched off with it', async () => {
  for (const target of ACCESS_ROWS) {
    let levels = DEFAULT_LEVELS;
    for (const level of ACCESS_LEVELS) levels = changeLevels(levels, { row: target, level, variant: 'OFF' }).levels;
    const state = aiSettingsState({ aiAccessLevels: levels });
    for (const row of ACCESS_ROWS) {
      const followsTarget = target === 'external' && (row === 'internal' || row === 'local');
      const off = row === target || followsTarget;
      const verdict = switchVerdict(state, CLIENTS[row].caller, CLIENTS[row].gatewayKind);
      assert.deepEqual(verdict, off ? { allowed: false, reason: 'DISABLED', scope: row } : { allowed: true, row }, `${target} off → ${row}`);
    }
  }
  // The old A2 switches mean the same while no table is stored, and nothing once one is.
  const noMcp = aiSettingsState({ aiMcpEnabled: false });
  for (const row of ['external', 'internal', 'local']) assert.equal((await ask(noMcp, row)).reason, 'DISABLED', row);
  assert.equal((await ask(noMcp, 'rovo')).allowed, true);
  const noRovo = aiSettingsState({ aiRovoEnabled: false });
  assert.equal((await ask(noRovo, 'rovo')).reason, 'DISABLED');
  assert.equal((await ask(noRovo, 'external')).allowed, true);
  const replaced = aiSettingsState({ aiMcpEnabled: false, aiAccessLevels: defaultLevels() });
  assert.equal((await ask(replaced, 'external')).allowed, true, 'the level table replaces the A2 switches');
});

test('a daily limit of N lets exactly N requests through and refuses the next with CAP, for N from 1 to 5', async () => {
  for (let cap = 1; cap <= 5; cap += 1) {
    const state = aiSettingsState({ aiDailyCap: cap });
    const store = counter();
    for (let index = 0; index < cap; index += 1) {
      assert.equal((await ask(state, ACCESS_ROWS[index % 4], store)).allowed, true, `request ${index + 1} of ${cap}`);
    }
    for (const row of ACCESS_ROWS) {
      assert.deepEqual(await ask(state, row, store), { allowed: false, reason: 'CAP', cap }, `${row} beyond ${cap}`);
    }
    assert.equal(store.used, cap, 'refused requests take no slot');
    assert.ok(store.limits.every((limit) => limit === cap));
  }
  // The maximum is a valid cap and is the reservation's limit.
  const top = counter(MAX_DAILY_CAP - 1);
  const state = aiSettingsState({ aiDailyCap: MAX_DAILY_CAP });
  assert.equal((await ask(state, 'external', top)).allowed, true);
  assert.equal((await ask(state, 'external', top)).reason, 'CAP');
});

test('a daily limit of 0 or none stored means no limit: the reservation still counts, up to the largest limit', async () => {
  for (const stored of [{}, { aiDailyCap: 0 }]) {
    const store = counter(1_000_000);
    assert.deepEqual(await ask(aiSettingsState(stored), 'rovo', store), { allowed: true, row: 'rovo' });
    assert.deepEqual(store.limits, [NO_LIMIT]);
  }
});

test('a daily limit that is not a whole number from 0 to the maximum refuses every request as an invalid setting, never as no limit', async () => {
  for (const cap of [-1, -0.5, 1.5, NaN, Infinity, -Infinity, MAX_DAILY_CAP + 1, '5', '0', '', null, true, false, [], [3], {}, UNREADABLE]) {
    const state = aiSettingsState({ aiDailyCap: cap });
    assert.deepEqual(state.invalid, ['aiDailyCap'], String(cap));
    for (const row of ACCESS_ROWS) {
      const store = counter();
      assert.deepEqual(await ask(state, row, store), { allowed: false, reason: 'SETTING_INVALID', settings: ['aiDailyCap'] }, `${row} ${String(cap)}`);
      assert.equal(store.calls, 0);
    }
  }
});

test('the order of refusals: an invalid setting before the main switch, the switches before the limit', async () => {
  const store = counter(10);
  assert.equal((await ask(aiSettingsState({ aiEnabled: false, aiDailyCap: -1 }), 'rovo', store)).reason, 'SETTING_INVALID');
  assert.equal((await ask(aiSettingsState({ aiEnabled: false, aiDailyCap: 1 }), 'rovo', store)).reason, 'DISABLED');
  assert.equal(store.calls, 0);
  assert.equal((await ask(aiSettingsState({ aiDailyCap: 1 }), 'rovo', store)).reason, 'CAP');
  assert.equal(store.calls, 1);
});

// --- What each decision discloses --------------------------------------------

const ACCOUNT = 'acct-test-0001';
const NAMES = [lockTimeout.title, rollbackPlan.title, replicaLag.title, cacheLesson.title,
  'Migration sets lock_timeout', 'rollback-plan', 'Replica lag checked', 'Cache warmed', 'payments-db', 'checkout-cache'];

// One evaluation per gate code, with account IDs on everything that may carry one.
const withAccounts = (lesson) => ({ ...lesson, proposedBy: ACCOUNT, accountId: ACCOUNT, checks: lesson.checks.map((check) => ({ ...check, accountId: ACCOUNT })) });
const attestation = (id, checkId) => ({ id, checkId, accountId: ACCOUNT, evidence: `attested by ${ACCOUNT}` });
const evaluations = () => {
  const item = pay48();
  // The component checkout-cache is added after the approval.
  const widened = pay48({ components: ['payments-db', 'checkout-cache'] });
  const lessons = [lockTimeout, rollbackPlan].map(withAccounts);
  const done = [attestation('A1', 'C1')];
  const base = evaluate({ item, lessons, attestations: done, versions: { 'payments-db': 2 } });
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', approvedBy: ACCOUNT, accountId: ACCOUNT, stamp: buildStamp(base) };
  return {
    NO_LESSONS: evaluate({ item, lessons: [] }),
    CHECKS_OPEN: evaluate({ item, lessons }),
    APPROVAL_MISSING: base,
    CLEARED: evaluate({ item, lessons, attestations: done, clearance, versions: { 'payments-db': 2 } }),
    KNOWLEDGE_CHANGED: evaluate({ item, lessons: [...lessons, withAccounts(replicaLag)], attestations: done, clearance, versions: { 'payments-db': 3 } }),
    SCOPE_CHANGED: evaluate({ item: widened, lessons: [...lessons, withAccounts(cacheLesson)], attestations: done, clearance, versions: { 'payments-db': 2 } }),
    EVIDENCE_CHANGED: evaluate({ item, lessons, attestations: [attestation('A2', 'C1')], clearance, versions: { 'payments-db': 2 } }),
    OVERRIDDEN: evaluate({ item, lessons, override: { id: 'O1', expiresAt: '2026-11-21T11:00:00Z' } }),
  };
};

test('every gate state builds the evaluation it names, so the disclosure tests below cover each', () => {
  for (const [code, evaluation] of Object.entries(evaluations())) assert.equal(evaluation.gate.code, code);
});

test('no answer carries an account ID or evidence text, at any decision and gate state', () => {
  for (const [code, evaluation] of Object.entries(evaluations())) {
    for (const decision of Object.values(DECISIONS)) {
      for (const level of ACCESS_LEVELS) {
        const text = answerFor({ decision, evaluation, level });
        assert.ok(!text.includes(ACCOUNT), `${code} ${decision} ${level}`);
        assert.ok(!text.includes('attested by'), `${code} ${decision} ${level}: evidence`);
      }
    }
  }
});

test('a summary without names reveals the key, the code, the stamp hash and counts, and no lesson, check or component name', () => {
  for (const [code, evaluation] of Object.entries(evaluations())) {
    const text = answerFor({ decision: DECISIONS.MINIMIZED, evaluation, level: 'SEALED' });
    const minimal = JSON.parse(text);
    assert.equal(minimal.issueKey, 'PAY-48');
    assert.equal(minimal.transition.code, code);
    assert.equal(minimal.counts.lessons, evaluation.lessons.length);
    for (const name of NAMES) assert.ok(!text.includes(name), `${code}: "${name}"`);
    const stamp = evaluation.clearance.stampHash;
    if (stamp) {
      assert.equal(minimal.approval.stamp, stamp, `${code}: the stamp hash`);
      assert.ok(minimal.withheld.includes(stamp));
    } else {
      assert.equal(minimal.approval.stamp, null);
    }
  }
});

test('a denied answer reveals the key and the level only: no code, no stamp hash, no names', () => {
  for (const [code, evaluation] of Object.entries(evaluations())) {
    const text = answerFor({ decision: DECISIONS.DENIED, evaluation, level: 'SEALED' });
    assert.match(text, /PAY-48/);
    assert.match(text, /SEALED/);
    assert.ok(!text.includes(code), code);
    if (evaluation.clearance.stampHash) assert.ok(!text.includes(evaluation.clearance.stampHash), `${code}: stamp`);
    for (const name of NAMES) assert.ok(!text.includes(name), `${code}: "${name}"`);
  }
  // An unknown decision is answered as denied.
  const evaluation = evaluations().CLEARED;
  for (const decision of ['sent', 'FULL', undefined, null]) {
    assert.equal(answerFor({ decision, evaluation, level: 'OPEN' }), answerFor({ decision: DECISIONS.DENIED, evaluation, level: 'OPEN' }), String(decision));
  }
});

test('at SEALED by default the Rovo agent gets the stamp hash without names, an external client nothing, an internal model with names the full status', () => {
  const evaluation = evaluations().KNOWLEDGE_CHANGED;
  const stamp = evaluation.clearance.stampHash;
  assert.match(stamp, /^[0-9a-f]{12}$/);
  const textFor = (row, levels = DEFAULT_LEVELS) => answerFor({ decision: decideFor(row, { levels, projects: one('SEALED') }).decision, evaluation, level: 'SEALED' });
  const rovo = textFor('rovo');
  assert.ok(rovo.includes(stamp));
  for (const name of NAMES) assert.ok(!rovo.includes(name), `rovo: "${name}"`);
  for (const row of ['external', 'internal', 'local']) {
    const text = textFor(row);
    assert.ok(!text.includes(stamp), `${row}: denied, no stamp`);
    assert.match(text, /^Lessonlock does not share anything about PAY-48/);
  }
  const internal = textFor('internal', changeLevels(DEFAULT_LEVELS, { row: 'internal', level: 'SEALED', variant: 'NAMES' }).levels);
  assert.ok(internal.includes(lockTimeout.title) && internal.includes(stamp));
  assert.ok(!internal.includes(ACCOUNT));
});

test('Code + text drafts without the names in a status answer', () => {
  const levels = changeLevels(DEFAULT_LEVELS, { row: 'external', level: 'FILTERED', variant: 'TEXT' }).levels;
  const access = decideFor('external', { levels, projects: one('FILTERED') });
  assert.deepEqual([access.decision, access.drafting], ['MINIMIZED', true]);
  const text = answerFor({ decision: access.decision, evaluation: evaluations().CHECKS_OPEN, level: 'FILTERED' });
  for (const name of NAMES) assert.ok(!text.includes(name), `"${name}"`);
});
