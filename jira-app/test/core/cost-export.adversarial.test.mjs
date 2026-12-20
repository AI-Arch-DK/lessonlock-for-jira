// Adversarial tests for the AI cost estimate, the AI usage counts, the two
// exports and the personal data job. A test marked `todo: 'DEFECT: ...'` fails
// on the current code on purpose: it states what the code or the README
// promises, so the suite stays green while the defect is open and the test
// turns into an ordinary pass when the defect is fixed.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  budgetStatus,
  costOf,
  estimateTokens,
  LATEST_CALLS,
  MAX_PRICE,
  monthStart,
  parsePrice,
  priceFor,
  pricesOf,
  summarizeAiCost,
} from '../../src/core/aicost.js';
import { summarizeAiUsage, usageSince, USAGE_DAYS } from '../../src/core/aiusage.js';
import {
  AUDIT_CSV_HEADER,
  auditCsv,
  csvCell,
  cut,
  EXPORT_DAYS,
  exportSince,
  lessonsExport,
  maskPersonal,
  parseExportRequest,
} from '../../src/core/export.js';
import { ACCOUNT_COLUMNS, BATCH, batches, CYCLE_MS, CYCLE_SLACK_MS, dueForReport, sortAnswers } from '../../src/core/personal.js';

const SRC = new URL('../../src/', import.meta.url);
const read = (relative) => readFileSync(new URL(relative, SRC), 'utf8');
const README = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');

const ACCOUNT = '5be24ad8b1653240376955d2';
const OTHER_ACCOUNT = '123456:8c6f1a2e-3b4d-4f5a-9c7e-0d1b2a3c4d5e';
const EMAIL = 'pat.example@example.invalid';
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-20T12:00:00.000Z');

// ---------------------------------------------------------------------------
// Cost estimate
// ---------------------------------------------------------------------------

const mcp = (model, bytes, extra = {}) => ({
  at: '2026-11-19T10:00:00.000Z',
  detail: { key: 'PAY-1', client: 'mcp', decision: 'SENT', bytes, ...(model === undefined ? {} : { model }), ...extra },
});
const PRICES = { a: { model: 'small', input: 1, output: 2 } };
const round6 = (value) => Math.round(value * 1e6) / 1e6;

test('tokens: a character count that is not a positive whole number counts as nothing, and a huge one stays finite', () => {
  for (const odd of [NaN, Infinity, -Infinity, -0, 0, -1, 0.5, 1.5, '12', null, undefined, {}, [], true]) {
    assert.equal(estimateTokens(odd), 0, String(odd));
  }
  assert.deepEqual([1, 3, 4, 5, 7, 8, 9].map(estimateTokens), [1, 1, 1, 2, 2, 2, 3]);
  assert.equal(estimateTokens(Number.MAX_SAFE_INTEGER), Math.ceil(Number.MAX_SAFE_INTEGER / 4));
  assert.ok(Number.isFinite(estimateTokens(1e300)));
});

test('a price takes only plain decimal numbers in range; the edges of the range are honoured', () => {
  assert.equal(parsePrice(String(MAX_PRICE)), MAX_PRICE);
  assert.equal(parsePrice('10000.00001'), null);
  assert.equal(parsePrice('9999.99999'), MAX_PRICE, 'rounding to four decimals happens before the ceiling is reached');
  assert.equal(parsePrice('-0.00001'), null);
  for (const bad of ['1,5', '1 000', '$3', '1.2.3', 'NaN', 'Infinity', '-Infinity', true, false, [], [1], new Date(0), 1n]) {
    assert.equal(parsePrice(bad), null, String(bad));
  }
  assert.equal(parsePrice('0.00004'), 0, 'a price below the fourth decimal becomes free, documented as "at most 4 decimals"');
});

test('a price field that is a hexadecimal or binary literal is refused, not read as a number', () => {
  assert.equal(parsePrice('0x10'), null);
  assert.equal(parsePrice('0b11'), null);
  assert.equal(parsePrice('0o7'), null);
});

test('the price ladder: a listed model beats the ceiling even when its price is zero; unknown, empty and non-string models take the ceiling', () => {
  const table = pricesOf({ free: { model: 'Local-7B', input: 0, output: 0 }, big: { model: 'big', input: 5, output: 7 } });
  assert.deepEqual(priceFor('local-7b', table), { basis: 'admin_price', input: 0, output: 0 });
  assert.deepEqual(priceFor('  LOCAL-7B ', table), { basis: 'admin_price', input: 0, output: 0 }, 'names are cleaned and compared without letter case');
  for (const unknown of ['', null, undefined, 'nope', 42, {}, ['big']]) {
    assert.equal(priceFor(unknown, table).basis, 'max_price', String(unknown));
  }
  assert.deepEqual(priceFor('x', pricesOf({ only: { model: 'only', input: 0, output: 0 } })), { basis: 'max_price', input: 0, output: 0 });
});

test('a model that is also a property name of every object is priced from the table or the ceiling, never to NaN', () => {
  for (const model of ['constructor', '__proto__']) {
    const cost = summarizeAiCost([mcp(model, 4000), mcp('small', 4000)], { prices: PRICES, now: NOW });
    assert.ok(Number.isFinite(cost.cost), `${model}: month cost is ${cost.cost}`);
    assert.ok(cost.latest.every((call) => Number.isFinite(call.cost)), `${model}: a request costs NaN`);
  }
});

test('a model that is a property name cannot switch the monthly budget warning off for the whole month', () => {
  const cost = summarizeAiCost([mcp('constructor', 4_000_000), mcp('small', 4000)], { prices: PRICES, budget: 0.0001, now: NOW });
  assert.notEqual(cost.budget?.level, 'ok', JSON.stringify(cost.budget));
});

test('a NaN or missing cost is never reported as inside the budget', () => {
  assert.notEqual(budgetStatus(NaN, 10)?.level, 'ok');
});

test('costOf treats missing token counts as zero rather than answering NaN', () => {
  assert.ok(Number.isFinite(costOf({}, { basis: 'admin_price', input: 1, output: 1 })));
});

test('an admin price for a model named like an object property is used', () => {
  const table = pricesOf({ constructor: { model: 'constructor', input: 3, output: 4 } });
  assert.deepEqual(priceFor('constructor', table), { basis: 'admin_price', input: 3, output: 4 });
  const cost = summarizeAiCost([mcp('constructor', 4_000_000)], { prices: { constructor: { model: 'constructor', input: 3, output: 4 } }, now: NOW });
  assert.equal(cost.cost, 3);
});

test('requests with no usable character count are counted as requests with zero tokens and cost zero, not NaN', () => {
  const entries = [
    mcp('small', undefined),
    mcp('small', null),
    mcp('small', -50),
    mcp('small', NaN),
    mcp('small', '4000'),
    mcp('small', 2.5),
    { at: '2026-11-19T10:00:00.000Z', detail: { client: 'mcp', model: 'small' } },
    { at: '2026-11-19T10:00:00.000Z', detail: { client: 'mcp', model: 'small', bytes: 100, received: -5 } },
    { at: '2026-11-19T10:00:00.000Z', detail: { client: 'mcp', model: 'small', bytes: 100, received: 'lots' } },
  ];
  const cost = summarizeAiCost(entries, { prices: PRICES, now: NOW });
  assert.equal(cost.calls, 9);
  assert.equal(cost.tokensIn, 50, 'only the two requests with a whole positive count add tokens (25 + 25)');
  assert.equal(cost.tokensOut, 0);
  assert.equal(cost.cost, round6(50 / 1e6));
  assert.ok(cost.latest.every((call) => Number.isFinite(call.cost)));
});

test('entries that are not usable are skipped without throwing', () => {
  const junk = [null, undefined, 7, 'x', {}, { at: 5 }, { at: null, detail: { client: 'mcp' } }, { at: '2026-11-19T10:00:00.000Z' }, { at: '2026-11-19T10:00:00.000Z', detail: null }, { at: '2026-11-19T10:00:00.000Z', detail: 'mcp' }, { at: '2026-11-19T10:00:00.000Z', detail: { client: 'other' } }];
  const cost = summarizeAiCost(junk, { prices: PRICES, now: NOW });
  assert.equal(cost.calls, 0);
  assert.equal(cost.rovoCalls, 0);
  assert.equal(cost.cost, 0);
  assert.equal(summarizeAiCost(null, { prices: PRICES, now: NOW }).calls, 0);
});

test('a refused MCP request is counted apart as refused, adds no tokens and is never priced', () => {
  // A refusal hands back only its text, no project data: no tokens in the estimate, no cost.
  const refused = { at: '2026-11-19T10:00:00.000Z', detail: { key: 'PAY-9', client: 'mcp', decision: 'DENIED', reason: 'CAP', bytes: 400 } };
  const cost = summarizeAiCost([refused, { ...refused, detail: { ...refused.detail, reason: 'DISABLED', model: 'small' } }, mcp('small', 4000)], { prices: PRICES, now: NOW });
  assert.equal(cost.refused, 2);
  assert.equal(cost.calls, 1);
  assert.equal(cost.tokensIn, 1000, 'only the request that was answered adds tokens');
  assert.equal(cost.callsAtMax, 0, 'the refusal without a model is not priced at the ceiling');
  assert.equal(cost.cost, round6(1000 * 1 / 1e6));
  assert.ok(cost.latest.every((call) => call.key !== 'PAY-9'));
  assert.ok(cost.byModel.every((row) => row.calls === 1));
  // A month of refusals only: nothing to price, and the budget is not touched.
  const onlyRefused = summarizeAiCost([refused, refused], { prices: PRICES, now: NOW, budget: 0.000001 });
  assert.deepEqual([onlyRefused.refused, onlyRefused.calls, onlyRefused.tokensIn, onlyRefused.cost], [2, 0, 0, 0]);
  assert.equal(onlyRefused.budget.level, 'ok');
  // A minimized answer (code and counts) did send something, and is priced.
  const minimized = summarizeAiCost([{ ...refused, detail: { ...refused.detail, decision: 'MINIMIZED' } }], { prices: PRICES, now: NOW });
  assert.deepEqual([minimized.refused, minimized.calls, minimized.tokensIn], [0, 1, 100]);
});

