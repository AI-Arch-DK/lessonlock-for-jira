// Finding a quote in a source text (K1). Used for the lessons an AI client
// drafts (core/grounding.js) and for the quote a person pastes to link a
// lesson to another incident (core/provenance.js). Whatever is returned is
// cut from the source through a position map, never taken from the words that
// were given. Pure: no Forge imports.

// Typographic quotes and dashes, written as the plain ones.
const PLAIN = new Map([
  ['‘', "'"], ['’', "'"], ['‚', "'"], ['‛', "'"], ['′', "'"],
  ['“', '"'], ['”', '"'], ['„', '"'], ['‟', '"'], ['″', '"'], ['«', '"'], ['»', '"'],
  ['‐', '-'], ['‑', '-'], ['‒', '-'], ['–', '-'], ['—', '-'], ['―', '-'], ['−', '-'],
]);

// The text lower-cased, typographic quotes and dashes made plain, every run of
// white space (non-breaking spaces included) one space, no space at either
// end. map[i] is the index in the original text of norm[i]; map[norm.length]
// is the original length.
export const normalizeWithMap = (text) => {
  const source = String(text ?? '');
  let norm = '';
  const map = [];
  let space = null;
  for (let index = 0; index < source.length;) {
    const char = String.fromCodePoint(source.codePointAt(index));
    if (/\s/u.test(char)) {
      if (norm && space === null) space = index;
      index += char.length;
      continue;
    }
    if (space !== null) {
      norm += ' ';
      map.push(space);
      space = null;
    }
    const out = PLAIN.get(char) ?? char.toLowerCase();
    for (let unit = 0; unit < out.length; unit += 1) {
      norm += out[unit];
      map.push(index);
    }
    index += char.length;
  }
  map.push(source.length);
  return { norm, map };
};

// The original text behind norm[start, end), with its original indexes.
const originalSpan = (source, { norm, map }, start, end) => {
  const text = String(source);
  let from = map[start];
  let to = end < norm.length ? map[end] : text.length;
  while (from < to && /\s/.test(text[from])) from += 1;
  while (to > from && /\s/.test(text[to - 1])) to -= 1;
  return { text: text.slice(from, to), from, to };
};

// Function words, modal verbs and words every lesson has. "no", "not" and
// "never" are here too: they do not tell two sentences apart by topic, and
// grounding checks negation separately.
export const STOPWORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'all', 'also', 'always', 'an', 'and', 'any', 'are', 'as', 'at', 'be',
  'been', 'before', 'being', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does', 'each', 'every', 'for', 'from',
  'had', 'has', 'have', 'here', 'how', 'if', 'in', 'into', 'is', 'it', 'its', 'least', 'less', 'make', 'may', 'might',
  'more', 'most', 'must', 'need', 'never', 'next', 'no', 'not', 'now', 'of', 'on', 'once', 'only', 'or', 'our', 'out',
  'over', 'same', 'shall', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their', 'them', 'then', 'there',
  'these', 'they', 'this', 'those', 'time', 'to', 'under', 'until', 'up', 'us', 'was', 'we', 'were', 'what', 'when',
  'where', 'which', 'while', 'who', 'will', 'with', 'would', 'you', 'your',
]);

