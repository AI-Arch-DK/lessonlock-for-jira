import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { CODES } from '../../src/core/codes.js';
import { SETUP_CODES } from '../../src/core/setupstatus.js';

// The guides tell a person — or an AI assistant working for one — which button
// to press and which setting to switch. A name that no longer exists in the
// product is the worst kind of instruction: it reads as if it were checked.
// So every name a guide quotes is pinned here against the screen that shows
// it, in the spirit of adminpage.test.mjs. The guides may say more than this
// list; what they may not do is name something the code does not.
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const admin = read('../../src/frontend/admin.jsx');
const panel = read('../../src/frontend/index.jsx');
const guide = read('../../../docs/guide-for-ai-assistants.md');
const setupSkill = read('../../skills/lessonlock-setup/SKILL.md');
const llms = read('../../../llms.txt');

// Admin page: the label of a setting, exactly as the page writes it.
const SETTINGS = [
  'Allow one person to confirm their own proposals and approve their own work items (single-user sites)',
  'Who may approve and send back',
  'Lessons apply',
  'Apply the gate to sub-tasks',
  'Allow project admins to override a block',
  'Detect transitions that bypass the gate',
  'Draft lessons with Atlassian-hosted Claude (Forge LLM)',
  'AI assistants may use Lessonlock',
  'Where the gate has been seen',
  'Load sample data',
];

// The panel: what a person presses there.
const PANEL_ACTIONS = ['Propose lessons from description', 'Write a lesson', 'Attest…', 'Approve', 'Confirm'];

test('every admin setting the guides name is a label on the admin page', () => {
  for (const name of SETTINGS) {
    assert.ok(admin.includes(name), `the admin page no longer says "${name}"`);
    assert.ok(
      guide.includes(name) || setupSkill.includes(name),
      `neither the guide nor the setup skill names "${name}"`,
    );
  }
});

test('every panel action the guides name is a control in the panel', () => {
  for (const name of PANEL_ACTIONS) {
    assert.ok(panel.includes(name), `the panel no longer says "${name}"`);
    assert.ok(
      guide.includes(name) || setupSkill.includes(name),
      `neither the guide nor the setup skill names "${name}"`,
    );
  }
});

// Anything written in SHOUTING_CASE in a guide reads as a reason code, so it
// has to be one — or one of the few words below, which are levels, standards
// and names rather than codes.
// Levels, standards and file names, not codes. Keep this list short: every
// addition is a word the check above stops guarding.
const NOT_CODES = new Set([
  'OPEN', 'FILTERED', 'SEALED', 'UTC', 'MCP', 'SKILL', 'README', 'PRIVACY', 'TERMS', 'JQL', 'SCOPE',
]);

// Two sets of codes are real: the gate's reason codes, and the answers of
// get-lessonlock-setup-status (NOT_ADMIN and the refusals it shares with the
// AI controls). A word in capitals that is in neither is an invention.
const EVERY_CODE = new Set([...Object.keys(CODES), ...Object.keys(SETUP_CODES)]);

test('every code-looking word in the guides is a code the product answers with', () => {
  for (const [where, text] of [['the guide', guide], ['the setup skill', setupSkill], ['llms.txt', llms]]) {
    for (const word of new Set(text.match(/\b[A-Z][A-Z_]{3,}\b/g) ?? [])) {
      if (NOT_CODES.has(word)) continue;
      assert.ok(EVERY_CODE.has(word), `${where} writes "${word}", which is not a code the product answers with`);
    }
  }
});

test('the guides keep the boundary: no tool for confirming, attesting or approving', () => {
  // The boundary is what the guides promise, so the check is on the property
  // and not on a list: an action may read, or it may store a proposal, and a
  // new reading action should not make this test need editing. What it must
  // never do is decide anything, so no action key may speak of confirming,
  // approving, attesting, retiring, rejecting, revoking or overriding.
  const manifest = read('../../manifest.yml');
  // The `action:` section only: other modules have keys of their own (the
  // Confluence menu entry is called lessonlock-propose-from-page).
  const section = manifest.slice(manifest.indexOf('\n  action:'), manifest.indexOf('\n  sql:'));
  const actions = [...section.matchAll(/^ {4}- key: ([a-z][a-z0-9-]*)$/gm)].map((match) => match[1]);
  assert.ok(actions.length >= 6, `expected the app's actions, found ${actions.join(', ') || 'none'}`);
  for (const key of actions) {
    assert.match(key, /^(get|read|propose|draft)-/, `the action ${key} does not read or propose: what does it do?`);
    assert.doesNotMatch(
      key,
      /confirm|approve|attest|retire|reject|revoke|override|decide/,
      `the action ${key} crosses the boundary the guides promise`,
    );
  }
  for (const name of ['get-lessonlock-status', 'read-incident-postmortem', 'propose-lessons']) {
    assert.ok(guide.includes(name), `the guide no longer names the tool ${name}`);
  }
  for (const text of [guide, setupSkill]) {
    assert.match(text, /only a person|Only a person|the person's|a person confirms|person presses/, 'the boundary is stated');
  }
});

test('the setup skill is a skill: front matter with a name and a description, and no tools', () => {
  assert.match(setupSkill, /^---\nname: lessonlock-setup\ndescription: .{40,}\n/);
  assert.doesNotMatch(setupSkill, /^allowed-tools:/m, 'this skill has no tools, by design');
  const manifest = read('../../manifest.yml');
  // The module's own lines: up to the next module of the list (the admin skill, which has a tool) or rovo:mcp.
  const start = manifest.indexOf('- key: lessonlock-setup-skill');
  const next = manifest.indexOf('- key:', start + 1);
  const entry = manifest.slice(start, Math.min(next === -1 ? Infinity : next, manifest.indexOf('rovo:mcp')));
  assert.match(entry, /dir: skills\/lessonlock-setup/);
  assert.doesNotMatch(entry, /dependencies/, 'no tool dependencies for a skill that presses nothing');
});

test('llms.txt points only at files and folders that exist', () => {
  for (const [, link] of llms.matchAll(/\]\(([^)]+)\)/g)) {
    if (link.startsWith('http')) continue;
    assert.doesNotThrow(
      () => statSync(new URL(`../../../${link}`, import.meta.url)),
      `llms.txt links ${link}, which is not in the repository`,
    );
  }
});
