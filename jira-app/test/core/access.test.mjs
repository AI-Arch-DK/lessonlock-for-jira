import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accessDetail,
  ACCESS_LEVELS,
  ACCESS_ROWS,
  adjustmentsAt,
  adjustmentsToReset,
  allowedVariants,
  changeLevels,
  changeProjectAccess,
  decideAccess,
  DEFAULT_LEVELS,
  defaultLevels,
  FOLLOW,
  isValidLevels,
  levelsFromCells,
  levelsFromLegacy,
  parseProjectAccess,
  readProjectAccess,
  rowDisabled,
  rowFor,
  VARIANTS,
  variantOf,
} from '../../src/core/access.js';
import { aiSettingsState, decideAiRequest, UNREADABLE } from '../../src/core/aicontrols.js';
import { describeAudit } from '../../src/core/audit.js';

// The disclosure and drafting rules before decision P (core/disclosure.js
// MATRIX and core/draft.js DRAFTING as they were), the reference for the
// defaults.
const OLD_STATUS = {
  rovo: { OPEN: 'SENT', FILTERED: 'SENT', SEALED: 'MINIMIZED' },
  mcp: { OPEN: 'SENT', FILTERED: 'MINIMIZED', SEALED: 'DENIED' },
};
const OLD_DRAFTING = {
  rovo: { OPEN: true, FILTERED: true, SEALED: false },
  mcp: { OPEN: true, FILTERED: false, SEALED: false },
};
// The gateway kinds a request may be decided as (decision Q): none (an
// external client, whatever route it declares), or a valid signature of a
// gateway registered as on the user's machine or inside the organisation.
const KINDS = [null, 'local', 'internal'];

// The first AI access table (cells), with its defaults.
const FIRST_TABLE = {
  rovo: { OPEN: 'DRAFTS', FILTERED: 'DRAFTS', SEALED: 'CODE' },
  external: { OPEN: 'DRAFTS', FILTERED: 'CODE', SEALED: 'OFF' },
  internal: null,
  local: null,
};

const one = (level, projectId = '10') => [{ projectId, level }];
const decide = ({ levels = DEFAULT_LEVELS, projectAccess = {}, caller = 'mcp', gatewayKind = null, projects }) =>
  decideAccess({ levels, projectAccess, caller, gatewayKind, projects });
// Projects' adjustments as the gate reads them.
const adjusted = (sets) => readProjectAccess(sets);
const adjust = (row, level, variant, levels = DEFAULT_LEVELS) => changeProjectAccess(null, { levels, row, level, variant }).value;

test('P: the level defaults reproduce the old matrix level for level, for every kind of MCP client', () => {
  for (const level of ACCESS_LEVELS) {
    const rovo = decide({ caller: 'rovo', projects: one(level) });
    assert.equal(rovo.decision, OLD_STATUS.rovo[level], `rovo ${level}`);
    assert.equal(rovo.drafting, OLD_DRAFTING.rovo[level], `rovo drafting ${level}`);
    assert.equal(rovo.widened, null);
    for (const gatewayKind of KINDS) {
      const mcp = decide({ gatewayKind, projects: one(level) });
      assert.equal(mcp.decision, OLD_STATUS.mcp[level], `mcp ${gatewayKind} ${level}`);
      assert.equal(mcp.drafting, OLD_DRAFTING.mcp[level], `mcp drafting ${gatewayKind} ${level}`);
      assert.equal(mcp.widened, null, 'a fresh installation widens nothing');
      assert.equal(mcp.source, 'level');
    }
  }
});

test('P: the five combinations; names and text need access', () => {
  assert.deepEqual(Object.keys(VARIANTS), ['OFF', 'CODE', 'NAMES', 'TEXT', 'ALL']);
  assert.equal(variantOf({ allowed: true, names: false, text: true }), 'TEXT');
  for (const bad of [{ allowed: false, names: true, text: false }, { allowed: false, names: false, text: true }, { allowed: 'yes', names: false, text: false },
    { allowed: true, names: false }, { allowed: true, names: false, text: false, extra: true }, null, [], 'ALL']) {
    assert.equal(variantOf(bad), null, JSON.stringify(bad));
  }
  // Code + text: drafting, without the names in a status answer.
  const levels = changeLevels(DEFAULT_LEVELS, { row: 'external', level: 'FILTERED', variant: 'TEXT' }).levels;
  const text = decide({ levels, projects: one('FILTERED') });
  assert.deepEqual([text.decision, text.drafting], ['MINIMIZED', true]);
});

