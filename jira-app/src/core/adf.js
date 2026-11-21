// Jira REST API v3 returns rich text fields (such as the description) in the
// Atlassian Document Format (ADF): a JSON tree of nodes. Lesson extraction only
// needs a flat list of blocks in reading order, so this module walks the tree
// and keeps three kinds of block:
//   { type: 'heading', text }   — a heading node
//   { type: 'paragraph', text } — a paragraph outside any list
//   { type: 'item', text }      — one list item (bullet, numbered or task list)
// Nested list items become items of their own; the text of a list item is the
// text of its paragraphs, without the text of its nested lists.

const LIST_ITEM_TYPES = new Set(['listItem', 'taskItem']);

// Collects the visible text of an inline subtree. Emojis and status lozenges
// carry their text in attrs; hard breaks become spaces. A mention becomes
// "@someone": the person's display name is not copied into a lesson.
const inlineText = (node) => {
  if (!node || typeof node !== 'object') return '';
  switch (node.type) {
    case 'text':
      return typeof node.text === 'string' ? node.text : '';
    case 'hardBreak':
      return ' ';
    case 'mention':
      return '@someone';
    case 'emoji':
    case 'status':
      return typeof node.attrs?.text === 'string' ? node.attrs.text : '';
    case 'inlineCard':
      return typeof node.attrs?.url === 'string' ? node.attrs.url : '';
    default:
      return Array.isArray(node.content) ? node.content.map(inlineText).join('') : '';
  }
};

const clean = (text) => text.replace(/\s+/g, ' ').trim();

// Inline nodes sit directly inside a task item; block nodes (paragraphs) inside
// a list item. Inline text is joined as is, blocks are separated by a space.
const INLINE_TYPES = new Set(['text', 'hardBreak', 'mention', 'emoji', 'inlineCard', 'date', 'status']);

// Text of a list item: its own paragraphs (or a task item's inline content),
// but not the nested lists, which are emitted as separate items.
const listItemText = (node) => {
  let text = '';
  for (const child of node.content ?? []) {
    if (isList(child)) continue;
    text += INLINE_TYPES.has(child.type) ? inlineText(child) : ` ${inlineText(child)} `;
  }
  return clean(text);
};

const isList = (node) => ['bulletList', 'orderedList', 'taskList'].includes(node?.type);

const walk = (node, blocks) => {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'heading') {
    const text = clean(inlineText(node));
    if (text) blocks.push({ type: 'heading', text });
    return;
  }
  if (node.type === 'paragraph') {
    const text = clean(inlineText(node));
    if (text) blocks.push({ type: 'paragraph', text });
    return;
  }
  if (LIST_ITEM_TYPES.has(node.type)) {
    const text = listItemText(node);
    if (text) blocks.push({ type: 'item', text });
    // Nested lists inside the item follow as their own items.
    for (const child of node.content ?? []) {
      if (isList(child)) walk(child, blocks);
    }
    return;
  }
  // Containers (doc, lists, panels, expands, table cells…): descend.
  for (const child of node.content ?? []) walk(child, blocks);
};

// Whether a document holds any words a person wrote, anywhere in the tree:
// besides paragraphs, headings and list items, the text of code blocks,
// captions and decisions, which the block list leaves out (a SQL snippet
// under "What we will do differently" is not a lesson). Emojis, status
// lozenges, mentions and links by URL count as inlineText reads them. A media
// file, a date, a macro or a card with no URL alone holds no words. This is
// what a "field is filled" rule asks (core/fieldrule.js): a Rollback plan
// written as one code block is filled in.
export const hasWords = (document) =>
  (typeof document === 'string' ? document.trim() !== '' : clean(inlineText(document)) !== '');

// Accepts an ADF document, a plain string (Jira can return either, depending on
// the API version) or nothing, and returns the block list.
export const adfToBlocks = (document) => {
  if (typeof document === 'string') {
    return plainTextToBlocks(document);
  }
  const blocks = [];
  walk(document, blocks);
  return blocks;
};

// Plain text (or wiki markup) fallback: lines starting with "#", "h1." … "h6."
// are headings, lines starting with "-", "*", "•" or "1." are list items.
const plainTextToBlocks = (text) => {
  const blocks = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.match(/^(?:#{1,6}\s+|h[1-6]\.\s+)(.*)$/i);
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (heading) blocks.push({ type: 'heading', text: clean(heading[1]) });
    else if (item) blocks.push({ type: 'item', text: clean(item[1]) });
    else blocks.push({ type: 'paragraph', text: clean(line) });
  }
  return blocks.filter((block) => block.text);
};
