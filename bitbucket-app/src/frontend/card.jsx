import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, { useProductContext, Button, Inline, Lozenge, SectionMessage, Spinner, Stack, Strong, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

// The card in the pull request's right column: one line per Jira work item
// the pull request names, with Lessonlock's reason code.

// A word Jira knows no project for is not a work item: neither green nor red.
const appearanceOf = (item) => (item.code === 'UNKNOWN_PROJECT' ? 'default' : item.pass ? 'success' : 'removed');

const App = () => {
  const context = useProductContext();
  const location = context?.extension?.location ?? null;
  const [status, setStatus] = useState(null);
  const load = useCallback(async () => {
    setStatus(null);
    setStatus(await invoke('getStatus', { location }));
  }, [location]);
  // The product context arrives a moment after the first render.
  useEffect(() => {
    if (context) load();
  }, [context, load]);

  if (!status) return <Spinner label="Asking Lessonlock" />;
  if (!status.ok) return <SectionMessage appearance="warning"><Text>{status.message}</Text></SectionMessage>;
  const { verdict, items, more } = status;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        {verdict.state === 'CLEARED' && <Lozenge appearance="success">Cleared</Lozenge>}
        {verdict.state === 'BLOCKED' && <Lozenge appearance="removed">Blocked</Lozenge>}
        {verdict.state === 'NO_KEYS' && <Lozenge>No work item</Lozenge>}
        {verdict.state === 'NOT_PAIRED' && <Lozenge appearance="moved">Not paired</Lozenge>}
        {verdict.state === 'CHANNEL' && <Lozenge appearance="moved">Jira unreachable</Lozenge>}
        {verdict.state === 'INCOMPLETE' && <Lozenge appearance="removed">Not cleared</Lozenge>}
        <Button appearance="subtle" onClick={load}>Refresh</Button>
      </Inline>
      {(items.length === 0 || verdict.state === 'NO_KEYS') && <Text>{verdict.message}</Text>}
      {items.map((item) => (
        <Inline key={item.key} space="space.100" alignBlock="center">
          <Lozenge appearance={appearanceOf(item)}>{item.code}</Lozenge>
          <Text><Strong>{item.key}</Strong> {item.words}</Text>
        </Inline>
      ))}
      {(more || verdict.state === 'INCOMPLETE') && <Text>{verdict.message}</Text>}
      {items.length > 0 && verdict.state === 'BLOCKED' && <Text>Details and the next step are in the Lessonlock panel on the work item in Jira.</Text>}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
