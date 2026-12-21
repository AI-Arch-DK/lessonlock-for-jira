// Adversarial tests of the storage layer without transactions. Forge SQL runs
// one statement per call, so every invariant that spans two statements has
// to be held by a UNIQUE key or a conditional statement. These tests drive the
// real store modules against a fake database: the real @forge/sql client is
// kept, only its HTTP request is replaced, so errors take the shape the client
// itself gives them (ForgeSQLAPIError with error.context.debug). Every call
// yields to the event loop before it runs, so calls started together
// interleave statement by statement, as two writers would.
//
// The in-memory models below apply a WHERE condition only when the statement
// text carries it: a statement that lost its guard would lose it here too.
//
// A test marked `todo: 'DEFECT: …'` fails on the current code and documents a
// defect that is still open.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// The store imports its siblings without an extension (the Forge bundler
// resolves them); Node needs the ".js".
registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !/\.(c|m)?js$|\.json$/.test(specifier) && context.parentURL?.includes('/src/')) {
      return next(`${specifier}.js`, context);
    }
    return next(specifier, context);
  },
});

const { sql } = await import('@forge/sql');
const { Queue } = await import('@forge/events');

// --- The fake database ---------------------------------------------------------

class SqlFailure {
  constructor(body) {
    this.body = body;
  }
}

const state = { handler: null, calls: [] };

sql.sendRequest = async (path, options) => {
  const { query, params } = JSON.parse(options.body);
  const call = { q: String(query).replace(/\s+/g, ' ').trim(), params: params ?? [], ddl: path.endsWith('/ddl') };
  state.calls.push(call);
  await new Promise((resolve) => setImmediate(resolve));
  try {
    const out = state.handler ? await state.handler(call) : { rows: [] };
    return new Response(JSON.stringify(out ?? { rows: [] }), { status: 200 });
  } catch (error) {
    if (error instanceof SqlFailure) return new Response(JSON.stringify(error.body), { status: 400, statusText: 'Bad Request' });
    throw error;
  }
};

const pushed = [];
Queue.prototype.push = async function push(events) {
  pushed.push(events);
};

const use = (handler) => {
  state.handler = handler;
  state.calls = [];
  return state.calls;
};

const select = (rows) => ({ rows });
const changed = (affectedRows) => ({ rows: { affectedRows, insertId: 0 } });
const whereOf = (q) => q.slice(q.indexOf(' WHERE '));

// A duplicate key as Forge SQL answers it. The message deliberately does not
// say "Duplicate entry": only error.context.debug.code tells.
const duplicate = () =>
  new SqlFailure({ code: 'SQL_EXECUTION_ERROR', message: 'The statement failed.', debug: { code: 'ER_DUP_ENTRY', errno: 1062, sqlState: '23000' } });
const failure = (code = 'ER_LOCK_WAIT_TIMEOUT') =>
  new SqlFailure({ code: 'SQL_EXECUTION_ERROR', message: 'The statement failed.', debug: { code, errno: 1205 } });

// Quiet the store's error logs while a test provokes them.
const quietly = async (fn) => {
  const original = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = original;
  }
};

const store = {
  sql: await import('../../src/store/sql.js'),
  aicap: await import('../../src/store/aicap.js'),
  audit: await import('../../src/store/audit.js'),
  companionKeys: await import('../../src/store/companionKeys.js'),
  detector: await import('../../src/store/detector.js'),
  gateways: await import('../../src/store/gateways.js'),
  items: await import('../../src/store/items.js'),
  lessonmap: await import('../../src/store/lessonmap.js'),
  lessons: await import('../../src/store/lessons.js'),
  notices: await import('../../src/store/notices.js'),
  overrides: await import('../../src/store/overrides.js'),
  personal: await import('../../src/store/personal.js'),
  schema: await import('../../src/store/schema.js'),
  sendbacks: await import('../../src/store/sendbacks.js'),
  settings: await import('../../src/store/settings.js'),
  sightings: await import('../../src/store/sightings.js'),
};
const { ensureSchema } = await import('../../src/lifecycle.js');
const { ACCOUNT_COLUMNS } = await import('../../src/core/personal.js');
const { levelOf } = await import('../../src/core/privacy.js');
const { UNREADABLE } = await import('../../src/core/aicontrols.js');
const { sightingOf } = await import('../../src/core/sightings.js');
const { standingOverride } = await import('../../src/core/override.js');
const { INVALID, MAX_SKEW_SECONDS, NONCE_TTL_MINUTES: GATEWAY_NONCE_TTL } = await import('../../src/core/gateway.js');
const { MAX_SKEW_MS, NONCE_TTL_MINUTES: COMPANION_NONCE_TTL } = await import('../../src/core/companion.js');

// --- Duplicate keys -------------------------------------------------------------

test('a duplicate key is recognised where Forge SQL puts it, error.context.debug.code, without the documented error.debug path or the message', async () => {
  use(() => {
    throw duplicate();
  });
  const error = await store.sql.run('INSERT INTO companion_nonces (key_id, nonce) VALUES (?, ?)', 'k', 'n').catch((caught) => caught);
  assert.equal(error.context?.debug?.code, 'ER_DUP_ENTRY', 'the client puts the database code under context.debug');
  assert.equal(error.debug, undefined, 'and not under error.debug');
  assert.doesNotMatch(error.message, /Duplicate entry/);
  assert.equal(store.sql.isDuplicateEntry(error), true);
});

test('errors that are not a duplicate key are never taken for one, and the writes that expect a duplicate rethrow them', async () => {
  use(() => {
    throw failure();
  });
  const error = await store.sql.run('SELECT 1').catch((caught) => caught);
  assert.equal(store.sql.isDuplicateEntry(error), false);
  assert.equal(store.sql.isDuplicateEntry(null), false);
  assert.equal(store.sql.isDuplicateEntry(new Error('Data too long for column')), false);
  await assert.rejects(store.items.attest({ issueId: '1', checkId: 'c', evidence: 'e', accountId: 'a' }));
  await assert.rejects(store.items.approve({ issueId: '1', reviewer: 'a', selfApproved: false, stamp: {} }));
  await assert.rejects(store.companionKeys.recordCompanionNonce('k', 'n'));
  await assert.rejects(store.companionKeys.addCompanionKey({ keyId: 'k', label: 'l', publicKey: 'p' }));
  await assert.rejects(store.notices.claimNotice({ clearanceId: 'c', issueId: '1', lessonId: 'l' }));
  await assert.rejects(store.lessons.addLessonSource({ lessonId: 'l', source: { issueId: '2' }, excerpt: 'x', accountId: 'a' }));
  await assert.rejects(store.lessons.createProposal({ proposal: { title: 't', statement: 's', checks: [] }, source: { issueId: '1' }, extractor: 'manual', components: [] }));
});

test('a duplicate is an answer where the key is the guard (attestation, approval, proposal, source, nonce, companion key) and an error where it is not (gateway registration)', async () => {
  use(() => {
    throw duplicate();
  });
  assert.deepEqual(await store.items.attest({ issueId: '1', checkId: 'c', evidence: 'e', accountId: 'a' }), { ok: false, code: 'ALREADY_ATTESTED' });
  assert.deepEqual(await store.lessons.addLessonSource({ lessonId: 'l', source: { issueId: '2' }, excerpt: 'x', accountId: 'a' }), { added: false, duplicate: true });
  assert.equal(await store.companionKeys.recordCompanionNonce('k', 'n'), false);
  const proposalCalls = use(({ q }) => {
    if (q.startsWith('INSERT INTO lessons')) throw duplicate();
    return changed(1);
  });
  const proposal = await store.lessons.createProposal({
    proposal: { title: 't', statement: 's', excerpt: 'x', checks: [{ kind: 'ATTESTATION', title: 'c' }] },
    source: { issueId: '1' },
    extractor: 'rules',
    components: ['payments-db'],
  });
  assert.deepEqual(proposal, { created: false, duplicate: true });
  assert.equal(proposalCalls.length, 1, 'a duplicate proposal writes no components or checks');
  const approveCalls = use(({ q }) => (q.startsWith('INSERT INTO clearances') ? Promise.reject(duplicate()) : changed(0)));
  assert.deepEqual(await store.items.approve({ issueId: '1', reviewer: 'a', selfApproved: false, stamp: {} }), { ok: false, code: 'CONCURRENT_APPROVAL' });
  assert.equal(approveCalls.length, 2);
  let existing = null;
  use(({ q }) => {
    if (q.startsWith('INSERT INTO companion_keys')) throw duplicate();
    existing = { key_id: 'k', label: 'old', public_key: 'p', created_at: '2026-11-01 10:00:00', revoked_at: '2026-11-02 10:00:00', requests: 3 };
    return select([existing]);
  });
  const key = await store.companionKeys.addCompanionKey({ keyId: 'k', label: 'new', publicKey: 'p' });
  assert.equal(key.added, false);
  assert.equal(key.existing.revokedAt, '2026-11-02T10:00:00.000Z', 'a revoked key is reported as it is, never re-added');
  use(() => {
    throw duplicate();
  });
  await assert.rejects(store.gateways.addGateway({ gatewayId: 'g', name: 'n', kind: 'local', publicKey: 'p' }), 'a second gateway with the same ID is an error, not a silent success');
});

// --- Two writers between statements --------------------------------------------