test('the README and the AI usage tab say that refused requests are counted apart and add no tokens and no cost', () => {
  const start = README.indexOf('The same tab estimates the **tokens and cost');
  assert.ok(start >= 0, 'the README paragraph moved; update this test');
  const paragraph = README.slice(start, README.indexOf('\n\n', start)).replace(/\s+/g, ' ');
  assert.match(paragraph, /is counted apart as refused and adds no tokens and no cost/);
  const admin = read('frontend/admin.jsx').replace(/\s+/g, ' ');
  assert.match(admin, /A request Lessonlock refused \(the daily limit, a switch or the project&apos;s AI access said no\) adds no tokens and no cost/);
  assert.match(admin, /\{cost\.refused \? ` Refused: \$\{cost\.refused\} more/);
});

test('the Rovo agent is counted but never priced and adds no tokens; an unknown client is ignored', () => {
  const entries = [
    { at: '2026-11-19T10:00:00.000Z', detail: { client: 'rovo', bytes: 9_999_999, model: 'small' } },
    { at: '2026-11-19T10:00:00.000Z', detail: { client: 'MCP', bytes: 4000 } },
    { at: '2026-11-19T10:00:00.000Z', detail: { client: 'mcp-signed', bytes: 4000 } },
  ];
  const cost = summarizeAiCost(entries, { prices: PRICES, now: NOW });
  assert.equal(cost.rovoCalls, 1);
  assert.equal(cost.calls, 0);
  assert.equal(cost.tokensIn, 0);
});

test('the estimate is labelled as characters divided by four and says it is a lower bound where the admin and the README read it', () => {
  const cost = summarizeAiCost([mcp('small', 4000)], { prices: PRICES, now: NOW });
  assert.equal(cost.tokenBasis, 'chars_estimate');
  assert.equal(cost.charsPerToken, 4);
  assert.ok(cost.latest.every((call) => call.tokenBasis === 'chars_estimate'));
  assert.match(README, /lower bound/);
  assert.match(read('frontend/admin.jsx'), /Estimate, lower bound/);
});

test('without prices every cost field is null, never zero, so an unpriced month cannot look free', () => {
  const cost = summarizeAiCost([mcp('small', 4000), mcp(undefined, 4000)], { now: NOW, budget: 5 });
  assert.equal(cost.priced, false);
  assert.equal(cost.cost, null);
  assert.equal(cost.costAtMax, null);
  assert.equal(cost.budget, null);
  assert.ok(cost.latest.every((call) => call.cost === null && call.costBasis === 'unpriced'));
  assert.ok(cost.byModel.every((row) => row.cost === null));
  assert.equal(cost.tokensIn, 2000);
});

test('with prices and no requests the month costs zero, not null, and a budget reads ok', () => {
  const cost = summarizeAiCost([], { prices: PRICES, budget: 5, now: NOW });
  assert.equal(cost.cost, 0);
  assert.equal(cost.costAtMax, 0);
  assert.deepEqual(cost.budget, { budget: 5, share: 0, level: 'ok' });
});

test('the month is the UTC month: the first and last milliseconds are on the right side', () => {
  const at = (iso) => ({ at: iso, detail: { client: 'mcp', bytes: 4, model: 'small' } });
  const entries = [at('2026-12-01T00:00:00.000Z'), at('2026-11-30T23:59:59.999Z'), at('2026-11-01T00:00:00.000Z'), at('2026-10-31T23:59:59.999Z')];
  assert.equal(summarizeAiCost(entries, { prices: PRICES, now: new Date('2026-11-30T23:59:59.999Z') }).calls, 2, 'December 1st 00:00:00.000 is not in November');
  assert.equal(summarizeAiCost(entries, { prices: PRICES, now: new Date('2026-12-01T00:00:00.000Z') }).calls, 1);
  assert.equal(summarizeAiCost(entries, { prices: PRICES, now: new Date('2026-11-01T00:00:00.000Z') }).calls, 2);
  assert.equal(summarizeAiCost(entries, { prices: PRICES, now: new Date('2026-10-31T23:59:59.999Z') }).calls, 1);
  assert.equal(summarizeAiCost([at('2026-12-31T23:59:59.999Z')], { prices: PRICES, now: new Date('2027-01-01T00:00:00.000Z') }).calls, 0, 'the year boundary');
});

test('an entry from the future of the same month is counted (there is no upper bound at now)', () => {
  const future = { at: '2026-11-28T10:00:00.000Z', detail: { client: 'mcp', bytes: 4000, model: 'small' } };
  assert.equal(summarizeAiCost([future], { prices: PRICES, now: NOW }).calls, 1);
});

test('the month start is the first of the month at 00:00:00 UTC, including January and a leap February', () => {
  assert.equal(monthStart(new Date('2027-01-31T23:59:59.999Z')), '2027-01-01 00:00:00');
  assert.equal(monthStart(new Date('2028-02-29T12:00:00.000Z')), '2028-02-01 00:00:00');
  assert.equal(monthStart(new Date('2026-12-31T23:59:59.999Z')), '2026-12-01 00:00:00');
});

test('the budget: unset, zero, negative, NaN and non-number budgets mean no budget', () => {
  for (const none of [0, -5, NaN, '10', null, undefined, {}, [10], true]) {
    assert.equal(budgetStatus(5, none), null, String(none));
  }
  assert.equal(budgetStatus(null, 10), null);
  assert.equal(budgetStatus(undefined, 10).level, 'unknown', 'a cost that is not a number is never inside the budget');
});

test('the budget levels at 79 %, exactly 80 %, 99 %, exactly 100 % and over', () => {
  assert.equal(budgetStatus(7.9, 10).level, 'ok');
  assert.equal(budgetStatus(8, 10).level, 'warn');
  assert.equal(budgetStatus(9.9, 10).level, 'warn');
  assert.equal(budgetStatus(10, 10).level, 'over');
  assert.equal(budgetStatus(10.01, 10).level, 'over');
  assert.equal(budgetStatus(0, 10).level, 'ok');
  assert.equal(budgetStatus(1e-9, 1e-9).level, 'over');
});

test('just under 80 % is still ok even though its rounded share reads 0.8', () => {
  // The level is decided on the exact share, the share shown is rounded to
  // three decimals: a 79.96 % month shows share 0.8 and level ok.
  assert.deepEqual(budgetStatus(7.996, 10), { budget: 10, share: 0.8, level: 'ok' });
});

test('just under 100 % warns, and its share is shown rounded up to 1', () => {
  // The admin page prints Math.round(share * 100) %, so 99.96 % reads "100 %"
  // under "Close to the monthly budget".
  assert.deepEqual(budgetStatus(9.996, 10), { budget: 10, share: 1, level: 'warn' });
});

test('a month that adds up to exactly 80 % of the budget in dollars warns, whatever order the requests come in', () => {
  // 400000 and 2800000 characters at $1 per 1M input tokens cost $0.1 and $0.7.
  for (const order of [[400_000, 2_800_000], [2_800_000, 400_000]]) {
    const cost = summarizeAiCost(order.map((bytes) => mcp('small', bytes)), { prices: PRICES, budget: 1, now: NOW });
    assert.equal(cost.cost, 0.8);
    assert.equal(cost.budget.level, 'warn', `order ${order}: ${JSON.stringify(cost.budget)}`);
  }
});

test('a month that spends exactly the budget reads over, whatever order the requests come in', () => {
  for (const order of [[400_000, 2_800_000], [2_800_000, 400_000]]) {
    const cost = summarizeAiCost(order.map((bytes) => mcp('small', bytes)), { prices: PRICES, budget: 0.8, now: NOW });
    assert.equal(cost.budget.level, 'over', `order ${order}: ${JSON.stringify(cost.budget)}`);
  }
});

test('the budget never refuses: the summary has no refusal field and the level is a plain label', () => {
  const cost = summarizeAiCost([mcp('small', 400_000_000)], { prices: PRICES, budget: 0.01, now: NOW });
  assert.equal(cost.budget.level, 'over');
  assert.deepEqual(Object.keys(cost.budget).sort(), ['budget', 'level', 'share']);
});

test('huge character counts keep every figure finite and the totals exact in the safe range', () => {
  const big = Number.MAX_SAFE_INTEGER;
  const cost = summarizeAiCost([mcp('small', big, { received: big })], { prices: { a: { model: 'small', input: MAX_PRICE, output: MAX_PRICE } }, budget: 1, now: NOW });
  assert.equal(cost.tokensIn, Math.ceil(big / 4));
  assert.ok(Number.isFinite(cost.cost) && cost.cost > 0);
  assert.equal(cost.budget.level, 'over');
  assert.ok(Number.isFinite(cost.budget.share));
});

test('the total is rounded once from exact sums, not summed from rounded requests', () => {
  // One token at $0.4 per 1M is $0.0000004: zero when rounded to six decimals,
  // but ten of them are $0.000004.
  const cost = summarizeAiCost(Array.from({ length: 10 }, () => mcp('tiny', 4)), { prices: { t: { model: 'tiny', input: 0.4, output: 0.4 } }, now: NOW });
  assert.equal(cost.tokensIn, 10);
  assert.equal(cost.cost, 0.000004);
  assert.ok(cost.latest.every((call) => call.cost === 0), 'a single request is shown rounded to zero');
  assert.equal(cost.byModel[0].cost, 0.000004);
});

test('the list of latest requests is cut at LATEST_CALLS, newest first, while the totals count them all', () => {
  const many = Array.from({ length: LATEST_CALLS + 5 }, (_, index) => mcp('small', 4, { key: `PAY-${index}` }));
  const cost = summarizeAiCost(many, { prices: PRICES, now: NOW });
  assert.equal(cost.calls, LATEST_CALLS + 5);
  assert.equal(cost.latest.length, LATEST_CALLS);
  assert.equal(cost.latest[0].key, 'PAY-0');
  assert.equal(cost.tokensIn, LATEST_CALLS + 5);
});

test('models differing only in letter case get their own rows but the same price', () => {
  const cost = summarizeAiCost([mcp('Small', 4_000_000), mcp('small', 4_000_000)], { prices: PRICES, now: NOW });
  assert.equal(cost.callsAtMax, 0);
  assert.deepEqual(cost.byModel.map((row) => [row.label, row.cost]).sort(), [['Small', 1], ['small', 1]]);
  assert.equal(cost.cost, 2);
});

test('a model name the admin never typed (control characters, line breaks) still finds its price', () => {
  const cost = summarizeAiCost([mcp('small​', 4_000_000)], { prices: PRICES, now: NOW });
  assert.equal(cost.callsAtMax, 0, 'the same cleaning as a declared model: hidden characters removed');
  assert.equal(cost.cost, 1);
});

test('byModel names a request without a model as "model not declared" and never as an empty label', () => {
  const cost = summarizeAiCost([mcp(undefined, 4), mcp('', 4), mcp(null, 4)], { prices: PRICES, now: NOW });
  assert.equal(cost.byModel.length, 1);
  assert.equal(cost.byModel[0].label, 'model not declared');
  assert.equal(cost.byModel[0].calls, 3);
});

// ---------------------------------------------------------------------------
// AI usage counts
// ---------------------------------------------------------------------------

const usageEntry = (at, detail) => ({ at, detail });

test('usage: the window is the last N UTC days with today as one of them; both edges are exact', () => {
  assert.equal(usageSince(new Date('2026-11-20T00:00:00.000Z')), '2026-10-22 00:00:00');
  assert.equal(usageSince(new Date('2026-11-20T23:59:59.999Z')), '2026-10-22 00:00:00');
  const entries = [
    usageEntry('2026-10-21T23:59:59.999Z', { client: 'mcp', decision: 'SENT', bytes: 1 }),
    usageEntry('2026-10-22T00:00:00.000Z', { client: 'mcp', decision: 'SENT', bytes: 10 }),
    usageEntry('2026-11-20T23:59:59.999Z', { client: 'mcp', decision: 'SENT', bytes: 100 }),
    usageEntry('2026-11-21T00:00:00.000Z', { client: 'mcp', decision: 'SENT', bytes: 1000 }),
  ];
  const usage = summarizeAiUsage(entries, { now: NOW });
  assert.equal(usage.days, USAGE_DAYS);
  assert.equal(usage.total.total, 2);
  assert.equal(usage.total.bytes, 110);
  assert.equal(usage.todayCount.total, 1);
  assert.equal(usage.since, '2026-10-22');
});

test('usage: a window of one day is today only, and a window of zero days is empty', () => {
  const entries = [usageEntry('2026-11-20T01:00:00.000Z', { client: 'mcp', decision: 'SENT', bytes: 5 }), usageEntry('2026-11-19T23:00:00.000Z', { client: 'mcp', decision: 'SENT', bytes: 5 })];
  assert.equal(summarizeAiUsage(entries, { now: NOW, days: 1 }).total.total, 1);
  assert.equal(summarizeAiUsage(entries, { now: NOW, days: 0 }).total.total, 0);
});

test('usage: characters that are not a positive whole number add nothing, and refusals are counted by their reason', () => {
  const entries = [
    usageEntry('2026-11-20T10:00:00.000Z', { key: 'PAY-1', client: 'mcp', decision: 'DENIED', reason: 'CAP', bytes: 100 }),
    usageEntry('2026-11-20T10:00:00.000Z', { key: 'PAY-1', client: 'mcp', decision: 'DENIED', reason: 'CAP', bytes: -100 }),
    usageEntry('2026-11-20T10:00:00.000Z', { key: 'PAY-2', client: 'mcp', decision: 'DENIED', bytes: NaN }),
    usageEntry('2026-11-20T10:00:00.000Z', { key: 'PAY-2', client: 'mcp', decision: 'DENIED', reason: '', bytes: '90' }),
    usageEntry('2026-11-20T10:00:00.000Z', { key: 'PAY-2', client: 'mcp', decision: 'DENIED', reason: 7 }),
  ];
  const usage = summarizeAiUsage(entries, { now: NOW });
  assert.equal(usage.total.bytes, 100);
  assert.equal(usage.total.denied, 5);
  assert.deepEqual(usage.denials, [{ reason: 'PRIVACY_LEVEL', total: 3 }, { reason: 'CAP', total: 2 }]);
});

test('usage: an entry whose decision is missing or unknown is in the total but in no decision column, so the columns can add up to less than the total', () => {
  const entries = [
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'mcp', bytes: 7 }),
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'mcp', decision: 'WHATEVER', bytes: 7 }),
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'mcp', decision: 'SENT', bytes: 7 }),
  ];
  const { total } = summarizeAiUsage(entries, { now: NOW });
  assert.equal(total.total, 3);
  assert.equal(total.sent + total.minimized + total.denied, 1);
});

test('usage: a signed gateway request is counted apart from external MCP clients, and a non-string client reads unknown', () => {
  const entries = [
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'mcp', attestation: 'valid', decision: 'SENT' }),
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'mcp', attestation: 'invalid:expired', decision: 'SENT' }),
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'mcp', decision: 'SENT' }),
    usageEntry('2026-11-20T10:00:00.000Z', { client: 7, decision: 'SENT' }),
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'rovo', attestation: 'valid', decision: 'SENT' }),
  ];
  const usage = summarizeAiUsage(entries, { now: NOW });
  assert.deepEqual(Object.fromEntries(usage.byClient.map((row) => [row.key, row.total])), { mcp: 2, 'mcp-signed': 1, unknown: 1, rovo: 1 });
});

test('usage: a project key is read only from a well-formed work item key; anything else is unknown', () => {
  const entries = ['PAY-5', 'pay-5', 'PAY-', 'PAY5', '../PAY-5', 'A_B1-22', null, 5, 'PAY-5\nOPS-1'].map((key) => usageEntry('2026-11-20T10:00:00.000Z', { key, client: 'mcp', decision: 'SENT' }));
  const usage = summarizeAiUsage(entries, { now: NOW });
  assert.deepEqual(Object.fromEntries(usage.byProject.map((row) => [row.key, row.total])), { unknown: 7, PAY: 1, A_B1: 1 });
});

test('usage: an entry from before the AI access table that says "internal" is kept apart from the row of the same name', () => {
  const entries = [
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'mcp', decision: 'SENT', widened: 'internal' }),
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'mcp', decision: 'SENT', widened: 'internal', row: 'internal' }),
    usageEntry('2026-11-20T10:00:00.000Z', { client: 'mcp', decision: 'SENT', widened: 7 }),
  ];
  const usage = summarizeAiUsage(entries, { now: NOW });
  assert.deepEqual(Object.fromEntries(usage.widened.map((row) => [row.kind, row.total])), { 'n2-internal': 1, internal: 1 });
});

test('usage: junk entries are skipped without throwing and `truncated` is passed through as a boolean', () => {
  const usage = summarizeAiUsage([null, 3, {}, { at: 5 }, { at: '2026-11-20T10:00:00.000Z' }, { at: '2026-11-20T10:00:00.000Z', detail: 'x' }], { now: NOW, truncated: 'yes' });
  assert.equal(usage.total.total, 2, 'the two entries with a time count; detail that is not an object reads as empty');
  assert.equal(usage.truncated, true);
  assert.equal(summarizeAiUsage(undefined, { now: NOW }).total.total, 0);
});

test('usage: every breakdown adds up to the total, whatever the entries look like (seeded random entries)', () => {
  let seed = 12345;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const entries = Array.from({ length: 400 }, () => usageEntry(
    new Date(NOW.getTime() - Math.floor(random() * 40 * DAY)).toISOString(),
    {
      key: pick(['PAY-1', 'OPS-2', 'x', null]),
      client: pick(['mcp', 'rovo', 'other', undefined]),
      purpose: pick(['status', 'draft', 'postmortem', undefined, 5]),
      decision: pick(['SENT', 'MINIMIZED', 'DENIED', 'ODD', undefined]),
      reason: pick(['CAP', 'DISABLED', undefined, '']),
      bytes: pick([0, 5, 99, -1, 2.5, 'x', undefined]),
      attestation: pick(['valid', undefined]),
    },
  ));
  const usage = summarizeAiUsage(entries, { now: NOW });
  const sum = (rows) => rows.reduce((total, row) => total + row.total, 0);
  const bytes = (rows) => rows.reduce((total, row) => total + row.bytes, 0);
  for (const name of ['byDay', 'byClient', 'byProject', 'byPurpose']) {
    assert.equal(sum(usage[name]), usage.total.total, name);
    assert.equal(bytes(usage[name]), usage.total.bytes, `${name} bytes`);
  }
  assert.equal(sum(usage.denials), usage.total.denied);
  assert.ok(usage.total.sent + usage.total.minimized + usage.total.denied <= usage.total.total);
  assert.ok(usage.todayCount.total <= usage.total.total);
  assert.deepEqual(usage.byDay.map((row) => row.key), usage.byDay.map((row) => row.key).sort().reverse(), 'newest day first');
});

test('the cost tab and the usage tab agree on the number of MCP requests when all of them are inside both windows', () => {
  const entries = [
    usageEntry('2026-11-19T10:00:00.000Z', { key: 'PAY-1', client: 'mcp', decision: 'SENT', bytes: 40 }),
    usageEntry('2026-11-18T10:00:00.000Z', { key: 'PAY-1', client: 'mcp', attestation: 'valid', decision: 'DENIED', reason: 'CAP', bytes: 40 }),
    usageEntry('2026-11-17T10:00:00.000Z', { key: 'PAY-1', client: 'rovo', decision: 'SENT', bytes: 40 }),
  ];
  const usage = summarizeAiUsage(entries, { now: NOW });
  const cost = summarizeAiCost(entries, { prices: PRICES, now: NOW });
  const mcpRows = usage.byClient.filter((row) => row.key.startsWith('mcp')).reduce((total, row) => total + row.total, 0);
  // Refused requests are counted apart on the cost tab, never dropped.
  assert.equal(cost.calls + cost.refused, mcpRows);
  assert.equal(cost.refused, usage.byClient.filter((row) => row.key.startsWith('mcp')).reduce((total, row) => total + row.denied, 0));
  assert.equal(cost.rovoCalls, usage.byClient.find((row) => row.key === 'rovo').total);
});

test('the cost of the month has no way to say that the entries it was given were cut at the row limit', () => {
  const cost = summarizeAiCost([mcp('small', 4000)], { prices: PRICES, now: NOW, truncated: true });
  assert.equal(cost.truncated, true);
});

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

// An RFC 4180 reader: quoted cells may hold commas, quotes, CR and LF.
const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; } else if (char === '"') quoted = false; else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; } else if (char === '\r' && text[index + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; index += 1; } else cell += char;
  }
  assert.equal(quoted, false, 'a quoted cell was never closed');
  assert.equal(cell, '', 'the text did not end with a line break');
  assert.deepEqual(row, []);
  return rows;
};

const NASTY = [
  'plain', 'a,b', 'say "hi"', '"', '""', 'line1\nline2', 'cr\rhere', 'crlf\r\nnext', ',', '\n', '\r\n', ' ', '', "it's",
  '=1+1', '+1', '-1', '@SUM(A1)', '\t=1', '\r=1', '=HYPERLINK("http://example.invalid","x")', '=cmd|\' /C calc\'!A0', '-2+3',
  'ünï ✓ 日本 😀', 'مرحبا', 'tab\there', '=', '+', '-', '@',
];
const FORMULA_START = /^[=+\-@\t\r]/;

test('a CSV cell never starts with a character a spreadsheet reads as a formula, for every nasty value', () => {
  for (const value of NASTY) {
    const cell = csvCell(value);
    const plain = cell.startsWith('"') ? cell.slice(1) : cell;
    assert.doesNotMatch(plain, FORMULA_START, JSON.stringify(value));
  }
});

test('the audit CSV round-trips every nasty value in every text column, with six cells in every row', () => {
  const entries = NASTY.map((value) => ({
    at: value,
    actor: ACCOUNT,
    action: value,
    issueId: null,
    detail: { key: value, components: [value, value] },
  }));
  const { text, rows } = auditCsv(entries);
  assert.equal(rows, NASTY.length);
  const parsed = parseCsv(text);
  assert.equal(parsed.length, NASTY.length + 1);
  assert.deepEqual(parsed[0], AUDIT_CSV_HEADER);
  const neutral = (value) => (FORMULA_START.test(value) ? `'${value}` : value);
  parsed.slice(1).forEach((cells, index) => {
    const value = NASTY[index];
    assert.equal(cells.length, 6, JSON.stringify(value));
    assert.equal(cells[0], neutral(value), 'time_utc');
    assert.equal(cells[3], neutral(value), 'event');
    assert.equal(cells[4], neutral(value), 'work_item');
    for (const cell of cells) assert.doesNotMatch(cell, FORMULA_START, JSON.stringify(value));
  });
  assert.ok(text.endsWith('\r\n'));
});

test('a component name that starts a formula is neutralised inside the details cell too', () => {
  const { text } = auditCsv([{ at: '2026-11-07T10:00:00.000Z', actor: ACCOUNT, action: 'LESSON_CONFIRMED', issueId: null, detail: { components: ['=cmd|calc!A0', 'ok'] } }]);
  const [, row] = parseCsv(text);
  assert.equal(row[5], "'=cmd|calc!A0, ok");
});

test('an empty log, a log of null fields and a log of unknown actions still give a rectangular CSV', () => {
  assert.equal(auditCsv([]).text, `${AUDIT_CSV_HEADER.join(',')}\r\n`);
  const { text, rows } = auditCsv([{ at: null, actor: null, action: 'NOT_A_REAL_ACTION', issueId: null, detail: null }, { action: undefined }]);
  assert.equal(rows, 2);
  assert.ok(parseCsv(text).every((cells) => cells.length === 6));
});

test('the audit CSV names no account for any known action, for any actor shape', () => {
  const block = read('core/audit.js').match(/const LABELS = Object\.freeze\(\{([\s\S]*?)\}\);/)[1];
  const actions = [...block.matchAll(/^\s+([A-Z_]+):/gm)].map((match) => match[1]);
  assert.ok(actions.length > 20, 'the list of audit actions was not found');
  const leaky = { accountId: ACCOUNT, actor: ACCOUNT, by: ACCOUNT, user: OTHER_ACCOUNT, reviewer: ACCOUNT, owner: { accountId: ACCOUNT } };
  const entries = actions.flatMap((action) => [ACCOUNT, OTHER_ACCOUNT, null, ''].map((actor) => ({ at: '2026-11-07T10:00:00.000Z', actor, action, issueId: null, detail: leaky })));
  const { text } = auditCsv(entries);
  assert.ok(!text.includes(ACCOUNT) && !text.includes(OTHER_ACCOUNT));
  const roles = new Set(parseCsv(text).slice(1).map((cells) => cells[1]));
  assert.ok([...roles].every((role) => ['a person', 'the app', 'the Bitbucket companion', 'an AI client', 'a former user'].includes(role)), [...roles].join(' | '));
});

test('a person is a person even when the actor is not an account-shaped string', () => {
  const { text } = auditCsv([{ at: 't', actor: 'x', action: 'LESSON_CONFIRMED', issueId: null, detail: {} }]);
  assert.equal(parseCsv(text)[1][1], 'a person');
});

test('texts people wrote do not carry an account ID or an e-mail address into the audit CSV', () => {
  const entries = [
    { at: '2026-11-07T10:00:00.000Z', actor: ACCOUNT, action: 'CHECK_ATTESTED', issueId: null, detail: { check: 'Migration sets lock_timeout', evidence: `reviewed with [~accountid:${ACCOUNT}] and ${EMAIL}` } },
    { at: '2026-11-07T10:00:00.000Z', actor: ACCOUNT, action: 'APPROVAL_SENT_BACK', issueId: null, detail: { reason: `ask ${OTHER_ACCOUNT}` } },
  ];
  const { text } = auditCsv(entries);
  const leaks = [ACCOUNT, OTHER_ACCOUNT, EMAIL].filter((secret) => text.includes(secret));
  assert.deepEqual(leaks, []);
});

test('an export request takes only the listed kinds and periods, in whatever form the page sends them', () => {
  assert.deepEqual(parseExportRequest({ kind: 'audit', days: '90' }), { kind: 'audit', days: 90 }, 'a number sent as text is read as a number');
  assert.deepEqual(parseExportRequest({ kind: 'audit', days: null }), { kind: 'audit', days: 30 });
  assert.deepEqual(parseExportRequest({ kind: 'audit', days: [7] }), { kind: 'audit', days: 7 }, 'the canonical number is returned, never the raw value');
  for (const days of [0, -7, 8, 7.5, 366, '7d', '', NaN, Infinity, true, {}, '0x1e']) {
    const result = parseExportRequest({ kind: 'audit', days });
    assert.ok(result === null || EXPORT_DAYS.includes(result.days), `${String(days)} -> ${JSON.stringify(result)}`);
  }
  for (const kind of ['AUDIT', 'audit ', ['audit'], 'toString', '__proto__', 'constructor', null, undefined, 7]) {
    assert.equal(parseExportRequest({ kind, days: 30 }), null, String(kind));
  }
  assert.equal(parseExportRequest(null), null);
  assert.equal(parseExportRequest('audit'), null);
});

test('the export period starts exactly whole days back, to the millisecond', () => {
  assert.equal(exportSince(new Date('2026-03-01T00:00:00.000Z'), 365).toISOString(), '2025-03-01T00:00:00.000Z');
  assert.equal(exportSince(new Date('2028-03-01T00:00:00.000Z'), 7).toISOString(), '2028-02-23T00:00:00.000Z');
});

test('a read of one row over the limit tells a cut, and an exact fit is not a cut', () => {
  assert.deepEqual(cut([], 2000), { rows: [], truncated: false });
  assert.equal(cut(Array.from({ length: 2000 }, (_, index) => index), 2000).truncated, false);
  const over = cut(Array.from({ length: 2001 }, (_, index) => index), 2000);
  assert.equal(over.truncated, true);
  assert.equal(over.rows.length, 2000);
  assert.equal(over.rows.at(-1), 1999, 'the extra row is the one dropped');
});

// ---------------------------------------------------------------------------
// JSON export
// ---------------------------------------------------------------------------

const lesson = (overrides = {}) => ({
  id: 'L1',
  state: 'CONFIRMED',
  title: 'Set lock_timeout',
  statement: 'Every migration sets lock_timeout.',
  rationale: null,
  source: { issueId: '10002', issueKey: 'PAY-2', field: 'description', excerpt: 'Every migration sets "lock_timeout".\nSecond line, with é and 日本.' },
  extractor: 'rules-v1',
  components: ['payments-db'],
  checks: [{ id: 'C1', kind: 'ATTESTATION', title: 'Migration sets lock_timeout', rule: null }],
  proposedBy: ACCOUNT, proposedAt: '2026-11-06T14:00:00.000Z',
  confirmedBy: OTHER_ACCOUNT, confirmedAt: '2026-11-06T14:05:00.000Z',
  rejectedBy: null, rejectedAt: null, retiredBy: null, retiredAt: null,
  createdBy: ACCOUNT, owner: ACCOUNT,
  ...overrides,
});

const LESSON_KEYS = ['id', 'state', 'title', 'statement', 'rationale', 'components', 'checks', 'source', 'grounded', 'groundingStatus', 'declared', 'furtherIncidents', 'replaces', 'replacedBy', 'proposed', 'confirmed', 'rejected', 'retired'];
const TOP_KEYS = ['format', 'formatVersion', 'exportedAt', 'lessonCount', 'truncated', 'limit', 'knowledgeVersions', 'lessons'];

test('the lessons JSON has the same keys in the same order for every state, and is valid JSON', () => {
  const states = ['PROPOSED', 'CONFIRMED', 'REJECTED', 'RETIRED'].map((state, index) => lesson({ id: `L${index}`, state }));
  const data = lessonsExport(states, { exportedAt: '2026-11-20T00:00:00.000Z' });
  assert.deepEqual(Object.keys(data), TOP_KEYS);
  for (const exported of data.lessons) assert.deepEqual(Object.keys(exported), LESSON_KEYS);
  const reparsed = JSON.parse(JSON.stringify(data, null, 2));
  assert.deepEqual(reparsed, JSON.parse(JSON.stringify(data)));
  assert.equal(reparsed.lessonCount, 4);
  assert.deepEqual(reparsed.lessons.map((entry) => entry.state), ['PROPOSED', 'CONFIRMED', 'REJECTED', 'RETIRED']);
});

test('an empty lessons export is valid JSON with a count of zero', () => {
  const data = lessonsExport([]);
  assert.equal(data.lessonCount, 0);
  assert.deepEqual(data.lessons, []);
  assert.equal(data.exportedAt, null);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(data)));
});

