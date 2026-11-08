import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToBlocks } from '../../src/core/adf.js';
import { describeAudit } from '../../src/core/audit.js';
import { stampHash } from '../../src/core/evaluate.js';
import { extractLessons } from '../../src/core/extract.js';
import { DEFAULT_PRIVACY_LEVEL, fallbackLevel, isPrivacyLevel, levelOf, mostRestrictive, responseLevel } from '../../src/core/privacy.js';
import { SAMPLE_LABEL, sampleIssueTypes, sampleItems } from '../../src/core/sample.js';

test('privacy: projects without a setting are FILTERED, unknown values count as SEALED', () => {
  assert.equal(DEFAULT_PRIVACY_LEVEL, 'FILTERED');
  assert.equal(levelOf({}, '10000'), 'FILTERED');
  assert.equal(levelOf({ 10000: 'OPEN' }, '10000'), 'OPEN');
  assert.equal(levelOf({ 10000: 'public' }, '10000'), 'SEALED');
  assert.equal(isPrivacyLevel('SEALED'), true);
  assert.equal(isPrivacyLevel('toString'), false);
});

test('privacy: an admin chooses the level of projects without their own (A3)', () => {
  assert.equal(fallbackLevel(undefined), 'FILTERED');
  assert.equal(fallbackLevel(null), 'FILTERED');
  assert.equal(fallbackLevel('OPEN'), 'OPEN');
  assert.equal(fallbackLevel('nonsense'), 'SEALED', 'a bad stored default never opens anything');
  assert.equal(levelOf({}, '10000', 'SEALED'), 'SEALED');
  assert.equal(levelOf({}, '10000', 'OPEN'), 'OPEN');
  assert.equal(levelOf({ 10000: 'FILTERED' }, '10000', 'OPEN'), 'FILTERED', "a project's own level beats the default");
  assert.equal(levelOf({}, '10000', 'nonsense'), 'SEALED');
  const levels = { 10: 'OPEN' };
  assert.equal(responseLevel({ itemProjectId: '20', levels, fallback: 'OPEN' }), 'OPEN');
  assert.equal(responseLevel({ itemProjectId: '10', sourceProjectIds: ['20'], levels, fallback: 'SEALED' }), 'SEALED', 'a source project without a level follows the default');
  assert.equal(responseLevel({ itemProjectId: '10', sourceProjectIds: ['20'], levels }), 'FILTERED', 'no default stored: FILTERED');
  assert.equal(describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'defaultPrivacyLevel', value: 'SEALED' } }).detail,
    'Privacy level of projects without their own set to SEALED');
});

test('privacy: the most restrictive level wins', () => {
  assert.equal(mostRestrictive(['OPEN', 'OPEN']), 'OPEN');
  assert.equal(mostRestrictive(['OPEN', 'FILTERED']), 'FILTERED');
  assert.equal(mostRestrictive(['FILTERED', 'SEALED', 'OPEN']), 'SEALED');
  assert.equal(mostRestrictive(['OPEN', 'nonsense']), 'SEALED');
  assert.equal(mostRestrictive([]), 'FILTERED');
});

