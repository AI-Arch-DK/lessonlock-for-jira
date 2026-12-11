import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CURRENT_APPROVAL_NOTE,
  ISSUE_CHANGED,
  newerOnly,
  noticeFor,
  RELOAD_HINT,
  runPanelAction,
  showsCurrentApprovalNote,
} from '../../src/core/panelaction.js';

// How the issue panel runs its buttons and when it reads the work item again
// (core/panelaction.js). Three findings of the README walkthrough on
// production 4.1.0 (2026-12-11): "Lesson proposed. Review and confirm it
// below." with no card below for about two seconds; "Passes once" kept after
// the transition used the override up; Approve and Send back closed by a
// current approval with nothing on the panel saying why.

const panel = readFileSync(new URL('../../src/frontend/index.jsx', import.meta.url), 'utf8');
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

test('the notice comes after the reload, so "below" is true when it shows', async () => {
  const order = [];
  const reload = deferred();
  const running = runPanelAction({
    call: async () => { order.push('call'); return { ok: true, id: 'L1' }; },
    reload: async () => { order.push('reload started'); await reload.promise; order.push('reload done'); },
    success: () => 'Lesson proposed. Review and confirm it below.',
  });
  // While the reload is on its way, nothing has been decided to show yet.
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(order, ['call', 'reload started']);
  reload.resolve();
  const { result, notice } = await running;
  assert.deepEqual(order, ['call', 'reload started', 'reload done']);
  assert.equal(result.id, 'L1');
  assert.deepEqual(notice, { appearance: 'success', text: 'Lesson proposed. Review and confirm it below.' });
});

