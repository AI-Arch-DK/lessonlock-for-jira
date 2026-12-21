// Adversarial tests of the contract between the manifest and the code behind
// the AI clients: the actions of the Rovo agent and the three MCP tools
// (decisions C, G, M, N, Q). The manifest is parsed with the `yaml` package
// (a dependency of @forge/api, so it is present wherever the app is built);
// the handlers in src/rovo.js cannot be imported by a test (extensionless
// imports of Forge modules), so they are read as source, and everything they
// call that is pure (core/*.js, the gateway proxy) is run for real. What is
// pinned here: each action has a handler and each handler an action; each
// declared input is read and each input read is declared; the proxy hides and
// signs exactly what the three tools declare, with and without the
// environment suffix; the descriptions fit; the agent's prompt and the skill
// say only what the code does, and the skill sends its reader to the one tool
// it depends on. A mismatch is a todo test that starts failing the day it is
// fixed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { DEFAULT_LEVELS } from '../../src/core/access.js';
import { CODES } from '../../src/core/codes.js';
import { ROUTES } from '../../src/core/declared.js';
import { deniedText, minimalSummary, summarize } from '../../src/core/disclosure.js';
import { DRAFT_TOOLS, draftingAllowed, parseDraft, parseRationale } from '../../src/core/draft.js';
import { evaluate } from '../../src/core/evaluate.js';
import { MAX_PROPOSALS } from '../../src/core/extract.js';
import { verifyWith } from '../../src/core/gateway.js';
import { textInput } from '../../src/core/input.js';
import { aiSettingsState, refusalText } from '../../src/core/aicontrols.js';
import { forgeLlmState } from '../../src/core/forgellm.js';
import { COVERAGE_STATES, NOT_ADMIN_ANSWER, refusalAnswer, SCHEMA_PENDING_ANSWER, SETUP_CODES, SETUP_TOOL, setupStatus, UNAVAILABLE_ANSWER } from '../../src/core/setupstatus.js';
import { createProxy, HIDDEN_INPUTS } from '../../../tools/lessonlock-gateway/src/proxy.js';
import { ROUTES as GATEWAY_ROUTES } from '../../../tools/lessonlock-gateway/src/config.js';
import { LESSONLOCK_TOOLS, lessonlockTool } from '../../../tools/lessonlock-gateway/src/sign.js';
import { lockTimeout, pay48, rollbackPlan } from './fixtures.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO = join(APP, '..');
const read = (...parts) => readFileSync(join(...parts), 'utf8');

const manifest = parse(read(APP, 'manifest.yml'));
const rovoSource = read(APP, 'src', 'rovo.js');
// The privacy level of a status answer, decided for rovo.js and the expiry comment alike.
const answerLevelSource = read(APP, 'src', 'answerlevel.js');
const indexSource = read(APP, 'src', 'index.js');
const skillSource = read(APP, 'skills', 'lessonlock', 'SKILL.md');
const readme = read(REPO, 'README.md');

const actions = manifest.modules.action;
const actionByKey = new Map(actions.map((action) => [action.key, action]));
const agent = manifest.modules['rovo:agent'][0];
const skillModule = manifest.modules['rovo:skill'][0];
const mcpTools = manifest.modules['rovo:mcp'][0].tools;
const functionByKey = new Map(manifest.modules.function.map((fn) => [fn.key, fn]));

// The setup status for an administrator's AI assistant (2026-11-23):
// one action, handled by src/setup.js, listed both by the agent and by the MCP
// module, with no inputs, so a gateway signs nothing for it (core/setupstatus.js).
const SETUP = 'get-lessonlock-setup-status';
const setupSource = read(APP, 'src', 'setup.js');
const setupCore = read(APP, 'src', 'core', 'setupstatus.js');
// The six actions of src/rovo.js, each reached by one client.
const rovoActions = actions.filter((action) => action.key !== SETUP);
const agentOnly = agent.actions.filter((key) => key !== SETUP);
const signedTools = mcpTools.filter((key) => key !== SETUP);

const inputsOf = (key) => Object.keys(actionByKey.get(key).inputs ?? {});
const requiredOf = (key) => Object.entries(actionByKey.get(key).inputs ?? {}).filter(([, input]) => input.required === true).map(([name]) => name).sort();
const sorted = (iterable) => [...iterable].sort();

// What rovo.js exports, with the caller each wrapper passes.
const WRAPPER = /export const (\w+) = \(payload\) => (\w+)\(payload, CALLERS\.(ROVO|MCP)\);/g;
const wrappers = [...rovoSource.matchAll(WRAPPER)].map(([, name, worker, caller]) => ({ name, worker, caller: caller.toLowerCase() }));
const PURPOSE = { answer: 'status', postmortemFor: 'postmortem', draftFor: 'draft' };

// The export a manifest action runs: function key → "index.<export>".
const exportOf = (actionKey) => functionByKey.get(actionByKey.get(actionKey).function)?.handler?.replace(/^index\./, '') ?? null;

// The key of each MCP tool as rovo.js signs and checks it (decision Q).
const mcpToolOfSource = /const MCP_TOOL = Object\.freeze\(\{ status: '([^']+)', postmortem: DRAFT_TOOLS\.mcp\.read, draft: DRAFT_TOOLS\.mcp\.write \}\);/.exec(rovoSource);

// --- 1. The wiring of actions and handlers ---------------------------------

test('every action names a function of the manifest, and that function an export of src/index.js that rovo.js defines (the setup status: setup.js)', () => {
  assert.equal(actions.length, 7);
  assert.equal(exportOf(SETUP), 'getSetupStatus');
  assert.match(indexSource, /export \{ getSetupStatus \} from '\.\/setup';/);
  assert.match(setupSource, /export const getSetupStatus = async \(payload\) =>/);
  const indexExports = new Set([...indexSource.matchAll(/export \{([^}]*)\} from '\.\/rovo';/g)].flatMap(([, names]) => names.split(',').map((name) => name.trim()).filter(Boolean)));
  const rovoExports = new Set(wrappers.map(({ name }) => name));
  assert.equal(wrappers.length, 6, 'rovo.js defines six wrapper exports');
  for (const action of rovoActions) {
    const fn = functionByKey.get(action.function);
    assert.ok(fn, `${action.key}: function ${action.function} is in the manifest`);
    const name = exportOf(action.key);
    assert.match(fn.handler, /^index\.\w+$/, `${action.key}: handler ${fn.handler}`);
    assert.ok(indexExports.has(name), `${action.key}: src/index.js re-exports ${name} from ./rovo`);
    assert.ok(rovoExports.has(name), `${action.key}: rovo.js exports ${name}`);
  }
});

