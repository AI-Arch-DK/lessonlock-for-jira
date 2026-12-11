// "Field not empty" rules (2026-11-08, wave 1): a confirmed lesson can require
// a Jira field to be filled in on every work item it applies to. This module
// decides which fields a rule may name, what counts as empty, and whether a
// field is on the work item at all. Pure: no Forge imports; jira.js reads the
// field list and the work item, service.js passes them in.
import { hasWords } from './adf.js';
import { normalizeComponents } from './components.js';
import { mergeLinks } from './linkrule.js';

// Empty: nothing, blank text, an empty list or object, a rich text document
// without any words (an empty document, empty paragraphs, line breaks only, or
// only a media file, a date or a macro: adf.js hasWords reads the whole tree,
// code blocks included), an option whose value is empty (a cascading select is
// decided by its parent). Not empty: a number (0 included), a date, a chosen
// option, a person.
// Text counts without white space and without invisible format characters
// (zero-width spaces and joiners, the word joiner, the soft hyphen: Unicode
// category Cf), so text made only of them is empty. A list is empty when every
// member is: [null], [""] and [{ value: "" }] are as empty as []. An option
// shaped as { name } (a version, a component) is empty when its name is, as
// one shaped as { value } is (TD-LL-028, 2026-12-11).
const INVISIBLE = /[\s\p{Cf}]/gu;
export const isEmptyValue = (value) => {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.replace(INVISIBLE, '') === '';
  if (Array.isArray(value)) return value.every(isEmptyValue);
  if (typeof value === 'object' && value.type === 'doc') return !hasWords(value);
  if (typeof value === 'object' && Object.hasOwn(value, 'value')) return isEmptyValue(value.value);
  // A person is chosen by their account, whatever their name reads.
  if (typeof value === 'object' && Object.hasOwn(value, 'accountId')) return isEmptyValue(value.accountId);
  if (typeof value === 'object' && Object.hasOwn(value, 'name')) return isEmptyValue(value.name);
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
};

// Whether a field rule's field is FILLED, EMPTY or UNAVAILABLE on a work item.
//   fields    — the work item's fields as Jira returned them;
//   available — the IDs of the fields the work item has (from its edit
//               metadata), or null when they were not asked for.
// A field the work item does not have (not in its project or type, not on
// its screens, or deleted) is UNAVAILABLE, not EMPTY: nobody can fill it in
// there, so the rule reports that instead of an empty field.
export const FIELD_STATES = Object.freeze({ FILLED: 'FILLED', EMPTY: 'EMPTY', UNAVAILABLE: 'UNAVAILABLE' });

// edited — the fields set on the transition screen (applyTransition): such a
// field is on the work item whatever its edit screen shows.
export const fieldState = ({ fields, fieldId, available = null, edited = null }) => {
  if (available && !available.has(fieldId) && !edited?.has(fieldId)) return FIELD_STATES.UNAVAILABLE;
  if (!fields || !Object.hasOwn(fields, fieldId)) return FIELD_STATES.UNAVAILABLE;
  return isEmptyValue(fields[fieldId]) ? FIELD_STATES.EMPTY : FIELD_STATES.FILLED;
};

// The kinds of field a rule may name, as the panel shows them. Fields that
// always have a value (summary, status, …), and labels and components, which
// Lessonlock reads in other ways, are not offered.
const EXCLUDED = new Set([
  'summary', 'issuetype', 'status', 'project', 'reporter', 'creator', 'created', 'updated', 'lastViewed', 'labels',
  'components', 'issuekey', 'thumbnail', 'watches', 'votes', 'timetracking', 'attachment', 'comment', 'worklog',
  'issuelinks', 'subtasks', 'parent', 'statuscategorychangedate', 'resolutiondate', 'workratio', 'progress',
  'aggregateprogress', 'aggregatetimespent', 'aggregatetimeestimate', 'aggregatetimeoriginalestimate', 'timespent',
  'timeestimate', 'timeoriginalestimate', 'security', 'statusCategory', 'resolution', 'priority',
]);

const TEXTAREA = 'com.atlassian.jira.plugin.system.customfieldtypes:textarea';
// Fields that Jira or an app fills in and people cannot: never required.
const READ_ONLY = /:(?:forms-[\w-]+|read-only-[\w-]+|jpo-[\w-]+|firstresponsedate|sd-request-feedback-date)$/;

// "paragraph", "text", "number", … for a field of /rest/api/3/field, or null
// when a rule cannot name it.
export const fieldTypeOf = (field) => {
  const schema = field?.schema ?? {};
  if (!field?.id || EXCLUDED.has(field.id) || READ_ONLY.test(schema.custom ?? '')) return null;
  switch (schema.type) {
    case 'string':
      if (field.id === 'description' || schema.custom === TEXTAREA) return 'paragraph';
      return 'text';
    case 'number':
      return 'number';
    case 'date':
      return 'date';
    case 'datetime':
      return 'date and time';
    case 'option':
      return 'single choice';
    case 'user':
      return 'person';
    case 'array':
      if (schema.items === 'option') return 'multiple choice';
      if (schema.items === 'user') return 'people';
      if (schema.items === 'version') return 'versions';
      return null;
    default:
      return null;
  }
};

