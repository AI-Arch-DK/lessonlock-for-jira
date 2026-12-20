import { BYPASS_WINDOW_MS, bypassOf, CLOSING_CATEGORY, gateJudged, OUTCOMES, statusChangeOf, subjectOf, TRIGGER_KEY } from './core/bypass.js';
import { utcDay } from './core/aicontrols.js';
import { countInvocation, recordBypass } from './store/detector';
import { getSettings } from './store/settings';
import { lastRunOf, listSightings } from './store/sightings';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';

// trigger handler for avi:jira:updated:issue (decision S8). The manifest's
// filter passes only events with a status change, so this runs once per
// status change of a work item on the site, whether the detector is on or
// off. First it counts the invocation, so the admin page can show what the
// detector costs; then, only when the admin switched it on, it reads the work
// item as the app (as the gate would), and when confirmed lessons apply to it
// and the gate did not run on that work item's transition around now, it
// records the transition as bypassed. Nothing is blocked after the fact, and
// no account ID is kept: who moved the work item is in Jira's history.
export const detectBypass = async (event) => {
  const started = Date.now();
  const subject = subjectOf(event);
  const change = statusChangeOf(event);
  const done = (outcome, fields = {}) => {
    logEvent('detector', { issue: subject.key, from: change?.from, to: change?.to, outcome, ms: Date.now() - started, ...fields });
  };
  try {
    await countInvocation(TRIGGER_KEY, utcDay());
    // The filter should have kept these out; counted all the same, since the
    // invocation happened.
    if (!change) return done(OUTCOMES.NO_STATUS_CHANGE);
    if ((await getSettings()).detectBypasses !== true) return done(OUTCOMES.COUNTED);
    // Only the transition that closes a work item is recorded: a status change
    // into any other category is not a place for the gate. An event that does
    // not carry the category records nothing, and the log says so.
    if (!change.toCategory) return done(OUTCOMES.CATEGORY_ABSENT);
    if (change.toCategory !== CLOSING_CATEGORY) return done(OUTCOMES.NOT_CLOSING, { category: change.toCategory });
    const ref = subject.id ?? subject.key;
    const result = ref ? await evaluateItem(ref, { as: 'app' }) : null;
    // The gate itself cannot read this work item (S1): whether lessons apply
    // is unknown, so nothing is recorded; the panel warns there already.
    if (!result) return done(OUTCOMES.UNREADABLE);
    if (!result.evaluation.lessons.length) return done(OUTCOMES.NO_LESSONS);
    const projectKey = result.item.projectKey ?? subject.projectKey;
    const issueKey = result.item.key ?? subject.key;
    // The gate's run on this work item, and the sighting of the transition
    // (core/bypass.js gateJudged). A read that fails ends in the catch below:
    // nothing is recorded as bypassed on a guess.
    const transition = { projectKey, fromStatus: change.from, toStatus: change.to, issueKey };
    const [ranAt, sightings] = await Promise.all([lastRunOf(transition), listSightings()]);
    if (gateJudged({ ranAt, sightings }, transition, Date.now(), BYPASS_WINDOW_MS)) return done(OUTCOMES.GATE_SEEN);
    await recordBypass(bypassOf({ subject: { ...subject, projectKey, projectId: result.item.projectId ?? subject.projectId, key: issueKey }, change }));
    return done(OUTCOMES.BYPASSED, { lessons: result.evaluation.lessons.length });
  } catch (error) {
    logError('detector-error', error, { issue: subject.key, ms: Date.now() - started });
    return undefined;
  }
};