test('no handler is dead: every export of rovo.js, and every re-export of it in index.js, is the function of exactly one manifest action', () => {
  const used = rovoActions.map((action) => exportOf(action.key));
  assert.deepEqual(sorted(used), sorted(wrappers.map(({ name }) => name)), 'the exports of rovo.js and the actions correspond one to one');
  assert.ok(!used.includes(exportOf(SETUP)), 'the setup status has a handler of its own');
  assert.equal(new Set(used).size, used.length, 'no two actions share a handler');
  const indexExports = [...indexSource.matchAll(/export \{([^}]*)\} from '\.\/rovo';/g)].flatMap(([, names]) => names.split(',').map((name) => name.trim()).filter(Boolean));
  assert.deepEqual(sorted(indexExports), sorted(used), 'index.js re-exports no other handler of rovo.js');
  // A function key with no action: the seven functions behind actions are the only ones named rovo-* or mcp-*.
  const aiFunctions = manifest.modules.function.filter(({ key }) => /^(rovo|mcp)-/.test(key)).map(({ key }) => key);
  assert.deepEqual(sorted(aiFunctions), sorted(actions.map((action) => action.function)), 'every AI function has an action');
  assert.equal(new Set(actions.map((action) => action.key)).size, actions.length, 'action keys are unique');
});

test('each action belongs to exactly one client, but the setup status, which both list: the agent lists three more, the MCP module three more, none left out', () => {
  assert.deepEqual(sorted(agentOnly), ['draft-lessons', 'get-incident-postmortem', 'get-lessonlock-checks']);
  assert.deepEqual(sorted(signedTools), ['get-lessonlock-status', 'propose-lessons', 'read-incident-postmortem']);
  assert.ok(agent.actions.includes(SETUP) && mcpTools.includes(SETUP), 'the setup status is an agent action and an MCP tool');
  assert.deepEqual(agent.actions.filter((key) => mcpTools.includes(key)), [SETUP], 'no other action is both an agent action and an MCP tool');
  assert.deepEqual(sorted(new Set([...agent.actions, ...mcpTools])), sorted(actions.map((action) => action.key)), 'every action is reachable by a client');
  for (const key of [...agent.actions, ...mcpTools]) assert.ok(actionByKey.has(key), `${key} is an action`);
});

test('the wrapper of an action passes the caller of the client that lists the action, and the purpose follows the tool', () => {
  for (const action of rovoActions) {
    const wrapper = wrappers.find(({ name }) => name === exportOf(action.key));
    const listedBy = agent.actions.includes(action.key) ? 'rovo' : 'mcp';
    assert.equal(wrapper.caller, listedBy, `${action.key}: handler ${wrapper.name} answers as ${wrapper.caller}`);
    const purpose = PURPOSE[wrapper.worker];
    assert.ok(purpose, `${wrapper.name} calls a known worker`);
    const expected = purpose === 'status'
      ? (listedBy === 'rovo' ? 'get-lessonlock-checks' : 'get-lessonlock-status')
      : DRAFT_TOOLS[listedBy][purpose === 'postmortem' ? 'read' : 'write'];
    assert.equal(action.key, expected, `${wrapper.name} (${purpose}, ${listedBy}) is the action ${expected}`);
  }
});

test('the verbs: the two actions that store lessons are CREATE (Rovo asks for a confirmation), the five that read are GET', () => {
  const verbs = Object.fromEntries(actions.map((action) => [action.key, action.actionVerb]));
  assert.deepEqual(verbs, {
    'get-lessonlock-checks': 'GET',
    'get-lessonlock-status': 'GET',
    'get-incident-postmortem': 'GET',
    'draft-lessons': 'CREATE',
    'read-incident-postmortem': 'GET',
    'propose-lessons': 'CREATE',
    [SETUP]: 'GET',
  });
  assert.match(readme, /`draft-lessons`, a \*create\* action, so Rovo asks you to confirm it/);
  assert.match(readme, /three of the Lessonlock tools only read, and `propose-lessons` writes\s+proposals, never checks/);
});

test('the tool names drafting answers send the client to are the manifest keys of that client', () => {
  assert.deepEqual(DRAFT_TOOLS.rovo, { read: 'get-incident-postmortem', write: 'draft-lessons', who: 'the agent' });
  assert.deepEqual(DRAFT_TOOLS.mcp, { read: 'read-incident-postmortem', write: 'propose-lessons', who: 'the assistant' });
  for (const key of [DRAFT_TOOLS.rovo.read, DRAFT_TOOLS.rovo.write]) assert.ok(agent.actions.includes(key), `${key} is an agent action`);
  for (const key of [DRAFT_TOOLS.mcp.read, DRAFT_TOOLS.mcp.write]) assert.ok(mcpTools.includes(key), `${key} is an MCP tool`);
});

test('rovo.js signs and checks the MCP tools under their manifest keys', () => {
  assert.ok(mcpToolOfSource, 'MCP_TOOL has the shape this test reads: status literal, the two drafting tools from DRAFT_TOOLS.mcp');
  assert.ok(mcpTools.includes(mcpToolOfSource[1]), `the status tool ${mcpToolOfSource[1]} is an MCP tool of the manifest`);
  // A purpose passed to the AI controls that MCP_TOOL does not know would be signed as undefined.
  const purposes = new Set([...rovoSource.matchAll(/purpose: '(\w+)'/g)].map(([, purpose]) => purpose));
  for (const purpose of purposes) assert.ok(['postmortem', 'draft'].includes(purpose), `purpose ${purpose} has an MCP_TOOL entry (the status purpose is the default)`);
  assert.match(rovoSource, /MCP_TOOL\[purpose \?\? 'status'\]/);
});

test('the Rovo agent in the front end is the agent of the manifest', () => {
  const frontend = read(APP, 'src', 'frontend', 'index.jsx');
  const match = /const AGENT = \{ type: 'forge', agentKey: '([^']+)', agentName: '([^']+)' \};/.exec(frontend);
  assert.ok(match);
  assert.equal(match[1], agent.key);
  assert.equal(match[2], agent.name);
  // The gate skill first; the admin skill (no tools) rides along since 2026-11-22.
  assert.deepEqual(agent.skills, manifest.modules['rovo:skill'].map((skill) => skill.key));
});

// --- 2. The inputs ----------------------------------------------------------