const overrideModel = (rows) => ({ q, params }) => {
  if (q.startsWith('UPDATE review_overrides SET consumed_at')) {
    const [from, to, id] = params;
    const row = rows.get(id);
    const where = whereOf(q);
    if (!row || (/consumed_at IS NULL/.test(where) && row.consumed_at) || (/revoked_at IS NULL/.test(where) && row.revoked_at)) return changed(0);
    Object.assign(row, { consumed_at: 'now', consumed_from: from, consumed_to: to });
    return changed(1);
  }
  if (q.startsWith('UPDATE review_overrides SET revoked_at')) {
    const [by, id] = params;
    const row = rows.get(id);
    const where = whereOf(q);
    if (!row || (/consumed_at IS NULL/.test(where) && row.consumed_at) || (/revoked_at IS NULL/.test(where) && row.revoked_at)) return changed(0);
    Object.assign(row, { revoked_at: 'now', revoked_by: by });
    return changed(1);
  }
  throw new Error(`unexpected statement: ${q}`);
};

test('an override is used up by exactly one of several transitions that reach the gate at once', async () => {
  const rows = new Map([['o1', { consumed_at: null, revoked_at: null }]]);
  use(overrideModel(rows));
  const results = await Promise.all(Array.from({ length: 6 }, (_, index) => store.overrides.consumeOverride('o1', { from: '1', to: String(index) })));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await store.overrides.consumeOverride('o1', { from: '1', to: '9' }), false, 'and never again later');
});

test('a revoked override cannot be used, a used one cannot be revoked, and of a revoke and a use at once exactly one wins', async () => {
  const rows = new Map([
    ['revoked', { consumed_at: null, revoked_at: 'then' }],
    ['used', { consumed_at: 'then', revoked_at: null }],
    ['race', { consumed_at: null, revoked_at: null }],
  ]);
  use(overrideModel(rows));
  assert.equal(await store.overrides.consumeOverride('revoked', {}), false);
  assert.equal(await store.overrides.revokeOverride('used', 'admin'), false);
  const [used, revoked] = await Promise.all([store.overrides.consumeOverride('race', {}), store.overrides.revokeOverride('race', 'admin')]);
  assert.equal(Number(used) + Number(revoked), 1);
});

test('an override whose stored knowledge versions cannot be read does not stand once a component has a lesson', async () => {
  use(() => select([{ id: 'o1', issue_id: '1', reason: 'r', code_at_grant: 'CHECKS_OPEN', versions_json: '{"payments-db": 2', granted_at: '2026-11-20 10:00:00', expires_at: '2026-11-21 10:00:00' }]));
  const override = await store.overrides.latestOverride('1');
  assert.deepEqual(override.versions, {});
  assert.equal(standingOverride(override, { 'payments-db': 2 }, Date.parse('2026-11-20T12:00:00Z')).override, null);
});

const capModel = (days) => ({ q, params }) => {
  if (q.startsWith('INSERT INTO ai_daily_usage')) {
    const [day] = params;
    if (!days.has(day)) days.set(day, 0);
    else if (!/ON DUPLICATE KEY UPDATE/.test(q)) throw duplicate();
    return changed(1);
  }
  if (q.startsWith('UPDATE ai_daily_usage SET used = used + 1')) {
    const [day, limit] = params;
    if (!days.has(day)) return changed(0);
    if (/used < \?/.test(whereOf(q)) && !(days.get(day) < limit)) return changed(0);
    days.set(day, days.get(day) + 1);
    return changed(1);
  }
  if (q.startsWith('SELECT used FROM ai_daily_usage')) return select(days.has(params[0]) ? [{ used: days.get(params[0]) }] : []);
  throw new Error(`unexpected statement: ${q}`);
};

test('of ten AI requests at once against a daily limit of three, exactly three take a slot, the first of the day included', async () => {
  const days = new Map();
  use(capModel(days));
  const results = await Promise.all(Array.from({ length: 10 }, () => store.aicap.reserveAiRequest('2026-11-21', 3)));
  assert.equal(results.filter(Boolean).length, 3);
  assert.equal(await store.aicap.aiUsedOn('2026-11-21'), 3);
  assert.equal(await store.aicap.aiUsedOn('2026-11-22'), 0, 'a day without a row reads as zero');
});

test('a daily limit of zero refuses every AI request, and a new day starts from zero', async () => {
  const days = new Map([['2026-11-21', 7]]);
  use(capModel(days));
  assert.equal(await store.aicap.reserveAiRequest('2026-11-21', 0), false);
  assert.equal(await store.aicap.reserveAiRequest('2026-11-21', 7), false);
  assert.equal(await store.aicap.reserveAiRequest('2026-11-22', 1), true);
  assert.equal(await store.aicap.reserveAiRequest('2026-11-22', 1), false);
});

