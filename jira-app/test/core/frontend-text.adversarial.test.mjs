// Every string literal the two frontends compare a state with is a state the
// code behind it produces. The panel, the admin page, the Confluence dialog
// and the companion's card and settings page cannot import constants from
// everywhere (a UI Kit bundle must stay free of server-side modules, see
// bundle-safe.test.mjs), so they compare literals: `gate.code === 'NO_LESSONS'`,
// `lesson.grounding === 'found'`, `verdict.state === 'BLOCKED'`. A literal that
// nothing produces is a branch of the UI that never shows, and nothing else
// would notice. This test reads every comparison with a string literal out of
// the .jsx sources and checks the literal against the set its field takes,
// taken from where that set is declared or, where there is no declaration,
// from running the code that produces it. Values local to the UI (which
// button is busy) are allowed by name, with the reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCESS_ROWS } from '../../src/core/access.js';
import { budgetStatus } from '../../src/core/aicost.js';
import { describeAudit } from '../../src/core/audit.js';
import { CODES } from '../../src/core/codes.js';
import { ROUTES, UNDECLARED_ROUTE } from '../../src/core/declared.js';
import { DRAFT_TOOLS, extractorFor } from '../../src/core/draft.js';
import { EXPORT_KINDS } from '../../src/core/export.js';
import { GROUNDING } from '../../src/core/grounding.js';
import { parseCheck } from '../../src/core/input.js';
import { linkOptionValue } from '../../src/core/linkrule.js';
import { LESSON_SCOPES } from '../../src/core/scope.js';
import { SUBTASK_SKIPPED } from '../../src/core/subtask.js';
import { pairingState } from '../../../bitbucket-app/src/core/pairing.js';
import { verdictFor, WORDS } from '../../../bitbucket-app/src/core/verdict.js';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO = join(APP, '..');
const read = (...parts) => readFileSync(join(...parts), 'utf8');
const FRONTENDS = [join(APP, 'src', 'frontend'), join(REPO, 'bitbucket-app', 'src', 'frontend')];
const sorted = (iterable) => [...new Set(iterable)].sort();
const literalsOf = (source, pattern) => sorted([...source.matchAll(pattern)].map(([, value]) => value));

// --- The comparisons in the frontends -----------------------------------------

// `a.b?.c === 'x'`, `a.b !== 'x'`, `'x' === a.b` and `case 'x':`. A `typeof`
// comparison names a type, not a state, and is left out.
const LEFT = /(typeof\s+)?([\w$]+(?:\?\.[\w$]+|\.[\w$]+|\[\d+\])*)\s*(?:===|!==)\s*'([^']*)'/g;
const RIGHT = /'([^']*)'\s*(?:===|!==)\s*(typeof\s+)?([\w$]+(?:\?\.[\w$]+|\.[\w$]+|\[\d+\])*)/g;
const CASE = /\bcase\s+'([^']*)'\s*:/g;

const lineOf = (source, index) => source.slice(0, index).split('\n').length;
const pathOf = (expression) => expression.split(/\?\.|\.|\[\d+\]/).filter(Boolean);

const comparisons = [];
for (const dir of FRONTENDS) {
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.jsx')).sort()) {
    const source = read(dir, name);
    const app = dir.includes('bitbucket-app') ? 'bitbucket-app' : 'jira-app';
    const where = `${app}/src/frontend/${name}`;
    for (const match of source.matchAll(LEFT)) {
      if (match[1]) continue;
      comparisons.push({ app, where, line: lineOf(source, match.index), path: pathOf(match[2]), literal: match[3] });
    }
    for (const match of source.matchAll(RIGHT)) {
      if (match[2]) continue;
      comparisons.push({ app, where, line: lineOf(source, match.index), path: pathOf(match[3]), literal: match[1] });
    }
    for (const match of source.matchAll(CASE)) {
      comparisons.push({ app, where, line: lineOf(source, match.index), path: ['case'], literal: match[1] });
    }
  }
}

// --- The sets the fields take, from where they are produced ------------------

const evaluateSource = read(APP, 'src', 'core', 'evaluate.js');
const lessonsStore = read(APP, 'src', 'store', 'lessons.js');
const auditSource = read(APP, 'src', 'core', 'audit.js');
const adminResolvers = read(APP, 'src', 'resolvers', 'admin.js');
const aiusageSource = read(APP, 'src', 'core', 'aiusage.js');
const resolverSources = readdirSync(join(APP, 'src', 'resolvers')).filter((file) => file.endsWith('.js')).map((file) => read(APP, 'src', 'resolvers', file)).join('\n');