// What the handlers read: the inputs named in rovo.js, and what the helpers
// it hands the payload to read.
const readInHandlers = () => {
  const direct = new Set([...rovoSource.matchAll(/payload\??\.(\w+)/g)].map(([, name]) => name).filter((name) => name !== 'context'));
  const declared = read(APP, 'src', 'core', 'declared.js');
  const gateway = read(APP, 'src', 'core', 'gateway.js');
  const viaDeclaration = /declarationOf\(payload\)/.test(rovoSource)
    ? [...declared.matchAll(/payload\?\.(route|model)\b/g)].map(([, name]) => name)
    : [];
  const viaAttestation = /verifyAttestation\(\{ payload/.test(rovoSource)
    ? [...gateway.matchAll(/payload\?\.(attestation|issueKey|route|model)\b/g)].map(([, name]) => name)
    : [];
  return { direct, all: new Set([...direct, ...viaDeclaration, ...viaAttestation]) };
};

test('the inputs the handlers read are exactly the inputs the manifest declares, over all six actions', () => {
  const declared = new Set(actions.flatMap((action) => Object.keys(action.inputs ?? {})));
  const { all } = readInHandlers();
  assert.deepEqual(sorted(all), sorted(declared));
  assert.deepEqual(sorted(declared), ['attestation', 'issueKey', 'lessons', 'model', 'rationale', 'route']);
});

test('every handler takes its text inputs through textInput, so the { value } wrapping some MCP clients send is read', () => {
  for (const name of ['issueKey', 'lessons', 'rationale']) {
    const uses = [...rovoSource.matchAll(new RegExp(`payload\\?\\.${name}\\b`, 'g'))];
    assert.ok(uses.length > 0, `${name} is read`);
    const bare = [...rovoSource.matchAll(new RegExp(`(?<!textInput\\()payload\\?\\.${name}\\b`, 'g'))];
    assert.deepEqual(bare.map((match) => match[0]), [], `${name} is never read without textInput`);
  }
  // model, route and attestation go through textInput inside the helpers.
  const declared = read(APP, 'src', 'core', 'declared.js');
  assert.match(declared, /parseModel = \(input\) => \{\s*const value = textInput\(input\)/);
  assert.match(declared, /parseRoute = \(input\) => \{\s*const value = textInput\(input\)/);
  assert.match(read(APP, 'src', 'core', 'gateway.js'), /const value = textInput\(input\);/);
  // The wrapper itself.
  assert.equal(textInput({ value: 'PAY-48' }), 'PAY-48');
  assert.equal(textInput({ value: 5 }), undefined);
  assert.equal(textInput(['PAY-48']), undefined);
  // An input the handler needs is read as text by the draft parser too.
  assert.equal(parseDraft(textInput({ value: 'A.\nB.' })).proposals.length, 2);
  assert.equal(parseRationale(textInput({ value: ' Because. ' })), 'Because.');
});

test('the Rovo actions declare no model, route or attestation, and their handlers ignore them; the MCP tools declare all three, optional (the setup status declares none)', () => {
  for (const key of agent.actions) {
    for (const name of HIDDEN_INPUTS) assert.ok(!inputsOf(key).includes(name), `${key} does not declare ${name}`);
  }
  assert.deepEqual(inputsOf(SETUP), [], 'the setup status takes no input at all');
  for (const key of signedTools) {
    for (const name of HIDDEN_INPUTS) {
      assert.ok(inputsOf(key).includes(name), `${key} declares ${name}`);
      assert.equal(actionByKey.get(key).inputs[name].required, false, `${key}: ${name} is optional`);
      assert.equal(actionByKey.get(key).inputs[name].type, 'string');
    }
  }
  // What keeps a Rovo call from being decided by a route its payload carries.
  assert.match(rovoSource, /if \(caller !== CALLERS\.MCP\) return \{\};/, 'the declaration is audited for MCP calls only');
  assert.match(rovoSource, /caller === CALLERS\.MCP \? verifyAttestation\(/, 'a signature is checked for MCP calls only');
  assert.match(rovoSource, /declared: caller === CALLERS\.MCP \? declarationOf\(payload\) : null/, 'a declaration is stored on a lesson for MCP calls only');
});

test('required flags: what a handler treats as mandatory is required, and what it treats as optional is not', () => {
  // The two refusals a handler returns for a missing input.
  assert.match(rovoSource, /if \(!issueKey\) return NO_KEY;/);
  assert.match(rovoSource, /if \(!issueKey\) return \{ refusal: NO_KEY \};/);
  assert.match(rovoSource, /No lessons were given\. Pass them in the "lessons" input/);
  assert.deepEqual(requiredOf(SETUP), [], 'the setup status requires nothing');
  for (const action of rovoActions) {
    const wanted = ['issueKey', ...(['draft-lessons', 'propose-lessons'].includes(action.key) ? ['lessons'] : [])].sort();
    assert.deepEqual(requiredOf(action.key), wanted, `${action.key}: required inputs`);
    for (const [name, input] of Object.entries(action.inputs)) {
      assert.equal(input.type, 'string', `${action.key}.${name} is a string`);
      assert.ok(input.title && input.description, `${action.key}.${name} has a title and a description`);
    }
  }
  // The optional rationale is absent without harm; the root cause is "none".
  assert.equal(parseRationale(undefined), null);
  assert.equal(parseRationale('   '), null);
  // An empty draft is an empty draft, not a crash.
  for (const empty of [undefined, null, '', '  \n ', 5, {}]) assert.deepEqual(parseDraft(empty).proposals, []);
});

test('a write takes the key from its input only; a read may fall back to the work item page', () => {
  assert.match(rovoSource, /const issueKeyOf = \(payload, \{ fromContext = true \} = \{\}\)/);
  assert.match(rovoSource, /purpose: 'draft', fromContext: false/);
  assert.match(rovoSource, /purpose: 'postmortem', fromContext: true/);
  assert.match(rovoSource, /const issueKey = issueKeyOf\(payload\);\s*\n\s*try \{\s*\n\s*const gate = await aiControlsRefusal/);
  // The skill and the prompt say the same: the page is the fallback, a typed key wins.
  assert.match(skillSource, /a key the user types wins over the page/);
  assert.match(agent.prompt, /If the user is on\s+a work item page, use that work item/);
  assert.match(agent.prompt, /always pass the incident key explicitly/);
});

test('the route names in the descriptions are the routes Lessonlock accepts', () => {
  for (const key of signedTools) {
    const text = actionByKey.get(key).inputs.route.description;
    for (const route of ROUTES) assert.ok(text.includes(route), `${key}: the route description names ${route}`);
    const named = text.match(/\b(?:vendor-api|openrouter|huggingface|org-internal|host-local|[a-z]+-[a-z]+)\b/g) ?? [];
    for (const name of named) assert.ok(ROUTES.includes(name), `${key}: ${name} is a route`);
  }
  // The skill is the Rovo agent's and says nothing about routes; the README's MCP section names every route.
  assert.doesNotMatch(skillSource, /\broute\b/);
  const mcpSection = readme.slice(readme.indexOf('## From ChatGPT, Claude or another MCP client'), readme.indexOf('### Draft lessons with your own model'));
  for (const route of ROUTES) assert.ok(mcpSection.includes(`\`${route}\``), `the README's MCP section names ${route}`);
  assert.equal(actionByKey.get('get-lessonlock-status').inputs.attestation.title, 'Gateway signature');
  assert.match(readme, /`attestation`, titled \*Gateway signature\*/);
});

// --- 3. The gateway proxy against the manifest ------------------------------

const pair = generateKeyPairSync('ed25519');
const gatewayConfig = { privateKey: pair.privateKey, gatewayId: 'gw-contract', route: 'host-local', model: 'qwen2.5:7b-instruct' };
const registered = { gatewayId: 'gw-contract', name: 'Contract', kind: 'local', publicKey: pair.publicKey.export({ format: 'jwk' }).x, revokedAt: null };
const schemaOf = (key) => ({
  type: 'object',
  properties: Object.fromEntries(Object.entries(actionByKey.get(key).inputs ?? {}).map(([name, input]) => [name, { type: input.type, description: input.description }])),
  required: requiredOf(key),
});
const SUFFIXES = ['', '_development', '_staging'];

test('the proxy lists exactly the MCP tools of the manifest that take a signature, keys without an underscore so the suffix can be told', () => {
  assert.deepEqual(sorted(LESSONLOCK_TOOLS), sorted(signedTools));
  // The setup status takes no input, so there is nothing to hide or sign: the proxy passes it on untouched.
  for (const suffix of SUFFIXES) assert.equal(lessonlockTool(`${SETUP}${suffix}`), null, `${SETUP}${suffix} is not signed`);
  for (const key of mcpTools) assert.match(key, /^[a-z][a-z0-9-]*$/, `${key} has no underscore: "<key>_<environment>" splits unambiguously`);
  for (const key of agent.actions) assert.equal(lessonlockTool(key), null, `${key} is the Rovo agent's, not an MCP tool, and the proxy leaves it alone`);
  assert.ok(mcpToolOfSource && LESSONLOCK_TOOLS.includes(mcpToolOfSource[1]), 'the status tool rovo.js verifies is one the proxy signs for');
  // The routes a gateway can be configured with are routes the tools accept, and the two that a gateway vouches for.
  assert.deepEqual(sorted(GATEWAY_ROUTES), ['host-local', 'org-internal']);
  for (const route of GATEWAY_ROUTES) assert.ok(ROUTES.includes(route));
});

test('the proxy hides exactly the three inputs every MCP tool declares as optional, with and without the environment suffix', () => {
  assert.deepEqual(sorted(HIDDEN_INPUTS), ['attestation', 'model', 'route']);
  for (const suffix of SUFFIXES) {
    const proxy = createProxy(gatewayConfig);
    proxy.fromClient(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    const tools = [...new Set([...mcpTools, ...agent.actions])].map((key) => ({ name: `${key}${suffix}`, description: actionByKey.get(key).description, inputSchema: schemaOf(key) }));
    const out = JSON.parse(proxy.fromUpstream(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools } })));
    for (const key of signedTools) {
      const listed = out.result.tools.find((tool) => tool.name === `${key}${suffix}`);
      const expected = inputsOf(key).filter((name) => !HIDDEN_INPUTS.includes(name));
      assert.deepEqual(sorted(Object.keys(listed.inputSchema.properties)), sorted(expected), `${key}${suffix}: what the model sees`);
      assert.deepEqual(listed.inputSchema.required, requiredOf(key), `${key}${suffix}: required inputs stay`);
    }
    // Agent-only names are not Lessonlock MCP tools: untouched.
    for (const key of agent.actions) {
      const listed = out.result.tools.find((tool) => tool.name === `${key}${suffix}`);
      assert.deepEqual(listed.inputSchema, schemaOf(key), `${key}${suffix} passes unchanged`);
    }
  }
});

test('a call through the proxy carries exactly the declared inputs, and Jira accepts its signature under the manifest key, whatever the suffix', async () => {
  const seen = new Set();
  for (const key of signedTools) {
    for (const suffix of SUFFIXES) {
      const proxy = createProxy(gatewayConfig, { now: Date.now() });
      const everything = {
        issueKey: { value: ' PAY-48 ' },
        lessons: 'Every migration sets lock_timeout.',
        rationale: 'The migration locked the table.',
        model: 'a-bigger-model',
        route: 'vendor-api',
        attestation: 'v2.forged.1.AAAAAAAAAAAAAAAAAAAAAA.sig',
      };
      // What a client sends: the declared inputs of this tool, forged hidden ones included.
      const given = Object.fromEntries(inputsOf(key).map((name) => [name, everything[name]]));
      const line = proxy.fromClient(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: `${key}${suffix}`, arguments: given } }));
      const call = JSON.parse(line);
      assert.equal(call.params.name, `${key}${suffix}`, 'the tool name goes on as it came');
      const args = call.params.arguments;
      for (const name of Object.keys(args)) assert.ok(inputsOf(key).includes(name), `${key}${suffix}: the proxy sends ${name}, which the tool declares`);
      assert.equal(args.issueKey, 'PAY-48', 'a wrapped, padded key is sent as the plain string it is signed as');
      assert.equal(args.route, 'host-local');
      assert.equal(args.model, 'qwen2.5:7b-instruct');
      assert.notEqual(args.attestation, given.attestation);
      for (const name of inputsOf(key).filter((input) => !HIDDEN_INPUTS.includes(input) && input !== 'issueKey')) assert.equal(args[name], given[name], `${key}${suffix}: ${name} passes unchanged`);
      const verdict = await verifyWith({
        payload: args,
        tool: key,
        findGateway: async (id) => (id === registered.gatewayId ? registered : null),
        recordNonce: async (id, nonce) => !seen.has(`${id}:${nonce}`) && Boolean(seen.add(`${id}:${nonce}`)),
      });
      assert.equal(verdict.status, 'valid', `${key}${suffix}: ${JSON.stringify(verdict)}`);
      // The signature is for this tool: the same arguments under another tool's key do not verify.
      const other = signedTools.find((candidate) => candidate !== key);
      const again = JSON.parse(createProxy(gatewayConfig).fromClient(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: `${key}${suffix}`, arguments: given } }))).params.arguments;
      const wrong = await verifyWith({ payload: again, tool: other, findGateway: async () => registered, recordNonce: async () => true });
      assert.equal(wrong.status, 'invalid');
    }
  }
});

