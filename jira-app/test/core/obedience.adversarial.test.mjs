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
import { emptyProposal, INVITATION_ANSWERS, NO_LESSON_LINES, NO_SECTIONS, ONLY_ROOT_CAUSE, PROPOSE_HINT } from '../../src/core/postmortem.js';
import { accessRequestComment, unreadableMessage } from '../../src/core/appaccess.js';
import { MIN_QUOTE } from '../../src/core/provenance.js';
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

test('the panel\'s NO_SECTIONS advice, followed exactly with its first example heading, proposes a lesson', () => {
  // Was a defect: the advice named "Root cause" first, a rationale section, and the lesson under it became the rationale.
  const first = NO_SECTIONS.match(/"([^"]+)"/)[1];
  assert.equal(extract(doc(h(first), p('Every migration sets lock_timeout.'))).proposals.length, 1, first);
  // Every piece of advice that names a heading names a lesson heading first.
  for (const advice of [NO_SECTIONS, ONLY_ROOT_CAUSE, INVITATION_ANSWERS, PROPOSE_HINT]) {
    const heading = advice.match(/such as "([^"]+)"/)[1];
    assert.equal(extract(doc(h(heading), p('Every migration sets lock_timeout.'))).proposals.length, 1, advice);
  }
  // A description whose only section is the root cause is told so, not "write it under the heading" again.
  const rootOnly = extract(doc(h('Root cause'), p('Every migration sets lock_timeout.')));
  assert.equal(rootOnly.proposals.length, 0);
  assert.equal(emptyProposal(rootOnly).text, ONLY_ROOT_CAUSE);
  assert.notEqual(emptyProposal(rootOnly).text, NO_LESSON_LINES);
  const second = ONLY_ROOT_CAUSE.match(/Add a heading such as "([^"]+)"/)[1];
  assert.equal(extract(doc(h('Root cause'), p('A migration locked orders.'), h(second), p('Set lock_timeout.'))).proposals.length, 1);
});

test('the panel\'s invitation says where the component goes: the Components field, not the description', () => {
  // Was a defect: "Write the answers in the description" covered the third answer too, which the rules never read.
  assert.match(INVITATION_ANSWERS, /component is not written in the description: set it in the incident's Components field/);
  assert.match(INVITATION_ANSWERS, /or on the lesson with Edit/);
  assert.match(PANEL, /<Text>\{INVITATION_ANSWERS\}<\/Text>/);
  assert.doesNotMatch(PANEL, /Write the answers in the description \(sections such as/);
});

test('the three postmortem questions, answered as the Automation comment says, leave no bare component as a lesson', () => {
  // Was a defect: the comment said the component "in the third answer" is the one a lesson applies to, and told the
  // reader to write one line per lesson under a lesson heading. A reader who wrote the third answer as a line there
  // got a lesson whose statement was the bare component. The comment now says to keep it out of the description.
  const comment = POSTMORTEM_RULE.rules[0].components.find((component) => component.value?.comment).value.comment;
  assert.match(comment, /Do not write the third answer as a line of the description: a line under a lesson heading becomes a lesson of its own/);
  assert.match(comment, /Set the component in this work item's \*Components\* field before you press the button, or on the lesson with \*Edit\* before it is confirmed/);
  assert.doesNotMatch(comment, /The component in the third answer is the one a confirmed lesson will apply to/);
  assert.match(flat(AUTOMATION), /The answer to the third question is \*\*not\*\* a line of the description/);
  // What the comment says, done literally: the first answer under "Root cause", the second as one line under a lesson
  // heading, the third in the Components field, so not in the description at all.
  const result = extract(doc(
    h('Root cause'), p('A migration on payments-db locked the orders table.'),
    h('What we will do differently'), p('Every migration sets lock_timeout.'),
  ));
  assert.deepEqual(result.proposals.map((proposal) => proposal.statement), ['Every migration sets lock_timeout.']);
  assert.ok(!result.proposals.some((proposal) => proposal.statement === 'payments-db'));
  // The reason for the advice, pinned: the extractor reads no component from the description, so a bare line there is a lesson.
  const bare = extract(doc(h('What we will do differently'), p('Every migration sets lock_timeout.'), p('payments-db')));
  assert.deepEqual(bare.proposals.map((proposal) => proposal.statement), ['Every migration sets lock_timeout.', 'payments-db']);
});

test('README: "a paragraph beginning Action items:" keeps its own item when a list follows', () => {
  // Was a defect: list items won inside the section, and the text after "Action items:" was dropped.
  const result = extract(doc(p('Action items: Set lock_timeout.'), list('Add a rollback plan.')));
  assert.deepEqual(result.proposals.map((proposal) => proposal.statement), ['Set lock_timeout.', 'Add a rollback plan.']);
});

// --- Coverage and the bypass detector -----------------------------------------

test('admin page: the detector window ("within a minute") is the code\'s window', () => {
  assert.equal(BYPASS_WINDOW_MS, 60 * 1000);
  assert.match(flat(ADMIN), /in that project within a minute/);
});

// --- The expiry comment -------------------------------------------------------

test('the expiry comment does not promise a block where the workflow has no gate', () => {
  // Was a defect: README "Install now, gate later" says the comment is posted before the gate is in a workflow.
  const attested = [{ id: 'A1', checkId: 'C1' }];
  const before = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions: { 'payments-db': 2 } });
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', selfApproved: false, stamp: buildStamp(before) };
  const after = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance, versions: { 'payments-db': 3 } });
  const comment = textOf(noticeComment(after, 'FILTERED'));
  assert.match(comment, /KNOWLEDGE_CHANGED/);
  assert.match(comment, /payments-db v2 → v3, stamp [0-9a-f]{12}/); // README step 9, true
  assert.match(comment, /Where the workflow has the Lessonlock gate, the release transition stays blocked until/);
  assert.doesNotMatch(comment, /(^|\. )The release transition stays blocked/);
});

