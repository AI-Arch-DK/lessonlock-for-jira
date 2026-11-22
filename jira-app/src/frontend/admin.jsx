import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Code,
  CodeBlock,
  DynamicTable,
  Em,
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
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
  Toggle,
  User,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { isIncident, parseIncidentMarkers } from '../core/incident.js';
import { invocationWords } from '../core/bypass.js';
import { staleDefinition } from '../core/lessonmap.js';
import { USAGE_ROW_LIMIT, usageWindowText } from '../core/aiusage.js';

// The admin page: a getting-started checklist with sample data, the settings
// (self-approval, AI controls, privacy level per project), the audit log and the AI usage. Every button
// calls a resolver that checks again that the user is a Jira administrator.

const formatTime = (iso) => (iso ? new Date(iso).toLocaleString() : '');

// What each level gives by default; the AI access table changes it.
const LEVELS = [
  { value: 'OPEN', label: 'OPEN — by default everything to Rovo and to external AI' },
  { value: 'FILTERED', label: 'FILTERED — by default everything to Rovo, code only to external AI' },
  { value: 'SEALED', label: 'SEALED — by default code only to Rovo, nothing to external AI' },
];

const Notice = ({ notice }) =>
  notice ? (
    <SectionMessage appearance={notice.appearance}>
      <Text>{notice.text}</Text>
    </SectionMessage>
  ) : null;

const Done = ({ done, todo = 'To do', label = 'Done' }) =>
  done ? <Lozenge appearance="success">{label}</Lozenge> : <Lozenge>{todo}</Lozenge>;

const ItemLinks = ({ items }) => (
  <Inline space="space.100">
    {items.map((item) => (
      <Text key={item.key}><Link href={`/browse/${item.key}`}>{item.key}</Link></Text>
    ))}
  </Inline>
);

const SampleData = ({ admin, act, busy }) => {
  const [project, setProject] = useState(null);
  const [components, setComponents] = useState(null);
  const [component, setComponent] = useState(null);
  const [created, setCreated] = useState(null);

  const pickProject = async (option) => {
    setProject(option);
    setComponent(null);
    setComponents(null);
    const result = await invoke('getComponents', { projectId: option.value });
    setComponents(result?.ok ? result.components : []);
  };

  const load = async () => {
    const result = await act('loadSampleData', { projectId: project.value, componentId: component.value }, (outcome) =>
      (outcome.created.length
        ? `Created ${outcome.created.map((item) => item.key).join(' and ')}. Open the incident first.`
        : 'Sample work items already exist in this project.'));
    if (result?.ok) setCreated(result.created.length ? result.created : result.existing);
  };

  return (
    <Stack space="space.100">
      <Label labelFor="sample-project">Project</Label>
      <Select
        inputId="sample-project"
        placeholder="Choose a company-managed project"
        options={admin.projects.map((candidate) => ({
          value: candidate.id,
          label: `${candidate.name} (${candidate.key})${candidate.companyManaged ? '' : ' — team-managed'}`,
        }))}
        value={project}
        onChange={pickProject}
      />
      {/* A team-managed project has no Components setting at all (spike 07),
          so telling its admin to create one there would send them looking for a
          page that does not exist. */}
      {components && components.length === 0 && (
        <SectionMessage appearance="warning">
          <Text>
            {admin.projects.find((candidate) => candidate.id === project?.value)?.companyManaged === false
              ? 'This is a team-managed project, and team-managed projects have no components: choose a company-managed project.'
              : 'This project has no components. Create one in Project settings → Components (for example payments-db), then choose the project again.'}
          </Text>
        </SectionMessage>
      )}
      {components && components.length > 0 && (
        <>
          <Label labelFor="sample-component">Component</Label>
          <Select
            inputId="sample-component"
            placeholder="Choose the component the lessons are about"
            options={components.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
            value={component}
            onChange={setComponent}
          />
        </>
      )}
      <Inline>
        <LoadingButton appearance="primary" isDisabled={!project || !component || Boolean(busy)} isLoading={busy === 'loadSampleData'} onClick={load}>
          Load sample data
        </LoadingButton>
      </Inline>
      {created && created.length > 0 && (
        <Inline space="space.100">
          <Text>Sample work items:</Text>
          <ItemLinks items={created} />
        </Inline>
      )}
    </Stack>
  );
};

// Where the gate has been seen (decision S7). Lessonlock cannot read which
// workflows carry its gate (that needs a permission the app does not have),
// so it records every run of the gate and judges by those traces: seen,
// used but never seen (a warning), or nothing observed yet, which is never
// shown as covered. Bypassed (decision S8) comes from the detector: a status
// change of a work item that lessons apply to into a done-category status, the
// transition that closes it, went through without the gate.
const COVERAGE_LOZENGE = {
  BYPASSED: { appearance: 'removed', text: 'Bypassed' },
  SEEN: { appearance: 'success', text: 'Gate seen' },
  NOT_SEEN: { appearance: 'moved', text: 'Gate not seen' },
  NONE: { appearance: 'default', text: 'Not observed yet' },
};

// What the detector of decision S8 costs and whether it is on: one line
// under the coverage table, and again next to its switch on the Settings tab.
const DetectorLine = ({ detector }) =>
  detector ? (
    <Text>
      <Strong>Detector of transitions that bypass the gate:</Strong> {detector.enabled ? 'on.' : 'off; counting only.'}{' '}
      {invocationWords(detector)}
    </Text>
  ) : null;

const GateCoverage = ({ coverage, detector }) => (
  <Stack space="space.100">
    <Heading as="h3">Where the gate has been seen</Heading>
    <Text>
      Jira does not let an app read which workflows carry the Lessonlock gate, so Lessonlock records every run of its gate
      instead: the project, the transition and the outcome. A project where people approve or attest but the gate has never
      run is a warning: its workflow has no gate, or lost it. A project with nothing observed is not covered; it is not
      measured yet. With the detector on (Settings → Transitions that bypass the gate), a status change of a work item
      that lessons apply to into a done-category status, the transition that closes it, with no run of the gate on that
      transition is a failure: Bypassed. Both tables start empty
      on the version that added them, so a project the gate ran in before that upgrade appears here only after its
      next gated transition.
    </Text>
    {coverage.length === 0 ? (
      <Em>No project to show yet.</Em>
    ) : (
      <DynamicTable
        head={{
          cells: [
            { key: 'project', content: 'Project' },
            { key: 'state', content: 'Gate' },
            { key: 'transitions', content: 'Transitions the gate ran on' },
            { key: 'bypasses', content: 'Without the gate' },
            { key: 'activity', content: 'Lessonlock activity' },
          ],
        }}
        rows={coverage.map((row) => {
          const lozenge = COVERAGE_LOZENGE[row.state] ?? COVERAGE_LOZENGE.NONE;
          return {
            key: row.key,
            cells: [
              { key: 'project', content: <Text><Strong>{row.key}</Strong>{row.name && row.name !== row.key ? ` ${row.name}` : ''}</Text> },
              {
                key: 'state',
                content: (
                  <Stack space="space.050">
                    <Lozenge appearance={lozenge.appearance}>{lozenge.text}</Lozenge>
                    <Text>{row.note}</Text>
                  </Stack>
                ),
              },
              {
                key: 'transitions',
                content: row.transitions.length === 0
                  ? <Em>None</Em>
                  : (
                    <Stack space="space.050">
                      {row.transitions.map((transition) => (
                        <Text key={`${transition.from}-${transition.to}`}>
                          {transition.fromName} → {transition.toName}: {transition.count} {transition.count === 1 ? 'run' : 'runs'}, last {formatTime(transition.lastSeen)}
                          {transition.lastCode ? ` (${transition.lastCode}` : ''}{transition.lastIssueKey ? `, ${transition.lastIssueKey}` : ''}{transition.lastCode ? ')' : ''}
                        </Text>
                      ))}
                    </Stack>
                  ),
              },
              {
                key: 'bypasses',
                content: (row.bypasses ?? []).length === 0
                  ? <Em>None seen</Em>
                  : (
                    <Stack space="space.050">
                      {row.bypasses.map((bypass) => (
                        <Text key={`${bypass.from}-${bypass.to}`}>
                          {bypass.fromName} → {bypass.toName}: {bypass.count} {bypass.count === 1 ? 'status change' : 'status changes'}, last {formatTime(bypass.lastSeen)}
                          {bypass.lastIssueKey ? ` (${bypass.lastIssueKey})` : ''}{bypass.open ? '' : '; the gate has run on this transition since'}
                        </Text>
                      ))}
                    </Stack>
                  ),
              },
              {
                key: 'activity',
                content: row.activity
                  ? <Text>{row.activity.approvals} {row.activity.approvals === 1 ? 'approval' : 'approvals'}, {row.activity.attestations} {row.activity.attestations === 1 ? 'attestation' : 'attestations'}; last {formatTime(row.activity.lastAt)}</Text>
                  : <Em>None</Em>,
              },
            ],
          };
        })}
      />
    )}
    <DetectorLine detector={detector} />
  </Stack>
);

const GetStarted = ({ admin, act, busy, reload }) => {
  const { stats, settings, samples } = admin;
  return (
    <Stack space="space.300">
      <Text>
        Lessonlock turns confirmed lessons from incidents into required checks on Jira work items that share a
        component, and blocks the release transition until the checks pass and someone approves. An approval expires
        when the team confirms a new lesson for one of the item&apos;s components. No Rovo and no AI provider are needed.
      </Text>
      <List type="ordered">
        <ListItem>
          <Stack space="space.050">
            <Text><Strong>Pick a company-managed project with a component.</Strong> If it has none, create one in Project settings → Components, for example payments-db.</Text>
          </Stack>
        </ListItem>
        <ListItem>
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center">
              <Text><Strong>Add the Lessonlock gate to the workflow.</Strong></Text>
              <Lozenge appearance="moved">Manual step</Lozenge>
            </Inline>
            <Text>
              Project settings → Workflows → edit the workflow → Text view → the transition to Done → Rules →
              Validate details → + → Lessonlock gate → Select → Add → Update workflow. Jira does not let an app do
              this for you.
            </Text>
          </Stack>
        </ListItem>
        <ListItem>
          <Inline space="space.100" alignBlock="center">
            <Text><Strong>Testing alone?</Strong> On the Settings tab, switch on <Em>Allow one person to confirm their own proposals and approve their own work items</Em>: normally the person who proposed a lesson cannot confirm it, and the assignee cannot approve their own work item.</Text>
            <Done done={settings.allowSelfApproval} todo="Not allowed" label="Allowed" />
          </Inline>
        </ListItem>
        <ListItem>
          <Stack space="space.100">
            <Inline space="space.100" alignBlock="center">
              <Text><Strong>Load sample data:</Strong> an incident with a postmortem and a change, both with your component.</Text>
              <Done done={samples.length > 0} />
            </Inline>
            {samples.length > 0 && (
              <Stack space="space.050">
                <Text>Sample work items on this site; another project gets its own below.</Text>
                <ItemLinks items={samples} />
              </Stack>
            )}
            <SampleData admin={admin} act={act} busy={busy} />
          </Stack>
        </ListItem>
        <ListItem>
          <Inline space="space.100" alignBlock="center">
            <Text><Strong>Open the incident,</Strong> press Propose lessons from description in the Lessonlock panel (if the panel is not on the work item yet: the apps icon under the title → Lessonlock adds it to that one work item, and the panel&apos;s ⋯ menu → Show for all work items gives it to the whole project at once, Jira administrators only), review a lesson and Confirm it.</Text>
            <Done done={stats.confirmed > 0} label={`${stats.confirmed} confirmed`} />
          </Inline>
        </ListItem>
        <ListItem>
          <Inline space="space.100" alignBlock="center">
            <Text><Strong>Move the change to Done:</Strong> the gate blocks it. Complete the checks in its panel, approve, and Done goes through.</Text>
            <Done done={stats.approvals > 0} label={`${stats.approvals} approved`} />
          </Inline>
        </ListItem>
        <ListItem>
          <Inline space="space.100" alignBlock="center">
            <Text><Strong>Confirm one more lesson</Strong> for the component (write it on the incident): the approval expires, Lessonlock comments on the change, and Done is blocked again.</Text>
            <Done done={stats.notices > 0} label={`${stats.notices} notified`} />
          </Inline>
        </ListItem>
      </List>
      <Inline>
        <Button onClick={reload} isDisabled={Boolean(busy)}>Refresh the checklist</Button>
      </Inline>
      <GateCoverage coverage={admin.coverage ?? []} detector={admin.detector} />
    </Stack>
  );
};

// The AI controls: whether AI clients may ask at all, per kind of client, and
// how many requests per UTC day the site allows. The privacy levels below
// then decide how much an allowed request is told.
// The AI control settings by name, for the invalid-setting warning (K3).
const AI_SETTING_NAMES = {
  aiEnabled: 'AI assistants may use Lessonlock',
  aiRovoEnabled: 'The Lessonlock agent in Rovo (before the AI access table)',
  aiMcpEnabled: 'External AI clients (before the AI access table)',
  aiDailyCap: 'Daily AI limit',
  aiAccess: 'AI access table (its first version)',
  aiAccessLevels: 'AI access table',
};

// The AI access table (decision P): one row per kind of AI client, one column
// per privacy level; each cell is what a project at that level gets by
// default. The rows inside the organisation and on the user's machine answer
// only requests signed by a registered local AI gateway (decision Q); null
// means "same as external AI clients". The server offers only the combinations allowed at
// each level and checks them again. Projects adjust it in the table below.
const ACCESS_ROWS = [
  { row: 'rovo', label: 'Lessonlock agent in Rovo', short: 'Rovo agent', basis: "Atlassian's AI, inside Atlassian. Off everywhere switches it off." },
  { row: 'external', label: 'External AI clients', short: 'External AI clients', basis: 'ChatGPT, Claude, OpenRouter, Hugging Face and the like — and every request without a valid signature of a registered gateway, whatever route it declares.' },
  {
    row: 'internal',
    label: 'Models inside your organisation',
    short: 'Inside your organisation',
    basis: 'Only requests signed by a local AI gateway registered below as inside your organisation. A route the client declares counts for nothing.',
  },
  {
    row: 'local',
    label: "Models on the user's machine",
    short: "On the user's machine",
    basis: 'Only requests signed by a local AI gateway registered below as on the user\'s machine. A declared route alone is the client\'s word: in a test run a model on the user\'s machine declared OpenRouter on its own.',
  },
];
const ACCESS_LEVELS = ['OPEN', 'FILTERED', 'SEALED'];
const VARIANT_LABELS = { OFF: 'Off', CODE: 'Code only', NAMES: 'Code + names', TEXT: 'Code + text', ALL: 'Code + names + text' };
const FOLLOW = 'FOLLOW';

const AiAccess = ({ admin, act, busy }) => {
  const levels = admin.aiAccessLevels;
  if (!levels) return null;
  const set = (payload, done) => act('setAiAccess', payload, done);
  return (
    <Stack space="space.100">
      <Heading as="h3">AI access</Heading>
      <Text>
        What each kind of AI client gets from a project at each privacy level, by default: Off; Code only (whether the
        transition is allowed, the reason code and counts); + names (the names of lessons, checks and components: the full
        status); + text (the incident text, to draft lessons a person confirms). A project can be adjusted within its
        level in the project table below. At SEALED the Rovo agent and external clients get the code at most, a model
        inside the organisation also the names, and only a model on the user&apos;s machine the incident text.
        When an answer draws on several projects, the client gets what every one of them allows. Every request is in the
        audit log with what it got and from where.
      </Text>
      {(admin.aiProblems?.includes('aiAccessLevels') || admin.aiProblems?.includes('aiAccess')) && (
        <ButtonGroup>
          <Button appearance="warning" isDisabled={Boolean(busy)} onClick={() => set({ reset: true }, 'The AI access table is back to its defaults.')}>
            Reset the AI access table to its defaults
          </Button>
        </ButtonGroup>
      )}
      <DynamicTable
        head={{
          cells: [
            { key: 'client', content: 'AI client' },
            ...ACCESS_LEVELS.map((level) => ({ key: level, content: level })),
          ],
        }}
        rows={ACCESS_ROWS.map(({ row, label, basis }) => {
          const own = levels[row];
          const cells = own ?? levels.external;
          const follows = own === null && row !== 'rovo' && row !== 'external';
          return {
            key: row,
            cells: [
              {
                key: 'client',
                content: (
                  <Stack space="space.050">
                    <Strong>{label}</Strong>
                    <Text>{basis}</Text>
                    {follows && <Em>Same as external AI clients.</Em>}
                    {(row === 'internal' || row === 'local') && (
                      <Inline>
                        {follows
                          ? <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => set({ row, ownLevels: true }, `${label} now have their own levels, starting from the external clients' ones.`)}>Set its own levels</Button>
                          : <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => set({ row, sameAsExternal: true }, `${label} now get the same as external AI clients.`)}>Same as external AI clients</Button>}
                      </Inline>
                    )}
                  </Stack>
                ),
              },
              ...ACCESS_LEVELS.map((level) => {
                const options = (admin.aiAccessAllowed?.[row]?.[level] ?? []).map((variant) => ({ value: variant, label: VARIANT_LABELS[variant] }));
                return {
                  key: level,
                  content: (
                    <Select
                      inputId={`access-${row}-${level}`}
                      options={options}
                      value={options.find((option) => option.value === cells[level])}
                      isDisabled={Boolean(busy) || follows}
                      onChange={(option) => set({ row, level, variant: option.value }, `${label} at ${level}: ${option.label}.`)}
                    />
                  ),
                };
              }),
            ],
          };
        })}
      />
    </Stack>
  );
};

