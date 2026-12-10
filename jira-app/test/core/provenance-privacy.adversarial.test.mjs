// Adversarial tests of visibility and provenance: what a viewer who cannot see
// an incident may learn of it, how drafts are deduplicated, screened and
// labelled, what a Confluence selection becomes, when the postmortem
// invitation shows, and what the request for access says. A test marked
// `todo: 'DEFECT: …'` fails on the current code on purpose: it states what
// the README or the code's own comments promise, and the suite stays green.
// Every secret is built from parts at run time, so the repository's own
// secret scan never sees one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decideAccess, defaultLevels } from '../../src/core/access.js';
import { accessRequestComment, unreadableMessage, unreadableWarning, UNREADABLE_TITLE } from '../../src/core/appaccess.js';
import { CODES, OVERRIDABLE } from '../../src/core/codes.js';
import { pageProposal, quoteOf } from '../../src/core/confluence.js';
import { draftingAllowed, extractorFor, parseDraft } from '../../src/core/draft.js';
import { evaluate } from '../../src/core/evaluate.js';
import { extractLessons, MAX_PROPOSALS } from '../../src/core/extract.js';
import { scanFields, screenProposals } from '../../src/core/input.js';
import { invitesPostmortem, NO_COMPONENT_NOTE, POSTMORTEM_QUESTIONS } from '../../src/core/postmortem.js';
import { MIN_QUOTE, pendingByComponent, provenanceView, redactSource, SHOWN_QUOTE } from '../../src/core/provenance.js';
import { linkableElsewhere } from '../../src/core/scope.js';
import { adfToBlocks } from '../../src/core/adf.js';
import { doc, heading, paragraph, pay48 } from './fixtures.mjs';

