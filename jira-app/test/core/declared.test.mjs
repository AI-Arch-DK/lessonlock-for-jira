import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import {
  declarationOf,
  declaredJson,
  describeDeclared,
  MAX_DECLARED_JSON,
  MAX_MODEL,
  parseDeclared,
  parseModel,
  parseRoute,
  routeClass,
  ROUTES,
  UNDECLARED_ROUTE,
} from '../../src/core/declared.js';
import { lessonsExport } from '../../src/core/export.js';

const char = (code) => String.fromCharCode(code);

test('declared: the five routes, and anything else is undeclared', () => {
  assert.deepEqual(ROUTES, ['vendor-api', 'openrouter', 'huggingface', 'org-internal', 'host-local']);
  assert.equal(parseRoute(' Host-Local '), 'host-local');
  assert.equal(parseRoute({ value: 'openrouter' }), 'openrouter');
  for (const other of [undefined, null, '', '  ', 'local', 'ollama', 'anthropic', 42, { value: 7 }, ['host-local']]) {
    assert.equal(parseRoute(other), UNDECLARED_ROUTE, JSON.stringify(other));
  }
});

test('declared: the route decides the class; undeclared counts as external', () => {
  assert.equal(routeClass('host-local'), 'local');
  assert.equal(routeClass('org-internal'), 'internal');
  for (const route of ['vendor-api', 'openrouter', 'huggingface', UNDECLARED_ROUTE, 'nonsense']) {
    assert.equal(routeClass(route), 'external', route);
  }
});

test('declared: the model name is trimmed, cut, and cleaned of hidden characters', () => {
  assert.equal(parseModel('  qwen2.5:7b-instruct  '), 'qwen2.5:7b-instruct');
  assert.equal(parseModel({ value: 'claude-opus-5-5' }), 'claude-opus-5-5');
  assert.equal(parseModel(`qwen${char(0x202e)}2.5${char(0x200b)}\n:7b${char(0)}`), 'qwen2.5:7b');
  assert.equal(parseModel('   '), null);
  assert.equal(parseModel(42), null);
  assert.equal(parseModel(undefined), null);
  assert.equal([...parseModel('m'.repeat(300))].length, MAX_MODEL);
  // A lone surrogate becomes the replacement character, never an escape.
  assert.equal(parseModel(`x${char(0xd800)}y`), `x${char(0xfffd)}y`);
});

test('declared: the stored JSON always fits the column, even fully escaped', () => {
  for (const model of ['"'.repeat(200), '\\'.repeat(200), `${char(0xd83d)}`.repeat(200), 'q'.repeat(200)]) {
    const text = declaredJson(declarationOf({ model, route: 'org-internal' }));
    assert.ok(text.length <= MAX_DECLARED_JSON, `${text.length} for ${JSON.stringify(model.slice(0, 5))}`);
    assert.deepEqual(parseDeclared(text)?.route, 'org-internal');
  }
  assert.deepEqual(parseDeclared(declaredJson({ model: 'qwen2.5:7b', route: 'host-local' })), { model: 'qwen2.5:7b', route: 'host-local' });
  assert.equal(parseDeclared('not json'), null);
  assert.equal(parseDeclared(null), null);
});

test('declared: the words the panel and the export use', () => {
  assert.equal(describeDeclared({ model: 'qwen2.5:7b', route: 'host-local' }), "qwen2.5:7b, on the user's machine (declared, not verified)");
  assert.equal(describeDeclared({ model: 'llama-3.1-70b', route: 'openrouter' }), 'llama-3.1-70b, through OpenRouter (declared, not verified)');
  assert.equal(describeDeclared({ model: null, route: 'org-internal' }), 'model not named, inside the organization (declared, not verified)');
  assert.equal(describeDeclared({ model: 'gpt-x', route: UNDECLARED_ROUTE }), 'gpt-x, route not declared (declared, not verified)');
  assert.equal(describeDeclared({ model: null, route: UNDECLARED_ROUTE }), 'model not declared');
  assert.equal(describeDeclared(null), 'model not declared');
});