// A lesson's state is written only by the store's SQL: `state = 'PROPOSED'`.
const LESSON_STATES = literalsOf(lessonsStore, /\bstate = '([A-Z_]+)'/g);
// The approval's status is built in evaluate(): { status: 'VALID' | 'EXPIRED' | 'NONE' }.
const CLEARANCE_STATUSES = literalsOf(evaluateSource, /\bstatus: '([A-Z]+)'/g);
// A field rule's reason when it does not pass.
const FIELD_REASONS = literalsOf(evaluateSource, /'(FIELD_[A-Z_]+)'/g);
// What a check looks like once parsed: its kind and its rule's type, by running the parser.
const PARSED_CHECKS = [
  parseCheck({ kind: 'ATTESTATION', title: 'Runbook reviewed' }),
  parseCheck({ kind: 'FIELD_RULE', label: 'rollback-plan' }),
  parseCheck({ kind: 'FIELD_RULE', fieldId: 'customfield_10001', title: 'Risk filled in' }),
  parseCheck({ kind: 'FIELD_RULE', link: { linkTypeId: '10000', direction: 'outward', targetTypeId: null } }),
];
const CHECK_KINDS = sorted(PARSED_CHECKS.map((check) => check.kind));
const RULE_TYPES = sorted(PARSED_CHECKS.map((check) => check.rule?.type).filter(Boolean));
// Who did an audit entry, by running describeAudit on an entry of each kind the function tells apart.
const describeAuditSource = auditSource.slice(auditSource.indexOf('export const describeAudit'), auditSource.indexOf('\n});', auditSource.indexOf('export const describeAudit')));
const AUDIT_BY = literalsOf(describeAuditSource, /'([a-z-]+)'/g);
assert.deepEqual(describeAudit({ action: 'LESSON_CONFIRMED', actor: 'someone', detail: {} }).by, 'user');
// A lesson's source field: the resolvers' literals plus the extractor each AI caller is recorded as.
const SOURCE_FIELDS = sorted([...literalsOf(resolverSources, /\bfield: '([a-z]+)'/g), ...Object.keys(DRAFT_TOOLS).map((caller) => extractorFor(caller))]);
// The export answer: { kind, format }.
const EXPORT_FORMATS = literalsOf(adminResolvers, /\bformat: '([a-z]+)'/g);
// The budget level, by running budgetStatus.
const BUDGET_LEVELS = sorted([[Number.NaN, 1], [2, 1], [0.9, 1], [0.1, 1]].map(([cost, budget]) => budgetStatus(cost, budget).level));
// A link option with no direction ends in the word the panel compares with.
const LINK_ANY_DIRECTION = linkOptionValue({ linkTypeId: '10000', direction: null }).split(':')[1];
// The AI usage table files a request with no project under one of these keys:
// the site for the setup status, unknown for any other.
const USAGE_UNKNOWN_KEY = sorted([...aiusageSource.matchAll(/\?\? \(detail\.purpose === 'setup' \? '([a-z]+)' : '([a-z]+)'\)/g)].flatMap(([, site, unknown]) => [site, unknown]));

// The companion's verdict states, by running verdictFor through every branch.
const VERDICT_STATES = sorted([
  verdictFor({ paired: false, results: [] }),
  verdictFor({ paired: true, results: [{ key: 'PAY-1', code: 'UNVERIFIABLE', pass: false }] }),
  verdictFor({ paired: true, results: [], commitsComplete: false }),
  verdictFor({ paired: true, results: [{ key: 'PAY-1', code: 'CHECKS_OPEN', pass: false }], commitsComplete: false }),
  verdictFor({ paired: true, results: [] }),
  verdictFor({ paired: true, results: [], noKeys: 'fail' }),
  verdictFor({ paired: true, results: [{ key: 'PAY-1', code: 'CLEARED', pass: true }] }),
  verdictFor({ paired: true, results: [{ key: 'PAY-1', code: 'CLEARED', pass: true }], more: true }),
  verdictFor({ paired: true, results: [{ key: 'PAY-1', code: 'CHECKS_OPEN', pass: false }] }),
].map((verdict) => verdict.state));
// The companion's pairing states, by running pairingState through every branch.
const PAIRING_STATES = sorted([
  pairingState(null),
  pairingState({ publicKey: 'k' }),
  pairingState({ publicKey: 'k', lastTest: { connected: true } }),
  pairingState({ publicKey: 'k', lastTest: { connected: false } }),
]);

