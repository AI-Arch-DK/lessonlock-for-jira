import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  ButtonGroup,
  Code,
  Heading,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

// Must match the rovo:agent module in manifest.yml.
const AGENT = { type: 'forge', agentKey: 'lessonlock-agent', agentName: 'Lessonlock' };

// Spike 01 panel: shows the attestation that the workflow validator reads and
// lets the user exercise the UNIQUE key (attest twice) and the block (withdraw).
const App = () => {
  const [status, setStatus] = useState(null);
  const [lastAction, setLastAction] = useState(null);
  const [busy, setBusy] = useState(false);
  // null = not known yet; the button stays hidden unless Rovo says it is enabled.
  const [rovoEnabled, setRovoEnabled] = useState(null);
  const [rovoError, setRovoError] = useState(null);

  useEffect(() => {
    rovo.isEnabled()
      .then((enabled) => setRovoEnabled(Boolean(enabled)))
      .catch((error) => {
        setRovoEnabled(false);
        setRovoError(String(error?.message ?? error));
      });
  }, []);

  const askRovo = async () => {
    setRovoError(null);
    try {
      await rovo.open({ ...AGENT, prompt: `Which Lessonlock checks are open on ${status.issueKey}?` });
    } catch (error) {
      setRovoError(String(error?.message ?? error));
    }
  };

  const refresh = useCallback(async () => {
    setStatus(await invoke('getStatus'));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const run = async (name) => {
    setBusy(true);
    try {
      setLastAction({ name, result: await invoke(name) });
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return <Spinner label="Loading Lessonlock" />;
  }

  if (!status.ok) {
    return (
      <SectionMessage appearance="error" title="Lessonlock could not read its data">
        <Text>The database may still be provisioning after install. Reload in a minute.</Text>
        <Code>{JSON.stringify(status.error)}</Code>
      </SectionMessage>
    );
  }

  const attested = Boolean(status.attestation);

  return (
    <Stack space="space.150">
      <Heading as="h4">Check: Migration sets lock_timeout</Heading>
      <Text>
        {attested ? <Lozenge appearance="success">Attested</Lozenge> : <Lozenge appearance="removed">Open</Lozenge>}
        {' '}rows for {status.issueKey}: {status.rows} · read in {status.ms} ms
      </Text>
      <ButtonGroup>
        <Button appearance="primary" isDisabled={busy} onClick={() => run('attest')}>
          {attested ? 'Attest again (duplicate test)' : 'Attest'}
        </Button>
        <Button isDisabled={busy || !attested} onClick={() => run('withdraw')}>
          Withdraw
        </Button>
        {rovoEnabled && <Button onClick={askRovo}>Ask Lessonlock in Rovo</Button>}
      </ButtonGroup>
      <Text>Rovo: {rovoEnabled === null ? 'checking…' : rovoEnabled ? 'enabled' : 'not enabled on this site'}</Text>
      {rovoError && <Code>{rovoError}</Code>}
      {lastAction && (
        <Stack space="space.050">
          <Text>Last action: {lastAction.name}</Text>
          <Code>{JSON.stringify(lastAction.result)}</Code>
        </Stack>
      )}
      <Text>Migrations applied: {status.migrations.map((m) => m.name).join(', ') || 'none yet'}</Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
