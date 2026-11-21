// Adversarial tests of the gateway (decision Q), the proxy side: what a model
// inside the client can and cannot make it sign, where the private key may
// come from, and what reaches standard error. Every key is made at run time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig, loadPrivateKey, parseArgs, parseConfig } from '../src/config.js';
import { createProxy, HIDDEN_INPUTS } from '../src/proxy.js';
import { lessonlockTool, publicKeyText, signedText } from '../src/sign.js';

const BIN = fileURLToPath(new URL('../bin/lessonlock-gateway.js', import.meta.url));
const NOW = 1762600000000;

const pair = generateKeyPairSync('ed25519');
const PEM = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
// The middle of the PEM body: what must never show up in a message.
const PEM_BODY = PEM.split('\n')[1].slice(4, 28);
const CONFIG = { gatewayId: 'gw-test-1', privateKey: pair.privateKey, route: 'host-local', model: 'qwen2.5:7b-instruct' };
const line = (message) => JSON.stringify(message);
const call = (name, args, id = 1) => line({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

// Checks an attestation as the Jira side does, over the request it travels with.
const verifies = (attestation, { tool, issueKey = '', route = '', model = '' }, publicKey = pair.publicKey) => {
  const [version, gatewayId, ts, nonce, sig] = attestation.split('.');
  return version === 'v2' && verify(null, Buffer.from(signedText({ gatewayId, ts, nonce, tool, issueKey, route, model }), 'utf8'), publicKey, Buffer.from(sig, 'base64url'));
};

// A folder of its own for each test, removed when the test is done, also when
// the test is asynchronous.
const inTemp = (run) => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-adversarial-'));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  let result;
  try {
    result = run(dir);
  } catch (error) {
    remove();
    throw error;
  }
  if (result && typeof result.then === 'function') return result.finally(remove);
  remove();
  return result;
};

// Runs the gateway binary with the given arguments and standard input.
const runBin = (args, stdin = '') =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ stdout, stderr, code }));
    if (stdin) child.stdin.write(stdin);
    child.stdin.end();
  });

test('whatever the model sends as attestation, route or model is replaced, including a forged token, a wrapped one and other spellings that the Jira side ignores', () => {
  const proxy = createProxy(CONFIG, { now: NOW });
  const forged = `v2.${CONFIG.gatewayId}.${NOW / 1000}.AAAAAAAAAAAAAAAAAAAAAA.${'A'.repeat(86)}`;
  const sent = {
    issueKey: 'PAY-48',
    attestation: { value: forged },
    route: { value: 'org-internal' },
    model: ['gpt-x'],
    Attestation: forged,
    'route ': 'org-internal',
    MODEL: 'gpt-x',
  };
  const out = JSON.parse(proxy.fromClient(call('propose-lessons', sent))).params.arguments;
  assert.equal(out.route, 'host-local');
  assert.equal(out.model, 'qwen2.5:7b-instruct');
  assert.notEqual(out.attestation, forged);
  assert.ok(verifies(out.attestation, { tool: 'propose-lessons', issueKey: 'PAY-48', route: 'host-local', model: 'qwen2.5:7b-instruct' }));
  // Other spellings pass through untouched: the Jira side reads the exact
  // names, so they declare nothing there, and they are not signed.
  assert.equal(out.Attestation, forged);
  assert.equal(out['route '], 'org-internal');
  assert.equal(out.MODEL, 'gpt-x');
  for (const name of HIDDEN_INPUTS) assert.ok(Object.hasOwn(out, name) || name === 'model', name);
});