// Lessons, components and checks, with the guards the statements carry.
const lessonModel = ({ lessons = {}, components = [], checks = [], sources = [], after = () => {} } = {}) => {
  const db = {
    lessons: new Map(Object.entries(lessons).map(([id, row]) => [id, { revision: 0, ...row }])),
    components: new Set(components),
    checks: [...checks],
    sources: new Set(sources),
  };
  const proposedGuard = (q) => /state = 'PROPOSED'/.test(whereOf(q));
  // A revision guard (v030) is the statement's last parameter.
  const revisionHolds = (q, lesson, params) => !/AND revision = \?/.test(q) || lesson?.revision === params.at(-1);
  db.handler = ({ q, params }) => {
    let out;
    if (q.startsWith('INSERT INTO lessons')) {
      const columns = q.slice(q.indexOf('(') + 1, q.indexOf(')')).split(',').map((column) => column.trim());
      const row = { state: 'PROPOSED', revision: 0 };
      let next = 0;
      for (const column of columns) {
        if (column === 'state') continue;
        row[column] = params[next++];
      }
      if (db.lessons.has(row.id)) throw duplicate();
      if (row.dedupe_key && [...db.lessons.values()].some((lesson) => lesson.dedupe_key === row.dedupe_key)) throw duplicate();
      db.lessons.set(row.id, row);
      out = changed(1);
    } else if (q.startsWith('INSERT INTO lesson_components')) {
      const [component, id] = params;
      const lesson = db.lessons.get(id);
      if (!lesson || (proposedGuard(q) && lesson.state !== 'PROPOSED') || !revisionHolds(q, lesson, params)) out = changed(0);
      else if (db.components.has(`${id}|${component}`)) throw duplicate();
      else {
        db.components.add(`${id}|${component}`);
        out = changed(1);
      }
    } else if (q.startsWith('INSERT INTO checks')) {
      const [checkId, , , title, , id] = params;
      const lesson = db.lessons.get(id);
      if (!lesson || (proposedGuard(q) && lesson.state !== 'PROPOSED') || !revisionHolds(q, lesson, params)) out = changed(0);
      else {
        db.checks.push({ id: checkId, lessonId: id, title });
        out = changed(1);
      }
    } else if (q.startsWith('UPDATE lessons SET title')) {
      const [title, statement, id] = params;
      const lesson = db.lessons.get(id);
      if (!lesson || (proposedGuard(q) && lesson.state !== 'PROPOSED') || !revisionHolds(q, lesson, params)) out = changed(0);
      else {
        Object.assign(lesson, { title, statement });
        if (/revision = revision \+ 1/.test(q)) lesson.revision += 1;
        out = changed(1);
      }
    } else if (q.startsWith('SELECT state, revision FROM lessons WHERE id = ?')) {
      const lesson = db.lessons.get(params[0]);
      out = select(lesson ? [{ state: lesson.state, revision: lesson.revision }] : []);
    } else if (q.startsWith('SELECT id, revision FROM lessons WHERE id IN')) {
      out = select(params.filter((id) => db.lessons.has(id)).map((id) => ({ id, revision: db.lessons.get(id).revision })));
    } else if (q.startsWith('DELETE FROM lesson_components')) {
      const id = params[0];
      const lesson = db.lessons.get(id);
      if ((/state = 'PROPOSED'/.test(q) && lesson?.state !== 'PROPOSED') || !revisionHolds(q, lesson, params)) out = changed(0);
      else {
        for (const key of [...db.components]) if (key.startsWith(`${id}|`)) db.components.delete(key);
        out = changed(1);
      }
    } else if (q.startsWith('DELETE FROM checks')) {
      const id = params[0];
      const lesson = db.lessons.get(id);
      if ((/state = 'PROPOSED'/.test(q) && lesson?.state !== 'PROPOSED') || !revisionHolds(q, lesson, params)) out = changed(0);
      else {
        db.checks = db.checks.filter((check) => check.lessonId !== id);
        out = changed(1);
      }
    } else if (q.startsWith("UPDATE lessons SET state = '")) {
      const target = q.match(/^UPDATE lessons SET state = '(\w+)'/)[1];
      const from = whereOf(q).match(/state = '(\w+)'/)?.[1];
      const id = params[1];
      const lesson = db.lessons.get(id);
      const needsParts = /EXISTS \(SELECT 1 FROM lesson_components/.test(q) && /EXISTS \(SELECT 1 FROM checks/.test(q);
      const hasParts = [...db.components].some((key) => key.startsWith(`${id}|`)) && db.checks.some((check) => check.lessonId === id);
      if (!lesson || (from && lesson.state !== from) || (needsParts && !hasParts) || !revisionHolds(q, lesson, params)) out = changed(0);
      else {
        lesson.state = target;
        out = changed(1);
      }
    } else if (q.startsWith('INSERT INTO lesson_sources')) {
      const [issueId, , , , , lessonId, notIssueId] = params;
      const lesson = db.lessons.get(lessonId);
      const guarded = /state = 'CONFIRMED'/.test(whereOf(q)) && /source_issue_id <> \?/.test(whereOf(q));
      if (!lesson || (guarded && (lesson.state !== 'CONFIRMED' || lesson.source_issue_id === notIssueId))) out = changed(0);
      else if (db.sources.has(`${lessonId}|${issueId}`)) throw duplicate();
      else {
        db.sources.add(`${lessonId}|${issueId}`);
        out = changed(1);
      }
    } else {
      throw new Error(`unexpected statement: ${q}`);
    }
    after(q, db);
    return out;
  };
  return db;
};

const componentsOf = (db, id) => [...db.components].filter((key) => key.startsWith(`${id}|`)).map((key) => key.slice(id.length + 1)).sort();
const checkTitlesOf = (db, id) => db.checks.filter((check) => check.lessonId === id).map((check) => check.title).sort();

test('a lesson is confirmed only while proposed and only with at least one component and one check, so a proposal cut short cannot be confirmed empty', async () => {
  const db = lessonModel({ lessons: { bare: { state: 'PROPOSED' }, halfway: { state: 'PROPOSED' }, whole: { state: 'PROPOSED' } }, components: ['halfway|payments-db', 'whole|payments-db'], checks: [{ id: 'c1', lessonId: 'whole', title: 'x' }] });
  use(db.handler);
  assert.equal(await store.lessons.transitionLesson('bare', 'confirm', 'a', 0), false);
  assert.equal(await store.lessons.transitionLesson('halfway', 'confirm', 'a', 0), false, 'components without checks: not confirmable');
  assert.equal(await store.lessons.transitionLesson('whole', 'confirm', 'a', 0), true);
  assert.equal(await store.lessons.transitionLesson('whole', 'confirm', 'a', 0), false, 'a second confirmation changes nothing');
  await assert.rejects(store.lessons.transitionLesson('whole', 'delete', 'a'), /Unknown lesson action/);
});

test('of a confirm and a reject pressed at once on one proposal exactly one wins, and of two retirements of one lesson exactly one', async () => {
  const db = lessonModel({ lessons: { l1: { state: 'PROPOSED' }, l2: { state: 'CONFIRMED' } }, components: ['l1|db'], checks: [{ id: 'c', lessonId: 'l1', title: 't' }] });
  use(db.handler);
  const [confirmed, rejected] = await Promise.all([store.lessons.transitionLesson('l1', 'confirm', 'a', 0), store.lessons.transitionLesson('l1', 'reject', 'b')]);
  assert.equal(Number(confirmed) + Number(rejected), 1);
  const retired = await Promise.all([store.lessons.transitionLesson('l2', 'retire', 'a'), store.lessons.transitionLesson('l2', 'retire', 'b')]);
  assert.equal(retired.filter(Boolean).length, 1, 'two replacements confirmed at once retire the lesson they replace once');
});

test('a confirmation is for the revision the confirmer was shown: an edit saved since makes it STALE and confirms nothing, and without a whole revision the store refuses before it writes', async () => {
  const db = lessonModel({ lessons: { l1: { state: 'PROPOSED', revision: 2 } }, components: ['l1|db'], checks: [{ id: 'c', lessonId: 'l1', title: 't' }] });
  const calls = use(db.handler);
  // Shown revision 1, an edit saved revision 2 meanwhile.
  assert.equal(await store.lessons.transitionLesson('l1', 'confirm', 'a', 1), store.lessons.STALE);
  assert.equal(db.lessons.get('l1').state, 'PROPOSED');
  const [confirm] = calls;
  assert.match(confirm.q, /^UPDATE lessons SET state = 'CONFIRMED'.* AND revision = \?$/);
  assert.equal(confirm.params.at(-1), 1);
  // A newer revision than stored is no more a match than an older one.
  assert.equal(await store.lessons.transitionLesson('l1', 'confirm', 'a', 3), store.lessons.STALE);
  assert.equal(await store.lessons.transitionLesson('l1', 'confirm', 'a', 2), true);
  assert.equal(db.lessons.get('l1').state, 'CONFIRMED');
  // Confirmed meanwhile is not STALE: the state changed, not the wording.
  assert.equal(await store.lessons.transitionLesson('l1', 'confirm', 'a', 2), false);
  use(db.handler);
  for (const revision of [undefined, null, -1, 1.5, '2', Number.NaN, Infinity, 2 ** 53]) {
    await assert.rejects(store.lessons.transitionLesson('l1', 'confirm', 'a', revision), /revision/, String(revision));
  }
  assert.equal(state.calls.length, 0);
  // Reject and retire do not name a revision.
  const db2 = lessonModel({ lessons: { p: { state: 'PROPOSED', revision: 5 }, c: { state: 'CONFIRMED', revision: 5 } } });
  const plain = use(db2.handler);
  assert.equal(await store.lessons.transitionLesson('p', 'reject', 'a'), true);
  assert.equal(await store.lessons.transitionLesson('c', 'retire', 'a'), true);
  assert.ok(plain.every(({ q }) => !/revision/.test(q)), 'reject and retire are not guarded by the revision');
});

test('the same incident linked twice at once as a further source of a lesson is stored once; a lesson not confirmed, or its own incident, gets nothing', async () => {
  const db = lessonModel({ lessons: { l1: { state: 'CONFIRMED', source_issue_id: '100' }, l2: { state: 'RETIRED', source_issue_id: '100' } } });
  use(db.handler);
  const link = (lessonId, issueId) => store.lessons.addLessonSource({ lessonId, source: { issueId, issueKey: `OPS-${issueId}` }, excerpt: 'quote', accountId: 'a' });
  const results = await Promise.all([link('l1', '200'), link('l1', '200'), link('l1', '200')]);
  assert.equal(results.filter((result) => result.added).length, 1);
  assert.equal(results.filter((result) => result.duplicate).length, 2);
  assert.deepEqual(await link('l1', '100'), { added: false }, 'the incident the lesson was learned from is not a further one');
  assert.deepEqual(await link('l2', '300'), { added: false }, 'a retired lesson gains no source');
  assert.equal(db.sources.size, 1);
});

test('the same proposal stored twice at once from one incident is created once, and only the created one gets components and checks', async () => {
  const db = lessonModel();
  use(db.handler);
  const create = () => store.lessons.createProposal({
    proposal: { title: 'Set lock_timeout', statement: 'Every migration sets lock_timeout.', excerpt: 'Every migration sets lock_timeout.', checks: [{ kind: 'ATTESTATION', title: 'lock_timeout set' }] },
    source: { issueId: '100', issueKey: 'OPS-12' },
    extractor: 'rules',
    components: ['payments-db'],
    accountId: 'a',
  });
  const results = await Promise.all([create(), create()]);
  assert.equal(results.filter((result) => result.created).length, 1);
  assert.deepEqual(results.find((result) => !result.created), { created: false, duplicate: true });
  const [{ id }] = results.filter((result) => result.created);
  assert.deepEqual(componentsOf(db, id), ['payments-db']);
  assert.deepEqual(checkTitlesOf(db, id), ['lock_timeout set']);
  assert.equal(db.checks.length, 1);
});

test('editing a proposal never writes components or checks once the lesson has left PROPOSED', async () => {
  const db = lessonModel({ lessons: { l1: { state: 'CONFIRMED' } }, components: ['l1|db'], checks: [{ id: 'c', lessonId: 'l1', title: 'old' }] });
  use(db.handler);
  assert.equal(await store.lessons.updateProposal('l1', { title: 'new', statement: 'new', components: ['other'], checks: [{ kind: 'ATTESTATION', title: 'new' }] }, 0), false);
  assert.deepEqual(componentsOf(db, 'l1'), ['db']);
  assert.deepEqual(checkTitlesOf(db, 'l1'), ['old']);
});

test('an edit saved while another person confirms the proposal either keeps every check it saved or says it was not saved', async () => {
  // The confirm lands after the edit's first check: the proposal then has a
  // component and a check, so the guarded confirm passes, and the edit's
  // second check is refused by its own guard without the edit noticing.
  let confirmed = false;
  const db = lessonModel({
    lessons: { l1: { state: 'PROPOSED' } },
    components: ['l1|payments-db'],
    checks: [{ id: 'c0', lessonId: 'l1', title: 'old check' }],
    after: (q, model) => {
      if (!confirmed && q.startsWith('INSERT INTO checks')) {
        confirmed = true;
        model.lessons.get('l1').state = 'CONFIRMED';
      }
    },
  });
  use(db.handler);
  const saved = await store.lessons.updateProposal('l1', {
    title: 'Migrations set lock_timeout and statement_timeout',
    statement: 'Both timeouts are set.',
    components: ['payments-db'],
    checks: [{ kind: 'ATTESTATION', title: 'lock_timeout set' }, { kind: 'ATTESTATION', title: 'statement_timeout set' }],
  }, 0);
  const stored = checkTitlesOf(db, 'l1');
  assert.ok(!saved || stored.length === 2, `the edit reported saved=${saved} but the confirmed lesson has the checks ${JSON.stringify(stored)}`);
  // Without transactions the rows written before the confirmation stay (the
  // revision of v030 orders edits, not an edit and a confirmation); what is
  // pinned is that the edit is not reported as saved.
  assert.equal(saved, false);
});

test('an edit whose every component and check was written is reported as saved', async () => {
  const db = lessonModel({ lessons: { l1: { state: 'PROPOSED' } }, components: ['l1|old'], checks: [{ id: 'c0', lessonId: 'l1', title: 'old' }] });
  use(db.handler);
  assert.equal(await store.lessons.updateProposal('l1', { title: 'A', statement: 'A', components: ['cache', 'db'], checks: [{ kind: 'ATTESTATION', title: 'one' }, { kind: 'ATTESTATION', title: 'two' }] }, 0), true);
  assert.deepEqual(componentsOf(db, 'l1'), ['cache', 'db']);
  assert.deepEqual(checkTitlesOf(db, 'l1'), ['one', 'two']);
});

const EDIT_A = { title: 'A', statement: 'A', components: ['cache', 'api'], checks: [{ kind: 'ATTESTATION', title: 'check A1' }, { kind: 'ATTESTATION', title: 'check A2' }] };
const EDIT_B = { title: 'B', statement: 'B', components: ['payments-db'], checks: [{ kind: 'ATTESTATION', title: 'check B' }] };
const AS_A = { title: 'A', components: ['api', 'cache'], checks: ['check A1', 'check A2'] };
const AS_B = { title: 'B', components: ['payments-db'], checks: ['check B'] };
const lessonAsStored = (db, id) => ({ title: db.lessons.get(id).title, components: componentsOf(db, id), checks: checkTitlesOf(db, id) });

test('two edits of one proposal saved at once leave the lesson as one of the two edits, not a mix of both: one is saved, the other is STALE', async () => {
  const db = lessonModel({ lessons: { l1: { state: 'PROPOSED', title: 'old' } }, components: ['l1|old'], checks: [{ id: 'c0', lessonId: 'l1', title: 'old' }] });
  use(db.handler);
  const results = await Promise.all([store.lessons.updateProposal('l1', EDIT_A, 0), store.lessons.updateProposal('l1', EDIT_B, 0)]);
  assert.deepEqual([...results].sort(), [store.lessons.STALE, true].sort(), JSON.stringify(results));
  assert.deepEqual(lessonAsStored(db, 'l1'), results[0] === true ? AS_A : AS_B);
  assert.equal(db.lessons.get('l1').revision, 1);
});

test('an edit made on the revision another edit is still writing overtakes it: the earlier one stops writing and is STALE, the lesson is the later edit only', async () => {
  // A claims revision 0 → 1; B, made on revision 1, claims 1 → 2 while A is
  // still writing its parts. A's remaining deletes and inserts carry
  // revision 1 and are refused; B's delete removes what A had written.
  const db = lessonModel({ lessons: { l1: { state: 'PROPOSED', title: 'old' } }, components: ['l1|old'], checks: [{ id: 'c0', lessonId: 'l1', title: 'old' }] });
  use(db.handler);
  const [a, b] = await Promise.all([store.lessons.updateProposal('l1', EDIT_A, 0), store.lessons.updateProposal('l1', EDIT_B, 1)]);
  assert.equal(b, true);
  assert.equal(a, store.lessons.STALE);
  assert.deepEqual(lessonAsStored(db, 'l1'), AS_B);
  assert.equal(db.lessons.get('l1').revision, 2);
});

test('of many edits of one revision saved at once exactly one is saved, and the lesson carries that edit alone', async () => {
  const db = lessonModel({ lessons: { l1: { state: 'PROPOSED', title: 'old' } } });
  use(db.handler);
  const edits = Array.from({ length: 5 }, (_, index) => ({ title: `T${index}`, statement: 'S', components: [`c${index}`], checks: [{ kind: 'ATTESTATION', title: `k${index}` }] }));
  const results = await Promise.all(edits.map((edit) => store.lessons.updateProposal('l1', edit, 0)));
  assert.equal(results.filter((result) => result === true).length, 1);
  assert.equal(results.filter((result) => result === store.lessons.STALE).length, 4);
  const winner = results.indexOf(true);
  assert.deepEqual(lessonAsStored(db, 'l1'), { title: `T${winner}`, components: [`c${winner}`], checks: [`k${winner}`] });
});

test('an edit made on an older revision is STALE and writes nothing: not the title, not a component, not a check', async () => {
  const db = lessonModel({ lessons: { l1: { state: 'PROPOSED', title: 'theirs', revision: 3 } }, components: ['l1|db'], checks: [{ id: 'c0', lessonId: 'l1', title: 'their check' }] });
  const calls = use(db.handler);
  assert.equal(await store.lessons.updateProposal('l1', EDIT_A, 2), store.lessons.STALE);
  assert.deepEqual(lessonAsStored(db, 'l1'), { title: 'theirs', components: ['db'], checks: ['their check'] });
  assert.equal(db.lessons.get('l1').revision, 3);
  assert.deepEqual(calls.map(({ q }) => q.split(' ')[0]), ['UPDATE', 'SELECT'], 'after the refused claim only the state is read');
  // A newer revision than stored is no more a match than an older one.
  assert.equal(await store.lessons.updateProposal('l1', EDIT_A, 4), store.lessons.STALE);
  // An edit without components and checks that was overtaken is STALE too.
  const overtaken = lessonModel({ lessons: { l2: { state: 'PROPOSED', title: 'old' } } });
  use(overtaken.handler);
  const [empty, full] = await Promise.all([
    store.lessons.updateProposal('l2', { title: 'E', statement: 'E', components: [], checks: [] }, 0),
    store.lessons.updateProposal('l2', EDIT_B, 1),
  ]);
  assert.deepEqual([empty, full], [store.lessons.STALE, true]);
  assert.deepEqual(lessonAsStored(overtaken, 'l2'), AS_B);
});

test('every statement of an edit carries the revision it claimed, and the store refuses an edit without a whole revision before it writes anything', async () => {
  const db = lessonModel({ lessons: { l1: { state: 'PROPOSED', revision: 7 } } });
  const calls = use(db.handler);
  assert.equal(await store.lessons.updateProposal('l1', EDIT_A, 7), true);
  const [claim, ...rest] = calls;
  assert.match(claim.q, /^UPDATE lessons SET title = \?, statement = \?, revision = revision \+ 1 WHERE id = \? AND state = 'PROPOSED' AND revision = \?$/);
  assert.equal(claim.params.at(-1), 7);
  for (const call of rest) {
    assert.match(call.q, /state = 'PROPOSED' AND revision = \?/, call.q);
    assert.equal(call.params.at(-1), 8, call.q);
  }
  use(db.handler);
  for (const revision of [undefined, null, -1, 1.5, '7', Number.NaN, Infinity, 2 ** 53]) {
    await assert.rejects(store.lessons.updateProposal('l1', EDIT_B, revision), /revision/, String(revision));
  }
  assert.equal(state.calls.length, 0);
  assert.deepEqual(lessonAsStored(db, 'l1'), AS_A);
});

test('a new proposal is created without naming the revision, so drafting keeps working while v030 is still pending, and starts at revision 0', async () => {
  const db = lessonModel();
  const calls = use(db.handler);
  const { id } = await store.lessons.createProposal({
    proposal: { title: 'T', statement: 'S', excerpt: 'S', checks: [{ kind: 'ATTESTATION', title: 'k' }] },
    source: { issueId: '100', issueKey: 'OPS-12' },
    extractor: 'rules',
    components: ['db'],
    accountId: 'a',
  });
  assert.ok(calls.every(({ q }) => !/revision/.test(q)), 'no statement of createProposal names the revision');
  assert.deepEqual(await store.lessons.revisionsOf([id, 'missing']), new Map([[id, 0]]));
  assert.deepEqual(await store.lessons.revisionsOf([]), new Map());
});

const clearanceModel = (rows = []) => {
  const db = { rows };
  db.handler = ({ q, params }) => {
    if (q.startsWith('UPDATE clearances SET active = NULL')) {
      const [reason, by, issueId, id] = params;
      const byId = /AND id = \?/.test(whereOf(q));
      let count = 0;
      for (const row of db.rows) {
        if (row.issue_id === issueId && (!/active = 1/.test(whereOf(q)) || row.active === 1) && (!byId || row.id === id)) {
          Object.assign(row, { active: null, ended_reason: reason, ended_by: by });
          count += 1;
        }
      }
      return changed(count);
    }
    if (q.startsWith('INSERT INTO clearances')) {
      const [id, issueId, reviewer, self, stamp] = params;
      if (db.rows.some((row) => row.issue_id === issueId && row.active === 1)) throw duplicate();
      db.rows.push({ id, issue_id: issueId, reviewer, self_approved: self, stamp_json: stamp, active: 1 });
      return changed(1);
    }
    if (q.startsWith('SELECT id, reviewer, self_approved, stamp_json, approved_at FROM clearances')) {
      return select(db.rows.filter((row) => row.issue_id === params[0] && row.active === 1));
    }
    throw new Error(`unexpected statement: ${q}`);
  };
  return db;
};

test('of five approvals of one work item at once at most one stays active, and every one that lost says CONCURRENT_APPROVAL', async () => {
  const db = clearanceModel([{ id: 'old', issue_id: '1', active: 1, stamp_json: '{}' }]);
  use(db.handler);
  const results = await Promise.all(['r1', 'r2', 'r3', 'r4', 'r5'].map((reviewer) => store.items.approve({ issueId: '1', reviewer, selfApproved: false, stamp: { components: { db: 1 }, lessons: [], attestations: [] } })));
  assert.equal(db.rows.filter((row) => row.active === 1).length, 1);
  assert.ok(results.some((result) => result.ok));
  for (const result of results.filter((entry) => !entry.ok)) assert.equal(result.code, 'CONCURRENT_APPROVAL');
  assert.equal(db.rows.find((row) => row.id === 'old').ended_reason, 'SUPERSEDED');
});

test('an approval whose insert fails leaves the work item with no active approval, so the gate stays closed', async () => {
  const db = clearanceModel([{ id: 'old', issue_id: '1', active: 1, stamp_json: '{}' }]);
  use((call) => (call.q.startsWith('INSERT INTO clearances') ? Promise.reject(failure()) : db.handler(call)));
  await assert.rejects(store.items.approve({ issueId: '1', reviewer: 'r', selfApproved: false, stamp: {} }));
  use(db.handler);
  assert.equal(await store.items.activeClearance('1'), null);
});

test('a send-back ends the expired approval it judged, and leaves alone one approved in the meantime', async () => {
  const db = clearanceModel([
    { id: 'old', issue_id: '1', active: null, ended_reason: 'SUPERSEDED', stamp_json: '{}' },
    { id: 'new', issue_id: '1', active: 1, stamp_json: '{}' },
  ]);
  use(db.handler);
  assert.equal(await store.items.endClearanceById({ issueId: '1', id: 'old', reason: 'SENT_BACK', accountId: 'r' }), false);
  assert.equal(db.rows.find((row) => row.id === 'new').active, 1, 'the newer approval stays');
  assert.equal(await store.items.endClearanceById({ issueId: '1', id: 'new', reason: 'SENT_BACK', accountId: 'r' }), true);
  assert.equal(db.rows.find((row) => row.id === 'new').ended_reason, 'SENT_BACK');
  assert.equal(db.rows.find((row) => row.id === 'old').ended_reason, 'SUPERSEDED', 'an ended row is not ended again');
  assert.equal(await store.items.activeClearance('1'), null);
  // Revoke names no ID and ends whichever approval is active, as before.
  db.rows.push({ id: 'third', issue_id: '1', active: 1, stamp_json: '{}' });
  assert.equal(await store.items.endClearance({ issueId: '1', reason: 'REVOKED', accountId: 'r' }), true);
  assert.equal(db.rows.find((row) => row.id === 'third').ended_reason, 'REVOKED');
});

test('the stamp an approval stores is read back exactly, and a stamp that cannot be parsed reads as empty so every lesson looks new', async () => {
  const db = clearanceModel();
  use(db.handler);
  const stamp = { components: { 'pay"db\\x': 3, 'café': 1 }, lessons: ['L1', 'L2'], attestations: [{ checkId: 'C1', evidence: "it's done" }] };
  const { ok } = await store.items.approve({ issueId: '7', reviewer: 'r', selfApproved: true, stamp });
  assert.equal(ok, true);
  const read = await store.items.activeClearance('7');
  assert.deepEqual(read.stamp, stamp);
  assert.equal(read.selfApproved, true);
  db.rows[0].stamp_json = '{"components":';
  assert.deepEqual((await store.items.activeClearance('7')).stamp, { components: {}, lessons: [], attestations: [] });
});

test('an attestation of one check stored twice at once is active once', async () => {
  const active = new Set();
  use(({ q, params }) => {
    if (!q.startsWith('INSERT INTO attestations')) throw new Error(q);
    const key = `${params[1]}|${params[2]}`;
    if (active.has(key)) throw duplicate();
    active.add(key);
    return changed(1);
  });
  const results = await Promise.all([1, 2, 3].map(() => store.items.attest({ issueId: '1', checkId: 'C1', evidence: 'e', accountId: 'a' })));
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(results.filter((result) => result.code === 'ALREADY_ATTESTED').length, 2);
});

test('an expiry notice is claimed by one of several jobs at once; a fresh claim is not taken over, a stale one is, and a sent notice is never released', async () => {
  const notices = new Map();
  const calls = use(({ q, params }) => {
    if (q.startsWith('INSERT INTO expiry_notices')) {
      if (notices.has(params[0])) throw duplicate();
      notices.set(params[0], { state: 'PENDING', stale: false });
      return changed(1);
    }
    if (q.startsWith('UPDATE expiry_notices SET lesson_id')) {
      const row = notices.get(params[1]);
      const guarded = /state = 'PENDING'/.test(q) && /claimed_at < NOW\(\) - INTERVAL \d+ MINUTE/.test(q);
      if (!row || (guarded && (row.state !== 'PENDING' || !row.stale))) return changed(0);
      row.stale = false;
      return changed(1);
    }
    if (q.startsWith("UPDATE expiry_notices SET state = 'SENT'")) {
      notices.get(params[1]).state = 'SENT';
      return changed(1);
    }
    if (q.startsWith('DELETE FROM expiry_notices')) {
      const row = notices.get(params[0]);
      if (row && (!/state = 'PENDING'/.test(q) || row.state === 'PENDING')) notices.delete(params[0]);
      return changed(1);
    }
    throw new Error(q);
  });
  const claims = await Promise.all([1, 2, 3].map(() => store.notices.claimNotice({ clearanceId: 'c1', issueId: '1', lessonId: 'L3' })));
  assert.equal(claims.filter(Boolean).length, 1);
  notices.get('c1').stale = true;
  const takeovers = await Promise.all([1, 2].map(() => store.notices.claimNotice({ clearanceId: 'c1', issueId: '1', lessonId: 'L3' })));
  assert.equal(takeovers.filter(Boolean).length, 1, 'a stale claim is taken over by one job');
  await store.notices.markNoticeSent('c1', '10001');
  await store.notices.releaseNotice('c1');
  assert.equal(notices.get('c1')?.state, 'SENT');
  assert.ok(calls.some((call) => call.q.includes("state = 'PENDING'") && call.q.startsWith('DELETE')));
});

// The reference vector of the gateway (test/core/gateway.test.mjs).
const GATEWAY_ROW = { gateway_id: 'gw-test-1', name: 'Laptops', kind: 'local', public_key: 'A6EHv_POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg', revoked_at: null };
const SIGNED = {
  tool: 'propose-lessons',
  now: 1762600000 * 1000,
  payload: {
    issueKey: 'PAY-4',
    route: 'host-local',
    model: 'qwen2.5:7b-instruct',
    attestation: 'v2.gw-test-1.1762600000.EBESExQVFhcYGRobHB0eHw.TTDgROTrXjn4mwanYBPST066fLFmu5xDsu6GdV1YalsWOKx7ejdkmmocPZV8VircYOEXWjhpabSrd0qq64MZCg',
  },
};

const gatewayModel = ({ nonceFails = null } = {}) => {
  const nonces = new Set();
  const handler = ({ q, params }) => {
    if (q.startsWith('SELECT gateway_id, name, kind, public_key, revoked_at FROM ai_gateways')) return select(params[0] === GATEWAY_ROW.gateway_id ? [GATEWAY_ROW] : []);
    if (q.startsWith('INSERT INTO ai_gateway_nonces')) {
      if (nonceFails) throw nonceFails;
      const key = params.join('|');
      if (nonces.has(key)) throw duplicate();
      nonces.add(key);
      return changed(1);
    }
    if (q.startsWith('UPDATE ai_gateways SET last_used_at') || q.startsWith('DELETE FROM ai_gateway_nonces')) return changed(1);
    throw new Error(q);
  };
  return { nonces, handler };
};

test('a signed gateway request counts once: the same signature again, or twice at once, is a replay', async () => {
  const model = gatewayModel();
  use(model.handler);
  assert.equal((await store.gateways.verifyAttestation(SIGNED)).status, 'valid');
  assert.deepEqual(await store.gateways.verifyAttestation(SIGNED), { status: 'invalid', reason: INVALID.REPLAYED, gatewayId: 'gw-test-1' });
  const fresh = gatewayModel();
  use(fresh.handler);
  const verdicts = await Promise.all([1, 2, 3].map(() => store.gateways.verifyAttestation(SIGNED)));
  assert.equal(verdicts.filter((verdict) => verdict.status === 'valid').length, 1);
  assert.equal(verdicts.filter((verdict) => verdict.reason === INVALID.REPLAYED).length, 2);
});

test('a database failure while recording a gateway nonce makes the request invalid, never valid', async () => {
  use(gatewayModel({ nonceFails: failure() }).handler);
  const verdict = await quietly(() => store.gateways.verifyAttestation(SIGNED));
  assert.deepEqual(verdict, { status: 'invalid', reason: INVALID.UNAVAILABLE });
});

test('a companion nonce recorded twice at once counts once', async () => {
  const nonces = new Set();
  use(({ params }) => {
    const key = params.join('|');
    if (nonces.has(key)) throw duplicate();
    nonces.add(key);
    return changed(1);
  });
  const results = await Promise.all([1, 2, 3].map(() => store.companionKeys.recordCompanionNonce('k1', 'nonce-nonce-nonce-nonc')));
  assert.equal(results.filter(Boolean).length, 1);
});

test('nonces are kept longer than any signature stays acceptable, so a replay cannot outlive its nonce', () => {
  // A signature is accepted while its time is within the skew of now, on
  // either side; its nonce must outlast both sides of that window.
  assert.ok(GATEWAY_NONCE_TTL * 60 >= 2 * MAX_SKEW_SECONDS);
  assert.ok(COMPANION_NONCE_TTL * 60 * 1000 >= 2 * MAX_SKEW_MS);
});

// --- Migrations ----------------------------------------------------------------

const enqueued = store.schema.migrations.getEnqueued();
const NAMES = store.schema.MIGRATION_NAMES;

test('migrations are numbered from v001 without a gap or a repeat, and the runner queues exactly the names the code checks for, in order', () => {
  assert.ok(NAMES.length >= 30);
  NAMES.forEach((name, index) => assert.match(name, new RegExp(`^v${String(index + 1).padStart(3, '0')}_[a-z0-9_]+$`)));
  assert.equal(new Set(NAMES).size, NAMES.length);
  assert.deepEqual(enqueued.map((migration) => migration.name), [...NAMES]);
  assert.equal(new Set(enqueued.map((migration) => migration.statement)).size, enqueued.length, 'no statement is queued twice under two names');
});

test('every migration is safe to run twice and writes no rows', () => {
  for (const { name, statement } of enqueued) {
    const text = statement.replace(/\s+/g, ' ').trim();
    assert.ok(
      /^CREATE TABLE IF NOT EXISTS \w+ \(/.test(text) ||
        /^ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS \w+ /.test(text) ||
        /^DROP TABLE IF EXISTS \w+$/.test(text) ||
        /^DELETE FROM \w+ WHERE /.test(text),
      `${name} is not idempotent: ${text.slice(0, 80)}`,
    );
    assert.doesNotMatch(text, /^(INSERT|UPDATE|REPLACE)\b/, `${name} writes rows`);
    assert.equal(text.split(';').filter((part) => part.trim()).length, 1, `${name} holds more than one statement`);
  }
});

test('no migration carries site data: no address, e-mail, account ID, project key or work item key', () => {
  for (const { name, statement } of enqueued) {
    assert.doesNotMatch(statement, /https?:\/\/|@|atlassian\.net|\.com\b/i, name);
    assert.doesNotMatch(statement, /\b\d{6}:[0-9a-f-]{8,}|\b[0-9a-f]{24}\b/i, `${name} holds something like an account ID`);
    assert.doesNotMatch(statement, /'[A-Z][A-Z0-9]+-\d+'/, `${name} names a work item`);
    for (const [, literal] of statement.matchAll(/'([^']*)'/g)) {
      assert.match(literal, /^[a-z]+\.[a-z]+$/, `${name} holds the literal '${literal}'`);
    }
  }
});

// The migration table and the DDL of the queued statements, in memory.
const migrationModel = ({ applied = [], failDdl = null, failCheckpoint = null } = {}) => {
  const db = { applied: [...applied], executed: [], tables: new Set(), columns: new Set() };
  db.handler = ({ q, params, ddl }) => {
    if (q.startsWith('CREATE TABLE IF NOT EXISTS __migrations')) return changed(0);
    if (q.startsWith('SELECT id, name, migratedAt FROM __migrations')) {
      return select(db.applied.map((name, index) => ({ id: index + 1, name, migratedAt: '2026-11-01T00:00:00.000Z' })));
    }
    if (!ddl && q.startsWith('INSERT INTO __migrations')) {
      if (failCheckpoint?.(params[0])) throw failure('ER_LOCK_WAIT_TIMEOUT');
      db.applied.push(params[0]);
      return changed(1);
    }
    const migration = enqueued.find((entry) => entry.statement.replace(/\s+/g, ' ').trim() === q);
    if (!migration) throw new Error(`unexpected statement: ${q}`);
    db.executed.push(migration.name);
    if (failDdl?.(migration.name)) throw failure('ER_PARSE_ERROR');
    let match = q.match(/^CREATE TABLE (IF NOT EXISTS )?(\w+)/);
    if (match) {
      if (db.tables.has(match[2]) && !match[1]) throw failure('ER_TABLE_EXISTS_ERROR');
      db.tables.add(match[2]);
    }
    match = q.match(/^ALTER TABLE (\w+) ADD COLUMN (IF NOT EXISTS )?(\w+)/);
    if (match) {
      if (db.columns.has(`${match[1]}.${match[3]}`) && !match[2]) throw failure('ER_DUP_FIELDNAME');
      db.columns.add(`${match[1]}.${match[3]}`);
    }
    return changed(0);
  };
  return db;
};

test('an installation several migrations behind reports schema-behind, and the runner then applies only the missing ones, in order, each checkpointed', async () => {
  const db = migrationModel({ applied: NAMES.slice(0, 25) });
  use(db.handler);
  pushed.length = 0;
  assert.equal(await ensureSchema(), false);
  assert.deepEqual(pushed, [{ body: { reason: 'schema-behind' } }]);
  const applied = await store.schema.migrations.run();
  assert.deepEqual(applied, NAMES.slice(25));
  assert.deepEqual(db.executed, NAMES.slice(25));
  assert.deepEqual(db.applied, [...NAMES]);
  pushed.length = 0;
  assert.equal(await ensureSchema(), true);
  assert.deepEqual(pushed, []);
  db.executed.length = 0;
  assert.deepEqual(await store.schema.migrations.run(), [], 'a second run applies nothing');
  assert.deepEqual(db.executed, []);
});

test('a migration that fails stops the chain: nothing after it runs, the ones before it stay applied, and the schema reads as behind', async () => {
  const db = migrationModel({ applied: NAMES.slice(0, 25), failDdl: (name) => name === NAMES[26] });
  use(db.handler);
  const error = await store.schema.migrations.run().catch((caught) => caught);
  assert.equal(error?.migrationName, NAMES[26]);
  assert.deepEqual(db.executed, [NAMES[25], NAMES[26]]);
  assert.deepEqual(db.applied, NAMES.slice(0, 26));
  pushed.length = 0;
  assert.equal(await ensureSchema(), false);
  assert.equal(pushed.length, 1);
});

test('a migration whose checkpoint failed after its statement ran is run again without error, because every statement is idempotent', async () => {
  let failOnce = true;
  const db = migrationModel({
    failCheckpoint: (name) => {
      if (name === NAMES[11] && failOnce) {
        failOnce = false;
        return true;
      }
      return false;
    },
  });
  use(db.handler);
  const error = await store.schema.migrations.run().catch((caught) => caught);
  assert.equal(error?.migrationName, NAMES[11]);
  assert.equal(db.applied.length, 11);
  const applied = await store.schema.migrations.run();
  assert.equal(applied[0], NAMES[11], 'the statement whose checkpoint failed runs again');
  assert.deepEqual(db.applied, [...NAMES]);
  assert.equal(db.executed.filter((name) => name === NAMES[11]).length, 2);
});

// --- Account IDs ---------------------------------------------------------------

const ACCOUNT_NAME = /(_by|^actor|^reviewer|^account_id|^assignee|^user_id|_account)$/;

// Every column of every table that is still there after all migrations.
const schemaColumns = () => {
  const columns = [];
  const dropped = new Set();
  for (const { statement } of enqueued) {
    const create = statement.match(/^CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*)\)$/);
    if (create) {
      for (const [, column, type] of create[2].matchAll(/^\s+(\w+) ([A-Z]+(?:\(\d+\))?)/gm)) {
        if (!['PRIMARY', 'UNIQUE', 'KEY'].includes(column)) columns.push({ table: create[1], column, type });
      }
    }
    const alter = statement.match(/^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) ([A-Z]+(?:\(\d+\))?)/);
    if (alter) columns.push({ table: alter[1], column: alter[2], type: alter[3] });
    const drop = statement.match(/^DROP TABLE IF EXISTS (\w+)$/);
    if (drop) dropped.add(drop[1]);
  }
  return columns.filter(({ table }) => !dropped.has(table));
};

