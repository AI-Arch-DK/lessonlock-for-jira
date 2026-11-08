// What the settings page says about the pairing. Pure, unit-tested.
import { keyIdOf } from './protocol.js';

// A connection test counts only for the key it was made with: a test of the
// shared code of the first protocol, or of a key since replaced, says nothing
// about the current key.
export const currentLastTest = (stored) => {
  const test = stored?.lastTest;
  return test && stored?.publicKey && test.keyId === keyIdOf(stored.publicKey) ? test : null;
};

// NOT_PAIRED  — no key pair yet;
// KEY_READY   — a key pair, not yet confirmed by Jira (its public key may not
//               be added there yet): test the connection;
// PAIRED      — the last test with the current key was accepted by Jira;
// TEST_FAILED — the last test with the current key was refused.
export const pairingState = (pairing) => {
  if (!pairing?.publicKey) return 'NOT_PAIRED';
  if (!pairing.lastTest) return 'KEY_READY';
  return pairing.lastTest.connected ? 'PAIRED' : 'TEST_FAILED';
};
