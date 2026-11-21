// Adversarial tests of the text logic behind "Found in the postmortem" (core/grounding.js, core/quote.js) and of the
// rule-based extractor (core/extract.js). A test marked { todo: 'DEFECT: …' } fails on the current code and states what
// the code or the README promises; the suite stays green until it is fixed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToBlocks } from '../../src/core/adf.js';
import { extractLessons, MAX_PROPOSALS } from '../../src/core/extract.js';
import { GROUNDED_SHARE, groundLesson, MAX_QUOTE, sourceOf, sourceSentences } from '../../src/core/grounding.js';
import { normalizeWithMap } from '../../src/core/quote.js';
import { bullets, doc, heading, paragraph } from './fixtures.mjs';

const status = (lesson, ...texts) => groundLesson(lesson, sourceOf(...texts)).status;
const FOUND = 'found';
const NOT_FOUND = 'not-found';
const NOT_CHECKED = 'not-checked';
const statements = (description) => extractLessons(adfToBlocks(description)).proposals.map((proposal) => proposal.statement);

// --- Polarity --------------------------------------------------------------------------------------------------------

test('a lesson that is its whole source sentence is found as it is, whatever negations the sentence holds', () => {
  for (const sentence of [
    'Never run migrations without lock_timeout.',
    'We no longer deploy on Fridays.',
    'No deploys after 16:00 on Fridays.',
    'Nobody merges to main without a second reviewer.',
    'It is not true that we never restart the payment workers after a deploy.',
  ]) {
    assert.deepEqual(groundLesson(sentence, sourceOf(`Checkout was down for 40 minutes.\n${sentence}`)), { status: FOUND, quote: sentence }, sentence);
  }
});

test('with against without, and a negation the source adds in front, each make another lesson', () => {
  assert.equal(status('Run migrations with lock_timeout set.', 'Run migrations without lock_timeout set.'), NOT_FOUND);
  assert.equal(status('Run migrations without lock_timeout set.', 'Run migrations with lock_timeout set.'), NOT_FOUND);
  assert.equal(status('Deploy on Fridays after the review.', 'We no longer deploy on Fridays after the review.'), NOT_FOUND);
  assert.equal(status('Deploys after 16:00 on Fridays.', 'No deploys after 16:00 on Fridays.'), NOT_FOUND);
  assert.equal(status('Page the database owner before any schema migration starts.',
    'We decided that nobody should page the database owner before any schema migration starts.'), NOT_FOUND);
  assert.equal(status('Restart the payment workers after each deploy finishes.', "We don't restart the payment workers after each deploy finishes."), NOT_FOUND);
  // A typographic apostrophe is the plain one.
  assert.equal(status('Restart the payment workers after each deploy finishes.', 'We won’t restart the payment workers after each deploy finishes.'), NOT_FOUND);
});

test('a double negative in the source reads as the affirmation it is', () => {
  assert.equal(status('Restart the payment workers after each deploy finishes.',
    'It is not true that we never restart the payment workers after each deploy finishes.'), FOUND);
  assert.equal(status('Never run the migration without the deploy freeze.', 'Always run the migration within the deploy freeze.'), FOUND);
});

test('a word for word match inside a longer sentence gives the answer the whole sentence gives, from every side', () => {
  const lesson = 'Run migrations without lock_timeout';
  for (const prefix of ['Never', 'Do not', 'We must not', 'Nobody should', 'We cannot', 'We shouldn’t']) {
    const sentence = `${prefix} ${lesson.toLowerCase()} on payments-db.`;
    for (const variant of [lesson, `${lesson}.`, `${lesson}!`, `"${lesson}."`, `- ${lesson}`, lesson.toUpperCase()]) {
      assert.equal(status(variant, sentence), NOT_FOUND, `${variant} <= ${sentence}`);
    }
  }
  for (const prefix of ['Always', 'From now on we', 'Every team must']) {
    const sentence = `${prefix} run migrations with lock_timeout on payments-db.`;
    assert.deepEqual(groundLesson('Run migrations with lock_timeout', sourceOf(sentence)), { status: FOUND, quote: sentence }, sentence);
  }
});

