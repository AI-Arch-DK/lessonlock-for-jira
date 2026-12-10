#!/usr/bin/env node
// Measures the rule-based lesson extractor (jira-app/src/core/extract.js) and
// the grounding check of AI-drafted lessons (jira-app/src/core/grounding.js)
// on public postmortems written by others. Offline: no AI call, no Forge call.
// The result is docs/measurements/extractor-and-grounding-2026-12.md.
//
// The texts themselves are never committed: the repository keeps only their
// addresses (docs/measurements/postmortem-corpus-2026-12.json). Fetch them
// into a folder of your own, then measure:
//
//   node scripts/measure-extractor.mjs fetch <folder>     # <folder>/<id>.html, one per corpus entry
//   node scripts/measure-extractor.mjs blocks <folder> <id>   # the blocks one page turns into
//   node scripts/measure-extractor.mjs measure <folder>   # the tables of the measurement, as JSON
//
// A page is read as a person pasting it into a Jira description would leave
// it: headings stay headings, list items stay list items, paragraphs stay
// paragraphs, code blocks and the page's navigation are dropped. The blocks
// are those adf.js makes of such a description, so the extractor and the
// grounding check run on what they would see in Jira.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url);
const { extractLessons } = await import(new URL('jira-app/src/core/extract.js', ROOT));
const { MAX_POSTMORTEM, postmortemText } = await import(new URL('jira-app/src/core/draft.js', ROOT));
const { groundLesson, sourceOf } = await import(new URL('jira-app/src/core/grounding.js', ROOT));

const CORPUS = new URL('docs/measurements/postmortem-corpus-2026-12.json', ROOT);
const CANDIDATES = new URL('docs/measurements/grounding-candidates-2026-12.json', ROOT);

// Jira's default limit of a text field such as the description.
const JIRA_TEXT_LIMIT = 32767;

// ---- HTML to blocks ---------------------------------------------------------

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  para: '¶', ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', times: '×',
  rarr: '→', larr: '←', laquo: '«', raquo: '»', shy: '', zwj: '', zwnj: '', thinsp: ' ', ensp: ' ', emsp: ' ',
};

const decode = (text) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });

// Elements whose content is not part of the postmortem.
const DROPPED = ['script', 'style', 'noscript', 'svg', 'template', 'head', 'nav', 'header', 'footer', 'aside', 'form', 'button', 'select', 'iframe'];

// How much paragraph text a piece of a page holds.
const prose = (html) => [...html.matchAll(/<p[\s>][\s\S]*?<\/p>/gi)].reduce((sum, match) => sum + match[0].replace(/<[^>]*>/g, '').length, 0);

const outer = (html, tag) => {
  const open = html.search(new RegExp(`<${tag}[\\s>]`, 'i'));
  const close = html.toLowerCase().lastIndexOf(`</${tag}>`);
  return open >= 0 && close > open ? html.slice(open, close) : null;
};

// The page's main text: the <article> with the most paragraph text when it
// holds at least half of the page's (a blog page lists related posts as
// articles too), else <main>, else <body>, else the page.
const mainOf = (html) => {
  const page = outer(html, 'body') ?? html;
  const articles = [...page.matchAll(/<article[\s>][\s\S]*?<\/article>/gi)].map((match) => match[0]);
  const best = articles.sort((a, b) => prose(b) - prose(a))[0];
  if (best && prose(best) >= prose(page) / 2) return best;
  return outer(page, 'main') ?? page;
};

const BLOCK_TAGS = new Set(['p', 'div', 'section', 'blockquote', 'tr', 'td', 'th', 'dt', 'dd', 'figcaption', 'table', 'hr', 'details', 'summary']);
const LISTS = new Set(['ul', 'ol']);

