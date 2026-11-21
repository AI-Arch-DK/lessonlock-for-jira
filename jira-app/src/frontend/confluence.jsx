import React, { useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Inline,
  Label,
  Link,
  LoadingButton,
  SectionMessage,
  Select,
  Stack,
  Text,
  TextArea,
  Textfield,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { MAX_PAGE_QUOTE, MIN_PAGE_QUOTE, quoteOf } from '../core/confluence.js';
import { visibleLength } from '../core/input.js';

// "Propose as Lessonlock lesson" in Confluence (decision R): the text the
// person selected on a postmortem page becomes the quote of a lesson proposed
// on an incident in Jira. A person confirms it in the Lessonlock panel there.
// The selection shown here is only for the person; the server takes it from
// the module's context.
// The dialog opens in a popup tied to the selection that does not scroll, so
// it stays compact (about 400 px): the quote folded to two lines (it is
// highlighted on the page anyway), short notices, the button right after the
// incident, the wording in two rows.

const FOLDED = 120;

const Note = ({ children, color = 'color.text.subtle' }) => <Text size="small" color={color}>{children}</Text>;

// The popup's left edge can sit under Confluence's sidebar, which cut off the
// first characters of every line (seen live 2026-11-08): the content keeps
// clear of the edges.
const Padded = ({ children }) => <Box paddingInline="space.200" paddingBlock="space.100">{children}</Box>;

const App = () => {
  const context = useProductContext();
  // The server's rule on the selection (core/confluence.js quoteOf), applied
  // here first: what it refuses, the dialog refuses before anyone types an
  // incident key, in the same words. A selection of zero-width characters has
  // a length but nothing visible, so the length shown is the visible one.
  const selection = quoteOf(context?.extension?.selectedText);
  const selected = selection.ok ? selection.quote : String(context?.extension?.selectedText ?? '').trim();
  const visible = visibleLength(selected);
  const tooLong = !selection.ok && visible >= MIN_PAGE_QUOTE;
  const [issueKey, setIssueKey] = useState('');
  const [incident, setIncident] = useState(null);
  const [visibility, setVisibility] = useState(null);
  const [statement, setStatement] = useState(null);
  const [components, setComponents] = useState([]);
  const [unfolded, setUnfolded] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const lesson = statement ?? selected.slice(0, MAX_PAGE_QUOTE);

  const find = async () => {
    setBusy('find');
    setError(null);
    setIncident(null);
    try {
      const result = await invoke('getIncident', { issueKey });
      if (!result?.ok) {
        setError(result?.message ?? 'Something went wrong.');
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
    setError(null);
    try {
      const result = await invoke('proposeFromPage', { issueKey: incident.key, statement: lesson, components });
      if (!result?.ok) {
        setError(result?.message ?? 'Something went wrong.');
        return;
      }
      setDone(result);
    } finally {
      setBusy(null);
    }
  };

  if (done) {
    return (
      <Padded>
        <SectionMessage appearance="success" title={`Proposed on ${done.key}`}>
          <Text>A person confirms, edits or rejects it in the Lessonlock panel on {done.key}.</Text>
          {done.personal && <Note>It looks like it contains {done.personal}; the panel flags it.</Note>}
          {done.url && <Link href={done.url} openNewTab>Open {done.key} in Jira</Link>}
        </SectionMessage>
      </Padded>
    );
  }

  if (!selection.ok && !tooLong) {
    return <Padded><Text>{selection.message}</Text></Padded>;
  }

  const long = selected.length > FOLDED;
  return (
    <Padded>
      <Stack space="space.075">
        <Inline space="space.050" alignBlock="center" shouldWrap>
          <Note>
            Quote ({visible} characters): “{unfolded || !long ? selected : `${selected.slice(0, FOLDED)}…`}”
          </Note>
          {long && (
            <Button appearance="subtle" spacing="compact" onClick={() => setUnfolded(!unfolded)}>
              {unfolded ? 'Show less' : 'Show all'}
            </Button>
          )}
        </Inline>
        {tooLong && <Note color="color.text.danger">{selection.message}</Note>}
        <Label labelFor="incident-key">Incident key in Jira</Label>
        <Inline space="space.050" alignBlock="center">
          <Textfield id="incident-key" isCompact placeholder="OPS-12" value={issueKey} onChange={(event) => setIssueKey(event.target.value)} />
          <LoadingButton spacing="compact" isLoading={busy === 'find'} isDisabled={Boolean(busy) || !issueKey.trim()} onClick={find}>Find</LoadingButton>
        </Inline>
        {error && <Note color="color.text.danger">{error}</Note>}
        {incident && (
          <Stack space="space.075">
            <Text size="small" weight="semibold" maxLines={1}>{incident.key} · {incident.summary}</Text>
            {!incident.canEdit && <Note color="color.text.danger">You need permission to edit {incident.key} in Jira to propose a lesson on it.</Note>}
            {incident.canEdit && !incident.looksLikeIncident && <Note>This work item does not look like an incident.</Note>}
            <ButtonGroup>
              <LoadingButton
                appearance="primary"
                spacing="compact"
                isLoading={busy === 'propose'}
                isDisabled={Boolean(busy) || !incident.canEdit || !selection.ok || !lesson.trim()}
                onClick={propose}
              >
                Propose lesson
              </LoadingButton>
              <Button appearance="subtle" spacing="compact" isDisabled={Boolean(busy)} onClick={() => setIncident(null)}>Another incident</Button>
            </ButtonGroup>
            <Note>{visibility}</Note>
            <Label labelFor="lesson-statement">Lesson (edit before proposing)</Label>
            <TextArea id="lesson-statement" isCompact minimumRows={2} maxHeight="72px" resize="vertical" value={lesson} onChange={(event) => setStatement(event.target.value)} />
            {incident.components.length
              ? (
                <Stack space="space.025">
                  <Label labelFor="lesson-components">Components</Label>
                  <Select
                    inputId="lesson-components"
                    isMulti
                    spacing="compact"
                    options={incident.components.map((name) => ({ label: name, value: name }))}
                    value={components.map((name) => ({ label: name, value: name }))}
                    onChange={(options) => setComponents((options ?? []).map((option) => option.value))}
                  />
                </Stack>
              )
              : <Note>{incident.key} has no component, so the lesson gets none: add one to the lesson with Edit in the Lessonlock panel before it is confirmed.</Note>}
          </Stack>
        )}
      </Stack>
    </Padded>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