test('retired, rejected and replaced lessons stay in the export and say so, with who is only a role', () => {
  const retired = lesson({ id: 'L1', state: 'RETIRED', retiredBy: ACCOUNT, retiredAt: '2026-11-07T09:00:00.000Z' });
  const rejected = lesson({ id: 'L2', state: 'REJECTED', rejectedBy: null, rejectedAt: '2026-11-07T10:00:00.000Z', confirmedAt: null, confirmedBy: null });
  const successor = lesson({ id: 'L3', state: 'CONFIRMED' });
  const data = lessonsExport([retired, rejected, successor], {
    links: new Map([['L1', { predecessor: null, successor: { id: 'L3' } }], ['L3', { predecessor: { id: 'L1' }, successor: null }]]),
  });
  const [one, two, three] = data.lessons;
  assert.equal(one.state, 'RETIRED');
  assert.deepEqual(one.retired, { at: '2026-11-07T09:00:00.000Z', by: 'a person' });
  assert.equal(one.replacedBy, 'L3');
  assert.equal(three.replaces, 'L1');
  assert.deepEqual(two.rejected, { at: '2026-11-07T10:00:00.000Z', by: 'a former user' });
  assert.equal(two.confirmed, null);
  assert.equal(one.replaces, null);
});

test('the lessons JSON never holds an account ID, even when the source rows and side tables carry them', () => {
  const data = lessonsExport([lesson({ retiredBy: ACCOUNT, retiredAt: '2026-11-07T00:00:00.000Z', rejectedBy: OTHER_ACCOUNT, rejectedAt: '2026-11-07T00:00:00.000Z' })], {
    sources: new Map([['L1', [{ issueKey: 'PAY-5', excerpt: 'again', addedAt: '2026-11-07T08:00:00.000Z', addedBy: ACCOUNT, accountId: OTHER_ACCOUNT }]]]),
    declared: new Map([['L1', { model: 'qwen', route: 'host-local' }]]),
  });
  const text = JSON.stringify(data);
  assert.ok(!text.includes(ACCOUNT) && !text.includes(OTHER_ACCOUNT));
  assert.deepEqual(Object.keys(data.lessons[0].furtherIncidents[0]), ['workItem', 'excerpt', 'addedAt']);
});

