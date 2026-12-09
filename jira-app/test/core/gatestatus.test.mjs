import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildStamp, CODES, evaluate, stampHash } from '../../src/core/evaluate.js';
import { approvalLine, checksLine, contextStatus, dynamicStatus, GATE_TITLES, GLANCE, gateAppearance, NO_LESSONS_LINE, PANEL_HINT } from '../../src/core/gatestatus.js';
import { SUBTASK_SKIPPED } from '../../src/core/subtask.js';
import { cacheLesson, lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

// The gate's status in the right-hand column (jira:issueContext) is read from
// the same evaluation as the gate and the panel. These tests run the real
// evaluate() and check what the column would show for each reason code.

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const attested = [{ id: 'A1', checkId: 'C1', attestedAt: '2026-11-20T10:00:00Z' }];
const approve = (evaluation) => ({ id: 'K1', approvedAt: '2026-11-20T11:00:00Z', selfApproved: false, stamp: buildStamp(evaluation) });
const lessonTitles = [lockTimeout, rollbackPlan, replicaLag, cacheLesson].map((lesson) => lesson.title);
const shown = (status) => [status.code, status.title, ...status.lines, status.hint ?? ''].join('\n');

test('every reason code of the gate has a title and a lozenge colour', () => {
  for (const code of Object.values(CODES)) assert.ok(GATE_TITLES[code], `title for ${code}`);
  assert.equal(gateAppearance(CODES.CLEARED, true), 'success');
  assert.equal(gateAppearance(CODES.CHECKS_OPEN, false), 'removed');
  assert.equal(gateAppearance(CODES.OVERRIDDEN, true), 'moved', 'an override lets one transition through, it is not green');
  assert.equal(gateAppearance(CODES.NO_LESSONS, true), 'default');
});

test('open checks: the code, the banner title, the counts, not approved, and where the details are', () => {
  const evaluation = evaluate({ item: pay48({ labels: [] }), lessons: [lockTimeout, rollbackPlan] });
  const status = contextStatus({ evaluation, components: ['payments-db'], gateSeenAt: '2026-11-20T10:00:00Z', appCanRead: true });
  assert.equal(status.code, CODES.CHECKS_OPEN);
  assert.equal(status.appearance, 'removed');
  assert.equal(status.title, 'Blocked: checks are open');
  assert.deepEqual(status.lines, ['2 lessons apply; 2 of 2 checks open.', 'Not approved yet.']);
  assert.equal(status.hint, PANEL_HINT);
});

test('cleared: all checks done and the approval with its stamp hash, the one the gate message quotes', () => {
  const ready = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested });
  const clearance = approve(ready);
  const evaluation = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested, clearance });
  const status = contextStatus({ evaluation, components: ['payments-db'], gateSeenAt: '2026-11-20T10:00:00Z' });
  assert.equal(status.code, CODES.CLEARED);
  assert.equal(status.appearance, 'success');
  const hash = stampHash(clearance.stamp);
  assert.deepEqual(status.lines, ['1 lesson applies; all 1 check done.', `Approved · stamp ${hash}.`]);
  assert.ok(evaluation.gate.message.includes(hash), 'the same hash as the gate message');
});

test('knowledge changed: the approval expired and stays in the history, with its stamp hash', () => {
  const ready = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested, versions: { 'payments-db': 1 } });
  const clearance = approve(ready);
  const evaluation = evaluate({ item: pay48(), lessons: [lockTimeout, replicaLag], attestations: attested, clearance, versions: { 'payments-db': 2 } });
  const status = contextStatus({ evaluation, components: ['payments-db'] });
  assert.equal(status.code, CODES.KNOWLEDGE_CHANGED);
  assert.equal(status.title, 'Blocked: the approval expired — the team learned something new');
  assert.ok(status.lines.includes(`Approval expired · stamp ${stampHash(clearance.stamp)}; it stays in the history.`));
});

test('an override says which block it overrode and that nothing is approved', () => {
  const evaluation = evaluate({ item: pay48({ labels: [] }), lessons: [rollbackPlan], override: { id: 'O1', expiresAt: '2026-11-21T10:00:00Z' } });
  const status = contextStatus({ evaluation, components: ['payments-db'] });
  assert.equal(status.code, CODES.OVERRIDDEN);
  assert.equal(status.appearance, 'moved');
  assert.equal(status.lines[0], 'Overridden block: CHECKS_OPEN. Nothing is approved.');
});

