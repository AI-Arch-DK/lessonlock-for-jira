import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import { confirmationDecision } from '../../src/core/evaluate.js';

const ME = 'a1';
const OTHER = 'b2';

test('D1: the proposer cannot confirm their own lesson', () => {
  assert.deepEqual(confirmationDecision({ proposer: ME, confirmer: ME, allowSelfApproval: false }), { ok: false, code: 'SELF_CONFIRMATION_NOT_ALLOWED' });
  assert.deepEqual(confirmationDecision({ proposer: ME, confirmer: OTHER, allowSelfApproval: false }), { ok: true, code: null, selfConfirmed: false });
});

test('D1: the self-approval switch allows it on single-user sites, and marks it', () => {
  assert.deepEqual(confirmationDecision({ proposer: ME, confirmer: ME, allowSelfApproval: true }), { ok: true, code: null, selfConfirmed: true });
  assert.equal(
    describeAudit({ action: 'LESSON_CONFIRMED', actor: ME, detail: { components: ['payments-db'], versions: { 'payments-db': 3 }, selfConfirmed: true } }).detail,
    'Knowledge version now payments-db v3; self-confirmed by the proposer',
  );
  assert.equal(
    describeAudit({ action: 'LESSON_CONFIRMED', actor: ME, detail: { components: ['payments-db'], versions: { 'payments-db': 3 } } }).detail,
    'Knowledge version now payments-db v3',
  );
  assert.equal(describeAudit({ action: 'SETTING_CHANGED', actor: ME, detail: { setting: 'allowSelfApproval', value: true } }).detail, 'Self-confirmation and self-approval allowed');
});

test('D1: a proposal with no known proposer may be confirmed by anyone who may edit', () => {
  // An MCP draft names no user (spike 05); an erased account reads the same.
  assert.deepEqual(confirmationDecision({ proposer: null, confirmer: ME, allowSelfApproval: false }), { ok: true, code: null, selfConfirmed: false });
  assert.deepEqual(confirmationDecision({ proposer: undefined, confirmer: undefined, allowSelfApproval: false }), { ok: true, code: null, selfConfirmed: false });
});

test('D1: only confirm is checked for the proposer; reject of one\'s own lesson stays allowed, and retire has a rule of its own', () => {
  const source = readFileSync(new URL('../../src/resolvers/index.js', import.meta.url), 'utf8');
  const start = source.indexOf("define('decideLesson'");
  const body = source.slice(start, source.indexOf('\n});\n', start));
  assert.match(body, /if \(action === 'confirm'\) \{[^}]*const decision = confirmDecision\(\{\s+proposer: lesson\.proposedBy,/);
  assert.match(body, /if \(action === 'retire'\) \{\s+const decision = retireDecision\(/);
  assert.ok(body.indexOf('confirmDecision(') < body.indexOf('transitionLesson('), 'checked before the state changes');
  assert.ok(body.indexOf('retireDecision(') < body.indexOf('transitionLesson('), 'checked before the state changes');
});
