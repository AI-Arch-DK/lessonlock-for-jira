// Where the gate has been seen (decision S7, 2026-11-09). Lessonlock cannot
// read which workflows carry the Lessonlock gate: that needs a scope the app
// does not have. So it judges by the traces of its own work instead: every
// run of the gate records the project and the transition it ran on, and the
// admin page shows, project by project, where the gate was seen, where
// Lessonlock is used but the gate never ran (a warning: the workflow lacks the
// gate, or lost it), and where nothing was observed yet, which is said as
// such and never shown as covered. A fourth state comes from the detector of
// decision S8 (core/bypass.js): a status change of a work item that lessons
// apply to went through without the gate, which is a failure of coverage, not
// a warning. Pure: no Forge imports; store/sightings.js and store/detector.js
// keep the rows, gate.js, detector.js and the resolvers record them.

// A Jira project key, as the prefix of a work item key ("PAY-48" → "PAY").
const ISSUE_KEY = /^([A-Z][A-Z0-9_]*)-\d+$/;

export const projectKeyOf = (issueKey) => {
  const match = ISSUE_KEY.exec(String(issueKey ?? '').trim());
  return match ? match[1] : null;
};

const statusId = (status) => {
  // A status object without an id is unknown, not the text of the object.
  const id = status !== null && typeof status === 'object' ? status.id : status;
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
  BYPASSED: 'BYPASSED', // a gated-looking transition went through without the gate (S8)
  SEEN: 'SEEN',        // the gate ran in this project
  NOT_SEEN: 'NOT_SEEN', // Lessonlock is used here, the gate never ran (or not since)
  NONE: 'NONE',        // nothing observed yet: not measured, not "covered"
});

// What the admin page says about the limits of what it shows, above the
// table, and what a project with nothing observed is. One text each, shown on
// the page and given to an administrator's AI assistant (core/setupstatus.js),
// so the two never disagree about what Lessonlock can know.
export const COVERAGE_EXPLAINED =
  'Jira does not let an app read which workflows carry the Lessonlock gate, so Lessonlock records every run of its gate ' +
  'instead: the project, the transition and the outcome. A project where people approve or attest but the gate has never ' +
  'run is a warning: its workflow has no gate, or lost it. A project with nothing observed is not covered; it is not ' +
  'measured yet. With the detector on (Settings → Transitions that bypass the gate), a status change of a work item ' +
  'that lessons apply to into a done-category status, the transition that closes it, with no run of the gate on that ' +
  'transition is a failure: Bypassed. Both tables start empty on the version that added them, so a project the gate ran ' +
  'in before that upgrade appears here only after its next gated transition.';

export const NOT_OBSERVED_NOTE = 'Nothing observed yet: no gated transition and no approval or attestation in this project.';

const parseTime = (value) => {
  const time = Date.parse(value ?? '');
  return Number.isNaN(time) ? null : time;
};

const name = (statusNames, id) => (id === '?' ? 'unknown status' : statusNames?.[id] ?? `status ${id}`);

// A transition the detector saw go through without the gate (S8). It is
// still open while the gate has not run on that transition since; a run of
// the gate after the last bypass means the workflow has the gate now, and the
// bypass stays listed as history.
const bypassView = (bypass, statusNames, sightingsOfProject) => {
  const since = sightingsOfProject.find((sighting) => sighting.fromStatus === bypass.fromStatus && sighting.toStatus === bypass.toStatus);
  const seenAfter = since && (parseTime(since.lastSeen) ?? 0) > (parseTime(bypass.lastSeen) ?? 0);
  return {
    from: bypass.fromStatus,
    to: bypass.toStatus,
    fromName: name(statusNames, bypass.fromStatus),
    toName: name(statusNames, bypass.toStatus),
    firstSeen: bypass.firstSeen ?? null,
    lastSeen: bypass.lastSeen ?? null,
    // A row exists, so at least one status change happened; an unreadable count says so.
    count: Number.isFinite(Number(bypass.count)) && Number(bypass.count) >= 1 ? Number(bypass.count) : 1,
    lastIssueKey: bypass.lastIssueKey ?? null,
    open: !seenAfter,
  };
};

const emptyRow = (key, projectId, projectName = null) => ({ projectId: projectId ?? null, key, name: projectName, transitions: [], bypasses: [], activity: null });