test('Q: the client comes from the caller and a valid gateway signature, never from the declared route', () => {
  assert.equal(rowFor('rovo', 'local'), 'rovo');
  assert.equal(rowFor('mcp', 'local'), 'local');
  assert.equal(rowFor('mcp', 'internal'), 'internal');
  // A declared route is not a gateway kind: it decides nothing.
  for (const declared of ['host-local', 'org-internal', 'vendor-api', 'openrouter', 'huggingface', 'undeclared', undefined, null]) {
    assert.equal(rowFor('mcp', declared), 'external', String(declared));
  }
});

test('P: a declared row that is null follows the external row; one of its own may give more, and says so', () => {
  const external = changeLevels(DEFAULT_LEVELS, { row: 'external', level: 'OPEN', variant: 'NAMES' }).levels;
  assert.deepEqual(decide({ levels: external, gatewayKind: 'local', projects: one('OPEN') }).flags, VARIANTS.NAMES);
  const local = changeLevels(DEFAULT_LEVELS, { row: 'local', level: 'SEALED', variant: 'ALL' }).levels;
  const sealed = decide({ levels: local, gatewayKind: 'local', projects: one('SEALED') });
  assert.deepEqual([sealed.decision, sealed.drafting, sealed.widened, sealed.source], ['SENT', true, 'local', 'level']);
  assert.equal(decide({ levels: local, gatewayKind: 'local', projects: one('OPEN') }).widened, null, 'the same as external at OPEN');
  const plain = decide({ levels: local, projects: one('SEALED') });
  assert.deepEqual([plain.decision, plain.widened], ['DENIED', null]);
});

test('P: a project adjusts its AI access within its level, client by client', () => {
  // PAY is SEALED: a model on the user's machine may get everything there.
  const pay = changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'local', level: 'SEALED', variant: 'ALL', projectKey: 'PAY' });
  assert.equal(pay.ok, true);
  assert.deepEqual(pay.value, { level: 'SEALED', projectKey: 'PAY', clients: { local: { ...VARIANTS.ALL } } });
  assert.deepEqual([pay.from, pay.to, pay.levelVariant], [FOLLOW, 'ALL', 'OFF']);
  const projectAccess = adjusted({ 10: pay.value });
  const local = decide({ projectAccess, gatewayKind: 'local', projects: one('SEALED') });
  assert.deepEqual([local.decision, local.drafting, local.source, local.widened], ['SENT', true, 'adjusted', 'adjusted']);
  assert.deepEqual(local.projects, [{ projectId: '10', level: 'SEALED', source: 'adjusted' }]);
  // Other clients of PAY and other projects still follow the level table.
  assert.equal(decide({ projectAccess, projects: one('SEALED') }).decision, 'DENIED');
  assert.equal(decide({ projectAccess, gatewayKind: 'local', projects: one('SEALED', '20') }).decision, 'DENIED');
  // An OPEN project switches external clients off: refused with the reason.
  const off = adjusted({ 30: adjust('external', 'OPEN', 'OFF') });
  const refused = decide({ projectAccess: off, projects: one('OPEN', '30') });
  assert.deepEqual([refused.decision, refused.denial, refused.draftDenial], ['DENIED', 'PROJECT_OFF', 'PROJECT_OFF']);
  // A narrower adjustment is no widening; the text alone is refused with its reason.
  const names = adjusted({ 30: adjust('rovo', 'OPEN', 'NAMES') });
  const rovo = decide({ projectAccess: names, caller: 'rovo', projects: one('OPEN', '30') });
  assert.deepEqual([rovo.decision, rovo.drafting, rovo.widened, rovo.draftDenial], ['SENT', false, null, 'PROJECT_NO_TEXT']);
  // Back to the level: FOLLOW for the last adjusted client removes the row.
  const back = changeProjectAccess(projectAccess[10], { levels: DEFAULT_LEVELS, row: 'local', level: 'SEALED', variant: FOLLOW });
  assert.deepEqual([back.ok, back.value, back.from], [true, null, 'ALL']);
});