test('a model is told nothing about the three hidden inputs anywhere in a description the proxy leaves visible', () => {
  for (const key of mcpTools) {
    const action = actionByKey.get(key);
    const visible = [action.description, ...Object.entries(action.inputs ?? {}).filter(([name]) => !HIDDEN_INPUTS.includes(name)).map(([, input]) => input.description)];
    for (const text of visible) assert.doesNotMatch(text, /\b(attestation|gateway signature)\b/i, `${key}: a visible description names the hidden input`);
  }
});

// --- 4. The descriptions ---------------------------------------------------

test('every action description fits 255 characters, counted in characters and in bytes; so do names and input descriptions', () => {
  for (const action of actions) {
    assert.ok([...action.description].length <= 255, `${action.key} description: ${[...action.description].length} characters`);
    assert.ok(Buffer.byteLength(action.description) <= 255, `${action.key} description: ${Buffer.byteLength(action.description)} bytes`);
    assert.ok(action.name.length > 0 && action.name.length <= 60, `${action.key} name`);
    for (const [name, input] of Object.entries(action.inputs ?? {})) {
      assert.ok(Buffer.byteLength(input.description) <= 255, `${action.key}.${name} description: ${Buffer.byteLength(input.description)} bytes`);
    }
  }
  assert.ok(agent.description.length <= 255);
});

test('what a description promises about access matches the defaults of the AI access table', () => {
  // "Only where the admin's AI access lets your kind of client draft (by default OPEN)".
  assert.match(actionByKey.get('read-incident-postmortem').description, /\(by default OPEN\)/);
  assert.deepEqual(['OPEN', 'FILTERED', 'SEALED'].map((level) => draftingAllowed(level, 'mcp')), [true, false, false]);
  assert.deepEqual(['OPEN', 'FILTERED', 'SEALED'].map((level) => DEFAULT_LEVELS.external[level].text), [true, false, false]);
  // The agent drafts at OPEN and FILTERED, never SEALED (decision C).
  assert.deepEqual(['OPEN', 'FILTERED', 'SEALED'].map((level) => draftingAllowed(level, 'rovo')), [true, true, false]);
  assert.deepEqual(['OPEN', 'FILTERED', 'SEALED'].map((level) => DEFAULT_LEVELS.rovo[level].text), [true, true, false]);
});

