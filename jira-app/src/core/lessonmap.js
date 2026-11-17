// The lesson map (admin page, 2026-11-17): what the lessons of a site add up
// to, by component, counted from what Lessonlock already stores. Nothing new
// is written for it. Every number says since when it counts: the date this
// installation applied the migration that created the table it comes from,
// which differs from site to site, so a judge's site, a customer's site and
// the development site each read their own truth. An empty table is said to
// be empty ("no data yet"), never shown as zero, and what is not stored at
// all (how often the gate refused a transition: the gate logs its outcomes,
// it does not count them) is named as not counted rather than left out. Pure:
// no Forge imports; store/lessonmap.js reads the rows, the admin resolver
// calls lessonMap, admin.jsx shows it.

// A confirmed lesson is never edited: it is replaced (decision J) or retired.
// So "old" cannot mean "not updated". A lesson is stale when, for this many
// days, nobody attested one of its checks and no approval covered it, and it
// was confirmed at least that long ago. The definition is printed next to the
// number, and while the oldest confirmed lesson is younger than the window no
// lesson can qualify, which the page says instead of showing an empty list.
export const STALE_DAYS = 180;

// Approvals are read newest first, this many at most, because each one's
// stamp is JSON that has to be opened to see its components and lessons. The
// page names the limit when it was reached.
export const CLEARANCE_READ_LIMIT = 500;

// The migration that created each table a number comes from (store/schema.js).
export const SINCE_MIGRATIONS = Object.freeze({
  lessons: 'v002_lessons',
  attestations: 'v005_attestations',
  approvals: 'v006_clearances',
  notices: 'v010_expiry_notices',
  sources: 'v013_lesson_sources',
  overrides: 'v025_review_overrides',
});

const DAY_MS = 24 * 60 * 60 * 1000;

const time = (value) => {
  const parsed = Date.parse(value ?? '');
  return Number.isNaN(parsed) ? null : parsed;
};

const iso = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());

const later = (left, right) => (left === null ? right : right === null ? left : Math.max(left, right));

// When this installation applied each table's migration: ISO strings, or null
// when the migration is not applied (then the table is not there either).
export const sinceOf = (migrations = []) => {
  const applied = new Map(migrations.map((migration) => [migration.name, migration.migratedAt ?? null]));
  return Object.fromEntries(Object.entries(SINCE_MIGRATIONS).map(([key, name]) => [key, applied.has(name) ? iso(time(applied.get(name))) : null]));
};

// An approval classified against the knowledge versions of today: current
// (every component still at the version the stamp names), expired (a
// component moved on: the team learned something), or ended (superseded by a
// newer approval, or revoked).
export const approvalState = (clearance, versions) => {
  if (!clearance.active) return 'ended';
  const stamped = clearance.stamp?.components ?? {};
  return Object.keys(stamped).some((component) => Number(versions?.[component] ?? 0) > Number(stamped[component] ?? 0)) ? 'expired' : 'current';
};

// An override's state today.
export const overrideState = (override, now) => {
  if (override.consumedAt) return 'used';
  if (override.revokedAt) return 'revoked';
  const expires = time(override.expiresAt);
  return expires !== null && expires < now ? 'lapsed' : 'standing';
};

const emptyComponent = (component) => ({
  component,
  confirmed: 0,
  retired: 0,
  proposed: 0,
  version: 0,
  incidents: 0,
  lastConfirmedAt: null,
  approvals: { read: 0, current: 0, expired: 0, ended: 0 },
  expiries: 0,
  overrides: 0,
});

