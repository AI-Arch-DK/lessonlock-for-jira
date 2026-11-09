import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import { buildStamp, CODES, evaluate } from '../../src/core/evaluate.js';
import { appliesInProject, lessonScopeWords, parseLessonScope, readLessonScope, scopeLessons, scopeProposals } from '../../src/core/scope.js';
import { lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

// Lessons learned in project 100 (PAY); a change in project 200 shares the component name.
const from = (lesson, projectId) => ({ ...lesson, source: { issueId: `S-${lesson.id}`, issueKey: 'PAY-4', projectId } });
const pay = [from(lockTimeout, '100'), from(rollbackPlan, '100')];

test('only an explicit "project" narrows; anything else applies lessons across the site', () => {
  assert.equal(readLessonScope('project'), 'project');
  for (const stored of [undefined, null, 'site', 'PROJECT', 'team', 1, {}]) assert.equal(readLessonScope(stored), 'site', String(stored));
  assert.deepEqual(parseLessonScope('site'), { ok: true, scope: 'site' });
  assert.deepEqual(parseLessonScope('project'), { ok: true, scope: 'project' });
  for (const value of ['', 'Project', null, ['project']]) assert.equal(parseLessonScope(value).ok, false);
});

test('under the project scope a lesson applies in its incident\'s project and where it was linked; unknown applies', () => {
  assert.equal(appliesInProject(pay[0], '100'), true);
  assert.equal(appliesInProject(pay[0], '200'), false);
  assert.equal(appliesInProject(pay[0], '200', new Set(['200'])), true, 'a further incident in 200 confirms it');
  assert.equal(appliesInProject(lockTimeout, '200'), true, 'no source project: still applies');
  assert.equal(appliesInProject(pay[0], null), true, 'work item project unknown: still applies');
  assert.equal(appliesInProject(from(lockTimeout, 100), '100'), true, 'numbers and strings compare alike');
  assert.deepEqual(scopeLessons(pay, { scope: 'site', projectId: '200' }).map((l) => l.id), ['L1', 'L2']);
  assert.deepEqual(scopeLessons(pay, { scope: 'project', projectId: '200' }), []);
  assert.deepEqual(scopeLessons(pay, { scope: 'project', projectId: '200', linkedOf: new Map([['L2', new Set(['200'])]]) }).map((l) => l.id), ['L2']);
});

test('a change in another project: blocked across the site, NO_LESSONS when scoped; its approval does not expire', () => {
  const change = pay48({ id: '20048', key: 'OPS-48', projectId: '200' });
  assert.equal(evaluate({ item: change, lessons: pay, versions: { 'payments-db': 2 } }).gate.code, CODES.CHECKS_OPEN);
  const scoped = scopeLessons(pay, { scope: 'project', projectId: change.projectId });
  assert.equal(evaluate({ item: change, lessons: scoped, versions: { 'payments-db': 2 } }).gate.code, CODES.NO_LESSONS);
  // Approved under the site scope with L1 only; L3 is then confirmed in project 100.
  const before = evaluate({ item: change, lessons: [pay[0]], attestations: [{ id: 'A1', checkId: 'C1' }], versions: { 'payments-db': 1 } });
  const clearance = { id: 'K7', approvedAt: '2026-11-09T12:00:00Z', stamp: buildStamp(before) };
  const later = [...pay.slice(0, 1), from(replicaLag, '100')];
  const linkedOf = new Map([['L1', new Set(['200'])]]);
  const after = evaluate({
    item: change,
    lessons: scopeLessons(later, { scope: 'project', projectId: '200', linkedOf }),
    attestations: [{ id: 'A1', checkId: 'C1' }],
    clearance,
    versions: { 'payments-db': 2 },
  });
  assert.equal(after.clearance.status, 'VALID', 'the lesson from project 100 never applied in 200');
  assert.equal(after.gate.code, CODES.CLEARED);
});

test('the panel hints only at proposals that could apply here', () => {
  const proposals = [{ id: 'P1', projectId: '100' }, { id: 'P2', projectId: '200' }, { id: 'P3', projectId: null }];
  assert.deepEqual(scopeProposals(proposals, { scope: 'site', projectId: '200' }).map((p) => p.id), ['P1', 'P2', 'P3']);
  assert.deepEqual(scopeProposals(proposals, { scope: 'project', projectId: '200' }).map((p) => p.id), ['P2', 'P3']);
});

test('the audit log names the scope; one place decides, for every reader', () => {
  const line = (value) => describeAudit({ action: 'SETTING_CHANGED', detail: { setting: 'lessonScope', value } }).detail;
  assert.equal(line('project'), 'Lessons apply only in the project of the incident they came from');
  assert.equal(line('site'), 'Lessons apply across the site');
  assert.equal(lessonScopeWords('nonsense'), 'Lessons apply across the site');
  const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
  const service = read('service.js');
  assert.match(service, /const lessons = await inScope\(found, item\);/);
  assert.match(service, /readLessonScope\(\(await getSettings\(\)\)\.lessonScope\)/);
  assert.match(read('store/settings.js'), /lessonScope: 'site'/);
  assert.match(read('resolvers/index.js'), /scopeProposals\(waiting, \{ scope: readLessonScope\(settings\.lessonScope\), projectId: result\.item\.projectId \}\)/);
  // The gate, the expiry job, Rovo and MCP and the companion all go through evaluateItem.
  for (const file of ['gate.js', 'expiry.js', 'rovo.js', 'companion.js']) assert.match(read(file), /evaluateItem\(/, file);
});
