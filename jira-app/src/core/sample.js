// Sample data for a first run (SCOPE item 10): an incident with a postmortem
// and a change on its way to release, both with a component the admin picks.
// No lessons are written: the person testing presses "Propose lessons" on the
// incident and confirms them, which is the loop Lessonlock is about.

export const SAMPLE_LABEL = 'lessonlock-sample';

const text = (value, marks) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const paragraph = (...content) => ({ type: 'paragraph', content });
const heading = (value) => ({ type: 'heading', attrs: { level: 2 }, content: [text(value)] });
const bullets = (...items) => ({ type: 'bulletList', content: items.map((item) => ({ type: 'listItem', content: [paragraph(...item)] })) });

// The postmortem uses the headings the rule-based extractor looks for: two
// lessons under "What we will do differently", the rationale under "Root
// cause", and a timeline the extractor ignores.
const postmortem = (component) => ({
  type: 'doc',
  version: 1,
  content: [
    heading('Summary'),
    paragraph(text('Checkout was down for 40 minutes. A schema migration on '), text(component, [{ type: 'code' }]), text(' locked the orders table.')),
    heading('Root cause'),
    paragraph(text('The migration added an index without '), text('lock_timeout', [{ type: 'code' }]), text(', waited behind a long transaction and blocked every write to orders.')),
    heading('What we will do differently'),
    bullets(
      [text(`Every migration on ${component} sets lock_timeout.`)],
      [text('Schema changes carry the label '), text('rollback-plan', [{ type: 'code' }]), text(' before release.')],
    ),
    heading('Timeline'),
    bullets([text('10:02 deploy of the migration')], [text('10:05 checkout errors start')], [text('10:42 rollback, checkout recovers')]),
    paragraph(text('Sample work item created by Lessonlock.', [{ type: 'em' }])),
  ],
});

const changeDescription = (component) => ({
  type: 'doc',
  version: 1,
  content: [
    paragraph(text('Adds an index on orders(customer_id) to speed up order history. Touches '), text(component, [{ type: 'code' }]), text('.')),
    paragraph(text('Sample work item created by Lessonlock. After the lessons from the sample incident are confirmed, moving this work item to Done is blocked until its checks pass and someone approves it in the Lessonlock panel.', [{ type: 'em' }])),
  ],
});

// Work item types: the incident prefers a type named like an incident, then a
// bug; the change prefers a task, then a story. Sub-task types never qualify.
const pick = (types, patterns) => {
  const candidates = (types ?? []).filter((type) => type && !type.subtask && type.id);
  for (const pattern of patterns) {
    const match = candidates.find((type) => pattern.test(String(type.name ?? '')));
    if (match) return match;
  }
  return candidates[0] ?? null;
};

export const sampleIssueTypes = (types) => ({
  incident: pick(types, [/incident/i, /^bug$/i, /bug/i, /^task$/i]),
  change: pick(types, [/^task$/i, /^story$/i, /change/i]),
});

// The fields of the two work items to create. component: { id, name } of a
// component of the project.
export const sampleItems = ({ projectId, component, types }) => {
  const chosen = sampleIssueTypes(types);
  if (!chosen.incident || !chosen.change) return null;
  return [
    {
      role: 'incident',
      fields: {
        project: { id: String(projectId) },
        issuetype: { id: String(chosen.incident.id) },
        summary: 'Sample incident: checkout down 40 min, a migration locked the orders table',
        description: postmortem(component.name),
        labels: [SAMPLE_LABEL, 'incident', 'postmortem'],
        components: [{ id: String(component.id) }],
      },
    },
    {
      role: 'change',
      fields: {
        project: { id: String(projectId) },
        issuetype: { id: String(chosen.change.id) },
        summary: 'Sample change: add an index to the orders table',
        description: changeDescription(component.name),
        labels: [SAMPLE_LABEL],
        components: [{ id: String(component.id) }],
      },
    },
  ];
};
