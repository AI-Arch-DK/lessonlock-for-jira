// Whether a lesson an AI client drafted can be found in the incident's own
// text (A7, decision M). The live run of the MCP drafting spike showed why: of
// five lessons a local model wrote, two came word for word from "What we will
// do differently" and three it made up, and the panel could not tell them
// apart. A lesson counts as found when a sentence of the description or the
// comments holds it, or most of its words; the person who confirms it then
// sees that sentence, or that the AI wrote the lesson itself.

// Function words, modal verbs and words every lesson has; they say nothing
// about whether two sentences are about the same thing.
const STOPWORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'all', 'also', 'always', 'an', 'and', 'any', 'are', 'as', 'at', 'be',
  'been', 'before', 'being', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does', 'each', 'every', 'for', 'from',
  'had', 'has', 'have', 'here', 'how', 'if', 'in', 'into', 'is', 'it', 'its', 'least', 'less', 'make', 'may', 'might',
  'more', 'most', 'must', 'need', 'never', 'next', 'no', 'not', 'now', 'of', 'on', 'once', 'only', 'or', 'our', 'out',
  'over', 'same', 'shall', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their', 'them', 'then', 'there',
  'these', 'they', 'this', 'those', 'time', 'to', 'under', 'until', 'up', 'us', 'was', 'we', 'were', 'what', 'when',
  'where', 'which', 'while', 'who', 'will', 'with', 'would', 'you', 'your',
]);

// A share of the lesson's significant words found in one sentence of the
// source, and at least this many of them (or all, for a shorter lesson).
export const GROUNDED_SHARE = 0.6;
const MIN_HITS = 3;
// The quote stored with the lesson and shown in the panel.
export const MAX_QUOTE = 500;

const normalize = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?;:,]+$/, '');

// A light English stemmer, enough for "batches"/"batch" and "locked"/"lock".
const stem = (word) => {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ied')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && /(?:ches|shes|sses|xes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
};

// The significant words of a text, stemmed, each once. Words of one or two
// letters count only when they hold a digit ("5s", "v2").
export const significantWords = (text) =>
  new Set(
    normalize(text)
      .split(/[^\p{L}\p{N}_]+/u)
      .filter((word) => word && !STOPWORDS.has(word) && (word.length >= 3 || /\d/.test(word)))
      .map(stem),
  );

const unbullet = (line) => line.replace(/^\s*(?:[-*•–—]\s+|\d+[.)]\s+)(?:\[[ xX]\]\s*)?/, '').trim();

// The sentences of the source texts, in order: one per line, and a line split
// after ".", "!" or "?" followed by a capital or a digit.
export const sourceSentences = (...texts) => {
  const sentences = [];
  for (const text of texts) {
    for (const line of String(text ?? '').split(/\r?\n/)) {
      // "### Comment of 2026-11-07" heads each comment (commentsText); not text.
      if (/^\s*#{1,6}\s/.test(line)) continue;
      const clean = unbullet(line).replace(/\s+/g, ' ');
      if (!clean) continue;
      for (const part of clean.split(/(?<=[.!?])\s+(?=["'“(]?[A-Z0-9])/)) {
        const sentence = part.trim();
        if (sentence.length >= 3) sentences.push(sentence);
      }
    }
  }
  return sentences;
};

const quoteOf = (sentence) => (sentence.length > MAX_QUOTE ? `${sentence.slice(0, MAX_QUOTE - 1)}…` : sentence);

// { grounded, quote }: the source sentence that holds the lesson, or the one
// with the largest share of its significant words when that share and the
// number of words found are high enough; otherwise not grounded, no quote.
export const groundLesson = (statement, sentences) => {
  const lesson = normalize(statement);
  if (!lesson || !sentences?.length) return { grounded: false, quote: null };
  // Word for word: the lesson is one sentence of the source, or inside one.
  const verbatim = lesson.length >= 12 ? sentences.find((sentence) => normalize(sentence).includes(lesson)) : null;
  if (verbatim) return { grounded: true, quote: quoteOf(verbatim) };
  const words = significantWords(statement);
  if (!words.size) return { grounded: false, quote: null };
  let best = null;
  for (const sentence of sentences) {
    const found = significantWords(sentence);
    let hits = 0;
    for (const word of words) if (found.has(word)) hits += 1;
    if (!best || hits > best.hits) best = { sentence, hits };
  }
  const grounded = best.hits / words.size >= GROUNDED_SHARE && best.hits >= Math.min(MIN_HITS, words.size);
  return grounded ? { grounded: true, quote: quoteOf(best.sentence) } : { grounded: false, quote: null };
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