const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const awsKey = () => ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
const pemHeader = () => ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');
const pemFooter = () => ['-----END', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');
// A base64 line shaped like the body of a key; it decodes to plain words.
const pemBody = () => Buffer.from('this is not a key, only words of a test. '.repeat(2)).toString('base64').slice(0, 64);

// The incident OPS-12 (ID 20001) the viewer cannot see; PAY-3 (ID 10003) they can.
const HIDDEN_ID = '20001';
const HIDDEN_KEY = 'OPS-12';
const HIDDEN_QUOTE = 'The orders table was locked for 40 minutes by the nightly migration.';
const HIDDEN_ROOT_CAUSE = 'A migration ran without lock_timeout.';
const fromHidden = (overrides = {}) => ({
  id: 'L1',
  state: 'CONFIRMED',
  title: 'Every migration on payments-db sets lock_timeout.',
  statement: 'Every migration on payments-db sets lock_timeout.',
  rationale: HIDDEN_ROOT_CAUSE,
  components: ['payments-db'],
  checks: [{ id: 'C1', kind: 'ATTESTATION', title: 'Migration sets lock_timeout', rule: null }],
  source: { issueId: HIDDEN_ID, issueKey: HIDDEN_KEY, field: 'description', excerpt: HIDDEN_QUOTE },
  ...overrides,
});
const leaks = (value, ...texts) => texts.filter((text) => JSON.stringify(value).includes(text));

// --- Provenance and visibility -------------------------------------------------

test('a lesson confirmed by two incidents, one of them hidden, counts both and names only the visible one, whatever the type of the ID', () => {
  // The store hands IDs over as they come from SQL; the visible set holds strings.
  const view = provenanceView({
    lesson: { id: 'L1', source: { issueId: 10003, issueKey: 'PAY-3', excerpt: 'lock_timeout was missing on the migration again' } },
    sources: [{ issueId: Number(HIDDEN_ID), issueKey: HIDDEN_KEY, excerpt: HIDDEN_QUOTE, addedAt: '2026-11-07T09:00:00.000Z' }],
    visible: new Set(['10003']),
  });
  assert.equal(view.incidents, 2, 'the count may show');
  assert.equal(view.hidden, 1);
  assert.equal(view.sources[0].issueKey, 'PAY-3');
  assert.deepEqual(view.sources[1], { issueKey: null, quote: null, first: false, addedAt: '2026-11-07T09:00:00.000Z', hidden: true });
  assert.deepEqual(leaks(view, HIDDEN_KEY, HIDDEN_QUOTE, HIDDEN_ID), []);
});

test('a source without an ID is hidden as soon as visibility is checked: unknown is not visible', () => {
  const view = provenanceView({
    lesson: { id: 'L1', source: { issueId: null, issueKey: HIDDEN_KEY, excerpt: HIDDEN_QUOTE } },
    sources: [{ issueId: undefined, issueKey: 'OPS-15', excerpt: 'another hidden sentence of an incident' }],
    visible: new Set(['10003']),
  });
  assert.equal(view.hidden, 2);
  assert.deepEqual(leaks(view, HIDDEN_KEY, 'OPS-15', HIDDEN_QUOTE, 'another hidden sentence'), []);
  assert.equal(redactSource(fromHidden({ source: { ...fromHidden().source, issueId: '' } }), new Set([''])).source.hidden, true);
});

test('a lesson whose incident is hidden keeps its wording, checks and components and loses the key, the quote and the root cause', () => {
  const redacted = redactSource(fromHidden(), new Set(['10003']));
  assert.equal(redacted.title, fromHidden().title);
  assert.deepEqual(redacted.components, ['payments-db']);
  assert.deepEqual(redacted.checks, fromHidden().checks);
  assert.deepEqual(redacted.source, { field: 'description', issueKey: null, excerpt: null, hidden: true });
  assert.equal(redacted.rationale, null);
  assert.deepEqual(leaks(redacted, HIDDEN_KEY, HIDDEN_QUOTE, HIDDEN_ROOT_CAUSE, HIDDEN_ID), []);
  // The original object is not changed for other callers.
  assert.equal(fromHidden().source.issueKey, HIDDEN_KEY);
});

test('the statement of a confirmed lesson is not redacted, so a rule-found lesson whose statement is its quote still shows that sentence', () => {
  // Documented, not a defect by the README: once confirmed, a lesson's wording
  // is read by everyone who sees a work item with one of its components. The
  // rules store the found sentence as both statement and excerpt, so hiding
  // the excerpt alone hides no words of such a lesson.
  const ruleFound = fromHidden({ statement: HIDDEN_QUOTE, title: HIDDEN_QUOTE });
  const redacted = redactSource(ruleFound, new Set());
  assert.equal(redacted.source.excerpt, null);
  assert.equal(redacted.statement, HIDDEN_QUOTE);
});

test('a lesson quoted from a Confluence page: the wording reaches a change, the quote and the incident do not', () => {
  const page = fromHidden({ extractor: 'confluence', source: { issueId: HIDDEN_ID, issueKey: HIDDEN_KEY, field: 'confluence', excerpt: HIDDEN_QUOTE } });
  const evaluation = evaluate({ item: pay48(), lessons: [page], attestations: [], versions: { 'payments-db': 1 } });
  assert.deepEqual(evaluation.lessons.map((lesson) => lesson.title), [page.title], 'the confirmed wording is a check here');
  assert.deepEqual(leaks(evaluation, HIDDEN_KEY, HIDDEN_QUOTE, HIDDEN_ROOT_CAUSE, 'confluence'), []);
  const redacted = redactSource(page, new Set());
  assert.equal(redacted.source.excerpt, null);
  assert.equal(redacted.source.issueKey, null);
  // Only the kind of source is kept: the panel names no page for a hidden source (resolvers/index.js withPage).
  assert.equal(redacted.source.field, 'confluence');
  assert.match(read('resolvers/index.js'), /if \(!page \|\| view\.source\?\.hidden\) return view;/);
});

test('until it is confirmed, a lesson proposed from a hidden incident is only counted: no title, no key', () => {
  const rows = [
    { id: 'P1', title: 'Selected on a restricted page: rotate the vault before the deploy', sourceId: Number(HIDDEN_ID), sourceKey: HIDDEN_KEY, component: 'payments-db' },
    { id: 'P2', title: 'Seen proposal', sourceId: 10003, sourceKey: 'PAY-3', component: 'payments-db' },
  ];
  const [group] = pendingByComponent(rows, ['payments-db'], new Set(['10003']));
  assert.deepEqual([group.count, group.hidden, group.lessons.map((lesson) => lesson.id)], [2, 1, ['P2']]);
  assert.deepEqual(leaks(group, HIDDEN_KEY, 'restricted page'), []);
});

test('a lesson from another project is offered for linking only when the viewer can see the incident it came from', () => {
  const lessons = [fromHidden({ id: 'L1' }), fromHidden({ id: 'L2', source: { issueId: 10003, issueKey: 'PAY-3' } }), fromHidden({ id: 'L3', source: null })];
  const offered = linkableElsewhere(lessons, { applying: new Set(), visible: new Set(['10003']) });
  assert.deepEqual(offered.map((lesson) => lesson.id), ['L2']);
  assert.deepEqual(linkableElsewhere(lessons, { applying: new Set(['L2']), visible: new Set(['10003', HIDDEN_ID]) }).map((lesson) => lesson.id), ['L1']);
});

test('"Previously:" shows the replaced lesson\'s wording cut for display, never its source', () => {
  const long = `${'Set a timeout on every migration of the orders table '.repeat(10)}end.`;
  const view = provenanceView({
    lesson: fromHidden(),
    predecessor: { id: 'L0', title: 'Set a timeout', statement: long, state: 'RETIRED', retiredAt: '2026-11-07T11:00:00.000Z' },
    visible: new Set(),
  });
  assert.ok(view.previously.statement.length <= SHOWN_QUOTE);
  assert.ok(view.previously.statement.endsWith('…'));
  assert.deepEqual(Object.keys(view.previously).sort(), ['id', 'retiredAt', 'state', 'statement', 'title']);
  assert.deepEqual(leaks(view, HIDDEN_KEY, HIDDEN_QUOTE), []);
});

test('a replacement still waiting for a person, proposed on a hidden incident, is not named on a lesson card when the proposal hint hides it', () => {
  // A replacement is proposed on the incident the lesson was learned from
  // (README: Replace… sits on that incident's card) and quotes the same
  // excerpt, so it shares the lesson's source. On a change, the panel's
  // proposal hint counts it as "from a work item you cannot see", yet the
  // check's provenance line says "A replacement is proposed: “…”".
  const proposedWording = 'Every migration on payments-db sets lock_timeout=5s and statement_timeout=30s.';
  const visible = new Set(['10003']);
  const [hint] = pendingByComponent(
    [{ id: 'L9', title: proposedWording, sourceId: HIDDEN_ID, sourceKey: HIDDEN_KEY, component: 'payments-db' }],
    ['payments-db'],
    visible,
  );
  assert.equal(hint.hidden, 1, 'the hint hides it');
  const view = provenanceView({ lesson: fromHidden(), successor: { id: 'L9', title: proposedWording, state: 'PROPOSED' }, visible });
  assert.deepEqual(leaks(view, proposedWording), [], 'the provenance line must not name what the hint hides');
  assert.equal(view.replacement, null, 'no line rather than an empty one');
  // A viewer who can see the incident is told; so is everyone once the replacement is confirmed.
  const seen = provenanceView({ lesson: fromHidden(), successor: { id: 'L9', title: proposedWording, state: 'PROPOSED' }, visible: new Set([HIDDEN_ID]) });
  assert.equal(seen.replacement.title, proposedWording);
  const confirmed = provenanceView({ lesson: fromHidden(), successor: { id: 'L9', title: proposedWording, state: 'CONFIRMED' }, visible });
  assert.equal(confirmed.replacement.title, proposedWording);
  // A source the store names for the replacement decides over the lesson's own.
  assert.equal(provenanceView({ lesson: fromHidden(), successor: { id: 'L9', title: proposedWording, state: 'PROPOSED', sourceId: 10003 }, visible }).replacement.title, proposedWording);
  assert.equal(provenanceView({ lesson: fromHidden({ source: { issueId: 10003, issueKey: 'PAY-3' } }), successor: { id: 'L9', title: proposedWording, state: 'PROPOSED', sourceId: HIDDEN_ID }, visible }).replacement, null);
  // Callers that already checked (visible null) and a lesson without a source see it, as before.
  assert.equal(provenanceView({ lesson: fromHidden(), successor: { id: 'L9', title: proposedWording, state: 'PROPOSED' } }).replacement.title, proposedWording);
  assert.equal(provenanceView({ lesson: fromHidden({ source: null }), successor: { id: 'L9', title: proposedWording, state: 'PROPOSED' }, visible }).replacement.title, proposedWording);
});

// --- The draft pipeline --------------------------------------------------------

test('the same drafted lesson in other letter case, spacing or bullet is stored once, the first wording kept', () => {
  const { proposals } = parseDraft([
    '- Every migration on payments-db sets lock_timeout.',
    '* EVERY migration on   payments-db sets LOCK_TIMEOUT.',
    '1) every migration on payments-db\tsets lock_timeout.',
    '- [ ]  Every migration on payments-db sets lock_timeout.',
  ].join('\n'));
  assert.deepEqual(proposals.map((proposal) => proposal.statement), ['Every migration on payments-db sets lock_timeout.']);
});

test('the same drafted lesson with or without its final full stop is stored once, with the wording it came first in', () => {
  const { proposals } = parseDraft('Every migration on payments-db sets lock_timeout.\nEvery migration on payments-db sets lock_timeout\nEvery migration on payments-db sets lock_timeout!!  ');
  assert.deepEqual(proposals.map((proposal) => proposal.statement), ['Every migration on payments-db sets lock_timeout.'], 'the stored text keeps its full stop');
  // Punctuation inside the sentence still tells lessons apart.
  assert.equal(parseDraft('Set lock_timeout: 5s.\nSet lock_timeout 5s.').proposals.length, 2);
  // A long run of dots is trimmed in linear time.
  const started = Date.now();
  parseDraft(`Lesson${'.'.repeat(1900)}\nLesson`);
  assert.ok(Date.now() - started < 500);
});

test('repeats are dropped before the cap, so ten lessons and their repeats are not reported as cut', () => {
  const ten = Array.from({ length: MAX_PROPOSALS }, (_, index) => `Lesson number ${index} holds.`);
  const withRepeats = parseDraft([...ten, ...ten.map((line) => line.toUpperCase())].join('\n'));
  assert.equal(withRepeats.proposals.length, MAX_PROPOSALS);
  assert.equal(withRepeats.truncated, false);
  const eleven = parseDraft([...ten, 'One lesson too many.'].join('\n'));
  assert.equal(eleven.truncated, true);
  assert.deepEqual(eleven.proposals.map((proposal) => proposal.statement), ten, 'the first ten, in order');
});

test('the extractor stored on a draft names the caller, and the stored source field is the same label', () => {
  assert.equal(extractorFor('mcp'), 'mcp');
  assert.equal(extractorFor('rovo'), 'rovo');
  assert.equal(extractorFor('anything else'), 'rovo');
  const rovo = read('rovo.js');
  const draft = rovo.slice(rovo.indexOf('const draftFor'), rovo.indexOf('const personalFound'));
  assert.match(draft, /const extractor = extractorFor\(caller\);/);
  assert.match(draft, /source: \{ issueId: item\.id, issueKey: item\.key, projectId: item\.projectId, field: extractor \},\s+rationale,\s+extractor,/);
  // The Confluence path stores its own label, never an AI one.
  assert.match(read('resolvers/confluence.js'), /field: 'confluence' \},\s+extractor: 'confluence',/);
});

