import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentLastTest, pairingState } from '../src/core/pairing.js';
import { keyIdOf, newKeyPair } from '../src/core/protocol.js';

const key = newKeyPair().publicKey;
const passed = { at: '2026-11-08T18:11:33.000Z', connected: true, code: 'NOT_FOUND', words: 'connected', keyId: keyIdOf(key) };

test('a connection test counts only for the key it was made with', () => {
  assert.deepEqual(currentLastTest({ publicKey: key, lastTest: passed }), passed);
  // A test of the first protocol's shared code carries no key, and no key pair exists yet.
  const legacy = { at: '2026-11-06T10:00:00.000Z', connected: true, code: 'NOT_FOUND', words: 'connected: Jira accepted the pairing code' };
  assert.equal(currentLastTest({ url: 'x', lastTest: legacy }), null);
  assert.equal(currentLastTest({ url: 'x', publicKey: key, lastTest: legacy }), null);
  // A test of a key since replaced.
  assert.equal(currentLastTest({ publicKey: newKeyPair().publicKey, lastTest: passed }), null);
  assert.equal(currentLastTest(null), null);
});

test('the page says paired only after Jira accepted the current key', () => {
  assert.equal(pairingState({ publicKey: null, lastTest: null }), 'NOT_PAIRED');
  assert.equal(pairingState({ publicKey: key, lastTest: null }), 'KEY_READY', 'a fresh key pair is not paired yet');
  assert.equal(pairingState({ publicKey: key, lastTest: passed }), 'PAIRED');
  assert.equal(pairingState({ publicKey: key, lastTest: { ...passed, connected: false } }), 'TEST_FAILED');
  assert.equal(pairingState(undefined), 'NOT_PAIRED');
});
