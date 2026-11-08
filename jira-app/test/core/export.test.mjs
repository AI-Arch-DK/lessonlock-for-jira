import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeAudit } from '../../src/core/audit.js';
import {
  AUDIT_CSV_HEADER,
  auditCsv,
  csvCell,
  cut,
  EXPORT_LIMITS,
  exportAuditDetail,
  exportSince,
  lessonsExport,
  parseExportRequest,
} from '../../src/core/export.js';

const ACCOUNT = '5be24ad8b1653240376955d2';

test('only known exports and periods are accepted', () => {
  assert.deepEqual(parseExportRequest({ kind: 'audit', days: 90 }), { kind: 'audit', days: 90 });
  assert.deepEqual(parseExportRequest({ kind: 'audit' }), { kind: 'audit', days: 30 });
  assert.deepEqual(parseExportRequest({ kind: 'lessons', days: 5 }), { kind: 'lessons', days: null });
  assert.equal(parseExportRequest({ kind: 'audit', days: 5 }), null);
  assert.equal(parseExportRequest({ kind: 'audit', days: '30; DROP' }), null);
  assert.equal(parseExportRequest({ kind: 'settings' }), null);
  assert.equal(parseExportRequest(undefined), null);
});

test('the period starts whole days before now', () => {
  assert.equal(exportSince(new Date('2026-11-07T12:00:00Z'), 7).toISOString(), '2026-10-31T12:00:00.000Z');
});

test('CSV cells are quoted when needed and never start a formula', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(42), '42');
  assert.equal(csvCell('a, b'), '"a, b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('two\nlines'), '"two\nlines"');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-2'), "'-2");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
});