export const htmlToBlocks = (html) => {
  let page = String(html).replace(/<!--[\s\S]*?-->/g, ' ');
  for (const tag of DROPPED) page = page.replace(new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`, 'gi'), ' ');
  page = mainOf(page);
  // A second pass: <header> and <nav> inside the article.
  for (const tag of DROPPED) page = page.replace(new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`, 'gi'), ' ');
  // A plain-text mail in a list archive is one <pre> that holds more text than
  // the page's paragraphs: pasted into Jira, its body becomes a paragraph per
  // block of lines.
  const mail = decode((page.match(/<pre[\s>][\s\S]*?<\/pre>/i)?.[0] ?? '').replace(/<[^>]*>/g, ''));
  if (mail.length > prose(page)) {
    const text = mail;
    return text.split(/\n\s*\n/).map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean).map((part) => ({ type: 'paragraph', text: part }));
  }

  const blocks = [];
  // The open list items, innermost last: each collects its own text until a
  // nested list starts or the item ends, as adf.js reads a list item.
  const items = [];
  let buffer = '';
  let kind = 'paragraph';
  let pre = 0;

  const flush = () => {
    const text = decode(buffer).replace(/\s+/g, ' ').trim();
    buffer = '';
    if (!text.replace(/[\s​-‍⁠﻿]/g, '')) return;
    if (items.length) blocks.push({ type: 'item', text });
    else blocks.push({ type: kind, text });
  };

  const tokens = page.split(/(<[^>]*>)/);
  for (const token of tokens) {
    if (!token.startsWith('<')) {
      if (!pre) buffer += token;
      continue;
    }
    const match = token.match(/^<(\/?)([a-z][a-z0-9]*)/i);
    if (!match) continue;
    const closing = match[1] === '/';
    const tag = match[2].toLowerCase();
    if (tag === 'pre') {
      if (!closing) flush();
      pre += closing ? -1 : 1;
      pre = Math.max(pre, 0);
      continue;
    }
    if (pre) continue;
    if (tag === 'br') {
      buffer += ' ';
    } else if (/^h[1-6]$/.test(tag)) {
      flush();
      kind = closing ? 'paragraph' : 'heading';
      if (!closing) items.length = 0; // a heading ends any list
    } else if (tag === 'li') {
      flush();
      if (closing) items.pop();
      else items.push(tag);
    } else if (LISTS.has(tag)) {
      // A nested list: the parent item's own text comes first.
      flush();
    } else if (BLOCK_TAGS.has(tag)) {
      // Paragraphs inside a list item are its text, separated by a space.
      if (items.length) buffer += ' ';
      else flush();
    }
  }
  flush();
  return blocks;
};

// The blocks as a description's plain text, to measure its length.
const asText = (blocks) =>
  blocks.map((block) => (block.type === 'heading' ? `## ${block.text}` : block.type === 'item' ? `- ${block.text}` : block.text)).join('\n');

// ---- the measurement --------------------------------------------------------

const readCorpus = async () => JSON.parse(await readFile(CORPUS, 'utf8')).entries;

const loadBlocks = async (folder, id) => htmlToBlocks(await readFile(join(folder, `${id}.html`), 'utf8'));

const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Where a heading stands in the description's text, case and typographic
// apostrophes aside; -1 when it is not there.
const headingAt = (text, heading) => {
  const plain = (value) => value.toLowerCase().replace(/[’‘]/g, "'");
  return plain(text).indexOf(plain(`## ${heading}`));
};

const extractorRow = (entry, blocks) => {
  const result = extractLessons(blocks);
  const text = asText(blocks);
  const length = text.length;
  const hashes = result.proposals.map((proposal) => sha(proposal.statement));
  const judged = entry.judged ?? null;
  const forwardAt = entry.forwardHeading ? headingAt(text, entry.forwardHeading) : null;
  return {
    id: entry.id,
    chars: length,
    overJiraLimit: length > JIRA_TEXT_LIMIT,
    headings: blocks.filter((block) => block.type === 'heading').length,
    sections: result.sections,
    lessonSection: result.sections.some((section) => section.kind === 'lesson'),
    rationaleSection: result.sections.some((section) => section.kind === 'rationale'),
    proposals: result.proposals.length,
    truncated: result.truncated,
    proposalHashes: hashes,
    proposalTexts: result.proposals.map((proposal) => proposal.statement),
    // The hand judgement, per proposal by its hash: true for a real lesson.
    // A proposal the judgement does not name (the page changed) is unjudged.
    judgedReal: judged ? hashes.filter((hash) => judged[hash] === true).length : null,
    unjudged: judged ? hashes.filter((hash) => !(hash in judged)).length : null,
    forwardHeading: entry.forwardHeading ?? null,
    forwardHeadingFound: forwardAt === null ? null : forwardAt >= 0,
    // Past the part of the description an AI client is given (and grounding
    // checks against): MAX_POSTMORTEM characters.
    forwardBeyondAiWindow: forwardAt === null || forwardAt < 0 ? null : forwardAt >= MAX_POSTMORTEM,
  };
};

// A candidate names its postmortem and either quotes a sentence of it by its
// position among the grounding source's sentences (checked by hash: the
// sentence itself is not in the repository) or carries its own words: a
// paraphrase or an invented lesson.
const candidateStatement = (candidate, sentences) => {
  if (candidate.kind !== 'verbatim') return { statement: candidate.text };
  const sentence = sentences[candidate.sentence];
  if (!sentence) return { error: `no sentence ${candidate.sentence}` };
  if (sha(sentence) !== candidate.sha) return { error: `sentence ${candidate.sentence} changed (${sha(sentence)} ≠ ${candidate.sha})` };
  return { statement: sentence };
};