test('a word of direction in the lesson that the source turns around is another lesson', () => {
  assert.equal(status('Restart the payment workers before the deploy finishes.', 'Restart the payment workers when the deploy finishes.'), NOT_FOUND);
  assert.equal(status('Restart the payment workers before the deploy finishes.',
    'Restart the payment workers after the deploy finishes, not before the deploy finishes.'), NOT_FOUND);
  assert.equal(status('Freeze schema changes until the rollback plan is linked.', 'Freeze schema changes unless the rollback plan is linked.'), NOT_FOUND);
  assert.equal(status('Freeze schema changes on payments-db except for hotfixes.', 'Freeze schema changes on payments-db for hotfixes.'), NOT_FOUND);
});

// --- Numbers, versions, identifiers, typography ----------------------------------------------------------------------

test('a number, version or identifier changed in any direction is another lesson', () => {
  for (const [lesson, source] of [
    ['Every request is capped at 50 seconds.', 'Every request is capped at 5 seconds.'],
    ['Every request is capped at 5 seconds.', 'Every request is capped at 50 seconds.'],
    ['Every request is capped at 5 seconds.', 'Every request is capped at 5.5 seconds.'],
    ['Keep replica lag under 30 seconds on payments-db.', 'Keep replica lag under 300 seconds on payments-db.'],
    ['Upgrade the payments driver to v2 before the release.', 'Upgrade the payments driver to 2.0 before the release.'],
    ['Upgrade the payments driver to 2.0 before the release.', 'Upgrade the payments driver to 2.1 before the release.'],
    ['Upgrade the payments driver to 2.1 before the release.', 'Upgrade the payments driver to 2.1.3 before the release.'],
    ['Upgrade the payments driver to 2.1.3 before the release.', 'Upgrade the payments driver to 2.1 before the release.'],
    ['Every migration on payments-db sets lock-timeout.', 'Every migration on payments-db sets lock_timeout.'],
    ['Every migration on payments_db sets lock_timeout.', 'Every migration on payments-db sets lock_timeout.'],
    ['Every migration on orders-db sets lock_timeout.', 'Every migration on payments-db sets lock_timeout.'],
    ['Every migration on payments-db sets lock_timeout.', 'Every migration on payments-db-replica sets lock_timeout.'],
    ['Keep the CVV out of the logs of the payments service.', 'Keep the PAN out of the logs of the payments service.'],
  ]) {
    assert.equal(status(lesson, source), NOT_FOUND, `${lesson} <= ${source}`);
  }
});

test('"5s" and "5 seconds" are not taken for each other: a unit glued to a number is a different identifier', () => {
  assert.equal(status('Every request is capped at 5s.', 'Every request is capped at 5 seconds.'), NOT_FOUND);
  assert.equal(status('Every request is capped at 5 seconds.', 'Every request is capped at 5s.'), NOT_FOUND);
});

test('typographic dashes, minus signs, non-breaking spaces, ellipses and case do not matter, and the quote is the source text', () => {
  for (const [lesson, source] of [
    ['Keep replica lag under −5 seconds on payments-db.', 'Keep replica lag under -5 seconds on payments-db.'],
    ['Every migration on payments‐db sets lock_timeout.', 'Every migration on payments-db sets lock_timeout.'],
    ['Every migration on payments-db sets lock_timeout.', 'Every migration on payments-db sets lock_timeout.'],
    ['Every migration on payments-db sets lock_timeout…', 'Every migration on payments-db sets lock_timeout...'],
    ['EVERY MIGRATION ON PAYMENTS-DB SETS LOCK_TIMEOUT.', 'Every migration on payments-db sets lock_timeout.'],
    ['Run the İstanbul payments failover drill every quarter.', 'Prelude İİİ. Run the İstanbul payments failover drill every quarter.'],
  ]) {
    const result = groundLesson(lesson, sourceOf(source));
    assert.equal(result.status, FOUND, `${lesson} <= ${source}`);
    assert.ok(source.includes(result.quote), result.quote);
  }
});

test('a zero-width space or soft hyphen inside an identifier of the source is not silently read past', () => {
  // Conservative (fail closed): the identifier is not the same string, so the lesson is not found rather than found.
  assert.equal(status('Every migration on payments-db sets lock_timeout.', 'Every migration on payments​-db sets lock_timeout.'), NOT_FOUND);
  assert.equal(status('Every migration on payments-db sets lock_timeout.', 'Every migration on payments-db sets lock­timeout.'), NOT_FOUND);
});