test('every column that can hold an account ID, by its name or its type, in tables created or altered by any migration, is reported and erased', () => {
  const found = schemaColumns()
    .filter(({ table }) => table !== 'personal_data_reports')
    .filter(({ column, type }) => ACCOUNT_NAME.test(column) || type === 'VARCHAR(128)')
    .map(({ table, column }) => `${table}.${column}`);
  const listed = ACCOUNT_COLUMNS.map(({ table, column }) => `${table}.${column}`);
  assert.deepEqual([...new Set(found)].sort(), [...listed].sort());
  // Each listed time column exists in its table.
  const all = new Set(schemaColumns().map(({ table, column }) => `${table}.${column}`));
  for (const { table, at } of ACCOUNT_COLUMNS) assert.ok(all.has(`${table}.${at}`), `${table}.${at}`);
});

test('the tables that promise no account ID have no column for one', () => {
  const promise = ['gate_sightings', 'gate_runs', 'gate_bypasses', 'project_activity', 'expiry_notices', 'ai_daily_usage', 'ai_gateways', 'ai_gateway_nonces', 'companion_keys', 'companion_nonces', 'trigger_usage'];
  const columns = schemaColumns();
  for (const table of promise) {
    const own = columns.filter((column) => column.table === table);
    assert.ok(own.length > 0, `${table} exists`);
    for (const { column, type } of own) {
      assert.ok(!ACCOUNT_NAME.test(column) && type !== 'VARCHAR(128)', `${table}.${column} could hold an account ID`);
    }
  }
});

