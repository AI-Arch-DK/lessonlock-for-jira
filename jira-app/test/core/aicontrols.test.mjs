import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AI_DEFAULTS,
  aiSettingsState,
  decideAiRequest,
  MAX_DAILY_CAP,
  NO_LIMIT,
  parseCap,
  refusalText,
  reservationLimit,
  switchVerdict,
  UNREADABLE,
  utcDay,
  utcDayStart,
} from '../../src/core/aicontrols.js';
import { describeAudit } from '../../src/core/audit.js';
import { DEFAULT_LEVELS } from '../../src/core/access.js';

// The first AI access table of decision P (cells), as an older installation
// stored it with its defaults.
const FIRST_TABLE = {
  rovo: { OPEN: 'DRAFTS', FILTERED: 'DRAFTS', SEALED: 'CODE' },
  external: { OPEN: 'DRAFTS', FILTERED: 'CODE', SEALED: 'OFF' },
  internal: null,
  local: null,
};

// The store's reservation as the database runs it: one conditional update,
// atomic per call. The await before it lets parallel calls interleave the way
// requests do in the runtime.
const counter = (used) => {
  const state = { used, calls: 0 };
  state.reserve = async (limit) => {
    state.calls += 1;
    await new Promise((resolve) => setImmediate(resolve));
    if (state.used < limit) {
      state.used += 1;
      return true;
    }
    return false;
  };
  return state;
};
const gate = (stored, caller, store = counter(0), route = null) => decideAiRequest({ state: aiSettingsState(stored), caller, route, reserve: store.reserve });
const fresh = aiSettingsState({});

test('defaults: every AI client allowed, no daily limit', () => {
  assert.deepEqual(AI_DEFAULTS, { aiEnabled: true, aiRovoEnabled: true, aiMcpEnabled: true, aiDailyCap: 0 });
  assert.deepEqual(fresh.settings, AI_DEFAULTS, 'a fresh installation: nothing stored');
  assert.deepEqual(fresh.invalid, []);
  assert.deepEqual(fresh.levels, DEFAULT_LEVELS);
  assert.deepEqual([fresh.projectAccess, fresh.invalidProjects], [{}, []]);
  assert.deepEqual(switchVerdict(fresh, 'rovo'), { allowed: true, row: 'rovo' });
  assert.deepEqual(switchVerdict(fresh, 'mcp'), { allowed: true, row: 'external' });
  assert.deepEqual(switchVerdict(fresh, 'mcp', 'host-local'), { allowed: true, row: 'local' });
  assert.equal(reservationLimit(AI_DEFAULTS), NO_LIMIT);
});

test('the main switch refuses every client; an older installation\'s client switches become Off rows', () => {
  const off = aiSettingsState({ aiEnabled: false });
  assert.deepEqual(switchVerdict(off, 'rovo'), { allowed: false, reason: 'DISABLED', scope: 'all' });
  assert.deepEqual(switchVerdict(off, 'mcp'), { allowed: false, reason: 'DISABLED', scope: 'all' });
  const noRovo = aiSettingsState({ aiRovoEnabled: false });
  assert.deepEqual(switchVerdict(noRovo, 'rovo'), { allowed: false, reason: 'DISABLED', scope: 'rovo' });
  assert.deepEqual(switchVerdict(noRovo, 'mcp'), { allowed: true, row: 'external' });
  const noMcp = aiSettingsState({ aiMcpEnabled: false });
  assert.deepEqual(switchVerdict(noMcp, 'mcp'), { allowed: false, reason: 'DISABLED', scope: 'external' });
  // The declared rows follow the external row, so the upgrade opens nothing.
  assert.deepEqual(switchVerdict(noMcp, 'mcp', 'host-local'), { allowed: false, reason: 'DISABLED', scope: 'local' });
  assert.deepEqual(switchVerdict(noMcp, 'rovo'), { allowed: true, row: 'rovo' });
});

