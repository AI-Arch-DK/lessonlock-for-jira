// Estimated tokens and cost of the AI client requests (N3, decision N), shown
// on the AI usage tab. Lessonlock never sees a model's reply or its token
// counts, only the text it sends and the text a client hands back, so:
//   tokens — estimated from characters (CHARS_PER_TOKEN), a lower bound: the
//            client's own prompts, tool definitions and reasoning are not seen;
//   cost   — from the price table an admin keeps (USD per 1M tokens), on a
//            ladder: the declared model's price (admin_price); no model or one
//            the table lacks → the highest price in the table (max_price), so
//            an unknown model is estimated from above and the total never
//            drifts down unnoticed; an empty table → no cost (unpriced).
// Only requests from MCP clients are priced; the Rovo agent's requests are
// paid in Rovo credits, which Atlassian charges to the organisation. An MCP
// request Lessonlock refused (decision DENIED: the daily limit, a switch, the
// privacy level or the project's AI access said no) is counted apart as
// refused and adds no tokens and no cost: Lessonlock handed back only the
// refusal, no project data, so the estimate stays a lower bound of what
// Lessonlock sent and the refusal of a request over the daily limit does not
// make the month dearer.
// Priced at the table as it is now: a price change re-prices the month, and
// every change is a SETTING_CHANGED entry in the audit log. Pure: no Forge
// imports.
import { describeDeclared, parseModel } from './declared.js';
import { DECISIONS } from './disclosure.js';

export const CHARS_PER_TOKEN = 4;
export const MAX_PRICED_MODELS = 50;
export const MAX_PRICE = 10000;
export const LATEST_CALLS = 20;
// The budget warning starts at this share of the monthly budget.
export const BUDGET_WARN = 0.8;

export const COST_BASIS = Object.freeze({ ADMIN: 'admin_price', MAX: 'max_price', UNPRICED: 'unpriced' });
export const TOKEN_BASIS = 'chars_estimate';

export const estimateTokens = (chars) => (Number.isInteger(chars) && chars > 0 ? Math.ceil(chars / CHARS_PER_TOKEN) : 0);

// Text the admin may type for a price: plain decimal digits. Number() alone
// would also read 0x10, 0b11, 1e2 and the like, and a stray prefix would
// become a price with no warning.
const DECIMAL = /^(?:\d+\.?\d*|\.\d+)$/;

// A price as the admin page sends it: a number of dollars per 1M tokens from 0
// to MAX_PRICE with at most 4 decimals, or null when it is not one.
export const parsePrice = (value) => {
  const number = typeof value === 'string' ? (DECIMAL.test(value.trim()) ? Number(value.trim()) : null) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > MAX_PRICE) return null;
  return Math.round(number * 10000) / 10000;
};

// The model name as the price table keys it: the same cleaning as a declared
// model (core/declared.js), compared without letter case.
export const priceKey = (model) => parseModel(model)?.toLowerCase() ?? null;

// The stored table, cleaned: { key: { model, input, output } }. Anything that
// is not a valid entry is left out. A model name is free text an AI client
// writes, so a key such as "constructor" or "__proto__" is stored as an own
// property and read back with Object.hasOwn (see priceFor).
export const pricesOf = (stored) => {
  const table = {};
  for (const [key, entry] of Object.entries(stored && typeof stored === 'object' ? stored : {})) {
    const input = parsePrice(entry?.input);
    const output = parsePrice(entry?.output);
    const model = parseModel(entry?.model ?? key);
    if (model && input !== null && output !== null) {
      Object.defineProperty(table, model.toLowerCase(), { value: { model, input, output }, enumerable: true, writable: true, configurable: true });
    }
  }
  return table;
};

// The ceiling: the highest input and the highest output price in the table,
// each on its own, so the estimate for an unknown model is never too low.
export const maxPriceOf = (table) => {
  const entries = Object.values(table);
  if (!entries.length) return null;
  return { input: Math.max(...entries.map((entry) => entry.input)), output: Math.max(...entries.map((entry) => entry.output)) };
};

// The price of one request and its basis.
export const priceFor = (model, table, ceiling = maxPriceOf(table)) => {
  // Own properties only: table["constructor"] would be Object itself, whose
  // price is undefined, and every cost after it NaN.
  const key = model ? priceKey(model) : null;
  const own = key !== null && Object.hasOwn(table, key) ? table[key] : null;
  if (own) return { basis: COST_BASIS.ADMIN, input: own.input, output: own.output };
  if (ceiling) return { basis: COST_BASIS.MAX, input: ceiling.input, output: ceiling.output };
  return { basis: COST_BASIS.UNPRICED, input: null, output: null };
};

// A count that is missing or not a number is no tokens, never NaN.
const count = (value) => (Number.isFinite(value) ? value : 0);

export const costOf = ({ tokensIn, tokensOut }, price) =>
  (price.basis === COST_BASIS.UNPRICED ? null : (count(tokensIn) * price.input + count(tokensOut) * price.output) / 1_000_000);

const monthOf = (date) => date.toISOString().slice(0, 7);

// First moment of the current UTC month, as the audit log's DATETIME text.
export const monthStart = (now = new Date()) => `${monthOf(now)}-01 00:00:00`;

