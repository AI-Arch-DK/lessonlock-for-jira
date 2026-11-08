import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, loadConfig, parseArgs, parseConfig } from '../src/config.js';
import { KEY, KEY_TEXT } from './vectors.mjs';

const VALID = { gatewayId: '0123456789abcdef0123456789abcdef', key: KEY_TEXT, route: 'host-local', model: 'qwen2.5:7b-instruct' };

test('config: a valid file, and the key decoded to 32 bytes', () => {
  const config = parseConfig(VALID);
  assert.deepEqual({ ...config, key: config.key.toString('hex') }, { ...VALID, key: KEY.toString('hex') });
  assert.equal(parseConfig({ ...VALID, model: undefined }).model, '');
  assert.equal(parseConfig({ ...VALID, route: 'org-internal' }).route, 'org-internal');
});

test('config: what is refused, and the key never appears in the message', () => {
  const char = (code) => String.fromCharCode(code);
  const bad = [
    { gatewayId: 'gw.1' },
    { gatewayId: '' },
    { key: KEY_TEXT.slice(0, 40) },
    { key: `${KEY_TEXT}AAAA` },
    { key: KEY_TEXT.replace('A', '+') },
    { route: 'vendor-api' },
    { route: undefined },
    { model: `qwen${char(0x200b)}2.5` },
    { model: 'qwen2.5 ' },
    { model: 'qwen  2.5' },
    { model: 'q'.repeat(81) },
    { model: 7 },
  ];
  for (const change of bad) {
    assert.throws(() => parseConfig({ ...VALID, ...change }), (error) => {
      assert.ok(error instanceof ConfigError, JSON.stringify(change));
      assert.ok(!error.message.includes(KEY_TEXT.slice(0, 20)), error.message);
      return true;
    });
  }
  assert.throws(() => parseConfig(null), ConfigError);
  assert.throws(() => parseConfig([]), ConfigError);
});

test('config: a file others can read is a warning; one only its owner can read is not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-config-'));
  try {
    const path = join(dir, 'gateway.json');
    writeFileSync(path, JSON.stringify(VALID));
    chmodSync(path, 0o644);
    const open = loadConfig(path, { platform: 'linux' });
    assert.equal(open.warnings.length, 1);
    assert.match(open.warnings[0], /mode 644\); run: chmod 600 /);
    assert.ok(!open.warnings[0].includes(KEY_TEXT));
    chmodSync(path, 0o600);
    assert.deepEqual(loadConfig(path, { platform: 'linux' }).warnings, []);
    chmodSync(path, 0o644);
    assert.deepEqual(loadConfig(path, { platform: 'win32' }).warnings, []);
    writeFileSync(path, '{ not json');
    assert.throws(() => loadConfig(path), /not valid JSON/);
    assert.throws(() => loadConfig(join(dir, 'missing.json')), /ENOENT/);
    assert.throws(() => loadConfig(null), /--config/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('config: the command line names the file and the upstream command, never the key', () => {
  const upstream = ['npx', '-y', 'mcp-remote', 'https://mcp.atlassian.com/forge/app'];
  assert.deepEqual(parseArgs(['--config', 'g.json', '--', ...upstream], {}), { configPath: 'g.json', upstream });
  assert.deepEqual(parseArgs(['--config=g.json', '--', ...upstream], {}), { configPath: 'g.json', upstream });
  assert.deepEqual(parseArgs(['--', ...upstream], { LESSONLOCK_GATEWAY_CONFIG: 'env.json' }), { configPath: 'env.json', upstream });
  assert.deepEqual(parseArgs(['--config', 'g.json', '--', 'node', '--config', 'x'], {}).upstream, ['node', '--config', 'x']);
  assert.throws(() => parseArgs(['--key', KEY_TEXT, '--', ...upstream], {}), /configuration file only/);
  assert.throws(() => parseArgs(['--key=abc', '--', ...upstream], {}), /configuration file only/);
  assert.throws(() => parseArgs(['--config', 'g.json'], {}), /no upstream command/);
  assert.throws(() => parseArgs(['--verbose', '--', ...upstream], {}), /unknown option/);
});
