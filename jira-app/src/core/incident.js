// What counts as an incident (TD-LL-012). The panel leads with "Propose
// lessons" on an incident and shows pending proposals as a hint on any other
// work item; the Confluence dialog and the incident-text actions say whether
// the work item they name is one. Nothing else depends on it: not the gate,
// not the checks, not the AI access settings.
//   default — a work item whose type or one of whose labels contains one of
//             DEFAULT_INCIDENT_WORDS (in any case), as before;
//   set     — an admin lists work item types and labels; a work item whose
//             type or one of whose labels is listed (in any case) is an
//             incident, and the default words no longer count.
// Pure, with no imports at all: the admin page uses it too, to preview a
// change before it is saved.

export const DEFAULT_INCIDENT_WORDS = Object.freeze(['incident', 'postmortem', 'post-mortem', 'post-incident']);
export const MAX_INCIDENT_MARKERS = 20;
export const MAX_INCIDENT_MARKER = 255;

const lower = (value) => String(value ?? '').toLowerCase();

// Whether a work item ({ issueType, labels }, as readItem returns it) is an
// incident under markers (null: the default words).
export const isIncident = (item, markers = null) => {
  const type = lower(item?.issueType);
  const labels = (Array.isArray(item?.labels) ? item.labels : []).map(lower);
  if (!markers) {
    const marker = [type, ...labels].join(' ');
    return DEFAULT_INCIDENT_WORDS.some((word) => marker.includes(word));
  }
  return markers.types.some((name) => lower(name) === type) || labels.some((label) => markers.labels.some((name) => lower(name) === label));
};

// One list from the admin page: an array of strings or one string separated by
// commas; trimmed, without empty entries or repeats (in any case).
const listOf = (input) => {
  const text = typeof input === 'string' ? input : typeof input?.value === 'string' ? input.value : null;
  const value = Array.isArray(input) ? input : text !== null ? text.split(',') : [];
  const seen = new Set();
  const list = [];
  for (const entry of value) {
    const name = typeof entry === 'string' ? entry.trim() : '';
    if (!name || seen.has(lower(name))) continue;
    seen.add(lower(name));
    list.push(name);
  }
  return list;
};

const refused = (message) => ({ ok: false, message });

// The admin's choice: { ok: true, markers: { types, labels } } or
// { ok: false, message }. A Jira label has no spaces.
export const parseIncidentMarkers = ({ types, labels } = {}) => {
  const markers = { types: listOf(types), labels: listOf(labels) };
  if (!markers.types.length && !markers.labels.length) {
    return refused('Choose at least one work item type or label, or go back to the default.');
  }
  for (const [what, list] of [['work item types', markers.types], ['labels', markers.labels]]) {
    if (list.length > MAX_INCIDENT_MARKERS) return refused(`At most ${MAX_INCIDENT_MARKERS} ${what}.`);
    if (list.some((name) => name.length > MAX_INCIDENT_MARKER)) return refused(`A name of at most ${MAX_INCIDENT_MARKER} characters.`);
  }
  const spaced = markers.labels.find((name) => /\s/.test(name));
  if (spaced) return refused(`"${spaced}" is not a Jira label: labels have no spaces.`);
  return { ok: true, markers };
};

// The stored value as the readers use it: { markers, invalid }. Nothing
// stored → the default (markers null). A value that cannot be read or is not
// valid → the default too, with invalid true for the admin page: the
// classification only decides hints, so falling back is safe.
export const readIncidentMarkers = (stored) => {
  if (stored === undefined || stored === null) return { markers: null, invalid: false };
  const value = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : null;
  const keysOk = value && Object.keys(value).every((key) => key === 'types' || key === 'labels');
  const listsOk = value && Array.isArray(value.types) && Array.isArray(value.labels) && [...value.types, ...value.labels].every((name) => typeof name === 'string');
  if (!keysOk || !listsOk) return { markers: null, invalid: true };
  const parsed = parseIncidentMarkers(value);
  if (!parsed.ok || parsed.markers.types.length !== value.types.length || parsed.markers.labels.length !== value.labels.length) {
    return { markers: null, invalid: true };
  }
  return { markers: parsed.markers, invalid: false };
};

// The rule in words, for the admin page and the audit log.
export const describeIncidentMarkers = (markers) => {
  if (!markers) return `a work item whose type or a label contains ${DEFAULT_INCIDENT_WORDS.join(', ')} (the default)`;
  return [
    markers.types.length ? `work item types ${markers.types.join(', ')}` : '',
    markers.labels.length ? `labels ${markers.labels.join(', ')}` : '',
  ].filter(Boolean).join('; ');
};

// What the incident-text actions add to their answer for an AI client: the
// work item's standing, and a note when it is not an incident.
export const incidentAnswer = (incident) => (incident
  ? { incident: true }
  : {
    incident: false,
    incidentNote: 'This work item is not marked as an incident on this site (the Jira admin decides which work item types ' +
      'and labels count); lessons usually come from an incident. Say so to the user before drafting.',
  });