// One request as the tab lists it, from its audit entry:
//   tokensIn  — what Lessonlock sent (detail.bytes);
//   tokensOut — what the client handed back for storage (detail.received:
//               drafted lessons and rationale), 0 for other requests.
export const callOf = (entry, table, ceiling) => {
  const detail = entry?.detail && typeof entry.detail === 'object' ? entry.detail : {};
  const model = typeof detail.model === 'string' && detail.model ? detail.model : null;
  const tokensIn = estimateTokens(detail.bytes);
  const tokensOut = estimateTokens(detail.received);
  const price = priceFor(model, table, ceiling);
  return {
    at: entry?.at ?? null,
    key: typeof detail.key === 'string' ? detail.key : null,
    purpose: typeof detail.purpose === 'string' ? detail.purpose : 'status',
    model,
    tokensIn,
    tokensOut,
    tokenBasis: TOKEN_BASIS,
    cost: costOf({ tokensIn, tokensOut }, price),
    costBasis: price.basis,
  };
};

const round = (value) => (value === null ? null : Math.round(value * 1_000_000) / 1_000_000);

// Where the monthly cost stands against an optional budget (0 = none): ok,
// warn from BUDGET_WARN, over at 100 %. A warning only: refusals are the daily
// limit's job (AI controls). A cost that is not a number is never "ok": the
// level is 'unknown', because a budget that cannot be checked must not read as
// kept.
export const budgetStatus = (cost, budget) => {
  if (!(typeof budget === 'number' && budget > 0) || cost === null) return null;
  if (typeof cost !== 'number' || Number.isNaN(cost)) return { budget, share: null, level: 'unknown' };
  const share = cost / budget;
  // Decided on whole millionths of a dollar, the precision the total is shown
  // at: $0.1 + $0.7 sums to 0.7999999999999999 as a float, yet is exactly 80 %
  // of a $1 budget, and 2.4 / 3 is 0.7999999999999999 as well.
  const spent = Math.round(cost * 1_000_000);
  const allowed = Math.round(budget * 1_000_000);
  const warnPercent = Math.round(BUDGET_WARN * 100);
  const level = allowed > 0
    ? (spent >= allowed ? 'over' : spent * 100 >= allowed * warnPercent ? 'warn' : 'ok')
    : (share >= 1 ? 'over' : share >= BUDGET_WARN ? 'warn' : 'ok');
  return { budget, share: Math.round(share * 1000) / 1000, level };
};

// entries: AI_ACCESS entries as store/audit.js returns them ({ at, detail }),
// newest first. Counts the current UTC month only. `truncated` says the read
// stopped at its row limit: the oldest entries are then missing, so the month
// is cut (a lower bound) unless the read reached back past the month's start.
export const summarizeAiCost = (entries, { prices = {}, budget = 0, now = new Date(), truncated = false } = {}) => {
  const table = pricesOf(prices);
  const ceiling = maxPriceOf(table);
  const month = monthOf(now);
  const reachedBack = (entries ?? []).some((entry) => typeof entry?.at === 'string' && entry.at.slice(0, 7) < month);
  const calls = [];
  let rovo = 0;
  let refused = 0;
  for (const entry of entries ?? []) {
    if (typeof entry?.at !== 'string' || entry.at.slice(0, 7) !== month) continue;
    const client = entry.detail?.client;
    if (client === 'rovo') rovo += 1;
    else if (client === 'mcp' && entry.detail.decision === DECISIONS.DENIED) refused += 1;
    else if (client === 'mcp') calls.push(callOf(entry, table, ceiling));
  }
  const priced = Object.keys(table).length > 0;
  const sum = (list, field) => list.reduce((total, call) => total + (call[field] ?? 0), 0);
  const byModel = new Map();
  for (const call of calls) {
    const key = call.model ?? null;
    const label = key ?? '';
    // A request without a model reads as the declared-model line does
    // everywhere else ("model not declared"), and is priced at the ceiling.
    if (!byModel.has(label)) byModel.set(label, { model: key, label: key ?? describeDeclared(null), calls: 0, tokensIn: 0, tokensOut: 0, cost: priced ? 0 : null, costBasis: call.costBasis });
    const row = byModel.get(label);
    row.calls += 1;
    row.tokensIn += call.tokensIn;
    row.tokensOut += call.tokensOut;
    if (priced) row.cost += call.cost;
  }
  const cost = priced ? sum(calls, 'cost') : null;
  return {
    month,
    truncated: Boolean(truncated) && !reachedBack,
    charsPerToken: CHARS_PER_TOKEN,
    tokenBasis: TOKEN_BASIS,
    priced,
    ceiling,
    calls: calls.length,
    // MCP requests Lessonlock refused: counted, never estimated or priced.
    refused,
    tokensIn: sum(calls, 'tokensIn'),
    tokensOut: sum(calls, 'tokensOut'),
    cost: round(cost),
    // How much of the total rests on the ceiling (model not declared or not
    // in the table).
    costAtMax: priced ? round(sum(calls.filter((call) => call.costBasis === COST_BASIS.MAX), 'cost')) : null,
    callsAtMax: calls.filter((call) => call.costBasis === COST_BASIS.MAX).length,
    rovoCalls: rovo,
    budget: budgetStatus(cost, budget),
    byModel: [...byModel.values()]
      .map((row) => ({ ...row, cost: round(row.cost) }))
      .sort((left, right) => right.calls - left.calls || String(left.model ?? '').localeCompare(String(right.model ?? ''))),
    latest: calls.slice(0, LATEST_CALLS).map((call) => ({ ...call, label: call.model ?? describeDeclared(null), cost: round(call.cost) })),
  };
};
