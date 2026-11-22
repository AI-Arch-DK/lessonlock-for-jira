import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  budgetStatus,
  CHARS_PER_TOKEN,
  costOf,
  estimateTokens,
  maxPriceOf,
  monthStart,
  parsePrice,
  priceFor,
  priceKey,
  pricesOf,
  summarizeAiCost,
} from '../../src/core/aicost.js';
import { describeAudit } from '../../src/core/audit.js';

test('tokens are characters divided by four, rounded up; nothing for no text', () => {
  assert.equal(CHARS_PER_TOKEN, 4);
  assert.deepEqual([0, 1, 4, 5, 4000].map(estimateTokens), [0, 1, 1, 2, 1000]);
  for (const odd of [undefined, null, -3, 2.5, '400']) assert.equal(estimateTokens(odd), 0, String(odd));
});

test('a price is dollars per 1M tokens from 0 to 10000, at most 4 decimals', () => {
  assert.equal(parsePrice('0.15'), 0.15);
  assert.equal(parsePrice(' 3 '), 3);
  assert.equal(parsePrice(0), 0);
  assert.equal(parsePrice('1.234567'), 1.2346);
  for (const bad of ['', 'free', '-1', '10001', NaN, Infinity, null, undefined, {}]) assert.equal(parsePrice(bad), null, String(bad));
});

test('the price table: cleaned names, matched without letter case, bad rows left out', () => {
  const table = pricesOf({
    'qwen2.5:7b': { model: 'qwen2.5:7b', input: 0, output: 0 },
    'gpt-x': { model: 'GPT-X', input: 2.5, output: 10 },
    broken: { model: 'broken', input: 'cheap', output: 1 },
  });
  assert.deepEqual(Object.keys(table).sort(), ['gpt-x', 'qwen2.5:7b']);
  assert.equal(priceKey('  GPT-X '), 'gpt-x');
  assert.deepEqual(pricesOf(null), {});
});

test('the price ladder: the declared model, else the highest price in the table, else none', () => {
  const table = pricesOf({ a: { model: 'small', input: 0.1, output: 3 }, b: { model: 'big', input: 5, output: 1 } });
  // The ceiling takes the highest input and the highest output each on its own.
  assert.deepEqual(maxPriceOf(table), { input: 5, output: 3 });
  assert.deepEqual(priceFor('Small', table), { basis: 'admin_price', input: 0.1, output: 3 });
  assert.deepEqual(priceFor('unknown-model', table), { basis: 'max_price', input: 5, output: 3 });
  assert.deepEqual(priceFor(null, table), { basis: 'max_price', input: 5, output: 3 });
  assert.deepEqual(priceFor('small', {}), { basis: 'unpriced', input: null, output: null });
  assert.equal(costOf({ tokensIn: 1_000_000, tokensOut: 500_000 }, { basis: 'admin_price', input: 0.1, output: 3 }), 1.6);
  assert.equal(costOf({ tokensIn: 10, tokensOut: 10 }, { basis: 'unpriced' }), null);
});

const NOW = new Date('2026-11-20T12:00:00.000Z');
const entry = (at, detail) => ({ at, detail });
const ENTRIES = [
  // Newest first, as store/audit.js returns them.
  entry('2026-11-20T10:00:00.000Z', { key: 'PAY-5', client: 'mcp', decision: 'SENT', bytes: 4000, model: 'small', route: 'host-local' }),
  entry('2026-11-19T10:00:00.000Z', { key: 'PAY-4', client: 'mcp', purpose: 'draft', decision: 'SENT', bytes: 800, received: 400, route: 'undeclared' }),
  entry('2026-11-18T10:00:00.000Z', { key: 'PAY-5', client: 'rovo', decision: 'SENT', bytes: 2000 }),
  entry('2026-11-17T10:00:00.000Z', { key: 'PAY-5', client: 'mcp', decision: 'DENIED', reason: 'CAP', bytes: 120, route: 'undeclared' }),
  // Last month: not counted.
  entry('2026-10-31T23:59:59.000Z', { key: 'PAY-5', client: 'mcp', decision: 'SENT', bytes: 9_999_999, model: 'small' }),
];