test('sightings, bypasses and project activity write only their own fields: an account ID next to them never reaches the database', async () => {
  const calls = use(() => changed(1));
  const accountId = '5b10ac8d82e05b22cc7d4ef5';
  await store.sightings.recordSighting({ ...sightingOf({ issueKey: 'PAY-4', projectId: '10001', transition: { from: { id: '1' }, to: { id: '3' } }, code: 'PASS', pass: true }), accountId, actor: accountId });
  await store.detector.recordBypass({ projectKey: 'PAY', fromStatus: '1', toStatus: '3', projectId: '10001', issueKey: 'PAY-4', accountId });
  await store.sightings.recordActivity({ projectKey: 'PAY', projectId: '10001', kind: 'approval', accountId });
  // A run of the gate writes two rows: the sighting and the run on that work item (v031).
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.ok(!call.params.includes(accountId), call.q);
    assert.doesNotMatch(call.q, new RegExp(accountId));
  }
  assert.match(calls[0].q, /^INSERT INTO gate_sightings/);
  assert.equal(calls[0].params.length, 7);
  assert.match(calls[1].q, /^INSERT INTO gate_runs/);
  assert.deepEqual(calls[1].params, ['PAY-4', '1', '3']);
  assert.equal(calls[2].params.length, 5);
  assert.equal(calls[3].params.length, 2);
});

