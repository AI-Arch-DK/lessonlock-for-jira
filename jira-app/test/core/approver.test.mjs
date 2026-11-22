import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  APPROVER_OPTIONS,
  APPROVER_PERMISSIONS,
  approverWords,
  FALLBACK_APPROVER,
  mayReview,
  notApproverMessage,
  parseApproverPermission,
  readApproverPermission,
  reviewPermission,
} from '../../src/core/approver.js';
import { describeAudit } from '../../src/core/audit.js';
import { UNREADABLE } from '../../src/core/aicontrols.js';

test('the admin chooses anyone who may edit or one listed permission', () => {
  for (const value of [null, undefined, '', 'EDIT_ISSUES']) assert.deepEqual(parseApproverPermission(value), { ok: true, permission: null });
  for (const key of Object.keys(APPROVER_PERMISSIONS)) assert.deepEqual(parseApproverPermission(key), { ok: true, permission: key });
  for (const value of ['BROWSE_PROJECTS', 'resolve_issues', 'ADMINISTER', 42, { permission: 'RESOLVE_ISSUES' }, ['CLOSE_ISSUES']]) {
    assert.equal(parseApproverPermission(value).ok, false, JSON.stringify(value));
  }
  assert.deepEqual(Object.keys(APPROVER_PERMISSIONS), ['RESOLVE_ISSUES', 'CLOSE_ISSUES', 'TRANSITION_ISSUES', 'ADMINISTER_PROJECTS']);
  assert.equal(APPROVER_OPTIONS[0].value, 'EDIT_ISSUES');
  assert.equal(APPROVER_OPTIONS.length, 5);
});

test('a stored value that cannot be read fails closed, never back to anyone who may edit', () => {
  assert.deepEqual(readApproverPermission(undefined), { permission: null, invalid: false });
  assert.deepEqual(readApproverPermission('CLOSE_ISSUES'), { permission: 'CLOSE_ISSUES', invalid: false });
  for (const stored of [UNREADABLE, 'BROWSE_PROJECTS', 'EDIT_ISSUES', 7, {}]) {
    assert.deepEqual(readApproverPermission(stored), { permission: FALLBACK_APPROVER, invalid: true }, JSON.stringify(stored));
  }
});

test('the reviewer needs the chosen permission in place of Edit issues', () => {
  assert.equal(reviewPermission(null), 'EDIT_ISSUES');
  assert.equal(reviewPermission('RESOLVE_ISSUES'), 'RESOLVE_ISSUES');
  assert.equal(mayReview(null, { EDIT_ISSUES: true }), true);
  assert.equal(mayReview(null, { EDIT_ISSUES: false }), false);
  // A release manager who may resolve but not edit.
  assert.equal(mayReview('RESOLVE_ISSUES', { RESOLVE_ISSUES: true, EDIT_ISSUES: false }), true);
  // An editor without the chosen permission.
  assert.equal(mayReview('RESOLVE_ISSUES', { EDIT_ISSUES: true }), false);
  assert.equal(mayReview('CLOSE_ISSUES', null), false);
});

test('the rule in words: the panel, the refusal and the audit log', () => {
  assert.equal(approverWords(null), 'anyone who may edit the work item');
  assert.equal(approverWords('ADMINISTER_PROJECTS'), 'people with the Jira permission Administer projects on the work item');
  assert.match(notApproverMessage('RESOLVE_ISSUES', 'PAY-11'), /^On this site only people with the Jira permission Resolve issues on the work item may approve PAY-11, send it back or revoke its approval/);
  const line = (value) => describeAudit({ action: 'SETTING_CHANGED', detail: { setting: 'approverPermission', value } }).detail;
  assert.equal(line('CLOSE_ISSUES'), 'Who may approve and send back: people with the Jira permission Close issues on the work item');
  assert.equal(line(null), 'Who may approve and send back: anyone who may edit the work item');
});

test('Approve, Send back and Revoke approval check the rule; the other writes still need Edit issues', () => {
  const source = readFileSync(new URL('../../src/resolvers/index.js', import.meta.url), 'utf8');
  const body = (name) => {
    const start = source.indexOf(`define('${name}'`);
    assert.ok(start >= 0, name);
    const next = source.indexOf('\ndefine(', start + 1);
    return source.slice(start, next < 0 ? undefined : next);
  };
  for (const name of ['approve', 'sendBack', 'revoke']) {
    assert.match(body(name), /await reviewed\(context\)/, name);
    assert.doesNotMatch(body(name), /await evaluated\(context\)/, name);
  }
  for (const name of ['attest', 'withdraw', 'overrideBlock']) assert.match(body(name), /await evaluated\(context\)/, name);
  // The permission asked of Jira comes from the stored setting, never the payload.
  assert.match(source, /userHasPermission\(issueId, reviewPermission\(permission\)\)/);
  assert.doesNotMatch(source, /userHasPermission\([^)]*payload/);
  // The gate does not read it: approving is the panel's business.
  for (const file of ['../../src/gate.js', '../../src/service.js', '../../src/rovo.js']) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /approverPermission|core\/approver/, file);
  }
});
