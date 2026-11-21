// Obedience sweep: an instruction is checked by doing exactly what it says and
// looking at what happens. Each test follows one instruction a person reads
// (README, the panel, the admin page, an Automation template, the agent skill)
// through the code that implements it. A plain test pins an instruction that
// holds; a todo test names an instruction that punishes the person who obeys it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adfToBlocks } from '../../src/core/adf.js';
import { buildStamp, evaluate } from '../../src/core/evaluate.js';
import { extractLessons } from '../../src/core/extract.js';
import { EXPORT_DAYS, EXPORT_LIMITS } from '../../src/core/export.js';
import { gatewayConfig } from '../../src/core/gateway.js';
import { DEFAULT_INCIDENT_WORDS, isIncident } from '../../src/core/incident.js';
import { noticeComment } from '../../src/core/notice.js';
import { emptyProposal, NO_LESSON_LINES, NO_SECTIONS } from '../../src/core/postmortem.js';
import { MIN_QUOTE } from '../../src/core/provenance.js';
import { COVERAGE, coverageRows } from '../../src/core/sightings.js';
import { BYPASS_WINDOW_MS } from '../../src/core/bypass.js';
import { sampleItems } from '../../src/core/sample.js';
import { parseConfig } from '../../../tools/lessonlock-gateway/src/config.js';
import { lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const README = read('../../../README.md');
const AUTOMATION = read('../../../docs/automation/README.md');
const POSTMORTEM_RULE = JSON.parse(read('../../../docs/automation/lessonlock-postmortem-questions.json'));
const ADMIN = read('../../src/frontend/admin.jsx');
const PANEL = read('../../src/frontend/index.jsx');
const CONFLUENCE = read('../../src/frontend/confluence.jsx');
const SKILL = read('../../skills/lessonlock/SKILL.md');
const COMPANION_SETTINGS = read('../../../bitbucket-app/src/frontend/settings.jsx');

const flat = (text) => text.replace(/\s+/g, ' ');
const t = (value) => ({ type: 'text', text: value });
const p = (value) => ({ type: 'paragraph', content: [t(value)] });
const h = (value) => ({ type: 'heading', attrs: { level: 2 }, content: [t(value)] });
const list = (...items) => ({ type: 'bulletList', content: items.map((item) => ({ type: 'listItem', content: [p(item)] })) });
const doc = (...content) => ({ type: 'doc', version: 1, content });
const extract = (description) => extractLessons(adfToBlocks(description));
const textOf = (node) => (node.type === 'text' ? node.text : (node.content ?? []).map(textOf).join(' '));

// --- Proposing lessons from the description ---------------------------------

test('README step 7: the sample incident proposes two lessons with the root cause, giving three checks', () => {
  const [incident] = sampleItems({ projectId: '1', component: { id: '9', name: 'payments-db' }, types: [{ id: '5', name: 'Incident' }, { id: '6', name: 'Task' }] });
  const result = extract(incident.fields.description);
  assert.equal(result.proposals.length, 2);
  assert.match(result.rationale, /lock_timeout/);
  const checks = result.proposals.flatMap((proposal) => proposal.checks);
  assert.deepEqual(checks.map((check) => check.kind).sort(), ['ATTESTATION', 'ATTESTATION', 'FIELD_RULE']);
  assert.equal(checks.find((check) => check.kind === 'FIELD_RULE').rule.label, 'rollback-plan');
  // Step 6: the sample incident counts as one with no setting.
  assert.ok(isIncident({ issueType: 'Task', labels: incident.fields.labels }));
});

test('README "No postmortem process?": each paragraph opening it names opens a lesson section', () => {
  for (const opening of ['Lessons:', 'Lessons learned:', 'What we will do differently:', 'Action items:', 'Follow-ups:', 'Prevention:']) {
    assert.deepEqual(extract(doc(p(`${opening} Set lock_timeout on every migration.`))).proposals.map((x) => x.statement), ['Set lock_timeout on every migration.'], opening);
  }
  assert.equal(extract(doc(p('Root cause: the index locked orders.'), p('Lessons: Set lock_timeout.'))).rationale, 'the index locked orders.');
});

test('README: a description with no section warns "No lesson sections found in the description"', () => {
  const result = extract(doc(p('Checkout was down for 40 minutes.')));
  assert.equal(result.proposals.length, 0);
  assert.equal(emptyProposal(result).text, NO_SECTIONS);
  assert.ok(NO_SECTIONS.startsWith('No lesson sections found in the description'));
});

test('the panel\'s NO_SECTIONS advice, followed exactly with its first example heading, proposes a lesson', {
  todo: 'DEFECT: "Add a heading such as \\"Root cause\\" … and write each lesson under it" — Root cause is a rationale section, so the lesson becomes the rationale, nothing is proposed, and the next message (NO_LESSON_LINES) says to write the lesson under the heading again',
}, () => {
  const result = extract(doc(h('Root cause'), p('Every migration sets lock_timeout.')));
  assert.equal(result.proposals.length, 1);
  assert.notEqual(emptyProposal(result).text, NO_LESSON_LINES);
});

test('the three postmortem questions, answered in the description as the Automation comment says, leave no bare component as a lesson', {
  todo: 'DEFECT: the comment says "one line per lesson" under a lesson heading and "the component in the third answer is the one a confirmed lesson will apply to"; the extractor reads no component from the description (components come from the work item\'s Components field), and a third answer written under the heading becomes a lesson of its own',
}, () => {
  const comment = POSTMORTEM_RULE.rules[0].components.find((component) => component.value?.comment).value.comment;
  assert.match(comment, /component in the third answer is the one a confirmed lesson will apply to/);
  const result = extract(doc(
    h('Root cause'), p('A migration on payments-db locked the orders table.'),
    h('What we will do differently'), p('Every migration sets lock_timeout.'), p('payments-db'),
  ));
  assert.ok(!result.proposals.some((proposal) => proposal.statement === 'payments-db'));
});

test('README: "a paragraph beginning Action items:" keeps its own item when a list follows', {
  todo: 'DEFECT: inside a lesson section list items win, so the text after "Action items:" is dropped as soon as a bullet list follows it (core/extract.js statements)',
}, () => {
  const result = extract(doc(p('Action items: Set lock_timeout.'), list('Add a rollback plan.')));
  assert.deepEqual(result.proposals.map((proposal) => proposal.statement), ['Set lock_timeout.', 'Add a rollback plan.']);
});

// --- Coverage and the bypass detector -----------------------------------------

test('a project with the gate on Done, whose work items are started without it, is not told to gate the start', {
  todo: 'DEFECT: the detector records every status change of a work item with lessons that the gate did not judge, To Do → In Progress included, as Bypassed; the coverage note then says "Add the Lessonlock gate to that transition", and an admin who obeys blocks work items from being started until they are approved',
}, () => {
  const NOW = Date.parse('2026-11-21T12:00:00Z');
  const rows = coverageRows({
    projects: [{ id: '10', key: 'PAY', name: 'Payments' }],
    sightings: [{ projectKey: 'PAY', projectId: '10', fromStatus: '3', toStatus: '10005', lastSeen: '2026-11-21T10:00:00Z', count: 4, lastCode: 'CLEARED', lastPass: true, lastIssueKey: 'PAY-5' }],
    bypasses: [{ projectKey: 'PAY', fromStatus: '1', toStatus: '3', lastSeen: '2026-11-21T11:00:00Z', count: 1, lastIssueKey: 'PAY-6' }],
    statusNames: { 1: 'To Do', 3: 'In Progress', 10005: 'Done' },
    now: NOW,
  });
  assert.notEqual(rows[0].state, COVERAGE.BYPASSED);
  assert.doesNotMatch(rows[0].note, /Add the Lessonlock gate to that transition/);
});

test('admin page: the detector window ("within a minute") is the code\'s window', () => {
  assert.equal(BYPASS_WINDOW_MS, 60 * 1000);
  assert.match(flat(ADMIN), /in that project within a minute/);
});

// --- The expiry comment -------------------------------------------------------

test('the expiry comment does not promise a block where the workflow has no gate', {
  todo: 'DEFECT: README "Install now, gate later" says the expiry comment is posted before the gate is in a workflow, and the comment says "The release transition stays blocked … Lessonlock checks every transition live" regardless',
}, () => {
  const attested = [{ id: 'A1', checkId: 'C1' }];
  const before = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions: { 'payments-db': 2 } });
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', selfApproved: false, stamp: buildStamp(before) };
  const after = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance, versions: { 'payments-db': 3 } });
  const comment = textOf(noticeComment(after));
  assert.match(comment, /KNOWLEDGE_CHANGED/);
  assert.match(comment, /payments-db v2 → v3, stamp [0-9a-f]{12}/); // README step 9, true
  assert.doesNotMatch(comment, /stays blocked until/);
});