test('P: SEALED limits — offered, checked on saving and on reading, for the level table and for projects', () => {
  assert.deepEqual(allowedVariants('rovo', 'SEALED'), ['OFF', 'CODE']);
  assert.deepEqual(allowedVariants('external', 'SEALED'), ['OFF', 'CODE']);
  assert.deepEqual(allowedVariants('internal', 'SEALED'), ['OFF', 'CODE', 'NAMES']);
  assert.deepEqual(allowedVariants('local', 'SEALED'), ['OFF', 'CODE', 'NAMES', 'TEXT', 'ALL']);
  assert.deepEqual(allowedVariants('external', 'FILTERED'), ['OFF', 'CODE', 'NAMES', 'TEXT', 'ALL']);

  for (const [row, variant] of [['rovo', 'NAMES'], ['rovo', 'TEXT'], ['external', 'ALL'], ['external', 'NAMES'], ['internal', 'TEXT'], ['internal', 'ALL']]) {
    const level = changeLevels(DEFAULT_LEVELS, { row, level: 'SEALED', variant });
    assert.deepEqual([level.ok, level.code], [false, 'ACCESS_NOT_ALLOWED'], `level table ${row} ${variant}`);
    assert.ok(level.message.length > 20);
    const project = changeProjectAccess(null, { levels: DEFAULT_LEVELS, row, level: 'SEALED', variant });
    assert.deepEqual([project.ok, project.code], [false, 'ACCESS_NOT_ALLOWED'], `project ${row} ${variant}`);
    // Stored anyway (by hand, or an older bug): fails closed on reading.
    const storedLevels = defaultLevels();
    storedLevels[row] = { ...(storedLevels[row] ?? storedLevels.external), SEALED: { ...VARIANTS[variant] } };
    assert.equal(isValidLevels(storedLevels), false);
    assert.deepEqual(aiSettingsState({ aiAccessLevels: storedLevels }).invalid, ['aiAccessLevels'], 'the whole site refuses');
    const storedProject = { level: 'SEALED', clients: { [row]: { ...VARIANTS[variant] } } };
    assert.equal(parseProjectAccess(storedProject), null);
    const state = aiSettingsState({}, { 10: storedProject });
    assert.deepEqual([state.invalid, state.invalidProjects], [[], ['10']]);
    // That project allows nothing, to anyone, with the reason; others are untouched.
    for (const caller of ['rovo', 'mcp']) {
      const refused = decide({ projectAccess: state.projectAccess, caller, gatewayKind: 'local', projects: one('SEALED') });
      assert.deepEqual([refused.decision, refused.denial], ['DENIED', 'PROJECT_SETTING_INVALID'], `${caller} ${row} ${variant}`);
    }
    assert.equal(decide({ projectAccess: state.projectAccess, caller: 'rovo', projects: one('SEALED', '20') }).decision, 'MINIMIZED');
  }
  assert.equal(changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'internal', level: 'SEALED', variant: 'NAMES' }).ok, true);
  for (const bad of [null, [], {}, { ...DEFAULT_LEVELS, extra: null }, { ...DEFAULT_LEVELS, rovo: null }, { ...DEFAULT_LEVELS, external: { OPEN: 'ALL', FILTERED: 'OFF', SEALED: 'OFF' } }]) {
    assert.equal(isValidLevels(bad), false, JSON.stringify(bad));
  }
  assert.equal(isValidLevels(DEFAULT_LEVELS), true);
  for (const bad of [UNREADABLE, null, 'SEALED', { level: 'PUBLIC', clients: {} }, { level: 'OPEN' }, { level: 'OPEN', clients: { robot: { ...VARIANTS.ALL } } },
    { level: 'OPEN', clients: {}, extra: 1 }, { level: 'OPEN', projectKey: 7, clients: {} }]) {
    assert.equal(readProjectAccess({ 10: bad })[10].ok, false, JSON.stringify(bad));
  }
});