// A project's AI access within its level (decision P): one select per kind of
// client, "Follows <LEVEL>: …" while the level table decides. A level change
// resets the adjustments.
const ProjectAiAccess = ({ project, act, busy }) => {
  const access = project.aiAccess;
  if (!access) return null;
  const level = project.privacyLevel;
  return (
    <Stack space="space.050">
      {access.invalid && (
        <SectionMessage appearance="error">
          <Text>The stored AI access of {project.key} is not valid, so AI requests about it are refused. Set it back to the level&apos;s defaults.</Text>
        </SectionMessage>
      )}
      {ACCESS_ROWS.map(({ row, short }) => {
        const client = access.clients[row];
        const options = [
          { value: FOLLOW, label: `Follows ${level}: ${VARIANT_LABELS[client.level] ?? client.level}` },
          ...client.allowed.map((variant) => ({ value: variant, label: VARIANT_LABELS[variant] })),
        ];
        const id = `project-access-${project.id}-${row}`;
        return (
          <Box key={row}>
            <Label labelFor={id}>{short}</Label>
            <Select
              inputId={id}
              options={options}
              value={options.find((option) => option.value === (client.adjusted ?? FOLLOW))}
              isDisabled={Boolean(busy) || access.invalid}
              onChange={(option) => act('setProjectAiAccess', { projectId: project.id, row, variant: option.value },
                `${project.key}, ${short}: ${option.label}.`)}
            />
          </Box>
        );
      })}
      {(access.adjusted || access.invalid) && (
        <Inline>
          <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => act('setProjectAiAccess', { projectId: project.id, reset: true }, `${project.key} follows the ${level} defaults again.`)}>
            Back to the level&apos;s defaults
          </Button>
        </Inline>
      )}
    </Stack>
  );
};

// Local AI gateways (decision Q): the gateways whose signed requests count as
// a model on the user's machine or inside the organisation. The admin pastes
// the public key a gateway printed; nothing here is secret.
const GATEWAY_KINDS = [
  { value: 'local', label: "On the user's machine" },
  { value: 'internal', label: 'Inside your organisation' },
];