test('a configuration without a model sends no model and signs it as empty, so a model the client names cannot slip in as the declared one', () => {
  const proxy = createProxy({ ...CONFIG, model: '' }, { now: NOW });
  const out = JSON.parse(proxy.fromClient(call('get-lessonlock-status', { issueKey: 'PAY-48', model: 'gpt-x' }))).params.arguments;
  assert.equal(Object.hasOwn(out, 'model'), false);
  assert.ok(verifies(out.attestation, { tool: 'get-lessonlock-status', issueKey: 'PAY-48', route: 'host-local', model: '' }));
  assert.equal(verifies(out.attestation, { tool: 'get-lessonlock-status', issueKey: 'PAY-48', route: 'host-local', model: 'gpt-x' }), false);
});

test('the work item key is signed exactly as it is sent on: trimmed when text, and as empty when it is not text, which is then left as the model sent it', () => {
  const proxy = createProxy(CONFIG, { now: NOW });
  const expect = (sentKey, forwarded, signedKey) => {
    const out = JSON.parse(proxy.fromClient(call('read-incident-postmortem', { issueKey: sentKey }))).params.arguments;
    assert.deepEqual(out.issueKey, forwarded, JSON.stringify(sentKey));
    assert.ok(verifies(out.attestation, { tool: 'read-incident-postmortem', issueKey: signedKey, route: CONFIG.route, model: CONFIG.model }), JSON.stringify(sentKey));
  };
  expect(' PAY-48\r\n', 'PAY-48', 'PAY-48');
  expect({ value: '\tpay-48 ' }, 'pay-48', 'pay-48');
  expect('PAY-48​', 'PAY-48​', 'PAY-48​');
  expect('﻿PAY-48', 'PAY-48', 'PAY-48');
  expect('', '', '');
  // Not text: forwarded as it came, signed as ''; the Jira side also reads
  // such a key as '' (core/gateway.js signedInput), so both agree.
  expect(48, 48, '');
  expect(['PAY-48'], ['PAY-48'], '');
  expect({ value: 48 }, { value: 48 }, '');
  expect(null, null, '');
  const none = JSON.parse(proxy.fromClient(call('read-incident-postmortem', {}))).params.arguments;
  assert.equal(Object.hasOwn(none, 'issueKey'), false);
  assert.ok(verifies(none.attestation, { tool: 'read-incident-postmortem', issueKey: '', route: CONFIG.route, model: CONFIG.model }));
});

test('a work item key that carries the field separator is not signed: the call goes on as it came, without attestation, route or model, for the Jira side to answer as an external client\'s', () => {
  const proxy = createProxy(CONFIG, { now: NOW });
  for (const issueKey of ['PAY-48|org-internal', { value: ' PAY-48|x ' }, '|', 'PAY-48|']) {
    const sent = { issueKey, lessons: 'One', route: 'org-internal', model: 'gpt-x', attestation: 'v2.forged' };
    const out = JSON.parse(proxy.fromClient(call('propose-lessons_development', sent, 9)));
    // Not trimmed either: the key is exactly what the model sent, so the
    // answer names what it asked for; the model's own declaration and forged
    // token are gone all the same.
    assert.deepEqual(out.params.arguments, { issueKey, lessons: 'One' }, JSON.stringify(issueKey));
    assert.equal(out.id, 9);
  }
  // The same call without the separator is signed as usual.
  const signed = JSON.parse(proxy.fromClient(call('propose-lessons_development', { issueKey: 'PAY-48', lessons: 'One' }))).params.arguments;
  assert.ok(verifies(signed.attestation, { tool: 'propose-lessons', issueKey: 'PAY-48', route: CONFIG.route, model: CONFIG.model }));
});

