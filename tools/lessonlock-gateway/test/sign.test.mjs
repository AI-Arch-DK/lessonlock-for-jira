import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attestation, lessonlockTool, signature } from '../src/sign.js';
import { FIXED, GATEWAY, KEY, KEY_TEXT, NONCE, TS, tokenOf, VECTORS } from './vectors.mjs';

test('sign: the reference vectors', () => {
  assert.equal(KEY.toString('base64url'), KEY_TEXT);
  for (const vector of VECTORS) {
    assert.equal(signature({ key: KEY, gatewayId: GATEWAY, ts: TS, nonce: NONCE, ...vector }), vector.sig, vector.tool);
    assert.equal(attestation({ key: KEY, gatewayId: GATEWAY, ...vector }, FIXED), tokenOf(vector.sig), vector.tool);
  }
});

test('sign: the key is the 32 decoded bytes, not its text', () => {
  const [vector] = VECTORS;
  assert.notEqual(signature({ key: KEY_TEXT, gatewayId: GATEWAY, ts: TS, nonce: NONCE, ...vector }), vector.sig);
});

test('sign: five dot-separated parts, unix seconds, a fresh 16-byte nonce each time', () => {
  const first = attestation({ key: KEY, gatewayId: GATEWAY, tool: 'propose-lessons', issueKey: 'PAY-4', route: 'host-local', model: 'm' });
  const second = attestation({ key: KEY, gatewayId: GATEWAY, tool: 'propose-lessons', issueKey: 'PAY-4', route: 'host-local', model: 'm' });
  const parts = first.split('.');
  assert.equal(parts.length, 5);
  assert.equal(parts[0], 'v1');
  assert.equal(parts[1], GATEWAY);
  assert.match(parts[2], /^[1-9]\d{9}$/);
  assert.ok(Math.abs(Number(parts[2]) - Date.now() / 1000) < 5);
  assert.match(parts[3], /^[A-Za-z0-9_-]{22}$/);
  assert.match(parts[4], /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first.split('.')[3], second.split('.')[3]);
});

test('sign: Lessonlock tools with or without the environment suffix; nothing else', () => {
  assert.equal(lessonlockTool('propose-lessons'), 'propose-lessons');
  assert.equal(lessonlockTool('read-incident-postmortem_development'), 'read-incident-postmortem');
  assert.equal(lessonlockTool('get-lessonlock-status_staging'), 'get-lessonlock-status');
  for (const name of ['get-lessonlock-checks_development', 'search', 'propose-lessons-extra', '_development', '', null, 42]) {
    assert.equal(lessonlockTool(name), null, String(name));
  }
});
