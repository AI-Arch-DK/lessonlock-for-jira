import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { attestation, lessonlockTool, publicKeyText, signature, signatureValid, signedText } from '../src/sign.js';
import { FIXED, GATEWAY, NONCE, PRIVATE_KEY, PUBLIC_KEY, PUBLIC_X, TS, tokenOf, VECTORS } from './vectors.mjs';

test('sign: the reference vectors', () => {
  assert.equal(publicKeyText(PUBLIC_KEY), PUBLIC_X);
  assert.equal(publicKeyText(PRIVATE_KEY), PUBLIC_X);
  assert.equal(
    signedText({ gatewayId: GATEWAY, ts: TS, nonce: NONCE, ...VECTORS[0] }),
    'v2|gw-test-1|1762600000|EBESExQVFhcYGRobHB0eHw|propose-lessons|PAY-4|host-local|qwen2.5:7b-instruct',
  );
  for (const vector of VECTORS) {
    assert.equal(signature({ privateKey: PRIVATE_KEY, gatewayId: GATEWAY, ts: TS, nonce: NONCE, ...vector }), vector.sig, vector.tool);
    assert.equal(attestation({ privateKey: PRIVATE_KEY, gatewayId: GATEWAY, ...vector }, FIXED), tokenOf(vector.sig), vector.tool);
    assert.ok(signatureValid({ publicKey: PUBLIC_KEY, gatewayId: GATEWAY, ts: TS, nonce: NONCE, ...vector }));
  }
});

test('sign: a signature holds for exactly its fields and key', () => {
  const [vector] = VECTORS;
  const base = { publicKey: PUBLIC_KEY, gatewayId: GATEWAY, ts: TS, nonce: NONCE, ...vector };
  for (const change of [{ issueKey: 'PAY-5' }, { route: 'org-internal' }, { model: 'qwen2.5:14b' }, { tool: 'read-incident-postmortem' }, { ts: TS + 1 }, { gatewayId: 'gw-test-2' }]) {
    assert.equal(signatureValid({ ...base, ...change }), false, JSON.stringify(change));
  }
  assert.equal(signatureValid({ ...base, publicKey: generateKeyPairSync('ed25519').publicKey }), false);
});

test('sign: five dot-separated parts, unix seconds, a fresh 16-byte nonce each time', () => {
  const fields = { privateKey: PRIVATE_KEY, gatewayId: GATEWAY, tool: 'propose-lessons', issueKey: 'PAY-4', route: 'host-local', model: 'm' };
  const first = attestation(fields);
  const second = attestation(fields);
  const parts = first.split('.');
  assert.equal(parts.length, 5);
  assert.equal(parts[0], 'v2');
  assert.equal(parts[1], GATEWAY);
  assert.match(parts[2], /^[1-9]\d{9}$/);
  assert.ok(Math.abs(Number(parts[2]) - Date.now() / 1000) < 5);
  assert.match(parts[3], /^[A-Za-z0-9_-]{22}$/);
  assert.match(parts[4], /^[A-Za-z0-9_-]{86}$/);
  assert.notEqual(parts[3], second.split('.')[3]);
});

test('sign: Lessonlock tools with or without the environment suffix; nothing else', () => {
  assert.equal(lessonlockTool('propose-lessons'), 'propose-lessons');
  assert.equal(lessonlockTool('read-incident-postmortem_development'), 'read-incident-postmortem');
  assert.equal(lessonlockTool('get-lessonlock-status_staging'), 'get-lessonlock-status');
  for (const name of ['get-lessonlock-checks_development', 'search', 'propose-lessons-extra', '_development', '', null, 42]) {
    assert.equal(lessonlockTool(name), null, String(name));
  }
});
