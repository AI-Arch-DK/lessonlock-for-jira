import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accessRequestComment,
  APP_ROLE,
  askJira,
  askProject,
  parseRecipients,
  RECIPIENTS,
  UNREADABLE_TITLE,
  unreadableMessage,
  unreadableWarning,
} from '../../src/core/appaccess.js';
import { describeAudit } from '../../src/core/audit.js';
import { CODES } from '../../src/core/evaluate.js';

const textOf = (node) => {
  if (!node) return '';
  if (node.type === 'text') return node.text;
  if (node.type === 'mention') return `@${node.attrs.id}`;
  return (node.content ?? []).map(textOf).join('');
};
const mentionsIn = (doc) => JSON.stringify(doc).match(/"type":"mention"/g)?.length ?? 0;

test('S1: the gate message keeps the code and names the cause and the fix', () => {
  const message = unreadableMessage('PAY-48');
  assert.match(message, new RegExp(`^Lessonlock: ${CODES.CHECKS_UNVERIFIABLE}\\. Lessonlock cannot see PAY-48 as an app`));
  assert.match(message, /Browse projects/);
  assert.match(message, new RegExp(APP_ROLE));
  assert.match(message, /security level/);
  assert.doesNotMatch(message, /Try again/, 'waiting would not help');
  // The panel shows the title and this body, and holds no words of its own.
  assert.match(UNREADABLE_TITLE, /cannot see this work item as an app/);
  assert.match(unreadableWarning('PAY-48'), /every gated transition of PAY-48/);
  assert.match(unreadableWarning('PAY-48'), /CHECKS_UNVERIFIABLE/);
  assert.doesNotMatch(unreadableWarning('PAY-48'), /^Lessonlock cannot see/, 'the title says that; the body does not repeat it');
  // The permission scheme and the security level are what to check. A data security policy is named once, as not the
  // cause: under one Jira refuses the transition before the gate is asked and hides the panel (measured 2026-12-09),
  // so neither text is shown there and neither sends the reader to an organization admin.
  for (const text of [message, unreadableWarning('PAY-48')]) {
    assert.match(text, /^(Lessonlock: CHECKS_UNVERIFIABLE\. Lessonlock cannot see PAY-48 as an app, so the transition is blocked\. )?Check that the project's permission scheme/, text);
    assert.match(text, /A data security policy is not the cause/, text);
    assert.ok(text.indexOf('Browse projects') < text.indexOf('data security policy'), text);
    assert.doesNotMatch(text, /organization admin|Atlassian Administration/, text);
  }
});

test('S1: the recipients are the three choices and nothing else', () => {
  assert.deepEqual(Object.keys(RECIPIENTS), ['project', 'jira', 'both']);
  for (const value of ['project', 'jira', 'both']) assert.equal(parseRecipients(value), value);
  for (const bad of ['', 'everyone', null, undefined, 42, { value: 'both' }]) assert.equal(parseRecipients(bad), null, String(bad));
  assert.equal(askProject('project') && askProject('both') && !askProject('jira'), true);
  assert.equal(askJira('jira') && askJira('both') && !askJira('project'), true);
});

test('S1: the comment mentions the project administrators the app could read, and addresses the Jira administrators by role', () => {
  const both = accessRequestComment({ key: 'PAY-48', recipients: 'both', projectAdmins: ['a1', 'a2', 'a1'] });
  assert.equal(both.type, 'doc');
  assert.equal(mentionsIn(both), 2, 'each administrator once');
  const text = textOf(both);
  assert.match(text, /^Project administrators @a1 @a2 and Jira administrators: Lessonlock cannot see this work item as an app/);
  assert.match(text, /transitions of PAY-48 with CHECKS_UNVERIFIABLE/);
  assert.match(text, /Jira administrators: check that this project's permission scheme gives the project role atlassian-addons-project-access "Browse projects"/);
  assert.match(text, /Project administrators: if the work item has a security level/);
  assert.match(text, /pass this request on to a Jira administrator, who can check the project's permission scheme/);
  // Sent from the panel, which a data security policy would have hidden: the policy is not the cause, and is said so.
  assert.match(text, /A data security policy is not the cause/);
  assert.ok(text.indexOf('Browse projects') < text.indexOf('data security policy'), 'what to check first, as in the gate message');
  assert.doesNotMatch(text, /organization admin/);
  assert.match(text, /Sent from the Lessonlock panel/);

  const jira = accessRequestComment({ key: 'PAY-48', recipients: 'jira', projectAdmins: ['a1'] });
  assert.equal(mentionsIn(jira), 0, 'the Jira administrators cannot be looked up; the project ones were not asked');
  assert.match(textOf(jira), /^Jira administrators: /);
  assert.doesNotMatch(textOf(jira), /Project administrators:/);

  const project = accessRequestComment({ key: 'PAY-48', recipients: 'project', projectAdmins: [] });
  assert.equal(mentionsIn(project), 0);
  assert.match(textOf(project), /^Project administrators: /, 'no one to mention: addressed by role');
  assert.doesNotMatch(textOf(project), /Jira administrators: ask/);
  assert.match(textOf(project), /A data security policy is not the cause/, 'a request to the project administrators alone says so too');

  const unreadableRole = accessRequestComment({ key: 'PAY-48', recipients: 'both', projectAdmins: [null, '', 7] });
  assert.equal(mentionsIn(unreadableRole), 0);
  assert.match(textOf(unreadableRole), /^Project administrators and Jira administrators: /);
});

test('S1: the audit entry names the recipients and the mentions', () => {
  const entry = { action: 'APP_ACCESS_REQUESTED', actor: 'someone', detail: { key: 'PAY-48', to: 'both', mentioned: 2 } };
  const described = describeAudit(entry);
  assert.equal(described.label, 'Access for the app requested');
  assert.equal(described.detail, 'sent to the project and the Jira administrators; 2 project administrators mentioned');
  assert.equal(describeAudit({ ...entry, detail: { to: 'jira', mentioned: 0 } }).detail, 'sent to the Jira administrators; 0 project administrators mentioned');
  assert.equal(describeAudit({ ...entry, detail: { to: 'project', mentioned: 1 } }).detail, 'sent to the project administrators; 1 project administrator mentioned');
});
