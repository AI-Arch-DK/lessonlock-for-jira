// Privacy levels (SCOPE item 9). An admin sets one per Jira project; it
// decides what may leave Lessonlock for an AI service:
//   OPEN     — any AI provider the admin enabled;
//   FILTERED — only a provider that stays on Atlassian's platform;
//   SEALED   — no AI provider: rules only.
// Projects without a setting are at the admin's default level (decision M,
// A3), which is FILTERED until an admin changes it.

export const PRIVACY_LEVELS = Object.freeze(['OPEN', 'FILTERED', 'SEALED']);
export const DEFAULT_PRIVACY_LEVEL = 'FILTERED';

const RANK = Object.freeze({ OPEN: 0, FILTERED: 1, SEALED: 2 });

// A string only: a property lookup would take ['OPEN'] for OPEN and store the
// list, which nothing that compares levels would ever equal.
export const isPrivacyLevel = (value) => typeof value === 'string' && Object.hasOwn(RANK, value);

// When data from several projects meets (a lesson learned in one project
// applies to a work item in another), the most restrictive level wins. An
// unknown value counts as SEALED, so a bad setting never opens anything.
export const mostRestrictive = (levels) => {
  if (!levels?.length) return DEFAULT_PRIVACY_LEVEL;
  return levels.reduce((strictest, level) => {
    const value = isPrivacyLevel(level) ? level : 'SEALED';
    return RANK[value] > RANK[strictest] ? value : strictest;
  }, 'OPEN');
};

// The level for projects without their own: the admin's choice, FILTERED when
// none is stored. An unknown stored value counts as SEALED, as for a project.
export const fallbackLevel = (value) => {
  if (value === undefined || value === null) return DEFAULT_PRIVACY_LEVEL;
  return isPrivacyLevel(value) ? value : 'SEALED';
};

// Level of one project: its setting, or the default for projects without one.
export const levelOf = (stored, projectId, fallback = DEFAULT_PRIVACY_LEVEL) => {
  const value = stored?.[projectId];
  if (value === undefined || value === null) return fallbackLevel(fallback);
  return isPrivacyLevel(value) ? value : 'SEALED';
};

// The level that governs an answer about a work item: its own project's, and
// that of every project a disclosed lesson was learned in. sourceProjectIds
// holds one entry per lesson: a project ID, or null when the source work item
// could not be read (then SEALED, since nobody can tell where it came from).
export const responseLevel = ({ itemProjectId, sourceProjectIds = [], levels, fallback = DEFAULT_PRIVACY_LEVEL }) => {
  const own = itemProjectId ? levelOf(levels, itemProjectId, fallback) : 'SEALED';
  return mostRestrictive([own, ...sourceProjectIds.map((projectId) => (projectId ? levelOf(levels, projectId, fallback) : 'SEALED'))]);
};
