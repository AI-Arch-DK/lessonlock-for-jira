import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCESS_LEVELS,
  accessFromLegacy,
  allowedCells,
  changeAccess,
  decideAccess,
  DEFAULT_ACCESS,
  isValidAccess,
  rowDisabled,
  rowFor,
} from '../../src/core/access.js';
import { aiSettingsState } from '../../src/core/aicontrols.js';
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
const ROUTES = ['vendor-api', 'openrouter', 'huggingface', 'org-internal', 'host-local', 'undeclared', undefined];

test('P: the defaults reproduce the old matrix cell for cell, for every route', () => {
  for (const level of ACCESS_LEVELS) {
    const rovo = decideAccess({ matrix: DEFAULT_ACCESS, caller: 'rovo', route: null, level });
    assert.equal(rovo.decision, OLD_STATUS.rovo[level], `rovo ${level}`);
    assert.equal(rovo.drafting, OLD_DRAFTING.rovo[level], `rovo drafting ${level}`);
    for (const route of ROUTES) {
      const mcp = decideAccess({ matrix: DEFAULT_ACCESS, caller: 'mcp', route, level });
      assert.equal(mcp.decision, OLD_STATUS.mcp[level], `mcp ${route} ${level}`);
      assert.equal(mcp.drafting, OLD_DRAFTING.mcp[level], `mcp drafting ${route} ${level}`);
      assert.equal(mcp.widened, null, 'a fresh installation widens nothing');
    }
  }
});

test('P: the row comes from the caller and the declared route', () => {
  assert.equal(rowFor('rovo', 'host-local'), 'rovo');
  assert.equal(rowFor('mcp', 'host-local'), 'local');
  assert.equal(rowFor('mcp', 'org-internal'), 'internal');
  // The route arrives parsed (N1, declarationOf): anything else is undeclared.
  for (const route of ['vendor-api', 'openrouter', 'huggingface', 'undeclared', undefined]) {
    assert.equal(rowFor('mcp', route), 'external', String(route));
  }
});

test('P: a declared row that is null follows the external row', () => {
  const matrix = { ...DEFAULT_ACCESS, external: { OPEN: 'FULL', FILTERED: 'OFF', SEALED: 'OFF' } };
  assert.equal(decideAccess({ matrix, caller: 'mcp', route: 'host-local', level: 'OPEN' }).cell, 'FULL');
  assert.equal(decideAccess({ matrix, caller: 'mcp', route: 'org-internal', level: 'FILTERED' }).cell, 'OFF');
});

test('P: a declared row of its own may give more, and says so', () => {
  const matrix = { ...DEFAULT_ACCESS, local: { OPEN: 'DRAFTS', FILTERED: 'DRAFTS', SEALED: 'DRAFTS' } };
  const sealed = decideAccess({ matrix, caller: 'mcp', route: 'host-local', level: 'SEALED' });
  assert.deepEqual(sealed, { row: 'local', cell: 'DRAFTS', decision: 'SENT', drafting: true, widened: 'local' });
  const open = decideAccess({ matrix, caller: 'mcp', route: 'host-local', level: 'OPEN' });
  assert.equal(open.widened, null, 'the same as external at OPEN: not widened');
  const external = decideAccess({ matrix, caller: 'mcp', route: 'openrouter', level: 'SEALED' });
  assert.deepEqual([external.decision, external.widened], ['DENIED', null]);
});

test('P: a row with every cell Off is a client switched off — Rovo too', () => {
  const matrix = { ...DEFAULT_ACCESS, rovo: { OPEN: 'OFF', FILTERED: 'OFF', SEALED: 'OFF' } };
  assert.equal(rowDisabled(matrix, 'rovo'), true);
  assert.equal(rowDisabled(matrix, 'external'), false);
  assert.equal(rowDisabled(DEFAULT_ACCESS, 'local'), false);
  const state = aiSettingsState({ aiAccess: matrix });
  assert.deepEqual(state.invalid, []);
  assert.equal(rowDisabled(state.access, 'rovo'), true);
});