// A light English stemmer, enough for "batches"/"batch", "locked"/"lock" and
// "capped"/"cap" (a doubled consonant before -ed or -ing is one).
const undouble = (word) => (/([b-df-hj-km-np-tv-z])\1$/.test(word) && !/(?:ll|ss|zz)$/.test(word) ? word.slice(0, -1) : word);
export const stem = (word) => {
  if (word.length > 5 && word.endsWith('ing')) return undouble(word.slice(0, -3));
  if (word.length > 4 && word.endsWith('ied')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('ed')) return undouble(word.slice(0, -2));
  if (word.length > 4 && /(?:ches|shes|sses|xes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
};

// Words of a normalized text with their positions; "payments-db",
// "lock_timeout", "don't" and "10:05" stay one word each.
const WORD = /[\p{L}\p{N}]+(?:[_:./'-][\p{L}\p{N}]+)*/gu;

export const wordsOf = (norm) => [...norm.matchAll(WORD)].map((match) => ({ text: match[0], start: match.index, end: match.index + match[0].length }));

const isSignificant = (word) => !STOPWORDS.has(word) && (word.length >= 3 || /\d/.test(word));

// The significant words of a normalized text, stemmed, in order, with
// positions. Here "payments-db" counts as "payments" (and "db", too short to
// count), so a paraphrase that writes the parts apart still matches.
export const significantWords = (norm) => {
  const words = [];
  for (const match of norm.matchAll(/[\p{L}\p{N}_]+/gu)) {
    const text = match[0];
    if (isSignificant(text)) words.push({ text, start: match.index, end: match.index + text.length, stem: stem(text) });
  }
  return words;
};

// What is stripped from a given quote before it is searched: a list bullet and
// quote marks around it; then, if it is not found as it is, the full stop or
// other closing punctuation too.
const trimMarks = (norm) => norm.replace(/^(?:[-*•]\s+)?["']*/, '').replace(/["']+$/, '').trim();
const trimPunctuation = (norm) => norm.replace(/["'.!?;:,]+$/, '').trim();

// Whether `candidate` at `at` in `norm` neither starts nor ends inside a word:
// an edge that is punctuation may touch anything.
const isWordChar = (char) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);
const bounded = (norm, candidate, at) =>
  (!isWordChar(candidate[0]) || !isWordChar(norm[at - 1])) &&
  (!isWordChar(candidate[candidate.length - 1]) || !isWordChar(norm[at + candidate.length]));

export const ANCHOR_WORDS = 4;
export const MAX_SPREAD = 1.6;

// Finds `quote` in `source`. Returns { kind: 'exact' | 'anchored', text, from,
// to }: the text cut from the source and its indexes there, or null. Exact: the normalized quote occurs as it is.
// Anchored: its first and last ANCHOR_WORDS significant words occur in the
// source in that order (all of them, for a quote of up to twice that many)
// within MAX_SPREAD times the quote's length; a quote with fewer significant
// words is no anchor at all. `minChars` refuses quotes too short to mean
// anything; `anchors: false` asks for the exact match only. `wholeWords` asks
// the exact match to start and end at word boundaries: grounding needs it, as
// "safe to retry" inside "unsafe to retry" is the opposite lesson.
export const locate = (source, quote, { minChars = 0, anchors = true, wholeWords = false } = {}) => {
  const src = normalizeWithMap(source);
  const marked = trimMarks(normalizeWithMap(quote).norm);
  const wanted = trimPunctuation(marked);
  if (!wanted || wanted.length < minChars || !src.norm) return null;
  for (const candidate of new Set([marked, wanted])) {
    for (let exact = src.norm.indexOf(candidate); exact >= 0; exact = src.norm.indexOf(candidate, exact + 1)) {
      if (!wholeWords || bounded(src.norm, candidate, exact)) {
        return { kind: 'exact', ...originalSpan(source, src, exact, exact + candidate.length) };
      }
    }
  }
  if (!anchors) return null;
  const words = significantWords(wanted).map((word) => word.stem);
  if (words.length < ANCHOR_WORDS) return null;
  const sequence = words.length <= 2 * ANCHOR_WORDS ? words : [...words.slice(0, ANCHOR_WORDS), ...words.slice(-ANCHOR_WORDS)];
  const limit = Math.ceil(wanted.length * MAX_SPREAD);
  const found = significantWords(src.norm);
  for (let first = 0; first < found.length; first += 1) {
    if (found[first].stem !== sequence[0]) continue;
    let at = first;
    let matched = 1;
    for (let next = first + 1; next < found.length && matched < sequence.length; next += 1) {
      if (found[next].end - found[first].start > limit) break;
      if (found[next].stem === sequence[matched]) {
        matched += 1;
        at = next;
      }
    }
    if (matched === sequence.length) {
      return { kind: 'anchored', ...originalSpan(source, src, found[first].start, found[at].end) };
    }
  }
  return null;
};
