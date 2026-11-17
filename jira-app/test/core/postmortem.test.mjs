import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyProposal,
  INVITATION_LEAD,
  invitesPostmortem,
  NO_COMPONENT_NOTE,
  NO_LESSON_LINES,
  NO_SECTIONS,
  POSTMORTEM_QUESTIONS,
} from '../../src/core/postmortem.js';

// A closed incident nobody has written a lesson from: the one case the
// invitation is for.
const closedIncident = (overrides = {}) => ({
  looksLikeIncident: true,
  statusCategory: 'done',
  sourcedCount: 0,
  appCanRead: true,
  ...overrides,
});

test('the invitation shows on a closed incident that no lesson came out of', () => {
  assert.equal(invitesPostmortem(closedIncident()), true);
  assert.equal(invitesPostmortem(closedIncident({ appCanRead: null })), true, 'Jira could not be asked: still an incident');
});

test('each of the four signals turns the invitation off on its own', () => {
  assert.equal(invitesPostmortem(closedIncident({ looksLikeIncident: false })), false, 'a change is not asked for a postmortem');
  assert.equal(invitesPostmortem(closedIncident({ statusCategory: 'indeterminate' })), false, 'still being worked on');
  assert.equal(invitesPostmortem(closedIncident({ statusCategory: 'new' })), false, 'not started');
  assert.equal(invitesPostmortem(closedIncident({ statusCategory: null })), false, 'status unknown: say nothing');
  assert.equal(invitesPostmortem(closedIncident({ sourcedCount: 1 })), false, 'a person has already been here');
  assert.equal(invitesPostmortem(closedIncident({ appCanRead: false })), false, 'the panel is warning about S1 instead');
});

test('one lesson of any kind is enough to stop asking', () => {
  // sourcedCount counts every lesson whose source is this work item, in any
  // state, so a proposal that was rejected also counts as "someone was here".
  for (const count of [1, 2, 7]) {
    assert.equal(invitesPostmortem(closedIncident({ sourcedCount: count })), false);
  }
});

test('missing or odd input never shows the invitation', () => {
  assert.equal(invitesPostmortem(), false);
  assert.equal(invitesPostmortem({}), false);
  assert.equal(invitesPostmortem(closedIncident({ looksLikeIncident: 'yes' })), false, 'only a real true counts');
  assert.equal(invitesPostmortem(closedIncident({ statusCategory: 'Done' })), false, 'Jira writes the key in lower case');
  assert.equal(invitesPostmortem(closedIncident({ sourcedCount: undefined })), true, 'no count given is no lesson');
});

test('the three questions are the canonical wording, in order, with the component one last', () => {
  assert.equal(POSTMORTEM_QUESTIONS.length, 3);
  assert.deepEqual(POSTMORTEM_QUESTIONS.map(({ question }) => question), [
    'What broke?',
    'What would have caught it before the release?',
    'Which component must carry that check from now on?',
  ]);
  assert.ok(POSTMORTEM_QUESTIONS.every(({ hint }) => typeof hint === 'string' && hint.length > 0));
  assert.ok(INVITATION_LEAD.includes('no lesson came out of it'));
  assert.ok(NO_COMPONENT_NOTE.includes('applies nowhere'));
});

test('the questions cannot be edited by a reader', () => {
  assert.throws(() => { POSTMORTEM_QUESTIONS[0] = { question: 'other' }; }, TypeError);
  assert.throws(() => { POSTMORTEM_QUESTIONS[0].question = 'other'; }, TypeError);
});

test('an extraction that proposed nothing says which of the two things happened', () => {
  // A heading with nothing under it is not a description without headings.
  assert.deepEqual(emptyProposal({ found: 0, sections: [{ kind: 'actions', title: 'Action items' }] }), {
    appearance: 'warning',
    text: NO_LESSON_LINES,
  });
  assert.deepEqual(emptyProposal({ found: 0, sections: [] }), { appearance: 'warning', text: NO_SECTIONS });
  assert.ok(NO_LESSON_LINES.includes('no lesson lines under them'));
  assert.ok(NO_SECTIONS.includes('No lesson sections found'));
});

test('neither outcome is reported as a success, and odd input falls back to the plainer answer', () => {
  for (const input of [undefined, {}, { sections: null }, { sections: 'Action items' }]) {
    const said = emptyProposal(input);
    assert.equal(said.appearance, 'warning', 'nothing was stored, so nothing is said in green');
    assert.equal(said.text, NO_SECTIONS);
  }
});