const Gateways = ({ admin, act, busy }) => {
  const [name, setName] = useState('');
  const [kind, setKind] = useState(GATEWAY_KINDS[0]);
  const [publicKey, setPublicKey] = useState('');
  const [added, setAdded] = useState(null);
  const gateways = admin.gateways ?? [];
  const add = async () => {
    setAdded(null);
    const result = await act('addGateway', { name, kind: kind.value, publicKey }, (done) => `Gateway "${done.gateway.name}" added.`);
    if (result?.ok) {
      setAdded({ name: result.gateway.name, config: result.config });
      setName('');
      setPublicKey('');
    }
  };
  return (
    <Stack space="space.100">
      <Heading as="h3">Local AI gateways</Heading>
      <Text>
        An MCP client may say that its model runs on the user&apos;s machine or inside your organisation, but Lessonlock
        cannot check that. A local AI gateway can: it runs where you put it, between the user&apos;s MCP client and
        Atlassian, and signs each request with a private key that never leaves it. Register the gateway&apos;s public key
        here. Only a request with a valid signature gets the AI access of the gateway&apos;s kind in the table above; any
        other request counts as an external AI client, whatever route it declares. A signature covers one tool, one work
        item and one declaration, for five minutes, once.
      </Text>
      <Inline space="space.100" alignBlock="end">
        <Box>
          <Label labelFor="gateway-name">Name</Label>
          <Textfield id="gateway-name" value={name} onChange={(event) => setName(event.target.value)} />
        </Box>
        <Box>
          <Label labelFor="gateway-kind">Where it runs</Label>
          <Select inputId="gateway-kind" options={GATEWAY_KINDS} value={kind} onChange={(option) => setKind(option)} />
        </Box>
        <Box>
          <Label labelFor="gateway-public-key">Public key</Label>
          <Textfield id="gateway-public-key" value={publicKey} onChange={(event) => setPublicKey(event.target.value)} />
        </Box>
        <LoadingButton isLoading={busy === 'addGateway'} isDisabled={Boolean(busy) || !name.trim() || !publicKey.trim()} onClick={add}>
          Add gateway
        </LoadingButton>
      </Inline>
      {added && (
        <SectionMessage appearance="success" title={`Add the ID of "${added.name}" to the gateway's gateway.json`}>
          <Stack space="space.100">
            {/* The box is the whole gateway.json (README, gateway step 3). It names the key file by a placeholder:
                Lessonlock never sees the private key. */}
            <Text>
              This is the whole file. Save it as gateway.json next to the private key file that keygen wrote, and change
              privateKeyFile if that file has another name (the key itself never goes in this file). Replace the model
              with the name of the model the gateway serves; the route was set from where you said it runs.
            </Text>
            <CodeBlock language="json" text={added.config} />
            <ButtonGroup>
              <Button onClick={() => setAdded(null)}>Done</Button>
            </ButtonGroup>
          </Stack>
        </SectionMessage>
      )}
      <DynamicTable
        head={{
          cells: [
            { key: 'name', content: 'Gateway' },
            { key: 'kind', content: 'Where it runs' },
            { key: 'keys', content: 'ID and public key' },
            { key: 'created', content: 'Added' },
            { key: 'used', content: 'Last signed request' },
            { key: 'action', content: '' },
          ],
        }}
        rows={gateways.map((gateway) => ({
          key: gateway.gatewayId,
          cells: [
            { key: 'name', content: gateway.name },
            { key: 'kind', content: GATEWAY_KINDS.find((option) => option.value === gateway.kind)?.label ?? gateway.kind },
            {
              key: 'keys',
              content: (
                <Stack space="space.050">
                  <Text>{gateway.gatewayId}</Text>
                  <Text>{gateway.publicKey}</Text>
                </Stack>
              ),
            },
            { key: 'created', content: formatTime(gateway.createdAt) },
            { key: 'used', content: gateway.lastUsedAt ? formatTime(gateway.lastUsedAt) : 'Never' },
            {
              key: 'action',
              content: gateway.revokedAt
                ? <Lozenge>Revoked {formatTime(gateway.revokedAt)}</Lozenge>
                : (
                  <Button
                    appearance="subtle"
                    isDisabled={Boolean(busy)}
                    onClick={() => act('revokeGateway', { gatewayId: gateway.gatewayId }, `Gateway "${gateway.name}" revoked: its signatures no longer count.`)}
                  >
                    Revoke
                  </Button>
                ),
            },
          ],
        }))}
        emptyView="No gateways yet: every MCP request counts as an external AI client."
      />
    </Stack>
  );
};

const AiControls = ({ admin, act, busy }) => {
  const { settings } = admin;
  const [cap, setCap] = useState(String(settings.aiDailyCap ?? 0));
  const master = settings.aiEnabled !== false;
  return (
    <Stack space="space.100">
      <Heading as="h3">AI controls</Heading>
      <Text>
        Whether AI assistants may ask Lessonlock anything at all. Switched off, every request of the agent in Rovo or of an
        external AI client is refused before Lessonlock reads any work item, with a note that the administrator disabled
        it; each refusal is in the audit log. Which client gets what is set in the AI access table below. The panel, the
        rules and the workflow gate never use AI and keep working.
      </Text>
      {admin.aiProblems?.length > 0 && (
        <SectionMessage appearance="error" title="AI requests are refused: a stored AI setting is not valid">
          <Text>
            {admin.aiProblems.map((key) => AI_SETTING_NAMES[key] ?? key).join(', ')}: the stored value could not be read or
            is not a valid value, so Lessonlock refuses every AI request rather than guess (each refusal is in the audit
            log). Set it again below; the page shows the default until you do.
          </Text>
        </SectionMessage>
      )}
      <Inline space="space.100" alignBlock="center">
        <Toggle
          id="ai-enabled"
          isChecked={master}
          isDisabled={Boolean(busy)}
          onChange={() => act('setAiControl', { setting: 'aiEnabled', value: !master }, master ? 'AI assistants are switched off.' : 'AI assistants are allowed.')}
        />
        <Label labelFor="ai-enabled">AI assistants may use Lessonlock</Label>
      </Inline>
      <Label labelFor="ai-daily-cap">AI requests per day for this site (0 = no limit; the day starts at 00:00 UTC)</Label>
      <Inline space="space.100" alignBlock="center">
        <Textfield id="ai-daily-cap" value={cap} onChange={(event) => setCap(event.target.value)} />
        <LoadingButton
          isLoading={busy === 'setAiControl'}
          isDisabled={Boolean(busy)}
          onClick={() => act('setAiControl', { setting: 'aiDailyCap', value: cap }, (result) =>
            (result.value ? `At most ${result.value} AI requests per day from now on.` : 'No daily limit for AI requests.'))}
        >
          Save limit
        </LoadingButton>
      </Inline>
      <Text>
        AI requests today: {admin.aiToday}
        {settings.aiDailyCap > 0 ? ` of ${settings.aiDailyCap}` : ''}. Above the limit, requests are refused until the next day.
      </Text>
    </Stack>
  );
};

// Drafting with Atlassian-hosted Claude through the Forge LLM API
// (core/forgellm.js): off by default, billed to the app developer, its own
// daily cap of calls. The settings are checked again on the server.
const FORGE_LLM_SETTING_NAMES = { forgeLlmEnabled: 'Draft lessons with Atlassian-hosted Claude', forgeLlmDailyCap: 'Forge LLM calls per day' };

const ForgeLlm = ({ admin, act, busy }) => {
  const forgeLlm = admin.forgeLlm ?? {};
  const [cap, setCap] = useState(String(forgeLlm.dailyCap ?? 20));
  const enabled = forgeLlm.enabled === true;
  return (
    <Stack space="space.100">
      <Heading as="h3">Draft lessons with Atlassian-hosted Claude (Forge LLM)</Heading>
      <Text>
        Off by default. On, the panel of an incident in an OPEN or FILTERED project gets a button, Draft with Forge LLM: Lessonlock
        sends the incident&apos;s summary, description and comments (secrets replaced) to Claude ({forgeLlm.model}) hosted by
        Atlassian through the Forge LLM API, and stores what it drafts as proposals that a person confirms. The text stays on
        Atlassian&apos;s platform; SEALED projects never send it. Each call is billed to the developer of this app, not to your
        organisation, so every call counts against the daily limit below and the daily AI limit above, and each call and
        each refusal is in the audit log with the tokens it used.
      </Text>
      {forgeLlm.problems?.length > 0 && (
        <SectionMessage appearance="error" title="Forge LLM calls are refused: a stored setting is not valid">
          <Text>
            {forgeLlm.problems.map((key) => FORGE_LLM_SETTING_NAMES[key] ?? key).join(', ')}: the stored value could not be read
            or is not valid, so every call is refused. Set it again below.
          </Text>
        </SectionMessage>
      )}
      <Inline space="space.100" alignBlock="center">
        <Toggle
          id="forge-llm-enabled"
          isChecked={enabled}
          isDisabled={Boolean(busy)}
          onChange={() => act('setForgeLlm', { setting: 'forgeLlmEnabled', value: !enabled }, enabled ? 'Drafting with Forge LLM is switched off.' : 'Drafting with Forge LLM is switched on. Each call is billed to the app developer.')}
        />
        <Label labelFor="forge-llm-enabled">Draft lessons with Atlassian-hosted Claude (Forge LLM)</Label>
      </Inline>
      <Label labelFor="forge-llm-cap">Forge LLM calls per day for this site (0 = no limit; the day starts at 00:00 UTC)</Label>
      <Inline space="space.100" alignBlock="center">
        <Textfield id="forge-llm-cap" value={cap} onChange={(event) => setCap(event.target.value)} />
        <LoadingButton
          isLoading={busy === 'setForgeLlm'}
          isDisabled={Boolean(busy)}
          onClick={() => act('setForgeLlm', { setting: 'forgeLlmDailyCap', value: cap }, (result) =>
            (result.value ? `At most ${result.value} Forge LLM calls per day from now on.` : 'No daily limit for Forge LLM calls.'))}
        >
          Save limit
        </LoadingButton>
      </Inline>
      <Text>
        Forge LLM calls today: {forgeLlm.today ?? 0}
        {forgeLlm.dailyCap > 0 ? ` of ${forgeLlm.dailyCap}` : ''}. Each answer is at most {forgeLlm.maxOutputTokens} tokens;
        Atlassian lists ${forgeLlm.listPrice?.input} per 1M input and ${forgeLlm.listPrice?.output} per 1M output tokens for this
        model. Only if the platform says that model is not available does Lessonlock make one call with {forgeLlm.fallbackModel}
        instead, at ${forgeLlm.fallbackListPrice?.input} per 1M input and ${forgeLlm.fallbackListPrice?.output} per 1M output
        tokens. A price for either model in the table below replaces its list price in the estimate on the AI usage tab.
      </Text>
    </Stack>
  );
};

