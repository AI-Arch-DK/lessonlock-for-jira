import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PERSONAL_PATTERNS, redactSecrets, scanText, SECRET_PATTERNS } from '../../src/core/input.js';
import { CASES, join } from './scan-cases.mjs';

// The cases of every rule live in scan-cases.mjs: the git hooks' rules are
// run against them too (hook-patterns.test.mjs).

const kindsOf = (text) => {
  const { secrets, personal } = scanText(text);
  return [...secrets, ...personal].map((hit) => hit.kind);
};

test('every rule has a case it must find and one it must leave alone', () => {
  const rules = [...SECRET_PATTERNS, ...PERSONAL_PATTERNS].map((pattern) => pattern.kind).sort();
  assert.deepEqual(Object.keys(CASES).sort(), rules);
  for (const [kind, { hit, miss }] of Object.entries(CASES)) {
    assert.ok(kindsOf(hit).includes(kind), `${kind} missed: ${hit}`);
    assert.ok(!kindsOf(miss).includes(kind), `${kind} over-reported: ${miss}`);
  }
});

test('passwords and keys in JSON and YAML form', () => {
  for (const text of [
    `{"password": "${join('Summer', '2024!')}"}`,
    `"API_KEY": "${join('abcd1234', 'efgh5678')}"`,
    `client_secret: '${join('s3cr3t', 'Value9')}'`,
  ]) {
    assert.ok(kindsOf(text).includes('PASSWORD_ASSIGNMENT'), text);
  }
  for (const text of ['{"password": ""}', '"api_key": "<your key>"', 'password: required', 'secret: changeme']) {
    assert.ok(!kindsOf(text).includes('PASSWORD_ASSIGNMENT'), text);
  }
});

test('a URL with a placeholder password is an example; a real one is a secret', () => {
  for (const url of [
    'postgres://user:password@localhost/orders',
    'mysql://root:changeme@db.invalid/app',
    'amqp://guest:example@queue.invalid',
    'redis://default:xxxx@cache.invalid',
  ]) {
    assert.ok(!kindsOf(url).includes('URL_CREDENTIALS'), url);
  }
  assert.ok(kindsOf(`postgres://app:${join('Tr0ub4', 'dor&3')}@localhost/orders`).includes('URL_CREDENTIALS'));
});

test('addresses on reserved domains name nobody', () => {
  for (const address of ['ops@example.com', 'ops@mail.example.org', 'ops@payments.invalid', 'ops@ci.test', 'ops@dev.localhost', 'ops@team.example']) {
    assert.ok(!kindsOf(`mail ${address}`).includes('EMAIL'), address);
  }
  for (const address of ['ops@payments-team.corp', 'ops@examples.corp', 'ops@my-example.corp']) {
    assert.ok(kindsOf(`mail ${address}`).includes('EMAIL'), address);
  }
});

test('long text costs linear time: 80 KB of address-like and URL-like runs in under a second', () => {
  const N = 80_000;
  const fill = (unit) => unit.repeat(Math.ceil(N / unit.length)).slice(0, N);
  const inputs = ['a.', 'A-', 'sk-', 'eyJaaaaaaaaa.', 'x://', 'x://a:', 'a@a.', 'password '].map(fill);
  const email = PERSONAL_PATTERNS.find((pattern) => pattern.kind === 'EMAIL');
  const url = SECRET_PATTERNS.find((pattern) => pattern.kind === 'URL_CREDENTIALS');
  for (const text of inputs) {
    for (const pattern of [email, url]) {
      const started = Date.now();
      [...text.matchAll(new RegExp(pattern.pattern.source, pattern.pattern.flags))].forEach((match) => pattern.valid?.(match));
      assert.ok(Date.now() - started < 1000, `${pattern.kind} took ${Date.now() - started} ms on ${text.slice(0, 12)}…`);
    }
    const started = Date.now();
    scanText(text);
    redactSecrets(text);
    assert.ok(Date.now() - started < 1000, `the whole scan took ${Date.now() - started} ms on ${text.slice(0, 12)}…`);
  }
});