// --- Approval and revocation -------------------------------------------------

test('README, the admin page, the panel and the resolver agree on who may revoke an approval', () => {
  // Was a defect: README said anyone who may approve can press Revoke approval, while the resolver and the admin page
  // required Edit issues. Owner, 2026-11-22: whoever may approve may revoke, the assignee rule included.
  assert.match(flat(README), /Revoke approval\*\* in the panel, which anyone who may approve can press/);
  assert.match(flat(README), /Who may approve, send a work item back from review and revoke its approval is an admin setting/);
  assert.match(flat(README), /The assignee does not approve their own work item, or revoke its approval, either way, unless self-approval is allowed/);
  assert.match(flat(ADMIN), /The same rule decides who may revoke an approval\. The assignee still does not approve their own work item or revoke its approval, unless self-approval is allowed above/);
  assert.doesNotMatch(flat(ADMIN), /revoking an approval[^.]*still need Edit issues/);
  // The resolver applies that rule: the approver rule, then the assignee rule, then the approval is ended.
  const resolvers = read('../../src/resolvers/index.js');
  const revoke = resolvers.slice(resolvers.indexOf("define('revoke'"), resolvers.indexOf('export const handler'));
  assert.match(revoke, /await reviewed\(context\)/);
  assert.doesNotMatch(revoke, /await evaluated\(context\)|requireEdit/);
  assert.match(revoke, /revokeDecision\(\{ reviewer: accountId, assignee: item\.assignee/);
  // The panel offers the button on the same terms as Approve.
  assert.match(PANEL, /onClick=\{\(\) => act\('revoke'/);
  assert.match(PANEL, /isDisabled=\{blockedAsAssignee \|\| notReviewer \|\| Boolean\(busy\)\} onClick=\{\(\) => act\('revoke'/);
});

test('the agent skill does not send a single-user tester to "a person other than the assignee"', () => {
  assert.doesNotMatch(flat(SKILL), /ask a person other than the assignee to press \*\*Approve\*\*/);
});

test('the skill\'s fallback for a refused draft works for the person refused for lack of edit permission', () => {
  assert.doesNotMatch(flat(SKILL), /because you may not edit the incident, say so: the person can use the Rovo agent or \*\*Propose lessons from description\*\*/);
});

// --- Components ----------------------------------------------------------------

test('the Confluence dialog and the panel tell a person where the missing component must go for the lesson to be confirmable', () => {
  // Was a defect: "add one in Jira" — the lesson keeps the components it was proposed with, and Confirm refused it.
  assert.doesNotMatch(CONFLUENCE, /add one in Jira before the lesson is confirmed/);
  assert.match(flat(CONFLUENCE), /add one to the lesson with Edit in the Lessonlock panel before it is confirmed/);
  assert.doesNotMatch(PANEL, /parts\.push\('add components before confirming'\)/);
  assert.match(PANEL, /add one to each lesson with Edit before confirming/);
});

// --- Local AI gateway ---------------------------------------------------------

test('the configuration the admin page shows after Add gateway is one the gateway accepts', () => {
  // Was a defect: the box held gatewayId alone, which the gateway refuses as gateway.json.
  for (const kind of ['local', 'internal']) {
    assert.doesNotThrow(() => parseConfig(JSON.parse(gatewayConfig({ gatewayId: 'gw_abc123', kind }))));
  }
  assert.doesNotMatch(flat(ADMIN), /This is not the whole file/);
  assert.match(flat(ADMIN), /This is the whole file\. Save it as gateway\.json next to the private key file that keygen wrote/);
});

test('README gateway step 3: the four-field gateway.json is accepted', () => {
  const config = parseConfig({ gatewayId: 'gw_abc123', privateKeyFile: 'gateway-key.pem', route: 'host-local', model: 'qwen2.5:7b-instruct' });
  assert.equal(config.route, 'host-local');
  assert.throws(() => parseConfig({ gatewayId: 'gw_abc123', privateKeyFile: 'gateway-key.pem', route: 'openrouter' }));
});

// --- Bitbucket pairing ----------------------------------------------------------

test('the in-product pairing steps name Save address, as README step 2 does', () => {
  // Was a defect: both in-product lists went from paste to Create key pair, and Test connection stayed disabled.
  assert.match(flat(README), /paste the address → \*\*Save address\*\* → \*\*Create key pair\*\*/);
  assert.match(flat(ADMIN), /paste the address below → Save address → Create key pair/);
  assert.match(flat(COMPANION_SETTINGS), /paste it below[^<]*Save address/);
});

// --- Automation -----------------------------------------------------------------

test('Automation import: the postmortem rule is not restricted to the projects that carry the gate', () => {
  assert.doesNotMatch(flat(AUTOMATION), /choose the projects whose workflows use the \*Lessonlock gate\*; the file names none/);
});

test('the gate\'s message offers the panel only where it is shown, and project admins are told to check the level, not move it', () => {
  // Was a defect: the message sent everyone to the panel, which is not on every work item. Since 2026-12-09 it sends
  // the rest to a Jira administrator, not an organization admin: under a data security policy the gate is never asked.
  assert.match(unreadableMessage('PAY-48'), /If the Lessonlock panel is shown on the work item, it can send that request; otherwise ask a Jira administrator\.$/);
  for (const recipients of ['project', 'both']) {
    const comment = flat(textOf(accessRequestComment({ key: 'PAY-48', recipients })));
    assert.match(comment, /Project administrators: if the work item has a security level, check that the level includes the role/);
    assert.doesNotMatch(comment, /move it to a level that includes/);
    assert.match(comment, /pass this request on to a Jira administrator, who can check the project's permission scheme/, recipients);
    assert.doesNotMatch(comment, /organization admin/, recipients);
  }
});

test('the CHECKS_OPEN message sends a field rule to the work item and an attestation to the panel', () => {
  const labelOpen = evaluate({ item: pay48({ labels: [] }), lessons: [rollbackPlan] });
  assert.equal(labelOpen.gate.code, 'CHECKS_OPEN');
  assert.match(labelOpen.gate.message, /is not done on PAY-48\. Add the label "rollback-plan" to the work item, then try again\.$/);
  const attestOpen = evaluate({ item: pay48(), lessons: [lockTimeout] });
  assert.match(attestOpen.gate.message, /Complete it in the Lessonlock panel, then try again\.$/);
});

test('the sample-data picker does not send a team-managed project to a Components page it lacks', () => {
  assert.match(ADMIN, /This is a team-managed project, and team-managed projects have no components: choose a company-managed project\./);
  assert.match(ADMIN, /companyManaged === false/);
});

test('the companion names the real path to its settings page', () => {
  const verdict = read('../../../bitbucket-app/src/core/verdict.js');
  assert.doesNotMatch(verdict, /Workspace settings → Lessonlock[ .]/);
  assert.match(verdict, /Workspace settings → Forge apps → Lessonlock/);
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