test('every button of the panel goes through the one action runner', () => {
  const act = panel.slice(panel.indexOf('const act = async'), panel.indexOf('if (!panel) return'));
  assert.match(act, /runPanelAction\(\{ call: \(\) => invoke\(name, payload\), reload: load, success \}\)/);
  assert.ok(act.indexOf('runPanelAction') < act.indexOf('setNotice(notice)'), 'the notice is set from what the runner returns');
  assert.doesNotMatch(act, /await load\(\)/, 'no second reload of its own');
  // Write a lesson, Propose lessons from description, Link, Replace and Send back all call act.
  for (const name of ['addLesson', 'proposeLessons', 'linkLesson', 'replaceLesson', 'sendBack']) {
    assert.match(panel, new RegExp(`act\\('${name}'`), name);
  }
  assert.doesNotMatch(panel.replace(/invoke\('(getPanel|listFields|listLinkOptions)'\)/g, ''), /invoke\('/,
    'no button calls a resolver past the runner');
});

test('the notice says what the resolver answered', () => {
  assert.deepEqual(noticeFor({ ok: false, message: 'No.' }, 'Yes.'), { appearance: 'error', text: 'No.' });
  assert.deepEqual(noticeFor({ ok: false }, 'Yes.'), { appearance: 'error', text: 'Something went wrong.' });
  assert.deepEqual(noticeFor({ ok: true }, 'Approval revoked.'), { appearance: 'success', text: 'Approval revoked.' });
  assert.deepEqual(noticeFor({ ok: true, n: 0 }, (result) => ({ appearance: 'warning', text: `${result.n} found.` })),
    { appearance: 'warning', text: '0 found.' });
  assert.equal(noticeFor({ ok: true }, undefined), null);
  assert.equal(noticeFor({ ok: true }, () => null), null);
});

test('a refusal is shown after the reload too', async () => {
  const { notice } = await runPanelAction({ call: async () => ({ ok: false, message: 'Refused.' }), reload: async () => {}, success: 'Done.' });
  assert.deepEqual(notice, { appearance: 'error', text: 'Refused.' });
});

test('a reload that fails after a working action says to reload the work item', async () => {
  const failing = async () => { throw new Error('network'); };
  const done = await runPanelAction({ call: async () => ({ ok: true }), reload: failing, success: 'Lesson proposed.' });
  assert.deepEqual(done.notice, { appearance: 'success', text: `Lesson proposed. ${RELOAD_HINT}` });
  const quiet = await runPanelAction({ call: async () => ({ ok: true }), reload: failing });
  assert.deepEqual(quiet.notice, { appearance: 'warning', text: RELOAD_HINT });
});

test('a resolver call that fails is not swallowed', async () => {
  await assert.rejects(runPanelAction({ call: async () => { throw new Error('gone'); }, reload: async () => {} }), /gone/);
});

test('an older read never replaces a newer one on screen', async () => {
  const shown = [];
  const answers = [deferred(), deferred(), deferred()];
  let n = 0;
  const load = newerOnly(() => answers[n++].promise, (value) => shown.push(value));
  const first = load();
  const second = load();
  const third = load();
  // The button's read (second) comes back first, then the change event's (third), then the stale first.
  answers[1].resolve('after the button');
  await second;
  answers[2].resolve('after the change event');
  await third;
  answers[0].resolve('before both');
  assert.equal(await first, 'before both');
  assert.deepEqual(shown, ['after the button', 'after the change event']);
});

test("a newer read is shown as it arrives even while an older one is on its way", async () => {
  const shown = [];
  const answers = [deferred(), deferred()];
  let n = 0;
  const load = newerOnly(() => answers[n++].promise, (value) => shown.push(value));
  const first = load();
  const second = load();
  answers[0].resolve('first');
  await first;
  assert.deepEqual(shown, ['first']);
  answers[1].resolve('second');
  await second;
  assert.deepEqual(shown, ['first', 'second']);
});

test("the panel reads the work item again on Jira's change event", () => {
  assert.equal(ISSUE_CHANGED, 'JIRA_ISSUE_CHANGED');
  assert.match(panel, /events\.on\(ISSUE_CHANGED, \(\) => load\(\)\.catch\(\(\) => \{\}\)\)/);
  assert.match(panel, /active\.unsubscribe\(\)/, 'the subscription ends with the panel');
  assert.match(panel, /const load = useMemo\(\(\) => newerOnly\(\(\) => invoke\('getPanel'\), setPanel\), \[\]\)/);
  // The right-hand column listens to the same event under the same name.
  const column = readFileSync(new URL('../../src/frontend/context.jsx', import.meta.url), 'utf8');
  assert.match(column, new RegExp(`events\\.on\\('${ISSUE_CHANGED}'`));
});

test('a current approval says why Approve and Send back are closed', () => {
  assert.equal(showsCurrentApprovalNote({ clearanceStatus: 'VALID', blockedAsAssignee: false, notReviewer: false }), true);
  for (const clearanceStatus of ['NONE', 'EXPIRED']) {
    assert.equal(showsCurrentApprovalNote({ clearanceStatus, blockedAsAssignee: false, notReviewer: false }), false, clearanceStatus);
  }
  // The assignee and the reviewer rule have notes of their own.
  assert.equal(showsCurrentApprovalNote({ clearanceStatus: 'VALID', blockedAsAssignee: true, notReviewer: false }), false);
  assert.equal(showsCurrentApprovalNote({ clearanceStatus: 'VALID', blockedAsAssignee: false, notReviewer: true }), false);
  assert.match(CURRENT_APPROVAL_NOTE, /current/);
  assert.match(CURRENT_APPROVAL_NOTE, /revoke it first to send the work item back/);
  assert.match(panel, /showsCurrentApprovalNote\(\{ clearanceStatus: clearance\.status, blockedAsAssignee, notReviewer \}\) && <Em>\{CURRENT_APPROVAL_NOTE\}<\/Em>/);
});

test('the note matches when the panel closes the two buttons', () => {
  // canApprove and canSendBack are both false exactly when the approval is current.
  const section = panel.slice(panel.indexOf('const ApprovalSection'), panel.indexOf('const LessonCard'));
  assert.match(section, /const canApprove = evaluation\.openChecks === 0 && clearance\.status !== 'VALID';/);
  assert.match(section, /const canSendBack = clearance\.status !== 'VALID' && !blockedAsAssignee && !notReviewer;/);
});
