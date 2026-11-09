import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildStamp, evaluate } from '../../src/core/evaluate.js';
import { noticeComment } from '../../src/core/notice.js';
import { sendBackComment } from '../../src/core/review.js';
import { lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

// The Jira Automation template (docs/automation/, decision K) reacts to the
// first words of the expiry comment. These tests keep the two in step.

const template = JSON.parse(readFileSync(new URL('../../../docs/automation/lessonlock-approval-expired.json', import.meta.url), 'utf8'));
const [rule] = template.rules;
const conditions = rule.components.filter((part) => part.component === 'CONDITION').map((part) => part.value);
const trigger = conditions.find((value) => value.first === '{{comment.body}}');

const text = (node) => (node.type === 'text' ? node.text : (node.content ?? []).map(text).join(' '));

const expiryComment = () => {
  const attested = [{ id: 'A1', checkId: 'C1' }];
  const before = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions: { 'payments-db': 2 } });
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', selfApproved: false, stamp: buildStamp(before) };
  const after = evaluate({
    item: pay48({ id: '10048' }),
    lessons: [lockTimeout, rollbackPlan, replicaLag],
    attestations: attested,
    clearance,
    versions: { 'payments-db': 3 },
  });
  return noticeComment(after);
};

test('the template is one rule on a new comment, with both conditions', () => {
  assert.equal(template.rules.length, 1);
  assert.equal(rule.trigger.type, 'jira.issue.event.trigger:commented');
  assert.deepEqual(trigger, { first: '{{comment.body}}', second: 'Lessonlock: KNOWLEDGE_CHANGED', operator: 'CONTAINS' });
  // {{comment.author.accountType}} is empty in a rule (seen live 2026-11-09):
  // the author is told by the app's display name, "Lessonlock for Jira".
  assert.ok(conditions.some((value) => value.first === '{{comment.author.displayName}}' && value.second === 'Lessonlock' && value.operator === 'CONTAINS'));
  assert.ok(!conditions.some((value) => value.first.includes('accountType')));
  assert.equal(rule.canOtherRuleTrigger, false);
  // Jira's import refuses a rule without these; their values do not matter.
  for (const field of ['id', 'created', 'updated']) assert.ok(Object.hasOwn(rule, field), field);
});

test('the expiry comment opens with the text the template looks for', () => {
  const comment = expiryComment();
  assert.ok(text(comment.content[0]).startsWith(`${trigger.second}.`));
});

test('neither the send-back comment nor the rule\'s own comment sets the rule off', () => {
  assert.ok(!text(sendBackComment('The rollback plan is missing for the replica.')).includes(trigger.second));
  const own = rule.components.find((part) => part.type === 'jira.issue.comment').value.comment;
  assert.ok(!own.includes(trigger.second));
});

test('the template names no project, owner or account', () => {
  assert.deepEqual(rule.projects, []);
  assert.deepEqual(rule.collaborators, []);
  assert.equal(rule.authorAccountId ?? null, null);
  assert.equal(rule.actor ?? null, null);
  const raw = JSON.stringify(template);
  assert.doesNotMatch(raw, /ari:cloud|atlassian\.net/);
  // Account IDs: 24 hex digits, or "<number>:<uuid>". The mention is a smart value.
  assert.doesNotMatch(raw, /\b[0-9a-f]{24}\b|\b\d{6}:[0-9a-f-]{36}\b/);
  assert.ok(raw.includes('[~accountid:{{accountId}}]'));
});