test('the light stemmer merges plurals and verb forms of the same word', () => {
  assert.equal(status('Never run the backfill during peak hours on payments-db.', 'Never run the backfills during peak hours on payments-db.'), FOUND);
  assert.equal(status('Page the on-call engineer when queue lag exceeds limits.', 'Paging the on-call engineers when queue lag exceeded limits.'), FOUND);
});

// --- The paraphrase path: share, MIN_HITS, spread --------------------------------------------------------------------

test(`a paraphrase needs a share of ${GROUNDED_SHARE} of the lesson's significant words and at least four of them`, () => {
  // Words out of order, so neither the exact match nor the anchors apply and only the share decides.
  const ten = 'Alpha bravo charlie delta echo foxtrot golf hotel india juliet.';
  assert.equal(status(ten, 'Juliet india hotel golf foxtrot echo zulu.'), FOUND, '6 of 10 is exactly the share');
  assert.equal(status(ten, 'Juliet india hotel golf foxtrot zulu yankee.'), NOT_FOUND, '5 of 10');
  assert.equal(status('Alpha bravo charlie delta echo.', 'Echo delta charlie bravo zulu.'), FOUND, '4 of 5');
  assert.equal(status('Alpha bravo charlie delta echo.', 'Echo delta charlie zulu yankee.'), NOT_FOUND, '3 of 5 is the share, but fewer than four words');
  assert.equal(status('Alpha bravo charlie delta.', 'Delta charlie bravo alpha.'), FOUND, '4 of 4');
  assert.equal(status('Alpha bravo charlie delta.', 'Delta charlie bravo zulu.'), NOT_FOUND, '3 of 4');
  assert.equal(status('Alpha bravo charlie.', 'Charlie bravo alpha.'), NOT_FOUND, 'three words prove nothing');
});

test('a paraphrase whose words lie far apart in a long sentence is not found', () => {
  assert.equal(status('Alpha bravo charlie delta echo.', `Echo delta ${'zulu '.repeat(40)}charlie bravo.`), NOT_FOUND);
  assert.equal(status('Alpha bravo charlie delta echo.', 'Echo delta charlie bravo zulu.'), FOUND);
});

// --- Sentences --------------------------------------------------------------------------------------------------------

test('sentences split after a full stop, question or exclamation mark before a capital or a digit, and nowhere else', () => {
  assert.deepEqual(sourceSentences('See https://example.com/runbook.v2 first. Then retry.'), ['See https://example.com/runbook.v2 first.', 'Then retry.']);
  assert.deepEqual(sourceSentences('Timeout is 2.5 s for v2.0 clients. Then retry.'), ['Timeout is 2.5 s for v2.0 clients.', 'Then retry.']);
  assert.deepEqual(sourceSentences('Wait 5 min. 10:05 checkout errors start.'), ['Wait 5 min.', '10:05 checkout errors start.']);
  assert.deepEqual(sourceSentences('Did it work? yes. Really! No.'), ['Did it work? yes.', 'Really!', 'No.']);
  assert.deepEqual(sourceSentences('Use a pooler, etc. and retry.'), ['Use a pooler, etc. and retry.']);
});

test('every line is its own sentence: list items without a full stop, numbered items and task boxes, CRLF too', () => {
  const source = sourceOf('- Page the DB owner\r\n1) Freeze schema changes\n* [x] Add alerts\n• Roll back first\n## Timeline\n\n   \n10:02 deploy');
  assert.deepEqual(source.sentences.map((sentence) => sentence.text), ['Page the DB owner', 'Freeze schema changes', 'Add alerts', 'Roll back first', '10:02 deploy']);
  for (const sentence of source.sentences) assert.equal(source.text.slice(sentence.start, sentence.end), sentence.text);
});

test('a source of one sentence works, and a source of headings or scraps only leaves its lessons not checked', () => {
  assert.deepEqual(groundLesson('Roll back first.', sourceOf('Roll back first.')), { status: FOUND, quote: 'Roll back first.' });
  assert.equal(status('Roll back the payments deploy first.', 'Roll back first.'), NOT_FOUND);
  for (const bare of [['## Summary\n## Root cause'], ['ok', '-', '+1'], ['### Comment of 2026-11-07\n- ok']]) {
    assert.equal(status('Set lock_timeout in every payments-db migration.', ...bare), NOT_CHECKED, JSON.stringify(bare));
  }
});

// --- Empty and malformed input ---------------------------------------------------------------------------------------