// Prices for the cost estimate on the AI usage tab: USD per 1M tokens per
// model, as the AI clients declare the model. None at first; Lessonlock ships
// no prices of its own.
const AiPrices = ({ admin, act, busy }) => {
  const prices = Object.values(admin.settings.aiPrices ?? {});
  const [model, setModel] = useState('');
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [budget, setBudget] = useState(String(admin.settings.aiMonthlyBudget ?? 0));
  return (
    <Stack space="space.100">
      <Heading as="h3">AI cost estimate</Heading>
      <Text>
        Prices for the estimate on the AI usage tab, in US dollars per 1 million tokens, for the models external AI
        clients declare (the name as the client sends it). A request whose model is not declared or not listed is
        priced at the highest price in the table, so the estimate errs high. The Rovo agent is not priced here: Atlassian
        charges Rovo credits to the organisation.
      </Text>
      <DynamicTable
        head={{ cells: [{ key: 'model', content: 'Model' }, { key: 'input', content: 'Input $/1M' }, { key: 'output', content: 'Output $/1M' }, { key: 'remove', content: '' }] }}
        rows={prices.map((price) => ({
          key: price.model,
          cells: [
            { key: 'model', content: price.model },
            { key: 'input', content: String(price.input) },
            { key: 'output', content: String(price.output) },
            {
              key: 'remove',
              content: (
                <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => act('removeAiPrice', { model: price.model }, `The price of ${price.model} is removed.`)}>
                  Remove
                </Button>
              ),
            },
          ],
        }))}
        emptyView="No prices yet: requests are counted, not priced."
      />
      <Inline space="space.100" alignBlock="end" shouldWrap>
        <Stack space="space.050">
          <Label labelFor="ai-price-model">Model</Label>
          <Textfield id="ai-price-model" value={model} onChange={(event) => setModel(event.target.value)} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="ai-price-input">Input $/1M</Label>
          <Textfield id="ai-price-input" value={input} onChange={(event) => setInput(event.target.value)} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="ai-price-output">Output $/1M</Label>
          <Textfield id="ai-price-output" value={output} onChange={(event) => setOutput(event.target.value)} />
        </Stack>
        <LoadingButton
          isLoading={busy === 'setAiPrice'}
          isDisabled={Boolean(busy)}
          onClick={async () => {
            const result = await act('setAiPrice', { model, input, output }, (saved) => `The price of ${saved.model} is saved.`);
            if (result?.ok) {
              setModel('');
              setInput('');
              setOutput('');
            }
          }}
        >
          Save price
        </LoadingButton>
      </Inline>
      <Label labelFor="ai-monthly-budget">Monthly budget in US dollars, for a warning on the AI usage tab from 80 % (0 = none)</Label>
      <Inline space="space.100" alignBlock="center">
        <Textfield id="ai-monthly-budget" value={budget} onChange={(event) => setBudget(event.target.value)} />
        <LoadingButton
          isLoading={busy === 'setAiBudget'}
          isDisabled={Boolean(busy)}
          onClick={() => act('setAiBudget', { value: budget }, (result) => (result.value ? `Monthly budget: $${result.value}.` : 'No monthly budget.'))}
        >
          Save budget
        </LoadingButton>
      </Inline>
      <Text>The budget only warns. To refuse requests, use the daily limit above.</Text>
    </Stack>
  );
};

// What counts as an incident (TD-LL-012): the admin's work item types and
// labels, or the default words. The preview applies the rule being edited to
// the sample work items, so the admin sees which would stop counting.
// Where lessons apply (decision S2, core/scope.js).
const SCOPE_OPTIONS = [
  { value: 'site', label: 'Across the site (default)' },
  { value: 'project', label: 'Only in the project of the incident they came from' },
];

// Who may approve and send back (decision S3, core/approver.js).
const Approvers = ({ admin, act, busy }) => {
  const { approver } = admin;
  const current = approver.options.find((option) => option.value === (approver.permission ?? 'EDIT_ISSUES'));
  return (
    <Stack space="space.100">
      <Heading as="h3">Who may approve and send back</Heading>
      <Text>
        By default anyone who may edit a work item may approve it or send it back from review. Choose a Jira permission
        instead and only people who hold it on the work item may, whether or not they may edit it: a release manager who may
        resolve or close issues, for example. Jira&apos;s permission scheme of each project decides who holds it. The same
        rule decides who may revoke an approval. The assignee still does not approve their own work item or revoke its
        approval, unless self-approval is allowed above. Attesting checks and proposing or deciding lessons still need
        Edit issues.
      </Text>
      {approver.invalid && (
        <SectionMessage appearance="warning">
          <Text>The stored choice could not be read, so only {approver.rule} may approve until you choose again.</Text>
        </SectionMessage>
      )}
      <Box>
        <Label labelFor="approver-permission">Who may approve and send back</Label>
        <Select
          inputId="approver-permission"
          options={approver.options}
          value={current}
          isDisabled={Boolean(busy)}
          onChange={(option) => act('setApproverPermission', { permission: option.value }, (result) => `Now ${result.rule} may approve and send back.`)}
        />
      </Box>
    </Stack>
  );
};

const IncidentMarkers = ({ admin, act, busy }) => {
  const config = admin.incidentMarkers;
  const [types, setTypes] = useState(config?.markers?.types ?? []);
  const [labels, setLabels] = useState((config?.markers?.labels ?? []).join(', '));
  if (!config) return null;
  const options = [...new Set([...(config.issueTypes ?? []), ...types])].map((name) => ({ label: name, value: name }));
  const draft = parseIncidentMarkers({ types, labels });
  const samples = admin.samples ?? [];
  const leaving = draft.ok ? samples.filter((sample) => sample.incident && !isIncident(sample, draft.markers)) : [];
  return (
    <Stack space="space.100">
      <Heading as="h3">What counts as an incident</Heading>
      <Text>
        On an incident the Lessonlock panel leads with Propose lessons, offers Link an existing lesson and, once the
        incident is closed with no lesson from it, asks the three postmortem questions; on any other work item it shows
        lessons proposed for its components as a hint. The Confluence dialog and the incident-text tools for AI clients say
        whether a work item is one. Nothing else depends on it: not the gate, not the checks, not the AI access settings.
      </Text>
      <Text>Now: {config.rule}.</Text>
      {config.invalid && (
        <SectionMessage appearance="warning">
          <Text>The stored setting could not be read, so the default applies. Save your choice again or go back to the default.</Text>
        </SectionMessage>
      )}
      <Label labelFor="incident-types">Work item types</Label>
      <Select
        inputId="incident-types"
        isMulti
        options={options}
        value={types.map((name) => ({ label: name, value: name }))}
        isDisabled={Boolean(busy)}
        onChange={(chosen) => setTypes((chosen ?? []).map((option) => option.value))}
      />
      <Label labelFor="incident-labels">Labels, separated by commas</Label>
      <Textfield id="incident-labels" value={labels} onChange={(event) => setLabels(event.target.value)} />
      <Text>
        With your own types and labels the default words no longer count: a work item is an incident only if its type or
        one of its labels is listed (in any case).
      </Text>
      {samples.length > 0 && (
        <Text>
          The sample incident carries the labels incident and postmortem; list one of them to keep it counted.
          {leaving.length > 0 ? ` Saving this, ${leaving.map((sample) => sample.key).join(', ')} would no longer count as an incident.` : ''}
        </Text>
      )}
      {!draft.ok && (types.length > 0 || labels.trim()) && <Text>{draft.message}</Text>}
      <ButtonGroup>
        <LoadingButton
          isLoading={busy === 'setIncidentMarkers'}
          isDisabled={Boolean(busy) || !draft.ok}
          onClick={() => act('setIncidentMarkers', { types, labels }, (result) => `An incident is now: ${result.rule}.`)}
        >
          Save
        </LoadingButton>
        {config.markers && (
          <Button
            appearance="subtle"
            isDisabled={Boolean(busy)}
            onClick={() => act('setIncidentMarkers', { reset: true }, 'Incidents are recognised by the default words again.').then(() => { setTypes([]); setLabels(''); })}
          >
            Back to the default
          </Button>
        )}
      </ButtonGroup>
    </Stack>
  );
};