test('fail closed: a stored value that is not valid refuses every AI request (K3)', async () => {
  for (const bad of ['no', 'false', 0, 1, null, {}, UNREADABLE]) {
    const state = aiSettingsState({ aiMcpEnabled: bad });
    assert.deepEqual(state.invalid, ['aiMcpEnabled'], String(bad));
    assert.equal(state.settings.aiMcpEnabled, true, 'the page shows the default while the value is invalid');
  }
  // Once an AI access table is stored, the old switches are not read at all:
  // the page no longer shows them, so a stale bad value must not block AI.
  // The same holds for the first table once the level table is stored.
  for (const table of [{ aiAccess: FIRST_TABLE }, { aiAccessLevels: DEFAULT_LEVELS }, { aiAccess: 'broken', aiAccessLevels: DEFAULT_LEVELS }]) {
    assert.deepEqual(aiSettingsState({ aiMcpEnabled: 'no', ...table }).invalid, [], JSON.stringify(table));
    assert.deepEqual(aiSettingsState({ aiMcpEnabled: false, ...table }).levels, DEFAULT_LEVELS, 'the table, not the old switch, decides');
  }
  for (const bad of [-1, 2.5, '5', MAX_DAILY_CAP + 1, null, true, UNREADABLE]) {
    assert.deepEqual(aiSettingsState({ aiDailyCap: bad }).invalid, ['aiDailyCap'], String(bad));
  }
  const allowed = aiSettingsState({ aiEnabled: false, aiDailyCap: 0 });
  assert.deepEqual([allowed.settings, allowed.invalid], [{ ...AI_DEFAULTS, aiEnabled: false }, []]);
  // An invalid switch refuses even a client its own switch would allow, and takes no slot.
  const store = counter(0);
  assert.deepEqual(await gate({ aiEnabled: 'yes', aiDailyCap: 'ten' }, 'rovo', store), { allowed: false, reason: 'SETTING_INVALID', settings: ['aiEnabled', 'aiDailyCap'] });
  assert.equal(store.calls, 0);
});

test('the daily limit is a reservation: refused from the cap on, no slot taken when refused', async () => {
  const full = counter(3);
  assert.deepEqual(await gate({ aiDailyCap: 3 }, 'mcp', full), { allowed: false, reason: 'CAP', cap: 3 });
  assert.equal(full.used, 3);
  const free = counter(2);
  assert.deepEqual(await gate({ aiDailyCap: 3 }, 'mcp', free), { allowed: true, row: 'external' });
  assert.equal(free.used, 3);
  const off = counter(0);
  assert.deepEqual(await gate({ aiEnabled: false, aiDailyCap: 3 }, 'mcp', off), { allowed: false, reason: 'DISABLED', scope: 'all' });
  assert.equal(off.calls, 0, 'a switched-off request takes no slot');
  // No cap: every request passes and is still counted for the admin page.
  const open = counter(10_000);
  assert.deepEqual(await gate({}, 'rovo', open), { allowed: true, row: 'rovo' });
  // A row with every cell Off is refused before the limit, and takes no slot.
  const rovoOff = counter(0);
  assert.deepEqual(await gate({ aiRovoEnabled: false, aiDailyCap: 3 }, 'rovo', rovoOff), { allowed: false, reason: 'DISABLED', scope: 'rovo' });
  assert.equal(rovoOff.calls, 0);
  assert.equal(open.used, 10_001);
});

test('parallel requests at the last free slot: exactly one passes', async () => {
  const cap = 5;
  const store = counter(cap - 1);
  const results = await Promise.all(Array.from({ length: 12 }, (_, index) => gate({ aiDailyCap: cap }, index % 2 ? 'mcp' : 'rovo', store)));
  assert.equal(results.filter((result) => result.allowed).length, 1);
  assert.equal(results.filter((result) => result.reason === 'CAP').length, 11);
  assert.equal(store.used, cap);
});

test('a cap from the admin page is a whole number from 0 to the maximum', () => {
  assert.equal(parseCap('25'), 25);
  assert.equal(parseCap(' 0 '), 0);
  assert.equal(parseCap(40), 40);
  assert.equal(parseCap(String(MAX_DAILY_CAP)), MAX_DAILY_CAP);
  for (const bad of ['', '  ', '-1', '2.5', 'ten', String(MAX_DAILY_CAP + 1), null, undefined, true, {}]) {
    assert.equal(parseCap(bad), null, String(bad));
  }
});

