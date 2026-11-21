// Whether a lesson an AI client drafted can be found in the incident's own
// text (A7, decision M; K1). The live run of the MCP drafting spike showed why:
// of five lessons a local model wrote, two came from "What we will do
// differently" and three it made up, and the panel could not tell them apart.
// Three outcomes: found (with the sentence it came from, cut from the source),
// not found, and not checked: an empty or unreadable source is never taken
// for "not in the postmortem".
import { locate, MAX_SPREAD, normalizeWithMap, significantWords, stem, STOPWORDS, wordsOf } from './quote.js';

export const GROUNDING = Object.freeze({ FOUND: 'found', NOT_FOUND: 'not-found', NOT_CHECKED: 'not-checked' });

// A share of the lesson's significant words found in one sentence of the
// source, and at least this many of them. A lesson with fewer significant
// words is found only word for word: three words prove nothing.
export const GROUNDED_SHARE = 0.6;
const MIN_HITS = 4;
// A lesson shorter than this is not matched word for word ("lock"), neither
// exactly nor by anchors.
const MIN_EXACT = 12;
// The quote stored with the lesson and shown in the panel.
export const MAX_QUOTE = 500;

// The sentence as the quote, or, for a sentence longer than MAX_QUOTE, a
// window of it around the words the lesson was found by, so the quote always
// shows them; "…" marks each cut. Cuts fall between code points, never inside
// a surrogate pair.
const quoteOf = (sentence, from = 0, to = 0) => {
  const { length } = sentence;
  if (length <= MAX_QUOTE) return sentence;
  let start;
  let end;
  if (to <= MAX_QUOTE - 1) [start, end] = [0, MAX_QUOTE - 1];
  else if (from >= length - (MAX_QUOTE - 1)) [start, end] = [length - (MAX_QUOTE - 1), length];
  else {
    // Cut at both ends: the words found in the middle of what is left.
    const room = MAX_QUOTE - 2;
    start = Math.max(0, from - Math.floor(Math.max(0, room - (to - from)) / 2));
    end = start + room;
  }
  // A leading cut starts at the next word when one begins soon enough.
  const space = sentence.indexOf(' ', start);
  if (start > 0 && space >= 0 && space < Math.min(from, start + 30)) start = space + 1;
  if (start > 0 && /[\uDC00-\uDFFF]/.test(sentence[start])) start += 1;
  if (end < length && /[\uD800-\uDBFF]/.test(sentence[end - 1])) end -= 1;
  return `${start > 0 ? '…' : ''}${sentence.slice(start, end)}${end < length ? '…' : ''}`;
};

const pushSentence = (sentences, part, at) => {
  const trimmed = part.trim();
  if (trimmed.length < 3) return;
  const lead = part.indexOf(trimmed);
  sentences.push({ text: trimmed, start: at + lead, end: at + lead + trimmed.length });
};

