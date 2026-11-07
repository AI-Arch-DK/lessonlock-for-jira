// The dry run on the settings page: what the merge check would say about the
// open pull requests of a repository, without a check being set and without
// anything being written. Pure summary of the per-pull-request outcomes.
export const MAX_DRY_RUN_PULL_REQUESTS = 10;

export const summarizeDryRun = (rows) => {
  const counts = { pass: 0, blocked: 0, noKeys: 0, channel: 0 };
  for (const row of rows) {
    const state = row.verdict?.state;
    if (state === 'NO_KEYS') counts.noKeys += 1;
    else if (state === 'CHANNEL' || state === 'NOT_PAIRED' || state === 'NO_PR') counts.channel += 1;
    else if (row.verdict?.success) counts.pass += 1;
    else counts.blocked += 1;
  }
  return counts;
};

// One sentence for the top of the results.
export const dryRunLine = ({ rows, counts, more }) => {
  if (!rows.length) return 'No open pull requests in this repository.';
  const parts = [];
  if (counts.pass) parts.push(`${counts.pass} would pass`);
  if (counts.blocked) parts.push(`${counts.blocked} would be blocked`);
  if (counts.noKeys) parts.push(`${counts.noKeys} name no work item`);
  if (counts.channel) parts.push(`${counts.channel} could not be checked`);
  const base = `${rows.length} open pull request${rows.length === 1 ? '' : 's'}: ${parts.join(', ')}.`;
  return more ? `${base} Only the ${rows.length} most recently updated were checked.` : base;
};