// --- Approval and revocation -------------------------------------------------

test('README and the admin page agree on who may revoke an approval', {
  todo: 'DEFECT: README says Revoke approval is something "anyone who may approve can press"; the resolver revoke needs Edit issues (resolvers/index.js evaluated → requireEdit), as the admin page says, so with a Jira permission chosen under Who may approve a reviewer without Edit is refused and an editor who may not approve can revoke',
}, () => {
  assert.match(flat(ADMIN), /revoking an approval and proposing or deciding lessons still need Edit issues/);
  assert.doesNotMatch(flat(README), /Revoke approval\*\* in the panel, which anyone who may approve can press/);
});

test('the agent skill does not send a single-user tester to "a person other than the assignee"', {
  todo: 'DEFECT: SKILL.md APPROVAL_MISSING says "ask a person other than the assignee to press Approve"; with self-approval allowed (README step 5) the assignee may approve, and a judge testing alone has nobody else',
}, () => {
  assert.doesNotMatch(flat(SKILL), /ask a person other than the assignee to press \*\*Approve\*\*/);
});

test('the skill\'s fallback for a refused draft works for the person refused for lack of edit permission', {
  todo: 'DEFECT: SKILL.md (and the agent prompt) send a user refused "because you may not edit the incident" to the Rovo agent or Propose lessons from description, both of which need edit permission too (rovo.js userCanEdit, resolvers proposeLessons requireEdit)',
}, () => {
  assert.doesNotMatch(flat(SKILL), /because you may not edit the incident, say so: the person can use the Rovo agent or \*\*Propose lessons from description\*\*/);
});