test('refusals name no data and send people to the panel', () => {
  assert.equal(
    refusalText({ reason: 'DISABLED', scope: 'all' }),
    'AI assistants are disabled by the Jira administrator. The Lessonlock panel on the work item in Jira works without AI.',
  );
  assert.match(refusalText({ reason: 'DISABLED', scope: 'rovo' }), /^AI assistants are disabled by the Jira administrator for the Lessonlock agent in Rovo\./);
  assert.match(refusalText({ reason: 'DISABLED', scope: 'external' }), /^AI assistants are disabled by the Jira administrator for external AI clients\./);
  assert.match(refusalText({ reason: 'DISABLED', scope: 'local' }), /for models declared on the user's machine\./);
  assert.match(refusalText({ reason: 'CAP', cap: 50 }), /daily limit of 50 AI requests for this site is used up; it resets at 00:00 UTC/);
  assert.match(refusalText({ reason: 'SETTING_INVALID', settings: ['aiEnabled'] }), /^AI assistants are paused: one of Lessonlock's AI settings on this site is not valid/);
  assert.doesNotMatch(refusalText({ reason: 'SETTING_INVALID', settings: ['aiEnabled'] }), /aiEnabled/, 'the client is not told which setting');
});

test('the day starts at 00:00 UTC', () => {
  assert.equal(utcDayStart(new Date('2026-11-07T23:59:59.000Z')), '2026-11-07 00:00:00');
  assert.equal(utcDayStart(new Date('2026-11-08T00:00:00.000Z')), '2026-11-08 00:00:00');
  assert.equal(utcDay(new Date('2026-11-07T23:59:59.000Z')), '2026-11-07');
});

test('audit lines: AI control changes and refusals', () => {
  const line = (setting, value) => describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting, value } }).detail;
  assert.equal(line('aiEnabled', false), 'AI assistants switched off');
  assert.equal(line('aiRovoEnabled', true), 'The Lessonlock agent in Rovo allowed');
  assert.equal(line('aiMcpEnabled', false), 'External AI clients (MCP) switched off');
  assert.equal(line('aiDailyCap', 200), 'Daily AI limit set to 200 requests');
  assert.equal(line('aiDailyCap', 0), 'Daily AI limit removed');
  const refused = (reason) =>
    describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-5', client: 'mcp', decision: 'DENIED', reason, bytes: 120 } });
  assert.deepEqual(refused('DISABLED'), {
    label: 'AI client request',
    detail: 'External AI client (MCP); denied; AI assistants switched off by an admin; 120 characters',
    by: 'unnamed',
  });
  assert.equal(refused('CAP').detail, 'External AI client (MCP); denied; daily AI limit reached; 120 characters');
  assert.equal(
    describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-5', client: 'mcp', decision: 'DENIED', reason: 'SETTING_INVALID', settings: ['aiMcpEnabled', 'aiDailyCap'], bytes: 160 } }).detail,
    'External AI client (MCP); denied; an AI setting is not valid, so every AI request is refused until an admin sets it again; invalid: external AI clients switch, daily AI limit; 160 characters',
  );
});

test('every AI entry point checks the AI controls before it reads anything', () => {
  const source = readFileSync(new URL('../../src/rovo.js', import.meta.url), 'utf8');
  const body = (name) => {
    const start = source.indexOf(`const ${name} = async`);
    assert.ok(start >= 0, `${name} not found`);
    return source.slice(start, source.indexOf('\n};\n', start));
  };
  // The two shared entry points: the check comes before the first read.
  for (const [name, firstRead] of [['answer', 'evaluateItem('], ['incidentFor', 'readItem(']]) {
    const text = body(name);
    const check = text.indexOf('aiControlsRefusal(');
    assert.ok(check >= 0 && check < text.indexOf(firstRead), `${name} reads before the AI controls`);
  }
  // Every exported action goes through one of them, directly or through one
  // local function (getPostmortem → postmortemFor → incidentFor), and that
  // function calls it before it reads anything itself.
  const GATES = /\banswer\(|\bincidentFor\(/;
  const READS = /\breadItem\(|\breadComments\(|\bevaluateItem\(/;
  const exported = [...source.matchAll(/^export const (\w+) = /gm)].map((match) => match[1]);
  assert.ok(exported.length >= 4);
  for (const name of exported) {
    // Its own body only: one line for a one-line export, else up to its closing "};".
    const start = source.indexOf(`export const ${name} = `);
    const lineEnd = source.indexOf('\n', start);
    const oneLine = source.slice(start, lineEnd).trimEnd().endsWith(';');
    const text = oneLine ? source.slice(start, lineEnd) : source.slice(start, source.indexOf('\n};\n', start));
    if (GATES.test(text)) continue;
    const helper = text.match(/=>\s*(\w+)\(/)?.[1];
    assert.ok(helper && source.includes(`const ${helper} = async`), `${name} bypasses the AI controls`);
    const inner = body(helper);
    const gate = inner.search(GATES);
    const read = inner.search(READS);
    assert.ok(gate >= 0 && (read < 0 || gate < read), `${name} (through ${helper}) reads before the AI controls`);
  }
});
