import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import {
  MAX_PAGE_QUOTE,
  MIN_PAGE_QUOTE,
  pageDedupeText,
  pageJson,
  pageOf,
  pageProposal,
  pageUrl,
  pageView,
  parsePage,
  quoteOf,
  quoteVisibility,
} from '../../src/core/confluence.js';
import { answerFor, DECISIONS } from '../../src/core/disclosure.js';
import { confirmationDecision, evaluate } from '../../src/core/evaluate.js';
import { scanFields } from '../../src/core/input.js';
import { MIN_QUOTE } from '../../src/core/provenance.js';
import { lockTimeout, pay48 } from './fixtures.mjs';

// The module's context as Confluence sends it (spike 09): no `location`.
const QUOTE = 'Every migration on payments-db sets lock_timeout before it touches the orders table.';
const extension = (overrides = {}) => ({
  type: 'confluence:contextMenu',
  selectedText: `  ${QUOTE}\n`,
  content: { id: '98765', type: 'page', subtype: null },
  space: { id: '42', key: 'ENG' },
  ...overrides,
});
const INCIDENT = { id: '10012', key: 'OPS-12', projectId: '10000', summary: 'Checkout down', components: ['payments-db', 'checkout'], looksLikeIncident: true };
const propose = (overrides = {}) => pageProposal({
  extension: extension(),
  payload: { statement: 'Every migration on payments-db sets lock_timeout.' },
  item: INCIDENT,
  canEdit: true,
  ...overrides,
});

test('R: the page comes from the context; a personal space keeps no key', () => {
  assert.deepEqual(pageOf(extension()), { contentId: '98765', spaceKey: 'ENG', contentType: 'page' });
  assert.deepEqual(pageOf(extension({ content: { id: '5', type: 'blogpost' } })), { contentId: '5', spaceKey: 'ENG', contentType: 'blogpost' });
  // A personal space's key is "~" and the owner's account ID: personal data.
  assert.deepEqual(pageOf(extension({ space: { key: '~5b10ac8d82e05b22cc7d4ef5' } })), { contentId: '98765', spaceKey: null, contentType: 'page', personal: true });
  for (const bad of [{ content: { id: 'abc', type: 'page' } }, { content: { id: '1', type: 'space' } }, { content: null }]) {
    assert.equal(pageOf(extension(bad)), null, JSON.stringify(bad));
  }
  assert.equal(pageOf(extension({ space: { key: 'EN G' } })).spaceKey, null);
  // Stored as JSON within the column, and read back.
  for (const page of [pageOf(extension()), pageOf(extension({ space: { key: '~me' } })), { contentId: '9'.repeat(20), spaceKey: 'K'.repeat(64), contentType: 'blogpost' }]) {
    assert.ok(pageJson(page).length <= 255);
    assert.deepEqual(parsePage(pageJson(page)), page);
  }
  for (const bad of [null, '', 'not json', '{"contentId":"x"}', '[]']) assert.equal(parsePage(bad), null, String(bad));
});

test('R: the page address is built on the viewer\'s site', () => {
  const page = pageOf(extension());
  assert.equal(pageUrl('https://example.atlassian.net', page), 'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=98765');
  assert.equal(pageUrl('https://example.atlassian.net/some/path', page), 'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=98765');
  for (const site of ['http://example.atlassian.net', 'javascript:alert(1)', '', null, undefined]) assert.equal(pageUrl(site, page), null, String(site));
  assert.deepEqual(pageView(page, 'https://example.atlassian.net'), { words: 'a Confluence page in space ENG', url: 'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=98765' });
  assert.equal(pageView({ ...page, spaceKey: null, personal: true, contentType: 'blogpost' }, null).words, 'a Confluence blog post in a personal space');
  assert.equal(pageView(null, 'https://example.atlassian.net'), null);
});

test('R: the selection is the quote, verbatim, within limits', () => {
  assert.deepEqual(quoteOf(`  ${QUOTE}\n`), { ok: true, quote: QUOTE });
  for (const bad of ['', '  ', 'ab', 'lock', null, 42]) assert.equal(quoteOf(bad).ok, false, String(bad));
  // One rule for what counts as a quote: a selection needs as many characters
  // as a quote pasted to link an incident (it used to be 3).
  assert.equal(MIN_PAGE_QUOTE, MIN_QUOTE);
  assert.equal(MIN_PAGE_QUOTE, 12);
  assert.equal(quoteOf('x'.repeat(MIN_PAGE_QUOTE - 1)).ok, false);
  assert.match(quoteOf('the orders').message, /at least 12 characters/);
  assert.equal(quoteOf(`  ${'x'.repeat(MIN_PAGE_QUOTE)}  `).ok, true);
  assert.equal(quoteOf('x'.repeat(MAX_PAGE_QUOTE)).ok, true);
  assert.match(quoteOf('x'.repeat(MAX_PAGE_QUOTE + 1)).message, /at most 2000 characters/);
});