test('erasing an account clears every listed column with the ID as a parameter, and keeps the report row when a step fails so the next run retries', async () => {
  const accountId = "557058:o'brien";
  const calls = use(() => changed(1));
  await store.personal.eraseAccount(accountId);
  assert.equal(calls.length, ACCOUNT_COLUMNS.length + 1);
  ACCOUNT_COLUMNS.forEach(({ table, column }, index) => {
    assert.equal(calls[index].q, `UPDATE ${table} SET ${column} = NULL WHERE ${column} = ?`);
    assert.deepEqual(calls[index].params, [accountId]);
  });
  assert.equal(calls.at(-1).q, 'DELETE FROM personal_data_reports WHERE account_id = ?');
  let count = 0;
  const failing = use(() => {
    count += 1;
    if (count === 4) throw failure();
    return changed(1);
  });
  await assert.rejects(store.personal.eraseAccount(accountId));
  assert.ok(!failing.some((call) => call.q.startsWith('DELETE FROM personal_data_reports')));
});

test('the accounts in use are read from every listed column in one statement', async () => {
  const calls = use(() => select([{ account_id: 'a1', first_at: '2026-11-01 08:00:00' }]));
  assert.deepEqual(await store.personal.accountsInUse(), [{ accountId: 'a1', firstAt: '2026-11-01T08:00:00.000Z' }]);
  assert.equal(calls.length, 1);
  for (const { table, column } of ACCOUNT_COLUMNS) assert.ok(calls[0].q.includes(`SELECT ${column} AS account_id`) && calls[0].q.includes(`FROM ${table} WHERE ${column} IS NOT NULL`), `${table}.${column}`);
});