// --- 5. The agent's prompt ---------------------------------------------------

test('the prompt names every action of the agent, and only those, by their keys', () => {
  const named = new Set(agent.prompt.match(/\b(?:get|draft)-[a-z]+(?:-[a-z]+)*\b/g) ?? []);
  for (const key of agent.actions) assert.ok(named.has(key), `the prompt names ${key}`);
  for (const key of signedTools) assert.ok(!agent.prompt.includes(key), `the prompt does not send the agent to the MCP tool ${key}`);
  const known = new Set([...agent.actions]);
  for (const name of named) assert.ok(known.has(name), `${name} in the prompt is an action of the agent`);
  // The inputs the prompt tells the agent to fill.
  assert.match(agent.prompt, /lessons one per line\s+in the lessons input and the root cause in the rationale input/);
  assert.deepEqual(inputsOf('draft-lessons').filter((name) => ['lessons', 'rationale'].includes(name)), ['lessons', 'rationale']);
});

test('the reason codes the prompt lists are the codes an evaluation can answer with: every one but CHECKS_UNVERIFIABLE, which fails the call instead', () => {
  const listed = new Set(Object.values(CODES).filter((code) => new RegExp(`\\b${code}\\b`).test(agent.prompt)));
  for (const word of agent.prompt.match(/\b[A-Z]+_[A-Z_]+\b/g)) assert.ok(Object.values(CODES).includes(word), `${word} is a reason code`);
  for (const code of Object.values(CODES).filter((value) => value !== CODES.CHECKS_UNVERIFIABLE)) assert.ok(listed.has(code), `the prompt explains ${code}`);
  // evaluate() never yields CHECKS_UNVERIFIABLE; the action answers a failed read in words.
  const evaluation = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: [], versions: { 'payments-db': 2 } });
  assert.notEqual(evaluation.gate.code, CODES.CHECKS_UNVERIFIABLE);
  assert.doesNotMatch(read(APP, 'src', 'core', 'evaluate.js'), /decide\(CODES\.CHECKS_UNVERIFIABLE/);
  assert.match(rovoSource, /Lessonlock could not read the checks right now\. Tell the user to open the Lessonlock panel/);
});