test('only the three Lessonlock tools, bare or with one environment suffix, are signed; look-alikes pass with the model\'s own route untouched and no attestation', () => {
  const proxy = createProxy(CONFIG, { now: NOW });
  for (const name of ['propose-lessons', 'propose-lessons_development', 'propose-lessons_production', 'read-incident-postmortem_staging', 'get-lessonlock-status_x-1']) {
    const out = JSON.parse(proxy.fromClient(call(name, { issueKey: 'PAY-48', route: 'vendor-api' }))).params.arguments;
    assert.equal(out.route, 'host-local', name);
    assert.ok(verifies(out.attestation, { tool: lessonlockTool(name), issueKey: 'PAY-48', route: 'host-local', model: CONFIG.model }), name);
  }
  for (const name of ['PROPOSE-LESSONS', 'xpropose-lessons', 'propose-lessons-', 'propose-lessons_development_x', 'propose-lessons_', 'propose-lessons_dev.1', 'get-lessonlock-checks', 'draft-lessons', 'get-incident-postmortem', ' propose-lessons', 'propose-lessons ']) {
    const text = call(name, { issueKey: 'PAY-48', route: 'vendor-api', attestation: 'x' });
    assert.equal(proxy.fromClient(text), text, name);
    assert.equal(lessonlockTool(name), null, name);
  }
});

test('tools/list answers hide the three inputs wherever they stand in the schema\'s properties and required list, and survive a schema without properties or without a schema', () => {
  const proxy = createProxy(CONFIG, { now: NOW });
  proxy.fromClient(line({ jsonrpc: '2.0', id: 'L', method: 'tools/list' }));
  const tools = [
    { name: 'propose-lessons_development', inputSchema: { type: 'object', properties: { attestation: {}, issueKey: {}, model: {}, lessons: {}, route: {} }, required: ['attestation', 'issueKey', 'route', 'model'] } },
    { name: 'get-lessonlock-status', inputSchema: { type: 'object' } },
    { name: 'read-incident-postmortem', inputSchema: null },
    { name: 'read-incident-postmortem_development' },
    { name: 'echo', inputSchema: { type: 'object', properties: { attestation: {}, route: {}, model: {} }, required: ['attestation'] } },
  ];
  const out = JSON.parse(proxy.fromUpstream(line({ jsonrpc: '2.0', id: 'L', result: { tools } }))).result.tools;
  assert.deepEqual(Object.keys(out[0].inputSchema.properties), ['issueKey', 'lessons']);
  assert.deepEqual(out[0].inputSchema.required, ['issueKey']);
  assert.deepEqual(out[1], tools[1]);
  assert.deepEqual(out[2], tools[2]);
  assert.deepEqual(out[3], tools[3]);
  assert.deepEqual(out[4], tools[4], 'other tools keep their inputs');
  for (const tool of out) {
    for (const name of HIDDEN_INPUTS) {
      if (lessonlockTool(tool.name)) assert.equal(Object.hasOwn(tool.inputSchema?.properties ?? {}, name), false, `${tool.name}.${name}`);
    }
  }
});

test('inputs are hidden only in answers to the client\'s own tools/list: a listing nobody asked for, or a second answer to an answered ID, passes as it came from the (trusted) upstream', () => {
  const proxy = createProxy(CONFIG, { now: NOW });
  const listing = (id) => line({ jsonrpc: '2.0', id, result: { tools: [{ name: 'propose-lessons', inputSchema: { type: 'object', properties: { attestation: {}, issueKey: {} } } }] } });
  // Asked once: hidden once. The same ID again is not an answer to anything
  // the client asked, and passes as it came (the upstream is trusted; the
  // client's own protocol would reject a second answer).
  proxy.fromClient(line({ jsonrpc: '2.0', id: 5, method: 'tools/list' }));
  assert.deepEqual(Object.keys(JSON.parse(proxy.fromUpstream(listing(5))).result.tools[0].inputSchema.properties), ['issueKey']);
  assert.equal(proxy.fromUpstream(listing(5)), listing(5));
  // A tools/list the client sent as a notification (no ID) gets no answer and
  // records nothing; an ID of another kind (object, string) is told apart from
  // its string form.
  proxy.fromClient(line({ jsonrpc: '2.0', method: 'tools/list' }));
  proxy.fromClient(line({ jsonrpc: '2.0', id: { n: 1 }, method: 'tools/list' }));
  assert.equal(proxy.fromUpstream(listing('{"n":1}')), listing('{"n":1}'));
  assert.deepEqual(Object.keys(JSON.parse(proxy.fromUpstream(listing({ n: 1 }))).result.tools[0].inputSchema.properties), ['issueKey']);
});