test('the audit CSV names roles and keys, never account IDs', () => {
  const entries = [
    { at: '2026-11-07T10:00:00.000Z', actor: ACCOUNT, action: 'CHECK_ATTESTED', issueId: '10003', detail: { check: 'Migration sets lock_timeout', lesson: 'Set lock_timeout', evidence: 'PR #12, line 4' } },
    { at: '2026-11-07T10:05:00.000Z', actor: null, action: 'CLEARANCE_EXPIRED', issueId: '10003', detail: { reason: 'KNOWLEDGE_CHANGED', versions: { 'payments-db': { before: 2, after: 3 } } } },
    { at: '2026-11-07T10:06:00.000Z', actor: null, action: 'AI_ACCESS', issueId: null, detail: { client: 'mcp', key: 'PAY-9', level: 'SEALED', decision: 'DENIED' } },
    { at: '2026-11-07T10:07:00.000Z', actor: null, action: 'LESSON_CONFIRMED', issueId: '10002', detail: { components: ['payments-db'] } },
  ];
  const { text, rows } = auditCsv(entries, { 10003: 'PAY-3' });
  assert.equal(rows, 4);
  assert.ok(!text.includes(ACCOUNT));
  const lines = text.trimEnd().split('\r\n');
  assert.equal(lines[0], AUDIT_CSV_HEADER.join(','));
  assert.equal(lines.length, 5);
  assert.match(lines[1], /^2026-11-07T10:00:00\.000Z,a person,Check attested,CHECK_ATTESTED,PAY-3,/);
  assert.match(lines[1], /evidence: PR #12/);
  assert.match(lines[2], /,the app,Approval expired,CLEARANCE_EXPIRED,PAY-3,/);
  assert.match(lines[3], /,an AI client,AI client request,AI_ACCESS,PAY-9,/);
  // A work item that cannot be looked up any more leaves the key empty; an
  // empty actor on a person's action is an erased account.
  assert.match(lines[4], /,a former user,Lesson confirmed,LESSON_CONFIRMED,,payments-db$/);
});

test('an empty period still has the header', () => {
  assert.deepEqual(auditCsv([]), { text: `${AUDIT_CSV_HEADER.join(',')}\r\n`, rows: 0 });
});

test('the lessons JSON keeps states, provenance and versions without accounts', () => {
  const lessons = [
    {
      id: 'L1', state: 'RETIRED', title: 'Set lock_timeout', statement: 'Every migration sets lock_timeout.', rationale: 'The table was locked.',
      source: { issueId: '10002', issueKey: 'PAY-2', field: 'description', excerpt: 'Every migration sets lock_timeout.' },
      extractor: 'rules-v1', components: ['payments-db'],
      checks: [{ id: 'C1', kind: 'ATTESTATION', title: 'Migration sets lock_timeout', rule: null }],
      proposedBy: ACCOUNT, proposedAt: '2026-11-06T14:19:14.000Z', confirmedBy: null, confirmedAt: '2026-11-06T14:19:34.000Z',
      rejectedBy: null, rejectedAt: null, retiredBy: ACCOUNT, retiredAt: '2026-11-07T09:00:00.000Z',
    },
    {
      id: 'L2', state: 'PROPOSED', title: 'Check replica lag', statement: 'Check replica lag before a backfill.', rationale: null,
      source: { issueId: '10004', issueKey: 'PAY-4', field: 'mcp', excerpt: null }, extractor: 'mcp', components: [],
      checks: [{ id: 'C2', kind: 'FIELD_RULE', title: 'Label "rollback-plan" is present', rule: { type: 'label', label: 'rollback-plan' } }],
      proposedBy: null, proposedAt: '2026-11-07T19:47:44.000Z', confirmedBy: null, confirmedAt: null, rejectedBy: null, rejectedAt: null, retiredBy: null, retiredAt: null,
    },
  ];
  const data = lessonsExport(lessons, {
    sources: new Map([['L1', [{ issueId: '10005', issueKey: 'PAY-5', excerpt: 'lock_timeout was missing again', addedAt: '2026-11-07T08:00:00.000Z' }]]]),
    links: new Map([['L1', { predecessor: null, successor: { id: 'L3', title: 'x', state: 'CONFIRMED' } }]]),
    grounding: new Map([['L2', 'not-found']]),
    versions: { 'payments-db': 3 },
    exportedAt: '2026-11-07T20:00:00.000Z',
  });
  assert.equal(data.format, 'lessonlock-lessons');
  assert.equal(data.lessonCount, 2);
  assert.equal(data.truncated, false);
  assert.equal(data.limit, EXPORT_LIMITS.lessons);
  assert.deepEqual(data.knowledgeVersions, { 'payments-db': 3 });
  const [retired, proposed] = data.lessons;
  assert.deepEqual(retired.source, { workItem: 'PAY-2', field: 'description', excerpt: 'Every migration sets lock_timeout.', extractor: 'rules-v1', page: null });
  assert.deepEqual(retired.furtherIncidents, [{ workItem: 'PAY-5', excerpt: 'lock_timeout was missing again', addedAt: '2026-11-07T08:00:00.000Z' }]);
  assert.equal(retired.replacedBy, 'L3');
  assert.deepEqual(retired.proposed, { at: '2026-11-06T14:19:14.000Z', by: 'a person' });
  assert.deepEqual(retired.confirmed, { at: '2026-11-06T14:19:34.000Z', by: 'a former user' });
  assert.equal(retired.rejected, null);
  assert.deepEqual(retired.checks, [{ kind: 'ATTESTATION', title: 'Migration sets lock_timeout', rule: null }]);
  assert.deepEqual(proposed.proposed, { at: '2026-11-07T19:47:44.000Z', by: 'an AI client' });
  // Grounding: known only for AI drafts since v015; null for rules and hand.
  assert.equal(proposed.grounded, false);
  assert.equal(proposed.groundingStatus, 'not-found');
  assert.equal(retired.grounded, null);
  assert.deepEqual(proposed.checks[0].rule, { type: 'label', label: 'rollback-plan' });
  assert.ok(!JSON.stringify(data).includes(ACCOUNT));
  // Check IDs are internal; the export names checks by kind, title and rule.
  assert.ok(!JSON.stringify(data).includes('"C1"'));
});

test('a read of one row more tells a cut', () => {
  assert.deepEqual(cut([1, 2, 3], 2), { rows: [1, 2], truncated: true });
  assert.deepEqual(cut([1, 2], 2), { rows: [1, 2], truncated: false });
});

test('the audit entry of an export says what, the period and the size', () => {
  const detail = exportAuditDetail({ kind: 'audit', days: 30, rows: 2000, truncated: true, text: 'ignored' });
  assert.deepEqual(detail, { kind: 'audit', days: 30, rows: 2000, truncated: true });
  assert.equal(describeAudit({ action: 'EXPORT', actor: ACCOUNT, detail }).detail, 'audit log as CSV, last 30 days; 2000 rows; cut at the limit');
  assert.equal(describeAudit({ action: 'EXPORT', actor: ACCOUNT, detail: { kind: 'lessons', days: null, rows: 12, truncated: false } }).detail, 'lessons as JSON; 12 lessons');
  assert.equal(describeAudit({ action: 'EXPORT', actor: ACCOUNT, detail }).label, 'Data exported');
});