test('P: an answer that spans projects gets, flag by flag, what every one allows; a project that cannot be read allows nothing', () => {
  // A lesson learned in OPEN project 20 applies to a work item of OPEN project 10.
  const both = [{ projectId: '10', level: 'OPEN' }, { projectId: '20', level: 'OPEN' }];
  assert.equal(decide({ projects: both }).decision, 'SENT');
  // Project 20 withholds the names from external clients: code only for the answer.
  const projectAccess = adjusted({ 20: adjust('external', 'OPEN', 'TEXT') });
  const answer = decide({ projectAccess, projects: both });
  assert.deepEqual(answer.flags, VARIANTS.TEXT);
  assert.deepEqual([answer.decision, answer.source], ['MINIMIZED', 'adjusted']);
  assert.deepEqual(answer.projects.map((project) => project.source), ['level', 'adjusted']);
  // Levels mix as before: a SEALED source project withholds what SEALED withholds.
  assert.equal(decide({ caller: 'rovo', projects: [{ projectId: '10', level: 'OPEN' }, { projectId: '30', level: 'SEALED' }] }).decision, 'MINIMIZED');
  // A source that could not be read: no for every flag, with the reason.
  const unknown = decide({ caller: 'rovo', projects: [{ projectId: '10', level: 'OPEN' }, { projectId: null, level: null }] });
  assert.deepEqual([unknown.decision, unknown.denial], ['DENIED', 'SOURCE_UNKNOWN']);
  // No project at all counts as unreadable; the same project twice counts once.
  assert.equal(decide({ caller: 'rovo', projects: [] }).decision, 'DENIED');
  assert.equal(decide({ projects: [...both, { projectId: '10', level: 'OPEN' }] }).projects.length, 2);
  // An adjustment widens only its own project: AND keeps the stricter one.
  const widened = adjusted({ 10: adjust('external', 'FILTERED', 'ALL') });
  assert.deepEqual(decide({ projectAccess: widened, projects: one('FILTERED') }).widened, 'adjusted');
  const mixed = decide({ projectAccess: widened, projects: [{ projectId: '10', level: 'FILTERED' }, { projectId: '20', level: 'FILTERED' }] });
  assert.deepEqual([mixed.decision, mixed.widened], ['MINIMIZED', null]);
});

test('P: adjustments are in force only at the level they were made at; a level change resets them', () => {
  const set = changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'local', level: 'SEALED', variant: 'ALL', projectKey: 'PAY' }).value;
  const projectAccess = adjusted({ 10: set });
  assert.ok(adjustmentsAt(projectAccess, '10', 'SEALED'));
  assert.equal(adjustmentsAt(projectAccess, '10', 'FILTERED'), null, 'made at SEALED, not in force at FILTERED');
  // The project moved to FILTERED without the reset (a race): the level table decides.
  const moved = decide({ projectAccess, gatewayKind: 'local', projects: one('FILTERED') });
  assert.deepEqual([moved.decision, moved.drafting, moved.source], ['MINIMIZED', false, 'level']);

  // PAY (10) moves from SEALED to OPEN: reset to the OPEN defaults.
  assert.deepEqual(adjustmentsToReset({ 10: set }, { levelBefore: () => 'SEALED', levelNow: () => 'OPEN' }), [{ projectId: '10', projectKey: 'PAY', level: 'OPEN' }]);
  assert.deepEqual(adjustmentsToReset({ 10: set }, { levelBefore: () => 'SEALED', levelNow: () => 'SEALED' }), [], 'the same level: kept');
  // The default level moves from SEALED to FILTERED: 10 and 30 follow it,
  // 20 and 40 have SEALED of their own. 30 and 40 hold sets that are not valid.
  const invalid = { level: 'SEALED', clients: { external: { ...VARIANTS.ALL } } };
  const stored = { 10: set, 20: set, 30: invalid, 40: UNREADABLE };
  const levelsNow = { 10: 'FILTERED', 20: 'SEALED', 30: 'FILTERED', 40: 'SEALED' };
  const reset = adjustmentsToReset(stored, { levelBefore: () => 'SEALED', levelNow: (id) => levelsNow[id] });
  assert.deepEqual(reset.map((entry) => entry.projectId), ['10', '30'], 'moved projects reset; an unmoved one keeps even a set that is not valid');
  // A valid set left over at another level is cleared too; it was not in force.
  assert.deepEqual(adjustmentsToReset({ 20: set }, { levelBefore: () => 'OPEN', levelNow: () => 'OPEN' }).map((entry) => entry.projectId), ['20']);
  const line = (detail) => describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'projectAiAccess', projectId: '10', projectKey: 'PAY', reset: true, level: 'SEALED', ...detail } }).detail;
  assert.equal(line({ cause: 'privacyLevel' }), 'AI access of PAY reset to the SEALED defaults: its privacy level changed');
  assert.equal(line({}), 'AI access of PAY reset to the SEALED defaults');
});