test('audit lines: app actions, former users and details', () => {
  const expired = describeAudit({
    action: 'CLEARANCE_EXPIRED',
    actor: null,
    detail: { reason: 'KNOWLEDGE_CHANGED', versions: { 'payments-db': { before: 2, after: 3 } }, notice: 'COMMENTED' },
  });
  assert.deepEqual(expired, { label: 'Approval expired', detail: 'KNOWLEDGE_CHANGED; payments-db v2 → v3; comment posted', by: 'app' });
  // Since the judge walkthrough of 2026-11-08 the entry names the stamp that
  // expired, as the comment on the work item does; older entries have none.
  const stamped = describeAudit({
    action: 'CLEARANCE_EXPIRED',
    actor: null,
    detail: { reason: 'KNOWLEDGE_CHANGED', versions: { 'payments-db': { before: 2, after: 3 } }, stamp: 'ac577a86ab4c', notice: 'COMMENTED' },
  });
  assert.equal(stamped.detail, 'KNOWLEDGE_CHANGED; payments-db v2 → v3; stamp ac577a86ab4c; comment posted');

  const stamp = { components: { 'payments-db': 2 }, lessons: ['L1'], attestations: [] };
  const erased = describeAudit({ action: 'CLEARANCE_APPROVED', actor: null, detail: { selfApproved: true, stamp } });
  assert.equal(erased.by, 'former-user');
  assert.equal(erased.detail, `Approved at payments-db v2; stamp ${stampHash(stamp)}; self-approved by the assignee`);

  assert.equal(describeAudit({ action: 'LESSON_CONFIRMED', actor: 'a', detail: { versions: { 'payments-db': 3 } } }).detail, 'Knowledge version now payments-db v3');
  assert.equal(describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'privacyLevel', projectKey: 'PAY', value: 'SEALED' } }).detail, 'Privacy level of project PAY set to SEALED');
  assert.equal(describeAudit({ action: 'SOMETHING_NEW', actor: 'a', detail: null }).label, 'SOMETHING_NEW');
});

test('audit lines: attestations name the check, the lesson and the evidence', () => {
  const detail = { checkId: 'C1', check: 'Migration sets lock_timeout', lesson: 'Every migration on payments-db sets lock_timeout.', evidence: 'PR 12' };
  assert.deepEqual(describeAudit({ action: 'CHECK_ATTESTED', actor: 'a', detail }), {
    label: 'Check attested',
    detail: '"Migration sets lock_timeout" from the lesson "Every migration on payments-db sets lock_timeout."; evidence: PR 12',
    by: 'user',
  });
  assert.equal(
    describeAudit({ action: 'ATTESTATION_WITHDRAWN', actor: 'a', detail }).detail,
    '"Migration sets lock_timeout" from the lesson "Every migration on payments-db sets lock_timeout."',
  );
  // Entries written by earlier versions carry only the check ID.
  assert.equal(describeAudit({ action: 'CHECK_ATTESTED', actor: 'a', detail: { checkId: 'C1' } }).detail, '');
});

const TYPES = [
  { id: '1', name: 'Sub-task', subtask: true },
  { id: '2', name: 'Story', subtask: false },
  { id: '3', name: 'Bug', subtask: false },
  { id: '4', name: 'Task', subtask: false },
];

test('sample: picks an incident-like type and a task', () => {
  assert.deepEqual(sampleIssueTypes(TYPES), { incident: TYPES[2], change: TYPES[3] });
  const withIncident = [...TYPES, { id: '5', name: 'Incident', subtask: false }];
  assert.equal(sampleIssueTypes(withIncident).incident.id, '5');
  assert.equal(sampleIssueTypes([{ id: '9', name: 'Epic', subtask: false }]).change.id, '9');
  assert.equal(sampleItems({ projectId: '10000', component: { id: '1', name: 'x' }, types: [TYPES[0]] }), null);
});

test('sample: the incident yields two lessons, one with a label rule, scoped to the component', () => {
  const items = sampleItems({ projectId: '10000', component: { id: '10010', name: 'payments-db' }, types: TYPES });
  const [incident, change] = items;
  assert.equal(incident.role, 'incident');
  assert.deepEqual(incident.fields.components, [{ id: '10010' }]);
  assert.ok(incident.fields.labels.includes(SAMPLE_LABEL) && incident.fields.labels.includes('incident'));
  assert.deepEqual(change.fields.labels, [SAMPLE_LABEL]);

  const extraction = extractLessons(adfToBlocks(incident.fields.description));
  assert.equal(extraction.proposals.length, 2, 'the timeline is not a lesson');
  assert.match(extraction.rationale, /lock_timeout/);
  assert.match(extraction.proposals[0].statement, /Every migration on payments-db sets lock_timeout\./);
  const rule = extraction.proposals[1].checks.find((check) => check.kind === 'FIELD_RULE');
  assert.deepEqual(rule?.rule, { type: 'label', label: 'rollback-plan' });

  // The change has no rollback-plan label yet: the label rule will be open.
  assert.ok(!change.fields.labels.includes('rollback-plan'));
});