test('an empty, blank or non-text lesson is not found and never throws; an empty source is not checked', () => {
  const source = sourceOf('Every migration on payments-db sets lock_timeout.');
  for (const lesson of [null, undefined, 42, {}, [], '', '   ', '​', '...', '!!!']) {
    assert.deepEqual(groundLesson(lesson, source), { status: NOT_FOUND, quote: null }, JSON.stringify(lesson));
  }
  for (const empty of [null, undefined, {}, sourceOf(), sourceOf('', null, '  \n  ')]) {
    assert.deepEqual(groundLesson('Every migration on payments-db sets lock_timeout.', empty), { status: NOT_CHECKED, quote: null });
  }
  // A lesson missing from a partial source is not checked; one present is found all the same.
  assert.equal(groundLesson('Rotate database credentials monthly.', source, { partial: true }).status, NOT_CHECKED);
  assert.equal(groundLesson('Every migration on payments-db sets lock_timeout.', source, { partial: true }).status, FOUND);
});

// --- Quotes are cut from the source ----------------------------------------------------------------------------------

test('every quote is a verbatim span of the source text, however the source is spelled', () => {
  // Deterministic noise: typographic quotes and dashes, non-breaking and zero-width spaces, tabs, astral characters,
  // letters whose lower case is longer, combining marks.
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (list) => list[Math.floor(random() * list.length)];
  const NOISE = [' ', '’', '“', '”', '–', '—', '😀', 'İ', '​', '  ', '\t', 'é', 'é'];
  const WORDS = ['deploy', 'payments-db', 'lock_timeout', 'Never', 'migration', 'review', 'rollback', 'Every', 'sets', 'batches', '1000', 'v2'];
  let found = 0;
  for (let round = 0; round < 1500; round += 1) {
    const parts = [];
    for (let word = 0; word < 30; word += 1) {
      parts.push(pick(WORDS), random() < 0.3 ? pick(NOISE) : ' ');
      if (random() < 0.1) parts.push('. ');
    }
    const text = parts.join('');
    const source = sourceOf(text);
    for (const sentence of source.sentences) assert.equal(source.text.slice(sentence.start, sentence.end), sentence.text);
    const from = Math.floor((random() * text.length) / 2);
    const lesson = normalizeWithMap(text.slice(from, from + 20 + Math.floor(random() * 60))).norm;
    const result = groundLesson(lesson, source);
    if (result.status !== FOUND) continue;
    found += 1;
    assert.ok(result.quote.length <= MAX_QUOTE);
    assert.ok(source.text.includes(result.quote), JSON.stringify({ lesson, quote: result.quote }));
  }
  assert.ok(found > 300, `only ${found} found: the test lost its power`);
});

test('a long source sentence is quoted at most MAX_QUOTE characters, its start cut verbatim', () => {
  const long = `Every migration on payments-db sets lock_timeout ${'and waits for the queue '.repeat(40)}before release.`;
  const { status: outcome, quote } = groundLesson('Every migration on payments-db sets lock_timeout', sourceOf(long));
  assert.equal(outcome, FOUND);
  assert.equal(quote.length, MAX_QUOTE);
  assert.ok(long.startsWith(quote.slice(0, -1)) && quote.endsWith('…'));
});

// --- Speed -----------------------------------------------------------------------------------------------------------

test('grounding against a 100 KB source finishes well under a second', () => {
  const sources = [
    sourceOf('Checkout was down for 40 minutes. '.repeat(3000)),
    sourceOf(`${'word '.repeat(20000)}Every migration on payments-db sets lock_timeout.`),
    sourceOf('deploy '.repeat(15000)),
  ];
  for (const source of sources) {
    assert.ok(source.text.length >= 100_000);
    for (const lesson of ['Every migration on payments-db sets lock_timeout.', 'deploy the payments service after review '.repeat(40)]) {
      const started = performance.now();
      groundLesson(lesson, source);
      const took = performance.now() - started;
      assert.ok(took < 1000, `${took} ms for a lesson of ${lesson.length} characters`);
    }
  }
});

test('extracting from a 100 KB description finishes well under a second', () => {
  const filler = Array.from({ length: 900 }, (_, index) => paragraph(`Step ${index}: the on-call checked the dashboards, paged the owner and waited for the queue to drain.`));
  const items = Array.from({ length: 300 }, (_, index) => `Lesson ${index}: every migration on payments-db sets lock_timeout and a rollback plan.`);
  const description = doc(heading('Timeline'), ...filler, heading('Lessons learned'), bullets(...items));
  assert.ok(JSON.stringify(description).length > 100_000);
  const started = performance.now();
  const result = extractLessons(adfToBlocks(description));
  assert.ok(performance.now() - started < 1000, `${performance.now() - started} ms`);
  assert.equal(result.proposals.length, MAX_PROPOSALS);
  assert.equal(result.truncated, true);
});

