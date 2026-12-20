// Transitions that bypass the gate (decision S8, 2026-11-09). The gate records
// where it ran (core/sightings.js), but a transition whose workflow has no
// gate leaves no trace there. Jira tells the app about every status change
// through the event avi:jira:updated:issue, so a detector can compare: a
// status change of a work item that lessons apply to into a done status, with
// no run of the gate on that transition in that project around the same time,
// went through without the gate. The detector costs one function invocation per status
// change on the site, so it is off by default and only counts its invocations
// then (the measurement an admin reads before switching it on). Pure: no
// Forge imports; detector.js receives the event, store/detector.js keeps the
// rows.
import { projectKeyOf } from './sightings.js';

// The trigger module's key in the manifest, as the invocation counter files it.
export const TRIGGER_KEY = 'lessonlock-issue-updated';

// The only status changes the detector records (decision of 2026-11-21): into
// a status of the done category, the transition that closes a work item. A
// gate on Start progress would make people gate the wrong transitions.
export const CLOSING_CATEGORY = 'done';

// A run of the gate this close to the status change means the gate judged
// it: the validator runs during the transition, the event arrives after it.
// Either side, since the database clock and the function clock can differ.
export const BYPASS_WINDOW_MS = 60 * 1000;

// How long the gate's run on a work item is kept (gate_runs): the detector
// reads it only within the window above, the rest is margin for a late event
// in the logs. The daily job removes older rows.
export const GATE_RUN_KEEP_HOURS = 24;

const text = (value, max) => (value === undefined || value === null || value === '' ? null : String(value).slice(0, max));

// The status category the work item moved into, as the event carries it: a
// toStatusCategory on the changelog item, or the category of the work item's
// status in the event when that status is the one it moved to. Null when the
// event does not say: the detector then records nothing.
const categoryOf = (event, change, to) => {
  const named = text(change.toStatusCategory, 32);
  const status = event?.issue?.fields?.status;
  const key = named ?? (status && text(status.id, 32) === to ? text(status.statusCategory?.key, 32) : null);
  return key ? key.toLowerCase() : null;
};

// The status change an issue-updated event carries, from its changelog: the
// status IDs before and after, as the gate's sightings key them, the names
// Jira put in the changelog, and the category of the status it moved into
// (toCategory, null when the event does not say). Null when the event changed
// no status.
export const statusChangeOf = (event) => {
  const items = Array.isArray(event?.changelog?.items) ? event.changelog.items : [];
  // The field ID decides when the item has one: a custom field can be named "status".
  const change = items.find((item) => (item?.fieldId ? item.fieldId === 'status' : item?.field === 'status'));
  if (!change) return null;
  const from = text(change.from, 32);
  const to = text(change.to, 32);
  if (!from || !to) return null;
  return {
    from,
    to,
    fromName: text(change.fromString, 255),
    // Jira's key is "toString": absent, the inherited function must not be read.
    toName: Object.hasOwn(change, 'toString') ? text(change.toString, 255) : null,
    toCategory: categoryOf(event, change, to),
  };
};

// The work item the event is about: its ID, key and project, as far as the
// event says (the project key falls back to the prefix of the work item key).
export const subjectOf = (event) => {
  const issue = event?.issue ?? {};
  const key = text(issue.key, 64);
  const project = issue.fields?.project ?? {};
  return {
    id: text(issue.id, 32),
    key,
    projectId: text(project.id, 32),
    projectKey: text(project.key, 64) ?? projectKeyOf(key),
  };
};

// Whether the gate ran on this transition close enough to the status change
// to have judged it. lastSeen: when the gate last ran on the same project
// and transition (store/sightings.js lastSightingOf), or null: never.
export const gateRanAround = (lastSeen, now = Date.now(), windowMs = BYPASS_WINDOW_MS) => {
  const seen = Date.parse(lastSeen ?? '');
  if (Number.isNaN(seen)) return false;
  return Math.abs(now - seen) <= windowMs;
};

// Whether the gate ran on this work item's transition around the status
// change: the sighting of the project and transition must lie within the
// window and name the same work item. A run on another work item judged that
// one, not this (a second workflow can share the statuses, and a refusal
// moves nothing). A sighting that names no work item cannot be compared and
// counts as before. sightings: the rows of store/sightings.js listSightings.
export const gateRanOn = (sightings, { projectKey, fromStatus, toStatus, issueKey }, now = Date.now(), windowMs = BYPASS_WINDOW_MS) => {
  const row = (sightings ?? []).find((sighting) => sighting.projectKey === projectKey && sighting.fromStatus === fromStatus && sighting.toStatus === toStatus);
  if (!row || !gateRanAround(row.lastSeen, now, windowMs)) return false;
  return !row.lastIssueKey || !issueKey || row.lastIssueKey === issueKey;
};

// Whether the gate judged this work item's transition around the status
// change (2026-12-20). ranAt: when the gate last ran on this work item and
// transition (store/sightings.js lastRunOf), or null. The sighting of the
// transition keeps only the last work item, so by itself it loses the first
// of two work items that meet the gate seconds apart, before the first one's
// event arrives; the run is kept per work item. The sighting still counts
// when it names this work item, or none: a run whose own row could not be
// written is a run all the same.
export const gateJudged = ({ ranAt = null, sightings = [] } = {}, transition = {}, now = Date.now(), windowMs = BYPASS_WINDOW_MS) =>
  gateRanAround(ranAt, now, windowMs) || gateRanOn(sightings, transition, now, windowMs);

// The row a bypass records: the project, the transition and the work item;
// no account ID (who moved it is in Jira's own history). Null when the event
// names no project.
export const bypassOf = ({ subject, change }) => {
  if (!subject?.projectKey || !change) return null;
  return {
    projectKey: subject.projectKey,
    projectId: subject.projectId ?? null,
    fromStatus: change.from,
    toStatus: change.to,
    issueKey: subject.key ?? null,
  };
};

// What the detector did with an event, for its log line and its tests. The
// order matters: the invocation is counted before anything else, so the
// measurement is complete whether the switch is on or off.
export const OUTCOMES = Object.freeze({
  COUNTED: 'counted',             // the switch is off: counted, nothing read
  NO_STATUS_CHANGE: 'no-status-change',
  NOT_CLOSING: 'not-closing',     // into a status that does not close the work item: not recorded
  CATEGORY_ABSENT: 'category-absent', // the event does not say which category: nothing is recorded
  UNREADABLE: 'item-unreadable',  // the app cannot read the work item (S1)
  NO_LESSONS: 'no-lessons',       // nothing applies: the gate would have passed
  GATE_SEEN: 'gate-seen',         // the gate ran on this transition just now
  BYPASSED: 'bypassed',
});

// The measurement as the admin page words it.
export const invocationWords = ({ today = 0, month = 0 }) =>
  `${today} ${today === 1 ? 'status change' : 'status changes'} received today, ${month} this month (UTC); each one is one invocation of the detector function.`;
