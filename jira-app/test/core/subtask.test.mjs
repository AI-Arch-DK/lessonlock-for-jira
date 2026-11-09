import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import { summarize } from '../../src/core/disclosure.js';
import { buildStamp, CODES, evaluate } from '../../src/core/evaluate.js';
import { skipsSubtask, SUBTASK_SKIPPED } from '../../src/core/subtask.js';
import { lockTimeout, pay48, rollbackPlan } from './fixtures.mjs';

const subtask = (overrides = {}) => pay48({ id: '10050', key: 'PAY-50', subtask: true, ...overrides });

test('only an explicit off leaves sub-tasks ungated; anything else keeps the gate on', () => {
  assert.equal(skipsSubtask(subtask(), false), true);
  for (const value of [true, undefined, null, 'false', 0, {}]) assert.equal(skipsSubtask(subtask(), value), false, String(value));
  // Not a sub-task: the setting does not matter.
  assert.equal(skipsSubtask(pay48(), false), false);
  assert.equal(skipsSubtask({ ...pay48(), subtask: 'yes' }, false), false);
  assert.equal(skipsSubtask(null, false), false);
});

test('a skipped sub-task passes with NO_LESSONS and says why; gated, it is checked like any work item', () => {
  const gated = evaluate({ item: subtask(), lessons: [lockTimeout, rollbackPlan], versions: { 'payments-db': 2 } });
  assert.equal(gated.gate.code, CODES.CHECKS_OPEN);
  assert.equal(gated.skipped, null);
  const skipped = evaluate({ item: subtask(), lessons: [lockTimeout, rollbackPlan], versions: { 'payments-db': 2 }, skipped: SUBTASK_SKIPPED });
  assert.equal(skipped.gate.code, CODES.NO_LESSONS);
  assert.equal(skipped.gate.pass, true);
  assert.equal(skipped.lessons.length, 0);
  assert.equal(skipped.openChecks, 0);
  assert.equal(skipped.skipped, SUBTASK_SKIPPED);
  assert.equal(skipped.gate.message, 'No Lessonlock lessons apply to PAY-50: it is a sub-task, and on this site the gate does not apply to sub-tasks (a Lessonlock admin setting).');
  // An approval given while it was gated neither blocks nor expires it.
  const before = evaluate({ item: subtask(), lessons: [lockTimeout], attestations: [{ id: 'A1', checkId: 'C1' }], versions: { 'payments-db': 1 } });
  const clearance = { id: 'K9', approvedAt: '2026-11-09T12:00:00Z', stamp: buildStamp(before) };
  const later = evaluate({ item: subtask(), lessons: [lockTimeout, rollbackPlan], clearance, versions: { 'payments-db': 2 }, skipped: SUBTASK_SKIPPED });
  assert.equal(later.gate.code, CODES.NO_LESSONS);
  assert.notEqual(later.clearance.status, 'EXPIRED');
  // Without the reason the message is the usual one.
  assert.equal(evaluate({ item: subtask({ components: [] }), lessons: [] }).gate.message, 'No Lessonlock lessons apply to PAY-50.');
});

test('AI clients get the same reason, and the audit log names the setting', () => {
  const skipped = evaluate({ item: subtask(), lessons: [lockTimeout], versions: { 'payments-db': 1 }, skipped: SUBTASK_SKIPPED });
  assert.equal(summarize(skipped).note, 'This work item is a sub-task, and on this site the Lessonlock gate does not apply to sub-tasks.');
  assert.equal(summarize(evaluate({ item: pay48({ components: [] }), lessons: [] })).note, 'No confirmed Lessonlock lessons apply to the components of this work item.');
  const line = (value) => describeAudit({ action: 'SETTING_CHANGED', detail: { setting: 'gateSubtasks', value } }).detail;
  assert.equal(line(false), 'The gate no longer applies to sub-tasks');
  assert.equal(line(true), 'The gate applies to sub-tasks');
});

test('one place decides, for every reader; the type comes from Jira', () => {
  const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
  const service = read('service.js');
  assert.match(service, /skipsSubtask\(item, \(await getSettings\(\)\)\.gateSubtasks\)/);
  assert.match(service, /skipped \? \[\] : confirmedLessonsFor\(item\.components\)/);
  assert.match(service, /evaluate\(\{ item, lessons, attestations, clearance, versions, override, skipped \}\)/);
  assert.match(read('jira.js'), /subtask: values\.issuetype\?\.subtask === true/);
  // The gate, the panel, Rovo and MCP, the companion and the expiry job all evaluate through evaluateItem.
  for (const file of ['gate.js', 'expiry.js', 'rovo.js', 'companion.js', 'resolvers/index.js']) {
    const source = read(file);
    assert.match(source, /evaluateItem\(/, file);
    assert.doesNotMatch(source, /[^.]\bevaluate\(\{/, file);
  }
  assert.match(read('store/settings.js'), /gateSubtasks: true/);
});
