import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerFor, DECISIONS } from '../../src/core/disclosure.js';
import { CODES, evaluate } from '../../src/core/evaluate.js';
import { applyTransition } from '../../src/core/fieldrule.js';
import { InputError, parseCheck } from '../../src/core/input.js';
import {
  evaluateLinkRule,
  hasLinkRules,
  linkOptions,
  linkOptionValue,
  linksWithoutTargetType,
  mergeLinks,
  resolveLinkRules,
  targetTypeOptions,
  withTargetTypes,
} from '../../src/core/linkrule.js';

// Link types and work item types as /rest/api/3/issueLinkType and
// /rest/api/3/issuetype list them.
const LINK_TYPES = [
  { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' },
  { id: '10010', name: 'Rollback', inward: 'is the rollback plan for', outward: 'has rollback plan' },
  { id: 'x', name: 'Broken', inward: 'a', outward: 'b' },
];
const ISSUE_TYPES = [
  { id: '10001', name: 'Task' },
  { id: '10020', name: 'Rollback plan' },
  { id: '10020', name: 'Rollback plan' },
  { id: '10030', name: 'Task' },
  { name: 'No id' },
];

// A link on PAY-48 as GET /rest/api/3/issue returns it.
const linkTo = ({ typeId = '10010', name = 'Rollback', side = 'outwardIssue', key = 'PAY-50', id = '10050', otherType = '10020' } = {}) => ({
  id: `L-${typeId}-${key}`,
  type: { id: typeId, name, inward: 'is the rollback plan for', outward: 'has rollback plan' },
  [side]: { id, key, fields: { summary: 'Rollback for the index', issuetype: otherType ? { id: otherType, name: 'Rollback plan' } : undefined } },
});

const rollbackRule = {
  type: 'link', linkTypeId: '10010', linkTypeName: 'Rollback', direction: 'outward', linkLabel: 'has rollback plan', targetTypeId: '10020', targetTypeName: 'Rollback plan',
};

test('the form offers each direction of a link type, and one choice when both directions read the same', () => {
  assert.deepEqual(linkOptions(LINK_TYPES).map((option) => [linkOptionValue(option), option.linkLabel]), [
    ['10000:outward', 'blocks'],
    ['10010:outward', 'has rollback plan'],
    ['10000:inward', 'is blocked by'],
    ['10010:inward', 'is the rollback plan for'],
    ['10003:any', 'relates to'],
  ]);
  assert.deepEqual(targetTypeOptions(ISSUE_TYPES), [
    { id: '10020', name: 'Rollback plan' },
    { id: '10001', name: 'Task' },
    { id: '10030', name: 'Task' },
  ]);
  assert.deepEqual(linkOptions(null), []);
  assert.deepEqual(targetTypeOptions(undefined), []);
});

test('a link rule is sent as IDs and named from Jira, never from the browser', () => {
  const sent = parseCheck({ kind: 'FIELD_RULE', link: { linkTypeId: '10010', direction: 'outward', targetTypeId: '10020', linkTypeName: 'Forged' } });
  assert.deepEqual(sent.rule, { type: 'link', linkTypeId: '10010', direction: 'outward', targetTypeId: '10020' });
  const resolved = resolveLinkRules([{ kind: 'ATTESTATION', title: 'x', rule: null }, sent], LINK_TYPES, ISSUE_TYPES);
  assert.equal(resolved.ok, true);
  assert.deepEqual(resolved.checks[1], { kind: 'FIELD_RULE', title: 'Linked to a work item of type Rollback plan (has rollback plan)', rule: rollbackRule });
  const any = resolveLinkRules([parseCheck({ kind: 'FIELD_RULE', link: { linkTypeId: '10003', direction: null } })], LINK_TYPES, ISSUE_TYPES);
  assert.equal(any.checks[0].title, 'Has a "relates to" link');
  assert.equal(any.checks[0].rule.targetTypeId, null);
  // A direction the link type does not have apart, an unknown type, an unknown target.
  for (const link of [{ linkTypeId: '10003', direction: 'outward' }, { linkTypeId: '99999', direction: null }, { linkTypeId: '10000', direction: null }]) {
    assert.equal(resolveLinkRules([parseCheck({ kind: 'FIELD_RULE', link })], LINK_TYPES, ISSUE_TYPES).ok, false, JSON.stringify(link));
  }
  assert.equal(resolveLinkRules([parseCheck({ kind: 'FIELD_RULE', link: { linkTypeId: '10010', direction: 'outward', targetTypeId: '99999' } })], LINK_TYPES, ISSUE_TYPES).ok, false);
  for (const link of [{}, { linkTypeId: '10010; DROP' }, { linkTypeId: '10010', direction: 'sideways' }, { linkTypeId: '10010', targetTypeId: 'x' }]) {
    assert.throws(() => parseCheck({ kind: 'FIELD_RULE', link }), InputError, JSON.stringify(link));
  }
});

test('the rule passes on a link of its type, direction and target type, and on nothing else', () => {
  assert.deepEqual(evaluateLinkRule(rollbackRule, [linkTo()]), { passed: true, reason: null });
  const missing = [
    [],
    undefined,
    [linkTo({ side: 'inwardIssue' })],
    [linkTo({ typeId: '10000', name: 'Blocks' })],
    [linkTo({ otherType: '10001' })],
    [linkTo({ otherType: null })],
    [{ type: { id: '10010' } }],
    ['junk', null, 7],
  ];
  for (const links of missing) assert.deepEqual(evaluateLinkRule(rollbackRule, links), { passed: false, reason: 'LINK_MISSING' }, JSON.stringify(links));
  // Either way for a link type whose directions read the same; any type at the other end when none is named.
  const relates = { type: 'link', linkTypeId: '10003', linkTypeName: 'Relates', direction: null, linkLabel: 'relates to', targetTypeId: null, targetTypeName: null };
  assert.equal(evaluateLinkRule(relates, [linkTo({ typeId: '10003', name: 'Relates', side: 'inwardIssue', otherType: '10001' })]).passed, true);
  assert.equal(evaluateLinkRule({ type: 'link' }, [linkTo()]).reason, 'UNKNOWN_RULE');
});

const lesson = {
  id: 'L9',
  title: 'Schema changes ship with a rollback plan.',
  state: 'CONFIRMED',
  components: ['payments-db'],
  checks: [{ id: 'C9', kind: 'FIELD_RULE', title: 'Linked to a work item of type Rollback plan (has rollback plan)', rule: rollbackRule }],
};
const change = (issuelinks) => ({ id: '10048', key: 'PAY-48', components: ['payments-db'], labels: [], fields: issuelinks === undefined ? {} : { issuelinks } });

test('the gate: the link passes the check, its absence keeps it open', () => {
  assert.equal(hasLinkRules([lesson]), true);
  assert.equal(hasLinkRules([{ checks: [{ kind: 'FIELD_RULE', rule: { type: 'label', label: 'x' } }] }]), false);
  assert.equal(evaluate({ item: change([linkTo()]), lessons: [lesson] }).gate.code, CODES.APPROVAL_MISSING);
  const open = evaluate({ item: change([]), lessons: [lesson] });
  assert.equal(open.gate.code, CODES.CHECKS_OPEN);
  assert.equal(open.lessons[0].checks[0].reason, 'LINK_MISSING');
  assert.match(open.gate.message, /"Linked to a work item of type Rollback plan \(has rollback plan\)" from the lesson .* is not done on PAY-48/);
  // Links not read at all: open, never passed.
  assert.equal(evaluate({ item: change(undefined), lessons: [lesson] }).gate.pass, false);
});

test('links added on the transition screen count with the stored ones; a link naming only the other work item gets its type read', () => {
  const stored = change([linkTo({ typeId: '10003', name: 'Relates', key: 'PAY-7', id: '10007', otherType: '10001' })]);
  // As Jira's REST format, and wrapped as an edit.
  for (const added of [[linkTo()], [{ add: linkTo() }], linkTo()]) {
    const after = applyTransition(stored, { issuelinks: added });
    assert.equal(after.fields.issuelinks.length, 2, JSON.stringify(added));
    assert.equal(evaluate({ item: after, lessons: [lesson] }).gate.code, CODES.APPROVAL_MISSING);
  }
  // The same link twice counts once; the screen removes nothing.
  assert.equal(mergeLinks([linkTo()], [linkTo()]).length, 1);
  assert.equal(applyTransition(stored, { issuelinks: null }).fields.issuelinks.length, 1);
  // Only the other work item's key: its type is looked up, then the rule decides.
  const bare = { type: { id: '10010', name: 'Rollback' }, outwardIssue: { key: 'PAY-50' } };
  const screen = applyTransition(change([]), { issuelinks: [bare] });
  assert.deepEqual(linksWithoutTargetType(screen.fields.issuelinks), ['PAY-50']);
  assert.equal(evaluate({ item: screen, lessons: [lesson] }).lessons[0].checks[0].reason, 'LINK_MISSING', 'no type: not passed');
  const typed = { ...screen, fields: { ...screen.fields, issuelinks: withTargetTypes(screen.fields.issuelinks, new Map([['PAY-50', '10020']])) } };
  assert.equal(evaluate({ item: typed, lessons: [lesson] }).gate.code, CODES.APPROVAL_MISSING);
  assert.deepEqual(linksWithoutTargetType(typed.fields.issuelinks), []);
});

test('AI answers name the check at most, never the linked work item or the IDs', () => {
  const evaluation = evaluate({ item: change([linkTo({ key: 'SEC-99', id: '20099' })]), lessons: [{ ...lesson, checks: [{ ...lesson.checks[0], rule: { ...rollbackRule, targetTypeId: '10021' } }] }] });
  assert.equal(evaluation.lessons[0].checks[0].passed, false);
  for (const [decision, level] of [[DECISIONS.SENT, 'OPEN'], [DECISIONS.MINIMIZED, 'SEALED'], [DECISIONS.DENIED, 'SEALED']]) {
    const answer = answerFor({ decision, evaluation, level });
    assert.doesNotMatch(answer, /SEC-99|20099|10010|10020|10021|linkTypeId/, decision);
  }
  assert.match(answerFor({ decision: DECISIONS.SENT, evaluation, level: 'OPEN' }), /Linked to a work item of type Rollback plan/);
  assert.doesNotMatch(answerFor({ decision: DECISIONS.MINIMIZED, evaluation, level: 'SEALED' }), /Rollback plan/);
});