// --- Extractor -------------------------------------------------------------------------------------------------------

test('lesson headings are recognised in any case, with a trailing colon or full stop, a number, a markdown mark or extra spaces', () => {
  for (const title of ['LESSONS LEARNED', 'Lessons learned:', 'Lessons learned :', '## Lessons learned', '2) Action items', '3. Follow-ups:',
    'Action items.', 'Follow ups:', 'Prevention', 'What we will do differently:', '  Lessons  learned  ']) {
    assert.deepEqual(statements(doc(heading(title), bullets('Page the DB owner first'))), ['Page the DB owner first'], title);
  }
  // Not a lesson heading: other words, or "Lessons" as part of a longer title.
  for (const title of ['Lessons from the timeline', 'Timeline', 'Lessons-learned']) {
    assert.deepEqual(statements(doc(heading(title), bullets('Page the DB owner first'))), [], title);
  }
});

test('nested bullets are proposals of their own, after their parent', () => {
  const nested = doc(heading('Lessons'), bullets([paragraph('Parent lesson'), bullets('Child one', 'Child two')], 'Sibling'));
  assert.deepEqual(statements(nested), ['Parent lesson', 'Child one', 'Child two', 'Sibling']);
});

test('an empty lesson section proposes nothing but is still reported, and any other heading closes it', () => {
  const empty = extractLessons(adfToBlocks(doc(heading('Lessons'), heading('Timeline'), bullets('10:02 deploy'))));
  assert.deepEqual(empty.proposals, []);
  assert.deepEqual(empty.sections, [{ kind: 'lesson', title: 'Lessons' }]);
});

test('two sections with the same heading both count, in document order, duplicates across them dropped', () => {
  const twice = doc(heading('Lessons'), bullets('Add alerts'), heading('Summary'), paragraph('x'), heading('Lessons'), bullets('Add dashboards', 'add alerts'));
  assert.deepEqual(statements(twice), ['Add alerts', 'Add dashboards']);
});

test(`the cut at MAX_PROPOSALS keeps the first ${MAX_PROPOSALS} in document order, across sections, and reports it`, () => {
  const many = doc(heading('Lessons'), bullets(...Array.from({ length: 8 }, (_, index) => `First ${index}`)), heading('Action items'),
    bullets(...Array.from({ length: 5 }, (_, index) => `Second ${index}`)));
  const result = extractLessons(adfToBlocks(many));
  assert.deepEqual(result.proposals.map((proposal) => proposal.statement), [
    ...Array.from({ length: 8 }, (_, index) => `First ${index}`), 'Second 0', 'Second 1']);
  assert.equal(result.truncated, true);
  const exact = extractLessons(adfToBlocks(doc(heading('Lessons'), bullets(...Array.from({ length: MAX_PROPOSALS }, (_, index) => `L${index}`)))));
  assert.equal(exact.truncated, false);
  // Duplicates do not count towards the cap.
  const dup = extractLessons(adfToBlocks(doc(heading('Lessons'), bullets(...Array.from({ length: MAX_PROPOSALS }, (_, index) => `L${index}`), 'l0', 'L1'))));
  assert.equal(dup.truncated, false);
});

test('duplicates collapse by letter case and runs of white space, not by a trailing full stop', () => {
  assert.deepEqual(statements(doc(heading('Lessons'), bullets('Add alerts', 'ADD ALERTS', 'add   alerts', 'Add alerts.'))), ['Add alerts', 'Add alerts.']);
});

test('a plain text description is read with markdown headings and bullets, and a paragraph can open the section inline', () => {
  assert.deepEqual(statements('Lessons learned:\n- Add alerts\n* Add dashboards\n• Page owner\n1. Numbered\n# Timeline\n- 10:02 deploy'),
    ['Add alerts', 'Add dashboards', 'Page owner', 'Numbered']);
  assert.deepEqual(statements('h2. Lessons learned\n- Wiki item'), ['Wiki item']);
  assert.deepEqual(statements(doc(paragraph('Lessons: Page the DB owner first.'), paragraph('Second paragraph.'))),
    ['Page the DB owner first.', 'Second paragraph.']);
});