test('the month: MCP requests estimated and priced, refused ones only counted, Rovo only counted, last month left out', () => {
  const prices = { a: { model: 'small', input: 1, output: 2 }, b: { model: 'big', input: 10, output: 20 } };
  const cost = summarizeAiCost(ENTRIES, { prices, now: NOW });
  assert.equal(cost.month, '2026-11');
  assert.equal(cost.calls, 2);
  assert.equal(cost.refused, 1);
  assert.equal(cost.rovoCalls, 1);
  // 4000/4 + 800/4 tokens in; 400/4 out (the draft). The refusal adds nothing.
  assert.equal(cost.tokensIn, 1000 + 200);
  assert.equal(cost.tokensOut, 100);
  // small: 1000 × $1/1M; the draft without a model at the ceiling ($10 in, $20 out).
  const atMax = (200 * 10 + 100 * 20) / 1_000_000;
  assert.equal(cost.cost, Math.round((1000 * 1 / 1_000_000 + atMax) * 1e6) / 1e6);
  assert.equal(cost.costAtMax, Math.round(atMax * 1e6) / 1e6);
  assert.equal(cost.callsAtMax, 1);
  assert.deepEqual(cost.byModel.map((row) => [row.label, row.calls, row.costBasis]), [
    ['model not declared', 1, 'max_price'],
    ['small', 1, 'admin_price'],
  ]);
  assert.deepEqual(cost.latest.map((call) => [call.key, call.tokenBasis, call.costBasis]), [
    ['PAY-5', 'chars_estimate', 'admin_price'],
    ['PAY-4', 'chars_estimate', 'max_price'],
  ]);
});

test('without prices: tokens yes, dollars no', () => {
  const cost = summarizeAiCost(ENTRIES, { now: NOW });
  assert.equal(cost.priced, false);
  assert.equal(cost.cost, null);
  assert.equal(cost.costAtMax, null);
  assert.equal(cost.tokensIn, 1200);
  assert.ok(cost.byModel.every((row) => row.cost === null && row.costBasis === 'unpriced'));
  assert.equal(cost.budget, null);
  assert.equal(summarizeAiCost([], { now: NOW }).calls, 0);
});

test('the monthly budget warns from 80 % and says when it is passed; it never refuses', () => {
  assert.equal(budgetStatus(5, 0), null);
  assert.equal(budgetStatus(null, 10), null);
  assert.deepEqual(budgetStatus(5, 10), { budget: 10, share: 0.5, level: 'ok' });
  assert.deepEqual(budgetStatus(8, 10), { budget: 10, share: 0.8, level: 'warn' });
  assert.deepEqual(budgetStatus(12, 10), { budget: 10, share: 1.2, level: 'over' });
  const prices = { a: { model: 'small', input: 1000, output: 1000 } };
  assert.equal(summarizeAiCost(ENTRIES, { prices, budget: 1, now: NOW }).budget.level, 'over');
});

test('the month starts at 00:00 UTC on the first', () => {
  assert.equal(monthStart(new Date('2026-11-30T23:59:59.000Z')), '2026-11-01 00:00:00');
  assert.equal(monthStart(new Date('2026-12-01T00:00:00.000Z')), '2026-12-01 00:00:00');
});

test('audit lines: prices and the budget', () => {
  const line = (detail) => describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail }).detail;
  assert.equal(line({ setting: 'aiPrice', model: 'qwen2.5:7b', input: 0, output: 0 }), 'Price of qwen2.5:7b set to $0 input, $0 output per 1M tokens');
  assert.equal(line({ setting: 'aiPriceRemoved', model: 'qwen2.5:7b' }), 'Price of qwen2.5:7b removed');
  assert.equal(line({ setting: 'aiMonthlyBudget', value: 25 }), 'Monthly AI budget set to $25');
  assert.equal(line({ setting: 'aiMonthlyBudget', value: 0 }), 'Monthly AI budget removed');
});

test('the AI usage tab says when the month is cut and when the budget cannot be checked, never "NaN %"', async () => {
  const { readFileSync } = await import('node:fs');
  const { USAGE_ROW_LIMIT } = await import('../../src/core/aiusage.js');
  // The data the tab reads: a read that stopped at its row limit within the month, and a cost that is not a number.
  const month = new Date('2026-11-21T12:00:00Z');
  const entries = Array.from({ length: 3 }, (_, index) => ({ at: `2026-11-2${index}T10:00:00Z`, detail: { client: 'mcp', bytes: 400 } }));
  assert.equal(summarizeAiCost(entries, { now: month, truncated: true }).truncated, true);
  assert.equal(budgetStatus(Number.NaN, 5).level, 'unknown');
  assert.equal(budgetStatus(Number.NaN, 5).share, null);
  const admin = readFileSync(new URL('../../src/frontend/admin.jsx', import.meta.url), 'utf8');
  assert.match(admin, /\{cost\.truncated \? \(/);
  assert.match(admin, /This month is cut: only the latest \{USAGE_ROW_LIMIT\.toLocaleString\(\)\} AI requests were read/);
  assert.equal(USAGE_ROW_LIMIT, 2000);
  assert.match(admin, /budget\.level === 'unknown'[\s\S]{0,200}The cost could not be worked out, so the budget cannot be checked\./);
  // The percentage is shown only for a level that has one.
  assert.match(admin, /budget\.level === 'over' \|\| budget\.level === 'warn'\) \? \(/);
  assert.doesNotMatch(admin, /budget\.level !== 'ok' \?/);
});
