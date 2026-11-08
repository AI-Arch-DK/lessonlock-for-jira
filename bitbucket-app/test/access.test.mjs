import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { braced, fromSettingsPage, locatePullRequest, sameUuid, settingsWorkspace } from '../src/core/access.js';

const REPO_A = '{11111111-1111-4111-8111-111111111111}';
const WS_A = '{aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa}';

// Bitbucket as the user sees it: repository A lives in workspace "team-a"
// (UUID WS_A); the user can also see workspace "other-team", which does not
// hold repository A.
const bitbucket = () => {
  const asked = [];
  const readRepository = async ({ workspace, repository }) => {
    asked.push(workspace);
    const inA = workspace === 'team-a' || sameUuid(workspace, WS_A);
    return inA && sameUuid(repository, REPO_A) ? { uuid: REPO_A, workspaceUuid: WS_A } : null;
  };
  return { asked, readRepository };
};

const prContext = (id = 7) => ({ moduleKey: 'lessonlock-card', extension: { type: 'bitbucket:repoPullRequestCard', repository: { uuid: REPO_A }, pullRequest: { id } } });

test('a forged page address naming another repository changes nothing: the repository is the context one', async () => {
  const { asked, readRepository } = bitbucket();
  const forged = 'https://bitbucket.org/other-team/other-repo/pull-requests/7';
  const where = await locatePullRequest({ context: prContext(), location: forged, remembered: WS_A, readRepository });
  assert.deepEqual(asked, ['other-team', WS_A], 'the forged workspace was checked and rejected');
  assert.equal(where.workspace, WS_A);
  assert.equal(where.repository, REPO_A, 'the merge goes to repository A by its UUID, never other-repo');
  assert.equal(where.remember, null, 'nothing unverified is stored');
  // Without a remembered workspace the forged hint alone leads nowhere.
  const lost = await locatePullRequest({ context: prContext(), location: forged, remembered: null, readRepository });
  assert.deepEqual(lost, { error: 'NO_WORKSPACE' });
});

test('a true page address is verified, and a wrong remembered workspace is replaced by the verified one', async () => {
  const { readRepository } = bitbucket();
  const where = await locatePullRequest({
    context: prContext(),
    location: 'https://bitbucket.org/team-a/payments/pull-requests/7',
    remembered: 'other-team',
    readRepository,
  });
  assert.deepEqual(where, { workspace: WS_A, repository: REPO_A, id: 7, repoUuid: REPO_A, remember: WS_A });
  // The page of another pull request number is not a hint at all.
  const { asked, readRepository: read2 } = bitbucket();
  await locatePullRequest({ context: prContext(7), location: 'https://bitbucket.org/team-a/payments/pull-requests/8', remembered: null, readRepository: read2 });
  assert.deepEqual(asked, []);
  // No repository or pull request in the context: refused before any read.
  assert.deepEqual(await locatePullRequest({ context: {}, location: null, readRepository }), { error: 'NO_CONTEXT' });
});

test('the settings resolvers answer only the settings page, not the card or the merge action', () => {
  assert.equal(fromSettingsPage({ moduleKey: 'lessonlock-settings' }), true);
  assert.equal(fromSettingsPage({ moduleKey: 'lessonlock-card', extension: { type: 'bitbucket:workspaceSettingsMenuPage' } }), false);
  assert.equal(fromSettingsPage({ moduleKey: 'lessonlock-merge' }), false);
  assert.equal(fromSettingsPage({ extension: { type: 'bitbucket:workspaceSettingsMenuPage' } }), true);
  assert.equal(fromSettingsPage({ extension: { type: 'bitbucket:repoPullRequestCard' } }), false);
  assert.equal(fromSettingsPage(undefined), false);
});

test('the manifest gives the settings page a function the card and the merge action cannot reach', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const functionOf = (moduleKey) => manifest.match(new RegExp(`- key: ${moduleKey}[\\s\\S]*?function: ([\\w-]+)`))?.[1];
  assert.equal(functionOf('lessonlock-settings'), 'settings-resolver');
  assert.equal(functionOf('lessonlock-card'), 'resolver');
  assert.equal(functionOf('lessonlock-merge'), 'resolver');
  assert.match(manifest, /- key: settings-resolver\s+handler: index\.settingsHandler/);
  // And every settings resolver is defined on that function only, behind the module check.
  const source = readFileSync(new URL('../src/resolvers.js', import.meta.url), 'utf8');
  for (const name of ['getSettings', 'saveAddress', 'createKeyPair', 'clearPairing', 'setOptions', 'testConnection', 'listRepositories', 'dryRun']) {
    assert.match(source, new RegExp(`defineSettings\\('${name}'`), name);
    assert.doesNotMatch(source, new RegExp(`\\bdefine\\('${name}'`), name);
  }
  for (const name of ['getStatus', 'mergeWithLessonlock']) assert.match(source, new RegExp(`\\bdefine\\('${name}'`), name);
});

test('the settings page works on the workspace in its context, not one the address names', () => {
  assert.equal(settingsWorkspace({ extension: { workspace: { uuid: WS_A } } }, 'https://bitbucket.org/other-team/workspace/settings'), WS_A);
  assert.equal(settingsWorkspace({ extension: {} }, 'https://bitbucket.org/team-a/workspace/settings'), 'team-a');
  assert.equal(settingsWorkspace({}, null), null);
  assert.equal(braced('AAAAAAAA-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), WS_A);
});
