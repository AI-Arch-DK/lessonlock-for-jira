import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, { Button, Lozenge, Spinner, Stack, Text } from '@forge/react';
import { events, invoke } from '@forge/bridge';
import { PANEL_CHANGED } from '../core/gatestatus.js';

// The gate's status in the right-hand column of the work item
// (jira:issueContext). Compact, for a column of about 324–357 px: the reason
// code on a line of its own, so it is never squeezed to its first letter, the
// panel's banner title, the counts and the stamp hash, and where the details
// are. Every action stays in the Lessonlock panel. The words come from
// core/gatestatus.js, which the panel's banner uses too.

const App = () => {
  const [view, setView] = useState(null);

  const load = useCallback(async () => {
    setView(await invoke('getContextStatus'));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Reload when Jira reports a change of the work item (a label, a component,
  // the expiry comment) and when the Lessonlock panel on the same page acted.
  useEffect(() => {
    const subscriptions = [events.on('JIRA_ISSUE_CHANGED', load), events.on(PANEL_CHANGED, load)];
    return () => {
      subscriptions.forEach((subscription) => subscription.then((active) => active.unsubscribe()).catch(() => {}));
    };
  }, [load]);

  if (!view) return <Spinner label="Loading Lessonlock" />;
  if (!view.ok) {
    return (
      <Stack space="space.100">
        <Text>{view.message}</Text>
        <Button appearance="subtle" spacing="compact" onClick={load}>Try again</Button>
      </Stack>
    );
  }

  const { status } = view;
  if (!status.appearance) {
    // No lesson applies: one neutral line, no lozenge.
    return (
      <Stack space="space.050">
        <Text weight="medium">{status.title}</Text>
        {status.lines.map((line) => <Text key={line} color="color.text.subtle">{line}</Text>)}
      </Stack>
    );
  }
  return (
    <Stack space="space.100">
      <Lozenge appearance={status.appearance} maxWidth="100%">{status.code}</Lozenge>
      <Text weight="medium">{status.title}</Text>
      {status.lines.map((line) => <Text key={line}>{line}</Text>)}
      <Text color="color.text.subtle">{status.hint}</Text>
      <Button appearance="subtle" spacing="compact" onClick={load}>Refresh</Button>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
