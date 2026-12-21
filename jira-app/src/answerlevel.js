import { responseLevel } from './core/privacy.js';
import { readItem } from './jira';
import { setSourceProject } from './store/lessons';
import { defaultPrivacyLevel, privacyLevels } from './store/settings';

// The privacy level of an answer about a work item (core/privacy.js
// responseLevel): the most restrictive of its own project's level and that of
// the project every applicable lesson was learned in. The AI answers
// (rovo.js) and the expiry comment (expiry.js) both decide it here, so what
// counts as SEALED cannot differ between them.

// Project of the work item each applicable lesson was learned from. Lessons
// stored before v012 have none yet: the source item is read once as the app
// and the answer is stored. An unreadable source counts as unknown (SEALED).
export const sourceProjectIds = async (lessons) => {
  const lookups = new Map();
  const ids = [];
  for (const lesson of lessons) {
    if (!lesson.source?.issueId) continue;
    if (lesson.source.projectId) {
      ids.push(lesson.source.projectId);
      continue;
    }
    if (!lookups.has(lesson.source.issueId)) {
      lookups.set(lesson.source.issueId, await readItem(lesson.source.issueId, { as: 'app' }).then((item) => item?.projectId ?? null, () => null));
    }
    const projectId = lookups.get(lesson.source.issueId);
    if (projectId) await setSourceProject(lesson.id, projectId);
    ids.push(projectId);
  }
  return ids;
};

// result: what service.js evaluateItem returned. Returns the level with what
// it was decided from, which the AI answers also need for the access table.
export const answerLevel = async (result) => {
  const applying = new Set(result.evaluation.lessons.map((lesson) => lesson.id));
  const [levels, fallback, sources] = await Promise.all([
    privacyLevels(),
    defaultPrivacyLevel(),
    sourceProjectIds(result.lessons.filter((lesson) => applying.has(lesson.id))),
  ]);
  const level = responseLevel({ itemProjectId: result.item.projectId, sourceProjectIds: sources, levels, fallback });
  return { level, levels, fallback, sources };
};