// --- Components ----------------------------------------------------------------

test('the Confluence dialog tells a person where the missing component must go for the lesson to be confirmable', {
  todo: 'DEFECT: "has no component yet: add one in Jira before the lesson is confirmed" — the lesson keeps the components it was proposed with, so adding one to the incident afterwards still fails Confirm with NO_COMPONENTS; the component goes on the lesson (Edit in the panel)',
}, () => {
  assert.doesNotMatch(CONFLUENCE, /has no component yet: add one in Jira before the lesson is confirmed/);
});

// --- Local AI gateway ---------------------------------------------------------

test('the configuration the admin page shows after Add gateway is one the gateway accepts', {
  todo: 'DEFECT: the success box says "Put the ID … into the gateway\'s configuration" and shows a whole JSON object with gatewayId alone; used as gateway.json it is refused for privateKeyFile and route (README step 3 lists four fields)',
}, () => {
  assert.doesNotThrow(() => parseConfig(JSON.parse(gatewayConfig({ gatewayId: 'gw_abc123' }))));
});

test('README gateway step 3: the four-field gateway.json is accepted', () => {
  const config = parseConfig({ gatewayId: 'gw_abc123', privateKeyFile: 'gateway-key.pem', route: 'host-local', model: 'qwen2.5:7b-instruct' });
  assert.equal(config.route, 'host-local');
  assert.throws(() => parseConfig({ gatewayId: 'gw_abc123', privateKeyFile: 'gateway-key.pem', route: 'openrouter' }));
});

// --- Bitbucket pairing ----------------------------------------------------------

test('the in-product pairing steps name Save address, as README step 2 does', {
  todo: 'DEFECT: the companion\'s own steps ("copy the address and paste it below", then "Create key pair") and the Jira Bitbucket tab ("paste the address below → Create key pair") omit Save address; Test connection stays disabled while the address is unsaved (paired needs pairing.url)',
}, () => {
  assert.match(flat(README), /paste the address → \*\*Save address\*\* → \*\*Create key pair\*\*/);
  assert.match(flat(ADMIN), /paste the address below → Save address → Create key pair/);
  assert.match(flat(COMPANION_SETTINGS), /paste it below[^<]*Save address/);
});

// --- Automation -----------------------------------------------------------------

test('Automation import: the postmortem rule is not restricted to the projects that carry the gate', {
  todo: 'DEFECT: step 4 says to restrict every imported rule to "the projects whose workflows use the Lessonlock gate"; incidents often live in a project without the gate, and in "Install now, gate later" no project has it although README says the rules work from the first day',
}, () => {
  assert.doesNotMatch(flat(AUTOMATION), /choose the projects whose workflows use the \*Lessonlock gate\*; the file names none/);
});

// --- Instructions verified as true ----------------------------------------------

test('README: incident words, the quote minimum, export days and limits', () => {
  assert.deepEqual([...DEFAULT_INCIDENT_WORDS], ['incident', 'postmortem', 'post-mortem', 'post-incident']);
  assert.match(flat(README), /\*incident\*, \*postmortem\*, \*post-mortem\* or \*post-incident\*/);
  assert.equal(MIN_QUOTE, 12);
  assert.match(flat(README), /at least 12 characters and word for word/);
  assert.deepEqual([...EXPORT_DAYS], [7, 30, 90, 365]);
  assert.deepEqual({ ...EXPORT_LIMITS }, { audit: 2000, lessons: 500 });
  assert.match(flat(README), /at most 2000 audit entries or 500 lessons/);
});

test('README step 8 and 9: the panel labels the walkthrough names exist', () => {
  for (const label of ['Propose lessons from description', 'Write a lesson', 'Attest…', "'Approve again'", 'Revoke approval', 'Send back…', 'Link an existing lesson…', 'New since approval', 'self-approved', 'Analyze in Rovo']) {
    assert.ok(PANEL.includes(label), label);
  }
  assert.match(PANEL, /Add the label "\{check\.rule\.label\}" to this work item; the check reads it live\./);
});