// One row per project for the admin page, from the projects the admin sees
// (listProjects), the sightings, the activity and the bypasses. A project
// with sightings, activity or bypasses that the admin's list does not have
// (an archived or hidden project) still gets a row, named by its key.
export const coverageRows = ({ projects = [], sightings = [], activity = [], bypasses = [], statusNames = {}, now = Date.now() }) => {
  const byKey = new Map();
  for (const project of projects) {
    byKey.set(project.key, emptyRow(project.key, project.id, project.name ?? project.key));
  }
  for (const sighting of sightings) {
    const row = byKey.get(sighting.projectKey) ?? emptyRow(sighting.projectKey, sighting.projectId);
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
    const row = byKey.get(entry.projectKey) ?? emptyRow(entry.projectKey, entry.projectId);
    byKey.set(entry.projectKey, row);
    row.activity = {
      approvals: Number(entry.approvals ?? 0),
      attestations: Number(entry.attestations ?? 0),
      lastAt: entry.lastAt ?? null,
    };
  }
  for (const bypass of bypasses) {
    const row = byKey.get(bypass.projectKey) ?? emptyRow(bypass.projectKey, bypass.projectId);
    byKey.set(bypass.projectKey, row);
    row.bypasses.push(bypass);
  }
  const staleMs = STALE_DAYS * 24 * 60 * 60 * 1000;
  return [...byKey.values()]
    .map((row) => {
      row.transitions.sort((left, right) => (parseTime(right.lastSeen) ?? 0) - (parseTime(left.lastSeen) ?? 0));
      const sightingRows = sightings.filter((sighting) => sighting.projectKey === row.key);
      row.bypasses = row.bypasses
        .map((bypass) => bypassView(bypass, statusNames, sightingRows))
        .sort((left, right) => (parseTime(right.lastSeen) ?? 0) - (parseTime(left.lastSeen) ?? 0));
      const lastSeen = row.transitions[0]?.lastSeen ?? null;
      const used = Boolean(row.activity && (row.activity.approvals > 0 || row.activity.attestations > 0));
      const open = row.bypasses.filter((bypass) => bypass.open);
      let state = COVERAGE.NONE;
      let note = NOT_OBSERVED_NOTE;
      if (open.length) {
        state = COVERAGE.BYPASSED;
        const changes = open.reduce((sum, bypass) => sum + bypass.count, 0);
        const latest = open[0];
        note = `${changes} ${changes === 1 ? 'status change' : 'status changes'} of work items that lessons apply to went through without the gate (last: ${latest.lastIssueKey ?? 'a work item'}, ${latest.fromName} → ${latest.toName}, ${latest.lastSeen ?? 'unknown date'}). Add the Lessonlock gate to ${open.length === 1 ? 'that transition' : 'those transitions'} in the workflow: ${open.length === 1 ? 'it closes' : 'they close'} the work item, and only transitions that close a work item are recorded.`;
      } else if (row.transitions.length) {
        state = COVERAGE.SEEN;
        const runs = row.transitions.reduce((sum, transition) => sum + transition.count, 0);
        note = `The gate last ran here on ${lastSeen ?? 'an unknown date'} (${runs} ${runs === 1 ? 'run' : 'runs'} on ${row.transitions.length} ${row.transitions.length === 1 ? 'transition' : 'transitions'}).`;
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
      const order = { [COVERAGE.BYPASSED]: 0, [COVERAGE.NOT_SEEN]: 1, [COVERAGE.SEEN]: 2, [COVERAGE.NONE]: 3 };
      return order[left.state] - order[right.state] || left.key.localeCompare(right.key);
    });
};

// What the panel says on a work item that lessons apply to when the gate has
// never run in its project: the checks are shown, but no transition will be
// blocked until the workflow has the gate. The body of the panel's message;
// its title ("The gate has not run in this project yet") is the panel's own,
// so the body does not repeat it. One text, shown and tested.
export const NOT_SEEN_TITLE = 'The gate has not run in this project yet';

export const notSeenHint = () =>
  'If the workflow of this work item does not have the Lessonlock gate, Jira will not block its transitions and the checks here are advice only. A Jira administrator adds it in the workflow editor: Rules → Validate details → Lessonlock gate. The admin page shows where the gate has been seen.';
