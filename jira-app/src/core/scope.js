// Where a lesson applies (decision S2, 2026-11-09). By default across the
// site: a lesson applies to every work item with one of its components, in
// any project, as before. A Jira admin may narrow it to the project of the
// incident it came from: then a lesson applies only to work items of that
// project, and of the projects of further incidents a person linked as
// confirming it (lesson_sources) — linking an incident from another project
// is how a team says the lesson holds there too. A lesson or a work item whose
// project is not known still applies (fail closed: the gate never drops a
// lesson it cannot place). Decided in the evaluation every reader shares
// (service.js), so the gate, the expiry job, the panel, the AI answers and the
// Bitbucket companion agree. Pure.

export const LESSON_SCOPES = Object.freeze({
  site: 'across the site',
  project: 'only in the project of the incident they came from',
});

export const DEFAULT_LESSON_SCOPE = 'site';

// The admin's choice: { ok: true, scope } or { ok: false, message }.
export const parseLessonScope = (value) => (typeof value === 'string' && Object.hasOwn(LESSON_SCOPES, value)
  ? { ok: true, scope: value }
  : { ok: false, message: 'Lessons apply across the site or only in the project of the incident they came from.' });

// The stored value as the readers use it: only an explicit "project" narrows;
// nothing stored or a value that cannot be read applies lessons across the
// site, which blocks more, never less.
export const readLessonScope = (stored) => (stored === 'project' ? 'project' : DEFAULT_LESSON_SCOPE);

// Whether a lesson applies to a work item of projectId. linked: the projects
// of the further incidents that confirm it (a Set, or nothing).
export const appliesInProject = (lesson, projectId, linked = null) => {
  const own = lesson?.source?.projectId ? String(lesson.source.projectId) : null;
  if (!own || !projectId) return true;
  const here = String(projectId);
  return own === here || Boolean(linked?.has(here));
};

// The lessons that apply under the scope; linkedOf: lesson ID → Set of
// project IDs.
export const scopeLessons = (lessons, { scope, projectId, linkedOf = new Map() }) =>
  (scope === 'project' ? lessons.filter((lesson) => appliesInProject(lesson, projectId, linkedOf.get(lesson.id))) : lessons);

// The proposals the panel shows as a hint on a change: under the project
// scope only those whose incident is in the change's project (or unknown),
// since a proposal from elsewhere would never apply there.
export const scopeProposals = (proposals, { scope, projectId }) =>
  (scope === 'project'
    ? proposals.filter((proposal) => !proposal.projectId || !projectId || String(proposal.projectId) === String(projectId))
    : proposals);

// The lessons an incident may confirm with Link an existing lesson although
// they do not apply to it: under the project scope, lessons learned in another
// project. Linking one is how a team says it holds here too, so the panel
// offers them, but only those whose incident the viewer can see. lessons: the
// ones that would apply across the site; applying: IDs of those that apply
// here; visible: the source IDs the viewer can see.
export const linkableElsewhere = (lessons, { applying, visible }) =>
  lessons.filter((lesson) => !applying.has(lesson.id) && lesson.source?.issueId && visible.has(String(lesson.source.issueId)));

export const lessonScopeWords = (scope) => `Lessons apply ${LESSON_SCOPES[readLessonScope(scope)]}`;
