// Whether a lesson an AI client drafted can be found in the incident's own
// text (A7, decision M; K1). The live run of the MCP drafting spike showed why:
// of five lessons a local model wrote, two came from "What we will do
// differently" and three it made up, and the panel could not tell them apart.
// Three outcomes: found (with the sentence it came from, cut from the source),
// not found, and not checked: an empty or unreadable source is never taken
// for "not in the postmortem".
import { locate, MAX_SPREAD, normalizeWithMap, significantWords, wordsOf } from './quote.js';

export const GROUNDING = Object.freeze({ FOUND: 'found', NOT_FOUND: 'not-found', NOT_CHECKED: 'not-checked' });

// A share of the lesson's significant words found in one sentence of the
// source, and at least this many of them. A lesson with fewer significant
// words is found only word for word: three words prove nothing.
export const GROUNDED_SHARE = 0.6;
const MIN_HITS = 4;
// A lesson shorter than this is not matched word for word ("lock").
const MIN_EXACT = 12;
// The quote stored with the lesson and shown in the panel.
export const MAX_QUOTE = 500;

const quoteOf = (sentence) => (sentence.length > MAX_QUOTE ? `${sentence.slice(0, MAX_QUOTE - 1)}…` : sentence);

const pushSentence = (sentences, part, at) => {
  const trimmed = part.trim();
  if (trimmed.length < 3) return;
  const lead = part.indexOf(trimmed);
  sentences.push({ text: trimmed, start: at + lead, end: at + lead + trimmed.length });
};

// The incident's text as one source: the given texts joined by line breaks,
// and its sentences as spans of that text, one per line and a line split after
// ".", "!" or "?" followed by a capital or a digit. List bullets and the
// "### Comment of 2026-11-07" heading of each comment (commentsText) are not
// part of any sentence.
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
    const boundary = /(?<=[.!?])\s+(?=["'“(]?[A-Z0-9])/g;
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

// The sentences a found span lies in, cut from the source.
const enclosing = (source, span) => {
  const inside = source.sentences.filter((sentence) => sentence.end > span.from && sentence.start < span.to);
  return inside.length ? source.text.slice(inside[0].start, inside.at(-1).end) : span.text;
};

// Negation counted by parity, so "never … without" reads as an affirmation.
// "No more than 1000 rows" is a bound, not a negation.
const NEGATIONS = new Set(['no', 'not', 'never', 'none', 'nobody', 'nothing', 'nowhere', 'neither', 'nor', 'without', 'cannot']);
const negations = (text) => {
  const norm = normalizeWithMap(text).norm.replace(/\b(?:no|not) (?:more|less|fewer|later|earlier|longer|shorter|greater|higher|lower) than\b/g, ' ');
  return (norm.match(/[\p{L}\p{N}']+/gu) ?? []).filter((word) => NEGATIONS.has(word) || word.endsWith("n't")).length;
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

// Words that set when or on what condition a lesson holds. They are
// stopwords for matching (core/quote.js), so a paraphrase must keep them as
// they are: "after the deploy" against "before the deploy" is another lesson.
const DIRECTIONS = new Set(['before', 'after', 'until', 'unless', 'except']);
const directions = (statement) => wordsOf(normalizeWithMap(statement).norm).map((word) => word.text).filter((word) => DIRECTIONS.has(word));

// A paraphrase supports a lesson only with the same polarity and with every
// number, version, identifier and word of direction of the lesson in it:
// "never" against "always", "30 seconds" against "5 seconds", or "after"
// against "before", is another lesson.
export const agrees = (statement, quote) => {
  if (negations(statement) % 2 !== negations(quote) % 2) return false;
  const kept = new Set(wordsOf(normalizeWithMap(quote).norm).map((word) => word.text));
  return [...specials(statement), ...directions(statement)].every((word) => kept.has(word));
};

// Whether a found span is its whole sentence: the same words, whatever the
// punctuation around them.
const sameWords = (left, right) => {
  const words = (text) => wordsOf(normalizeWithMap(text).norm).map((word) => word.text).join(' ');
  return words(left) === words(right);
};

// The source sentence with the most of the lesson's significant words, when
// enough of them are there and they stand close together: the words found
// span at most MAX_SPREAD times the lesson's length, as for anchors, so a long
// sentence that only happens to hold the words does not count.
const bestSentence = (statement, sentences) => {
  const lesson = normalizeWithMap(statement).norm;
  const words = new Set(significantWords(lesson).map((word) => word.stem));
  if (words.size < MIN_HITS) return null;
  const limit = Math.ceil(lesson.length * MAX_SPREAD);
  let best = null;
  for (const sentence of sentences) {
    const matched = significantWords(normalizeWithMap(sentence.text).norm).filter((word) => words.has(word.stem));
    const hits = new Set(matched.map((word) => word.stem)).size;
    const spread = matched.length ? Math.max(...matched.map((word) => word.end)) - Math.min(...matched.map((word) => word.start)) : 0;
    if (!best || hits > best.hits || (hits === best.hits && spread < best.spread)) best = { sentence, hits, spread };
  }
  if (!best) return null;
  const enough = best.hits / words.size >= GROUNDED_SHARE && best.hits >= MIN_HITS;
  return enough && best.spread <= limit ? best.sentence : null;
};

// { status, quote } for one lesson against the source from sourceOf. A lesson
// that is a whole sentence of the source, word for word (after
// normalization), is found as it is. One found as part of a longer sentence,
// word for word or by its anchors, is found only if it agrees with that whole
// sentence, since the rest of the sentence can turn it around: "Never run
// migrations without lock_timeout." holds "run migrations without
// lock_timeout" word for word. A paraphrase found by most of its words is
// found only if it agrees with its sentence too. Agreeing means the same
// polarity and the lesson's numbers, identifiers and words of direction kept.
// `partial` says the source is incomplete (the comments could not be read): a
// lesson not found in it is then not checked rather than not found. So is a
// lesson not found in a source without a single sentence (only headings, or
// lines too short): there was nothing to check it against.
export const groundLesson = (statement, source, { partial = false } = {}) => {
  if (!source?.text?.trim()) return { status: GROUNDING.NOT_CHECKED, quote: null };
  if (!normalizeWithMap(statement).norm) return { status: GROUNDING.NOT_FOUND, quote: null };
  // The exact match comes first even when anchors are allowed, so a word for
  // word match that disagrees with its sentence goes straight to the last test.
  const span = locate(source.text, statement, { minChars: MIN_EXACT, anchors: false }) ?? locate(source.text, statement);
  if (span) {
    const sentence = enclosing(source, span);
    const whole = span.kind === 'exact' && sameWords(span.text, sentence);
    if (whole || agrees(statement, sentence)) return { status: GROUNDING.FOUND, quote: quoteOf(sentence) };
  }
  const best = bestSentence(statement, source.sentences);
  if (best && agrees(statement, best.text)) return { status: GROUNDING.FOUND, quote: quoteOf(best.text) };
  const unchecked = partial || !source.sentences?.length;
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