test('P: SEALED limits — offered, checked on saving and on reading', () => {
  assert.deepEqual(allowedCells('rovo', 'SEALED'), ['OFF', 'CODE']);
  assert.deepEqual(allowedCells('external', 'SEALED'), ['OFF', 'CODE']);
  assert.deepEqual(allowedCells('internal', 'SEALED'), ['OFF', 'CODE', 'FULL']);
  assert.deepEqual(allowedCells('local', 'SEALED'), ['OFF', 'CODE', 'FULL', 'DRAFTS']);
  assert.deepEqual(allowedCells('external', 'FILTERED'), ['OFF', 'CODE', 'FULL', 'DRAFTS']);

  for (const [row, cell] of [['rovo', 'FULL'], ['external', 'DRAFTS'], ['internal', 'DRAFTS']]) {
    const refused = changeAccess(DEFAULT_ACCESS, { row, level: 'SEALED', cell });
    assert.equal(refused.ok, false, `${row} ${cell}`);
    assert.equal(refused.code, 'ACCESS_NOT_ALLOWED');
    assert.ok(refused.message.length > 20);
    const stored = { ...DEFAULT_ACCESS, [row]: { ...(DEFAULT_ACCESS[row] ?? DEFAULT_ACCESS.external), SEALED: cell } };
    assert.equal(isValidAccess(stored), false, `stored ${row} ${cell}`);
    assert.deepEqual(aiSettingsState({ aiAccess: stored }).invalid, ['aiAccess'], 'fails closed on reading');
  }
  assert.equal(changeAccess(DEFAULT_ACCESS, { row: 'local', level: 'SEALED', cell: 'DRAFTS' }).ok, true);
  for (const bad of [null, [], {}, { ...DEFAULT_ACCESS, extra: null }, { ...DEFAULT_ACCESS, rovo: null }, { ...DEFAULT_ACCESS, external: { OPEN: 'ALL', FILTERED: 'OFF', SEALED: 'OFF' } }]) {
    assert.equal(isValidAccess(bad), false, JSON.stringify(bad));
  }
  assert.equal(isValidAccess(DEFAULT_ACCESS), true);
});

test('P: changing a cell; a null row gets its own copy first; back to the external row', () => {
  const first = changeAccess(DEFAULT_ACCESS, { row: 'local', level: 'FILTERED', cell: 'DRAFTS' });
  assert.equal(first.ok, true);
  assert.deepEqual(first.matrix.local, { OPEN: 'DRAFTS', FILTERED: 'DRAFTS', SEALED: 'OFF' });
  assert.deepEqual([first.from, first.to], ['CODE', 'DRAFTS']);
  assert.equal(DEFAULT_ACCESS.local, null, 'the defaults are not touched');
  const back = changeAccess(first.matrix, { row: 'local', sameAsExternal: true });
  assert.equal(back.matrix.local, null);
  assert.equal(changeAccess(DEFAULT_ACCESS, { row: 'rovo', sameAsExternal: true }).ok, false);
  assert.equal(changeAccess(DEFAULT_ACCESS, { row: 'robot', level: 'OPEN', cell: 'OFF' }).ok, false);
  assert.equal(changeAccess(DEFAULT_ACCESS, { row: 'rovo', level: 'PUBLIC', cell: 'OFF' }).ok, false);
});

test('P: the old A2 switches are translated, so the upgrade opens nothing', () => {
  assert.deepEqual(accessFromLegacy({}), DEFAULT_ACCESS);
  assert.deepEqual(accessFromLegacy({ aiRovoEnabled: false }).rovo, { OPEN: 'OFF', FILTERED: 'OFF', SEALED: 'OFF' });
  const noMcp = accessFromLegacy({ aiMcpEnabled: false });
  assert.deepEqual(noMcp.external, { OPEN: 'OFF', FILTERED: 'OFF', SEALED: 'OFF' });
  for (const route of ROUTES) {
    for (const level of ACCESS_LEVELS) {
      assert.equal(decideAccess({ matrix: noMcp, caller: 'mcp', route, level }).decision, 'DENIED');
    }
  }
});

