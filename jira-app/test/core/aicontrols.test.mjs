import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AI_DEFAULTS,
  capOf,
  capVerdict,
  MAX_DAILY_CAP,
  parseCap,
  refusalText,
  switchVerdict,
  utcDayStart,
} from '../../src/core/aicontrols.js';
import { describeAudit } from '../../src/core/audit.js';

test('defaults: every AI client allowed, no daily limit', () => {
  assert.deepEqual(AI_DEFAULTS, { aiEnabled: true, aiRovoEnabled: true, aiMcpEnabled: true, aiDailyCap: 0 });
  assert.deepEqual(switchVerdict(AI_DEFAULTS, 'rovo'), { allowed: true });
  assert.deepEqual(switchVerdict(AI_DEFAULTS, 'mcp'), { allowed: true });
  assert.deepEqual(capVerdict(AI_DEFAULTS, 1e9), { allowed: true });
});

test('the main switch refuses every client; the client switches refuse their own', () => {
  assert.deepEqual(switchVerdict({ ...AI_DEFAULTS, aiEnabled: false }, 'rovo'), { allowed: false, reason: 'DISABLED', scope: 'all' });
  assert.deepEqual(switchVerdict({ ...AI_DEFAULTS, aiEnabled: false }, 'mcp'), { allowed: false, reason: 'DISABLED', scope: 'all' });
  const noRovo = { ...AI_DEFAULTS, aiRovoEnabled: false };
  assert.deepEqual(switchVerdict(noRovo, 'rovo'), { allowed: false, reason: 'DISABLED', scope: 'rovo' });
  assert.deepEqual(switchVerdict(noRovo, 'mcp'), { allowed: true });
  const noMcp = { ...AI_DEFAULTS, aiMcpEnabled: false };
  assert.deepEqual(switchVerdict(noMcp, 'mcp'), { allowed: false, reason: 'DISABLED', scope: 'mcp' });
  assert.deepEqual(switchVerdict(noMcp, 'rovo'), { allowed: true });
  // Only an explicit false switches off: a missing or odd value never cuts AI off by accident.
  assert.deepEqual(switchVerdict({}, 'rovo'), { allowed: true });
  assert.deepEqual(switchVerdict({ aiEnabled: 'no' }, 'mcp'), { allowed: true });
});

test('the daily limit: refused from the cap on, 0 means none', () => {
  const capped = { ...AI_DEFAULTS, aiDailyCap: 3 };
  assert.deepEqual(capVerdict(capped, 2), { allowed: true });
  assert.deepEqual(capVerdict(capped, 3), { allowed: false, reason: 'CAP', cap: 3 });
  assert.deepEqual(capVerdict(capped, 7), { allowed: false, reason: 'CAP', cap: 3 });
  assert.equal(capOf({ aiDailyCap: -1 }), 0, 'an invalid stored cap is no limit');
  assert.equal(capOf({ aiDailyCap: 2.5 }), 0);
  assert.equal(capOf(undefined), 0);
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
  assert.match(refusalText({ reason: 'DISABLED', scope: 'mcp' }), /^AI assistants are disabled by the Jira administrator for external AI clients \(MCP\)\./);
  assert.match(refusalText({ reason: 'CAP', cap: 50 }), /daily limit of 50 AI requests for this site is used up; it resets at 00:00 UTC/);
});

test('the day starts at 00:00 UTC', () => {
  assert.equal(utcDayStart(new Date('2026-11-07T23:59:59.000Z')), '2026-11-07 00:00:00');
  assert.equal(utcDayStart(new Date('2026-11-08T00:00:00.000Z')), '2026-11-08 00:00:00');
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
