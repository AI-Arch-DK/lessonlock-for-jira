// Where the gate has been seen (decision S7, 2026-11-09). Lessonlock cannot
// read which workflows carry the Lessonlock gate: that needs a scope the app
// does not have. So it judges by the traces of its own work instead: every
// run of the gate records the project and the transition it ran on, and the
// admin page shows, project by project, where the gate was seen, where
// Lessonlock is used but the gate never ran (a warning: the workflow lacks the
// gate, or lost it), and where nothing was observed yet, which is said as
// such and never shown as covered. Pure: no Forge imports; store/sightings.js
// keeps the rows, gate.js and the resolvers record them.

// A Jira project key, as the prefix of a work item key ("PAY-48" → "PAY").
const ISSUE_KEY = /^([A-Z][A-Z0-9_]*)-\d+$/;

export const projectKeyOf = (issueKey) => {
  const match = ISSUE_KEY.exec(String(issueKey ?? '').trim());
  return match ? match[1] : null;
};

const statusId = (status) => {
  const id = status?.id ?? status;
  return id === undefined || id === null || id === '' ? '?' : String(id).slice(0, 32);
};

// The row a run of the gate records: the project (from the work item when it
// could be read, else from its key, so an unreadable work item is seen too),
// the statuses the transition goes between, and the outcome. Null when the
// event names no work item.
export const sightingOf = ({ issueKey, projectId = null, projectKey = null, transition, code, pass }) => {
  const key = projectKey ?? projectKeyOf(issueKey);
  if (!key) return null;
  return {
    projectKey: String(key).slice(0, 64),
    projectId: projectId === undefined || projectId === null ? null : String(projectId).slice(0, 32),
    fromStatus: statusId(transition?.from),
    toStatus: statusId(transition?.to),
    code: String(code ?? 'UNKNOWN').slice(0, 32),
    pass: Boolean(pass),
    issueKey: typeof issueKey === 'string' ? issueKey.slice(0, 64) : null,
  };
};

// Lessonlock activity in a project that the gate should guard: an approval or
// an attestation in the panel. Only these two count, since both mean that
// someone expects the gate to check that work item.
export const ACTIVITY_KINDS = Object.freeze(['approval', 'attestation']);

// Activity this long after the gate was last seen is a warning on its own:
// people keep approving, and no transition has met the gate since.
export const STALE_DAYS = 7;

export const COVERAGE = Object.freeze({
  SEEN: 'SEEN',        // the gate ran in this project
  NOT_SEEN: 'NOT_SEEN', // Lessonlock is used here, the gate never ran (or not since)
  NONE: 'NONE',        // nothing observed yet: not measured, not "covered"
});

const parseTime = (value) => {
  const time = Date.parse(value ?? '');
  return Number.isNaN(time) ? null : time;
};

const name = (statusNames, id) => (id === '?' ? 'unknown status' : statusNames?.[id] ?? `status ${id}`);

// One row per project for the admin page, from the projects the admin sees
// (listProjects), the sightings and the activity. A project with sightings
// or activity that the admin's list does not have (an archived or hidden
// project) still gets a row, named by its key.
export const coverageRows = ({ projects = [], sightings = [], activity = [], statusNames = {}, now = Date.now() }) => {
  const byKey = new Map();
  for (const project of projects) {
    byKey.set(project.key, { projectId: project.id ?? null, key: project.key, name: project.name ?? project.key, transitions: [], activity: null });
  }
  for (const sighting of sightings) {
    const row = byKey.get(sighting.projectKey) ?? { projectId: sighting.projectId ?? null, key: sighting.projectKey, name: null, transitions: [], activity: null };
    byKey.set(sighting.projectKey, row);
    row.transitions.push({
      from: sighting.fromStatus,
      to: sighting.toStatus,
      fromName: name(statusNames, sighting.fromStatus),
      toName: name(statusNames, sighting.toStatus),
      firstSeen: sighting.firstSeen ?? null,
      lastSeen: sighting.lastSeen ?? null,
      count: Number(sighting.count ?? 0),
      lastCode: sighting.lastCode ?? null,
      lastPass: Boolean(sighting.lastPass),
      lastIssueKey: sighting.lastIssueKey ?? null,
    });
  }
  for (const entry of activity) {
    const row = byKey.get(entry.projectKey) ?? { projectId: entry.projectId ?? null, key: entry.projectKey, name: null, transitions: [], activity: null };
    byKey.set(entry.projectKey, row);
    row.activity = {
      approvals: Number(entry.approvals ?? 0),
      attestations: Number(entry.attestations ?? 0),
      lastAt: entry.lastAt ?? null,
    };
  }
  const staleMs = STALE_DAYS * 24 * 60 * 60 * 1000;
  return [...byKey.values()]
    .map((row) => {
      row.transitions.sort((left, right) => (parseTime(right.lastSeen) ?? 0) - (parseTime(left.lastSeen) ?? 0));
      const lastSeen = row.transitions[0]?.lastSeen ?? null;
      const used = Boolean(row.activity && (row.activity.approvals > 0 || row.activity.attestations > 0));
      let state = COVERAGE.NONE;
      let note = 'Nothing observed yet: no gated transition and no approval or attestation in this project.';
      if (row.transitions.length) {
        state = COVERAGE.SEEN;
        note = `The gate last ran here on ${lastSeen ?? 'an unknown date'} (${row.transitions.reduce((sum, transition) => sum + transition.count, 0)} runs on ${row.transitions.length} ${row.transitions.length === 1 ? 'transition' : 'transitions'}).`;
        const lastActivity = parseTime(row.activity?.lastAt);
        const seen = parseTime(lastSeen);
        if (used && lastActivity !== null && seen !== null && lastActivity - seen > staleMs) {
          state = COVERAGE.NOT_SEEN;
          note = `People approved or attested here on ${row.activity.lastAt}, more than ${STALE_DAYS} days after the gate last ran (${lastSeen}). Check that the workflow still has the Lessonlock gate.`;
        }
      } else if (used) {
        state = COVERAGE.NOT_SEEN;
        note = `Lessonlock is used here (${row.activity.approvals} ${row.activity.approvals === 1 ? 'approval' : 'approvals'}, ${row.activity.attestations} ${row.activity.attestations === 1 ? 'attestation' : 'attestations'}), but the gate has never run in this project: add the Lessonlock gate to the workflow of the work items you approve here, or check that it is still there.`;
      }
      return { ...row, state, lastSeen, note };
    })
    .sort((left, right) => {
      const order = { [COVERAGE.NOT_SEEN]: 0, [COVERAGE.SEEN]: 1, [COVERAGE.NONE]: 2 };
      return order[left.state] - order[right.state] || left.key.localeCompare(right.key);
    });
};

// What the panel says on a work item that lessons apply to when the gate has
// never run in its project: the checks are shown, but no transition will be
// blocked until the workflow has the gate.
export const notSeenHint = (projectKey) =>
  `The Lessonlock gate has not run in ${projectKey ?? 'this project'} yet. If the workflow of this work item does not have it, Jira will not block the transition: the checks here are then advice only. A Jira administrator adds the gate in the workflow editor (Validate details → Lessonlock gate).`;