test('the notices of the panel become one line each: the gate never seen, and a work item the app cannot read', () => {
  const evaluation = evaluate({ item: pay48({ labels: [] }), lessons: [rollbackPlan] });
  const status = contextStatus({ evaluation, components: ['payments-db'], gateSeenAt: null, appCanRead: false });
  assert.ok(status.lines.some((line) => line.startsWith('Lessonlock cannot see this work item as an app')));
  assert.ok(status.lines.some((line) => line.startsWith('The gate has not run in this project yet')));
  // Not asked (no lessons) or seen: no notice.
  const quiet = contextStatus({ evaluation, components: ['payments-db'], gateSeenAt: undefined, appCanRead: undefined });
  assert.equal(quiet.lines.length, 2);
});

test('no lessons: one neutral line, no lozenge, and never a word that could read as an approval', () => {
  const none = contextStatus({ evaluation: evaluate({ item: pay48({ components: ['frontend'] }), lessons: [lockTimeout] }), components: ['frontend'] });
  assert.equal(none.appearance, null);
  assert.equal(none.hint, null);
  assert.deepEqual(none.lines, [NO_LESSONS_LINE.NONE]);
  assert.match(none.lines[0], /This is not an approval\./);
  const bare = contextStatus({ evaluation: evaluate({ item: pay48({ components: [] }), lessons: [lockTimeout] }), components: [] });
  assert.deepEqual(bare.lines, ['Lessons apply through components, and this work item has none.']);
  const sub = contextStatus({ evaluation: evaluate({ item: pay48(), lessons: [], skipped: SUBTASK_SKIPPED }), components: ['payments-db'] });
  assert.deepEqual(sub.lines, [NO_LESSONS_LINE.SUBTASK]);
  for (const status of [none, bare, sub]) assert.doesNotMatch(shown(status), /approved|cleared|ready/i);
});

test('the column names no lesson and no check: counts, codes and the stamp hash only', () => {
  const evaluation = evaluate({ item: pay48({ labels: [] }), lessons: [lockTimeout, rollbackPlan, replicaLag] });
  const text = shown(contextStatus({ evaluation, components: ['payments-db'], gateSeenAt: null, appCanRead: false }));
  for (const title of lessonTitles) assert.ok(!text.includes(title), title);
  for (const lesson of evaluation.lessons) for (const check of lesson.checks) assert.ok(!text.includes(check.title), check.title);
});

test('the counts read right for one and for many', () => {
  assert.equal(checksLine({ lessons: [{ checks: [{}] }], openChecks: 1 }), '1 lesson applies; 1 of 1 check open.');
  assert.equal(checksLine({ lessons: [{ checks: [{}, {}] }, { checks: [{}] }], openChecks: 0 }), '2 lessons apply; all 3 checks done.');
  assert.equal(checksLine({ lessons: [{ checks: [] }], openChecks: 0 }), '1 lesson applies, with no checks.');
  assert.equal(approvalLine(null), 'Not approved yet.');
  assert.equal(approvalLine({ status: 'NONE', reason: null }), 'Not approved yet.');
  assert.equal(approvalLine({ status: 'VALID', stampHash: 'abc123def456' }), 'Approved · stamp abc123def456.');
});

test('the collapsed lozenge: one short word for what the gate does now, nothing where no lesson applies, Blocked where the app cannot read', () => {
  const blocked = evaluate({ item: pay48({ labels: [] }), lessons: [rollbackPlan] });
  assert.deepEqual(dynamicStatus(blocked), { status: { type: 'lozenge', value: { label: 'Blocked', type: 'removed' } } });
  assert.deepEqual(dynamicStatus(evaluate({ item: pay48({ components: ['frontend'] }), lessons: [lockTimeout] })), {});
  assert.deepEqual(dynamicStatus(null), { status: { type: 'lozenge', value: { label: 'Blocked', type: 'removed' } } });
  const ready = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested });
  const cleared = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested, clearance: approve(ready) });
  assert.deepEqual(dynamicStatus(cleared).status.value, { label: 'Ready', type: 'success' });
  const expired = evaluate({ item: pay48(), lessons: [lockTimeout, replicaLag], attestations: attested, clearance: approve(ready) });
  assert.equal(expired.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.deepEqual(dynamicStatus(expired).status.value, { label: 'Expired', type: 'removed' });
  const overridden = evaluate({ item: pay48({ labels: [] }), lessons: [rollbackPlan], override: { id: 'O1', expiresAt: '2026-11-21T10:00:00Z' } });
  assert.deepEqual(dynamicStatus(overridden).status.value, { label: 'Passes once', type: 'moved' });
  // A code without a word of its own would be blocked, never shown green.
  assert.deepEqual(dynamicStatus({ gate: { code: 'SOMETHING_NEW', pass: true } }).status.value, { label: 'Blocked', type: 'removed' });
});

