import { evaluate } from './core/evaluate.js';
import { applyTransition, fieldRuleIds, needsAvailability } from './core/fieldrule.js';
import { hasLinkRules, linksWithoutTargetType, withTargetTypes } from './core/linkrule.js';
import { standingOverride } from './core/override.js';
import { readLessonScope, scopeLessons } from './core/scope.js';
import { SUBTASK_SKIPPED, skipsSubtask } from './core/subtask.js';
import { availableFieldIds, readItem } from './jira';
import { activeAttestations, activeClearance } from './store/items';
import { logError } from './log';
import { latestOverride } from './store/overrides';
import { confirmedLessonsFor, knowledgeVersions, linkedProjects } from './store/lessons';
import { getSettings } from './store/settings';

// How many linked work items, at most, the gate reads to learn their type.
const MAX_LINK_LOOKUPS = 5;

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

// The lessons that apply where the work item is (decision S2,
// core/scope.js): all of them, unless an admin narrowed lessons to the
// project of their incident. The setting is read only when lessons were found.
const inScope = async (lessons, item) => {
  if (!lessons.length) return lessons;
  const scope = readLessonScope((await getSettings()).lessonScope);
  if (scope !== 'project') return lessons;
  let linkedOf;
  try {
    linkedOf = await linkedProjects(lessons.map((lesson) => lesson.id));
  } catch (error) {
    // Fail closed: when the further incidents cannot be read, every lesson applies.
    logError('lesson-scope-unreadable', error);
    return lessons;
  }
  return scopeLessons(lessons, { scope, projectId: item.projectId, linkedOf });
};

// Reads a work item and everything the gate needs, then evaluates it. The
// workflow validator, the issue panel and the Rovo action all go through here,
// so the rule is one and they cannot differ in their logic; what each of them
// sees can differ, since the caller decides whom the reads are made as (`as`).
// Returns null when the work item is not visible.
// modifiedFields: what the transition screen set (the validator only); those
// values count over the stored ones, components included, so the lessons are
// chosen for the work item as the transition leaves it.
export const evaluateItem = async (idOrKey, { as = 'user', modifiedFields = null } = {}) => {
  const read = await readItem(idOrKey, { as });
  let item = applyTransition(read, modifiedFields);
  if (!item) return null;
  // A sub-task on a site where the gate does not apply to sub-tasks (decision
  // S4): no lesson applies, whatever its components. The setting is read only
  // for a sub-task.
  const skipped = item.subtask && skipsSubtask(item, (await getSettings()).gateSubtasks) ? SUBTASK_SKIPPED : null;
  const [found, versions, attestations, clearance, lastOverride] = await Promise.all([
    skipped ? [] : confirmedLessonsFor(item.components),
    knowledgeVersions(item.components),
    activeAttestations(item.id),
    activeClearance(item.id),
    // An override only lets something through: when it cannot be read (the
    // table not there yet, right after an upgrade), there is none.
    latestOverride(item.id).catch((error) => {
      logError('override-unreadable', error);
      return null;
    }),
  ]);
  const lessons = await inScope(found, item);
  // A project admin's override of a block, while it stands (core/override.js).
  const { override } = standingOverride(lastOverride, versions, Date.now());
  // Link rules read the stored links (the first read did not ask for them),
  // whatever the transition screen added.
  const extraFields = [...missingFieldIds(lessons, item), ...(hasLinkRules(lessons) && !('issuelinks' in read.fields) ? ['issuelinks'] : [])];
  if (extraFields.length) {
    item = applyTransition(await readItem(item.id, { as, extraFields }), modifiedFields) ?? item;
  }
  // A link added on the transition screen may name only the other work item:
  // its type is read too, as the caller (the app, for the gate), at most a few.
  const untyped = hasLinkRules(lessons) ? linksWithoutTargetType(item.fields?.issuelinks).slice(0, MAX_LINK_LOOKUPS) : [];
  if (untyped.length) {
    const others = await Promise.all(untyped.map((ref) => readItem(ref, { as })));
    const typeByRef = new Map(untyped.map((ref, index) => [ref, others[index]?.issueTypeId ?? null]).filter(([, typeId]) => typeId));
    item = { ...item, fields: { ...item.fields, issuelinks: withTargetTypes(item.fields.issuelinks, typeByRef) } };
  }
  // A field rule whose field looks empty: the edit metadata tells an empty
  // field from one the work item does not have. Asked only then, as the app.
  const ruleFields = fieldRuleIds(lessons);
  if (ruleFields.length && needsAvailability(ruleFields, item.fields)) {
    item = { ...item, availableFields: await availableFieldIds(item.id) };
  }
  const evaluation = evaluate({ item, lessons, attestations, clearance, versions, override, skipped });
  // sitewide: the lessons found before the project scope, for the panel's
  // Link an existing lesson only; the gate decides by `lessons`.
  return { item, lessons, sitewide: found, attestations, clearance, versions, evaluation, override, lastOverride };
};
