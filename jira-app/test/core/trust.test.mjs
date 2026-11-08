import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeAiUsage } from '../../src/core/aiusage.js';
import { describeAudit } from '../../src/core/audit.js';
import { CALLERS } from '../../src/core/disclosure.js';
import { toolsFor } from '../../src/core/draft.js';
import { draftingDecision, projectTrust, statusDecision, WIDENED, widenedStatus } from '../../src/core/trust.js';

const OFF = { internal: {}, hostLocal: {} };
const ON = { internal: { 10: true, 20: true }, hostLocal: {} };
const BOTH = { internal: { 10: true }, hostLocal: { 10: true } };
const mcp = (level, route, policy, projectIds = ['10']) => statusDecision({ caller: CALLERS.MCP, level, route, projectIds, policy });

test('switches off: a declaration changes nothing', () => {
  for (const route of ['org-internal', 'host-local', 'vendor-api', 'undeclared']) {
    assert.deepEqual(mcp('OPEN', route, OFF), { decision: 'SENT', widened: null });
    assert.deepEqual(mcp('FILTERED', route, OFF), { decision: 'MINIMIZED', widened: null });
    assert.deepEqual(mcp('SEALED', route, OFF), { decision: 'DENIED', widened: null });
  }
});

test('first switch on: a declared internal route gets the Rovo row', () => {
  for (const route of ['org-internal', 'host-local']) {
    assert.deepEqual(mcp('FILTERED', route, ON), { decision: 'SENT', widened: WIDENED.INTERNAL });
    assert.deepEqual(mcp('SEALED', route, ON), { decision: 'MINIMIZED', widened: WIDENED.INTERNAL }, 'code and counts at SEALED, not names');
  }
  // At OPEN both rows send the full status: nothing to credit to the policy.
  assert.deepEqual(mcp('OPEN', 'org-internal', ON), { decision: 'SENT', widened: null });
});

test('an external or undeclared route is never widened', () => {
  for (const route of ['vendor-api', 'openrouter', 'huggingface', 'undeclared', undefined]) {
    assert.deepEqual(mcp('FILTERED', route, BOTH), { decision: 'MINIMIZED', widened: null });
    assert.deepEqual(mcp('SEALED', route, BOTH), { decision: 'DENIED', widened: null });
  }
});

test('every project involved must have the switch on; an unreadable one counts as off', () => {
  assert.equal(widenedStatus({ route: 'org-internal', projectIds: ['10', '20'], policy: ON }), true);
  assert.equal(widenedStatus({ route: 'org-internal', projectIds: ['10', '30'], policy: ON }), false);
  assert.equal(widenedStatus({ route: 'org-internal', projectIds: ['10', null], policy: ON }), false);
  assert.equal(widenedStatus({ route: 'org-internal', projectIds: [], policy: ON }), false);
  assert.equal(widenedStatus({ route: 'org-internal', projectIds: ['10'], policy: null }), false);
  assert.deepEqual(mcp('FILTERED', 'org-internal', ON, ['10', '30']), { decision: 'MINIMIZED', widened: null });
});

test('the Rovo agent is not affected by the policy', () => {
  assert.deepEqual(statusDecision({ caller: CALLERS.ROVO, level: 'SEALED', route: 'host-local', projectIds: ['10'], policy: BOTH }), { decision: 'MINIMIZED', widened: null });
  assert.deepEqual(draftingDecision({ caller: CALLERS.ROVO, level: 'SEALED', route: 'host-local', projectId: '10', policy: BOTH }), { allowed: false, widened: null });
});

test('drafting: FILTERED with the first switch, SEALED only with both and a host-local model', () => {
  const draft = (level, route, policy) => draftingDecision({ caller: CALLERS.MCP, level, route, projectId: '10', policy });
  assert.deepEqual(draft('OPEN', 'vendor-api', OFF), { allowed: true, widened: null }, 'OPEN already allows MCP drafting');
  assert.deepEqual(draft('OPEN', 'org-internal', ON), { allowed: true, widened: null });
  assert.deepEqual(draft('FILTERED', 'org-internal', OFF), { allowed: false, widened: null });
  assert.deepEqual(draft('FILTERED', 'org-internal', ON), { allowed: true, widened: WIDENED.INTERNAL });
  assert.deepEqual(draft('FILTERED', 'vendor-api', ON), { allowed: false, widened: null });
  assert.deepEqual(draft('SEALED', 'host-local', ON), { allowed: false, widened: null }, 'first switch alone: no incident text at SEALED');
  assert.deepEqual(draft('SEALED', 'host-local', BOTH), { allowed: true, widened: WIDENED.HOST_LOCAL });
  assert.deepEqual(draft('SEALED', 'org-internal', BOTH), { allowed: false, widened: null }, 'only a model on the user\'s machine');
  assert.deepEqual(draft('SEALED', 'host-local', { internal: {}, hostLocal: { 10: true } }), { allowed: false, widened: null }, 'second switch alone does nothing');
  assert.deepEqual(draftingDecision({ caller: CALLERS.MCP, level: 'SEALED', route: 'host-local', projectId: null, policy: BOTH }), { allowed: false, widened: null });
});

test('a widened request stays an MCP request everywhere but in the matrix', () => {
  const detail = { key: 'PAY-5', client: 'mcp', model: 'qwen3:32b', route: 'org-internal', widened: WIDENED.INTERNAL, level: 'FILTERED', decision: 'SENT', bytes: 900 };
  const line = describeAudit({ action: 'AI_ACCESS', actor: null, detail });
  assert.match(line.detail, /^External AI client \(MCP\); model qwen3:32b, .*\(declared, not verified\)/);
  assert.match(line.detail, /full status sent; widened by the admin's policy for a declared internal model/);
  assert.equal(line.by, 'unnamed');
  const usage = summarizeAiUsage([{ at: '2026-11-08T10:00:00.000Z', detail }], { now: new Date('2026-11-08T12:00:00Z') });
  assert.deepEqual(usage.byClient.map((row) => row.key), ['mcp']);
  assert.deepEqual(usage.widened, [{ kind: 'internal', total: 1 }]);
  // The hints of the drafting actions name the MCP tools, not the agent's.
  assert.equal(toolsFor(CALLERS.MCP).read, 'read-incident-postmortem');
  assert.equal(toolsFor(CALLERS.MCP).write, 'propose-lessons');
  const sealed = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { ...detail, purpose: 'postmortem', route: 'host-local', widened: WIDENED.HOST_LOCAL, level: 'SEALED' } });
  assert.match(sealed.detail, /widened by the admin's policy for a declared model on the user's machine/);
});

test('the admin page reads both switches per project; changes are audited', () => {
  assert.deepEqual(projectTrust(BOTH, '10'), { trustInternal: true, trustHostLocal: true });
  assert.deepEqual(projectTrust(BOTH, '20'), { trustInternal: false, trustHostLocal: false });
  assert.deepEqual(projectTrust(undefined, '10'), { trustInternal: false, trustHostLocal: false });
  const line = (setting, value) => describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting, projectKey: 'PAY', value } }).detail;
  assert.equal(line('trustInternal', true), 'MCP clients that declare an internal model trusted in project PAY');
  assert.equal(line('trustInternal', false), 'MCP clients that declare an internal model no longer trusted in project PAY');
  assert.equal(line('trustHostLocal', true), "Drafts by a model on the user's machine allowed in project PAY");
});
