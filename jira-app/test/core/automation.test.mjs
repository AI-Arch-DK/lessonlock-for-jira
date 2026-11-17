import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildStamp, evaluate } from '../../src/core/evaluate.js';
import { noticeComment } from '../../src/core/notice.js';
import { overrideComment } from '../../src/core/override.js';
import { sendBackComment } from '../../src/core/review.js';
import { lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

// The Jira Automation templates (docs/automation/, decision K) react to the
// first words of a comment Lessonlock writes. These tests keep each template
// and the comment it matches in step, and keep the three from answering one
// another.

const load = (name) => JSON.parse(readFileSync(new URL(`../../../docs/automation/${name}.json`, import.meta.url), 'utf8'));
const template = load('lessonlock-approval-expired');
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

// The other two templates (decision K) react to comments Lessonlock posts as
// the acting person, not as the app, so they match on the wording alone.

const sentBack = load('lessonlock-sent-back');
const override = load('lessonlock-override-alert');
const phraseOf = (file) => file.rules[0].components
  .find((part) => part.component === 'CONDITION' && part.value.first === '{{comment.body}}').value.second;
const commentsOf = (file) => file.rules[0].components
  .filter((part) => part.type === 'jira.issue.comment').map((part) => part.value.comment);

test('each of the other templates is one rule on a new comment', () => {
  for (const file of [sentBack, override]) {
    assert.equal(file.rules.length, 1);
    assert.equal(file.rules[0].trigger.type, 'jira.issue.event.trigger:commented');
    assert.equal(file.rules[0].canOtherRuleTrigger, false);
    for (const field of ['id', 'created', 'updated']) assert.ok(Object.hasOwn(file.rules[0], field), field);
  }
});

test('they match the wording of the comments the code writes', () => {
  const sent = text(sendBackComment('The rollback plan is missing for the replica.'));
  assert.ok(sent.startsWith(phraseOf(sentBack)), sent);
  const over = text(overrideComment('Hotfix for the outage; the backfill waits.', '2026-11-18T09:00:00Z'));
  assert.ok(over.startsWith(phraseOf(override)), over);
});

test('they carry no author condition: these comments are a person\'s, not the app\'s', () => {
  for (const file of [sentBack, override]) {
    const conditions = file.rules[0].components.filter((part) => part.component === 'CONDITION').map((part) => part.value);
    assert.ok(!conditions.some((value) => value.first.includes('comment.author')));
  }
});

test('no template answers another template\'s comment, or its own', () => {
  const phrases = [trigger.second, phraseOf(sentBack), phraseOf(override)];
  const bodies = [
    text(expiryComment().content[0]),
    text(sendBackComment('A reason.')),
    text(overrideComment('A reason.', '2026-11-18T09:00:00Z')),
  ];
  // Each comment carries exactly one of the three phrases: its own.
  for (const body of bodies) assert.equal(phrases.filter((phrase) => body.includes(phrase)).length, 1, body);
  // No rule writes a comment that would set any rule off.
  for (const file of [template, sentBack, override]) {
    for (const own of commentsOf(file)) {
      for (const phrase of phrases) assert.ok(!own.includes(phrase), own);
    }
  }
});

test('the override payload names the work item but not the written reason', () => {
  const webhook = override.rules[0].components.find((part) => part.type === 'jira.issue.outgoing.webhook').value;
  assert.match(webhook.url, /^https:\/\/example\.com\//);
  assert.ok(webhook.customData.includes('{{issue.key}}'));
  // The reason can hold personal data: the scan blocks secrets but only flags names.
  assert.ok(!webhook.customData.includes('{{comment.body}}'));
  assert.doesNotMatch(webhook.customData, /reason/i);
});

test('the other templates name no project, owner or account either', () => {
  for (const file of [sentBack, override]) {
    const rule = file.rules[0];
    assert.deepEqual(rule.projects, []);
    assert.deepEqual(rule.collaborators, []);
    assert.equal(rule.authorAccountId ?? null, null);
    assert.equal(rule.actor ?? null, null);
    const raw = JSON.stringify(file);
    assert.doesNotMatch(raw, /ari:cloud|atlassian\.net/);
    assert.doesNotMatch(raw, /\b[0-9a-f]{24}\b|\b\d{6}:[0-9a-f-]{36}\b/);
  }
});