test('a description that is missing or malformed yields no proposals and does not throw', () => {
  for (const description of [null, undefined, '', '   ', {}, [], 42, { type: 'doc', content: null }, { type: 'doc', content: [null, 5, 'x'] }]) {
    const result = extractLessons(adfToBlocks(description));
    assert.deepEqual(result.proposals, [], JSON.stringify(description));
  }
  assert.deepEqual(extractLessons(null).proposals, []);
});

// --- Defects: each fails on the current code ---------------------------------------------------------------------------

test('a word for word match must start and end on word boundaries: "safe" is not found inside "unsafe"', {
  todo: 'DEFECT: locate() matches by indexOf without word boundaries, so a prefix such as un- that reverses the lesson is ignored',
}, () => {
  assert.equal(status('safe to retry the payment webhook after a timeout.', 'It is unsafe to retry the payment webhook after a timeout.'), NOT_FOUND);
  assert.equal(status('able to deploy on Fridays after the review', 'Engineers are unable to deploy on Fridays after the review.'), NOT_FOUND);
});

test('a lesson shorter than twelve characters is not matched word for word, as the code says', {
  todo: 'DEFECT: groundLesson falls back to locate() without minChars, so "lock" or "test" is found word for word (even inside "latest")',
}, () => {
  assert.equal(status('lock', 'Lock the table.'), NOT_FOUND);
  assert.equal(status('test', 'Use the latest driver.'), NOT_FOUND);
  assert.equal(status('Roll back.', 'Never roll back without approval from the owner.'), NOT_FOUND);
});

test('two negations in separate clauses or sentences do not cancel each other out', {
  todo: 'DEFECT: negations are counted by parity over the whole enclosing text, so "Never X. Do not Y." supports "X and Y"',
}, () => {
  assert.equal(status('Deploy on Fridays and skip the review.', 'Never deploy on Fridays. Do not skip the review.'), NOT_FOUND);
  assert.equal(status('Deploy on Fridays and skip the review.', 'Never deploy on Fridays, and do not skip the review.'), NOT_FOUND);
  assert.equal(status('Skip the review for hotfixes on payments-db.', 'Nobody may deploy on Fridays, and we never skip the review for hotfixes on payments-db.'), NOT_FOUND);
});

test('"no more than", "more than", "fewer than" and "at least" are different bounds', {
  todo: 'DEFECT: negations() blanks "no more than" and the bound words are stopwords, so "more than 1000 rows" is found in "no more than 1000 rows"',
}, () => {
  const sample = 'Backfills on payments-db must be split into batches of no more than 1000 rows.';
  assert.equal(status('Backfills on payments-db must be split into batches of more than 1000 rows.', sample), NOT_FOUND);
  assert.equal(status('Backfills on payments-db must be split into batches of at least 1000 rows.', sample), NOT_FOUND);
  assert.equal(status('Backfills on payments-db must be split into batches of fewer than 1000 rows.',
    'Backfills on payments-db must be split into batches of more than 1000 rows.'), NOT_FOUND);
  assert.equal(status('Run migrations no later than 16:00 on Fridays.', 'Run migrations later than 16:00 on Fridays.'), NOT_FOUND);
});

test('a word of direction only the source sentence has still makes another lesson', {
  todo: 'DEFECT: agrees() checks the lesson\'s direction words in the source but not the source\'s in the lesson (before/unless/except dropped)',
}, () => {
  assert.equal(status('Restart the payment workers when the deploy finishes.', 'Restart the payment workers before the deploy finishes.'), NOT_FOUND);
  assert.equal(status('Run the full smoke test suite once the deploy is done', 'Run the full smoke test suite unless the deploy is done.'), NOT_FOUND);
  assert.equal(status('Freeze schema changes on payments-db for all teams.', 'Freeze schema changes on payments-db for all teams except the platform team.'), NOT_FOUND);
});

test('the unit after a number is kept as the number is: 30 seconds is not 30 minutes', {
  todo: 'DEFECT: specials() keeps "30" but not its unit, so "under 30 seconds" is found in "under 30 minutes"',
}, () => {
  assert.equal(status('Keep replica lag under 30 seconds on payments-db.', 'Keep replica lag under 30 minutes on payments-db.'), NOT_FOUND);
});

