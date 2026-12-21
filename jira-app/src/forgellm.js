import { Queue } from '@forge/events';
import { adfToBlocks } from './core/adf.js';
import { aiSettingsState, utcDay } from './core/aicontrols.js';
import { commentsText, postmortemText } from './core/draft.js';
import { decideProviderCall, forgeLlmState, MODEL, panelStatus, PROVIDER, QUEUED_TEXT, refusalWords } from './core/forgellm.js';
import { looksLikeInjection } from './core/grounding.js';
import { redactSecrets } from './core/input.js';
import { pushWithRetry } from './core/notice.js';
import { levelOf } from './core/privacy.js';
import { readComments, readItem } from './jira';
import { logError, logEvent } from './log';
import { aiUsedOn, providerCallsOn, releaseAiRequest, releaseProviderCall, reserveAiRequest, reserveProviderCall } from './store/aicap';
import { audit } from './store/audit';
import { aiSettingsStored, defaultPrivacyLevel, forgeLlmSettingsStored, privacyLevels } from './store/settings';

// The panel's side of drafting with Forge LLM (core/forgellm.js): the button's
// status, and the request that checks the gate, reads the incident's text as
// the person and enqueues the job. The consumer that calls the model is in
// forgellmjob.js, so nothing here loads the model client.

const queue = new Queue({ key: 'lessonlock-forge-llm' });

// The AI controls and the Forge LLM settings as they stand. The site's AI
// state needs no project adjustments here: the provider is not an AI client
// of the access table (decision P); the privacy level alone decides.
export const forgeLlmSettingsNow = async () => {
  const [aiStored, providerStored] = await Promise.all([aiSettingsStored(), forgeLlmSettingsStored()]);
  return { ai: aiSettingsState(aiStored, {}), provider: forgeLlmState(providerStored) };
};

// For the queued job (forgellmjob.js, core/forgellm.js runDraftJob): the
// incident's project as it is when the job runs, read as the app (a queue
// consumer has no user to act as), null when Jira answers 401, 403 or 404;
// and the privacy levels as they stand then. Any other failure throws, and
// the job makes no call.
export const forgeLlmProjectNow = async (job) => (await readItem(job.issueId, { as: 'app' }))?.projectId ?? null;

export const forgeLlmLevelsNow = async () => {
  const [levels, fallback] = await Promise.all([privacyLevels(), defaultPrivacyLevel()]);
  return { levels, fallback };
};

const projectLevel = async (item) => {
  if (!item?.projectId) return 'SEALED';
  const [levels, fallback] = await Promise.all([privacyLevels(), defaultPrivacyLevel()]);
  return levelOf(levels, item.projectId, fallback);
};

// The button's status for the panel: { shown, available, text }. Asked only
// on an incident; while the switch is off it costs one settings read.
export const forgeLlmPanelStatus = async (item) => {
  const { ai, provider } = await forgeLlmSettingsNow();
  if (provider.settings.forgeLlmEnabled !== true) return { shown: false, available: false, text: null };
  const day = utcDay();
  const [level, providerUsed, aiUsed] = await Promise.all([projectLevel(item), providerCallsOn(day), aiUsedOn(day)]);
  return panelStatus({ ai, provider, level, providerUsed, aiUsed });
};

// The incident's comments as text, as the Rovo agent gets them; a failure
// leaves the description alone and marks the source partial, so a lesson not
// found in it is "not checked", never "not in the postmortem".
const commentsFor = async (item) => {
  try {
    const { comments, total } = await readComments(item.id);
    return { ...commentsText(comments, total), failed: false };
  } catch (error) {
    logError('forge-llm-comments-error', error, { issue: item.key });
    return { text: '', count: 0, truncated: false, failed: true };
  }
};

export class ForgeLlmRefusal extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// item: the incident read as the person, with its description; the caller
// has checked that the person may edit it. Returns { queued: true, text } or
// throws ForgeLlmRefusal with the text for the panel. Every refusal by the
// gate is a PROVIDER_REFUSED entry; nothing is enqueued without a slot of
// both daily caps.
export const requestForgeLlmDraft = async ({ item, accountId }) => {
  const postmortem = postmortemText(adfToBlocks(item.fields?.description));
  const comments = await commentsFor(item);
  const summary = redactSecrets(item.summary);
  const description = redactSecrets(postmortem.text);
  const discussion = redactSecrets(comments.text);
  if (!description.text.trim() && !discussion.text.trim()) {
    throw new ForgeLlmRefusal('NOTHING_TO_DRAFT', 'The description and the comments are empty, so there is nothing to draft lessons from. Write the postmortem first.');
  }
  const [{ ai, provider }, level] = await Promise.all([forgeLlmSettingsNow(), projectLevel(item)]);
  const day = utcDay();
  const verdict = await decideProviderCall({
    ai,
    provider,
    level,
    reserveProvider: (limit) => reserveProviderCall(day, limit),
    reserveAi: (limit) => reserveAiRequest(day, limit),
    releaseProvider: () => releaseProviderCall(day),
  });
  if (!verdict.allowed) {
    await audit({
      actor: accountId ?? null,
      action: 'PROVIDER_REFUSED',
      issueId: item.id,
      detail: {
        key: item.key,
        provider: PROVIDER,
        model: MODEL,
        level,
        reason: verdict.reason,
        ...(verdict.scope ? { scope: verdict.scope } : {}),
        ...(verdict.settings ? { settings: verdict.settings } : {}),
      },
    });
    logEvent('forge-llm-refused', { issue: item.key, level, reason: verdict.reason, scope: verdict.scope ?? null });
    throw new ForgeLlmRefusal('FORGE_LLM_REFUSED', refusalWords({ ...verdict, level }));
  }
  const job = {
    issueId: item.id,
    issueKey: item.key,
    projectId: item.projectId ?? null,
    level,
    components: item.components,
    accountId: accountId ?? null,
    summary: summary.text,
    postmortem: description.text,
    comments: discussion.text,
    partial: comments.failed,
    injection: looksLikeInjection(summary.text, description.text, discussion.text),
  };
  const { ok, attempts, error } = await pushWithRetry(() => queue.push({ body: job }));
  if (!ok) {
    // Not called, so not counted: both slots go back.
    await Promise.all([releaseProviderCall(day), releaseAiRequest(day)]);
    logError('forge-llm-enqueue-failed', error, { issue: item.key, attempts });
    throw new ForgeLlmRefusal('QUEUE_FAILED', 'Lessonlock could not queue the drafting job. Nothing was sent to the model; try again in a minute.');
  }
  logEvent('forge-llm-queued', {
    issue: item.key,
    level,
    chars: job.summary.length + job.postmortem.length + job.comments.length,
    truncated: postmortem.truncated,
    comments: comments.count,
    commentsFailed: comments.failed,
    secretsRemoved: summary.removed + description.removed + discussion.removed,
  });
  return { queued: true, text: QUEUED_TEXT };
};