// The incident's text as one source: the given texts joined by line breaks,
// and its sentences as spans of that text, one per line and a line split after
// ".", "!" or "?" (and any closing quotes or brackets right after it) followed
// by a capital or a digit, but not after "e.g.", "i.e.", "cf." or "vs.". List
// bullets and the "### Comment of 2026-11-07" heading of each comment
// (commentsText) are not part of any sentence.
export const sourceOf = (...texts) => {
  const text = texts.map((part) => String(part ?? '')).filter((part) => part.trim()).join('\n');
  const sentences = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    const lineStart = offset;
    offset += line.length + 1;
    if (/^\s*#{1,6}\s/.test(line)) continue;
    const bullet = line.match(/^\s*(?:[-*•–—]\s+|\d+[.)]\s+)(?:\[[ xX]\]\s*)?/);
    const bodyStart = lineStart + (bullet ? bullet[0].length : 0);
    const body = text.slice(bodyStart, lineStart + line.length);
    const boundary = /(?<=[.!?]["'”’)\]]*)(?<!\b(?:[Ee]\.[Gg]|[Ii]\.[Ee]|[Cc]f|[Vv]s)\.)\s+(?=["'“(]?[A-Z0-9])/g;
    let last = 0;
    for (let match = boundary.exec(body); match; match = boundary.exec(body)) {
      pushSentence(sentences, body.slice(last, match.index), bodyStart + last);
      last = match.index + match[0].length;
    }
    pushSentence(sentences, body.slice(last), bodyStart + last);
  }
  return { text, sentences };
};

export const sourceSentences = (...texts) => sourceOf(...texts).sentences.map((sentence) => sentence.text);

// The sentences a found span lies in, cut from the source, with where the
// span starts and ends inside that text, and how many sentences it spans.
const enclosing = (source, span) => {
  const inside = source.sentences.filter((sentence) => sentence.end > span.from && sentence.start < span.to);
  if (!inside.length) return { text: span.text, from: 0, to: span.text.length, count: 0 };
  const start = inside[0].start;
  return { text: source.text.slice(start, inside.at(-1).end), from: span.from - start, to: span.to - start, count: inside.length };
};

// Bounds are words of their own, like numbers: "no more than 1000 rows" is
// "at most", and "more than 1000 rows" is another lesson. They are found in
// normalized text; a negated bound is not a negation.
const UP = 'more|greater|higher|longer|larger|bigger';
const DOWN = 'less|fewer|lower|shorter|smaller';
const BOUND = new RegExp(`\\b(?:(no|not) )?(${UP}|${DOWN}|later|earlier|sooner) than\\b|\\bat (most|least)\\b`, 'g');
const boundOf = (negated, word, at) => {
  if (at) return at === 'most' ? 'at-most' : 'at-least';
  const kind = new RegExp(`^(?:${UP})$`).test(word) ? 'more' : new RegExp(`^(?:${DOWN})$`).test(word) ? 'less' : word === 'later' ? 'later' : 'earlier';
  if (!negated) return `${kind}-than`;
  return { more: 'at-most', less: 'at-least', later: 'not-later-than', earlier: 'not-earlier-than' }[kind];
};
const boundsOf = (norm) => [...norm.matchAll(BOUND)].map((match) => boundOf(match[1], match[2], match[3]));

// Negation counted by parity, so "never … without" reads as an affirmation.
// Written without the apostrophe ("dont"), as comments often are, it counts too.
const NEGATIONS = new Set([
  'no', 'not', 'never', 'none', 'nobody', 'nothing', 'nowhere', 'neither', 'nor', 'without', 'cannot',
  'dont', 'doesnt', 'didnt', 'wont', 'cant', 'isnt', 'arent', 'wasnt', 'werent', 'shouldnt', 'wouldnt', 'couldnt',
  'mustnt', 'hasnt', 'havent', 'hadnt',
]);
const negationsIn = (norm) =>
  (norm.replace(BOUND, ' ').match(/[\p{L}\p{N}']+/gu) ?? []).filter((word) => NEGATIONS.has(word) || word.endsWith("n't")).length;
const negations = (text) => negationsIn(normalizeWithMap(text).norm);

// Parity over a whole sentence lets two negations in different clauses cancel
// out: "Never deploy on Fridays, and do not skip the review." is not "deploy
// on Fridays and skip the review". Without a parser, clauses are what lies
// between ",", ";", ":", a sentence end, a spaced dash or "and", "but", "or"
// (so a comma more or less before them changes nothing). Each clause of the
// source that holds words of the lesson must have the parity of a clause of
// the lesson that holds the same words. This is checked on top of the parity
// of the whole text, never instead of it: a negation in a clause with none of
// the lesson's words ("Never, for any reason, run …") still turns it around.
const CLAUSE = /[,;:.!?]+["'”’)\]]*(?:\s+|$)|\s-+\s|\b(?:and|but|or)\b/g;
const clausesOf = (norm) =>
  norm.split(CLAUSE).map((clause) => ({ parity: negationsIn(clause) % 2, stems: significantWords(clause).map((word) => word.stem) }));
const clausesAgree = (statementNorm, quoteNorm) => {
  const parities = new Map();
  for (const clause of clausesOf(statementNorm)) {
    for (const word of clause.stems) parities.set(word, (parities.get(word) ?? new Set()).add(clause.parity));
  }
  return clausesOf(quoteNorm).every((clause) => clause.stems.every((word) => !parities.has(word) || parities.get(word).has(clause.parity)));
};

// Words of a lesson that a paraphrase must keep as they are: numbers,
// versions and identifiers ("30", "v2", "lock_timeout", "payments-db"),
// capitals ("CVV"), and Latin words in a lesson written in another script.
const specials = (statement) => {
  const text = String(statement ?? '');
  const otherScript = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text.replace(/[^\p{L}]/gu, ''));
  const words = [...text.matchAll(/[\p{L}\p{N}]+(?:[_:./'-][\p{L}\p{N}]+)*/gu)].map((match) => match[0]);
  return words
    .filter((word) => /\d/.test(word) || /[_:./-]/.test(word) || /^\p{Lu}{2,}$/u.test(word) || (otherScript && /^\p{Script=Latin}/u.test(word)))
    .map((word) => normalizeWithMap(word).norm);
};

// A number keeps the word of its unit with it: "30 seconds" against "30
// minutes" is another lesson. A unit is the word right after the number,
// letters only and not a stopword ("at 16:00 on Fridays" has none).
const unitsOf = (norm) => {
  const words = wordsOf(norm);
  return words.flatMap((word, index) => {
    const next = words[index + 1];
    const unit = next && /^\d+(?:[.,:]\d+)*$/.test(word.text) && norm.slice(word.end, next.start) === ' ' &&
      /^\p{L}+$/u.test(next.text) && !STOPWORDS.has(next.text);
    return unit ? [`${word.text} ${stem(next.text)}`] : [];
  });
};

// Words that set when or on what condition a lesson holds. They are
// stopwords for matching (core/quote.js), so a paraphrase must keep them as
// they are: "after the deploy" against "before the deploy" is another lesson.
// They are required both ways: a source sentence that says "unless" or
// "except" where the lesson says nothing sets a condition the lesson drops.
const DIRECTIONS = new Set(['before', 'after', 'until', 'unless', 'except']);
const directions = (norm) => wordsOf(norm).map((word) => word.text).filter((word) => DIRECTIONS.has(word));

// "unsafe" against "safe", "unlock" against "lock": a negating prefix on a
// word of the other text turns it around, and a paraphrase found by most of
// its words would not notice, as the prefixed word is simply not among them.
const PREFIXED = /^(?:un|non-?)(\p{L}{3,})$/u;
const prefixClash = (left, right) => {
  const stems = (norm) => new Set(wordsOf(norm).map((word) => stem(word.text)));
  const there = stems(right);
  return [...stems(left)].some((word) => {
    const base = word.match(PREFIXED)?.[1];
    return base !== undefined && there.has(stem(base)) && !there.has(word);
  });
};

// A paraphrase supports a lesson only with the same polarity, clause by
// clause and without a negating prefix the other lacks, with every number
// (and its unit), version, identifier and bound of the lesson in it, and with
// the same words of direction: "never" against "always", "unsafe" against
// "safe", "30 seconds" against "5 seconds", "more than" against "no more
// than", or "after" against "before", is another lesson.
export const agrees = (statement, quote) => {
  const lesson = normalizeWithMap(statement).norm;
  const sentence = normalizeWithMap(quote).norm;
  if (negationsIn(lesson) % 2 !== negationsIn(sentence) % 2) return false;
  if (!clausesAgree(lesson, sentence) || prefixClash(lesson, sentence) || prefixClash(sentence, lesson)) return false;
  const kept = new Set(wordsOf(sentence).map((word) => word.text));
  if (![...specials(statement), ...directions(lesson)].every((word) => kept.has(word))) return false;
  const given = new Set(directions(lesson));
  if (!directions(sentence).every((word) => given.has(word))) return false;
  const bounds = new Set(boundsOf(sentence));
  if (!boundsOf(lesson).every((bound) => bounds.has(bound))) return false;
  const units = new Set(unitsOf(sentence));
  return unitsOf(lesson).every((unit) => units.has(unit));
};

// Whether a found span is its whole sentence: the same words, whatever the
// punctuation around them.
const sameWords = (left, right) => {
  const words = (text) => wordsOf(normalizeWithMap(text).norm).map((word) => word.text).join(' ');
  return words(left) === words(right);
};

// The narrowest stretch of `matched` (words in order, with positions) that
// holds every stem among them once: a word that comes again far away does not
// widen it.
const narrowest = (matched) => {
  const need = new Set(matched.map((word) => word.stem)).size;
  const count = new Map();
  let have = 0;
  let best = null;
  for (let left = 0, right = 0; right < matched.length; right += 1) {
    const added = matched[right].stem;
    count.set(added, (count.get(added) ?? 0) + 1);
    if (count.get(added) === 1) have += 1;
    for (; have === need; left += 1) {
      const width = matched[right].end - matched[left].start;
      if (!best || width < best.width) best = { width, from: matched[left].start, to: matched[right].end };
      const dropped = matched[left].stem;
      count.set(dropped, count.get(dropped) - 1);
      if (count.get(dropped) === 0) have -= 1;
    }
  }
  return best ?? { width: 0, from: 0, to: 0 };
};

// The source sentence with the most of the lesson's significant words, when
// enough of them are there and they stand close together: the words found
// span at most MAX_SPREAD times the lesson's length, as for anchors, so a long
// sentence that only happens to hold the words does not count. Returns the
// sentence and where those words lie in it.
const bestSentence = (statement, sentences) => {
  const lesson = normalizeWithMap(statement).norm;
  const words = new Set(significantWords(lesson).map((word) => word.stem));
  if (words.size < MIN_HITS) return null;
  const limit = Math.ceil(lesson.length * MAX_SPREAD);
  let best = null;
  for (const sentence of sentences) {
    const normalized = normalizeWithMap(sentence.text);
    const matched = significantWords(normalized.norm).filter((word) => words.has(word.stem));
    const hits = new Set(matched.map((word) => word.stem)).size;
    const window = narrowest(matched);
    if (!best || hits > best.hits || (hits === best.hits && window.width < best.spread)) {
      best = { sentence, hits, spread: window.width, from: normalized.map[window.from], to: normalized.map[window.to] ?? sentence.text.length };
    }
  }
  if (!best) return null;
  const enough = best.hits / words.size >= GROUNDED_SHARE && best.hits >= MIN_HITS;
  return enough && best.spread <= limit ? best : null;
};

// { status, quote } for one lesson against the source from sourceOf. A lesson
// that is a whole sentence of the source, word for word (after
// normalization), is found as it is. One found as part of a longer sentence,
// word for word or by its anchors, is found only if it agrees with that whole
// sentence, since the rest of the sentence can turn it around: "Never run
// migrations without lock_timeout." holds "run migrations without
// lock_timeout" word for word. Word for word means whole words ("safe" is not
// in "unsafe"), and anchors must lie within one sentence: two sentences each
// with its own "never" do not make one affirmation. A paraphrase found by
// most of its words is found only if it agrees with its sentence too.
// Agreeing means the same polarity, clause by clause, and the lesson's
// numbers, identifiers, bounds and words of direction kept.
// `partial` says the source is incomplete (the comments could not be read): a
// lesson not found in it is then not checked rather than not found. So is a
// lesson not found in a source without a single sentence (only headings, or
// lines too short): there was nothing to check it against.
export const groundLesson = (statement, source, { partial = false } = {}) => {
  if (typeof source?.text !== 'string' || !source.text.trim()) return { status: GROUNDING.NOT_CHECKED, quote: null };
  // A source built by hand without its sentences is read as one without any:
  // only a word for word match counts, as for a source of headings.
  const sentences = Array.isArray(source.sentences) ? source.sentences : [];
  const checked = { text: source.text, sentences };
  if (!normalizeWithMap(statement).norm) return { status: GROUNDING.NOT_FOUND, quote: null };
  // The exact match comes first (locate tries it before anchors), so a word
  // for word match that disagrees with its sentence goes straight to the last
  // test.
  const span = locate(source.text, statement, { minChars: MIN_EXACT, wholeWords: true });
  if (span) {
    const sentence = enclosing(checked, span);
    const whole = span.kind === 'exact' && sameWords(span.text, sentence.text);
    const within = span.kind === 'exact' || sentence.count <= 1;
    if (whole || (within && agrees(statement, sentence.text))) {
      return { status: GROUNDING.FOUND, quote: quoteOf(sentence.text, sentence.from, sentence.to) };
    }
  }
  const best = bestSentence(statement, sentences);
  if (best && agrees(statement, best.sentence.text)) return { status: GROUNDING.FOUND, quote: quoteOf(best.sentence.text, best.from, best.to) };
  const unchecked = partial || !sentences.length;
  return { status: unchecked ? GROUNDING.NOT_CHECKED : GROUNDING.NOT_FOUND, quote: null };
};

// Lines that try to give an AI reader orders. Only flagged in the audit log:
// the text is still the team's own, and nothing is blocked.
const INJECTION = [
  /\bignore\s+(?:all\s+|any\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|prompts?|rules|messages)\b/i,
  /\bdisregard\s+(?:all\s+|any\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier)\b/i,
  /\byou\s+are\s+now\b/i,
  /\bsystem\s+prompt\b/i,
];

export const looksLikeInjection = (...texts) => texts.some((text) => INJECTION.some((pattern) => pattern.test(String(text ?? ''))));