// The fields a rule may name, by name, as the panel's picker offers them.
export const fieldOptions = (fields) =>
  (Array.isArray(fields) ? fields : [])
    .map((field) => ({ field, fieldType: fieldTypeOf(field) }))
    .filter(({ field, fieldType }) => fieldType && typeof field.name === 'string' && field.name.trim())
    .map(({ field, fieldType }) => ({ id: field.id, name: field.name.trim(), fieldType }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));

export const fieldRuleTitle = (name) => `${name} is filled in`;

// Checks as the panel sent them, with every field rule matched against the
// site's fields: its name and type come from Jira, never from the browser.
// Returns { ok: true, checks } or { ok: false, message }.
export const resolveFieldRules = (checks, fields) => {
  const byId = new Map(fieldOptions(fields).map((option) => [option.id, option]));
  const resolved = [];
  for (const check of checks ?? []) {
    if (check?.kind !== 'FIELD_RULE' || check.rule?.type !== 'field') {
      resolved.push(check);
      continue;
    }
    const option = byId.get(check.rule.fieldId);
    if (!option) return { ok: false, message: 'Choose a field from the list: this one does not exist here or cannot be required.' };
    resolved.push({
      kind: 'FIELD_RULE',
      title: fieldRuleTitle(option.name),
      rule: { type: 'field', fieldId: option.id, name: option.name, fieldType: option.fieldType },
    });
  }
  return { ok: true, checks: resolved };
};

// Whether any check of the lessons is a field rule, and the field IDs whose
// value looks empty on the work item (the only case where the work item's
// edit metadata is asked for, to tell an empty field from a missing one).
export const fieldRuleIds = (lessons) => [
  ...new Set(
    (lessons ?? [])
      .flatMap((lesson) => lesson.checks ?? [])
      .filter((check) => check.kind === 'FIELD_RULE' && check.rule?.type === 'field' && check.rule.fieldId)
      .map((check) => check.rule.fieldId),
  ),
];

export const needsAvailability = (fieldIds, fields) =>
  fieldIds.some((fieldId) => !fields || !Object.hasOwn(fields, fieldId) || isEmptyValue(fields[fieldId]));

// The fields the transition screen changed, from the validator's event, in
// the REST API's format. Jira sends them at the top of the event, next to
// `transition` (seen live on 2026-11-08, from the transition screen and
// through REST alike); the module's documentation puts them inside
// `transition`, so both places are read. Only the fields that changed are
// there. Null when none.
export const modifiedFieldsOf = (event) => {
  const found = event?.modifiedFields ?? event?.transition?.modifiedFields;
  return found && typeof found === 'object' && !Array.isArray(found) ? found : null;
};

// The work item as the transition will leave it (modifiedFieldsOf): the
// values the transition screen set over the ones read from Jira, for
// fields, labels and components alike, since the gate decides about the state
// the transition produces. A cleared list arrives as null and counts as empty.
// Fields some screens cannot report (Summary, Due date, Environment …) are
// not in modifiedFields; their stored value counts. `transitionFields` names
// what the screen set; `storedComponents` keeps the components before it.
// Links set on the screen are added to the stored ones (core/linkrule.js
// mergeLinks): a screen adds links, it does not remove them.
export const applyTransition = (item, modifiedFields) => {
  if (!item || !modifiedFields || typeof modifiedFields !== 'object' || Array.isArray(modifiedFields)) return item;
  const changed = Object.keys(modifiedFields);
  if (!changed.length) return item;
  const has = (key) => Object.hasOwn(modifiedFields, key);
  // Components decide which lessons apply. A value that is neither a list nor
  // null (cleared) cannot be read, and taking it for "no components" would let
  // the transition through with NO_LESSONS; thrown, it reaches the gate's
  // catch, which blocks with CHECKS_UNVERIFIABLE.
  if (has('components') && modifiedFields.components !== null && !Array.isArray(modifiedFields.components)) {
    throw new Error('The components set on the transition screen could not be read.');
  }
  return {
    ...item,
    fields: { ...item.fields, ...modifiedFields, ...(has('issuelinks') ? { issuelinks: mergeLinks(item.fields?.issuelinks, modifiedFields.issuelinks) } : {}) },
    labels: has('labels') ? (Array.isArray(modifiedFields.labels) ? modifiedFields.labels.filter((label) => typeof label === 'string') : []) : item.labels,
    components: has('components') ? normalizeComponents(modifiedFields.components ?? []) : item.components,
    storedComponents: item.storedComponents ?? item.components,
    transitionFields: new Set(changed),
  };
};