test('the phrases the prompt and the skill act on are in the answers: withheld names, the stamp hash that is not withheld, nothing shared', () => {
  const evaluation = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: [], versions: { 'payments-db': 2 } });
  const minimal = minimalSummary(evaluation, 'SEALED');
  assert.match(minimal.withheld, /withheld by Lessonlock's AI access settings/);
  assert.match(minimal.withheld, /Lessonlock panel on the work item/);
  assert.deepEqual(Object.keys(minimal.counts), ['lessons', 'openChecks', 'newSinceApproval']);
  assert.match(agent.prompt, /names are withheld by Lessonlock's AI access settings/);
  assert.match(agent.prompt, /the counts and the approval's stamp hash it contains/);
  const withStamp = minimalSummary({ ...evaluation, clearance: { ...evaluation.clearance, stampHash: 'abc123def456' } }, 'SEALED');
  assert.match(withStamp.withheld, /stamp hash abc123def456 names nothing and is not withheld/);
  assert.match(deniedText('PAY-48', 'SEALED'), /does not share anything about PAY-48 with this AI assistant/);
  assert.match(skillSource, /shares nothing about the work item with this assistant/);
});

test('the postmortem and the draft answers carry the fields the prompt tells the agent to report', () => {
  for (const field of ['postmortem', 'comments', 'componentsNote', 'note']) assert.match(rovoSource, new RegExp(`\\b${field}\\b`), `rovo.js answers with ${field}`);
  for (const field of ['proposed', 'alreadyThere', 'notStored', 'blockedForSecrets', 'truncated', 'shortened']) assert.match(rovoSource, new RegExp(`\\b${field}\\b`), `rovo.js answers with ${field}`);
  assert.match(agent.prompt, /report what the action says was already there, cut or not stored/);
  assert.match(agent.prompt, /pass on its note when the work item has no component/);
  assert.match(agent.prompt, /not stored because it looked\s+like it held a secret/);
  assert.match(rovoSource, /Lessonlock could not read the incident right now/);
});

test('the prompt points to a panel button that exists, and the refusals say the same', () => {
  const frontend = read(APP, 'src', 'frontend', 'index.jsx');
  const button = /Propose lessons from description/;
  assert.match(frontend, button);
  assert.match(agent.prompt, button);
  assert.match(rovoSource, /Propose lessons from\s*'?\s*\+?\s*'?\s*description|"Propose lessons from ' \+\s*`description"/);
});

test('"at most five": the prompt, the skill and the answer ask for five, the app keeps ten, and the README says both', () => {
  assert.match(agent.prompt, /Write at most five lessons/);
  assert.match(rovoSource, /Write at most five lessons from this postmortem and its comments/);
  assert.equal(MAX_PROPOSALS, 10);
  const draft = parseDraft(Array.from({ length: 12 }, (_, index) => `Lesson number ${index + 1} is checked before a release.`).join('\n'));
  assert.equal(draft.proposals.length, 10);
  assert.equal(draft.truncated, true);
  assert.equal(parseDraft('One.\nTwo.\nThree.\nFour.\nFive.').truncated, false);
  assert.match(readme, /its prompt asks for at most five, and the app stores up to ten per call/);
  assert.match(readme, /at most ten of which are stored/);
});

test('the agent cannot attest, approve or confirm, and its prompt says so: rovo.js reaches no store that could', () => {
  assert.match(agent.prompt, /You cannot attest, approve or\s+confirm anything yourself; only a person can, in the panel/);
  // Everything rovo.js imports from a store, by name, and from answerlevel.js, which decides the level of its status
  // answers and reaches a store of its own.
  const importsOf = (source) => Object.fromEntries(
    [...source.matchAll(/import \{([^}]*)\} from '(\.\/store\/[a-z]+|\.\/jira|\.\/service|\.\/lifecycle|\.\/answerlevel)';/g)]
      .map(([, names, from]) => [from, names.split(',').map((name) => name.trim()).filter(Boolean).sort()]),
  );
  assert.deepEqual(importsOf(rovoSource), {
    './answerlevel': ['answerLevel'],
    './jira': ['readComments', 'readItem', 'userCanEdit'],
    './lifecycle': ['ensureSchema'],
    './service': ['evaluateItem'],
    './store/aicap': ['reserveAiRequest'],
    './store/audit': ['audit', 'auditBlocked'],
    './store/gateways': ['verifyAttestation'],
    './store/lessons': ['createProposal'],
    './store/settings': ['aiSettingsStored', 'defaultPrivacyLevel', 'incidentMarkersStored', 'privacyLevels', 'projectAccessStored'],
  });
  assert.deepEqual(importsOf(answerLevelSource), {
    './jira': ['readItem'],
    './store/lessons': ['setSourceProject'],
    './store/settings': ['defaultPrivacyLevel', 'privacyLevels'],
  });
  for (const source of [rovoSource, answerLevelSource]) {
    // No store of clearances, attestations, overrides, send-backs or notices, and no write to Jira.
    assert.doesNotMatch(source, /from '\.\/store\/(?!aicap|audit|gateways|lessons|settings)/);
    const code = source.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n').replaceAll('attestationDetail(', '');
    assert.doesNotMatch(code, /\b(?:confirmLesson|approve|attest|retire|reject|override|sendBack|transitionIssue|addComment|writeComment|setClearance|createClearance)\w*\(/i);
  }
  // The only lesson it creates is PROPOSED, and createProposal has no way to ask for another state.
  const lessons = read(APP, 'src', 'store', 'lessons.js');
  assert.match(lessons, /export const createProposal = async \(\{ proposal, source, rationale, extractor, components, accountId, supersedes = null, grounded = null, dedupeOn = null, declared = null, page = null \}\)/);
  assert.match(lessons, /VALUES \(\?, 'PROPOSED', \?/);
  // And the only audit actions it writes are the access decision and the proposal.
  const actionsAudited = new Set([...rovoSource.matchAll(/action: '([A-Z_]+)'/g)].map(([, name]) => name));
  assert.deepEqual(sorted(actionsAudited), ['AI_ACCESS', 'LESSON_PROPOSED']);
  assert.match(rovoSource, /nothing was confirmed and \$\{tools\.who\} cannot confirm anything/);
});

test('the skill makes the same promise as the prompt: it reads and explains, and only a person attests, approves, confirms or retires', () => {
  assert.match(skillSource, /You read and explain\. Only a person can attest, approve, confirm or retire anything, in the Lessonlock panel on the\nwork item\./);
  assert.match(skillSource, /Never say a check is done, a work item is approved or a transition is allowed unless the tool says so\./);
  assert.match(skillSource, /You cannot attest, approve, confirm, edit or retire anything\./);
  // Drafting is not the skill's: it has one tool and says so.
  assert.match(skillSource, /This is the only tool of this skill\./);
  assert.doesNotMatch(skillSource, /^## Drafting lessons/m);
  assert.doesNotMatch(skillSource, /`(?:rationale|model|route|attestation)`/);
  // Nothing the skill tells its reader to call is a tool that confirms: the manifest has none.
  assert.deepEqual(actions.filter((action) => /confirm|approve|attest|retire|reject|override/i.test(`${action.key} ${action.function}`)).map((action) => action.key), []);
});

test('the README names the tools and the inputs the manifest declares', () => {
  const section = readme.slice(readme.indexOf('## From ChatGPT, Claude or another MCP client'), readme.indexOf('### Draft lessons with your own model'));
  assert.match(section, /Four tools are available to MCP clients/);
  for (const key of mcpTools) assert.ok(section.includes(`\`${key}\``), `the README names ${key}`);
  for (const key of agentOnly) assert.ok(!section.includes(`\`${key}\``), `the MCP section does not name the agent's ${key}`);
  assert.match(section, /Each of the three work item tools also takes three optional inputs/);
  assert.match(section, /`get-lessonlock-setup-status` takes no input and only reads/);
  for (const name of HIDDEN_INPUTS) assert.ok(section.includes(`\`${name}\``), `the README names the input ${name}`);
  assert.match(readme, /For the three Lessonlock tools it hides the inputs\s+`attestation`, `route` and `model` from the model/);
  assert.match(readme, new RegExp(`https://mcp\\.atlassian\\.com/forge/${manifest.app.id.split('/').pop()}`));
});

test('the three tools that read leave Jira as they found it: the writes of their handlers are the app\'s own audit, counter and project cache', () => {
  // setSourceProject is a cache of a lesson's source project, written while a status answer's level is decided
  // (answerlevel.js); reserveAiRequest counts the daily cap.
  const writers = [...`${rovoSource}\n${answerLevelSource}`.matchAll(/\b(audit|auditBlocked|createProposal|setSourceProject|reserveAiRequest)\(/g)].map(([, name]) => name);
  assert.deepEqual(sorted(new Set(writers)), ['audit', 'auditBlocked', 'createProposal', 'reserveAiRequest', 'setSourceProject']);
  // createProposal is reached from the draft worker only.
  const draftWorker = rovoSource.slice(rovoSource.indexOf('const draftFor = async'));
  const beforeDraft = rovoSource.slice(0, rovoSource.indexOf('const draftFor = async'));
  assert.match(draftWorker, /createProposal\(/);
  assert.doesNotMatch(beforeDraft, /createProposal\(\{/);
});

// --- 6. The skill ---------------------------------------------------------

const frontMatter = Object.fromEntries(
  /^---\n([\s\S]*?)\n---/.exec(skillSource)[1].split('\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]),
);

test('the skill module of the manifest points at a folder whose SKILL.md carries the folder name and the tools the module depends on', () => {
  assert.equal(skillModule.source.dir, 'skills/lessonlock');
  assert.ok(existsSync(join(APP, skillModule.source.dir, 'SKILL.md')));
  assert.equal(frontMatter.name, 'lessonlock');
  assert.ok(frontMatter.description.length > 0 && frontMatter.description.length <= 1024);
  assert.deepEqual(frontMatter['allowed-tools'].split(/\s+/), skillModule.dependencies.tools);
  for (const tool of skillModule.dependencies.tools) assert.ok(agent.actions.includes(tool), `${tool} is an action of the agent that carries the skill`);
});

test('SKILL.md names only tools that exist, and the inputs it lists for a tool are the tool\'s', () => {
  const tokens = [...skillSource.matchAll(/`([a-z]+(?:-[a-z]+)+)(?:_[a-z]+)?`/g)].map(([, token]) => token).filter((token) => !ROUTES.includes(token));
  const named = new Set(tokens);
  for (const token of named) assert.ok(actionByKey.has(token), `\`${token}\` in SKILL.md is an action of the manifest`);
  assert.ok(named.has('get-lessonlock-checks'), 'SKILL.md names get-lessonlock-checks');
  // A bullet "- `tool` (input(s) `a`, `b` …)": the inputs in the parentheses.
  for (const [, tool, inside] of skillSource.matchAll(/^- `([a-z-]+)` \(([^)]*)\)/gm)) {
    const mentioned = [...inside.matchAll(/`(\w+)`/g)].map(([, name]) => name);
    for (const name of mentioned) assert.ok(inputsOf(tool).includes(name), `SKILL.md gives ${tool} the input ${name}`);
    for (const name of requiredOf(tool)) assert.ok(mentioned.includes(name), `SKILL.md says ${tool} needs ${name}`);
  }
  // The MCP recipe lives in the README, under the heading the skill points to.
  assert.match(skillSource, /their recipe is in the README \(\*From ChatGPT, Claude or another MCP client\*\)/);
  assert.ok(readme.includes('\n## From ChatGPT, Claude or another MCP client'));
  assert.match(readme, /optional\b[\s\S]{0,200}`rationale`|`rationale`[\s\S]{0,200}\boptional/);
  assert.equal(actionByKey.get('propose-lessons').inputs.rationale.required, false);
});

test('SKILL.md tells its readers only to call tools the skill depends on', () => {
  const named = new Set([...skillSource.matchAll(/`([a-z]+(?:-[a-z]+)+)(?:_[a-z]+)?`/g)].map(([, token]) => token).filter((token) => actionByKey.has(token)));
  assert.deepEqual(sorted(named), sorted(skillModule.dependencies.tools));
  // The skill is attached to the agent, so a tool it depends on is an action of the agent; the MCP tools are not.
  for (const tool of skillModule.dependencies.tools) assert.ok(agent.actions.includes(tool), `${tool} is an action of the agent`);
  for (const tool of signedTools) assert.ok(!named.has(tool) && !agent.actions.includes(tool), `${tool} is not the agent's`);
});

test('the skill\'s claims about an answer are the shape summarize() gives', () => {
  const evaluation = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: [], versions: { 'payments-db': 2 } });
  const answer = summarize(evaluation);
  assert.deepEqual(Object.keys(answer.transition).sort(), ['allowed', 'code', 'message']);
  assert.ok('components' in answer && 'knowledgeVersions' in answer);
  assert.deepEqual(Object.keys(answer.approval).sort(), ['approvedAt', 'reason', 'selfApproved', 'stamp', 'stampedVersions', 'status']);
  const lesson = answer.lessons[0];
  assert.ok('newSinceApproval' in lesson);
  assert.deepEqual(Object.keys(lesson.checks[0]).sort(), ['kind', 'reason', 'status', 'title']);
  assert.deepEqual(sorted(new Set(answer.lessons.flatMap((item) => item.checks.map((check) => check.kind)))), ['ATTESTATION', 'FIELD_RULE']);
  assert.deepEqual(sorted(new Set(answer.lessons.flatMap((item) => item.checks.map((check) => check.status)))), ['DONE', 'OPEN']);
  for (const phrase of ['transition.allowed', 'transition.code', 'knowledgeVersions', 'stampedVersions', 'approvedAt', 'selfApproved', 'newSinceApproval']) {
    assert.ok(skillSource.includes(`\`${phrase}\``) || skillSource.includes(phrase), `SKILL.md names ${phrase}`);
  }
});

test('every reason code the skill explains is one the tools can return: the skill\'s table is the codes of the prompt, and a failed read is explained in words, as the handler answers it', () => {
  const rows = [...skillSource.matchAll(/^\| `([A-Z_]+)` \|/gm)].map(([, code]) => code);
  const promptCodes = Object.values(CODES).filter((code) => new RegExp(`\\b${code}\\b`).test(agent.prompt));
  assert.deepEqual(sorted(rows), sorted(promptCodes), 'the skill has a row for every reason code of the prompt and no other');
  // CHECKS_UNVERIFIABLE is the gate's and the web trigger's: evaluate() never yields it, and a failed read is
  // answered in words without a code. The skill explains that answer by the words the handler uses.
  assert.deepEqual(sorted(Object.values(CODES).filter((code) => !rows.includes(code))), [CODES.CHECKS_UNVERIFIABLE]);
  assert.doesNotMatch(skillSource, /CHECKS_UNVERIFIABLE/);
  const failedRead = 'Lessonlock could not read the checks right now';
  assert.ok(rovoSource.includes(`return '${failedRead}.`), 'rovo.js answers a failed read with these words and no code');
  assert.match(skillSource, new RegExp(`An answer in words with no reason code \\(\\*${failedRead}\\*\\)`));
});

// --- 6b. The setup status for administrators (2026-11-23) -------------------

test('the setup status: one GET action with no inputs, listed by the agent and by the MCP module, under the name the admin skill will use', () => {
  const action = actionByKey.get(SETUP);
  assert.equal(SETUP_TOOL, SETUP, 'core/setupstatus.js names the manifest key');
  assert.equal(action.actionVerb, 'GET');
  assert.equal(action.inputs, undefined);
  assert.equal(action.function, 'rovo-get-setup-status');
  assert.equal(functionByKey.get('rovo-get-setup-status').handler, 'index.getSetupStatus');
  assert.ok([...action.description].length <= 255);
  assert.match(action.description, /^Read-only, for Jira administrators\./);
  assert.match(action.description, /Changes are made on the admin page\.$/);
  assert.ok(agent.actions.includes(SETUP) && mcpTools.includes(SETUP));
  // The agent is told when to call it, that it is read-only and where changes are made.
  assert.match(agent.prompt, /call\s+get-lessonlock-setup-status and answer from it \(it is read-only and answers Jira administrators only\)/);
  assert.match(agent.prompt, /send the\s+administrator to the Lessonlock admin page for any change/);
  assert.match(agent.prompt, /never call a project covered where it says the\s+gate was not observed/);
});

test('the setup handler reads no input, only the context, and decides by the AI controls first, then by the Jira administrator check', () => {
  const inputsRead = new Set([...setupSource.matchAll(/payload\??\.(\w+)/g)].map(([, name]) => name));
  assert.deepEqual(sorted(inputsRead), ['context']);
  const gate = setupSource.indexOf('decideSetupRequest(');
  const admin = setupSource.indexOf('userIsJiraAdmin()');
  const firstRead = setupSource.indexOf('getSettings()');
  assert.ok(gate > 0 && admin > gate && firstRead > admin, 'AI controls, then the administrator check, then the rows');
  assert.match(setupSource, /if \(!\(await userIsJiraAdmin\(\)\)\) \{\s*const text = answerText\(NOT_ADMIN_ANSWER\);/);
  // The check is the admin page's own, asked of Jira as the user.
  assert.match(read(APP, 'src', 'jira.js'), /export const userIsJiraAdmin = async \(\) => \{\s*const query = new URLSearchParams\(\{ permissions: 'ADMINISTER' \}\);\s*const response = await asUser\(\)\.requestJira\(route`\/rest\/api\/3\/mypermissions\?\$\{query\}`/);
});

test('the setup handler reads with the admin page\'s store functions and writes only its audit entry and the daily counter', () => {
  const imports = [...setupSource.matchAll(/import \{([^}]*)\} from '(\.\/store\/[A-Za-z]+|\.\/jira|\.\/lifecycle)';/g)]
    .map(([, names, from]) => [from, names.split(',').map((name) => name.trim()).filter(Boolean).sort()]);
  assert.deepEqual(Object.fromEntries(imports), {
    './jira': ['listProjects', 'searchKeys', 'statusNames', 'userIsJiraAdmin'],
    './lifecycle': ['ensureSchema'],
    './store/aicap': ['aiUsedOn', 'reserveAiRequest'],
    './store/audit': ['audit'],
    './store/companionKeys': ['listCompanionKeys'],
    './store/detector': ['listBypasses'],
    './store/gateways': ['listGateways'],
    './store/lessonmap': ['lessonRows', 'recentClearanceRows'],
    './store/lessons': ['allKnowledgeVersions'],
    './store/settings': ['aiSettingsStored', 'approverPermissionStored', 'forgeLlmSettingsStored', 'getSettings', 'privacyLevels', 'projectAccessStored'],
    './store/sightings': ['listActivity', 'listSightings'],
    './store/stats': ['counts'],
  });
  // Every store function it reads is one the admin page reads too.
  const adminSource = read(APP, 'src', 'resolvers', 'admin.js');
  for (const [from, names] of imports) {
    if (from === './lifecycle') continue;
    for (const name of names.filter((candidate) => !['audit', 'reserveAiRequest'].includes(candidate))) {
      assert.match(adminSource, new RegExp(`\\b${name}\\b`), `${name} (${from}) is read by the admin page too`);
    }
  }
  const actionsAudited = new Set([...setupSource.matchAll(/action: '([A-Z_]+)'/g)].map(([, name]) => name));
  assert.deepEqual([...actionsAudited], ['AI_ACCESS']);
});

const sampleStatus = () => setupStatus({
  settings: { allowSelfApproval: false, defaultPrivacyLevel: 'FILTERED' },
  ai: aiSettingsState({}),
  provider: forgeLlmState({}),
  approver: { permission: null, invalid: false },
  levels: {},
  projects: [{ id: '10001', key: 'PAY', name: 'Payments' }],
  stats: { proposed: 0, confirmed: 1, approvals: 0, notices: 0 },
  samples: 1,
  coverage: [{ key: 'PAY', name: 'Payments', state: 'NONE', note: 'Nothing observed yet.', transitions: [], bypasses: [], activity: null }],
  gateways: [{ gatewayId: 'g'.repeat(32), name: 'A gateway', kind: 'local', publicKey: 'k'.repeat(43), revokedAt: null }],
  companionKeys: [{ keyId: 'c1', label: 'A companion', publicKey: 'p'.repeat(43), revokedAt: null }],
  map: { totals: { components: 1, confirmed: 1, proposed: 0, retired: 0 }, approvals: { read: 0, total: 0, current: 0, expired: 0, ended: 0, truncated: false } },
  aiToday: 1,
});

test('the shape of the setup answer: the fields it is meant to have, and no key, ID or text of a gateway, companion, lesson or person', () => {
  const answer = sampleStatus();
  assert.deepEqual(Object.keys(answer), ['code', 'readOnly', 'asOf', 'installed', 'notObserved', 'gateCoverage', 'moreProjects', 'settings', 'projects', 'gateways', 'companion', 'lessons', 'approvals']);
  assert.equal(answer.code, SETUP_CODES.OK);
  assert.deepEqual(Object.keys(answer.installed), ['checklist', 'lessonsConfirmed', 'componentsSeen', 'gateSeen']);
  assert.deepEqual(answer.installed.checklist.map((item) => item.step), ['component', 'gate', 'selfConfirmation', 'sampleData', 'lessonConfirmed', 'approved', 'expiryNotified']);
  for (const item of answer.installed.checklist) assert.ok([true, false, null].includes(item.done), `${item.step}: done is true, false or null (not observed)`);
  assert.deepEqual(Object.keys(answer.gateCoverage[0]), ['key', 'name', 'state', 'note', 'transitions', 'bypasses', 'activity']);
  assert.deepEqual(sorted(Object.values(COVERAGE_STATES)), ['BYPASSED', 'GATE_NOT_SEEN', 'GATE_SEEN', 'NOT_OBSERVED']);
  assert.deepEqual(Object.keys(answer.settings), [
    'selfConfirmation', 'whoMayApprove', 'lessonsApply', 'gateForSubtasks', 'overridesByProjectAdmins', 'defaultPrivacyLevel',
    'aiEnabled', 'rovoEnabled', 'mcpEnabled', 'aiDailyCap', 'aiRequestsToday', 'aiSettingsInvalid', 'bypassDetector',
    'forgeLlmEnabled', 'forgeLlmDailyCap', 'forgeLlmSettingsInvalid',
  ]);
  assert.deepEqual(Object.keys(answer.projects[0]), ['key', 'name', 'privacyLevel', 'followsDefault', 'aiAccessAdjusted']);
  assert.deepEqual(answer.gateways, { active: 1, revoked: 0, kinds: { local: 1, internal: 0 } });
  assert.deepEqual(answer.companion, { paired: true, activeKeys: 1 });
  assert.deepEqual(Object.keys(answer.lessons), ['confirmed', 'proposed', 'retired']);
  assert.deepEqual(Object.keys(answer.approvals), ['current', 'expired', 'ended', 'read', 'total', 'truncated', 'note']);
  const text = JSON.stringify(answer);
  for (const leak of ['g'.repeat(32), 'k'.repeat(43), 'p'.repeat(43), 'A gateway', 'A companion', 'c1']) assert.ok(!text.includes(leak), `the answer does not carry ${leak}`);
  assert.doesNotMatch(text, /accountId|stampHash|publicKey|fingerprint/);
  // What Lessonlock cannot know is said in the admin page's own words.
  assert.match(answer.notObserved, /^Jira does not let an app read which workflows carry the Lessonlock gate/);
  assert.match(read(APP, 'src', 'frontend', 'admin.jsx'), /<Text>\{COVERAGE_EXPLAINED\}<\/Text>/);
});

test('the refusal codes of the setup status: NOT_ADMIN alone carries nothing, the AI controls carry their text', () => {
  assert.deepEqual(sorted(Object.values(SETUP_CODES)), ['CAP', 'DISABLED', 'NOT_ADMIN', 'OK', 'SCHEMA_PENDING', 'SETTING_INVALID', 'UNAVAILABLE']);
  assert.deepEqual(NOT_ADMIN_ANSWER, { code: 'NOT_ADMIN' });
  assert.equal(JSON.stringify(NOT_ADMIN_ANSWER), '{"code":"NOT_ADMIN"}');
  assert.deepEqual(refusalAnswer({ allowed: false, reason: 'CAP', cap: 7 }), { code: 'CAP', message: refusalText({ reason: 'CAP', cap: 7 }) });
  assert.deepEqual(Object.keys(refusalAnswer({ allowed: false, reason: 'DISABLED', scope: 'all' })), ['code', 'message']);
  for (const answer of [SCHEMA_PENDING_ANSWER, UNAVAILABLE_ANSWER]) assert.deepEqual(Object.keys(answer), ['code', 'message']);
  // The README names the tool and its refusal for anyone who is not an administrator.
  assert.match(readme, /`get-lessonlock-setup-status`, a read-only view of what the admin page shows/);
  assert.match(readme, /gets `NOT_ADMIN` and nothing more/);
});

// --- 7. Mismatches found (todo) ----------------------------------------------

test('the route a gateway signs agrees with the kind the admin registered it as', { todo: 'DEFECT (low, a design gap): a gateway configured with route host-local but registered on the admin page as "Inside your organisation" (kind internal) verifies as valid, is decided on the internal row, and its calls and lessons are audited with the route it signed (host-local): the audit log then shows a declaration that contradicts the row that decided the request. The signature covers the route, but core/gateway.js checkAttestation compares it with nothing registered' }, async () => {
  const internal = { ...registered, kind: 'internal' };
  const proxy = createProxy({ ...gatewayConfig, route: 'host-local' });
  const call = JSON.parse(proxy.fromClient(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'get-lessonlock-status', arguments: { issueKey: 'PAY-48' } } })));
  const verdict = await verifyWith({ payload: call.params.arguments, tool: 'get-lessonlock-status', findGateway: async () => internal, recordNonce: async () => true });
  assert.notEqual(verdict.status === 'valid' && verdict.kind === 'internal' && call.params.arguments.route === 'host-local', true);
});
