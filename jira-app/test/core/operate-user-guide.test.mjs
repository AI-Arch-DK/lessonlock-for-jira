// The user's guide (docs/guides/operate-user.md) names buttons, lozenges,
// reason codes and limits as the panel spells them. A renamed button or a
// changed limit would leave the guide sending people to something that is not
// on the screen, and nothing else would notice; so this test reads the guide
// and checks every literal against the source it describes, as
// adminpage.test.mjs does for the admin page and frontend-text for the panel.
// The agent skill (skills/lessonlock/SKILL.md) is the same phase for an AI
// reader, so its table of reason codes is held to the guide's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adfToBlocks } from '../../src/core/adf.js';
import { UNREADABLE_TITLE } from '../../src/core/appaccess.js';
import { CODES } from '../../src/core/codes.js';
import { extractLessons, MAX_PROPOSALS } from '../../src/core/extract.js';
import { DEFAULT_INCIDENT_WORDS } from '../../src/core/incident.js';
import { MIN_REASON as MIN_OVERRIDE_REASON, OVERRIDE_HOURS } from '../../src/core/override.js';
import { MIN_QUOTE } from '../../src/core/provenance.js';
import { MIN_REASON as MIN_SEND_BACK_REASON } from '../../src/core/review.js';
import { GATE_TITLES } from '../../src/core/gatestatus.js';
import { NOT_SEEN_TITLE } from '../../src/core/sightings.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const GUIDE = read('../../../docs/guides/operate-user.md');
const SKILL = read('../../skills/lessonlock/SKILL.md');
const README = read('../../../README.md');
const PANEL = read('../../src/frontend/index.jsx');
const COMMON = read('../../src/resolvers/common.js');
const EVALUATE = read('../../src/core/evaluate.js');
const POSTMORTEM = read('../../src/core/postmortem.js');

const flat = (text) => text.replace(/\s+/g, ' ');
const sorted = (iterable) => [...new Set(iterable)].sort();
// Every **phrase** of the guide; a phrase broken over two lines is read as one.
const bold = sorted([...flat(GUIDE).matchAll(/\*\*([^*]+)\*\*/g)].map(([, phrase]) => phrase));
// Every `CODE` of the guide: a reason code in capitals.
const codes = sorted([...GUIDE.matchAll(/`([A-Z][A-Z_]+)`/g)].map(([, code]) => code));
// The rows of a table of reason codes: | `CODE` | …
const tableRows = (text) => [...text.matchAll(/^\| `([A-Z_]+)` \|(.*)$/gm)].map(([, code, rest]) => [code, rest]);

test('every button, label and lozenge the guide prints in bold is spelled so in the panel', () => {
  // The banner titles and the two notices under the banner come from core
  // modules the panel imports (the titles are shared with the right-hand column).
  const screen = `${PANEL}\n${Object.values(GATE_TITLES).join('\n')}\n${UNREADABLE_TITLE}\n${NOT_SEEN_TITLE}`;
  for (const phrase of bold) assert.ok(screen.includes(phrase), `"${phrase}" is on the panel`);
});

test('every code the guide names is a reason code of the gate, and its table has one row per code', () => {
  for (const code of codes) assert.ok(Object.values(CODES).includes(code), `${code} is a reason code`);
  const rows = tableRows(GUIDE.slice(GUIDE.indexOf('## The reason code and what you do')));
  assert.deepEqual(sorted(rows.map(([code]) => code)), sorted(Object.values(CODES)));
  assert.equal(rows.length, Object.values(CODES).length, 'each code once');
});

test('the guide and the agent skill agree on the reason codes and on what to do about each', () => {
  const guide = new Map(tableRows(GUIDE.slice(GUIDE.indexOf('## The reason code and what you do'))));
  const skill = new Map(tableRows(SKILL));
  // The skill explains a failed read in words, not by its code (mcp-tools-contract.adversarial.test.mjs).
  assert.deepEqual(sorted([...guide.keys()].filter((code) => code !== CODES.CHECKS_UNVERIFIABLE)), sorted([...skill.keys()]));
  // The same action behind the same code, in both: a word that each row must carry.
  const agree = {
    NO_LESSONS: /not an approval/,
    CHECKS_OPEN: /open/i,
    APPROVAL_MISSING: /\*\*Approve\*\*.*(?:not the assignee|assignee)/,
    KNOWLEDGE_CHANGED: /earlier approval stays in the history/,
    SCOPE_CHANGED: /component/,
    EVIDENCE_CHANGED: /approv/i,
    CLEARED: /stamp/,
    OVERRIDDEN: /not approved.*pull request/,
  };
  for (const [code, pattern] of Object.entries(agree)) {
    assert.match(guide.get(code), pattern, `guide ${code}`);
    assert.match(skill.get(code), pattern, `skill ${code}`);
  }
  // A field the work item does not have: both send the reader away from the field, not to it.
  assert.match(flat(GUIDE), /so this check cannot pass here\.\* Nothing you do on the work item fills it/);
  assert.match(flat(SKILL), /FIELD_UNAVAILABLE[^.]*: the field is not on it/);
});

// --- Following the guide's advice --------------------------------------------

const t = (value) => ({ type: 'text', text: value });
const p = (value) => ({ type: 'paragraph', content: [t(value)] });
const h = (value) => ({ type: 'heading', attrs: { level: 2 }, content: [t(value)] });
const doc = (...content) => ({ type: 'doc', version: 1, content });
const extract = (description) => extractLessons(adfToBlocks(description));
const italics = (text) => [...text.matchAll(/\*([^*]+)\*/g)].map(([, name]) => name);
const paragraphAfter = (lead) => {
  const start = GUIDE.indexOf(lead);
  assert.ok(start > 0, `the guide says "${lead}"`);
  return flat(GUIDE.slice(start, GUIDE.indexOf('\n\n', start)));
};