test('a negation written without its apostrophe still counts', {
  todo: 'DEFECT: NEGATIONS knows "don\'t" but not "dont", "wont", "cant", "isnt", common in comments',
}, () => {
  for (const negation of ['dont', 'wont', 'cant', 'shouldnt']) {
    assert.equal(status('Restart the payment workers after each deploy finishes.', `We ${negation} restart the payment workers after each deploy finishes.`), NOT_FOUND, negation);
  }
});

test('the quote of a long sentence shows the words the lesson was found by, and never half a character', {
  todo: 'DEFECT: quoteOf() keeps the first 499 code units of the sentence, which may not hold the match and may split a surrogate pair',
}, () => {
  const late = groundLesson('Every migration on payments-db sets lock_timeout.', sourceOf(`${'word '.repeat(200)}every migration on payments-db sets lock_timeout.`));
  assert.equal(late.status, FOUND);
  assert.match(late.quote, /payments-db sets lock_timeout/);
  const astral = `Every migration on payments-db sets lock_timeout ${'a'.repeat(449)}😀 tail.`;
  const { quote } = groundLesson('Every migration on payments-db sets lock_timeout', sourceOf(astral));
  assert.doesNotMatch(quote, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});

test('a negation that belongs to the lesson\'s own sentence is not borrowed from a sentence the splitter missed', {
  todo: 'DEFECT: no split after a closing quote (." Next), so a "no" of the previous sentence flips the parity and the lesson is found',
}, () => {
  assert.equal(status('Deploy on Fridays without review.', 'Careful, no shortcuts." Never deploy on Fridays without review.'), NOT_FOUND);
  // The same miss the other way round: a lesson that is there is reported as written by the AI (fail closed).
  assert.equal(status('Retry the payment twice before failing.', 'He said "never retry." Retry the payment twice before failing.'), FOUND);
});

test('a negation in a trailing clause that confirms the lesson does not hide it (fail closed)', {
  todo: 'DEFECT: "Run smoke tests before the deploy, not after." has one negation, so the lesson it states is "Not in the postmortem"',
}, () => {
  assert.equal(status('Run smoke tests before the deploy', 'Run smoke tests before the deploy, not after.'), FOUND);
});

test('an abbreviation such as "e.g." does not cut a sentence in two (fail closed)', {
  todo: 'DEFECT: "e.g. PgBouncer" splits the sentence, so a paraphrase whose words straddle it is not found',
}, () => {
  assert.equal(status('Use a connection pooler for every payments-db client.', 'Use a pooler, e.g. PgBouncer, for every payments-db client.'), FOUND);
});

test('a lesson word repeated far away in the same sentence does not undo a close match (fail closed)', {
  todo: 'DEFECT: bestSentence measures the spread over every occurrence of a matched word, not over the closest occurrences',
}, () => {
  assert.equal(status('Alpha bravo charlie delta echo.', `Echo delta charlie bravo ${'zulu '.repeat(40)}yankee.`), FOUND);
  assert.equal(status('Alpha bravo charlie delta echo.', `Echo delta charlie bravo ${'zulu '.repeat(40)}echo.`), FOUND);
});

test('a source object without a sentence list is not checked rather than a crash', {
  todo: 'DEFECT: groundLesson throws on { text } without sentences although its last line guards source.sentences?.length',
}, () => {
  assert.equal(groundLesson('Every migration on payments-db sets lock_timeout.', { text: 'Every migration on payments-db sets lock_timeout.' }).status, FOUND);
  assert.equal(groundLesson('Rotate the credentials of payments-db every quarter.', { text: 'Checkout was down.', sentences: null }).status, NOT_CHECKED);
});

test('a lesson heading of a long run of dots or colons is read in linear time', {
  todo: 'DEFECT: sectionKey() trims with /[\\s:.]+$/, quadratic on a long run of ".:" (20 000 chars ≈ 0.85 s, 40 000 ≈ 4 s, 100 KB > 25 s)',
}, () => {
  const started = performance.now();
  extractLessons(adfToBlocks(doc(paragraph(`${'.:'.repeat(10_000)}x`))));
  assert.ok(performance.now() - started < 200, `${performance.now() - started} ms`);
});

test('a list item of punctuation only is not proposed as a lesson', {
  todo: 'DEFECT: extractLessons proposes "..." and "-" as lessons; they have no letter or digit',
}, () => {
  assert.deepEqual(statements(doc(heading('Lessons'), bullets('...', '-', 'Add alerts'))), ['Add alerts']);
});