test('the grounding mark is written once, when the draft is stored, and nothing recomputes or rewrites it', () => {
  const store = read('store/lessons.js');
  const lines = store.split('\n').filter((line) => line.includes('source_grounded'));
  // The comment, the insert and the read; no UPDATE names the column.
  assert.equal(lines.length, 4, lines.join('\n'));
  assert.doesNotMatch(store, /UPDATE lessons SET[^`]*source_grounded/);
  const update = store.slice(store.indexOf('export const updateProposal'), store.indexOf('// State changes.'));
  assert.doesNotMatch(update, /source_grounded|source_excerpt/);
  // Only the drafting path grounds a lesson; the panel reads the stored mark.
  for (const path of ['resolvers/index.js', 'resolvers/confluence.js', 'service.js']) {
    assert.doesNotMatch(read(path), /groundLesson\(/, path);
  }
  assert.equal(read('rovo.js').match(/groundLesson\(/g).length, 1);
});

test('a drafted lesson with a secret is dropped whole, a root cause with one is stored as none, personal data is only flagged', () => {
  const { proposals } = parseDraft([
    `Rotate ${awsKey()} after every incident.`,
    // Built from parts: the repository carries no e-mail address.
    `Page the on-call lead at ${['oncall-lead', 'payments-team.io'].join('@')} before a backfill.`,
    'Check replica lag before a backfill.',
  ].join('\n'));
  const screened = screenProposals({ proposals, rationale: `The key ${awsKey()} leaked in a log.` });
  assert.equal(screened.blocked, 1);
  assert.equal(screened.rationaleBlocked, true);
  assert.equal(screened.rationale, null);
  assert.deepEqual(screened.kept.map(({ proposal }) => proposal.statement), proposals.slice(1).map((proposal) => proposal.statement));
  assert.deepEqual(screened.kept[0].personal.map((hit) => hit.kind), ['EMAIL']);
  assert.deepEqual(screened.kept[1].personal, []);
  assert.ok(!JSON.stringify(screened).includes(awsKey()), 'the screening result carries no value');
  // The drafting path audits the block and stores only what was kept.
  const rovo = read('rovo.js');
  const draft = rovo.slice(rovo.indexOf('const draftFor'), rovo.indexOf('const personalFound'));
  assert.ok(draft.indexOf('screenProposals(') < draft.indexOf('auditBlocked('));
  assert.ok(draft.indexOf('auditBlocked(') < draft.indexOf('createProposal('));
  assert.match(draft, /for \(const \{ proposal, personal: found \} of screened\.kept\)/);
});

test('a draft line that holds a private key is blocked: the bullet stripper does not eat the key\'s dashes', () => {
  const line = `${pemHeader()} ${pemBody()} ${pemFooter()}`;
  assert.ok(scanFields({ statement: line }).secrets.length > 0, 'the line as sent holds a private key');
  for (const draft of [line, `- ${line}`, `-${line}`]) {
    const { proposals } = parseDraft(`${draft}\nCheck replica lag before a backfill.`);
    const screened = screenProposals({ proposals });
    assert.equal(screened.blocked, 1, draft.slice(0, 12));
    assert.deepEqual(screened.kept.map(({ proposal }) => proposal.statement), ['Check replica lag before a backfill.']);
    assert.deepEqual(screened.secrets.map((hit) => hit.kind), ['PRIVATE_KEY']);
  }
  // A dash with white space after it is still a bullet.
  assert.equal(parseDraft('-   Check replica lag.').proposals[0].statement, 'Check replica lag.');
  assert.equal(parseDraft('— Check replica lag.').proposals[0].statement, 'Check replica lag.');
});

test('a private key pasted into a draft over several lines is not stored line by line: its body is the secret, not only its header', () => {
  const block = [pemHeader(), pemBody(), pemBody().split('').reverse().join(''), pemFooter()];
  for (const lines of [block, block.map((line) => `- ${line}`), block.join('\r\n').split('\n')]) {
    const { proposals } = parseDraft(['Keep migrations short.', ...lines, 'Check replica lag before a backfill.'].join('\n'));
    const screened = screenProposals({ proposals });
    const stored = screened.kept.map(({ proposal }) => proposal.statement);
    assert.deepEqual(stored, ['Keep migrations short.', 'Check replica lag before a backfill.'], `${stored.length} lines kept`);
    assert.equal(screened.blocked, 1, 'one key, one blocked proposal for the audit log');
    assert.ok(!JSON.stringify(screened.kept).includes(pemBody()));
  }
  // Without its END line the key runs to the end of the draft: nothing after the header is stored.
  const open = screenProposals(parseDraft(['Keep migrations short.', pemHeader(), pemBody(), 'Check replica lag before a backfill.'].join('\n')));
  assert.deepEqual(open.kept.map(({ proposal }) => proposal.statement), ['Keep migrations short.']);
});

test('a private key pasted into a description as one paragraph per line is blocked whole on the rules path too', () => {
  const description = doc(
    heading('What we will do differently'),
    paragraph('Every migration on payments-db sets lock_timeout.'),
    paragraph(pemHeader()),
    paragraph(pemBody()),
    paragraph(pemFooter()),
    paragraph('Check replica lag before a backfill.'),
  );
  const extraction = extractLessons(adfToBlocks(description));
  assert.ok(extraction.proposals.some((proposal) => proposal.statement === pemBody()), 'the rules make the body a proposal of its own');
  const screened = screenProposals({ proposals: extraction.proposals, rationale: extraction.rationale });
  const stored = screened.kept.map(({ proposal }) => proposal.statement);
  assert.ok(!stored.some((statement) => statement.includes(pemBody())), JSON.stringify(stored));
  assert.ok(!stored.some((statement) => /PRIVATE KEY/.test(statement)));
  assert.ok(stored.includes('Every migration on payments-db sets lock_timeout.'));
  assert.ok(stored.includes('Check replica lag before a backfill.'));
  // The panel's extraction screens before it stores, so the same screening applies there.
  const panel = read('resolvers/index.js');
  assert.match(panel, /const screened = screenProposals\(\{ proposals: extraction\.proposals, rationale: extraction\.rationale \}\);/);
});

test('no AI client drafts for a SEALED project or for a project it cannot place, on the defaults that drafting follows', () => {
  const levels = defaultLevels();
  for (const caller of ['rovo', 'mcp']) {
    for (const level of ['OPEN', 'FILTERED', 'SEALED']) {
      const access = decideAccess({ levels, caller, projects: [{ projectId: '10000', level }] });
      // draft.js keeps its own table; it must say what the access decision says.
      assert.equal(access.drafting, draftingAllowed(level, caller), `${caller} at ${level}`);
    }
    assert.equal(decideAccess({ levels, caller, projects: [{ projectId: '10000', level: 'SEALED' }] }).drafting, false);
    assert.equal(decideAccess({ levels, caller, projects: [{ projectId: null, level: null }] }).drafting, false, 'unknown project');
    assert.equal(decideAccess({ levels, caller, projects: [{ projectId: '10000', level: 'PUBLIC' }] }).drafting, false, 'unknown level');
  }
  // The drafting path refuses before it reads the incident's text or stores anything.
  const rovo = read('rovo.js');
  const incident = rovo.slice(rovo.indexOf('const incidentFor'), rovo.indexOf('const COMPONENTS_MISSING'));
  assert.match(incident, /const level = item\.projectId \? levelOf\(levels, item\.projectId, fallback\) : 'SEALED';/);
  assert.match(incident, /if \(!access\.drafting\) \{[\s\S]*return \{ refusal \};/);
});

// --- Confluence selection ------------------------------------------------------

const extension = (selectedText) => ({ type: 'confluence:contextMenu', selectedText, content: { id: '98765', type: 'page' }, space: { key: 'ENG' } });
const INCIDENT = { id: '10012', key: 'OPS-12', projectId: '10000', components: ['payments-db'] };
const fromPage = ({ selectedText = 'Every migration on payments-db sets lock_timeout.', statement = 'Every migration sets lock_timeout.', payload = {} } = {}) =>
  pageProposal({ extension: extension(selectedText), payload: { statement, ...payload }, item: INCIDENT, canEdit: true });

test('the title of a lesson from a page is its wording cut to 120 characters, and a wording of 120 is kept whole', () => {
  assert.equal(fromPage({ statement: 'x'.repeat(120) }).title, 'x'.repeat(120));
  const cut = fromPage({ statement: 'x'.repeat(121) }).title;
  assert.equal(cut.length, 120);
  assert.ok(cut.endsWith('…'));
  // The wording is trimmed before it is cut; the selection does not set the title.
  assert.equal(fromPage({ statement: '   Set lock_timeout.  ', selectedText: 'y'.repeat(300) }).title, 'Set lock_timeout.');
});

test('the title cut never splits a character in two', () => {
  const { title } = fromPage({ statement: `${'a'.repeat(118)}😀${'b'.repeat(10)}` });
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(title), JSON.stringify(title.slice(-3)));
});

test('the title cut leaves no white space before the ellipsis, as every other cut does', () => {
  const { title } = fromPage({ statement: `${'a'.repeat(118)} ${'b'.repeat(40)}` });
  assert.doesNotMatch(title, /\s…$/);
  assert.equal(title, `${'a'.repeat(118)}…`);
  // An emoji at the cut and white space before it: neither half a character nor a space before the ellipsis.
  assert.equal(fromPage({ statement: `${'a'.repeat(117)} 😀${'b'.repeat(10)}` }).title, `${'a'.repeat(117)}…`);
});

test('a selection of white space only, in any of its forms, is no quote and stores nothing', () => {
  for (const blank of ['', ' ', '\n\t\r ', '    ', '    ', null, 42, {}, ['Every migration sets lock_timeout.']]) {
    const decided = fromPage({ selectedText: blank });
    assert.equal(decided.ok, false, JSON.stringify(blank));
    assert.equal(decided.code, 'INVALID_INPUT');
  }
});

test('a selection of invisible characters only is no quote', () => {
  assert.equal(quoteOf('​​​').ok, false);
  assert.equal(quoteOf('​‌‍﻿').ok, false);
  assert.equal(quoteOf('​   ⁠   ​').ok, false, 'white space between them is still nothing');
  assert.equal(quoteOf('ab​').ok, false, 'two visible characters are below the minimum');
  // Zero-width characters in a real selection stay in the quote, matched as written.
  assert.deepEqual(quoteOf(' lock​_timeout '), { ok: true, quote: 'lock​_timeout' });
});

test('a quote from a page is as long as any other quote, or it is evidence of nothing', () => {
  assert.equal(quoteOf('lock').ok, false);
  assert.equal(quoteOf('the orders').ok, false);
  assert.equal(quoteOf('x'.repeat(MIN_QUOTE)).ok, true);
  // Zero-width characters do not make up the length.
  assert.equal(quoteOf(`the orders${'​'.repeat(5)}`).ok, false);
  // The dialog applies the same rule (quoteOf), not a copy of the number, and no length of its own.
  const dialog = readFileSync(new URL('../../src/frontend/confluence.jsx', import.meta.url), 'utf8');
  assert.match(dialog, /import \{ MAX_PAGE_QUOTE, MIN_PAGE_QUOTE, quoteOf \} from '\.\.\/core\/confluence\.js';/);
  assert.match(dialog, /const selection = quoteOf\(context\?\.extension\?\.selectedText\);/);
  assert.doesNotMatch(dialog, /selected\.length [<>]=? (?:MIN|MAX|\d)/);
});

test('the quote is the selection from the module\'s context, never a quote, selection or page the browser sends', () => {
  const decided = pageProposal({
    extension: extension('  Every migration on payments-db sets lock_timeout.\n'),
    payload: { statement: 'Set lock_timeout.', selectedText: 'FORGED SELECTION', quote: 'FORGED QUOTE', content: { id: '1', type: 'page' }, space: { key: 'EVIL' } },
    item: INCIDENT,
    canEdit: true,
  });
  assert.equal(decided.quote, 'Every migration on payments-db sets lock_timeout.');
  assert.deepEqual(decided.page, { contentId: '98765', spaceKey: 'ENG', contentType: 'page' });
  assert.deepEqual(leaks(decided, 'FORGED', 'EVIL'), []);
});

test('a secret in the wording or in the selection is found in the field it sits in, and the resolver scans both before it stores', () => {
  const inWording = fromPage({ statement: `Rotate ${awsKey()} before the deploy.` });
  assert.equal(inWording.ok, true, 'the rules pass it on to the scan');
  assert.deepEqual(scanFields({ statement: inWording.statement, quote: inWording.quote }).fields.secrets, ['statement']);
  const inSelection = fromPage({ selectedText: `${pemHeader()}\n${pemBody()}` });
  assert.deepEqual(scanFields({ statement: inSelection.statement, quote: inSelection.quote }).fields.secrets, ['quote']);
  const resolver = read('resolvers/confluence.js');
  const propose = resolver.slice(resolver.indexOf("define('proposeFromPage'"));
  assert.ok(propose.indexOf('refuseSecrets(') < propose.indexOf('createProposal('));
  // The title is cut from the scanned wording, so it holds nothing the scan did not see.
  assert.match(propose, /title: decided\.title, statement: decided\.statement, excerpt: decided\.quote/);
});

test('the page itself is never read: no Confluence call, no Confluence scope, only the selection from the context', () => {
  const resolver = read('resolvers/confluence.js');
  assert.doesNotMatch(resolver, /requestConfluence|\/wiki\/(?:rest|api)|body\.storage|body\.atlas_doc_format/);
  assert.doesNotMatch(read('core/confluence.js'), /requestConfluence|fetch\(/);
  const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8');
  const scopes = manifest.slice(manifest.indexOf('  scopes:'), manifest.indexOf('resources:'));
  assert.doesNotMatch(scopes, /confluence/);
  assert.deepEqual(scopes.match(/- [a-z:-]+/g), ['- read:jira-work', '- write:jira-work', '- report:personal-data']);
});

// --- The postmortem invitation ---------------------------------------------------

const closed = (overrides = {}) => ({ looksLikeIncident: true, statusCategory: 'done', sourcedCount: 0, appCanRead: true, ...overrides });

test('the invitation shows only on a closed incident with no lesson from it that the app can read, and never on a change', () => {
  assert.equal(invitesPostmortem(closed()), true);
  for (const statusCategory of ['done', 'new', 'indeterminate', 'DONE', ' done', undefined]) {
    assert.equal(invitesPostmortem(closed({ looksLikeIncident: false, statusCategory })), false, `change in ${statusCategory}`);
  }
  for (const looksLikeIncident of [1, 'true', {}, null, undefined]) {
    assert.equal(invitesPostmortem(closed({ looksLikeIncident })), false, JSON.stringify(looksLikeIncident));
  }
  // A count that is not a plain zero means someone was here, or nobody knows: say nothing.
  for (const sourcedCount of [1, -1, 0.5, 'one', NaN, Infinity]) {
    assert.equal(invitesPostmortem(closed({ sourcedCount })), false, String(sourcedCount));
  }
  assert.equal(invitesPostmortem(closed({ appCanRead: false })), false);
  assert.equal(invitesPostmortem(null ?? undefined), false);
});

test('the panel asks the questions from the module, with the component note only when the work item has no component', () => {
  const panel = read('frontend/index.jsx');
  for (const { question, hint } of POSTMORTEM_QUESTIONS) {
    assert.ok(!panel.includes(question) && !panel.includes(hint), 'the panel keeps no copy of the words');
  }
  assert.equal(panel.split('NO_COMPONENT_NOTE').length - 1, 2, 'imported once, shown once');
  const invitation = panel.slice(panel.indexOf('const invites = invitesPostmortem('), panel.indexOf('</Stack>', panel.indexOf('{INVITATION_LEAD}')));
  assert.match(invitation, /looksLikeIncident: item\.looksLikeIncident,\s+statusCategory: item\.statusCategory,\s+sourcedCount: sourced\.length,\s+appCanRead: item\.appCanRead,/);
  assert.match(invitation, /\{!item\.components\?\.length && <Text><Em>\{NO_COMPONENT_NOTE\}<\/Em><\/Text>\}/);
  assert.match(invitation, /\{!sourced\.length && \(invites/);
  // sourced counts lessons from this work item in every state (store: lessonsFromSource, no state filter).
  const store = readFileSync(new URL('../../src/store/lessons.js', import.meta.url), 'utf8');
  const fromSource = store.slice(store.indexOf('export const lessonsFromSource'), store.indexOf('export const confirmedLessonsFor'));
  assert.doesNotMatch(fromSource, /state\s*=/);
  assert.match(NO_COMPONENT_NOTE, /no component/);
});

// --- When the app cannot read the work item ----------------------------------------

const textOf = (node) => {
  if (!node) return '';
  if (node.type === 'text') return node.text;
  if (node.type === 'mention') return '@';
  return (node.content ?? []).map(textOf).join('');
};
const PHRASE = 'Lessonlock cannot see this work item as an app';

test('the gate message and the panel warning name the permission scheme and the security level, and a data security policy only as not the cause', () => {
  // Measured on 2026-12-09: under such a policy Jira refuses the transition itself and hides the panel, so neither
  // text is shown there. Naming the policy as the first cause sent the reader to an organization admin for nothing.
  for (const text of [unreadableMessage('PAY-48'), unreadableWarning('PAY-48')]) {
    const policy = text.indexOf('data security policy');
    assert.ok(policy >= 0);
    assert.ok(text.indexOf('permission scheme') < policy, text);
    assert.ok(text.indexOf('security level') < policy, text);
    assert.ok(text.includes('A data security policy is not the cause'), text);
    assert.doesNotMatch(text, /organization admin/, text);
  }
  assert.doesNotMatch(UNREADABLE_TITLE, /permission|security level|scheme|policy/, 'the title names no cause');
  // CHECKS_UNVERIFIABLE is never overridden: what cannot be read cannot be let through.
  assert.equal(OVERRIDABLE.has(CODES.CHECKS_UNVERIFIABLE), false);
});

test('the request for access opens with the people it addresses and holds the phrase the Automation rule matches, for every choice of recipients', () => {
  const openers = {
    project: /^Project administrators @ @: /,
    jira: /^Jira administrators: /,
    both: /^Project administrators @ @ and Jira administrators: /,
  };
  for (const [recipients, opener] of Object.entries(openers)) {
    const text = textOf(accessRequestComment({ key: 'PAY-48', recipients, projectAdmins: ['acc-1', 'acc-2'] }));
    assert.match(text, opener, recipients);
    assert.ok(text.includes(PHRASE), recipients);
    assert.ok(text.indexOf(PHRASE) < text.indexOf('PAY-48'), 'the phrase follows the address at once');
  }
  // The docs' example: "Project administrators @…and Jira administrators:", then the phrase.
  const docs = readFileSync(new URL('../../../docs/automation/README.md', import.meta.url), 'utf8');
  assert.match(docs, /Project administrators @…and Jira administrators:/);
  assert.ok(docs.includes(`\`${PHRASE}\``));
});