const Settings = ({ admin, act, busy }) => {
  const { settings, projects } = admin;
  return (
    <Stack space="space.400">
      <Stack space="space.100">
        <Heading as="h3">Self-confirmation and self-approval</Heading>
        <Inline space="space.100" alignBlock="center">
          <Toggle
            id="self-approval"
            isChecked={settings.allowSelfApproval}
            isDisabled={Boolean(busy)}
            onChange={() => act('setSelfApproval', { value: !settings.allowSelfApproval }, settings.allowSelfApproval ? 'Self-confirmation and self-approval are no longer allowed.' : 'Self-confirmation and self-approval are allowed.')}
          />
          <Label labelFor="self-approval">Allow one person to confirm their own proposals and approve their own work items (single-user sites)</Label>
        </Inline>
        <Text>Needed on single-user trial sites. Every self-confirmation and self-approval is marked in the audit log, and a self-approval in the approval too.</Text>
      </Stack>
      <Stack space="space.100">
        <Heading as="h3">Overrides by project admins</Heading>
        <Inline space="space.100" alignBlock="center">
          <Toggle
            id="project-admin-override"
            isChecked={settings.allowProjectAdminOverride}
            isDisabled={Boolean(busy)}
            onChange={() => act('setProjectAdminOverride', { value: !settings.allowProjectAdminOverride }, settings.allowProjectAdminOverride ? 'Project admins can no longer override a block.' : 'Project admins can override a block, once, with a reason.')}
          />
          <Label labelFor="project-admin-override">Allow project admins to override a block</Label>
        </Inline>
        <Text>
          A person with Administer Projects on the work item&apos;s project lets it through its next transition despite the block,
          with a written reason: once, for 24 hours at most, and void as soon as a lesson is confirmed for one of its components.
          The override shows as OVERRIDDEN, is posted as their comment and kept in the audit log; the checks and the approval do
          not change, and a pull request stays blocked in Bitbucket. Off by default.
        </Text>
      </Stack>
      <Approvers admin={admin} act={act} busy={busy} />
      <Stack space="space.100">
        <Heading as="h3">Where lessons apply</Heading>
        <Text>
          Across the site (the default): a confirmed lesson applies to every work item with one of its components, in any
          project. Only in the incident&apos;s project: a lesson applies to work items of the project of the incident it came
          from, and of the projects of further incidents linked to it with Link an existing lesson; teams that share
          component names but not their lessons keep them apart this way. A lesson whose project is not known still applies
          everywhere. Approvals in other projects do not expire when such a lesson is confirmed, because it never applied
          there.
        </Text>
        <Box>
          <Label labelFor="lesson-scope">Lessons apply</Label>
          <Select
            inputId="lesson-scope"
            options={SCOPE_OPTIONS}
            value={SCOPE_OPTIONS.find((option) => option.value === settings.lessonScope)}
            isDisabled={Boolean(busy)}
            onChange={(option) => act('setLessonScope', { scope: option.value }, (result) => `${result.rule}.`)}
          />
        </Box>
      </Stack>
      <Stack space="space.100">
        <Heading as="h3">Sub-tasks</Heading>
        <Inline space="space.100" alignBlock="center">
          <Toggle
            id="gate-subtasks"
            isChecked={settings.gateSubtasks !== false}
            isDisabled={Boolean(busy)}
            onChange={() => act('setGateSubtasks', { value: settings.gateSubtasks === false }, settings.gateSubtasks === false ? 'The gate applies to sub-tasks again.' : 'The gate no longer applies to sub-tasks.')}
          />
          <Label labelFor="gate-subtasks">Apply the gate to sub-tasks</Label>
        </Inline>
        <Text>
          On by default: a sub-task with a component that has lessons needs its own checks and its own approval, like any work
          item. Off: no lesson applies to a sub-task (a work item type Jira marks as a sub-task), whatever its components; it
          passes with NO_LESSONS and its panel says why. Its parent and every other work item are checked as before, so with
          this off, put the components on the parent.
        </Text>
      </Stack>
      <Stack space="space.100">
        <Heading as="h3">Transitions that bypass the gate</Heading>
        <Inline space="space.100" alignBlock="center">
          <Toggle
            id="detect-bypasses"
            isChecked={settings.detectBypasses === true}
            isDisabled={Boolean(busy)}
            onChange={() => act('setDetectBypasses', { value: settings.detectBypasses !== true }, settings.detectBypasses === true ? 'The detector is off again: it only counts status changes now.' : 'The detector is on: a transition that closes a work item without the gate is recorded as Bypassed.')}
          />
          <Label labelFor="detect-bypasses">Detect transitions that bypass the gate</Label>
        </Inline>
        <Text>
          Off by default. Jira sends Lessonlock an event for every status change of a work item on this site, on or off;
          each one is a function invocation that counts against the app&apos;s Forge allowance. Off, the detector only counts
          them, so you can read what it would cost here and under Where the gate has been seen. On, for a status change
          into a done-category status (the transition that closes a work item) it reads the work item as the gate would,
          and when confirmed lessons apply to it and the gate did not run on that transition in that project within a
          minute, it records the transition as Bypassed: the workflow lacks the gate there. Other status changes are only
          counted. Nothing is blocked after the fact, and no account ID is stored.
        </Text>
        <DetectorLine detector={admin.detector} />
      </Stack>
      <IncidentMarkers admin={admin} act={act} busy={busy} />
      <AiControls admin={admin} act={act} busy={busy} />
      <ForgeLlm admin={admin} act={act} busy={busy} />
      <AiAccess admin={admin} act={act} busy={busy} />
      <Gateways admin={admin} act={act} busy={busy} />
      <AiPrices admin={admin} act={act} busy={busy} />
      <Stack space="space.100">
        <Heading as="h3">Privacy level per project</Heading>
        <Text>
          The level is a setting of this app, chosen here per project; it is not Jira&apos;s issue security level or data
          classification, and secrets are cut out at every level: a secret is replaced before an incident&apos;s text goes
          to any AI client, and one in a lesson or in attestation evidence blocks the save. The level decides what
          Lessonlock tells AI assistants about a project&apos;s work items, by the AI access table above. The Lessonlock agent in Rovo runs on Atlassian; external AI clients (ChatGPT, Claude and others connected
          through Atlassian&apos;s MCP endpoint) run outside it. A code-only answer says whether the transition is allowed,
          the reason code and how many checks are open, without lesson, check or component names. Within its level a
          project&apos;s AI access can be adjusted client by client; changing the level resets that to the new level&apos;s
          defaults. When a lesson from one project applies to a work item in another, the client gets what both allow. A
          project without a level of its own follows the default below.
        </Text>
        <Box>
          <Label labelFor="privacy-default">Projects without a level</Label>
          <Select
            inputId="privacy-default"
            options={LEVELS}
            value={LEVELS.find((level) => level.value === admin.defaultPrivacyLevel)}
            isDisabled={Boolean(busy)}
            onChange={(option) => act('setDefaultPrivacyLevel', { level: option.value }, `Projects without a level of their own are now ${option.value}.`)}
          />
        </Box>
        <SectionMessage appearance="information">
          <Text>
            Every AI request about a work item the person can see is in the audit log with what was sent. Lessonlock
            calls no external AI provider: it proposes lessons with rules; on a person&apos;s request an AI client can
            draft them where its AI access includes the incident text (by default the Rovo agent on OPEN and FILTERED
            projects, an external AI client on OPEN ones), and, only while Draft lessons with Atlassian-hosted Claude is
            switched on above, Atlassian&apos;s hosted Claude on OPEN and FILTERED projects. Each drafted lesson is
            marked as found in the postmortem, not found or not checked, and a person confirms every kind.
          </Text>
        </SectionMessage>
        <DynamicTable
          head={{
            cells: [
              { key: 'project', content: 'Project' },
              { key: 'type', content: 'Type' },
              { key: 'level', content: 'Privacy level' },
              { key: 'access', content: 'AI access' },
            ],
          }}
          rows={projects.map((project) => ({
            key: project.id,
            cells: [
              { key: 'project', content: `${project.name} (${project.key})` },
              { key: 'type', content: project.companyManaged ? 'Company-managed' : 'Team-managed' },
              {
                key: 'level',
                content: (
                  <Stack space="space.050">
                    <Select
                      inputId={`privacy-${project.id}`}
                      options={LEVELS}
                      value={LEVELS.find((level) => level.value === project.privacyLevel)}
                      isDisabled={Boolean(busy)}
                      onChange={(option) => act('setPrivacyLevel', { projectId: project.id, level: option.value }, `${project.key} is now ${option.value}.`)}
                    />
                    {project.privacyInherited && <Text>Follows the default</Text>}
                  </Stack>
                ),
              },
              { key: 'access', content: <ProjectAiAccess project={project} act={act} busy={busy} /> },
            ],
          }))}
          emptyView="No projects are visible to you."
        />
        {admin.moreProjects && <Text>Only the first 100 projects are listed.</Text>}
      </Stack>
    </Stack>
  );
};

// Installation link of the companion app (its production sharing link,
// created 2026-11-07; the same link is in the README).
const COMPANION_INSTALL_URL = 'https://developer.atlassian.com/console/install/847fcc4d-4fce-4ad5-89c2-9905daa8b004?signature=AYABeEVjdosv%2FTkMWavMsD6G%2BscAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBVA10t8NVJBITUshS%2F44IVQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDDdJ93kVH7Yw2aawqwIBEIA7dKsvtvS6Mr6HlfIVDUVqIrssPXvUMMO%2Bw4Jm4UyLth6gJdk1pjzcVUyDd6V63k8LlfJSfy%2FjBD43nHAAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgF4YzZetwdSOi%2BzDD%2B2a%2F5UAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMUx4qy%2FeNRgu0e%2F5hAgEQgDuC1eVXT5BtIAXhMMgVNaKRy7ARuNrD%2BbggViKeqxaHB6BIC8fubfo39vzMSv4nRJvQQnqTYfaqwfzD3wAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAd2OwO1ENGIrbxfTh%2BvIf0gAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzuauAeeij2SqUNWhYCARCAO9%2FauAhwRuUxQx3qVu6OZGIN0hQMpkUEFfoh0xHubwz9zayNUL9sX9pN0x9mJS9GtnNPmHIIPsKzZY4oAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJy6Ky3%2B4KQjLh2MaEOWo%2Bv%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJG6k3f8ec%2FFNnaHVn%2FqagsBX8Hs5H1JolYItHGm1acTa7QUg%2FP5nt4tbbWS1ojgIsVM8VkYCKRmImF5rePqveCUSM%3D&product=bitbucket';

