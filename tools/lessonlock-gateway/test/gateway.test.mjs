import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEY_TEXT } from './vectors.mjs';

const BIN = fileURLToPath(new URL('../bin/lessonlock-gateway.js', import.meta.url));
const FAKE = fileURLToPath(new URL('./fake-upstream.mjs', import.meta.url));

// Runs the gateway over the fake upstream, sends `lines`, and resolves with
// what came out on each stream and the exit code.
const run = (configPath, lines) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, '--config', configPath, '--', process.execPath, FAKE], { stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.split('\n').length > lines.length) child.stdin.end();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ stdout, stderr, code }));
    child.stdin.write(lines.map((text) => `${text}\n`).join(''));
  });

test('gateway: end to end over stdio, with the key never printed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-run-'));
  try {
    const path = join(dir, 'gateway.json');
    writeFileSync(path, JSON.stringify({ gatewayId: 'gw-test-1', key: KEY_TEXT, route: 'host-local', model: 'qwen2.5:7b-instruct' }));
    chmodSync(path, 0o600);
    const { stdout, stderr, code } = await run(path, [
      '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get-lessonlock-status_development","arguments":{"issueKey":"PAY-4","route":"vendor-api"}}}',
      '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"echo","arguments":{"route":"vendor-api"}}}',
    ]);
    const [list, status, echo] = stdout.trim().split('\n').map((text) => JSON.parse(text));
    assert.deepEqual(Object.keys(list.result.tools[0].inputSchema.properties), ['issueKey']);
    assert.deepEqual(Object.keys(list.result.tools[1].inputSchema.properties), ['issueKey', 'route', 'model', 'attestation']);
    const sent = JSON.parse(status.result.content[0].text);
    assert.equal(sent.route, 'host-local');
    assert.equal(sent.model, 'qwen2.5:7b-instruct');
    assert.match(sent.attestation, /^v1\.gw-test-1\.\d{10}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(JSON.parse(echo.result.content[0].text), { route: 'vendor-api' });
    // The upstream's exit code comes through; the key and the attestation never reach standard error.
    assert.equal(code, 3);
    assert.match(stderr, /route host-local, model qwen2\.5:7b-instruct/);
    assert.ok(!stderr.includes(KEY_TEXT) && !stderr.includes(sent.attestation), stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gateway: a bad configuration stops it before the upstream starts, a readable one warns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-run-'));
  try {
    const path = join(dir, 'gateway.json');
    writeFileSync(path, JSON.stringify({ gatewayId: 'gw-test-1', key: KEY_TEXT, route: 'vendor-api' }));
    const bad = await run(path, ['{"jsonrpc":"2.0","id":1,"method":"tools/list"}']);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /"route" must be one of host-local, org-internal/);
    assert.equal(bad.stdout, '');
    writeFileSync(path, JSON.stringify({ gatewayId: 'gw-test-1', key: KEY_TEXT, route: 'org-internal' }));
    chmodSync(path, 0o644);
    const open = await run(path, ['{"jsonrpc":"2.0","id":1,"method":"tools/list"}']);
    assert.match(open.stderr, /warning: .*mode 644\); run: chmod 600/);
    assert.ok(!open.stderr.includes(KEY_TEXT));
    assert.equal(JSON.parse(open.stdout.trim()).id, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