test('provenance survives: the verbatim quote, further incidents and the extractor round-trip through JSON', () => {
  const quote = 'Every migration sets "lock_timeout".\nSecond line, with é and 日本 and   and 😀.';
  const data = lessonsExport([lesson({ source: { issueKey: 'PAY-2', field: 'description', excerpt: quote } })], {
    sources: new Map([['L1', [{ issueKey: null, excerpt: quote, addedAt: 't' }]]]),
  });
  const reparsed = JSON.parse(JSON.stringify(data, null, 2));
  assert.equal(reparsed.lessons[0].source.excerpt, quote);
  assert.equal(reparsed.lessons[0].source.extractor, 'rules-v1');
  assert.equal(reparsed.lessons[0].furtherIncidents[0].excerpt, quote);
  assert.equal(reparsed.lessons[0].furtherIncidents[0].workItem, null);
});

test('missing optional parts of a lesson become explicit nulls and empty lists, not absent keys', () => {
  const data = lessonsExport([{ id: 'L9', state: 'PROPOSED', title: 't', statement: 's', extractor: 'manual' }]);
  const exported = JSON.parse(JSON.stringify(data)).lessons[0];
  assert.deepEqual(Object.keys(exported), LESSON_KEYS);
  assert.deepEqual([exported.rationale, exported.grounded, exported.groundingStatus, exported.declared, exported.replaces, exported.replacedBy, exported.proposed, exported.confirmed], [null, null, null, null, null, null, null, null]);
  assert.deepEqual([exported.components, exported.checks, exported.furtherIncidents], [[], [], []]);
  assert.deepEqual(exported.source, { workItem: null, field: null, excerpt: null, extractor: 'manual', page: null });
});