// The Bitbucket tab: pairing with the companion app by its public key. Each
// companion installation shows its key and fingerprint on its own settings
// page; the admin adds the key here and compares the fingerprints.
const Companion = ({ busy, setBusy, setNotice }) => {
  const [state, setState] = useState(null);
  const [publicKey, setPublicKey] = useState('');
  const [label, setLabel] = useState('');

  const load = useCallback(async () => {
    setState(await invoke('getCompanion'));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (name, payload, success) => {
    setBusy(name);
    setNotice(null);
    try {
      const result = await invoke(name, payload);
      if (!result?.ok) setNotice({ appearance: 'error', text: result?.message ?? 'Something went wrong.' });
      else {
        setNotice({ appearance: 'success', text: typeof success === 'function' ? success(result) : success });
        setState(result);
      }
      return result;
    } finally {
      setBusy(null);
    }
  };

  if (!state) return <Spinner label="Loading the Bitbucket pairing" />;
  if (!state.ok) return <Notice notice={{ appearance: 'error', text: state.message }} />;
  const { companion } = state;
  const active = companion.keys.filter((key) => !key.revokedAt);
  return (
    <Stack space="space.300">
      <Text>
        Lessonlock for Bitbucket is a companion app for Bitbucket Cloud. Its merge check reports the Lessonlock reason code
        of every Jira work item a pull request names, and on a workspace where only the companion may merge it merges for
        you once every item is cleared. It learns only the reason code of a work item, never lesson, check or component
        names, at every privacy level; every request is in the audit log.
      </Text>
      <List type="ordered">
        <ListItem>
          <Text>
            <Strong>Install the companion</Strong> on your Bitbucket workspace
            {COMPANION_INSTALL_URL ? <> with its <Link href={COMPANION_INSTALL_URL}>installation link</Link></> : ' (the installation link is in the README section "With Bitbucket")'}.
          </Text>
        </ListItem>
        <ListItem>
          <Text><Strong>In Bitbucket:</Strong> Workspace settings → Forge apps → Lessonlock → paste the address below → Save address → Create key pair → copy the public key.</Text>
        </ListItem>
        <ListItem>
          <Text><Strong>Here:</Strong> paste the public key, name it after the workspace, Add. Check that both pages show the same fingerprint, then press Test connection in Bitbucket.</Text>
        </ListItem>
      </List>
      <Stack space="space.100">
        <Text><Strong>Address of this Jira site for the companion</Strong></Text>
        {companion.url ? <CodeBlock text={companion.url} /> : <Text>The address could not be read right now. Reload the page.</Text>}
      </Stack>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Heading as="h3">Paired companions</Heading>
          {active.length ? <Lozenge appearance="success">{active.length} active</Lozenge> : <Lozenge>Not paired</Lozenge>}
        </Inline>
        <Text>
          Each companion installation signs its requests with its own private key, which never leaves Bitbucket; Lessonlock
          keeps only the public key. A request signed by any other key is refused.
        </Text>
        <DynamicTable
          head={{
            cells: [
              { key: 'label', content: 'Name' },
              { key: 'fingerprint', content: 'Fingerprint' },
              { key: 'seen', content: 'Last request' },
              { key: 'action', content: '' },
            ],
          }}
          rows={companion.keys.map((key) => ({
            key: key.keyId,
            cells: [
              { key: 'label', content: key.label },
              { key: 'fingerprint', content: <Code>{key.fingerprint}</Code> },
              {
                key: 'seen',
                content: key.revokedAt
                  ? `Revoked ${formatTime(key.revokedAt)}`
                  : key.lastSeenAt
                    ? `${formatTime(key.lastSeenAt)}, ${[key.lastWorkspace, key.lastRepository].filter(Boolean).join('/') || 'the companion'}; ${key.requests} in all`
                    : 'None yet',
              },
              {
                key: 'action',
                content: key.revokedAt ? '' : (
                  <Button
                    appearance="subtle"
                    isDisabled={Boolean(busy)}
                    onClick={() => run('revokeCompanionKey', { keyId: key.keyId }, `The key of ${key.label} is revoked. That companion is refused until it is paired again.`)}
                  >
                    Revoke
                  </Button>
                ),
              },
            ],
          }))}
          emptyView="No companion is paired yet."
        />
        <Label labelFor="companion-public-key">Public key of the companion (43 characters, from its settings page in Bitbucket)</Label>
        <Textfield id="companion-public-key" value={publicKey} onChange={(event) => setPublicKey(event.target.value)} />
        <Label labelFor="companion-label">Name (the Bitbucket workspace)</Label>
        <Textfield id="companion-label" value={label} onChange={(event) => setLabel(event.target.value)} />
        <Inline space="space.100">
          <LoadingButton
            appearance="primary"
            isDisabled={Boolean(busy)}
            isLoading={busy === 'addCompanionKey'}
            onClick={async () => {
              const result = await run('addCompanionKey', { publicKey, label }, (added) =>
                `Added. Fingerprint ${added.fingerprint}: the companion's settings page shows the same one. Press Test connection there.`);
              if (result?.ok) {
                setPublicKey('');
                setLabel('');
              }
            }}
          >
            Add companion key
          </LoadingButton>
          <Button onClick={load} isDisabled={Boolean(busy)}>Refresh</Button>
        </Inline>
      </Stack>
    </Stack>
  );
};

const Who = ({ entry }) => {
  if (entry.by === 'app') return <Text>Lessonlock</Text>;
  if (entry.by === 'companion') return <Text>Lessonlock for Bitbucket</Text>;
  if (entry.by === 'former-user') return <Text>a former user</Text>;
  if (entry.by === 'unnamed') return <Text>not named by the client</Text>;
  return <User accountId={entry.actor} />;
};

// Export (A6): the audit log of a period as CSV, or every lesson as JSON. UI
// Kit offers no file download, so the result is shown as text to copy. No
// account IDs are in it; the export itself is an audit entry.
const EXPORT_KINDS = [
  { value: 'audit', label: 'Audit log as CSV' },
  { value: 'lessons', label: 'Lessons as JSON (states, components, checks, sources, knowledge versions)' },
];
const EXPORT_PERIODS = [7, 30, 90, 365].map((days) => ({ value: days, label: `Last ${days} days` }));

const Export = ({ onDone }) => {
  const [kind, setKind] = useState(EXPORT_KINDS[0]);
  const [period, setPeriod] = useState(EXPORT_PERIODS[1]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      setResult(await invoke('exportData', { kind: kind.value, days: period.value }));
      onDone();
    } finally {
      setBusy(false);
    }
  };

  const what = result?.kind === 'audit' ? `${result.rows} audit log entries from the last ${result.days} days` : `${result?.rows} lessons`;
  return (
    <Stack space="space.100">
      <Heading as="h4">Export</Heading>
      <Text>For an auditor or a migration. Copy the text below the button into a .csv or .json file. People appear as roles (a person, the app, an AI client), never as accounts; statements, excerpts and evidence are included. Each export is recorded in the audit log.</Text>
      <Inline space="space.100" alignBlock="end" shouldWrap>
        <Box>
          <Label labelFor="export-kind">What</Label>
          <Select inputId="export-kind" options={EXPORT_KINDS} value={kind} onChange={setKind} isDisabled={busy} />
        </Box>
        {kind.value === 'audit' && (
          <Box>
            <Label labelFor="export-period">Period</Label>
            <Select inputId="export-period" options={EXPORT_PERIODS} value={period} onChange={setPeriod} isDisabled={busy} />
          </Box>
        )}
        <LoadingButton appearance="primary" isLoading={busy} onClick={run}>Export</LoadingButton>
      </Inline>
      {result && !result.ok && <Notice notice={{ appearance: 'error', text: result.message }} />}
      {result?.ok && (
        <Stack space="space.100">
          <Notice
            notice={result.truncated
              ? { appearance: 'warning', text: `Cut at ${result.limit}: this shows the ${result.kind === 'audit' ? 'newest' : 'oldest'} ${what}. ${result.kind === 'audit' ? 'Choose a shorter period to export the rest in parts.' : 'Lessons after these are not in this export.'}` }
              : { appearance: 'success', text: `Exported ${what}, complete.` }}
          />
          <CodeBlock text={result.text} language={result.format === 'json' ? 'json' : 'text'} />
        </Stack>
      )}
    </Stack>
  );
};

const AuditLog = ({ token }) => {
  const [audit, setAudit] = useState(null);
  const load = useCallback(async () => {
    setAudit(null);
    setAudit(await invoke('getAudit'));
  }, []);
  // After an export: shows its entry without the spinner, which would unmount
  // the export and lose its text.
  const refresh = useCallback(async () => {
    setAudit(await invoke('getAudit'));
  }, []);
  useEffect(() => {
    load();
  }, [load, token]);

  if (!audit) return <Spinner label="Loading the audit log" />;
  if (!audit.ok) return <Notice notice={{ appearance: 'error', text: audit.message }} />;
  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center">
        <Text>The latest 50 entries. Lesson decisions, attestations, approvals, expiries, setting changes, AI client requests and Bitbucket companion requests are recorded; nothing is ever removed.</Text>
        <Button onClick={load}>Refresh</Button>
      </Inline>
      <DynamicTable
        head={{
          cells: [
            { key: 'at', content: 'When' },
            { key: 'who', content: 'Who' },
            { key: 'action', content: 'Action' },
            { key: 'item', content: 'Work item' },
            { key: 'detail', content: 'Details' },
          ],
        }}
        rows={audit.entries.map((entry) => ({
          key: String(entry.id),
          cells: [
            { key: 'at', content: formatTime(entry.at) },
            { key: 'who', content: <Who entry={entry} /> },
            { key: 'action', content: entry.label },
            { key: 'item', content: entry.issueKey ? <Text><Link href={`/browse/${entry.issueKey}`}>{entry.issueKey}</Link></Text> : entry.issueId ?? '' },
            { key: 'detail', content: entry.detail },
          ],
        }))}
        emptyView="Nothing has happened yet."
      />
      <Export onDone={refresh} />
    </Stack>
  );
};

// AI usage (A5): the AI client requests of the last 30 days, counted from the
// audit log by day, client, project, purpose and decision.
// Requests that got more than their baseline (decision P): a gateway's row of
// the AI access table more than an external client, a project's adjustments
// more than the level's defaults; 'host-local' in entries from N2. By kind.
const WIDENED_WORDS = {
  internal: 'Models inside your organisation, beyond external clients',
  local: "Models on the user's machine, beyond external clients",
  adjusted: "A project's adjustments, beyond the level's defaults",
  'host-local': "Model on the user's machine, drafting at SEALED (before the AI access table)",
  'n2-internal': 'Declared internal or local model, answered as the Rovo agent (before the AI access table)',
};
const CLIENT_WORDS = { rovo: 'Rovo agent', mcp: 'External AI client (MCP)', 'mcp-signed': 'AI client through a local gateway (MCP)', unknown: 'Unknown' };
const PURPOSE_WORDS = { status: 'Status of a work item', postmortem: 'Incident text for drafting', draft: 'Lessons drafted by an AI client' };
const DENIAL_WORDS = {
  PRIVACY_LEVEL: 'Privacy level of the project',
  NOT_ALLOWED: 'No permission to edit the work item',
  DISABLED: 'AI assistants switched off by an admin',
  CAP: 'Daily AI limit reached',
  SETTING_INVALID: 'An AI setting was not valid',
  PROJECT_OFF: 'Client switched off for the project',
  PROJECT_NO_TEXT: 'Incident text not granted in the project',
  PROJECT_SETTING_INVALID: "A project's AI access was not valid",
  SOURCE_UNKNOWN: 'A project of the answer could not be read',
};
const COUNT_HEAD = [
  { key: 'total', content: 'Requests' },
  { key: 'sent', content: 'Full status' },
  { key: 'minimized', content: 'Code and counts' },
  { key: 'denied', content: 'Denied' },
  { key: 'bytes', content: 'Characters sent' },
];
const countCells = (row) => [
  { key: 'total', content: String(row.total) },
  { key: 'sent', content: String(row.sent) },
  { key: 'minimized', content: String(row.minimized) },
  { key: 'denied', content: String(row.denied) },
  { key: 'bytes', content: row.bytes.toLocaleString() },
];
const money = (value) => (value === null || value === undefined ? '—' : `$${value < 0.01 && value > 0 ? value.toFixed(4) : value.toFixed(2)}`);
const BASIS_WORDS = { admin_price: 'price in the table', max_price: 'highest price (estimate from above)', unpriced: 'no prices yet' };