test('P: a client Off everywhere is switched off before reading — unless a project switches it on', async () => {
  let off = DEFAULT_LEVELS;
  for (const level of ACCESS_LEVELS) off = changeLevels(off, { row: 'rovo', level, variant: 'OFF' }).levels;
  assert.equal(rowDisabled(off, 'rovo'), true);
  assert.equal(rowDisabled(off, 'external'), false);
  assert.equal(rowDisabled(DEFAULT_LEVELS, 'local'), false);
  const reserve = async () => true;
  assert.deepEqual(await decideAiRequest({ state: aiSettingsState({ aiAccessLevels: off }), caller: 'rovo', reserve }), { allowed: false, reason: 'DISABLED', scope: 'rovo' });
  const state = aiSettingsState({ aiAccessLevels: off }, { 10: adjust('rovo', 'OPEN', 'CODE', off) });
  assert.equal(rowDisabled(state.levels, 'rovo', state.projectAccess), false);
  assert.deepEqual(await decideAiRequest({ state, caller: 'rovo', reserve }), { allowed: true, row: 'rovo' });
  assert.equal(decide({ levels: off, projectAccess: state.projectAccess, caller: 'rovo', projects: one('OPEN') }).decision, 'MINIMIZED');
  assert.equal(decide({ levels: off, projectAccess: state.projectAccess, caller: 'rovo', projects: one('OPEN', '20') }).decision, 'DENIED');
});

test('P: the first table (cells) and the A2 switches are translated, so the upgrade opens nothing', () => {
  assert.deepEqual(levelsFromCells(FIRST_TABLE), DEFAULT_LEVELS);
  const cells = { ...FIRST_TABLE, internal: { OPEN: 'FULL', FILTERED: 'FULL', SEALED: 'FULL' }, local: { OPEN: 'DRAFTS', FILTERED: 'CODE', SEALED: 'DRAFTS' } };
  const own = levelsFromCells(cells);
  assert.deepEqual(own.internal, { OPEN: VARIANTS.NAMES, FILTERED: VARIANTS.NAMES, SEALED: VARIANTS.NAMES });
  assert.deepEqual(own.local, { OPEN: VARIANTS.ALL, FILTERED: VARIANTS.CODE, SEALED: VARIANTS.ALL });
  for (const bad of [null, {}, { ...FIRST_TABLE, rovo: { OPEN: 'ALL', FILTERED: 'DRAFTS', SEALED: 'CODE' } }, { ...FIRST_TABLE, rovo: { ...FIRST_TABLE.rovo, SEALED: 'FULL' } }, { ...FIRST_TABLE, extra: null }]) {
    assert.equal(levelsFromCells(bad), null, JSON.stringify(bad));
  }
  // Read as the gate reads it: the first table while no level table is stored.
  assert.deepEqual(aiSettingsState({ aiAccess: cells }).levels, own);
  assert.deepEqual(aiSettingsState({ aiAccess: { ...FIRST_TABLE, rovo: { ...FIRST_TABLE.rovo, SEALED: 'FULL' } } }).invalid, ['aiAccess']);
  // The decisions of the first table, cell for cell, for every client and level.
  const CELL_STATUS = { OFF: 'DENIED', CODE: 'MINIMIZED', FULL: 'SENT', DRAFTS: 'SENT' };
  const tables = [FIRST_TABLE, { ...FIRST_TABLE, external: { OPEN: 'FULL', FILTERED: 'OFF', SEALED: 'CODE' }, local: { OPEN: 'CODE', FILTERED: 'DRAFTS', SEALED: 'FULL' } }];
  for (const table of tables) {
    const levels = levelsFromCells(table);
    for (const [caller, gatewayKind, row] of [['rovo', null, 'rovo'], ['mcp', null, 'external'], ['mcp', 'internal', 'internal'], ['mcp', 'local', 'local']]) {
      for (const level of ACCESS_LEVELS) {
        const cell = (table[row] ?? table.external)[level];
        const decision = decide({ levels, caller, gatewayKind, projects: one(level) });
        assert.deepEqual([decision.decision, decision.drafting], [CELL_STATUS[cell], cell === 'DRAFTS'], `${row} ${level} ${cell}`);
      }
    }
  }
  assert.deepEqual(levelsFromLegacy({}), DEFAULT_LEVELS);
  assert.deepEqual(levelsFromLegacy({ aiRovoEnabled: false }).rovo, { OPEN: VARIANTS.OFF, FILTERED: VARIANTS.OFF, SEALED: VARIANTS.OFF });
  const noMcp = levelsFromLegacy({ aiMcpEnabled: false });
  for (const gatewayKind of KINDS) {
    for (const level of ACCESS_LEVELS) {
      assert.equal(decide({ levels: noMcp, gatewayKind, projects: one(level) }).decision, 'DENIED');
    }
  }
});