// Which set a compared field takes: matched on the end of the path (`verdict.state`
// is the companion's verdict, `pairing.state` its pairing, a bare `state` a lesson)
// and, where the two apps' fields share a name, on the app. A code in the
// companion's card is an answer of the channel: a reason code of the gate, or
// one of the companion's own about the channel and the key (verdict.js WORDS).
const SOURCES = [
  { app: 'bitbucket-app', ends: ['code'], set: Object.keys(WORDS), from: 'bitbucket-app core/verdict.js WORDS' },
  { ends: ['code'], set: Object.values(CODES), from: 'core/codes.js CODES' },
  { ends: ['grounding'], set: Object.values(GROUNDING), from: 'core/grounding.js GROUNDING' },
  { ends: ['verdict', 'state'], set: VERDICT_STATES, from: 'bitbucket-app core/verdict.js verdictFor()' },
  { ends: ['pairing', 'state'], set: PAIRING_STATES, from: 'bitbucket-app core/pairing.js pairingState()' },
  { ends: ['state'], set: LESSON_STATES, from: "store/lessons.js state = '…'" },
  { ends: ['status'], set: CLEARANCE_STATUSES, from: 'core/evaluate.js clearance status' },
  { ends: ['reason'], set: FIELD_REASONS, from: 'core/evaluate.js field rule reasons' },
  { ends: ['check', 'kind'], set: CHECK_KINDS, from: 'core/input.js parseCheck() kinds' },
  { ends: ['result', 'kind'], set: EXPORT_KINDS, from: 'core/export.js EXPORT_KINDS' },
  { ends: ['kind', 'value'], set: EXPORT_KINDS, from: 'core/export.js EXPORT_KINDS (the export kind select)' },
  { ends: ['kind'], set: CHECK_KINDS, from: 'core/input.js parseCheck() kinds' },
  { ends: ['rule', 'type'], set: RULE_TYPES, from: 'core/input.js parseCheck() rule types' },
  { ends: ['skipped'], set: [SUBTASK_SKIPPED], from: 'core/subtask.js SUBTASK_SKIPPED' },
  { ends: ['route'], set: [...ROUTES, UNDECLARED_ROUTE], from: 'core/declared.js ROUTES, UNDECLARED_ROUTE' },
  { ends: ['by'], set: AUDIT_BY, from: 'core/audit.js describeAudit() by' },
  { ends: ['row'], set: ACCESS_ROWS, from: 'core/access.js ACCESS_ROWS' },
  { ends: ['lessonScope'], set: Object.keys(LESSON_SCOPES), from: 'core/scope.js LESSON_SCOPES' },
  { ends: ['level'], set: BUDGET_LEVELS, from: 'core/aicost.js budgetStatus() level' },
  { ends: ['format'], set: EXPORT_FORMATS, from: "resolvers/admin.js format: '…'" },
  { ends: ['source', 'field'], set: SOURCE_FIELDS, from: "resolvers field: '…' and core/draft.js extractors" },
  { ends: ['direction'], set: [LINK_ANY_DIRECTION], from: 'core/linkrule.js linkOptionValue()' },
  { ends: ['key'], set: USAGE_UNKNOWN_KEY, from: "core/aiusage.js ?? (purpose === 'setup' ? 'site' : 'unknown')" },
];

// Fields whose values exist only in the UI, with the reason. `null` allows any literal for the field.
const LOCAL = new Map([
  // `busy` holds the name of the resolver call in flight, so the button that made it shows a spinner and the
  // others are disabled; each component sets it and reads it alone, and no module produces its values.
  ['busy', null],
]);
const isLocal = (field, literal) => LOCAL.has(field) && (LOCAL.get(field) === null || LOCAL.get(field).includes(literal));

const sourceFor = (app, path) => SOURCES.find((source) => (!source.app || source.app === app) && source.ends.every((segment, index) => path[path.length - source.ends.length + index] === segment));

// --- Tests ----------------------------------------------------------------------

