import { evaluate } from './core/evaluate.js';
import { readItem } from './jira';
import { activeAttestations, activeClearance } from './store/items';
import { confirmedLessonsFor, knowledgeVersions } from './store/lessons';

// Field rules may name fields that the first read did not ask for.
const missingFieldIds = (lessons, item) => [
  ...new Set(
    lessons
      .flatMap((lesson) => lesson.checks)
      .filter((check) => check.kind === 'FIELD_RULE' && check.rule?.type === 'field' && check.rule.fieldId)
      .map((check) => check.rule.fieldId)
      .filter((fieldId) => !(fieldId in item.fields)),
  ),
];

// Reads a work item and everything the gate needs, then evaluates it. The
// workflow validator, the issue panel and the Rovo action all go through here,
// so they always agree. Returns null when the work item is not visible.
export const evaluateItem = async (idOrKey, { as = 'user' } = {}) => {
  let item = await readItem(idOrKey, { as });
  if (!item) return null;
  const [lessons, versions, attestations, clearance] = await Promise.all([
    confirmedLessonsFor(item.components),
    knowledgeVersions(item.components),
    activeAttestations(item.id),
    activeClearance(item.id),
  ]);
  const extraFields = missingFieldIds(lessons, item);
  if (extraFields.length) {
    item = (await readItem(item.id, { as, extraFields })) ?? item;
  }
  const evaluation = evaluate({ item, lessons, attestations, clearance, versions });
  return { item, lessons, attestations, clearance, versions, evaluation };
};