test('declared: audit lines name what the MCP client declared; the Rovo agent and older entries say nothing', () => {
  const status = describeAudit({
    action: 'AI_ACCESS',
    actor: null,
    detail: { key: 'PAY-5', client: 'mcp', model: 'qwen2.5:7b', route: 'host-local', level: 'OPEN', decision: 'SENT', bytes: 900 },
  });
  assert.match(status.detail, /model qwen2\.5:7b, on the user's machine \(declared, not verified\)/);
  const bare = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-5', client: 'mcp', route: 'undeclared', decision: 'DENIED' } });
  assert.match(bare.detail, /model not declared/);
  const rovo = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-5', client: 'rovo', level: 'OPEN', decision: 'SENT' } });
  assert.doesNotMatch(rovo.detail, /model|declared/);
  const proposed = describeAudit({ action: 'LESSON_PROPOSED', actor: null, detail: { extractor: 'mcp', grounded: true, model: 'qwen2.5:7b', route: 'host-local' } });
  assert.match(proposed.detail, /found in the postmortem; model qwen2\.5:7b, on the user's machine/);
});

test('declared: v016 adds one nullable column after v015, and the gate path never reads it', () => {
  const schema = readFileSync(new URL('../../src/store/schema.js', import.meta.url), 'utf8');
  assert.match(schema, /const V016_LESSON_DECLARED = 'ALTER TABLE lessons ADD COLUMN IF NOT EXISTS source_declared VARCHAR\(255\) NULL';/);
  const names = [...schema.matchAll(/^ {2}'(v\d{3}_[a-z_]+)',$/gm)].map((match) => match[1]);
  assert.equal(names[names.indexOf('v015_lesson_grounded') + 1], 'v016_lesson_declared');
  assert.match(schema, /\.enqueue\('v016_lesson_declared', V016_LESSON_DECLARED\)/);
  const store = readFileSync(new URL('../../src/store/lessons.js', import.meta.url), 'utf8');
  assert.doesNotMatch(store.match(/const LESSON_COLUMNS = `([^`]*)`/)[1], /source_declared/);
  const gatePath = store.slice(store.indexOf('export const confirmedLessonsFor'), store.indexOf('export const setSourceProject'));
  assert.doesNotMatch(gatePath, /source_declared|declaredOf/);
  for (const file of ['../../src/service.js', '../../src/gate.js', '../../src/core/evaluate.js']) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /source_declared|declaredOf|declared/, file);
  }
});

test('declared: the lessons export carries the declaration, null for others', () => {
  const lessons = [
    { id: 'L1', state: 'PROPOSED', title: 'T1', statement: 'S1', extractor: 'mcp', source: { issueKey: 'PAY-4', field: 'mcp', excerpt: null }, components: [], checks: [] },
    { id: 'L2', state: 'CONFIRMED', title: 'T2', statement: 'S2', extractor: 'rules-v1', source: { issueKey: 'PAY-4', field: 'description', excerpt: 'S2' }, components: [], checks: [] },
  ];
  const data = lessonsExport(lessons, { declared: new Map([['L1', { model: 'qwen2.5:7b', route: 'host-local' }]]) });
  assert.deepEqual(data.lessons.map((lesson) => lesson.declared), [{ model: 'qwen2.5:7b', route: 'host-local' }, null]);
});

test('declared: a model name that looks like a secret or holds personal data is not kept', () => {
  const join = (...parts) => parts.join('');
  const secret = declarationOf({ model: join('AKIA', 'Q7RT2MXP4KZBW3NV'), route: 'host-local' });
  assert.deepEqual(secret, { model: null, route: 'host-local', withheld: 'secret' });
  // .corp is not a delegated top-level domain; example.com and the like are
  // reserved and would not count as personal data.
  const personal = declarationOf({ model: join('my-model-', 'ops@payments', '.corp'), route: 'openrouter' });
  assert.deepEqual(personal, { model: null, route: 'openrouter', withheld: 'personal' });
  assert.deepEqual(declarationOf({ model: 'qwen2.5:7b-instruct', route: 'host-local' }), { model: 'qwen2.5:7b-instruct', route: 'host-local', withheld: null });
  for (const name of ['llama-3.1-70b-instruct', 'claude-opus-5-5', 'gpt-oss:20b', 'mistral-small-3.2-24b']) {
    assert.equal(declarationOf({ model: name }).withheld, null, name);
  }
  const line = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-4', client: 'mcp', route: 'host-local', modelWithheld: 'secret', decision: 'SENT' } });
  assert.match(line.detail, /model name withheld: it looked like a secret, on the user's machine/);
  assert.doesNotMatch(line.detail, /AKIA/);
  const bare = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-4', client: 'mcp', route: 'undeclared', modelWithheld: 'personal', decision: 'SENT' } });
  assert.match(bare.detail, /model name withheld: it held personal data/);
});
