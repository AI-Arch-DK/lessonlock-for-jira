// Who may reach which resolver, and where a pull request lives. Pure: the
// Bitbucket reads come in as functions, so both are unit-tested.

// The workspace settings page: Bitbucket shows it to workspace admins only,
// and it has a resolver function of its own (manifest: settings-resolver), so
// the pull request card and the merge action, which anyone who sees a pull
// request can open, cannot reach the pairing or the options. Each settings
// resolver also checks that the call comes from this module.
export const SETTINGS_MODULE = 'lessonlock-settings';
export const SETTINGS_TYPE = 'bitbucket:workspaceSettingsMenuPage';

export const fromSettingsPage = (context) => {
  if (typeof context?.moduleKey === 'string') return context.moduleKey === SETTINGS_MODULE;
  return context?.extension?.type === SETTINGS_TYPE;
};

// Bitbucket UUIDs come with or without braces and in any case.
export const uuidOf = (value) => {
  const text = typeof value === 'string' ? value.trim().replace(/^\{/, '').replace(/\}$/, '').toLowerCase() : '';
  return /^[0-9a-f-]{8,64}$/.test(text) ? text : null;
};
export const sameUuid = (left, right) => uuidOf(left) !== null && uuidOf(left) === uuidOf(right);
export const braced = (value) => (uuidOf(value) ? `{${uuidOf(value)}}` : null);

const PR_URL = /^https:\/\/bitbucket\.org\/([A-Za-z0-9_.-]{1,100})\/[A-Za-z0-9_.-]{1,100}\/pull-requests\/(\d+)/;

// Where the pull request of the card or the merge action lives. The
// repository is the one in the resolver's context, never one the browser
// names. The workspace is needed for the REST paths: the page address (when
// its pull request number matches) and the workspace the merge check
// remembered are hints, and a hint counts only when Bitbucket, asked as the
// user, finds this very repository in that workspace.
//   context        — the resolver context (extension.repository.uuid, extension.pullRequest.id);
//   location       — the page address the UI passed;
//   remembered     — the workspace stored for this repository, or null;
//   readRepository — ({ workspace, repository }) → { uuid, workspaceUuid } | null.
// Returns { workspace, repository, id, repoUuid, remember } or { error }.
// `remember` is the verified workspace to store when it differs from the
// remembered one; nothing unverified is ever stored.
export const locatePullRequest = async ({ context, location, remembered = null, readRepository }) => {
  const extension = context?.extension ?? {};
  const repoUuid = braced(extension.repository?.uuid);
  const id = Number(extension.pullRequest?.id);
  if (!repoUuid || !Number.isInteger(id) || id <= 0) return { error: 'NO_CONTEXT' };
  const hint = String(location ?? '').match(PR_URL);
  const candidates = [];
  if (hint && Number(hint[2]) === id) candidates.push(hint[1]);
  if (typeof remembered === 'string' && remembered && !candidates.includes(remembered)) candidates.push(remembered);
  for (const workspace of candidates) {
    const repository = await readRepository({ workspace, repository: repoUuid });
    if (!repository || !sameUuid(repository.uuid, repoUuid)) continue;
    const verified = braced(repository.workspaceUuid) ?? workspace;
    return {
      workspace: verified,
      repository: repoUuid,
      id,
      repoUuid,
      remember: braced(repository.workspaceUuid) && !sameUuid(repository.workspaceUuid, remembered) ? verified : null,
    };
  }
  return { error: 'NO_WORKSPACE' };
};

// The workspace of the settings page: the UUID in the context. The page
// address is used only when the context has none.
const WORKSPACE_URL = /^https:\/\/bitbucket\.org\/([A-Za-z0-9_.-]{1,100})\//;
export const settingsWorkspace = (context, location) =>
  braced(context?.extension?.workspace?.uuid) ?? String(location ?? '').match(WORKSPACE_URL)?.[1] ?? null;