const grounding = async (folder) => {
  const { candidates } = JSON.parse(await readFile(CANDIDATES, 'utf8'));
  const rows = [];
  for (const candidate of candidates) {
    const blocks = await loadBlocks(folder, candidate.id);
    // As the app builds it (rovo.js incidentSource): the description as the
    // client was given it, cut at MAX_POSTMORTEM characters; no comments.
    const shown = sourceOf(postmortemText(blocks).text);
    // And the whole description, to tell the cut from the matching.
    const whole = sourceOf(asText(blocks));
    const { statement, error } = candidateStatement(candidate, whole.sentences.map((sentence) => sentence.text));
    if (error) {
      rows.push({ ...candidate, error });
      continue;
    }
    const app = groundLesson(statement, shown);
    const full = groundLesson(statement, whole);
    rows.push({
      id: candidate.id,
      kind: candidate.kind,
      edge: candidate.edge ?? null,
      expect: candidate.expect ?? null,
      asExpected: candidate.expect ? full.status === candidate.expect : null,
      statement: candidate.kind === 'verbatim' ? `[sentence ${candidate.sentence}]` : statement,
      app: app.status,
      full: full.status,
      fullQuoteHash: full.quote ? sha(full.quote) : null,
    });
  }
  const table = {};
  for (const row of rows.filter((r) => !r.error && !r.edge)) {
    table[row.kind] ??= { app: {}, full: {} };
    table[row.kind].app[row.app] = (table[row.kind].app[row.app] ?? 0) + 1;
    table[row.kind].full[row.full] = (table[row.kind].full[row.full] ?? 0) + 1;
  }
  return { rows, table };
};

const measure = async (folder, { texts = false } = {}) => {
  const corpus = await readCorpus();
  const extractor = [];
  for (const entry of corpus) {
    const blocks = await loadBlocks(folder, entry.id);
    const row = extractorRow(entry, blocks);
    if (!texts) delete row.proposalTexts;
    extractor.push(row);
  }
  const n = extractor.length;
  const withLessons = extractor.filter((row) => row.lessonSection).length;
  const judged = extractor.filter((row) => Number.isInteger(row.judgedReal));
  const proposed = judged.reduce((sum, row) => sum + row.proposals - row.unjudged, 0);
  const real = judged.reduce((sum, row) => sum + row.judgedReal, 0);
  const forward = extractor.filter((row) => row.forwardHeading);
  const summary = {
    postmortems: n,
    lessonHeadingRecognised: withLessons,
    noLessonHeading: n - withLessons,
    rationaleHeadingRecognised: extractor.filter((row) => row.rationaleSection).length,
    anyProposal: extractor.filter((row) => row.proposals > 0).length,
    medianProposalsAll: median(extractor.map((row) => row.proposals)),
    medianProposalsWhereRecognised: median(extractor.filter((row) => row.lessonSection).map((row) => row.proposals)),
    cutAtTen: extractor.filter((row) => row.truncated).length,
    overJiraLimit: extractor.filter((row) => row.overJiraLimit).length,
    forwardSectionByHand: forward.length,
    forwardSectionRecognised: forward.filter((row) => row.lessonSection).length,
    forwardHeadingMissingFromText: forward.filter((row) => row.forwardHeadingFound === false).length,
    forwardBeyondAiWindow: forward.filter((row) => row.forwardBeyondAiWindow).length,
    maxPostmortem: MAX_POSTMORTEM,
    judgedProposals: proposed,
    judgedReal: real,
    precision: proposed ? Number((real / proposed).toFixed(3)) : null,
  };
  return { summary, extractor, grounding: await grounding(folder) };
};

// ---- command line -----------------------------------------------------------

const [command, folder, id] = process.argv.slice(2);
if (command === 'fetch' && folder) {
  await mkdir(folder, { recursive: true });
  for (const entry of await readCorpus()) {
    const response = await fetch(entry.url, { headers: { 'user-agent': 'Mozilla/5.0 (measurement of a postmortem parser)' } });
    await writeFile(join(folder, `${entry.id}.html`), await response.text());
    console.log(`${entry.id}\t${response.status}`);
  }
} else if (command === 'blocks' && folder && id) {
  for (const block of await loadBlocks(folder, id)) console.log(`${block.type.padEnd(9)} ${block.text}`);
} else if (command === 'measure' && folder) {
  console.log(JSON.stringify(await measure(folder, { texts: process.argv.includes('--texts') }), null, 2));
} else {
  console.error('usage: measure-extractor.mjs fetch|measure <folder> [--texts] | blocks <folder> <id>');
  process.exit(2);
}
