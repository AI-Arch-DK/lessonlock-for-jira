import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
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
  const [code, setCode] = useState('');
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
  const paired = Boolean(pairing.url);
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
            <ListItem><Text>In Jira: Atlassian Administration → Connected apps → Lessonlock for Jira → Configure → <Strong>Bitbucket</Strong> → Generate pairing code.</Text></ListItem>
            <ListItem><Text>Paste the address and the code here, then press <Strong>Test connection</Strong>.</Text></ListItem>
            <ListItem><Text>Optional: <Strong>Dry run</Strong> below shows what the check would say about a repository&apos;s open pull requests before you add it.</Text></ListItem>
            <ListItem><Text>Workspace settings → Workflow → Custom merge checks: enable them, then in the repository add <Strong>Lessonlock clearance</Strong> (Required needs Bitbucket Premium).</Text></ListItem>
            <ListItem><Text>Optional, for a real gate on any plan: Repository settings → Branch restrictions → the protected branch → merge access only for <Strong>Lessonlock for Bitbucket</Strong>; then people merge with <Strong>Merge with Lessonlock</Strong> in the pull request&apos;s ⋯ menu.</Text></ListItem>
          </List>
        </Stack>
        {notice && <SectionMessage appearance={notice.appearance}><Text>{notice.text}</Text></SectionMessage>}
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Heading as="h3">Pairing with Lessonlock for Jira</Heading>
            {paired ? <Lozenge appearance="success">Paired</Lozenge> : <Lozenge>Not paired</Lozenge>}
            {pairing.lastTest && (pairing.lastTest.connected ? <Lozenge appearance="inprogress">Connected</Lozenge> : <Lozenge appearance="removed">Test failed</Lozenge>)}
          </Inline>
          {paired && (
            <Text>
              Address {pairing.url}. Code fingerprint <Strong>{pairing.fingerprint}</Strong> (the Jira admin page shows the same one), pasted {formatTime(pairing.pairedAt)}.
              {pairing.lastTest ? ` Last test ${formatTime(pairing.lastTest.at)}: ${pairing.lastTest.words}.` : ' Not tested yet.'}
            </Text>
          )}
          <Label labelFor="pairing-url">Address from the Jira admin page</Label>
          <Textfield id="pairing-url" value={url} placeholder="https://….webtrigger.atlassian.app/public/…" onChange={(event) => setUrl(event.target.value)} />
          <Label labelFor="pairing-code">Pairing code</Label>
          <Textfield id="pairing-code" value={code} placeholder="Shown once on the Jira admin page" onChange={(event) => setCode(event.target.value)} />
          <Inline space="space.100">
            <LoadingButton
              appearance="primary"
              isDisabled={Boolean(busy) || !url || !code}
              isLoading={busy === 'savePairing'}
              onClick={async () => {
                const result = await act('savePairing', { url, code }, 'Saved. Now test the connection.');
                if (result?.ok) {
                  setUrl('');
                  setCode('');
                }
              }}
            >
              {paired ? 'Replace pairing' : 'Save pairing'}
            </LoadingButton>
            <LoadingButton
              isDisabled={Boolean(busy) || !paired}
              isLoading={busy === 'testConnection'}
              onClick={() => act('testConnection', { workspace: workspaceSlug }, (result) => (result.lastTest.connected ? 'Connected: Jira accepted the pairing code.' : `Not connected: ${result.lastTest.words}.`))}
            >
              Test connection
            </LoadingButton>
            {paired && (
              <LoadingButton isDisabled={Boolean(busy)} isLoading={busy === 'clearPairing'} onClick={() => act('clearPairing', {}, 'Pairing removed. The merge check now reports "not paired".')}>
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
