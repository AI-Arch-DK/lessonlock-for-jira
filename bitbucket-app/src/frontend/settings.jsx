import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  CodeBlock,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Workspace settings → Lessonlock: pairing with Lessonlock for Jira and the
// two options of the merge check and the merge action.

const formatTime = (iso) => (iso ? new Date(iso).toLocaleString() : '');

const NO_KEYS = [
  { value: 'pass', label: 'Pass: nothing to check' },
  { value: 'fail', label: 'Fail: every pull request must name a Jira work item' },
];
const STRATEGY_WORDS = { merge_commit: 'Merge commit', squash: 'Squash', fast_forward: 'Fast-forward' };

// What the merge check would say about the open pull requests of a
// repository, before any check is set. Reads only; the questions to Jira show
// up in its audit log like the check's own.
const DryRun = ({ paired, location }) => {
  const [repositories, setRepositories] = useState(null);
  const [repository, setRepository] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!paired || repositories) return;
    invoke('listRepositories', { location }).then((answer) => {
      if (answer?.ok) setRepositories(answer.repositories);
      else {
        setRepositories([]);
        setError(answer?.message ?? 'The repositories could not be listed.');
      }
    });
  }, [paired, repositories, location]);

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const answer = await invoke('dryRun', { location, repository: repository.value });
      if (answer?.ok) setResult(answer);
      else setError(answer?.message ?? 'The dry run failed.');
    } finally {
      setBusy(false);
    }
  };

  if (!paired) return <Text>Pair with Jira first; the dry run asks Jira about the work items the pull requests name.</Text>;
  if (!repositories) return <Spinner label="Listing repositories" />;
  return (
    <Stack space="space.100">
      <Text>
        Pick a repository to see what <Strong>Lessonlock clearance</Strong> would report for its open pull requests. No check is
        added, nothing is written in Bitbucket or Jira; the questions to Jira are in its audit log like any other.
      </Text>
      <Label labelFor="dry-run-repository">Repository</Label>
      <Select
        inputId="dry-run-repository"
        placeholder={repositories.length ? 'Choose a repository' : 'No repositories visible to you'}
        options={repositories.map((repo) => ({ value: repo.slug, label: repo.fullName ?? repo.slug }))}
        value={repository}
        isDisabled={busy || repositories.length === 0}
        onChange={(option) => {
          setRepository(option);
          setResult(null);
        }}
      />
      <Inline>
        <LoadingButton appearance="primary" isDisabled={!repository || busy} isLoading={busy} onClick={run}>
          Dry run
        </LoadingButton>
      </Inline>
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {result && (
        <Stack space="space.100">
          <Text><Strong>{result.line}</Strong></Text>
          {result.rows.length > 0 && (
            <DynamicTable
              head={{
                cells: [
                  { key: 'pr', content: 'Pull request' },
                  { key: 'check', content: 'Check would' },
                  { key: 'items', content: 'Work items' },
                ],
              }}
              rows={result.rows.map((row) => ({
                key: String(row.id),
                cells: [
                  { key: 'pr', content: row.link ? <Link href={row.link}>{`#${row.id} ${row.title}`}</Link> : `#${row.id} ${row.title}` },
                  {
                    key: 'check',
                    content: row.verdict.state === 'NO_KEYS'
                      ? <Lozenge>{row.verdict.success ? 'pass: no work item' : 'fail: no work item'}</Lozenge>
                      : row.verdict.success ? <Lozenge appearance="success">pass</Lozenge> : <Lozenge appearance="removed">fail</Lozenge>,
                  },
                  {
                    key: 'items',
                    content: row.items.length
                      ? row.items.map((item) => `${item.key}: ${item.code}`).join('; ') + (row.more ? ' …' : '')
                      : '—',
                  },
                ],
              }))}
            />
          )}
        </Stack>
      )}
    </Stack>
  );
};