test('grounding is reported as true, false or null for every status the store can hold', () => {
  const statuses = { found: [true, 'found'], 'not-found': [false, 'not-found'], 'not-checked': [null, 'not-checked'] };
  for (const [status, [grounded, groundingStatus]] of Object.entries(statuses)) {
    const [exported] = lessonsExport([lesson()], { grounding: new Map([['L1', status]]) }).lessons;
    assert.equal(exported.grounded, grounded, status);
    assert.equal(exported.groundingStatus, groundingStatus, status);
  }
});

test('a Confluence page is named by ID, type and space; a personal space has no key and the link does not carry one', () => {
  const pages = new Map([['L1', { contentId: '123', contentType: 'page', spaceKey: null, personal: true }]]);
  const [exported] = lessonsExport([lesson({ extractor: 'confluence' })], { pages, siteUrl: 'https://example.atlassian.net' }).lessons;
  assert.deepEqual(exported.source.page, { contentId: '123', contentType: 'page', spaceKey: null, personalSpace: true, url: 'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=123' });
  const [plain] = lessonsExport([lesson()], { pages: new Map([['L1', { contentId: '5', contentType: 'blogpost', spaceKey: 'ENG' }]]), siteUrl: 'http://example.invalid' }).lessons;
  assert.equal(plain.source.page.url, null, 'only an https site gets a link');
  assert.equal(plain.source.page.personalSpace, false);
});

test('the export of a page in a personal space never prints the space key, even if the page object carries one', () => {
  const pages = new Map([['L1', { contentId: '123', contentType: 'page', spaceKey: `~${ACCOUNT}`, personal: true }]]);
  const text = JSON.stringify(lessonsExport([lesson({ extractor: 'confluence' })], { pages }));
  assert.ok(!text.includes(ACCOUNT));
});

test('texts people wrote do not carry an account ID or an e-mail address into the lessons JSON', () => {
  const data = lessonsExport([lesson({ statement: `Ask ${ACCOUNT} first`, rationale: `Mail ${EMAIL}`, source: { issueKey: 'PAY-2', field: 'description', excerpt: `see [~accountid:${OTHER_ACCOUNT}]` } })]);
  const text = JSON.stringify(data);
  const leaks = [ACCOUNT, OTHER_ACCOUNT, EMAIL].filter((secret) => text.includes(secret));
  assert.deepEqual(leaks, []);
});

test('the lessons export says when it is cut and with what limit, and the count is the lessons actually listed', () => {
  const data = lessonsExport([lesson(), lesson({ id: 'L2' })], { truncated: true, limit: 2 });
  assert.equal(data.truncated, true);
  assert.equal(data.limit, 2);
  assert.equal(data.lessonCount, data.lessons.length);
});

// ---------------------------------------------------------------------------
// Personal data: the account columns against the schema
// ---------------------------------------------------------------------------