// The cost estimate of the current month (core/aicost.js): tokens from
// characters, a lower bound; cost from the admin's price table, with the part
// that rests on the highest price shown apart; refused requests counted apart
// and never priced.
const AiCost = ({ cost }) => {
  if (!cost) return null;
  const budget = cost.budget;
  return (
    <Stack space="space.100">
      <Heading as="h4">Estimated tokens and cost, {cost.month} (UTC)</Heading>
      <Text>
        AI clients through MCP: {cost.calls} requests, about {cost.tokensIn.toLocaleString()} tokens in and{' '}
        {cost.tokensOut.toLocaleString()} tokens out
        {cost.priced ? `, about ${money(cost.cost)}` : ''}.
        {cost.priced && cost.callsAtMax ? ` Of that, ${money(cost.costAtMax)} for ${cost.callsAtMax} requests is priced at the highest price in the table (model not declared or not listed).` : ''}
        {cost.refused ? ` Refused: ${cost.refused} more ${cost.refused === 1 ? 'request' : 'requests'}, counted apart and not priced.` : ''}
      </Text>
      <Em>
        Estimate, lower bound: the client&apos;s own prompts, tool definitions and reasoning are not seen. Tokens are counted
        as {cost.charsPerToken} characters each — in: what Lessonlock sent; out: the lessons and root cause a client handed
        back. A request Lessonlock refused (the daily limit, a switch or the project&apos;s AI access said no) adds no tokens
        and no cost: it got the refusal, no project data. {cost.priced ? 'Cost uses the prices on the Settings tab as they are now.' : 'Add model prices on the Settings tab to see a cost.'}
      </Em>
      {cost.truncated ? (
        <SectionMessage appearance="warning">
          <Text>
            This month is cut: only the latest {USAGE_ROW_LIMIT.toLocaleString()} AI requests were read, so the tokens and cost
            are a lower bound and the share of the budget may be higher than shown.
          </Text>
        </SectionMessage>
      ) : null}
      {budget && budget.level === 'unknown' ? (
        <SectionMessage appearance="warning">
          <Text>The cost could not be worked out, so the budget cannot be checked.</Text>
        </SectionMessage>
      ) : null}
      {budget && (budget.level === 'over' || budget.level === 'warn') ? (
        <SectionMessage appearance={budget.level === 'over' ? 'error' : 'warning'}>
          <Text>
            {budget.level === 'over' ? 'Over the monthly budget' : 'Close to the monthly budget'}: {money(cost.cost)} of {money(budget.budget)}{' '}
            ({Math.round(budget.share * 100)} %). Requests are not refused for it; the daily limit on the Settings tab does that.
          </Text>
        </SectionMessage>
      ) : null}
      <DynamicTable
        head={{
          cells: [
            { key: 'model', content: 'Model (declared)' },
            { key: 'calls', content: 'Requests' },
            { key: 'in', content: 'Tokens in' },
            { key: 'out', content: 'Tokens out' },
            { key: 'cost', content: 'Cost' },
            { key: 'basis', content: 'Price' },
          ],
        }}
        rows={cost.byModel.map((row) => ({
          key: row.model ?? '-',
          cells: [
            { key: 'model', content: row.label },
            { key: 'calls', content: String(row.calls) },
            { key: 'in', content: row.tokensIn.toLocaleString() },
            { key: 'out', content: row.tokensOut.toLocaleString() },
            { key: 'cost', content: money(row.cost) },
            { key: 'basis', content: BASIS_WORDS[row.costBasis] ?? row.costBasis },
          ],
        }))}
        emptyView="No requests from external AI clients this month."
      />
      {cost.latest.length ? (
        <DynamicTable
          caption="Latest requests, one row each"
          head={{
            cells: [
              { key: 'at', content: 'When' },
              { key: 'key', content: 'Work item' },
              { key: 'purpose', content: 'Purpose' },
              { key: 'model', content: 'Model (declared)' },
              { key: 'tokens', content: 'Tokens in / out' },
              { key: 'cost', content: 'Cost' },
              { key: 'basis', content: 'Price' },
            ],
          }}
          rows={cost.latest.map((call, index) => ({
            key: `${call.at}-${index}`,
            cells: [
              { key: 'at', content: formatTime(call.at) },
              { key: 'key', content: call.key ?? '—' },
              { key: 'purpose', content: PURPOSE_WORDS[call.purpose] ?? call.purpose },
              { key: 'model', content: call.label },
              { key: 'tokens', content: `${call.tokensIn.toLocaleString()} / ${call.tokensOut.toLocaleString()}` },
              { key: 'cost', content: money(call.cost) },
              { key: 'basis', content: BASIS_WORDS[call.costBasis] ?? call.costBasis },
            ],
          }))}
        />
      ) : null}
      <Text>
        Rovo agent: {cost.rovoCalls} requests this month. Atlassian charges Rovo credits for them to the organisation;
        see Atlassian Administration → Meters → Rovo credits.
      </Text>
    </Stack>
  );
};

// Forge LLM calls of the current month (core/forgellm.js): the tokens the
// model reported, priced at the list price or the admin's price for the model.
const PROVIDER_OUTCOME_WORDS = {
  OK: 'Answered',
  EMPTY: 'No lessons in the answer',
  MALFORMED: 'Answer not in the expected form',
  ERROR: 'Call failed',
  STORE_FAILED: 'Storing failed part way',
};
const PROVIDER_BASIS_WORDS = { admin_price: 'price in the table', list_price: "Atlassian's list price" };

const ProviderCost = ({ provider }) => {
  if (!provider) return null;
  return (
    <Stack space="space.100">
      <Heading as="h4">Forge LLM calls, {provider.month} (UTC)</Heading>
      <Text>
        Forge LLM calls: {provider.calls} ({provider.callsToday} today), {provider.tokensIn.toLocaleString()} tokens in and{' '}
        {provider.tokensOut.toLocaleString()} tokens out, estimated cost {money(provider.cost)} (billed to the app developer,
        at {PROVIDER_BASIS_WORDS[provider.price?.basis] ?? provider.price?.basis}: ${provider.price?.input} in, ${provider.price?.output} out
        per 1M tokens). {provider.created} {provider.created === 1 ? 'lesson' : 'lessons'} proposed from them.
        {provider.refused ? ` Refused: ${provider.refused}, not sent and not priced.` : ''}
      </Text>
      <Em>
        Tokens as the model reported them for each call ({provider.model}); a call that failed reports none. The bill itself is
        in the developer&apos;s Forge usage, not here.
        {provider.fallbackCalls > 0
          ? ` ${provider.fallbackCalls} call(s) used the fallback model because ${provider.model} was not available; each is priced at its own model: ${(provider.models ?? []).map((row) => `${row.model} ${row.calls} call(s), ${money(row.cost)} at $${row.price?.input} in, $${row.price?.output} out`).join('; ')}.`
          : ''}
      </Em>
      {provider.truncated ? (
        <SectionMessage appearance="warning">
          <Text>Only the latest calls of the month were read, so these numbers are a lower bound.</Text>
        </SectionMessage>
      ) : null}
      {provider.outcomes.length ? (
        <DynamicTable
          head={{ cells: [{ key: 'outcome', content: 'Outcome' }, { key: 'total', content: 'Calls' }] }}
          rows={provider.outcomes.map((row) => ({
            key: row.outcome,
            cells: [
              { key: 'outcome', content: PROVIDER_OUTCOME_WORDS[row.outcome] ?? row.outcome },
              { key: 'total', content: String(row.total) },
            ],
          }))}
        />
      ) : null}
    </Stack>
  );
};

const CountTable = ({ title, first, rows, label, empty }) => (
  <Stack space="space.100">
    <Heading as="h4">{title}</Heading>
    <DynamicTable
      head={{ cells: [{ key: 'name', content: first }, ...COUNT_HEAD] }}
      rows={rows.map((row) => ({ key: String(row.key), cells: [{ key: 'name', content: label(row.key) }, ...countCells(row)] }))}
      emptyView={empty}
    />
  </Stack>
);

const AiUsage = ({ token }) => {
  const [usage, setUsage] = useState(null);
  const load = useCallback(async () => {
    setUsage(null);
    setUsage(await invoke('getAiUsage'));
  }, []);
  useEffect(() => {
    load();
  }, [load, token]);

  if (!usage) return <Spinner label="Counting AI requests" />;
  if (!usage.ok) return <Notice notice={{ appearance: 'error', text: usage.message }} />;
  const { total, todayCount } = usage;
  const none = 'No AI client requests in these days.';
  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="center">
        <Text>
          Requests from the Lessonlock agent in Rovo and from external AI clients (MCP) {usageWindowText(usage)}, counted from
          the audit log. Days are UTC.
        </Text>
        <Button onClick={load}>Refresh</Button>
      </Inline>
      <Inline space="space.300" shouldWrap>
        <Text>
          <Strong>Today:</Strong> {todayCount.total} requests ({todayCount.sent} full, {todayCount.minimized} code and counts,{' '}
          {todayCount.denied} denied), {todayCount.bytes.toLocaleString()} characters sent.
        </Text>
        <Text>
          <Strong>Last {usage.days} days:</Strong> {total.total} requests ({total.sent} full, {total.minimized} code and counts,{' '}
          {total.denied} denied), {total.bytes.toLocaleString()} characters sent.
        </Text>
      </Inline>
      {usage.truncated ? (
        <SectionMessage appearance="warning">
          <Text>Only the latest requests were counted; older ones in these days were left out.</Text>
        </SectionMessage>
      ) : null}
      <AiCost cost={usage.cost} />
      <ProviderCost provider={usage.provider} />
      <CountTable title="By day" first="Day (UTC)" rows={usage.byDay} label={(key) => key} empty={none} />
      <CountTable title="By client" first="Client" rows={usage.byClient} label={(key) => CLIENT_WORDS[key] ?? key} empty={none} />
      <CountTable title="By project" first="Project" rows={usage.byProject} label={(key) => (key === 'unknown' ? 'Unknown' : key)} empty={none} />
      <CountTable title="By purpose" first="Purpose" rows={usage.byPurpose} label={(key) => PURPOSE_WORDS[key] ?? key} empty={none} />
      <Stack space="space.100">
        <Heading as="h4">Denied, by reason</Heading>
        <DynamicTable
          head={{ cells: [{ key: 'reason', content: 'Reason' }, { key: 'total', content: 'Requests' }] }}
          rows={usage.denials.map((row) => ({
            key: row.reason,
            cells: [
              { key: 'reason', content: DENIAL_WORDS[row.reason] ?? row.reason },
              { key: 'total', content: String(row.total) },
            ],
          }))}
          emptyView="Nothing was denied in these days."
        />
      </Stack>
      <Stack space="space.100">
        <Heading as="h4">More than the defaults, by the AI access settings</Heading>
        <DynamicTable
          head={{ cells: [{ key: 'kind', content: 'Policy' }, { key: 'total', content: 'Requests' }] }}
          rows={(usage.widened ?? []).map((row) => ({
            key: row.kind,
            cells: [
              { key: 'kind', content: WIDENED_WORDS[row.kind] ?? row.kind },
              { key: 'total', content: String(row.total) },
            ],
          }))}
          emptyView="No request was widened in these days."
        />
      </Stack>
    </Stack>
  );
};