const App = () => {
  const context = useProductContext();
  const [state, setState] = useState(null);
  const [url, setUrl] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    setState(await invoke('getSettings'));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const act = async (name, payload, success) => {
    setBusy(name);
    setNotice(null);
    try {
      const result = await invoke(name, payload);
      if (!result?.ok) setNotice({ appearance: 'error', text: result.message ?? 'Something went wrong.' });
      else {
        setNotice({ appearance: 'success', text: typeof success === 'function' ? success(result) : success });
        setState((current) => ({ ...current, pairing: result.pairing ?? current.pairing }));
      }
      return result;
    } finally {
      setBusy(null);
    }
  };

  if (!state) return <Spinner label="Loading Lessonlock" />;
  if (!state.ok) return <SectionMessage appearance="error"><Text>{state.message}</Text></SectionMessage>;
  const { pairing, strategies } = state;
  const paired = Boolean(pairing.url && pairing.publicKey);
  const workspaceSlug = String(context?.extension?.location ?? '').match(/^https:\/\/bitbucket\.org\/([^/]+)\//)?.[1] ?? null;

  return (
    <Box padding="space.200">
      <Stack space="space.400">
        <Stack space="space.100">
          <Text>
            Lessonlock for Bitbucket brings the Lessonlock gate from Jira to pull requests. The merge check <Strong>Lessonlock clearance</Strong> passes
            only when every Jira work item a pull request names is cleared by Lessonlock, or no lesson applies to it. Jira tells this
            app only the reason code of a work item, never lesson, check or component names, and logs every request.
          </Text>
          <List type="ordered">
            <ListItem><Text>In Jira: the Lessonlock admin page (Atlassian Administration → Connected apps → Lessonlock for Jira → View app details → Connections → the row Jira → ⋯ → Configure, or the page's address in the Lessonlock README) → <Strong>Bitbucket</Strong>; copy the address, paste it below and press Save address (Test connection stays off until it is saved).</Text></ListItem>
            <ListItem><Text><Strong>Create key pair</Strong> below and copy the public key; in Jira, paste it on the same tab with the workspace&apos;s name and press Add. Both pages show the same fingerprint. Then press <Strong>Test connection</Strong> here.</Text></ListItem>
            <ListItem><Text>Optional: <Strong>Dry run</Strong> below shows what the check would say about a repository&apos;s open pull requests before you add it.</Text></ListItem>
            <ListItem><Text>Workspace settings → Workflow → Custom merge checks: enable them, then in the repository add <Strong>Lessonlock clearance</Strong> (Required needs Bitbucket Premium).</Text></ListItem>
            <ListItem><Text>Optional, for a real gate on any plan: Repository settings → Branch restrictions → the protected branch → merge access only for <Strong>Lessonlock for Bitbucket</Strong>; then people merge with <Strong>Merge with Lessonlock</Strong> in the pull request&apos;s ⋯ menu.</Text></ListItem>
          </List>
        </Stack>
        {notice && <SectionMessage appearance={notice.appearance}><Text>{notice.text}</Text></SectionMessage>}
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Heading as="h3">Pairing with Lessonlock for Jira</Heading>
            {pairing.state === 'NOT_PAIRED' && <Lozenge>Not paired</Lozenge>}
            {pairing.state === 'KEY_READY' && <Lozenge appearance="moved">Key pair ready</Lozenge>}
            {pairing.state === 'PAIRED' && <Lozenge appearance="success">Paired</Lozenge>}
            {pairing.state === 'TEST_FAILED' && <Lozenge appearance="removed">Test failed</Lozenge>}
          </Inline>
          {pairing.state === 'KEY_READY' && (
            <Text>Add the public key below on the Lessonlock admin page in Jira, then press Test connection: the pairing counts once Jira accepts this key.</Text>
          )}
          <Text>
            This companion signs every question to Jira with its own private key, which never leaves Bitbucket. Jira keeps
            only the public key below, so no secret is shared between the two sites.
          </Text>
          {pairing.url && <Text>Address of the Jira site: {pairing.url}</Text>}
          {pairing.lastTest && <Text>Last test {formatTime(pairing.lastTest.at)}: {pairing.lastTest.words}.</Text>}
          <Label labelFor="pairing-url">Address from the Jira admin page</Label>
          <Inline space="space.100" alignBlock="center">
            <Textfield id="pairing-url" value={url} placeholder="https://….webtrigger.atlassian.app/public/…" onChange={(event) => setUrl(event.target.value)} />
            <LoadingButton
              isDisabled={Boolean(busy) || !url}
              isLoading={busy === 'saveAddress'}
              onClick={async () => {
                const result = await act('saveAddress', { url }, 'Address saved.');
                if (result?.ok) setUrl('');
              }}
            >
              Save address
            </LoadingButton>
          </Inline>
          {pairing.publicKey ? (
            <Stack space="space.050">
              <Text>
                Public key for the Jira admin page (fingerprint <Strong>{pairing.fingerprint}</Strong>, created {formatTime(pairing.keyCreatedAt)}):
              </Text>
              <CodeBlock text={pairing.publicKey} />
            </Stack>
          ) : (
            <Text>No key pair yet.</Text>
          )}
          {confirmReplace && (
            <SectionMessage appearance="warning" title="Replace the key pair?">
              <Text>
                The current private key is erased and Jira will refuse this companion until the new public key is added on the
                Jira admin page. Revoke the old key there (fingerprint {pairing.fingerprint}): it no longer matches.
              </Text>
            </SectionMessage>
          )}
          <Inline space="space.100">
            <LoadingButton
              appearance={pairing.publicKey ? 'default' : 'primary'}
              isDisabled={Boolean(busy)}
              isLoading={busy === 'createKeyPair'}
              onClick={async () => {
                if (pairing.publicKey && !confirmReplace) {
                  setConfirmReplace(true);
                  return;
                }
                const result = await act('createKeyPair', {}, (created) =>
                  (created.replaced
                    ? 'New key pair created; the old private key is erased. Add the new public key in Jira and revoke the old one there.'
                    : 'Key pair created. Copy the public key to the Lessonlock admin page in Jira.'));
                if (result?.ok) setConfirmReplace(false);
              }}
            >
              {pairing.publicKey ? (confirmReplace ? 'Yes, replace the key pair' : 'Replace key pair') : 'Create key pair'}
            </LoadingButton>
            {confirmReplace && <Button appearance="subtle" onClick={() => setConfirmReplace(false)}>Keep the current key</Button>}
            <LoadingButton
              isDisabled={Boolean(busy) || !paired}
              isLoading={busy === 'testConnection'}
              onClick={() => act('testConnection', { workspace: workspaceSlug }, (result) => (result.lastTest.connected ? "Connected: Jira accepted this companion's key." : `Not connected: ${result.lastTest.words}.`))}
            >
              Test connection
            </LoadingButton>
            {(pairing.url || pairing.publicKey) && (
              <LoadingButton isDisabled={Boolean(busy)} isLoading={busy === 'clearPairing'} onClick={() => act('clearPairing', {}, 'Pairing removed: the key pair is erased. The merge check now reports "not paired"; revoke the key in Jira too.')}>
                Remove pairing
              </LoadingButton>
            )}
            <Button onClick={load} isDisabled={Boolean(busy)}>Refresh</Button>
          </Inline>
        </Stack>
        <Stack space="space.100">
          <Heading as="h3">Options</Heading>
          <Label labelFor="no-keys">When a pull request names no Jira work item</Label>
          <Select
            inputId="no-keys"
            options={NO_KEYS}
            value={NO_KEYS.find((option) => option.value === pairing.options.noKeys)}
            isDisabled={Boolean(busy)}
            onChange={(option) => act('setOptions', { noKeys: option.value }, 'Option saved.')}
          />
          <Label labelFor="strategy">How &quot;Merge with Lessonlock&quot; merges</Label>
          <Select
            inputId="strategy"
            options={strategies.map((strategy) => ({ value: strategy, label: STRATEGY_WORDS[strategy] ?? strategy }))}
            value={{ value: pairing.options.mergeStrategy, label: STRATEGY_WORDS[pairing.options.mergeStrategy] ?? pairing.options.mergeStrategy }}
            isDisabled={Boolean(busy)}
            onChange={(option) => act('setOptions', { mergeStrategy: option.value }, 'Option saved.')}
          />
        </Stack>
        <Stack space="space.100">
          <Heading as="h3">Dry run</Heading>
          <DryRun paired={paired} location={context?.extension?.location ?? null} />
        </Stack>
        <Text>
          Source and documentation: <Link href="https://github.com/AI-Arch-DK/lessonlock-for-jira">Lessonlock for Jira</Link>.
        </Text>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