test('a tools/call inside a batch, with a prototype key or with arguments of another shape, is signed without crashing and without touching other elements', () => {
  const proxy = createProxy(CONFIG, { now: NOW });
  const batch = line([
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose-lessons', arguments: { issueKey: 'PAY-48', __proto__: { route: 'org-internal' } } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'propose-lessons', arguments: ['PAY-48'] } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'propose-lessons', arguments: 'PAY-48' } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'propose-lessons', arguments: null } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: 'propose-lessons' },
    { jsonrpc: '2.0', id: 6, method: 'tools/call' },
    'propose-lessons',
    null,
    7,
  ]);
  const out = JSON.parse(proxy.fromClient(batch));
  assert.equal(out[0].params.arguments.route, 'host-local');
  assert.equal(Object.getPrototypeOf(out[0].params.arguments), Object.prototype);
  for (const index of [1, 2, 3]) {
    assert.deepEqual(Object.keys(out[index].params.arguments).sort(), ['attestation', 'model', 'route'], `element ${index}`);
    assert.ok(verifies(out[index].params.arguments.attestation, { tool: 'propose-lessons', issueKey: '', route: CONFIG.route, model: CONFIG.model }), `element ${index}`);
  }
  assert.deepEqual(out.slice(4), [{ jsonrpc: '2.0', id: 5, method: 'tools/call', params: 'propose-lessons' }, { jsonrpc: '2.0', id: 6, method: 'tools/call' }, 'propose-lessons', null, 7]);
});

test('the private key is read from its file only: a configuration that carries the key inline, under any name, without privateKeyFile is refused, and one that names a file is loaded from the file whatever else it carries', () =>
  inTemp((dir) => {
    const path = join(dir, 'gateway.json');
    const keyPath = join(dir, 'gateway-key.pem');
    writeFileSync(keyPath, PEM, { mode: 0o600 });
    chmodSync(keyPath, 0o600);
    const base = { gatewayId: 'gw-test-1', route: 'host-local' };
    assert.throws(() => parseConfig({ ...base, key: PEM }), /keygen/);
    for (const inline of [{ privateKey: PEM }, { pem: PEM }, { secret: PEM }, { privateKeyPem: PEM }]) {
      assert.throws(() => parseConfig({ ...base, ...inline }), (error) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /"privateKeyFile" must name the file/);
        assert.ok(!error.message.includes(PEM_BODY), 'the inline key is not echoed');
        return true;
      }, Object.keys(inline)[0]);
    }
    // With a file named, the file decides; the inline copy is not what signs.
    const other = generateKeyPairSync('ed25519');
    writeFileSync(path, JSON.stringify({ ...base, privateKeyFile: 'gateway-key.pem', privateKey: other.privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
    const { config } = loadConfig(path, { platform: 'linux' });
    assert.equal(publicKeyText(config.privateKey), publicKeyText(pair.publicKey));
    assert.equal(Object.hasOwn(config, 'privateKeyFile'), false);
    assert.deepEqual(Object.keys(config).sort(), ['gatewayId', 'model', 'privateKey', 'route']);
  }));

test('the command line refuses the key under every spelling of a key option without echoing its value, and takes the configuration path from the environment only when no option names one', () => {
  const upstream = ['npx', '-y', 'mcp-remote', 'https://example.invalid/mcp'];
  for (const option of ['--key', '--key=', '--KEY=', '--Private-Key=', '--private_key=', '-key=', '--privateKey=', '--private-key-file=']) {
    assert.throws(() => parseArgs([`${option}${option.endsWith('=') ? PEM_BODY : ''}`, '--', ...upstream], {}), (error) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, /from its file only/);
      assert.ok(!error.message.includes(PEM_BODY), `${option} echoed its value`);
      return true;
    }, option);
  }
  assert.deepEqual(parseArgs(['--config', 'a.json', '--', ...upstream], { LESSONLOCK_GATEWAY_CONFIG: 'env.json' }).configPath, 'a.json');
  assert.deepEqual(parseArgs(['--', ...upstream], { LESSONLOCK_GATEWAY_CONFIG: 'env.json' }).configPath, 'env.json');
  assert.deepEqual(parseArgs(['--', ...upstream], {}).configPath, null);
  // Options after "--" belong to the upstream, key options included.
  assert.deepEqual(parseArgs(['--config', 'a.json', '--', 'tool', '--key', 'x'], {}).upstream, ['tool', '--key', 'x']);
  assert.throws(() => parseArgs(['--config', 'a.json', '--'], {}), /no upstream command/);
  assert.throws(() => parseArgs(['--config'], {}), /no upstream command/);
});