test('the frontends compare states with string literals in the places this test reads, so an empty result would be a broken reader, not a clean one', () => {
  assert.ok(comparisons.length >= 60, `${comparisons.length} comparisons read`);
  for (const file of ['jira-app/src/frontend/index.jsx', 'jira-app/src/frontend/admin.jsx', 'bitbucket-app/src/frontend/card.jsx', 'bitbucket-app/src/frontend/settings.jsx']) {
    assert.ok(comparisons.some((comparison) => comparison.where === file), `${file} has comparisons`);
  }
  assert.ok(comparisons.some(({ path, literal }) => path.at(-1) === 'code' && literal === CODES.NO_LESSONS));
  assert.ok(comparisons.some(({ path, literal }) => path.at(-1) === 'grounding' && literal === GROUNDING.FOUND));
  assert.ok(comparisons.some(({ path, literal }) => path.at(-2) === 'verdict' && literal === 'BLOCKED'));
});

test('the sets the literals are checked against are read from the code, not written here', () => {
  assert.deepEqual(LESSON_STATES, ['CONFIRMED', 'PROPOSED', 'REJECTED', 'RETIRED']);
  assert.deepEqual(CLEARANCE_STATUSES, ['EXPIRED', 'NONE', 'VALID']);
  assert.ok(FIELD_REASONS.includes('FIELD_UNAVAILABLE'));
  assert.deepEqual(CHECK_KINDS, ['ATTESTATION', 'FIELD_RULE']);
  assert.deepEqual(RULE_TYPES, ['field', 'label', 'link']);
  assert.ok(AUDIT_BY.includes('former-user') && AUDIT_BY.includes('unnamed') && AUDIT_BY.includes('user'));
  assert.ok(SOURCE_FIELDS.includes('mcp') && SOURCE_FIELDS.includes('confluence'));
  assert.deepEqual(EXPORT_FORMATS, ['csv', 'json']);
  assert.deepEqual(BUDGET_LEVELS, ['ok', 'over', 'unknown', 'warn']);
  assert.deepEqual(VERDICT_STATES, ['BLOCKED', 'CHANNEL', 'CLEARED', 'INCOMPLETE', 'NOT_PAIRED', 'NO_KEYS']);
  // The channel's answers: every reason code of the gate, plus the companion's own.
  for (const code of Object.values(CODES)) assert.ok(code in WORDS, `WORDS has words for ${code}`);
  assert.ok('UNKNOWN_PROJECT' in WORDS && !('UNKNOWN_PROJECT' in CODES));
  assert.deepEqual(PAIRING_STATES, ['KEY_READY', 'NOT_PAIRED', 'PAIRED', 'TEST_FAILED']);
  assert.deepEqual(USAGE_UNKNOWN_KEY, ['site', 'unknown']);
});

test('every state a frontend compares with a string literal is one the code behind that field produces, or a UI value allowed here by name', () => {
  const failures = [];
  for (const { app, where, line, path, literal } of comparisons) {
    const field = path.at(-1);
    if (isLocal(field, literal)) continue;
    const source = sourceFor(app, path);
    if (!source) {
      failures.push(`${where}:${line} compares ${path.join('.')} with '${literal}', a field this test has no source for: add the set it takes to SOURCES, or the value to LOCAL with its reason`);
    } else if (!source.set.includes(literal)) {
      failures.push(`${where}:${line} compares ${path.join('.')} with '${literal}', which ${source.from} does not produce (it produces ${source.set.map((value) => `'${value}'`).join(', ')})`);
    }
  }
  assert.deepEqual(failures, []);
});

test('every reason code and grounding state has a frontend that shows it, or is named here as one the panel does not tell apart', () => {
  // CLEARED, CHECKS_OPEN, APPROVAL_MISSING and the three expiry codes reach the panel as the gate message and the
  // approval's status and reason, not as a code the panel compares; only these three change what the panel renders.
  const codesIn = (app) => sorted(comparisons.filter((comparison) => comparison.app === app && comparison.path.at(-1) === 'code').map(({ literal }) => literal));
  assert.deepEqual(codesIn('jira-app'), [CODES.CHECKS_UNVERIFIABLE, CODES.NO_LESSONS, CODES.OVERRIDDEN]);
  // The companion's card tells one answer of the channel apart: a word that is not a work item key. The gate's codes
  // reach it through WORDS, as text.
  assert.deepEqual(codesIn('bitbucket-app'), ['UNKNOWN_PROJECT']);
  const groundings = sorted(comparisons.filter(({ path }) => path.at(-1) === 'grounding').map(({ literal }) => literal));
  assert.deepEqual(groundings, sorted(Object.values(GROUNDING)));
});
