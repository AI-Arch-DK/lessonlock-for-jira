import React, { useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Em,
  Inline,
  Label,
  Link,
  LoadingButton,
  SectionMessage,
  Select,
  Stack,
  Strong,
  Text,
  TextArea,
  Textfield,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// "Propose as Lessonlock lesson" in Confluence (decision R): the text the
// person selected on a postmortem page becomes the quote of a lesson proposed
// on an incident in Jira. A person confirms it in the Lessonlock panel there.
// The selection shown here is only for the person; the server takes it from
// the module's context.

const MAX_QUOTE = 2000;

const App = () => {
  const context = useProductContext();
  const selected = (context?.extension?.selectedText ?? '').trim();
  const [issueKey, setIssueKey] = useState('');
  const [incident, setIncident] = useState(null);
  const [visibility, setVisibility] = useState(null);
  const [statement, setStatement] = useState(null);
  const [components, setComponents] = useState([]);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [done, setDone] = useState(null);
  const lesson = statement ?? selected.slice(0, MAX_QUOTE);

  const find = async () => {
    setBusy('find');
    setNotice(null);
    setIncident(null);
    try {
      const result = await invoke('getIncident', { issueKey });
      if (!result?.ok) {
        setNotice({ appearance: 'error', text: result?.message ?? 'Something went wrong.' });
        return;
      }
      setIncident(result.incident);
      setVisibility(result.visibility);
      setComponents(result.incident.components);
    } finally {
      setBusy(null);
    }
  };

  const propose = async () => {
    setBusy('propose');
    setNotice(null);
    try {
      const result = await invoke('proposeFromPage', { issueKey: incident.key, statement: lesson, components });
      if (!result?.ok) {
        setNotice({ appearance: 'error', text: result?.message ?? 'Something went wrong.' });
        return;
      }
      setDone(result);
    } finally {
      setBusy(null);
    }
  };

  if (done) {
    return (
      <Stack space="space.100">
        <SectionMessage appearance="success" title={`Proposed on ${done.key}`}>
          <Text>
            The lesson is a proposal, not a check. A person confirms, edits or rejects it in the Lessonlock panel on {done.key}.
          </Text>
          {done.personal && <Text>It looks like it contains {done.personal}; the panel flags it for whoever confirms it.</Text>}
          {done.url && <Link href={done.url} openNewTab>Open {done.key} in Jira</Link>}
        </SectionMessage>
      </Stack>
    );
  }

  if (selected.length < 3) {
    return <Text>Select a sentence on the page first: the selection becomes the lesson&apos;s quote.</Text>;
  }

  return (
    <Stack space="space.100">
      <Strong>Quote from this page</Strong>
      <Em>“{selected.length > 300 ? `${selected.slice(0, 300)}…` : selected}”</Em>
      {selected.length > MAX_QUOTE && (
        <SectionMessage appearance="warning">
          <Text>The selection has {selected.length} characters; select at most {MAX_QUOTE}, one or two sentences.</Text>
        </SectionMessage>
      )}
      <Label labelFor="incident-key">Incident key in Jira</Label>
      <Inline space="space.100" alignBlock="center">
        <Textfield id="incident-key" value={issueKey} onChange={(event) => setIssueKey(event.target.value)} />
        <LoadingButton isLoading={busy === 'find'} isDisabled={Boolean(busy) || !issueKey.trim()} onClick={find}>Find</LoadingButton>
      </Inline>
      {notice && (
        <SectionMessage appearance={notice.appearance}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      )}
      {incident && (
        <Stack space="space.100">
          <Text><Strong>{incident.key}</Strong> {incident.summary}</Text>
          {!incident.looksLikeIncident && <Em>This work item does not look like an incident; lessons usually come from one.</Em>}
          {!incident.canEdit && (
            <SectionMessage appearance="warning">
              <Text>You need permission to edit {incident.key} in Jira to propose a lesson on it.</Text>
            </SectionMessage>
          )}
          <Label labelFor="lesson-statement">Lesson</Label>
          <TextArea id="lesson-statement" value={lesson} onChange={(event) => setStatement(event.target.value)} />
          <Label labelFor="lesson-components">Components</Label>
          {incident.components.length
            ? (
              <Select
                inputId="lesson-components"
                isMulti
                options={incident.components.map((name) => ({ label: name, value: name }))}
                value={components.map((name) => ({ label: name, value: name }))}
                onChange={(options) => setComponents((options ?? []).map((option) => option.value))}
              />
            )
            : <Text>{incident.key} has no component yet: add one in Jira before the lesson is confirmed.</Text>}
          <Box>
            <Text>{visibility}</Text>
          </Box>
          <ButtonGroup>
            <LoadingButton
              appearance="primary"
              isLoading={busy === 'propose'}
              isDisabled={Boolean(busy) || !incident.canEdit || selected.length > MAX_QUOTE || !lesson.trim()}
              onClick={propose}
            >
              Propose lesson
            </LoadingButton>
            <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => setIncident(null)}>Another incident</Button>
          </ButtonGroup>
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