test('P: changing the level table; a null row gets its own copy first; back to the external row', () => {
  const first = changeLevels(DEFAULT_LEVELS, { row: 'local', level: 'FILTERED', variant: 'ALL' });
  assert.equal(first.ok, true);
  assert.deepEqual(first.levels.local, { OPEN: VARIANTS.ALL, FILTERED: VARIANTS.ALL, SEALED: VARIANTS.OFF });
  assert.deepEqual([first.from, first.to], ['CODE', 'ALL']);
  assert.equal(DEFAULT_LEVELS.local, null, 'the defaults are not touched');
  const own = changeLevels(DEFAULT_LEVELS, { row: 'internal', ownLevels: true });
  assert.deepEqual([own.levels.internal, own.from, own.to], [DEFAULT_LEVELS.external, 'same as external', 'own levels']);
  const back = changeLevels(first.levels, { row: 'local', sameAsExternal: true });
  assert.equal(back.levels.local, null);
  for (const change of [{ row: 'rovo', sameAsExternal: true }, { row: 'external', ownLevels: true }, { row: 'robot', level: 'OPEN', variant: 'OFF' },
    { row: 'rovo', level: 'PUBLIC', variant: 'OFF' }, { row: 'rovo', level: 'OPEN', variant: 'DRAFTS' }]) {
    assert.equal(changeLevels(DEFAULT_LEVELS, change).ok, false, JSON.stringify(change));
  }
  assert.equal(changeProjectAccess(null, { levels: DEFAULT_LEVELS, row: 'rovo', level: 'OPEN', variant: 'FULL' }).ok, false);
});

test('P: audit lines for the level table, the projects and the requests', () => {
  const setting = (detail) => describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail }).detail;
  assert.equal(setting({ setting: 'aiAccessLevels', row: 'external', level: 'FILTERED', from: 'CODE', to: 'NAMES' }),
    'AI access: External AI clients at FILTERED: Code only → Code + names (names on)');
  assert.equal(setting({ setting: 'aiAccessLevels', row: 'local', level: 'SEALED', from: 'OFF', to: 'ALL' }),
    "AI access: Models on the user's machine at SEALED: Off → Code + names + text (access on, names on, incident text on)");
  assert.equal(setting({ setting: 'aiAccessLevels', row: 'internal', sameAsExternal: true, from: 'own levels', to: 'same as external' }),
    'AI access: Models inside your organisation now the same as external AI clients');
  assert.equal(setting({ setting: 'aiAccessLevels', reset: true }), 'AI access reset to the defaults');
  assert.equal(setting({ setting: 'projectAiAccess', projectId: '10', projectKey: 'PAY', level: 'SEALED', row: 'external', from: FOLLOW, to: 'CODE', levelVariant: 'OFF' }),
    'AI access of PAY at SEALED: External AI clients: Follows SEALED (Off) → Code only (access on)');
  assert.equal(setting({ setting: 'projectAiAccess', projectId: '10', projectKey: 'PAY', level: 'OPEN', row: 'rovo', from: 'TEXT', to: FOLLOW, levelVariant: 'ALL' }),
    'AI access of PAY at OPEN: Lessonlock agent in Rovo: Code + text → Follows OPEN (Code + names + text) (names on)');
  // Entries of the first table still read.
  assert.equal(setting({ setting: 'aiAccess', row: 'local', level: 'SEALED', from: 'OFF', to: 'DRAFTS' }), "AI access: Models on the user's machine at SEALED: Off → Full + drafts");

  const request = (detail) => describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-5', bytes: 100, ...detail } }).detail;
  const detail = accessDetail(decide({ projectAccess: adjusted({ 10: adjust('external', 'FILTERED', 'NAMES') }), projects: one('FILTERED') }));
  assert.deepEqual(detail, { row: 'external', flags: ['allowed', 'names'], source: 'adjusted', projects: [{ id: '10', level: 'FILTERED', source: 'adjusted' }], widened: 'adjusted' });
  assert.match(request({ client: 'mcp', route: 'openrouter', ...detail, level: 'FILTERED', decision: 'SENT' }),
    /FILTERED; full status sent; AI access Code \+ names for External AI clients \(adjusted for the project by an admin\); more than the level's defaults: AI access adjusted for the project by an admin; 100 characters$/);
  const spans = accessDetail(decide({ caller: 'rovo', projects: [{ projectId: '10', level: 'OPEN' }, { projectId: null, level: null }] }));
  assert.match(request({ client: 'rovo', ...spans, level: 'SEALED', decision: 'DENIED', reason: 'SOURCE_UNKNOWN' }),
    /denied; AI access Off for Lessonlock agent in Rovo \(2 projects, 1 could not be read\); a project the answer draws on could not be read/);
  assert.match(request({ client: 'mcp', decision: 'DENIED', reason: 'PROJECT_OFF' }), /this AI client is switched off for the project by an admin/);
  // Clients switched off before reading, and entries written under N2 and the first table, still read.
  assert.match(request({ client: 'rovo', decision: 'DENIED', reason: 'DISABLED', row: 'rovo' }), /AI assistants switched off by an admin; row Lessonlock agent in Rovo switched off/);
  assert.match(request({ client: 'mcp', route: 'host-local', row: 'local', cell: 'DRAFTS', widened: 'local', purpose: 'postmortem', level: 'SEALED', decision: 'SENT' }),
    /text sent; more than an external client: the admin's AI access for a declared model on the user's machine/);
  assert.match(request({ client: 'mcp', route: 'host-local', widened: 'host-local', purpose: 'postmortem', level: 'SEALED', decision: 'SENT' }),
    /widened by the admin's policy for a declared model on the user's machine/);
});