test('the request for access carries no account ID but the mentions of the project administrators it was asked to reach', () => {
  const admins = ['acc-admin-1', 'acc-admin-2'];
  const both = accessRequestComment({ key: 'PAY-48', recipients: 'both', projectAdmins: [...admins, 'acc-admin-1'] });
  const json = JSON.stringify(both);
  for (const id of admins) assert.equal(json.split(id).length - 1, 1, `${id} once, in its mention`);
  assert.ok(!textOf(both).includes('acc-admin'), 'no ID in the text');
  const mentions = JSON.stringify(both).match(/"type":"mention","attrs":\{"id":"[^"]*"\}/g);
  assert.deepEqual(mentions, admins.map((id) => `"type":"mention","attrs":{"id":"${id}"}`));
  // Sent to the Jira administrators alone, the project administrators the app read are not mentioned.
  assert.ok(!JSON.stringify(accessRequestComment({ key: 'PAY-48', recipients: 'jira', projectAdmins: admins })).includes('acc-admin'));
  // Nothing but strings counts as an account ID.
  const odd = accessRequestComment({ key: 'PAY-48', recipients: 'project', projectAdmins: [null, undefined, 7, { id: 'acc-x' }, ['acc-y']] });
  assert.doesNotMatch(JSON.stringify(odd), /mention|acc-x|acc-y/);
});

test('a request for access says once, to whoever it goes, that a data security policy is not the cause, as the gate message does', () => {
  for (const projectAdmins of [[], ['acc-1']]) {
    const comment = accessRequestComment({ key: 'PAY-48', recipients: 'project', projectAdmins });
    const text = textOf(comment);
    const policy = text.indexOf('data security policy');
    assert.ok(policy >= 0);
    assert.ok(text.indexOf('security level') < policy, text);
    // The opening the Automation rule matches on is unchanged.
    assert.match(text, projectAdmins.length ? /^Project administrators @: Lessonlock cannot see this work item as an app/ : /^Project administrators: Lessonlock cannot see this work item as an app/);
    assert.equal(comment.content.length, 4, 'address, what project administrators can do, not the policy, footer');
  }
  // Whoever is asked, the policy is named once, as not the cause, and nobody is sent to an organization admin.
  for (const recipients of ['project', 'jira', 'both']) {
    const text = textOf(accessRequestComment({ key: 'PAY-48', recipients, projectAdmins: [] }));
    assert.equal(text.split('data security policy').length - 1, 1, recipients);
    assert.ok(text.includes('A data security policy is not the cause'), recipients);
    assert.ok(!text.includes('The cause we know of'), recipients);
    assert.doesNotMatch(text, /organization admin/, recipients);
  }
});
