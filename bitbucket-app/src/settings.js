import { kvs } from '@forge/kvs';
import { fingerprintOf } from './core/protocol.js';

// Workspace settings in Forge KVS (one store per installation, that is per
// workspace). The pairing code is a KVS secret; everything the UI shows lives
// next to it without the code.
const PAIRING = 'pairing';
const CODE = 'pairing-code';
// KVS keys allow letters, digits and a few signs; Bitbucket UUIDs come in
// braces, which are stripped from the key (seen live 2026-11-06).
const REPO_WORKSPACE = (repoUuid) => `repo-workspace:${String(repoUuid).replace(/[{}]/g, '')}`;

export const DEFAULT_OPTIONS = Object.freeze({
  // What the merge check reports when a pull request names no work item.
  noKeys: 'pass',
  // How "Merge with Lessonlock" merges.
  mergeStrategy: 'merge_commit',
});
export const MERGE_STRATEGIES = Object.freeze(['merge_commit', 'squash', 'fast_forward']);

export const getPairing = async () => {
  const stored = (await kvs.get(PAIRING)) ?? {};
  return {
    url: stored.url ?? null,
    fingerprint: stored.fingerprint ?? null,
    pairedAt: stored.pairedAt ?? null,
    lastTest: stored.lastTest ?? null,
    options: { ...DEFAULT_OPTIONS, ...(stored.options ?? {}) },
  };
};

export const getPairingCode = async () => (await kvs.getSecret(CODE)) ?? null;

// Stores the address and the code the admin pasted. The code never comes back
// out of the API; the page shows its fingerprint.
export const setPairing = async ({ url, code }) => {
  const current = await getPairing();
  await kvs.setSecret(CODE, code);
  await kvs.set(PAIRING, {
    url,
    fingerprint: fingerprintOf(code),
    pairedAt: new Date().toISOString(),
    lastTest: null,
    options: current.options,
  });
};

export const clearPairing = async () => {
  await kvs.deleteSecret(CODE);
  await kvs.delete(PAIRING);
};

export const setOptions = async (options) => {
  const current = await getPairing();
  await kvs.set(PAIRING, { ...current, options: { ...current.options, ...options } });
};

export const setLastTest = async (lastTest) => {
  const current = await getPairing();
  await kvs.set(PAIRING, { ...current, lastTest });
};

// The merge check learns the workspace of each repository from its event;
// the pull request card and the merge action only get the repository UUID,
// so they look it up here.
export const rememberRepositoryWorkspace = (repoUuid, workspaceUuid) => kvs.set(REPO_WORKSPACE(repoUuid), workspaceUuid);
export const workspaceOfRepository = async (repoUuid) => (await kvs.get(REPO_WORKSPACE(repoUuid))) ?? null;
