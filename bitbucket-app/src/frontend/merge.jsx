import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, { useProductContext, Inline, LoadingButton, Lozenge, SectionMessage, Spinner, Stack, Strong, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

// "Merge with Lessonlock" in the pull request's ⋯ menu. Shows the same status
// as the card and merges as the app when everything is cleared: the way to
// merge into a branch whose merge access lists only this app.

const App = () => {
  const context = useProductContext();
  const location = context?.extension?.location ?? null;
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null);

  const load = useCallback(async () => {
    setStatus(await invoke('getStatus', { location }));
  }, [location]);
  // The product context arrives a moment after the first render.
  useEffect(() => {
    if (context) load();
  }, [context, load]);

  const merge = async () => {
    setBusy(true);
    setOutcome(null);
    try {
      setOutcome(await invoke('mergeWithLessonlock', { location }));
    } finally {
      setBusy(false);
    }
  };

  if (!status) return <Spinner label="Asking Lessonlock" />;
  if (!status.ok) return <SectionMessage appearance="warning"><Text>{status.message}</Text></SectionMessage>;
  const { verdict, items, pullRequest } = status;
  return (
    <Stack space="space.200">
      <Text>
        Lessonlock re-checks every Jira work item this pull request names and, when all are cleared, merges it as the app.
        Use it on branches where only Lessonlock for Bitbucket may merge.
      </Text>
      <Text><Strong>{pullRequest ? `#${pullRequest.id} ${pullRequest.title}` : ''}</Strong>{pullRequest?.destination ? ` → ${pullRequest.destination}` : ''}</Text>
      {items.map((item) => (
        <Inline key={item.key} space="space.100" alignBlock="center">
          <Lozenge appearance={item.pass ? 'success' : 'removed'}>{item.code}</Lozenge>
          <Text><Strong>{item.key}</Strong> {item.words}</Text>
        </Inline>
      ))}
      {!verdict.success && <SectionMessage appearance="warning"><Text>{verdict.message}</Text></SectionMessage>}
      {outcome && (
        <SectionMessage appearance={outcome.ok ? 'success' : 'error'}>
          <Text>
            {outcome.ok
              ? (outcome.pending ? 'Bitbucket is merging the pull request.' : `Merged (${outcome.strategy}). Reload the page.`)
              : outcome.message}
          </Text>
        </SectionMessage>
      )}
      <Inline>
        <LoadingButton appearance="primary" isDisabled={!verdict.success || busy || Boolean(outcome?.ok)} isLoading={busy} onClick={merge}>
          Merge with Lessonlock
        </LoadingButton>
      </Inline>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