const SCHEMA = read('store/schema.js');
const TABLES = new Map([...SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\)`/g)].map((match) => [match[1], match[2]]));

test('every column the job erases exists in its table, together with the time column that dates it', () => {
  for (const { table, column, at } of ACCOUNT_COLUMNS) {
    const body = TABLES.get(table);
    assert.ok(body, `${table} is not created by the schema`);
    assert.match(body, new RegExp(`^\\s+${column} VARCHAR\\(128\\) NULL`, 'm'), `${table}.${column}`);
    assert.match(body, new RegExp(`^\\s+${at} TIMESTAMP`, 'm'), `${table}.${at}`);
  }
});

test('no column that looks like it holds a person is missing from the erase list, whatever its type', () => {
  const listed = new Set(ACCOUNT_COLUMNS.map(({ table, column }) => `${table}.${column}`));
  const suspicious = [];
  for (const [table, body] of TABLES) {
    if (table === 'spike_attestations' || table === 'personal_data_reports') continue;
    for (const [, column] of body.matchAll(/^\s+(\w+) [A-Z]+/gm)) {
      if (/(^|_)(by|actor|reviewer|account|user|owner|author|assignee|reporter|email|mention)(_|$)/i.test(column) && !listed.has(`${table}.${column}`)) suspicious.push(`${table}.${column}`);
    }
  }
  assert.deepEqual(suspicious, []);
});

test('a column that holds an account ID cannot be added by a later ALTER TABLE without the erase list noticing', () => {
  const alters = [...SCHEMA.matchAll(/ALTER TABLE (\w+) ADD COLUMN (?:IF NOT EXISTS )?(\w+) ([A-Z]+(?:\(\d+\))?)/g)];
  assert.ok(alters.length > 0);
  const listed = new Set(ACCOUNT_COLUMNS.map(({ table, column }) => `${table}.${column}`));
  for (const [, table, column, type] of alters) {
    assert.ok(!(type === 'VARCHAR(128)') || listed.has(`${table}.${column}`), `${table}.${column} is VARCHAR(128) and not erased`);
  }
});

test('the erase list is frozen, free of duplicates and holds no column twice', () => {
  assert.ok(Object.isFrozen(ACCOUNT_COLUMNS));
  const names = ACCOUNT_COLUMNS.map(({ table, column }) => `${table}.${column}`);
  assert.equal(new Set(names).size, names.length);
});

// ---------------------------------------------------------------------------
// Personal data: the pure rules
// ---------------------------------------------------------------------------

const iso = (time) => new Date(time).toISOString();

test('the cycle is seven days and the batch is 90, the numbers the README and Atlassian name', () => {
  assert.equal(CYCLE_MS, 7 * DAY);
  assert.equal(BATCH, 90);
  assert.deepEqual(batches(Array.from({ length: 90 }, (_, index) => index)).map((batch) => batch.length), [90]);
  assert.deepEqual(batches(Array.from({ length: 91 }, (_, index) => index)).map((batch) => batch.length), [90, 1]);
});

test('an account is due exactly when a full cycle has passed, to the millisecond, and a report from the future is never due', () => {
  const now = Date.parse('2026-11-20T12:00:00.000Z');
  const accounts = [{ accountId: 'a1', firstAt: iso(now - 30 * DAY) }];
  const due = (reportedAt) => dueForReport({ accounts, reports: [{ accountId: 'a1', reportedAt, refreshedAt: null }], now }).length;
  assert.equal(due(iso(now - CYCLE_MS)), 1);
  assert.equal(due(iso(now - CYCLE_MS + 1)), 0);
  assert.equal(due(iso(now + DAY)), 0, 'a clock that ran ahead only delays the next report');
  assert.equal(due('not a time'), 1, 'a report time nobody can read counts as never reported');
  assert.equal(due(null), 1);
  assert.equal(due(undefined), 1);
});

test('the age sent for an account is the last "updated" answer, else the oldest time, else now; a bad time never throws', () => {
  const now = Date.parse('2026-11-20T12:00:00.000Z');
  const send = (account, report) => dueForReport({ accounts: [{ accountId: 'a1', ...account }], reports: report ? [{ accountId: 'a1', reportedAt: null, ...report }] : [], now })[0].updatedAt;
  assert.equal(send({ firstAt: '2026-01-01T00:00:00.000Z' }, { refreshedAt: '2026-06-01T00:00:00.000Z' }), '2026-06-01T00:00:00.000Z');
  assert.equal(send({ firstAt: '2026-01-01T00:00:00.000Z' }), '2026-01-01T00:00:00.000Z');
  assert.equal(send({ firstAt: 'garbage' }), iso(now));
  assert.equal(send({ firstAt: '+275761-01-01T00:00:00.000Z' }), iso(now));
  assert.equal(send({ firstAt: '2026-01-01T00:00:00.000Z' }, { refreshedAt: 'garbage' }), '2026-01-01T00:00:00.000Z');
});

test('the account "unknown", empty and non-string IDs are never reported, whatever they look like', () => {
  const now = Date.now();
  const accounts = ['unknown', '', null, undefined, 0, 7, {}, [], 'a1'].map((accountId) => ({ accountId, firstAt: null }));
  assert.deepEqual(dueForReport({ accounts, reports: [], now }).map((entry) => entry.accountId), ['a1']);
  assert.deepEqual(dueForReport({ accounts: null, reports: null, now }), []);
  assert.deepEqual(dueForReport({ now }), []);
});

test('answers about accounts that were not in the batch are ignored, and an unknown status keeps the account', () => {
  const batch = [{ accountId: 'a1' }, { accountId: 'a2' }];
  const result = sortAnswers([{ accountId: 'a1', status: 'deleted' }, null, 3, { accountId: 'zz', status: 'closed' }, { accountId: 'a2', status: 'CLOSED' }], batch);
  assert.deepEqual(result, { closed: [], updated: [], kept: ['a1', 'a2'] });
  assert.deepEqual(sortAnswers(undefined, batch).kept, ['a1', 'a2']);
});

// ---------------------------------------------------------------------------
// Personal data: the real job and the real store code, on a fake database
// ---------------------------------------------------------------------------

// src/personal.js, src/store/personal.js and src/store/sql.js import without
// file extensions (Forge bundles them), which Node cannot load. Copies with the
// specifiers pointed at stubs are written to a temporary folder; the code under
// test is the real code. Any import a file gains later is refused, so a new
// dependency cannot slip past the stubs.
const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  '@forge/api': stub('export const privacy = { reportPersonalData: (batch) => globalThis.__lladv.report(batch) };'),
  '@forge/sql': stub('export const sql = { prepare: (text) => { const make = (params) => ({ bindParams: (...more) => make(more), execute: async () => ({ rows: await globalThis.__lladv.run(text, params) }) }); return make([]); } };'),
  './lifecycle': stub('export const ensureSchema = async () => globalThis.__lladv.schemaReady();'),
  './log': stub('export const logEvent = (name, data) => globalThis.__lladv.logs.push({ kind: "event", name, data }); export const logError = (name, data) => globalThis.__lladv.logs.push({ kind: "error", name, data });'),
};
const realUrl = (relative) => new URL(relative, SRC).href;

let loaded = null;
const folder = mkdtempSync(join(tmpdir(), 'lladv-'));
after(() => rmSync(folder, { recursive: true, force: true }));

const copyWithStubs = (relative, target, map) => {
  const text = read(relative).replace(/from '([^']+)'/g, (whole, specifier) => {
    const url = map[specifier] ?? STUBS[specifier];
    assert.ok(url, `${relative} imports ${specifier}, which this test does not know how to stub`);
    return `from '${url}'`;
  });
  const file = join(folder, target);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
  return pathToFileURL(file).href;
};

const load = async () => {
  if (loaded) return loaded;
  const sqlUrl = copyWithStubs('store/sql.js', 'store/sql.mjs', {});
  const storeUrl = copyWithStubs('store/personal.js', 'store/personal.mjs', { '../core/personal.js': realUrl('core/personal.js'), './sql': sqlUrl });
  // The daily job also removes the gate's old runs by work item (store/sightings.js pruneRuns).
  const sightingsUrl = copyWithStubs('store/sightings.js', 'store/sightings.mjs', { '../core/bypass.js': realUrl('core/bypass.js'), '../log': STUBS['./log'], './sql': sqlUrl });
  const jobUrl = copyWithStubs('personal.js', 'personal.mjs', { './core/personal.js': realUrl('core/personal.js'), './store/personal': storeUrl, './store/sightings': sightingsUrl });
  loaded = { job: await import(jobUrl), store: await import(storeUrl) };
  return loaded;
};

// A tiny database that understands exactly the statements the job sends and
// refuses anything else, so a changed statement fails loudly.
const makeWorld = () => {
  const refs = new Map(); // account → Map('table.column' → ISO time)
  const reports = new Map(); // account → { reportedAt, refreshedAt }
  const statements = [];
  const world = { refs, reports, statements, failWhen: null, logs: [], reportCalls: [], schemaOk: true, answer: () => [], afterReport: null, pruned: 0 };
  const stamp = () => new Date(Date.now()).toISOString();
  world.hold = (accountId, table, column, at = '2026-11-01T08:00:00.000Z') => {
    if (!refs.has(accountId)) refs.set(accountId, new Map());
    refs.get(accountId).set(`${table}.${column}`, at);
  };
  world.run = async (rawText, params) => {
    const text = rawText.replace(/\s+/g, ' ').trim();
    statements.push({ text, params });
    if (world.failWhen?.(text, params)) throw new Error('simulated database failure');
    let match;
    if (text.startsWith('SELECT account_id, MIN(got_at) AS first_at FROM (')) {
      const scanned = new Set([...text.matchAll(/SELECT (\w+) AS account_id, \w+ AS got_at FROM (\w+) WHERE \1 IS NOT NULL/g)].map((part) => `${part[2]}.${part[1]}`));
      assert.ok(text.endsWith(') AS ids GROUP BY account_id'), text);
      const rows = [];
      for (const [accountId, held] of refs) {
        const times = [...held].filter(([key]) => scanned.has(key)).map(([, at]) => at).sort();
        if (times.length) rows.push({ account_id: accountId, first_at: times[0] });
      }
      return rows;
    }
    if (text === 'SELECT account_id, reported_at, refreshed_at FROM personal_data_reports') {
      return [...reports].map(([accountId, row]) => ({ account_id: accountId, reported_at: row.reportedAt, refreshed_at: row.refreshedAt }));
    }
    if ((match = /^INSERT INTO personal_data_reports \(account_id, reported_at\) VALUES (\(\?, NOW\(\)\)(?:, \(\?, NOW\(\)\))*) ON DUPLICATE KEY UPDATE reported_at = NOW\(\)$/.exec(text))) {
      assert.equal(params.length, match[1].split('), (').length);
      for (const accountId of params) reports.set(accountId, { reportedAt: stamp(), refreshedAt: reports.get(accountId)?.refreshedAt ?? null });
      return [];
    }
    if ((match = /^UPDATE personal_data_reports SET refreshed_at = NOW\(\) WHERE account_id IN \(([?, ]+)\)$/.exec(text))) {
      assert.equal(params.length, match[1].split(',').length);
      for (const accountId of params) if (reports.has(accountId)) reports.get(accountId).refreshedAt = stamp();
      return [];
    }
    if ((match = /^UPDATE (\w+) SET (\w+) = NULL WHERE \2 = \?$/.exec(text))) {
      refs.get(params[0])?.delete(`${match[1]}.${match[2]}`);
      return [];
    }
    if (text === 'DELETE FROM personal_data_reports WHERE account_id = ?') {
      reports.delete(params[0]);
      return [];
    }
    if (text === 'DELETE FROM gate_runs WHERE ran_at < NOW() - INTERVAL 24 HOUR') {
      assert.deepEqual(params, []);
      world.pruned += 1;
      return [];
    }
    throw new Error(`the fake database does not know: ${text}`);
  };
  globalThis.__lladv = {
    run: world.run,
    logs: world.logs,
    schemaReady: async () => world.schemaOk,
    report: async (batch) => {
      world.reportCalls.push({ at: Date.now(), accounts: batch.map((account) => account.accountId), batch });
      if (world.afterReport) world.afterReport();
      const answer = world.answer(batch);
      if (answer instanceof Error || answer?.status) throw answer;
      return answer;
    },
  };
  return world;
};

const T0 = Date.parse('2026-11-01T12:00:00.000Z');
const withClock = async (fn) => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    return await fn();
  } finally {
    mock.timers.reset();
  }
};

test('the account query reads every erasable column, once, and groups by account so an ID in several tables comes back once', async () => {
  const { store } = await load();
  const world = makeWorld();
  world.hold('a1', 'lessons', 'proposed_by', '2026-11-05T00:00:00.000Z');
  world.hold('a1', 'audit_log', 'actor', '2026-11-02T00:00:00.000Z');
  world.hold('a1', 'settings', 'updated_by', '2026-11-03T00:00:00.000Z');
  const accounts = await store.accountsInUse();
  assert.deepEqual(accounts, [{ accountId: 'a1', firstAt: '2026-11-02T00:00:00.000Z' }]);
  const query = world.statements[0].text;
  for (const { table, column, at } of ACCOUNT_COLUMNS) {
    assert.ok(query.includes(`SELECT ${column} AS account_id, ${at} AS got_at FROM ${table} WHERE ${column} IS NOT NULL`), `${table}.${column} is not read`);
  }
});

test('erasing a closed account nulls every column on the list and deletes its report row last', async () => {
  const { store } = await load();
  const world = makeWorld();
  for (const { table, column } of ACCOUNT_COLUMNS) world.hold('closed1', table, column);
  world.hold('kept1', 'lessons', 'proposed_by');
  world.reports.set('closed1', { reportedAt: '2026-10-01T00:00:00.000Z', refreshedAt: null });
  await store.eraseAccount('closed1');
  assert.equal(world.refs.get('closed1').size, 0);
  assert.equal(world.refs.get('kept1').size, 1, 'another account is untouched');
  assert.equal(world.reports.has('closed1'), false);
  assert.match(world.statements.at(-1).text, /^DELETE FROM personal_data_reports/);
  assert.equal(world.statements.length, ACCOUNT_COLUMNS.length + 1);
});

test('an erase that fails halfway leaves the report row, so the account is due again and the next run finishes the erase', async () => {
  const { store } = await load();
  const world = makeWorld();
  for (const { table, column } of ACCOUNT_COLUMNS) world.hold('closed1', table, column);
  world.reports.set('closed1', { reportedAt: '2026-10-01T00:00:00.000Z', refreshedAt: null });
  let seen = 0;
  world.failWhen = (text) => text.startsWith('UPDATE') && (seen += 1) === 5;
  await assert.rejects(store.eraseAccount('closed1'), /simulated database failure/);
  assert.equal(world.reports.has('closed1'), true, 'the report row is the record that the account still needs work');
  assert.ok(world.refs.get('closed1').size > 0 && world.refs.get('closed1').size < ACCOUNT_COLUMNS.length);
  world.failWhen = null;
  await store.eraseAccount('closed1');
  assert.equal(world.refs.get('closed1').size, 0);
});

test('the daily job reports a new account at once and never twice inside a cycle, however many tables hold it', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    for (const [table, column] of [['lessons', 'proposed_by'], ['lessons', 'confirmed_by'], ['audit_log', 'actor'], ['settings', 'updated_by'], ['clearances', 'reviewer']]) world.hold('a1', table, column);
    for (let day = 0; day < 6; day += 1) {
      mock.timers.setTime(T0 + day * DAY);
      await job.reportPersonalData();
    }
    assert.equal(world.reportCalls.length, 1, 'six daily runs, one report');
    assert.deepEqual(world.reportCalls[0].accounts, ['a1'], 'once in the batch, not once per table');
    assert.equal(world.reportCalls[0].at, T0);
  });
});

test('every stored account is reported at least once in any seven days over a month of daily runs', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold('a1', 'lessons', 'proposed_by');
    world.hold('a2', 'audit_log', 'actor');
    world.afterReport = () => mock.timers.tick(1500);
    for (let day = 0; day <= 30; day += 1) {
      mock.timers.setTime(T0 + day * DAY);
      await job.reportPersonalData();
    }
    for (const account of ['a1', 'a2']) {
      const times = world.reportCalls.filter((call) => call.accounts.includes(account)).map((call) => call.at);
      assert.ok(times.length >= 4, `${account} was reported ${times.length} times in 31 days`);
      const gaps = times.slice(1).map((time, index) => (time - times[index]) / DAY);
      assert.ok(Math.max(...gaps) <= 7.0001, `${account}: days between reports ${gaps.map((gap) => gap.toFixed(3)).join(', ')}`);
      assert.ok(Math.min(...gaps) >= 6, `${account}: days between reports ${gaps.map((gap) => gap.toFixed(3)).join(', ')}`);
    }
  });
});

test('an account is not reported more often than the cycle less its slack, over a month of daily runs', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold('a1', 'lessons', 'proposed_by');
    world.afterReport = () => mock.timers.tick(1500);
    for (let day = 0; day <= 30; day += 1) {
      mock.timers.setTime(T0 + day * DAY);
      await job.reportPersonalData();
    }
    const times = world.reportCalls.map((call) => call.at);
    assert.ok(times.length >= 3);
    assert.ok(times.slice(1).every((time, index) => time - times[index] >= CYCLE_MS - CYCLE_SLACK_MS));
  });
});

test('"unknown" is never sent to Atlassian even when the settings table holds it', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold('unknown', 'settings', 'updated_by');
    await job.reportPersonalData();
    assert.equal(world.reportCalls.length, 0);
  });
});

test('a closed account is erased everywhere and is not reported again the next day', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    for (const { table, column } of ACCOUNT_COLUMNS) world.hold('gone', table, column);
    world.hold('stays', 'lessons', 'proposed_by');
    world.answer = (batch) => batch.filter((account) => account.accountId === 'gone').map((account) => ({ accountId: account.accountId, status: 'closed' }));
    await job.reportPersonalData();
    assert.equal(world.refs.get('gone').size, 0);
    assert.equal(world.reports.has('gone'), false);
    assert.equal(world.reports.has('stays'), true);
    mock.timers.setTime(T0 + DAY);
    world.reportCalls.length = 0;
    await job.reportPersonalData();
    assert.equal(world.reportCalls.length, 0, 'nothing is due the next day and nothing about the closed account is sent');
  });
});

test('a failed report call marks nothing as reported, so the next daily run sends the same accounts again', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold('a1', 'lessons', 'proposed_by');
    world.hold('a2', 'audit_log', 'actor');
    world.answer = () => Object.assign(new Error('boom'), { status: 500 });
    await job.reportPersonalData();
    assert.equal(world.reports.size, 0, 'nothing was recorded as reported');
    assert.equal(world.logs.at(-1).data.stopped, 'ERROR');
    world.answer = () => [];
    mock.timers.setTime(T0 + DAY);
    await job.reportPersonalData();
    assert.deepEqual(world.reportCalls.at(-1).accounts.sort(), ['a1', 'a2']);
    assert.equal(world.reports.size, 2);
  });
});

test('a rate-limited run stops without an error and the unsent batches are retried next run', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    for (let index = 0; index < 200; index += 1) world.hold(`acc${String(index).padStart(3, '0')}`, 'audit_log', 'actor');
    let call = 0;
    world.answer = () => ((call += 1) === 2 ? Object.assign(new Error('slow down'), { status: 429 }) : []);
    await job.reportPersonalData();
    assert.deepEqual(world.reportCalls.map((entry) => entry.accounts.length), [90, 90]);
    assert.equal(world.reports.size, 90, 'only the first batch is recorded');
    assert.equal(world.logs.at(-1).data.stopped, 'RATE_LIMITED');
    assert.equal(world.logs.filter((entry) => entry.kind === 'error').length, 0);
    mock.timers.setTime(T0 + DAY);
    world.reportCalls.length = 0;
    await job.reportPersonalData();
    assert.equal(world.reportCalls.reduce((total, entry) => total + entry.accounts.length, 0), 110, 'the 110 that were not reported are sent; the 90 that were are not');
    assert.equal(world.reports.size, 200);
  });
});

test('an empty store and a store that is not migrated yet both end quietly without calling Atlassian', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    await job.reportPersonalData();
    assert.equal(world.reportCalls.length, 0);
    assert.equal(world.logs.at(-1).data.accounts, 0);
    world.hold('a1', 'lessons', 'proposed_by');
    world.schemaOk = false;
    const before = world.statements.length;
    await job.reportPersonalData();
    assert.equal(world.statements.length, before, 'no table is read while the schema is pending');
    assert.equal(world.logs.at(-1).data.stopped, 'SCHEMA_PENDING');
    assert.equal(world.reportCalls.length, 0);
  });
});

test('Atlassian saying "updated" for an account the app had never reported records the refresh time', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold('new1', 'lessons', 'proposed_by', '2026-10-01T00:00:00.000Z');
    world.answer = (batch) => batch.map((account) => ({ accountId: account.accountId, status: 'updated' }));
    await job.reportPersonalData();
    assert.ok(world.reports.get('new1')?.refreshedAt, JSON.stringify(world.reports.get('new1')));
  });
});

test('an "updated" answer for an account that already has a report row is recorded and its refresh time is the age sent next cycle', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold('a1', 'lessons', 'proposed_by', '2026-10-01T00:00:00.000Z');
    world.reports.set('a1', { reportedAt: iso(T0 - 8 * DAY), refreshedAt: null });
    world.answer = (batch) => batch.map((account) => ({ accountId: account.accountId, status: 'updated' }));
    await job.reportPersonalData();
    assert.equal(world.reportCalls[0].batch[0].updatedAt, '2026-10-01T00:00:00.000Z');
    assert.equal(world.reports.get('a1').refreshedAt, iso(T0));
    mock.timers.setTime(T0 + 8 * DAY);
    world.answer = () => [];
    await job.reportPersonalData();
    assert.equal(world.reportCalls[1].batch[0].updatedAt, iso(T0), 'the age of the data moved forward to the refresh');
  });
});

test('an erase that fails stops the job with an error and leaves every other account unmarked for a retry', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold('gone', 'audit_log', 'actor');
    world.hold('gone', 'lessons', 'proposed_by');
    world.hold('stays', 'lessons', 'confirmed_by');
    world.answer = (batch) => batch.filter((account) => account.accountId === 'gone').map((account) => ({ accountId: account.accountId, status: 'closed' }));
    world.failWhen = (text) => text.startsWith('UPDATE lessons SET proposed_by');
    await assert.rejects(job.reportPersonalData(), /simulated database failure/);
    assert.equal(world.reports.has('stays'), false, 'the kept account is not recorded as reported when the batch did not finish');
    world.failWhen = null;
    mock.timers.setTime(T0 + DAY);
    await job.reportPersonalData();
    assert.equal(world.refs.get('gone').size, 0);
    assert.equal(world.reports.has('stays'), true);
  });
});

test('the job logs counts only: no account ID, in any form, reaches the log on the normal, closed and failed paths', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold(ACCOUNT, 'lessons', 'proposed_by');
    world.hold(OTHER_ACCOUNT, 'audit_log', 'actor');
    world.answer = (batch) => [{ accountId: batch[0].accountId, status: 'closed' }];
    await job.reportPersonalData();
    world.answer = () => Object.assign(new Error('boom'), { status: 500 });
    world.hold('third', 'settings', 'updated_by');
    mock.timers.setTime(T0 + 9 * DAY);
    await job.reportPersonalData();
    const logged = JSON.stringify(world.logs);
    assert.ok(world.logs.length >= 2);
    assert.ok(!logged.includes(ACCOUNT) && !logged.includes(OTHER_ACCOUNT) && !logged.includes('third'), logged);
  });
});

test('the daily job removes the gate\'s old runs by work item once a run, with no parameter and no account in the statement, and not while the schema is pending', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold('a1', 'lessons', 'proposed_by');
    await job.reportPersonalData();
    assert.equal(world.pruned, 1);
    assert.equal(world.statements[0].text, 'DELETE FROM gate_runs WHERE ran_at < NOW() - INTERVAL 24 HOUR', 'before any account is read');
    assert.equal(world.reportCalls.length, 1, 'the report goes on after it');
    world.schemaOk = false;
    mock.timers.setTime(T0 + DAY);
    await job.reportPersonalData();
    assert.equal(world.pruned, 1, 'the table may not exist yet');
  });
});

test('a failure to remove the gate\'s old runs is logged and never stops the personal data report', async () => {
  const { job } = await load();
  await withClock(async () => {
    const world = makeWorld();
    world.hold('a1', 'lessons', 'proposed_by');
    world.failWhen = (text) => text.startsWith('DELETE FROM gate_runs');
    await job.reportPersonalData();
    assert.equal(world.pruned, 0);
    assert.deepEqual(world.logs.filter((entry) => entry.kind === 'error').map((entry) => entry.name), ['gate-run-prune-failed']);
    assert.deepEqual(world.reportCalls.map((call) => call.accounts), [['a1']]);
    assert.equal(world.reports.has('a1'), true);
    assert.equal(world.logs.at(-1).name, 'personal-data-reported');
    assert.equal(world.logs.at(-1).data.stopped, null);
  });
});

// ---------------------------------------------------------------------------
// The fixes: what they must keep and what they must not break
// ---------------------------------------------------------------------------

test('only plain decimal numerals are prices: no exponent, no sign, no radix prefix, no stray text', () => {
  for (const bad of ['0x10', '0b11', '0o7', '1e2', '1E2', '+5', '-5', '5 .0', '5,0', '١٢', '.', '1e', 'Infinity']) assert.equal(parsePrice(bad), null, bad);
  for (const [text, price] of [['5', 5], ['5.', 5], ['.5', 0.5], [' 007.50 ', 7.5], ['0', 0], ['10000', 10000]]) assert.equal(parsePrice(text), price, text);
  assert.equal(parsePrice(1e2), 100, 'a number that arrives as a number is still a number');
});

test('a cost that is not a number reads unknown, an infinite one reads over, and neither reads ok', () => {
  assert.deepEqual(budgetStatus(NaN, 10), { budget: 10, share: null, level: 'unknown' });
  assert.deepEqual(budgetStatus('3', 10), { budget: 10, share: null, level: 'unknown' });
  assert.equal(budgetStatus(Infinity, 10).level, 'over');
});

test('the budget boundary is exact in cents for any pair that adds up to it, in any order', () => {
  for (const [budget, spends] of [[1, [0.1, 0.7]], [3, [2.4]], [0.3, [0.1, 0.2]], [10, [3.3, 4.7]], [0.0001, [0.00008]]]) {
    for (const order of [spends, [...spends].reverse()]) {
      const cost = order.reduce((total, value) => total + value, 0);
      const exactlyEighty = budget === 1 || budget === 3 || budget === 10 || budget === 0.0001;
      assert.equal(budgetStatus(cost, budget).level, exactlyEighty ? 'warn' : 'over', `${order} of ${budget}`);
    }
  }
  assert.equal(budgetStatus(0.1 + 0.2, 0.3).level, 'over');
  assert.equal(budgetStatus(2.4 - 1e-6, 3).level, 'ok');
});

test('a cut read says the month is a lower bound, unless the read reached back past the start of the month', () => {
  const inMonth = mcp('small', 4000);
  const earlier = { at: '2026-10-31T23:00:00.000Z', detail: { client: 'mcp', bytes: 4, model: 'small' } };
  assert.equal(summarizeAiCost([inMonth], { prices: PRICES, now: NOW }).truncated, false);
  assert.equal(summarizeAiCost([inMonth], { prices: PRICES, now: NOW, truncated: true }).truncated, true);
  assert.equal(summarizeAiCost([inMonth, earlier], { prices: PRICES, now: NOW, truncated: true }).truncated, false, 'the newest-first read got to October, so November is whole');
  assert.equal(summarizeAiCost([], { prices: PRICES, now: NOW, truncated: true }).truncated, true);
});

test('masking replaces account IDs of both formats and e-mail addresses, reserved domains included, and nothing else', () => {
  const text = `see [~accountid:${ACCOUNT}], ${OTHER_ACCOUNT} and ${EMAIL} or sam@example.com; PAY-12 stays, so does 2026-11-20 and abc123`;
  assert.equal(maskPersonal(text), 'see [~accountid:[account ID removed]], [account ID removed] and [e-mail removed] or [e-mail removed]; PAY-12 stays, so does 2026-11-20 and abc123');
  assert.equal(maskPersonal(null), null);
  assert.equal(maskPersonal(5), 5);
  assert.equal(maskPersonal(`${ACCOUNT}${ACCOUNT}`), `${ACCOUNT}${ACCOUNT}`, 'a longer run of hex is not an account ID');
});

test('no account ID that the erase job would remove, in either format, appears in any export field', () => {
  const entries = ['CHECK_ATTESTED', 'APPROVAL_SENT_BACK', 'OVERRIDE_GRANTED', 'LESSON_PROPOSED', 'LESSON_CONFIRMED', 'LESSON_SOURCE_ADDED', 'SETTING_CHANGED'].map((action) => ({
    at: '2026-11-07T10:00:00.000Z',
    actor: ACCOUNT,
    action,
    issueId: null,
    detail: { key: `PAY-${ACCOUNT}`, check: ACCOUNT, lesson: OTHER_ACCOUNT, evidence: `${EMAIL} ${ACCOUNT}`, reason: OTHER_ACCOUNT, components: [ACCOUNT], model: OTHER_ACCOUNT, value: ACCOUNT },
  }));
  const csv = auditCsv(entries).text;
  const json = JSON.stringify(lessonsExport([lesson({ title: ACCOUNT, statement: OTHER_ACCOUNT, rationale: EMAIL, components: [ACCOUNT], checks: [{ kind: 'ATTESTATION', title: OTHER_ACCOUNT, rule: { type: 'label', label: ACCOUNT } }], source: { issueKey: 'PAY-1', field: ACCOUNT, excerpt: `[~accountid:${ACCOUNT}]` } })], {
    sources: new Map([['L1', [{ issueKey: 'PAY-5', excerpt: OTHER_ACCOUNT, addedAt: 't' }]]]),
    declared: new Map([['L1', { model: ACCOUNT, route: 'host-local' }]]),
    versions: { [ACCOUNT]: 2 },
  }));
  for (const [name, text] of [['csv', csv], ['json', json]]) {
    for (const secret of [ACCOUNT, OTHER_ACCOUNT, EMAIL]) assert.ok(!text.includes(secret), `${name} holds ${secret}`);
    assert.doesNotMatch(text, /\b[0-9a-f]{24}\b/, name);
  }
  assert.doesNotThrow(() => JSON.parse(json));
  assert.equal(parseCsv(csv).length, entries.length + 1, 'the CSV is still rectangular');
});

test('masking changes nothing in a lesson or an entry that holds no personal data, so the exports of ordinary data are untouched', () => {
  const plain = lesson();
  const data = lessonsExport([plain], { exportedAt: '2026-11-20T00:00:00.000Z' });
  assert.equal(data.lessons[0].statement, plain.statement);
  assert.equal(data.lessons[0].source.excerpt, plain.source.excerpt);
  assert.equal(data.lessons[0].id, plain.id);
});

test('the job is due a few hours before the seven days are up, and not a day earlier', () => {
  const now = Date.parse('2026-11-20T12:00:00.000Z');
  const accounts = [{ accountId: 'a1', firstAt: null }];
  const due = (age) => dueForReport({ accounts, reports: [{ accountId: 'a1', reportedAt: iso(now - age), refreshedAt: null }], now, slackMs: CYCLE_SLACK_MS }).length;
  assert.equal(due(CYCLE_MS - 2000), 1);
  assert.equal(due(CYCLE_MS - CYCLE_SLACK_MS), 1);
  assert.equal(due(CYCLE_MS - CYCLE_SLACK_MS - 1), 0);
  assert.equal(due(6 * DAY), 0);
  assert.equal(dueForReport({ accounts, reports: [{ accountId: 'a1', reportedAt: iso(now - CYCLE_MS + 1), refreshedAt: null }], now }).length, 0, 'without slack the cycle is still exact');
});

test('a model named "__proto__" can be priced and is found again, and does not move the prototype of the table', () => {
  const table = pricesOf(JSON.parse('{"__proto__":{"model":"__proto__","input":2,"output":3}}'));
  assert.deepEqual(priceFor('__proto__', table), { basis: 'admin_price', input: 2, output: 3 });
  assert.equal(Object.getPrototypeOf(table), Object.prototype);
  assert.equal(priceFor('null', pricesOf({ a: { model: 'small', input: 1, output: 1 } })).basis, 'max_price');
});

test('costOf of missing or non-numeric counts is zero, and an unpriced request is still null', () => {
  assert.equal(costOf({}, { basis: 'admin_price', input: 1, output: 1 }), 0);
  assert.equal(costOf({ tokensIn: NaN, tokensOut: '5' }, { basis: 'admin_price', input: 1, output: 1 }), 0);
  assert.equal(costOf({}, { basis: 'unpriced', input: null, output: null }), null);
});