test('R: a selection of zero-width characters is no quote, in the dialog as on the server; the dialog applies the server\'s rule before the incident key is typed', () => {
  // Twelve U+200B have a length of 12 and nothing visible: the dialog used to open on them with
  // "Quote (12 characters)" and ask for the incident, and the server refused afterwards.
  const invisible = '\u200b'.repeat(MIN_PAGE_QUOTE);
  assert.equal(invisible.length, MIN_PAGE_QUOTE);
  assert.equal(quoteOf(invisible).ok, false);
  assert.match(quoteOf(invisible).message, /at least 12 characters/);
  assert.equal(quoteOf(`lock${'\u200b'.repeat(20)}`).ok, false, 'padding with zero-width characters does not make a short selection a quote');
  assert.equal(quoteOf('lock\u200b_timeout').ok, true, 'a zero-width character inside twelve visible ones takes nothing away');
  assert.deepEqual(quoteOf('lock_timeout'), { ok: true, quote: 'lock_timeout' });
  // The dialog decides by the same function and shows the visible length, not String.length.
  const dialog = readFileSync(new URL('../../src/frontend/confluence.jsx', import.meta.url), 'utf8');
  assert.match(dialog, /import \{ MAX_PAGE_QUOTE, MIN_PAGE_QUOTE, quoteOf \} from '\.\.\/core\/confluence\.js';/);
  assert.match(dialog, /import \{ visibleLength \} from '\.\.\/core\/input\.js';/);
  assert.match(dialog, /const selection = quoteOf\(context\?\.extension\?\.selectedText\);/);
  assert.match(dialog, /const visible = visibleLength\(selected\);/);
  assert.match(dialog, /if \(!selection\.ok && !tooLong\) \{\s*return <Padded><Text>\{selection\.message\}<\/Text><\/Padded>;/);
  assert.match(dialog, /Quote \(\{visible\} characters\)/);
  assert.doesNotMatch(dialog, /selected\.length [<>]=? (?:MIN|MAX|\d)/);
  assert.doesNotMatch(dialog, /at least \{MIN_PAGE_QUOTE\}/);
  assert.match(dialog, /isDisabled=\{Boolean\(busy\) \|\| !incident\.canEdit \|\| !selection\.ok \|\| !lesson\.trim\(\)\}/);
});

test('R: who may propose — the incident must be visible and editable by the person', () => {
  const ok = propose();
  assert.equal(ok.ok, true);
  assert.equal(ok.quote, QUOTE);
  assert.deepEqual(ok.components, ['payments-db', 'checkout'], 'all the incident\'s components by default');
  assert.deepEqual(propose({ item: null }), { ok: false, code: 'NOT_VISIBLE', message: 'This incident was not found in Jira or is not visible to you.' });
  const noEdit = propose({ canEdit: false });
  assert.deepEqual([noEdit.ok, noEdit.code], [false, 'NOT_ALLOWED']);
  assert.match(noEdit.message, /permission to edit OPS-12/);
  assert.equal(propose({ item: null, canEdit: false }).code, 'NOT_VISIBLE', 'not visible comes first');
  // No page, no selection, no wording, a component the incident lacks.
  assert.equal(propose({ extension: extension({ content: null }) }).code, 'INVALID_INPUT');
  assert.equal(propose({ extension: extension({ selectedText: ' ' }) }).code, 'INVALID_INPUT');
  assert.equal(propose({ payload: { statement: '' } }).code, 'INVALID_INPUT');
  assert.match(propose({ payload: { statement: 'x', components: ['billing'] } }).message, /OPS-12 has no component "billing"/);
  assert.deepEqual(propose({ payload: { statement: 'Use a lock timeout.', components: ['checkout', 'checkout'] } }).components, ['checkout']);
  assert.deepEqual(propose({ item: { ...INCIDENT, components: [] } }).components, []);
  // A long wording gets a short title.
  const long = propose({ payload: { statement: 'x'.repeat(300) } });
  assert.equal(long.title.length, 120);
  assert.equal(pageDedupeText(ok.page, ok.statement), `confluence:98765:${ok.statement}`);
  assert.match(quoteVisibility('OPS-12'), /visible to everyone who can see OPS-12 in Jira and in its Lessonlock panel/);
  // The wording, which starts as the selection, reaches further than the quote once the lesson is confirmed.
  assert.match(quoteVisibility('OPS-12'), /lesson's wording starts as the selected text: once the lesson is confirmed, it is visible to everyone who can see a work item with one of its components/);
});

test('R: the selection comes from the module\'s context, never from the browser', () => {
  const source = readFileSync(new URL('../../src/resolvers/confluence.js', import.meta.url), 'utf8');
  const propose = source.slice(source.indexOf("define('proposeFromPage'"), source.indexOf('export const confluenceHandler'));
  assert.match(propose, /const extension = context\?\.extension/);
  assert.match(propose, /pageProposal\(\{ extension, payload, item, canEdit \}\)/);
  assert.doesNotMatch(source, /payload\??\.(selectedText|quote|page|content|space)\b/);
  // Read as the person; the permission to edit before anything is stored.
  assert.match(propose, /readItem\(key, \{ as: 'user' \}\)/);
  assert.ok(propose.indexOf('userCanEdit(') < propose.indexOf('createProposal('));
  assert.ok(propose.indexOf('refuseSecrets(') < propose.indexOf('createProposal('), 'the scan before the store');
});

test('R: a quote from a page never reaches an AI client', () => {
  // The answers of the Rovo agent and of MCP clients name lessons and checks,
  // never a lesson's source or its quote, at every decision.
  const fromPage = { ...lockTimeout, extractor: 'confluence', source: { issueId: '10012', issueKey: 'OPS-12', field: 'confluence', excerpt: 'SECRET-PAGE-QUOTE-7f3a' } };
  const evaluation = evaluate({ item: pay48(), lessons: [fromPage], attestations: [], versions: { 'payments-db': 1 } });
  for (const decision of Object.values(DECISIONS)) {
    const text = answerFor({ decision, evaluation, level: 'OPEN' });
    assert.ok(!text.includes('SECRET-PAGE-QUOTE-7f3a'), decision);
    assert.ok(!text.includes('confluence'), decision);
  }
  // The incident-text tools send the incident's description and comments, not
  // lessons: no AI path reads a lesson's excerpt.
  for (const path of ['rovo.js', 'core/disclosure.js']) {
    const text = readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /source\??\.excerpt|source_excerpt|pagesOf|source_page/, path);
  }
});

test('R: self-confirmation and the audit apply as to any lesson', () => {
  // Rule O has no exception for a lesson quoted from a page.
  assert.deepEqual(confirmationDecision({ proposer: 'acc-1', confirmer: 'acc-1', allowSelfApproval: false }), { ok: false, code: 'SELF_CONFIRMATION_NOT_ALLOWED' });
  const proposed = describeAudit({ action: 'LESSON_PROPOSED', actor: 'acc-1', detail: { extractor: 'confluence', page: { contentId: '98765', spaceKey: 'ENG', contentType: 'page' }, quoteLength: 84, personal: ['email'] } });
  assert.equal(proposed.detail, 'quoted from a Confluence page; page 98765 in space ENG; 84 characters quoted; possible personal data: email');
  assert.ok(!proposed.detail.includes(QUOTE));
  const personalSpace = describeAudit({ action: 'LESSON_PROPOSED', actor: 'acc-1', detail: { extractor: 'confluence', page: { contentId: '5', spaceKey: null, contentType: 'blogpost', personal: true }, quoteLength: 10 } });
  assert.equal(personalSpace.detail, 'quoted from a Confluence page; blog post 5 in a personal space; 10 characters quoted');
  const blocked = describeAudit({ action: 'LESSON_BLOCKED', actor: 'acc-1', detail: { path: 'confluence', kinds: ['aws-access-key'], fields: ['quote'] } });
  assert.match(blocked.detail, /^quoted from a Confluence page; .*in quote$/);
});

test('R: the gate never reads the page column, so it works the same before migration v023', () => {
  const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
  for (const path of ['gate.js', 'service.js', 'store/items.js', 'core/evaluate.js']) {
    assert.doesNotMatch(read(path), /source_page|pagesOf/, path);
  }
  const lessons = read('store/lessons.js');
  // Only the insert of a page proposal and the page reader name the column.
  const lines = lessons.split('\n').filter((line) => line.includes('source_page'));
  assert.equal(lines.length, 3);
  assert.ok(lines.every((line) => /\['source_page', pageJson\(page\)\]|SELECT id, source_page FROM lessons|parsePage\(row\.source_page\)/.test(line)));
  assert.match(read('store/schema.js'), /'ALTER TABLE lessons ADD COLUMN IF NOT EXISTS source_page VARCHAR\(255\) NULL'/);
  // Proposing from a page waits for the migration, as the panel does.
  const confluence = read('resolvers/confluence.js');
  assert.ok(confluence.indexOf('ensureSchema()') < confluence.indexOf('createProposal('));
});

test('R: a secret in the selection blocks the proposal; the same lesson from the same page is refused as a duplicate', () => {
  // The resolver scans the wording and the quote together (refuseSecrets): a
  // key pasted into a postmortem page stops the save, whatever the wording.
  // Built at run time, so the repository's own secret scan does not see a key.
  const quote = `Rotate the key ${['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('')} before the next deploy.`;
  const decided = propose({ extension: extension({ selectedText: quote }), payload: { statement: 'Rotate leaked keys before deploying.' } });
  assert.equal(decided.ok, true, 'the rules let it through to the scan');
  const scan = scanFields({ statement: decided.statement, quote: decided.quote });
  assert.ok(scan.secrets.length > 0);
  assert.deepEqual(scan.fields.secrets, ['quote']);
  const source = readFileSync(new URL('../../src/resolvers/confluence.js', import.meta.url), 'utf8');
  assert.match(source, /refuseSecrets\(\{ fields: \{ statement: decided\.statement, quote: decided\.quote \}, path: 'confluence'/);
  // createProposal answers { created: false } on the dedupe key; the person is told.
  assert.match(source, /if \(!outcome\.created\) throw new UserError\('DUPLICATE'/);
});
