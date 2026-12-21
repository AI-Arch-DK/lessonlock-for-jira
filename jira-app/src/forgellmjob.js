import { chat } from '@forge/llm';
import { runDraftJob } from './core/forgellm.js';
import { forgeLlmLevelsNow, forgeLlmProjectNow, forgeLlmSettingsNow } from './forgellm';
import { logError, logEvent } from './log';
import { audit, auditBlocked } from './store/audit';
import { createProposal } from './store/lessons';

// The consumer of the Forge LLM drafting queue (core/forgellm.js runDraftJob):
// one call of Atlassian-hosted Claude per job, through @forge/llm chat(). Only
// when the platform says the primary model is not available does the job make
// one second call, with the fallback model. It never asks the platform to
// retry: a second delivery would be a second call, billed again, so every
// outcome (an error of the call included) is audited once and the job ends.
// The person can press the button again. Before the call the job reads again
// the switches and the privacy level of the incident's project (it may have
// been set to SEALED, or the incident moved, since the button was pressed): a
// refusal then is a PROVIDER_REFUSED entry, and nothing is sent or stored.
export const runForgeLlmDraft = async (event) => {
  const started = Date.now();
  const job = event?.body;
  if (!job || typeof job.issueId !== 'string' || typeof job.issueKey !== 'string') {
    logEvent('forge-llm-job-skipped', { reason: 'BAD_JOB' });
    return;
  }
  try {
    const result = await runDraftJob(job, {
      settingsNow: forgeLlmSettingsNow,
      projectNow: forgeLlmProjectNow,
      levelsNow: forgeLlmLevelsNow,
      chat,
      createProposal,
      audit,
      auditBlocked,
      onStoreError: (error) => logError('forge-llm-store-error', error, { issue: job.issueKey }),
    });
    const detail = result.detail ?? {};
    logEvent('forge-llm-job-done', {
      issue: job.issueKey,
      outcome: result.outcome,
      ...(result.reason ? { reason: result.reason, scope: result.scope ?? null, level: result.level ?? null } : {}),
      model: detail.model ?? null,
      ...(detail.fallback ? { fallback: true } : {}),
      tokensIn: detail.tokensIn ?? 0,
      tokensOut: detail.tokensOut ?? 0,
      created: detail.created ?? 0,
      duplicates: detail.duplicates ?? 0,
      blocked: detail.blocked ?? 0,
      callMs: detail.ms ?? null,
      ...(detail.status ? { status: detail.status } : {}),
      ms: Date.now() - started,
    });
  } catch (error) {
    // A failure outside the call (the settings or the audit log could not be
    // read or written): logged, not retried.
    logError('forge-llm-job-error', error, { issue: job.issueKey });
  }
};