// The lesson map: what the lessons of this site add up to, by component,
// counted from what Lessonlock stores. Each number names the date it counts
// from on this installation (the day its table was created here), an empty
// table is said to be empty, and what is not stored is named as not counted.
const formatDay = (isoDate) => (isoDate ? new Date(isoDate).toLocaleDateString() : 'unknown');

const Since = ({ at }) => (at ? <Em>since {formatDay(at)}</Em> : <Em>no table yet</Em>);

const LessonList = ({ rows, empty }) => (
  rows.length === 0 ? <Em>{empty}</Em> : (
    <DynamicTable
      head={{
        cells: [
          { key: 'lesson', content: 'Lesson' },
          { key: 'components', content: 'Components' },
          { key: 'confirmed', content: 'Confirmed' },
          { key: 'incidents', content: 'Incidents' },
          { key: 'attested', content: 'Last attestation' },
          { key: 'approved', content: 'Last approval covering it' },
        ],
      }}
      rows={rows.map((lesson) => ({
        key: lesson.id,
        cells: [
          { key: 'lesson', content: lesson.title },
          { key: 'components', content: lesson.components.join(', ') },
          { key: 'confirmed', content: formatDay(lesson.confirmedAt) },
          { key: 'incidents', content: String(lesson.incidents) },
          { key: 'attested', content: lesson.lastAttestedAt ? formatDay(lesson.lastAttestedAt) : 'never' },
          { key: 'approved', content: lesson.lastApprovedAt ? formatDay(lesson.lastApprovedAt) : 'never' },
        ],
      }))}
    />
  )
);

const LessonMap = ({ token }) => {
  const [map, setMap] = useState(null);
  const load = useCallback(async () => {
    setMap(null);
    setMap(await invoke('getLessonMap'));
  }, []);
  useEffect(() => {
    load();
  }, [load, token]);

  if (!map) return <Spinner label="Adding up the lessons" />;
  if (!map.ok) return <Notice notice={{ appearance: 'error', text: map.message }} />;
  const { since, components, approvals, overrides, totals } = map;
  const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="center">
        <Text>
          What the lessons of this site add up to, by component, counted from what Lessonlock stores here. Every number
          says since when it counts: the day this installation created the table it comes from. An empty table is shown as
          empty, never as zero.
        </Text>
        <Button onClick={load}>Refresh</Button>
      </Inline>
      <Text>
        <Strong>Lessons:</Strong>{' '}
        {totals.lessons === 0
          ? 'none yet'
          : `${totals.confirmed} confirmed, ${totals.retired} retired, ${totals.proposed} waiting for a person, on ${plural(totals.components, 'component')}`}{' '}
        (<Since at={since.lessons} />).{' '}
        <Strong>Approvals, as they stand now:</Strong>{' '}
        {approvals.total === 0
          ? 'none yet'
          : `${approvals.current} current, ${approvals.expired} expired because the team learned something, ${approvals.ended} superseded (a newer approval replaced it, whether or not it had expired by then) or revoked${map.unreadableApprovals ? `, ${map.unreadableApprovals} whose stamp could not be read` : ''}`}{' '}
        (<Since at={since.approvals} />
        {approvals.truncated ? `; the newest ${approvals.read} of ${approvals.total} read, older ones are not in these counts` : ''}).
      </Text>
      <Text>
        <Em>
          Expired means a lesson was confirmed for a component after the approval. An approval the gate blocks because a
          check was attested again or the scope changed is judged on the work item, not counted here: it stays current
          until someone approves again, and then counts as superseded.
        </Em>
      </Text>
      <SectionMessage appearance="information" title="Not counted: how often the gate refused a transition">
        <Text>
          The gate writes each outcome to the app&apos;s log and keeps no count of its refusals, so this page cannot say how
          many times lessons blocked a change. Where the gate has been seen (Get started) shows where it ran and how its
          last run ended, not how often it refused.
        </Text>
      </SectionMessage>
      <Stack space="space.100">
        <Heading as="h3">By component</Heading>
        <Text>
          Lessons and their knowledge version (<Since at={since.lessons} />); incidents behind the lessons: the distinct
          incidents the component&apos;s lessons were learned from or confirmed by (<Since at={since.sources} /> for further
          incidents), not every incident of the site, since an incident without a lesson is not seen; approvals whose stamp
          names the component, as they stand now (<Since at={since.approvals} />); expiry notices sent: one for each approval
          on the component that a lesson confirmed later left behind, counted as events, so an approval given again after
          its notice still counts here while it no longer counts as expired now (<Since at={since.notices} />); overrides granted
          while it had lessons (<Since at={since.overrides} />).
        </Text>
        {components.length === 0 ? <Em>No lesson names a component yet.</Em> : (
          <DynamicTable
            head={{
              cells: [
                { key: 'component', content: 'Component' },
                { key: 'lessons', content: 'Lessons (confirmed / retired / waiting)' },
                { key: 'version', content: 'Knowledge version' },
                { key: 'incidents', content: 'Incidents behind the lessons' },
                { key: 'approvals', content: 'Approvals now (current / expired / ended)' },
                { key: 'expiries', content: 'Expiry notices sent' },
                { key: 'overrides', content: 'Overrides' },
              ],
            }}
            rows={components.map((row) => ({
              key: row.component,
              cells: [
                { key: 'component', content: <Text><Strong>{row.component}</Strong></Text> },
                { key: 'lessons', content: `${row.confirmed} / ${row.retired} / ${row.proposed}` },
                { key: 'version', content: `v${row.version}` },
                { key: 'incidents', content: String(row.incidents) },
                { key: 'approvals', content: !since.approvals ? 'no data yet' : row.approvals.read === 0 ? 'none yet' : `${row.approvals.current} / ${row.approvals.expired} / ${row.approvals.ended}` },
                { key: 'expiries', content: !since.notices ? 'no data yet' : row.expiries === 0 ? 'none yet' : String(row.expiries) },
                { key: 'overrides', content: !since.overrides ? 'no data yet' : row.overrides === 0 ? 'none yet' : String(row.overrides) },
              ],
            }))}
          />
        )}
      </Stack>
      <Stack space="space.100">
        <Heading as="h3">Lessons not exercised for {map.staleDays} days</Heading>
        <Text>{staleDefinition(map.staleDays)}</Text>
        {!map.staleWindowOpensAt ? (
          <Em>No confirmed lesson yet, so nothing can be stale.</Em>
        ) : !map.staleEligible ? (
          <Text>
            <Em>
              No lesson can qualify before {formatDay(map.staleWindowOpensAt)}: the oldest confirmed lesson on this site is
              from {formatDay(new Date(Date.parse(map.staleWindowOpensAt) - map.staleDays * 86400000).toISOString())}, and the
              window is {map.staleDays} days. An empty list here is not a clean bill; it is a young site.
            </Em>
          </Text>
        ) : (
          <LessonList rows={map.stale} empty={`None: every lesson confirmed ${map.staleDays} days ago or earlier was attested or approved against within the window.`} />
        )}
        {approvals.truncated ? (
          <Text><Em>Approvals older than the newest {approvals.read} were not read, so a lesson covered only by one of those may appear here although it was approved against.</Em></Text>
        ) : null}
      </Stack>
      <Stack space="space.100">
        <Heading as="h3">Lessons confirmed by one incident only</Heading>
        <Text>
          Confirmed lessons that no further incident confirms (<Since at={since.sources} /> for further incidents, added with
          Link an existing lesson). One incident is where every lesson starts; a second one is evidence that it holds.
        </Text>
        <LessonList
          rows={map.singleSource}
          empty={totals.confirmed === 0 ? 'Nothing is counted: no lesson is confirmed yet.' : 'None: every confirmed lesson is confirmed by at least two incidents.'}
        />
      </Stack>
      <Stack space="space.100">
        <Heading as="h3">Overrides of a block</Heading>
        {since.overrides ? (
          <Text>
            <Since at={since.overrides} />: {plural(overrides.granted, 'override')} granted by project admins; {overrides.used} used by a
            transition, {overrides.revoked} revoked, {overrides.lapsed} lapsed or void unused, {overrides.standing} standing now.
            {overrides.granted === 0 ? ' No override has been granted on this site since the table exists.' : ''}
          </Text>
        ) : <Em>No table yet.</Em>}
      </Stack>
    </Stack>
  );
};

const App = () => {
  const [admin, setAdmin] = useState(null);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [tab, setTab] = useState(0);
  const [auditToken, setAuditToken] = useState(0);

  const load = useCallback(async () => {
    setAdmin(await invoke('getAdmin'));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Runs a resolver, shows its outcome and reloads the page data.
  const act = async (name, payload, success) => {
    setBusy(name);
    setNotice(null);
    try {
      const result = await invoke(name, payload);
      if (!result?.ok) setNotice({ appearance: 'error', text: result?.message ?? 'Something went wrong.' });
      else if (success) setNotice({ appearance: 'success', text: typeof success === 'function' ? success(result) : success });
      await load();
      return result;
    } finally {
      setBusy(null);
    }
  };

  if (!admin) return <Spinner label="Loading Lessonlock" />;
  if (!admin.ok) {
    return (
      <SectionMessage appearance="error" title="Lessonlock could not load">
        <Text>{admin.message}</Text>
      </SectionMessage>
    );
  }

  return (
    <Box padding="space.200">
      <Stack space="space.300">
        <Notice notice={notice} />
        <Tabs
          id="lessonlock-admin"
          selected={tab}
          onChange={(index) => {
            // The panels change what the checklist and the audit log show, so a tab switch reloads both.
            setTab(index);
            setAuditToken((count) => count + 1);
            load();
          }}
        >
          <TabList>
            <Tab>Get started</Tab>
            <Tab>Settings</Tab>
            <Tab>Bitbucket</Tab>
            <Tab>Audit log</Tab>
            <Tab>AI usage</Tab>
            <Tab>Lesson map</Tab>
          </TabList>
          <TabPanel>
            <Box paddingBlock="space.200">
              <GetStarted admin={admin} act={act} busy={busy} reload={load} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <Settings admin={admin} act={act} busy={busy} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <Companion busy={busy} setBusy={setBusy} setNotice={setNotice} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <AuditLog token={auditToken} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <AiUsage token={auditToken} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <LessonMap token={auditToken} />
            </Box>
          </TabPanel>
        </Tabs>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