test('P: AI usage counts the adjustments apart, and keeps the N2 entries apart from the rows', async () => {
  const { summarizeAiUsage } = await import('../../src/core/aiusage.js');
  const at = '2026-11-08T10:00:00.000Z';
  const usage = summarizeAiUsage([
    { at, detail: { client: 'mcp', route: 'host-local', widened: 'internal', level: 'SEALED', decision: 'MINIMIZED' } },
    { at, detail: { client: 'mcp', route: 'host-local', widened: 'host-local', level: 'SEALED', decision: 'SENT' } },
    { at, detail: { client: 'mcp', route: 'host-local', row: 'local', cell: 'DRAFTS', widened: 'local', level: 'FILTERED', decision: 'SENT' } },
    { at, detail: { client: 'mcp', route: 'org-internal', row: 'internal', flags: ['allowed', 'names'], widened: 'internal', level: 'SEALED', decision: 'SENT' } },
    { at, detail: { client: 'mcp', row: 'external', flags: ['allowed', 'names'], source: 'adjusted', widened: 'adjusted', level: 'FILTERED', decision: 'SENT' } },
    { at, detail: { client: 'mcp', row: 'external', flags: [], source: 'adjusted', level: 'OPEN', decision: 'DENIED', reason: 'PROJECT_OFF' } },
  ], { now: new Date('2026-11-08T12:00:00Z') });
  assert.deepEqual(Object.fromEntries(usage.widened.map((row) => [row.kind, row.total])), { 'n2-internal': 1, 'host-local': 1, local: 1, internal: 1, adjusted: 1 });
  assert.deepEqual(usage.denials, [{ reason: 'PROJECT_OFF', total: 1 }]);
});

test('P: every client, level and combination the page offers is accepted on saving and reads back', () => {
  for (const row of ACCESS_ROWS) {
    for (const level of ACCESS_LEVELS) {
      for (const variant of allowedVariants(row, level)) {
        assert.equal(changeLevels(DEFAULT_LEVELS, { row, level, variant }).ok, true, `${row} ${level} ${variant}`);
        const project = changeProjectAccess(null, { levels: DEFAULT_LEVELS, row, level, variant });
        assert.equal(project.ok, true);
        assert.ok(parseProjectAccess(project.value), `${row} ${level} ${variant} reads back`);
      }
    }
  }
});