// lessons: [{ id, state, title, proposedAt, confirmedAt, retiredAt,
//   sourceIssueId, sourceIssueKey, components: [] }]
// sources: [{ lessonId, sourceIssueId, addedAt }] — further incidents (v013)
// attestations: [{ lessonId, lastAt }] — the last attestation per lesson
// clearances: [{ approvedAt, active, stamp: { components, lessons } }], the
//   newest clearancesRead of clearancesTotal
// overrides: [{ grantedAt, expiresAt, consumedAt, revokedAt, components }]
// notices: [{ lessonId, sentAt }] — expiry notices sent (v010)
// versions: { component: knowledge version } — lessons ever confirmed
// migrations: [{ name, migratedAt }] — what this installation applied
export const lessonMap = ({
  lessons = [], sources = [], attestations = [], clearances = [], clearancesTotal = clearances.length,
  overrides = [], notices = [], versions = {}, migrations = [], now = Date.now(),
}) => {
  const since = sinceOf(migrations);
  const byComponent = new Map();
  const componentOf = (name) => {
    if (!byComponent.has(name)) byComponent.set(name, emptyComponent(name));
    return byComponent.get(name);
  };
  for (const [component, version] of Object.entries(versions)) componentOf(component).version = Number(version) || 0;

  const lessonById = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  const sourcesOf = new Map();
  for (const source of sources) {
    if (!sourcesOf.has(source.lessonId)) sourcesOf.set(source.lessonId, []);
    sourcesOf.get(source.lessonId).push(source);
  }
  const incidentsOf = new Map(); // component → Set of incident IDs behind its lessons
  for (const lesson of lessons) {
    const everConfirmed = Boolean(lesson.confirmedAt);
    for (const name of lesson.components ?? []) {
      const row = componentOf(name);
      if (lesson.state === 'CONFIRMED') row.confirmed += 1;
      else if (lesson.state === 'RETIRED') row.retired += 1;
      else if (lesson.state === 'PROPOSED') row.proposed += 1;
      if (everConfirmed) {
        row.lastConfirmedAt = iso(later(time(row.lastConfirmedAt), time(lesson.confirmedAt)));
        if (!incidentsOf.has(name)) incidentsOf.set(name, new Set());
        if (lesson.sourceIssueId) incidentsOf.get(name).add(String(lesson.sourceIssueId));
        for (const source of sourcesOf.get(lesson.id) ?? []) if (source.sourceIssueId) incidentsOf.get(name).add(String(source.sourceIssueId));
      }
    }
  }
  for (const [name, incidents] of incidentsOf) componentOf(name).incidents = incidents.size;

  // Approvals: by state, by component, and the last one that covered each lesson.
  const lastApprovedOf = new Map();
  const approvals = { read: clearances.length, total: Number(clearancesTotal) || clearances.length, current: 0, expired: 0, ended: 0 };
  approvals.truncated = approvals.read < approvals.total;
  for (const clearance of clearances) {
    const state = approvalState(clearance, versions);
    approvals[state] += 1;
    for (const name of Object.keys(clearance.stamp?.components ?? {})) {
      const row = componentOf(name);
      row.approvals.read += 1;
      row.approvals[state] += 1;
    }
    for (const lessonId of clearance.stamp?.lessons ?? []) {
      lastApprovedOf.set(lessonId, later(lastApprovedOf.get(lessonId) ?? null, time(clearance.approvedAt)));
    }
  }

  // Expiry notices: an approval that expired because of a lesson, by its components.
  for (const notice of notices) {
    for (const name of lessonById.get(notice.lessonId)?.components ?? []) componentOf(name).expiries += 1;
  }

  // Overrides: by state, and by the components named at the grant.
  const overrideCounts = { granted: overrides.length, used: 0, revoked: 0, lapsed: 0, standing: 0 };
  for (const override of overrides) {
    overrideCounts[overrideState(override, now)] += 1;
    for (const name of override.components ?? []) componentOf(name).overrides += 1;
  }

  // Stale lessons, by the definition above; and the first day any lesson could qualify.
  const lastAttestedOf = new Map(attestations.map((entry) => [entry.lessonId, time(entry.lastAt)]));
  const cutoff = now - STALE_DAYS * DAY_MS;
  const confirmed = lessons.filter((lesson) => lesson.state === 'CONFIRMED' && time(lesson.confirmedAt) !== null);
  const oldest = confirmed.reduce((min, lesson) => (min === null ? time(lesson.confirmedAt) : Math.min(min, time(lesson.confirmedAt))), null);
  const staleWindowOpensAt = oldest === null ? null : iso(oldest + STALE_DAYS * DAY_MS);
  const staleEligible = oldest !== null && oldest + STALE_DAYS * DAY_MS <= now;
  const view = (lesson) => ({
    id: lesson.id,
    title: lesson.title,
    components: [...(lesson.components ?? [])],
    confirmedAt: iso(time(lesson.confirmedAt)),
    lastAttestedAt: iso(lastAttestedOf.get(lesson.id) ?? null),
    lastApprovedAt: iso(lastApprovedOf.get(lesson.id) ?? null),
    incidents: 1 + (sourcesOf.get(lesson.id)?.length ?? 0),
  });
  const stale = confirmed
    .filter((lesson) => time(lesson.confirmedAt) <= cutoff)
    .filter((lesson) => (lastAttestedOf.get(lesson.id) ?? null) === null || lastAttestedOf.get(lesson.id) < cutoff)
    .filter((lesson) => (lastApprovedOf.get(lesson.id) ?? null) === null || lastApprovedOf.get(lesson.id) < cutoff)
    .map(view)
    .sort((left, right) => (time(left.confirmedAt) ?? 0) - (time(right.confirmedAt) ?? 0));
  const singleSource = confirmed
    .filter((lesson) => (sourcesOf.get(lesson.id)?.length ?? 0) === 0)
    .map(view)
    .sort((left, right) => (time(left.confirmedAt) ?? 0) - (time(right.confirmedAt) ?? 0));

  const components = [...byComponent.values()]
    .filter((row) => row.confirmed || row.retired || row.proposed || row.version || row.approvals.read || row.overrides || row.expiries)
    .sort((left, right) => right.confirmed - left.confirmed || right.version - left.version || left.component.localeCompare(right.component));

  return {
    since,
    staleDays: STALE_DAYS,
    staleWindowOpensAt,
    staleEligible,
    components,
    stale,
    singleSource,
    approvals,
    overrides: overrideCounts,
    // Not stored: the gate logs each outcome, it keeps no count of refusals.
    blocksCounted: false,
    totals: {
      lessons: lessons.length,
      confirmed: confirmed.length,
      retired: lessons.filter((lesson) => lesson.state === 'RETIRED').length,
      proposed: lessons.filter((lesson) => lesson.state === 'PROPOSED').length,
      components: components.length,
    },
  };
};

// The definition, as the page prints it next to the list.
export const staleDefinition = (days = STALE_DAYS) =>
  `A confirmed lesson counts as not exercised when it was confirmed at least ${days} days ago, none of its checks was attested in the last ${days} days, and no approval in the last ${days} days covered it. A confirmed lesson is never edited, so its age alone says nothing: it is replaced or retired instead.`;