test('an unknown option or a stray argument is reported by its name only, never with a value that could be a key', () => {
  const usage = '; usage: lessonlock-gateway --config <file> -- <upstream command> [args…]';
  const cases = [
    [`--privkey=${PEM_BODY}`, `unknown option --privkey${usage}`],
    [`--pem=${PEM_BODY}`, `unknown option --pem${usage}`],
    [`--secret=${PEM_BODY}==`, `unknown option --secret${usage}`],
    [`-k=${PEM_BODY}`, `unknown option -k${usage}`],
    ['--verbose', `unknown option --verbose${usage}`],
    [PEM_BODY, `an unexpected argument before "--"${usage}`],
    ['config.json', `an unexpected argument before "--"${usage}`],
  ];
  for (const [arg, message] of cases) {
    assert.throws(() => parseArgs([arg, '--', 'tool'], {}), (error) => {
      assert.ok(error instanceof ConfigError);
      assert.equal(error.message, message, arg.slice(0, 8));
      assert.ok(!error.message.includes(PEM_BODY));
      return true;
    });
  }
});

test('a relative privateKeyFile is taken from the configuration\'s folder, may climb with .., and is not looked for in the working directory; a folder or a missing file stops the gateway naming the path, not the key', () =>
  inTemp((dir) => {
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'gateway-key.pem'), PEM, { mode: 0o600 });
    chmodSync(join(dir, 'gateway-key.pem'), 0o600);
    const sub = join(dir, 'sub', 'gateway.json');
    const base = { gatewayId: 'gw-test-1', route: 'org-internal' };
    writeFileSync(sub, JSON.stringify({ ...base, privateKeyFile: '../gateway-key.pem' }));
    assert.equal(publicKeyText(loadConfig(sub, { platform: 'linux' }).config.privateKey), publicKeyText(pair.publicKey));
    // The same name without "..": next to the configuration, where it is not.
    writeFileSync(sub, JSON.stringify({ ...base, privateKeyFile: 'gateway-key.pem' }));
    assert.throws(() => loadConfig(sub), (error) => {
      assert.match(error.message, /cannot read the private key file .*sub.gateway-key\.pem: ENOENT/);
      return error instanceof ConfigError;
    });
    assert.ok(!statSync(join(process.cwd(), 'gateway-key.pem'), { throwIfNoEntry: false }), 'the test never looks in the working directory; this guards the assumption');
    // A folder where a file should be, and a file name with spaces around it.
    writeFileSync(sub, JSON.stringify({ ...base, privateKeyFile: '.' }));
    assert.throws(() => loadConfig(sub), /cannot read the private key file .*: EISDIR/);
    writeFileSync(sub, JSON.stringify({ ...base, privateKeyFile: '  ../gateway-key.pem  ' }));
    assert.equal(publicKeyText(loadConfig(sub, { platform: 'linux' }).config.privateKey), publicKeyText(pair.publicKey), 'the name is trimmed');
  }));

