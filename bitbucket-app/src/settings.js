import { kvs } from '@forge/kvs';
import { currentLastTest, pairingState } from './core/pairing.js';
import { fingerprintOf, keyIdOf, newKeyPair } from './core/protocol.js';

// Workspace settings in Forge KVS (one store per installation, that is per
// workspace). The private key is a KVS secret and never leaves this app: no
// resolver returns it. Everything the UI shows lives next to it: the address
// of the Jira site, the public key and its fingerprint.
const PAIRING = 'pairing';
const PRIVATE_KEY = 'private-key';
// The shared pairing code of the first protocol, removed when a key pair is made.
const LEGACY_CODE = 'pairing-code';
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

// The stored options over the defaults. A no-key option other than exactly
// 'pass' reads as 'fail', as the verdict treats it (core/verdict.js), so the
// page shows the rule that applies.
const optionsOf = (stored) => {
  const options = { ...DEFAULT_OPTIONS, ...(stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}) };
  return { ...options, noKeys: options.noKeys === 'pass' ? 'pass' : 'fail' };
};

export const getPairing = async () => {
  const stored = (await kvs.get(PAIRING)) ?? {};
  const pairing = {
    url: stored.url ?? null,
    publicKey: stored.publicKey ?? null,
    fingerprint: stored.publicKey ? fingerprintOf(stored.publicKey) : null,
    keyCreatedAt: stored.keyCreatedAt ?? null,
    // Only a test made with the current key (core/pairing.js).
    lastTest: currentLastTest(stored),
    options: optionsOf(stored.options),
  };
  return { ...pairing, state: pairingState(pairing) };
};

// The key the requests are signed with: { privateJwk, publicKey } or null.
export const getSigningKey = async () => {
  const [stored, privateJwk] = await Promise.all([kvs.get(PAIRING), kvs.getSecret(PRIVATE_KEY)]);
  return stored?.publicKey && privateJwk ? { privateJwk, publicKey: stored.publicKey } : null;
};

// The address of the Jira site, from its admin page.
export const setUrl = async (url) => {
  const current = (await kvs.get(PAIRING)) ?? {};
  await kvs.set(PAIRING, { ...current, url, lastTest: null });
};

// Makes a new key pair; an existing one is replaced and its private key
// erased, so the Jira admin must add the new public key (and revoke the old).
export const createKeyPair = async () => {
  const current = (await kvs.get(PAIRING)) ?? {};
  const { privateJwk, publicKey } = newKeyPair();
  await kvs.setSecret(PRIVATE_KEY, privateJwk);
  await kvs.set(PAIRING, { ...current, publicKey, keyCreatedAt: new Date().toISOString(), lastTest: null });
  await kvs.deleteSecret(LEGACY_CODE).catch(() => {});
  return { replaced: Boolean(current.publicKey), publicKey };
};

export const clearPairing = async () => {
  await kvs.deleteSecret(PRIVATE_KEY);
  await kvs.deleteSecret(LEGACY_CODE).catch(() => {});
  await kvs.delete(PAIRING);
};

export const setOptions = async (options) => {
  const current = (await kvs.get(PAIRING)) ?? {};
  await kvs.set(PAIRING, { ...current, options: { ...DEFAULT_OPTIONS, ...(current.options ?? {}), ...options } });
};

// The result of a connection test, marked with the key it was made with.
export const setLastTest = async (lastTest) => {
  const current = (await kvs.get(PAIRING)) ?? {};
  await kvs.set(PAIRING, { ...current, lastTest: { ...lastTest, keyId: current.publicKey ? keyIdOf(current.publicKey) : null } });
};

// The merge check learns the workspace of each repository from its event;
// the pull request card and the merge action only get the repository UUID,
// so they look it up here.
export const rememberRepositoryWorkspace = (repoUuid, workspaceUuid) => kvs.set(REPO_WORKSPACE(repoUuid), workspaceUuid);
export const workspaceOfRepository = async (repoUuid) => (await kvs.get(REPO_WORKSPACE(repoUuid))) ?? null;