// --- SQL built from parameters ---------------------------------------------------

// Every ${…} in the store's source, per file, as reviewed on 2026-11-21. Each
// is a column list, a placeholder list, a clamped number or a constant, or it
// is not inside SQL text at all (an error message, a parameter value, a hash
// input). A new interpolation fails here until someone has looked at it.
const REVIEWED_INTERPOLATIONS = {
  // providerAuditSince's limit is clamped like the others (Forge LLM calls).
  'audit.js': ['count', 'count', 'count', 'count', 'placeholders(lessonIds.length)'],
  'companionKeys.js': ['COLUMNS', 'COLUMNS', 'NONCE_TTL_MINUTES'],
  'detector.js': ['month'],
  'gateways.js': ['NONCE_TTL_MINUTES'],
  'lessonmap.js': ['count'],
  'lessons.js': [
    'placeholders(ids.length)', 'placeholders(ids.length)', 'sourceIssueId', 'String(excerpt).trim().toLowerCase()',
    "extra.map(([column]) => `, ${column}`).join('')", 'column', "extra.map(() => ', ?').join('')", 'action',
    'LESSON_COLUMNS', 'LESSON_COLUMNS', "LESSON_COLUMNS.split(',').map((column) => `l.${column.trim()}`).join(', ')", 'column.trim()',
    'placeholders(components.length)', 'placeholders(components.length)', 'placeholders(components.length)', 'LESSON_COLUMNS', 'count',
    'placeholders(lessonIds.length)', 'placeholders(lessonIds.length)', 'LESSON_COLUMNS', 'placeholders(lessonIds.length)',
    'placeholders(lessonIds.length)', 'placeholders(lessonIds.length)', 'placeholders(lessonIds.length)', 'placeholders(lessonIds.length)',
    'placeholders(lessonIds.length)',
  ],
  'notices.js': ["components.map(() => 'INSTR(stamp_json, ?) > 0').join(' OR ')", 'MAX_CANDIDATES + 1', 'STALE_CLAIM_MINUTES'],
  'overrides.js': ['OVERRIDE_HOURS'],
  'personal.js': [
    'column', 'at', 'table', 'column', "parts.join(' UNION ALL ')", "accountIds.map(() => '(?, NOW())').join(', ')",
    'placeholders(accountIds.length)', 'table', 'column', 'column',
  ],
  // The second keys.map is forgeLlmSettingsStored: placeholders for fixed keys.
  'settings.js': ['key', "keys.map(() => '?').join(', ')", "keys.map(() => '?').join(', ')", 'PRIVACY_PREFIX', 'projectId', 'PROJECT_ACCESS_PREFIX', 'projectId', 'PROJECT_ACCESS_PREFIX', 'projectId'],
  // GATE_RUN_KEEP_HOURS is a number constant of core/bypass.js (how long the gate's runs are kept).
  'sightings.js': ['GATE_RUN_KEEP_HOURS', 'column', 'column', 'column'],
};

const interpolations = (source) => {
  const found = [];
  for (let index = source.indexOf('${'); index !== -1; index = source.indexOf('${', index + 2)) {
    let depth = 1;
    let end = index + 2;
    while (end < source.length && depth > 0) {
      if (source[end] === '{') depth += 1;
      else if (source[end] === '}') depth -= 1;
      end += 1;
    }
    found.push(source.slice(index + 2, end - 1).trim());
  }
  return found;
};

test('every value interpolated into the store\'s source is one that was reviewed as safe; user data only ever travels as a bound parameter', () => {
  const dir = new URL('../../src/store/', import.meta.url);
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.js'))) {
    const found = interpolations(readFileSync(new URL(file, dir), 'utf8'));
    assert.deepEqual([...found].sort(), [...(REVIEWED_INTERPOLATIONS[file] ?? [])].sort(), file);
  }
});

test('lesson text, component names and keys with quotes reach the database as parameters, never as SQL text', async () => {
  const hostile = ["x'); DROP TABLE lessons; --", 'pay"db\\', "o'brien`", "1' OR '1'='1"];
  const calls = use(({ q }) => (q.startsWith('SELECT') ? select([]) : changed(1)));
  await store.lessons.createProposal({
    proposal: { title: hostile[0], statement: hostile[1], excerpt: hostile[2], checks: [{ kind: 'ATTESTATION', title: hostile[3] }] },
    source: { issueId: hostile[3], issueKey: hostile[2] },
    rationale: hostile[0],
    extractor: 'manual',
    components: [hostile[1], hostile[2]],
    accountId: hostile[2],
  });
  await store.lessons.updateProposal(hostile[3], { title: hostile[0], statement: hostile[1], components: [hostile[2]], checks: [] }, 0);
  await store.lessons.confirmedLessonsFor(hostile);
  await store.lessons.knowledgeVersions(hostile);
  await store.lessons.proposedLessonsFor(hostile, hostile[0]);
  await store.lessons.addLessonSource({ lessonId: hostile[0], source: { issueId: hostile[3] }, excerpt: hostile[1], accountId: hostile[2] });
  await store.notices.activeClearancesCovering(hostile);
  await store.items.attest({ issueId: hostile[3], checkId: hostile[0], evidence: hostile[1], accountId: hostile[2] });
  await store.settings.setPrivacyLevel(hostile[3], 'OPEN', hostile[2]);
  await store.settings.setProjectAccess(hostile[0], null, hostile[2]);
  await store.sightings.recordActivity({ projectKey: hostile[0], projectId: hostile[3], kind: 'approval' });
  await store.sightings.recordSighting({ projectKey: hostile[0], fromStatus: hostile[1], toStatus: hostile[2], projectId: hostile[3], code: 'X', pass: false, issueKey: hostile[0] });
  await store.sendbacks.addSendBack({ issueId: hostile[3], reviewer: hostile[2], reason: hostile[0], lessonId: hostile[1] });
  await store.overrides.addOverride({ issueId: hostile[3], grantedBy: hostile[2], reason: hostile[0], code: hostile[1], versions: { [hostile[1]]: 1 } });
  await store.audit.audit({ actor: hostile[2], action: hostile[0], detail: { evidence: hostile[1] } });
  assert.ok(calls.length > 20);
  for (const call of calls) {
    for (const text of hostile) assert.ok(!call.q.includes(text), `"${text}" inside: ${call.q.slice(0, 80)}`);
  }
  for (const text of hostile) assert.ok(calls.some((call) => call.params.some((param) => String(param).includes(text))), `"${text}" is bound somewhere`);
});

test('an unknown setting or activity kind is refused before any statement runs', async () => {
  const calls = use(() => changed(1));
  await assert.rejects(store.settings.setSetting('allowSelfApproval; DROP TABLE settings', true, 'a'), /Unknown setting/);
  await store.sightings.recordActivity({ projectKey: 'PAY', kind: 'approvals = 0, attestations' });
  await store.sightings.recordActivity({ projectKey: '', kind: 'approval' });
  assert.equal(calls.length, 0);
});

// --- Read limits -----------------------------------------------------------------