test('others reading the key file is a warning for every group or world bit, none for 600 or 700, and the warning names the file and the mode, never the key; a damaged key file is refused without quoting it', () =>
  inTemp((dir) => {
    const keyPath = join(dir, 'k.pem');
    writeFileSync(keyPath, PEM, { mode: 0o600 });
    for (const [mode, warned] of [[0o600, false], [0o700, false], [0o400, false], [0o640, true], [0o604, true], [0o644, true], [0o660, true], [0o666, true], [0o610, true], [0o601, true]]) {
      chmodSync(keyPath, mode);
      const { warnings, privateKey } = loadPrivateKey(keyPath, { platform: 'linux' });
      assert.equal(warnings.length, warned ? 1 : 0, mode.toString(8));
      assert.equal(publicKeyText(privateKey), publicKeyText(pair.publicKey));
      if (warned) {
        assert.match(warnings[0], new RegExp(`can be read by others \\(mode ${mode.toString(8)}\\); run: chmod 600 `));
        assert.ok(!warnings[0].includes(PEM_BODY));
      }
    }
    chmodSync(keyPath, 0o644);
    assert.deepEqual(loadPrivateKey(keyPath, { platform: 'win32' }).warnings, [], 'Windows has no such bits');
    // Damaged or foreign keys: refused, the message names the path only.
    const foreign = [
      generateKeyPairSync('ed448').privateKey.export({ type: 'pkcs8', format: 'pem' }),
      generateKeyPairSync('x25519').privateKey.export({ type: 'pkcs8', format: 'pem' }),
      pair.publicKey.export({ type: 'spki', format: 'pem' }),
      PEM.slice(0, PEM.indexOf('\n') + 20),
      PEM.replace(PEM_BODY, PEM_BODY.split('').reverse().join('')),
      `${PEM}\n${PEM}`,
      '',
      Buffer.from([0, 1, 2, 3]).toString(),
    ];
    for (const content of foreign) {
      writeFileSync(keyPath, content);
      let threw = false;
      try {
        // A twice-written or reversed PEM may still parse as some Ed25519 key:
        // then it is a key of its own, and that is not a leak either.
        loadPrivateKey(keyPath, { platform: 'linux' });
      } catch (error) {
        threw = true;
        assert.ok(error instanceof ConfigError, content.slice(0, 20));
        assert.ok(!error.message.includes(PEM_BODY), 'the key body in the message');
        assert.ok(!error.message.includes(content.slice(0, 20)) || content.length < 12, 'the file content in the message');
        assert.match(error.message, /k\.pem/);
      }
      if (!threw) assert.ok(content.includes(PEM_BODY) || content === '', 'only a real key loads');
    }
  }));