test('every heading the guide names as holding lessons proposes a lesson, and every rationale heading gives the rationale', () => {
  const lessonHeadings = italics(paragraphAfter('Headings that hold lessons:').split('Headings read as the rationale:')[0]);
  const rationaleHeadings = italics(paragraphAfter('Headings read as the rationale:').split(';')[0]);
  assert.ok(lessonHeadings.length >= 5 && rationaleHeadings.length >= 2);
  for (const heading of lessonHeadings) {
    assert.deepEqual(extract(doc(h(heading), p('Every migration sets lock_timeout.'))).proposals.map((x) => x.statement), ['Every migration sets lock_timeout.'], heading);
    // "a paragraph that begins with the name and a colon"
    assert.equal(extract(doc(p(`${heading}: Every migration sets lock_timeout.`))).proposals.length, 1, `${heading}:`);
  }
  for (const heading of rationaleHeadings) {
    const result = extract(doc(h(heading), p('The index locked orders.'), h(lessonHeadings[0]), p('Set lock_timeout.')));
    assert.equal(result.rationale, 'The index locked orders.', heading);
    assert.equal(result.proposals.length, 1, `${heading} is not a lesson`);
  }
  // "Under a lesson heading every list item is a lesson; a section without a list makes every paragraph one."
  const list = { type: 'bulletList', content: ['One.', 'Two.'].map((item) => ({ type: 'listItem', content: [p(item)] })) };
  assert.equal(extract(doc(h(lessonHeadings[0]), list)).proposals.length, 2);
  assert.equal(extract(doc(h(lessonHeadings[0]), p('One.'), p('Two.'))).proposals.length, 2);
});

test('the limits the guide quotes are the code\'s', () => {
  assert.match(GUIDE, new RegExp(`At most ${MAX_PROPOSALS} lessons are stored per press`));
  assert.match(flat(GUIDE), new RegExp(`word for word, at least ${MIN_QUOTE} characters`));
  assert.match(GUIDE, new RegExp(`Why it goes back \\(at least ${MIN_SEND_BACK_REASON} characters`));
  assert.match(GUIDE, new RegExp(`a reason of at least ${MIN_OVERRIDE_REASON} characters`));
  assert.match(GUIDE, new RegExp(`lapses after ${OVERRIDE_HOURS} hours`));
  assert.match(flat(GUIDE), new RegExp(DEFAULT_INCIDENT_WORDS.map((word) => `\\*${word}\\*`).join(',? (?:or )?')));
});

test('the panel texts the guide quotes in italics as what the panel says are in the panel or its resolvers', () => {
  const screen = flat(`${PANEL}\n${COMMON}\n${EVALUATE}\n${POSTMORTEM}`);
  for (const quote of [
    'Lessons apply through components, and this work item has none.',
    'Request posted as your comment',
    'You need permission to edit this work item to do this.',
    'Lessonlock records your statement and the evidence as you typed it; it does not open the link or read any document.',
    'the check reads it live.',
    'the check reads the links live.',
    'so this check cannot pass here',
    'You are the assignee, so another person approves this work item.',
    'Approval opens once every check is done (',
    'The same stamp appears in the audit log and in every message about this approval.',
    'Not approved yet.',
    'Why it goes back (at least 10 characters; posted as your comment on the work item)',
    "Propose this as a lesson for the work item's components (another person confirms it)",
    'No lesson sections found in the description',
    'Lesson proposed. Review and confirm it below.',
    'You proposed this lesson, so another person confirms it. You can still edit or reject it.',
    'Lesson confirmed. Knowledge versions now: ',
    'Edit proposed lesson',
    'Replace a confirmed lesson',
    'Its checks and every approval stay as they are',
    'It applies in this project from now on',
    'Try again in a minute',
  ]) {
    assert.ok(flat(GUIDE).includes(quote), `the guide quotes "${quote}"`);
    assert.ok(screen.includes(quote) || screen.includes(quote.replace(/'/g, "\\'")), `the panel says "${quote}"`);
  }
  for (const [reason, words] of [
    ['KNOWLEDGE_CHANGED', 'a new lesson was confirmed for a component of this work item'],
    ['SCOPE_CHANGED', 'a component with lessons was added to this work item'],
    ['EVIDENCE_CHANGED', 'a check was attested again after the approval'],
  ]) {
    assert.ok(flat(GUIDE).includes(`It expired because ${words}.`), reason);
    assert.ok(PANEL.includes(`${reason}: '${words}'`), `EXPIRY_REASONS.${reason}`);
  }
});

test('the README points at the guide once, next to the reason codes, and the guide points back', () => {
  const links = [...README.matchAll(/docs\/guides\/operate-user\.md/g)];
  assert.equal(links.length, 2, 'one link: its text and its target');
  const codesSection = README.slice(README.indexOf('\n## Reason codes'), README.indexOf('\n## What the gate checks'));
  assert.match(codesSection, /\[`docs\/guides\/operate-user\.md`\]\(docs\/guides\/operate-user\.md\)/);
  assert.match(GUIDE, /\]\(\.\.\/\.\.\/README\.md#reason-codes\)/);
  assert.ok(README.includes('\n## Reason codes') && README.includes('\n## Try it in ten minutes'), 'the anchors the guide uses exist');
});