test('P: audit lines for the table and for a client switched off', () => {
  const line = (detail) => describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'aiAccess', ...detail } }).detail;
  assert.equal(line({ row: 'local', level: 'SEALED', from: 'OFF', to: 'DRAFTS' }), "AI access: Models on the user's machine at SEALED: Off → Full + drafts");
  assert.equal(line({ row: 'internal', sameAsExternal: true, from: 'own levels', to: 'same as external' }), 'AI access: Models inside your organisation now the same as external AI clients');
  assert.equal(line({ reset: true }), 'AI access reset to the defaults');
  const refused = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-5', client: 'rovo', decision: 'DENIED', reason: 'DISABLED', row: 'rovo', bytes: 100 } });
  assert.match(refused.detail, /AI assistants switched off by an admin; row Lessonlock agent in Rovo switched off/);
  const widened = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-4', client: 'mcp', route: 'host-local', row: 'local', cell: 'DRAFTS', widened: 'local', purpose: 'postmortem', level: 'SEALED', decision: 'SENT', bytes: 1112 } });
  assert.match(widened.detail, /text sent; more than an external client: the admin's AI access for a declared model on the user's machine/);
  // An entry written under N2 still reads.
  const old = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { client: 'mcp', route: 'host-local', widened: 'host-local', purpose: 'postmortem', level: 'SEALED', decision: 'SENT' } });
  assert.match(old.detail, /widened by the admin's policy for a declared model on the user's machine/);
});

test('P: Set its own levels copies the external row and says so; nothing changes yet', () => {
  const own = changeAccess(DEFAULT_ACCESS, { row: 'local', ownLevels: true });
  assert.equal(own.ok, true);
  assert.deepEqual(own.matrix.local, DEFAULT_ACCESS.external);
  assert.deepEqual([own.from, own.to], ['same as external', 'own levels']);
  for (const level of ACCESS_LEVELS) {
    assert.equal(decideAccess({ matrix: own.matrix, caller: 'mcp', route: 'host-local', level }).widened, null, level);
  }
  assert.equal(changeAccess(DEFAULT_ACCESS, { row: 'external', ownLevels: true }).ok, false);
  assert.equal(
    describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'aiAccess', row: 'local', ownLevels: true, from: 'same as external', to: 'own levels' } }).detail,
    "AI access: Models on the user's machine now have levels of their own, starting from the external AI clients' ones",
  );
});

test('P: AI usage keeps the N2 entries apart from the rows of the table', async () => {
  const { summarizeAiUsage } = await import('../../src/core/aiusage.js');
  const at = '2026-11-08T10:00:00.000Z';
  const usage = summarizeAiUsage([
    { at, detail: { client: 'mcp', route: 'host-local', widened: 'internal', level: 'SEALED', decision: 'MINIMIZED' } },
    { at, detail: { client: 'mcp', route: 'host-local', widened: 'host-local', level: 'SEALED', decision: 'SENT' } },
    { at, detail: { client: 'mcp', route: 'host-local', row: 'local', cell: 'DRAFTS', widened: 'local', level: 'FILTERED', decision: 'SENT' } },
    { at, detail: { client: 'mcp', route: 'org-internal', row: 'internal', cell: 'FULL', widened: 'internal', level: 'SEALED', decision: 'SENT' } },
  ], { now: new Date('2026-11-08T12:00:00Z') });
  assert.deepEqual(Object.fromEntries(usage.widened.map((row) => [row.kind, row.total])), { 'n2-internal': 1, 'host-local': 1, local: 1, internal: 1 });
});
