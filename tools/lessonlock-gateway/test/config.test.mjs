import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, keygen, loadConfig, parseArgs, parseConfig, parseKeygenArgs, PROTOCOL_HEADER, upstreamWarnings } from '../src/config.js';
import { publicKeyText } from '../src/sign.js';
import { PRIVATE_PEM, PUBLIC_X } from './vectors.mjs';

const VALID = { gatewayId: '0123456789abcdef0123456789abcdef', privateKeyFile: 'gateway-key.pem', route: 'host-local', model: 'qwen2.5:7b-instruct' };

const inTemp = (run) => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-config-'));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('config: a valid configuration', () => {
  assert.deepEqual(parseConfig(VALID), VALID);
  assert.equal(parseConfig({ ...VALID, model: undefined }).model, '');
  assert.equal(parseConfig({ ...VALID, route: 'org-internal' }).route, 'org-internal');
});

test('config: what is refused', () => {
  const char = (code) => String.fromCharCode(code);
  const bad = [
    { gatewayId: 'gw.1' },
    { gatewayId: '' },
    { privateKeyFile: '' },
    { privateKeyFile: undefined },
    { key: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8' },
    { route: 'vendor-api' },
    { route: undefined },
    { model: `qwen${char(0x200b)}2.5` },
    { model: 'qwen2.5 ' },
    { model: 'qwen  2.5' },
    { model: 'q'.repeat(81) },
    { model: 7 },
  ];
  for (const change of bad) assert.throws(() => parseConfig({ ...VALID, ...change }), ConfigError, JSON.stringify(change));
  assert.throws(() => parseConfig(null), ConfigError);
  assert.throws(() => parseConfig([]), ConfigError);
  assert.throws(() => parseConfig({ ...VALID, key: 'x' }), /keygen/);
});

test('config: the private key file is found next to the configuration; others reading it is a warning', () =>
  inTemp((dir) => {
    const path = join(dir, 'gateway.json');
    const keyPath = join(dir, 'gateway-key.pem');
    writeFileSync(path, JSON.stringify(VALID));
    writeFileSync(keyPath, PRIVATE_PEM, { mode: 0o600 });
    chmodSync(keyPath, 0o600);
    const { config, warnings } = loadConfig(path, { platform: 'linux' });
    assert.deepEqual(warnings, []);
    assert.equal(publicKeyText(config.privateKey), PUBLIC_X);
    assert.deepEqual({ ...config, privateKey: null }, { gatewayId: VALID.gatewayId, privateKey: null, route: 'host-local', model: 'qwen2.5:7b-instruct' });
    chmodSync(keyPath, 0o644);
    const open = loadConfig(path, { platform: 'linux' });
    assert.equal(open.warnings.length, 1);
    assert.match(open.warnings[0], /gateway-key\.pem can be read by others \(mode 644\); run: chmod 600 /);
    assert.deepEqual(loadConfig(path, { platform: 'win32' }).warnings, []);
    // An absolute path is taken as it is.
    writeFileSync(path, JSON.stringify({ ...VALID, privateKeyFile: keyPath }));
    assert.equal(publicKeyText(loadConfig(path).config.privateKey), PUBLIC_X);
  }));

test('config: a missing, broken or foreign key stops it, and nothing of the key is printed', () =>
  inTemp((dir) => {
    const path = join(dir, 'gateway.json');
    const keyPath = join(dir, 'gateway-key.pem');
    writeFileSync(path, JSON.stringify(VALID));
    assert.throws(() => loadConfig(path), /cannot read the private key file .*gateway-key\.pem: ENOENT/);
    writeFileSync(keyPath, 'not a key');
    assert.throws(() => loadConfig(path), /holds no private key in PEM form/);
    writeFileSync(keyPath, generateKeyPairSync('x25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
    assert.throws(() => loadConfig(path), /not an Ed25519 key/);
    writeFileSync(keyPath, PRIVATE_PEM.replace(/[A-Za-z0-9]/, (letter) => (letter === 'A' ? 'B' : 'A')).slice(0, 40));
    assert.throws(() => loadConfig(path), (error) => {
      assert.ok(!error.message.includes(PRIVATE_PEM.split('\n')[1].slice(0, 16)), error.message);
      return error instanceof ConfigError;
    });
    writeFileSync(path, '{ not json');
    assert.throws(() => loadConfig(path), /not valid JSON/);
    assert.throws(() => loadConfig(join(dir, 'missing.json')), /ENOENT/);
    assert.throws(() => loadConfig(null), /--config/);
  }));

test('keygen: a new pair, the private key readable by its owner only, never overwritten without --force', () =>
  inTemp((dir) => {
    const out = join(dir, 'gateway-key.pem');
    const publicKey = keygen({ out });
    assert.match(publicKey, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    const written = readFileSync(out, 'utf8');
    assert.equal(publicKeyText(createPublicKey(createPrivateKey(written))), publicKey);
    assert.throws(() => keygen({ out }), /exists; pass --force/);
    assert.equal(readFileSync(out, 'utf8'), written, 'the old key stays');
    chmodSync(out, 0o644);
    const replaced = keygen({ out, force: true });
    assert.notEqual(replaced, publicKey);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    assert.equal(publicKeyText(createPrivateKey(readFileSync(out, 'utf8'))), replaced);
  }));

test('config: the command line names the files and the upstream command, never the key', () => {
  const upstream = ['npx', '-y', 'mcp-remote', 'https://mcp.atlassian.com/forge/app'];
  assert.deepEqual(parseArgs(['--config', 'g.json', '--', ...upstream], {}), { configPath: 'g.json', upstream });
  assert.deepEqual(parseArgs(['--config=g.json', '--', ...upstream], {}), { configPath: 'g.json', upstream });
  assert.deepEqual(parseArgs(['--', ...upstream], { LESSONLOCK_GATEWAY_CONFIG: 'env.json' }), { configPath: 'env.json', upstream });
  assert.deepEqual(parseArgs(['--config', 'g.json', '--', 'node', '--config', 'x'], {}).upstream, ['node', '--config', 'x']);
  for (const option of ['--key', '--key=abc', '--private-key', '--privateKey=x', '--private_key']) {
    assert.throws(() => parseArgs([option, '--', ...upstream], {}), /from its file only/, option);
  }
  assert.throws(() => parseArgs(['--config', 'g.json'], {}), /no upstream command/);
  assert.throws(() => parseArgs(['--verbose', '--', ...upstream], {}), /unknown option/);
  assert.deepEqual(parseKeygenArgs(['--out', 'k.pem']), { out: 'k.pem', force: false });
  assert.deepEqual(parseKeygenArgs(['--out=k.pem', '--force']), { out: 'k.pem', force: true });
  assert.throws(() => parseKeygenArgs([]), /usage/);
  assert.throws(() => parseKeygenArgs(['--out', 'k.pem', '--print']), /unknown option/);
});

test('config: mcp-remote as the upstream without the protocol header is a warning, not a refusal', () => {
  const endpoint = 'https://mcp.atlassian.com/forge/app';
  for (const upstream of [
    ['npx', '-y', 'mcp-remote', endpoint],
    ['npx', '-y', 'mcp-remote@0.18.1', endpoint],
    ['/opt/mcp/node_modules/.bin/mcp-remote', endpoint],
    ['npx.cmd', '-y', 'mcp-remote', endpoint, '--header', 'Authorization:x'],
    ['npx', '-y', 'mcp-remote', endpoint, 'MCP-Protocol-Version:2025-03-26'],
  ]) {
    const warnings = upstreamWarnings(upstream);
    assert.equal(warnings.length, 1, upstream.join(' '));
    assert.match(warnings[0], /--header MCP-Protocol-Version:2025-03-26/);
    assert.match(warnings[0], /Protocol or method header mismatch/);
  }
  for (const upstream of [
    ['npx', '-y', 'mcp-remote@0.18.1', endpoint, '--header', PROTOCOL_HEADER],
    ['npx', '-y', 'mcp-remote', endpoint, '--header', 'mcp-protocol-version: 2025-06-18'],
    ['node', 'fake-upstream.mjs'],
    ['uvx', 'some-other-proxy', endpoint],
  ]) {
    assert.deepEqual(upstreamWarnings(upstream), [], upstream.join(' '));
  }
  assert.equal(PROTOCOL_HEADER, 'MCP-Protocol-Version:2025-03-26');
});
