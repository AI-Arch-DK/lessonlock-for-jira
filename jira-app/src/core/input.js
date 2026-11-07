// Validation of what people type into the panel. Pure, so it is unit-tested;
// the resolvers reject anything that does not pass, whatever the UI sent.
import { normalizeComponents } from './components.js';
import { MAX_QUOTE, MIN_QUOTE } from './provenance.js';

export const LIMITS = Object.freeze({
  title: 255,
  statement: 2000,
  evidence: 2000,
  label: 255,
  components: 10,
  checks: 10,
  quote: MAX_QUOTE,
});

export class InputError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const text = (value, field, max, { required = true, min = 1 } = {}) => {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean && required) throw new InputError('INVALID_INPUT', `${field} is required.`);
  if (clean && clean.length < min) throw new InputError('INVALID_INPUT', `${field} needs at least ${min} characters.`);
  if (clean.length > max) throw new InputError('INVALID_INPUT', `${field} is longer than ${max} characters.`);
  return clean;
};

// Jira labels cannot contain spaces.
const LABEL = /^\S{1,255}$/;

// Components arrive as a comma-separated string or a list.
export const parseComponents = (value) => {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const components = normalizeComponents(list);
  if (components.length > LIMITS.components) {
    throw new InputError('INVALID_INPUT', `A lesson can name at most ${LIMITS.components} components.`);
  }
  return components;
};

// A check as the panel sends it: { kind: 'ATTESTATION', title } or
// { kind: 'FIELD_RULE', label } or { kind: 'FIELD_RULE', fieldId, title }.
export const parseCheck = (check) => {
  if (check?.kind === 'ATTESTATION') {
    return { kind: 'ATTESTATION', title: text(check.title, 'The check', LIMITS.title), rule: null };
  }
  if (check?.kind === 'FIELD_RULE' && check.label !== undefined) {
    const label = text(check.label, 'The label', LIMITS.label);
    if (!LABEL.test(label)) throw new InputError('INVALID_INPUT', 'A Jira label cannot contain spaces.');
    return { kind: 'FIELD_RULE', title: `Label "${label}" is present`, rule: { type: 'label', label } };
  }
  if (check?.kind === 'FIELD_RULE' && typeof check.fieldId === 'string') {
    const fieldId = text(check.fieldId, 'The field', 64);
    if (!/^[A-Za-z0-9_]+$/.test(fieldId)) throw new InputError('INVALID_INPUT', 'The field ID is not valid.');
    const title = text(check.title ?? `Field ${fieldId} is filled in`, 'The check', LIMITS.title);
    return { kind: 'FIELD_RULE', title, rule: { type: 'field', fieldId } };
  }
  throw new InputError('INVALID_INPUT', 'Unknown kind of check.');
};

// A lesson edit: title, statement, components, checks.
export const parseLessonEdit = (payload) => {
  const checks = (Array.isArray(payload?.checks) ? payload.checks : []).map(parseCheck);
  if (checks.length > LIMITS.checks) {
    throw new InputError('INVALID_INPUT', `A lesson can have at most ${LIMITS.checks} checks.`);
  }
  return {
    title: text(payload?.title, 'The title', LIMITS.title),
    statement: text(payload?.statement, 'The lesson', LIMITS.statement),
    components: parseComponents(payload?.components),
    checks,
  };
};

export const parseEvidence = (value) => text(value, 'Evidence', LIMITS.evidence, { min: 3 });

export const parseStatement = (value) => text(value, 'The lesson', LIMITS.statement);

// A quote from a work item's description that shows it confirms a lesson.
// Whether it really is in the description is checked against the description
// itself (core/provenance.js).
export const parseQuote = (value) => text(value, 'The quote', LIMITS.quote, { min: MIN_QUOTE });