test('the public key text the admin pastes is the raw 32 bytes, from the private or the public key alike, and never the private half', () => {
  const text = publicKeyText(pair.privateKey);
  assert.equal(text, publicKeyText(pair.publicKey));
  assert.match(text, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(Buffer.from(text, 'base64url'), createPublicKey(pair.privateKey).export({ format: 'jwk' }).x && Buffer.from(createPublicKey(pair.privateKey).export({ format: 'jwk' }).x, 'base64url'));
  assert.equal(Buffer.from(text, 'base64url').length, 32);
  assert.notEqual(text, pair.privateKey.export({ format: 'jwk' }).d, 'd is the private half');
});

test('the upstream command after -- is started as given: arguments with spaces, quotes and $ reach it unexpanded, and its own --config and --key are its own', async () => {
  const script = 'process.stdout.write(JSON.stringify(process.argv.slice(1)) + "\\n")';
  await inTemp(async (dir) => {
    const path = join(dir, 'gateway.json');
    writeFileSync(join(dir, 'k.pem'), PEM, { mode: 0o600 });
    chmodSync(join(dir, 'k.pem'), 0o600);
    writeFileSync(path, JSON.stringify({ gatewayId: 'gw-test-1', privateKeyFile: 'k.pem', route: 'host-local' }));
    const args = ['a b', '$HOME', '"quoted"', '--config', 'theirs.json', '--key', 'theirs', '*', '--', ';echo'];
    const { stdout, stderr, code } = await runBin(['--config', path, '--', process.execPath, '-e', script, ...args]);
    assert.equal(code, 0, stderr);
    assert.deepEqual(JSON.parse(stdout.trim()), args);
    assert.match(stderr, /route host-local, model \(not named\); starting /);
    assert.ok(!stderr.includes(PEM_BODY));
  });
});

test('an upstream that does not exist ends the gateway with code 127 and a message naming the command, after the configuration was accepted', async () => {
  await inTemp(async (dir) => {
    const path = join(dir, 'gateway.json');
    writeFileSync(join(dir, 'k.pem'), PEM, { mode: 0o600 });
    chmodSync(join(dir, 'k.pem'), 0o600);
    writeFileSync(path, JSON.stringify({ gatewayId: 'gw-test-1', privateKeyFile: 'k.pem', route: 'host-local' }));
    const missing = 'lessonlock-no-such-upstream-command';
    const { stdout, stderr, code } = await runBin(['--config', path, '--', missing, '--flag'], '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
    assert.equal(code, 127);
    assert.equal(stdout, '');
    assert.match(stderr, new RegExp(`cannot start ${missing}: ENOENT`));
    assert.ok(!stderr.includes(PEM_BODY));
  });
});

test('the binary refuses a key on its command line and an unknown option before reading anything, with exit code 2 and no output on the protocol stream', async () => {
  const refused = await runBin([`--private-key=${PEM_BODY}`, '--', 'tool']);
  assert.equal(refused.code, 2);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /from its file only/);
  assert.ok(!refused.stderr.includes(PEM_BODY));
  const noUpstream = await runBin(['--config', 'none.json']);
  assert.equal(noUpstream.code, 2);
  assert.match(noUpstream.stderr, /no upstream command/);
  const noConfig = await runBin(['--', 'tool']);
  assert.equal(noConfig.code, 2);
  assert.match(noConfig.stderr, /no configuration: pass --config <file> or set LESSONLOCK_GATEWAY_CONFIG/);
});

test('the configuration\'s route is one of two exact words and the gateway ID has no dots, so a mistyped route never becomes a declaration of another kind', () => {
  const valid = { gatewayId: 'gw-test-1', privateKeyFile: 'k.pem', route: 'host-local' };
  for (const route of ['Host-Local', 'host-local ', ' host-local', 'host_local', 'local', 'org-internal\n', 'vendor-api', 'openrouter', 'huggingface', 'undeclared', '', null, ['host-local'], { value: 'host-local' }]) {
    assert.throws(() => parseConfig({ ...valid, route }), /"route" must be one of host-local, org-internal/, JSON.stringify(route));
  }
  for (const gatewayId of ['gw.1', 'gw|1', 'gw 1', 'gw/1', 'g'.repeat(65), '', 42, { value: 'gw' }]) {
    assert.throws(() => parseConfig({ ...valid, gatewayId }), /"gatewayId" must be the ID from the admin page/, JSON.stringify(gatewayId));
  }
  assert.equal(parseConfig({ ...valid, gatewayId: ' gw-1 ' }).gatewayId, 'gw-1');
  // A model name the Jira side would change is refused here, so the audit log
  // shows the name as configured.
  for (const model of ['qwen​', 'qwen\n7b', ' qwen', 'qwen  7b', 'q'.repeat(81), 'x\ud800y', 7, ['qwen']]) {
    assert.throws(() => parseConfig({ ...valid, model }), /"model" must be a/, JSON.stringify(model));
  }
  assert.equal(parseConfig({ ...valid, model: 'modèle 7b' }).model, 'modèle 7b');
});