test('every reason code but NO_LESSONS has a word, at most 11 characters, green only where the gate lets the work item through', () => {
  const words = Object.values(CODES).filter((code) => code !== CODES.NO_LESSONS);
  assert.deepEqual(Object.keys(GLANCE).sort(), words.sort());
  for (const [code, word] of Object.entries(GLANCE)) assert.ok(word.length <= 11, `${code}: ${word}`);
  for (const code of [CODES.KNOWLEDGE_CHANGED, CODES.SCOPE_CHANGED, CODES.EVIDENCE_CHANGED]) assert.equal(GLANCE[code], 'Expired', code);
  // Every appearance is one Jira accepts for an issue context status.
  const types = new Set(['default', 'inprogress', 'moved', 'new', 'removed', 'success']);
  for (const code of words) assert.ok(types.has(gateAppearance(code, code === CODES.CLEARED || code === CODES.OVERRIDDEN)), code);
});

test('the manifest: the column on every work item, its resolver and its dynamic status declared, no new scope', () => {
  const manifest = read('../../manifest.yml');
  const module = manifest.match(/ {2}jira:issueContext:\n((?: {4}.*\n)+)/)?.[1] ?? '';
  assert.match(module, /- key: lessonlock-issue-context\n/);
  assert.match(module, /resource: context\n/);
  assert.match(module, /resolver:\n\s+function: resolver\n/);
  assert.match(module, /dynamicProperties:\n\s+function: context-status\n/);
  assert.doesNotMatch(module, /displayConditions/);
  // The collapsed row: title, label and lozenge side by side, about 370 px wide. Seen on development 2026-12-09:
  // with "Lessonlock gate" and "Lessonlock" both were cut to "Lessonlo…", with "Lessonlock" and "Gate" the title
  // still was; and the external icon rendered as a broken image. Forge requires a label of at least one character.
  const title = module.match(/\n\s+title: (.+)\n/)[1];
  const label = module.match(/\n\s+label: (.+)\n/)[1];
  assert.equal(title, 'Lessonlock');
  assert.equal(label, "' '", 'a label that shows nothing, so the title keeps its room');
  assert.doesNotMatch(module, /\n\s+icon:/);
  assert.match(manifest, /- key: context-status\n\s+handler: index\.contextStatus\n/);
  assert.match(manifest, /- key: context\n\s+path: src\/frontend\/context\.jsx\n/);
  assert.match(read('../../src/index.js'), /export \{ contextStatus \} from '\.\/contextstatus';/);
  const scopes = manifest.match(/ {2}scopes:\n((?: {4}- .*\n)+)/)[1].match(/- (\S+)/g).map((line) => line.slice(2));
  assert.deepEqual(scopes, ['read:jira-work', 'write:jira-work', 'report:personal-data'], 'scopes are frozen');
});

test('the column keeps the code on a line of its own, so a narrow column never squeezes it to its first letter', () => {
  const source = read('../../src/frontend/context.jsx');
  assert.match(source, /<Stack space="space\.100">\n\s+<Lozenge appearance=\{status\.appearance\} maxWidth="100%">\{status\.code\}<\/Lozenge>/);
  assert.doesNotMatch(source, /<Inline/);
});

test('in the panel too, no lozenge is squeezed: the banner code stands on its own line and every row with a lozenge wraps', () => {
  const panel = read('../../src/frontend/index.jsx');
  assert.match(panel, /<Stack space="space\.050">\n\s+<Lozenge appearance=\{overridden \? 'moved' : gate\.pass \? 'success' : 'removed'\} maxWidth="100%">\{gate\.code\}<\/Lozenge>/);
  // Every <Inline> … </Inline> that holds a lozenge may wrap, so a long text beside it moves down instead.
  const rows = [...panel.matchAll(/<Inline\b([^>]*)>([\s\S]*?)<\/Inline>/g)].filter(([, , body]) => body.includes('<Lozenge'));
  assert.ok(rows.length >= 5, `${rows.length} rows with a lozenge`);
  for (const [, attributes, body] of rows) assert.match(attributes, /shouldWrap/, body.trim().slice(0, 80));
});
