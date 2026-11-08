import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProxy, lineSplitter } from '../src/proxy.js';
import { signatureValid } from '../src/sign.js';
import { FIXED, GATEWAY, PRIVATE_KEY, PUBLIC_KEY, tokenOf, VECTORS } from './vectors.mjs';

const CONFIG = { gatewayId: GATEWAY, privateKey: PRIVATE_KEY, route: 'host-local', model: 'qwen2.5:7b-instruct' };
const line = (message) => JSON.stringify(message);

const lessonlockTool = (name) => ({
  name,
  description: 'Lessonlock',
  inputSchema: {
    type: 'object',
    properties: {
      issueKey: { type: 'string' },
      lessons: { type: 'string' },
      model: { type: 'string' },
      route: { type: 'string' },
      attestation: { type: 'string' },
    },
    required: ['issueKey', 'lessons', 'attestation'],
  },
});
const otherTool = { name: 'search', inputSchema: { type: 'object', properties: { query: { type: 'string' }, model: { type: 'string' } }, required: ['model'] } };

test('proxy: the answer to tools/list hides attestation, route and model of the Lessonlock tools only', () => {
  const proxy = createProxy(CONFIG, FIXED);
  const request = line({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} });
  assert.equal(proxy.fromClient(request), request);
  const answer = line({ jsonrpc: '2.0', id: 7, result: { tools: [lessonlockTool('propose-lessons_development'), otherTool], nextCursor: 'c2' } });
  const out = JSON.parse(proxy.fromUpstream(answer));
  assert.deepEqual(Object.keys(out.result.tools[0].inputSchema.properties), ['issueKey', 'lessons']);
  assert.deepEqual(out.result.tools[0].inputSchema.required, ['issueKey', 'lessons']);
  assert.equal(out.result.tools[0].description, 'Lessonlock');
  assert.deepEqual(out.result.tools[1], otherTool);
  assert.equal(out.result.nextCursor, 'c2');
  // The same ID again, after it was answered, or an answer to another request: untouched.
  assert.equal(proxy.fromUpstream(answer), answer);
  const unasked = line({ jsonrpc: '2.0', id: 8, result: { tools: [lessonlockTool('propose-lessons')] } });
  assert.equal(proxy.fromUpstream(unasked), unasked);
});

test('proxy: tools/call of a Lessonlock tool gets the route and model of the gateway and an attestation over them', () => {
  const proxy = createProxy(CONFIG, FIXED);
  const call = line({
    jsonrpc: '2.0',
    id: 'a1',
    method: 'tools/call',
    params: {
      name: 'propose-lessons_development',
      arguments: { issueKey: { value: ' PAY-4 ' }, lessons: 'One\nTwo', route: 'vendor-api', model: 'gpt-x', attestation: 'v2.forged' },
    },
  });
  const out = JSON.parse(proxy.fromClient(call));
  assert.equal(out.params.name, 'propose-lessons_development');
  assert.deepEqual(out.params.arguments, {
    issueKey: 'PAY-4',
    lessons: 'One\nTwo',
    route: 'host-local',
    model: 'qwen2.5:7b-instruct',
    attestation: tokenOf(VECTORS[0].sig),
  });
  assert.equal(out.id, 'a1');
});

test('proxy: no key in the call and no model in the configuration are signed as empty strings', () => {
  const proxy = createProxy({ ...CONFIG, route: 'org-internal', model: '' }, FIXED);
  const out = JSON.parse(proxy.fromClient(line({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get-lessonlock-status', arguments: { model: 'm' } } })));
  assert.deepEqual(out.params.arguments, { route: 'org-internal', attestation: tokenOf(VECTORS[1].sig) });
  // Without arguments at all.
  const bare = JSON.parse(proxy.fromClient(line({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get-lessonlock-status' } })));
  assert.equal(bare.params.arguments.attestation, tokenOf(VECTORS[1].sig));
});

test('proxy: every attestation verifies over exactly the inputs it goes with', () => {
  const proxy = createProxy(CONFIG);
  for (const name of ['read-incident-postmortem', 'read-incident-postmortem_development', 'propose-lessons']) {
    const out = JSON.parse(proxy.fromClient(line({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { issueKey: 'OPS-12' } } })));
    const { issueKey, route, model, attestation } = out.params.arguments;
    const [version, gatewayId, ts, nonce, sig] = attestation.split('.');
    assert.equal(version, 'v2');
    assert.ok(signatureValid({ publicKey: PUBLIC_KEY, sig, gatewayId, ts, nonce, tool: name.replace(/_development$/, ''), issueKey, route, model }), name);
  }
});

test('proxy: every other line passes exactly as it came', () => {
  const proxy = createProxy(CONFIG, FIXED);
  const lines = [
    '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}',
    '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    '{ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "search", "arguments": { "route": "x" } } }',
    '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"get-lessonlock-checks_development","arguments":{"issueKey":"PAY-4"}}}',
    '{"jsonrpc":"2.0","id":9,"method":"resources/list"}\r',
    'not json at all',
    '',
    '[1, 2]',
  ];
  for (const text of lines) {
    assert.equal(proxy.fromClient(text), text);
    assert.equal(proxy.fromUpstream(text), text);
  }
  const answer = '{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-06-18","serverInfo":{"name":"x"}}}';
  assert.equal(proxy.fromUpstream(answer), answer);
});

test('proxy: a batch is rewritten element by element', () => {
  const proxy = createProxy(CONFIG, FIXED);
  const batch = line([
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'propose-lessons', arguments: { issueKey: 'PAY-4', route: 'openrouter' } } },
  ]);
  const out = JSON.parse(proxy.fromClient(batch));
  assert.deepEqual(out[0], { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(out[1].params.arguments.route, 'host-local');
  assert.equal(out[1].params.arguments.attestation, tokenOf(VECTORS[0].sig));
});

test('proxy: lines are split at line breaks, across chunks, and the rest is flushed at the end', () => {
  const seen = [];
  const split = lineSplitter((text) => seen.push(text));
  split.push('{"a":');
  split.push('1}\n{"b":2}\n{"c"');
  assert.deepEqual(seen, ['{"a":1}', '{"b":2}']);
  split.push(':3}');
  split.end();
  assert.deepEqual(seen, ['{"a":1}', '{"b":2}', '{"c":3}']);
});
