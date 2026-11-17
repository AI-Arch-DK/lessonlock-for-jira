// Shared test data: the demo world from docs/SCOPE.md. Incident OPS-12 broke
// checkout because a migration locked the orders table; PAY-48 is a change to
// the same component on its way to release.

export const doc = (...content) => ({ type: 'doc', version: 1, content });
export const heading = (text, level = 2) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] });
export const paragraph = (...parts) => ({
  type: 'paragraph',
  content: parts.map((part) => (typeof part === 'string' ? { type: 'text', text: part } : part)),
});
export const bullets = (...items) => ({
  type: 'bulletList',
  content: items.map((item) => ({
    type: 'listItem',
    content: Array.isArray(item) ? item : [paragraph(item)],
  })),
});

export const postmortem = doc(
  heading('Summary'),
  paragraph('Checkout was down for 40 minutes.'),
  heading('Root cause'),
  paragraph('A migration added an index without ', { type: 'text', text: 'lock_timeout', marks: [{ type: 'code' }] }, ' and locked the orders table.'),
  heading('What we will do differently'),
  bullets(
    'Every migration on payments-db sets lock_timeout.',
    'Schema changes carry the label `rollback-plan` before release.',
  ),
  heading('Timeline'),
  bullets('10:02 deploy', '10:42 rollback'),
);

export const lockTimeout = {
  id: 'L1',
  title: 'Every migration on payments-db sets lock_timeout.',
  state: 'CONFIRMED',
  components: ['payments-db'],
  checks: [{ id: 'C1', kind: 'ATTESTATION', title: 'Migration sets lock_timeout', rule: null }],
};

export const rollbackPlan = {
  id: 'L2',
  title: 'Schema changes carry a rollback plan.',
  state: 'CONFIRMED',
  components: ['payments-db'],
  checks: [{ id: 'C2', kind: 'FIELD_RULE', title: 'Label "rollback-plan" is present', rule: { type: 'label', label: 'rollback-plan' } }],
};

// Confirmed after the first approval: knowledge version 2 → 3.
export const replicaLag = {
  id: 'L3',
  title: 'Check replica lag before a backfill.',
  state: 'CONFIRMED',
  components: ['payments-db'],
  checks: [{ id: 'C3', kind: 'ATTESTATION', title: 'Replica lag checked before backfill', rule: null }],
};

export const cacheLesson = {
  id: 'L4',
  title: 'Warm the cache before switching traffic.',
  state: 'CONFIRMED',
  components: ['checkout-cache'],
  checks: [{ id: 'C4', kind: 'ATTESTATION', title: 'Cache warmed', rule: null }],
};

export const pay48 = (overrides = {}) => ({
  key: 'PAY-48',
  components: ['payments-db'],
  labels: ['rollback-plan'],
  fields: {},
  ...overrides,
});

// The postmortem questions are written in the panel, two Automation files and
// two documents; POSTMORTEM_QUESTIONS owns the words. Each medium decorates
// differently — the panel gives the hint its own line, the Jira comment
// italicises, Markdown numbers and emboldens, a design record puts the hint in
// brackets — so a check for "the same wording" drops decoration, letter case
// and trailing punctuation and asks only that the words be there, the hint
// right after its question. Tests that insisted on the decoration would break
// at the next medium and be "fixed" by bending the text.
export const plainWords = (text) =>
  String(text)
    .replace(/\\n/g, ' ')
    .replace(/[*_`>()[\]]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.,;:]+(?=\s|$)/g, '')
    .trim()
    .toLowerCase();

// Asserts that `text` quotes every question with its own hint close behind.
export const quotesQuestions = (text, questions, where, assert) => {
  const flat = plainWords(text);
  for (const { question, hint } of questions) {
    const q = plainWords(question);
    const h = plainWords(hint);
    const at = flat.indexOf(q);
    assert.ok(at >= 0, `${where}: "${question}" is missing`);
    assert.ok(flat.slice(at + q.length, at + q.length + h.length + 8).includes(h), `${where}: "${hint}" does not follow "${question}"`);
  }
};