test('every capped read puts its clamped limit into the SQL text, whatever the caller passes', async () => {
  const calls = use(() => select([]));
  const limitOf = async (read) => {
    calls.length = 0;
    await read();
    return calls.map((call) => call.q.match(/LIMIT (\d+)$/)?.[1]).filter(Boolean).map(Number);
  };
  assert.deepEqual(await limitOf(() => store.audit.recentAudit(1e9)), [200]);
  assert.deepEqual(await limitOf(() => store.audit.recentAudit('5 OR 1=1')), [50]);
  assert.deepEqual(await limitOf(() => store.audit.recentAudit(-3)), [1]);
  assert.deepEqual(await limitOf(() => store.audit.recentAudit(Infinity)), [200]);
  assert.deepEqual(await limitOf(() => store.audit.auditSince('2026-11-01', 1e9)), [5001]);
  assert.deepEqual(await limitOf(() => store.audit.aiAccessSince('2026-11-01', '1; DELETE FROM audit_log')), [1]);
  assert.deepEqual(await limitOf(() => store.audit.aiAccessSince('2026-11-01', 1e9)), [5000]);
  assert.deepEqual(await limitOf(() => store.lessons.allLessons(1e9)), [1001]);
  assert.deepEqual(await limitOf(() => store.lessonmap.recentClearanceRows(1e9)), [2000]);
  assert.deepEqual(await limitOf(() => store.lessonmap.recentClearanceRows()), [500]);
  assert.deepEqual(await limitOf(() => store.notices.activeClearancesCovering(['payments-db'])), [501]);
});

test('the expiry candidates are cut in SQL and the cut is reported; a component with quotes is found in a stamp written by JSON.stringify', async () => {
  const component = 'pay"db\\x';
  const stamp = JSON.stringify({ components: { [component]: 2 }, lessons: [], attestations: [] });
  const rows = Array.from({ length: 501 }, (_, index) => ({ id: `c${index}`, issue_id: String(index), stamp_json: stamp }));
  use(({ q, params }) => {
    assert.match(q, /LIMIT 501$/);
    return select(rows.filter((row) => row.stamp_json.includes(params[0])));
  });
  const { clearances, capped } = await store.notices.activeClearancesCovering([component]);
  assert.equal(clearances.length, 500);
  assert.equal(capped, true);
  use(() => select([{ id: 'c1', issue_id: '1', stamp_json: '{"components":{"payments-db-2":1}}' }, { id: 'c2', issue_id: '2', stamp_json: 'not json' }]));
  assert.deepEqual(await store.notices.activeClearancesCovering(['payments-db']), { clearances: [], capped: false }, 'a prefilter hit that the stamp does not confirm, or a stamp that cannot be read, is no candidate');
});

// --- Settings ----------------------------------------------------------------------

test('a fresh installation without any setting row reads every default', async () => {
  use(() => select([]));
  assert.deepEqual(await store.settings.getSettings(), { ...store.settings.DEFAULT_SETTINGS });
  assert.equal(await store.settings.defaultPrivacyLevel(), 'FILTERED');
  assert.deepEqual(await store.settings.privacyLevels(), {});
  assert.equal(await store.settings.approverPermissionStored(), undefined);
  assert.equal(await store.settings.incidentMarkersStored(), undefined);
  assert.deepEqual(await store.settings.aiSettingsStored(), {});
});

test('switches whose stored JSON cannot be read fall back to their closed default, and rows of other keys never leak into the settings', async () => {
  use(() => select([
    { setting_key: 'allowSelfApproval', value_json: 'tru' },
    { setting_key: 'allowProjectAdminOverride', value_json: '{' },
    { setting_key: 'gateSubtasks', value_json: '' },
    { setting_key: 'detectBypasses', value_json: '"on' },
    { setting_key: 'privacy.project.10001', value_json: '"OPEN"' },
    { setting_key: 'companion.secret', value_json: '"s3cr3t"' },
  ]));
  const settings = await store.settings.getSettings();
  assert.equal(settings.allowSelfApproval, false);
  assert.equal(settings.allowProjectAdminOverride, false);
  assert.equal(settings.gateSubtasks, true);
  assert.equal(settings.detectBypasses, false);
  assert.deepEqual(Object.keys(settings).sort(), Object.keys(store.settings.DEFAULT_SETTINGS).sort());
});

test('AI controls, project access, the approver permission and the incident markers report a row they cannot read as UNREADABLE', async () => {
  use(({ q }) => {
    if (q.includes("LIKE 'aiAccess.project.%'")) return select([{ setting_key: 'aiAccess.project.10001', value_json: '{"rovo":' }]);
    if (q.includes('WHERE setting_key IN')) return select([{ setting_key: 'aiEnabled', value_json: 'nope' }]);
    return select([{ value_json: '[' }]);
  });
  assert.deepEqual(await store.settings.projectAccessStored(), { 10001: UNREADABLE });
  const ai = await store.settings.aiSettingsStored();
  assert.equal(Object.values(ai)[0], UNREADABLE);
  assert.equal(await store.settings.approverPermissionStored(), UNREADABLE);
  assert.equal(await store.settings.incidentMarkersStored(), UNREADABLE);
});

test('a project privacy level that is stored but not a level counts as SEALED', async () => {
  use(() => select([{ setting_key: 'privacy.project.10001', value_json: '"sealed"' }, { setting_key: 'privacy.project.10002', value_json: '42' }]));
  const levels = await store.settings.privacyLevels();
  assert.equal(levelOf(levels, '10001', 'OPEN'), 'SEALED');
  assert.equal(levelOf(levels, '10002', 'OPEN'), 'SEALED');
});

test('a project privacy level whose stored JSON cannot be read counts as SEALED, not as a project without a level', async () => {
  use(() => select([{ setting_key: 'privacy.project.10001', value_json: '"SEAL' }, { setting_key: 'privacy.project.10002', value_json: '' }]));
  const levels = await store.settings.privacyLevels();
  assert.equal(levels['10001'], UNREADABLE);
  assert.equal(levelOf(levels, '10001', 'OPEN'), 'SEALED');
  assert.equal(levelOf(levels, '10002', 'OPEN'), 'SEALED');
  assert.equal(levelOf(levels, '10003', 'OPEN'), 'OPEN', 'a project without a row still gets the default');
});

test('a default privacy level whose stored JSON cannot be read counts as SEALED, not as the built-in FILTERED, for the AI paths and the admin page alike', async () => {
  const calls = use(({ q }) => (q.startsWith('SELECT value_json') ? select([{ value_json: '"SEALED' }]) : select([{ setting_key: 'defaultPrivacyLevel', value_json: '"SEALED' }])));
  assert.equal(await store.settings.defaultPrivacyLevel(), 'SEALED');
  assert.deepEqual(calls[0].params, ['defaultPrivacyLevel'], 'read on its own key');
  assert.equal((await store.settings.getSettings()).defaultPrivacyLevel, 'SEALED');
  use(({ q }) => (q.startsWith('SELECT value_json') ? select([{ value_json: '"OPEN"' }]) : select([])));
  assert.equal(await store.settings.defaultPrivacyLevel(), 'OPEN');
  use(() => select([]));
  assert.equal(await store.settings.defaultPrivacyLevel(), 'FILTERED', 'no row: the built-in default');
});

// --- Rows the database returns in odd shapes ------------------------------------

test('counts and sums the database returns as strings, nulls or not at all read as numbers', async () => {
  use(({ q }) => {
    if (q.startsWith('SELECT invocations')) return select([]);
    if (q.startsWith('SELECT SUM')) return select([{ n: null }]);
    if (q.includes('GROUP BY lc.component')) return select([{ component: 'payments-db', version: '3' }]);
    if (q.includes('GROUP BY state')) return select([{ state: 'CONFIRMED', n: '2' }]);
    return select([]);
  });
  assert.deepEqual(await store.detector.invocationsOf('k', { day: '2026-11-21', month: '2026-11' }), { today: 0, month: 0 });
  assert.deepEqual(await store.lessons.knowledgeVersions(['payments-db', 'cache']), { 'payments-db': 3, cache: 0 });
  const stats = await import('../../src/store/stats.js');
  assert.deepEqual(await stats.counts(), { proposed: 0, confirmed: 2, approvals: 0, notices: 0 });
});

test('a lesson\'s parts that belong to no lesson asked for are ignored, and a check rule that cannot be read is no rule', async () => {
  use(({ q }) => {
    if (q.startsWith('SELECT id, state')) return select([{ id: 'L1', state: 'CONFIRMED', title: 't', statement: 's', extractor: 'rules', proposed_at: '2026-11-01 08:00:00' }]);
    if (q.startsWith('SELECT lesson_id, component')) return select([{ lesson_id: 'L1', component: 'db' }, { lesson_id: 'L9', component: 'stray' }]);
    if (q.startsWith('SELECT id, lesson_id, kind')) return select([{ id: 'C1', lesson_id: 'L1', kind: 'FIELD_RULE', title: 'x', rule_json: '{"type":' }]);
    return select([]);
  });
  const lesson = await store.lessons.getLesson('L1');
  assert.deepEqual(lesson.components, ['db']);
  assert.deepEqual(lesson.checks, [{ id: 'C1', kind: 'FIELD_RULE', title: 'x', rule: null }]);
  assert.equal(lesson.source, null);
});

test('an approval read for the lesson map whose stamp is JSON null or unreadable opens as an empty stamp, and a missing total falls back to the rows read', async () => {
  use(({ q }) => (q.startsWith('SELECT COUNT') ? select([]) : select([{ stamp_json: 'null', approved_at: null, active: '1' }, { stamp_json: '{', approved_at: null, active: null }])));
  const { clearances, total } = await store.lessonmap.recentClearanceRows();
  assert.deepEqual(clearances.map((row) => row.stamp), [{}, {}]);
  assert.deepEqual(clearances.map((row) => row.active), [true, false]);
  assert.equal(total, 2);
});
