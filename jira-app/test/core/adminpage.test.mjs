import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The admin page's texts and layout, pinned against the source, as the panel's
// are elsewhere (K2, K3, K12 of the README check, 2026-11-17).
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const page = read('../../src/frontend/admin.jsx');
const readme = read('../../../README.md');

test('K3: sample work items in another project do not hide the loader', () => {
  const step = page.slice(page.indexOf('Load sample data:'), page.indexOf('Open the incident,'));
  assert.doesNotMatch(step, /samples\.length > 0\s*\?\s*<ItemLinks/, 'the loader was once the else-branch of the links');
  assert.match(step, /<SampleData admin=\{admin\} act=\{act\} busy=\{busy\} \/>/, 'the loader is offered whatever the site already has');
  assert.match(step, /samples\.length > 0 && \(/, 'existing samples are listed next to it');
  // The server decides per project (resolvers/admin.js): a project that has
  // samples gets them back, a project without gets new ones.
  const resolver = read('../../src/resolvers/admin.js');
  assert.match(resolver, /project = \$\{project\.id\} AND labels = "\$\{SAMPLE_LABEL\}"/);
});

test('K2: the checklist says how the panel gets onto a work item, in the README\'s words', () => {
  const step = page.slice(page.indexOf('Open the incident,'), page.indexOf('Move the change to Done:'));
  for (const words of ['apps icon under the title', 'Show for all work items', 'Jira administrators only']) {
    assert.ok(step.includes(words), `the checklist names "${words}"`);
    assert.ok(readme.includes(words), `the README names "${words}" the same way`);
  }
});

test('K12: the external row is every request without a valid gateway signature, not only one without a route', () => {
  const row = page.slice(page.indexOf("row: 'external'"), page.indexOf("row: 'internal'"));
  assert.match(row, /without a valid signature of a registered gateway, whatever route it declares/);
  assert.doesNotMatch(row, /declares no route/);
});
