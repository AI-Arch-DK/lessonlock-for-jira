import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  ButtonGroup,
  Code,
  Em,
  Heading,
  Inline,
  Label,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Tag,
  Text,
  TextArea,
  Textfield,
  User,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

// Must match the rovo:agent module in manifest.yml.
const AGENT = { type: 'forge', agentKey: 'lessonlock-agent', agentName: 'Lessonlock' };

// The issue panel. It has two halves:
// - "Checks": what the confirmed lessons require of this work item, the
//   attestations, the approval and the gate decision (the same evaluation the
//   workflow validator enforces);
// - "Lessons from this work item": proposals extracted from an incident's
//   description, which a person edits and confirms before they become checks.
// Every button calls a resolver; the panel then reloads from the server, so it
// never shows a state the server has not confirmed.

const formatTime = (iso) => (iso ? new Date(iso).toLocaleString() : '');
const versionList = (versions) => Object.entries(versions ?? {}).map(([component, version]) => `${component} v${version}`).join(', ');

// The gate message starts with "Lessonlock: CODE. " for Jira's error dialog;
// the panel shows the code as a lozenge instead.
const plainMessage = (message) => String(message ?? '').replace(/^Lessonlock: [A-Z_]+\. /, '');

// How the panel names where a lesson came from.
const SOURCE_WORDS = Object.freeze({ manual: '(written by hand)', rovo: '(drafted by the Rovo agent)' });

const GATE_TITLES = {
  CLEARED: 'Ready: every check passes and the approval is current',
  NO_LESSONS: 'No lessons apply to this work item',
  CHECKS_OPEN: 'Blocked: checks are open',
  APPROVAL_MISSING: 'Blocked: waiting for approval',
  KNOWLEDGE_CHANGED: 'Blocked: the approval expired — the team learned something new',
  SCOPE_CHANGED: 'Blocked: the approval expired — the components changed',
  EVIDENCE_CHANGED: 'Blocked: the approval expired — evidence changed',
};

const EXPIRY_REASONS = {
  KNOWLEDGE_CHANGED: 'a new lesson was confirmed for a component of this work item',
  SCOPE_CHANGED: 'a component with lessons was added to this work item',
  EVIDENCE_CHANGED: 'a check was attested again after the approval',
};

const LESSON_STATES = {
  PROPOSED: { appearance: 'new', text: 'Proposed · not verified' },
  CONFIRMED: { appearance: 'success', text: 'Confirmed' },
  REJECTED: { appearance: 'removed', text: 'Rejected' },
  RETIRED: { appearance: 'default', text: 'Retired' },
};

// Why nothing applies. An incident whose own lessons are confirmed would
// otherwise read "no confirmed lesson names payments-db", which is not what
// happened: its lessons apply to other work items, never to their source.
const noLessonsNote = (item) => {
  const components = item.components.join(', ');
  if (!item.components.length) return 'Lessons apply through components, and this work item has none.';
  if (!item.ownLessons) return `No confirmed lesson names ${components}.`;
  const lessons = item.ownLessons === 1 ? 'The lesson learned from this work item applies' : `The ${item.ownLessons} lessons learned from this work item apply`;
  return `No other confirmed lesson names ${components}. ${lessons} to other work items on ${components}, not to the incident ${item.ownLessons === 1 ? 'it' : 'they'} came from.`;
};

const GateBanner = ({ item, evaluation }) => {
  const { gate } = evaluation;
  if (gate.code === 'NO_LESSONS') {
    return (
      <SectionMessage appearance="information" title={GATE_TITLES.NO_LESSONS}>
        <Text>{noLessonsNote(item)}</Text>
      </SectionMessage>
    );
  }
  return (
    <SectionMessage appearance={gate.pass ? 'success' : 'warning'} title={GATE_TITLES[gate.code] ?? gate.code}>
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={gate.pass ? 'success' : 'removed'}>{gate.code}</Lozenge>
          <Text>{plainMessage(gate.message)}</Text>
        </Inline>
      </Stack>
    </SectionMessage>
  );
};

const CheckRow = ({ check, busy, attesting, setAttesting, act }) => {
  const [evidence, setEvidence] = useState('');
  const open = attesting === check.id;
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance={check.passed ? 'success' : 'removed'}>{check.passed ? 'Done' : 'Open'}</Lozenge>
        <Text>{check.title}</Text>
      </Inline>
      {check.kind === 'ATTESTATION' && check.attestation && (
        <Inline space="space.100" alignBlock="center">
          <Text>Attested by</Text>
          {check.attestation.attestedBy ? <User accountId={check.attestation.attestedBy} /> : <Text>a former user</Text>}
          <Text>· {check.attestation.evidence}</Text>
          <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => act('withdraw', { checkId: check.id }, 'Attestation withdrawn.')}>
            Withdraw
          </Button>
        </Inline>
      )}
      {check.kind === 'ATTESTATION' && !check.attestation && !open && (
        <Inline>
          <Button isDisabled={Boolean(busy)} onClick={() => setAttesting(check.id)}>Attest…</Button>
        </Inline>
      )}
      {open && (
        <Stack space="space.050">
          <Label labelFor={`evidence-${check.id}`}>Evidence: a link or a short note that shows it is done</Label>
          <Textfield id={`evidence-${check.id}`} value={evidence} onChange={(event) => setEvidence(event.target.value)} />
          <ButtonGroup>
            <LoadingButton
              appearance="primary"
              isLoading={busy === `attest${check.id}`}
              onClick={async () => {
                const result = await act('attest', { checkId: check.id, evidence }, 'Check attested.');
                if (result?.ok) {
                  setAttesting(null);
                  setEvidence('');
                }
              }}
            >
              Attest
            </LoadingButton>
            <Button appearance="subtle" onClick={() => setAttesting(null)}>Cancel</Button>
          </ButtonGroup>
        </Stack>
      )}
      {check.kind === 'FIELD_RULE' && !check.passed && check.rule?.type === 'label' && (
        <Em>Add the label "{check.rule.label}" to this work item; the check reads it live.</Em>
      )}
      {check.kind === 'FIELD_RULE' && !check.passed && check.rule?.type === 'field' && (
        <Em>Fill in the field {check.rule.fieldId}; the check reads it live.</Em>
      )}
    </Stack>
  );
};

const ChecksSection = ({ evaluation, busy, act }) => {
  const [attesting, setAttesting] = useState(null);
  if (!evaluation.lessons.length) return null;
  return (
    <Stack space="space.200">
      <Heading as="h4">Checks</Heading>
      {evaluation.lessons.map((lesson) => (
        <Stack key={lesson.id} space="space.100">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Strong>{lesson.title}</Strong>
            {lesson.novelty && <Lozenge appearance="new">New since approval</Lozenge>}
          </Inline>
          <Text>
            Applies through {lesson.via.map((component) => `${component} v${evaluation.versions?.[component] ?? '?'}`).join(', ')}
          </Text>
          {lesson.checks.map((check) => (
            <CheckRow key={check.id} check={check} busy={busy} attesting={attesting} setAttesting={setAttesting} act={act} />
          ))}
        </Stack>
      ))}
    </Stack>
  );
};

const ApprovalSection = ({ item, evaluation, reviewer, settings, busy, act }) => {
  if (!evaluation.lessons.length) return null;
  const { clearance } = evaluation;
  const canApprove = evaluation.openChecks === 0 && clearance.status !== 'VALID';
  const blockedAsAssignee = item.viewerIsAssignee && !settings.allowSelfApproval;
  return (
    <Stack space="space.100">
      <Heading as="h4">Approval</Heading>
      {clearance.status === 'NONE' && <Text>Not approved yet.</Text>}
      {clearance.status !== 'NONE' && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text>Approved by</Text>
          {reviewer ? <User accountId={reviewer} /> : <Text>a former user</Text>}
          <Text>
            on {formatTime(clearance.approvedAt)}
            {versionList(clearance.stampedVersions) ? ` at ${versionList(clearance.stampedVersions)}` : ''} · stamp <Code>{clearance.stampHash}</Code>
          </Text>
          {clearance.selfApproved && <Tag text="self-approved" />}
          <Lozenge appearance={clearance.status === 'VALID' ? 'success' : 'removed'}>
            {clearance.status === 'VALID' ? 'Current' : 'Expired'}
          </Lozenge>
        </Inline>
      )}
      {clearance.status === 'EXPIRED' && <Text>It expired because {EXPIRY_REASONS[clearance.reason] ?? clearance.reason}.</Text>}
      {canApprove && blockedAsAssignee && (
        <Em>You are the assignee, so another person approves this work item.</Em>
      )}
      {evaluation.openChecks > 0 && <Em>Approval opens once every check is done ({evaluation.openChecks} open).</Em>}
      <ButtonGroup>
        <LoadingButton
          appearance="primary"
          isDisabled={!canApprove || blockedAsAssignee || Boolean(busy)}
          isLoading={busy === 'approve'}
          onClick={() => act('approve', {}, (result) =>
            `Approved at ${versionList(result.versions) || 'the current knowledge versions'}; stamp ${result.stamp}. ` +
            'The same stamp appears in the audit log and in every message about this approval.')}
        >
          {clearance.status === 'EXPIRED' ? 'Approve again' : 'Approve'}
        </LoadingButton>
        {clearance.status !== 'NONE' && (
          <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => act('revoke', {}, 'Approval revoked.')}>
            Revoke approval
          </Button>
        )}
      </ButtonGroup>
    </Stack>
  );
};

const LessonCard = ({ lesson, busy, act, onEdit }) => {
  const state = LESSON_STATES[lesson.state] ?? { appearance: 'default', text: lesson.state };
  return (
    <Stack space="space.075">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Lozenge appearance={state.appearance}>{state.text}</Lozenge>
        <Strong>{lesson.title}</Strong>
      </Inline>
      {lesson.statement !== lesson.title && <Text>{lesson.statement}</Text>}
      <Text>
        {lesson.components.length ? `Components: ${lesson.components.join(', ')}` : 'No components yet: add one before confirming.'}
      </Text>
      {lesson.checks.map((check) => (
        <Text key={check.id}>• {check.kind === 'ATTESTATION' ? 'Attest' : 'Rule'}: {check.title}</Text>
      ))}
      {lesson.rationale && <Em>Why: {lesson.rationale}</Em>}
      <Inline space="space.050" alignBlock="center" shouldWrap>
        <Text>
          Source: {lesson.source?.issueKey ?? 'unknown'} {SOURCE_WORDS[lesson.source?.field] ?? `${lesson.source?.field ?? ''} via ${lesson.extractor}`},
          proposed {formatTime(lesson.proposedAt)} by
        </Text>
        {lesson.proposedBy ? <User accountId={lesson.proposedBy} /> : <Text>a former user</Text>}
      </Inline>
      {lesson.state === 'PROPOSED' && (
        <ButtonGroup>
          <Button isDisabled={Boolean(busy)} onClick={() => onEdit(lesson)}>Edit</Button>
          <LoadingButton
            appearance="primary"
            isDisabled={Boolean(busy)}
            isLoading={busy === `decideLesson${lesson.id}`}
            onClick={() => act('decideLesson', { lessonId: lesson.id, action: 'confirm' }, (result) =>
              `Lesson confirmed. Knowledge versions now: ${Object.entries(result.versions ?? {}).map(([name, version]) => `${name} v${version}`).join(', ')}.` +
              (result.noticeQueued ? ' Open work items whose approval this expires get a Lessonlock comment.' : ''))}
          >
            Confirm
          </LoadingButton>
          <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => act('decideLesson', { lessonId: lesson.id, action: 'reject' }, 'Lesson rejected.')}>
            Reject
          </Button>
        </ButtonGroup>
      )}
      {lesson.state === 'CONFIRMED' && (
        <ButtonGroup>
          <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => act('decideLesson', { lessonId: lesson.id, action: 'retire' }, 'Lesson retired. Its checks no longer apply.')}>
            Retire
          </Button>
        </ButtonGroup>
      )}
    </Stack>
  );
};

// The edit form covers the two kinds of check the panel offers: one
// attestation and one required label. Other checks (field rules) are kept.
const EditLessonModal = ({ lesson, busy, act, onClose }) => {
  const attestation = lesson.checks.find((check) => check.kind === 'ATTESTATION');
  const labelRule = lesson.checks.find((check) => check.kind === 'FIELD_RULE' && check.rule?.type === 'label');
  const [title, setTitle] = useState(lesson.title);
  const [statement, setStatement] = useState(lesson.statement);
  const [components, setComponents] = useState(lesson.components.join(', '));
  const [attestationTitle, setAttestationTitle] = useState(attestation?.title ?? '');
  const [label, setLabel] = useState(labelRule?.rule.label ?? '');

  const save = async () => {
    const others = lesson.checks
      .filter((check) => check !== attestation && check !== labelRule && check.rule?.type === 'field')
      .map((check) => ({ kind: 'FIELD_RULE', fieldId: check.rule.fieldId, title: check.title }));
    const checks = [
      ...(attestationTitle.trim() ? [{ kind: 'ATTESTATION', title: attestationTitle }] : []),
      ...(label.trim() ? [{ kind: 'FIELD_RULE', label }] : []),
      ...others,
    ];
    const result = await act('updateLesson', { lessonId: lesson.id, title, statement, components, checks }, 'Lesson saved.');
    if (result?.ok) onClose();
  };

  return (
    <Modal onClose={onClose}>
      <ModalHeader>
        <ModalTitle>Edit proposed lesson</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.100">
          <Label labelFor="lesson-title">Title</Label>
          <Textfield id="lesson-title" value={title} onChange={(event) => setTitle(event.target.value)} />
          <Label labelFor="lesson-statement">Lesson</Label>
          <TextArea id="lesson-statement" value={statement} onChange={(event) => setStatement(event.target.value)} />
          <Label labelFor="lesson-components">Components (comma-separated Jira component names)</Label>
          <Textfield id="lesson-components" value={components} onChange={(event) => setComponents(event.target.value)} />
          <Label labelFor="lesson-attestation">Check to attest (leave empty for none)</Label>
          <Textfield id="lesson-attestation" value={attestationTitle} onChange={(event) => setAttestationTitle(event.target.value)} />
          <Label labelFor="lesson-label">Required label (leave empty for none)</Label>
          <Textfield id="lesson-label" value={label} onChange={(event) => setLabel(event.target.value)} />
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onClose}>Cancel</Button>
        <LoadingButton appearance="primary" isLoading={busy === 'updateLesson' + lesson.id} onClick={save}>Save</LoadingButton>
      </ModalFooter>
    </Modal>
  );
};

const LessonsSection = ({ item, sourced, busy, act }) => {
  const [editing, setEditing] = useState(null);
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState('');
  return (
    <Stack space="space.200">
      <Heading as="h4">Lessons from this work item</Heading>
      {!sourced.length && (
        <Text>
          {item.looksLikeIncident
            ? 'Propose lessons from the postmortem in the description (sections such as "Root cause", "What we will do differently", "Action items"). Nothing becomes a check until a person confirms it.'
            : 'If this work item is an incident, propose lessons from its postmortem.'}
        </Text>
      )}
      <ButtonGroup>
        <LoadingButton
          appearance={item.looksLikeIncident ? 'primary' : 'default'}
          isDisabled={Boolean(busy)}
          isLoading={busy === 'proposeLessons'}
          onClick={() => act('proposeLessons', {}, (result) => {
            if (!result.found) return 'No lesson sections found in the description.';
            const parts = [`${result.created} lesson(s) proposed`];
            if (result.duplicates) parts.push(`${result.duplicates} already proposed earlier`);
            if (result.componentsMissing) parts.push('add components before confirming');
            return `${parts.join('; ')}.`;
          })}
        >
          Propose lessons from description
        </LoadingButton>
        <Button isDisabled={Boolean(busy)} onClick={() => setWriting(!writing)}>Write a lesson</Button>
      </ButtonGroup>
      {writing && (
        <Stack space="space.050">
          <Label labelFor="new-lesson">Lesson</Label>
          <TextArea id="new-lesson" value={draft} onChange={(event) => setDraft(event.target.value)} />
          <ButtonGroup>
            <LoadingButton
              appearance="primary"
              isLoading={busy === 'addLesson'}
              onClick={async () => {
                const result = await act('addLesson', { statement: draft }, 'Lesson proposed. Review and confirm it below.');
                if (result?.ok) {
                  setDraft('');
                  setWriting(false);
                }
              }}
            >
              Propose
            </LoadingButton>
            <Button appearance="subtle" onClick={() => setWriting(false)}>Cancel</Button>
          </ButtonGroup>
        </Stack>
      )}
      {sourced.map((lesson) => (
        <LessonCard key={lesson.id} lesson={lesson} busy={busy} act={act} onEdit={setEditing} />
      ))}
      <ModalTransition>
        {editing && <EditLessonModal lesson={editing} busy={busy} act={act} onClose={() => setEditing(null)} />}
      </ModalTransition>
    </Stack>
  );
};

const App = () => {
  const [panel, setPanel] = useState(null);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  // The Rovo button stays hidden unless Rovo says it is enabled on this site.
  const [rovoEnabled, setRovoEnabled] = useState(false);

  const load = useCallback(async () => {
    setPanel(await invoke('getPanel'));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    rovo.isEnabled().then((enabled) => setRovoEnabled(Boolean(enabled))).catch(() => setRovoEnabled(false));
  }, []);

  // Runs a resolver, shows its outcome and reloads the panel.
  const act = async (name, payload, success) => {
    setBusy(name + (payload?.checkId ?? payload?.lessonId ?? ''));
    setNotice(null);
    try {
      const result = await invoke(name, payload);
      if (!result?.ok) {
        setNotice({ appearance: 'error', text: result?.message ?? 'Something went wrong.' });
      } else if (success) {
        setNotice({ appearance: 'success', text: typeof success === 'function' ? success(result) : success });
      }
      await load();
      return result;
    } finally {
      setBusy(null);
    }
  };

  if (!panel) return <Spinner label="Loading Lessonlock" />;

  if (!panel.ok) {
    return (
      <SectionMessage appearance="error" title="Lessonlock could not load">
        <Text>{panel.message}</Text>
        <Text>Right after installation the database takes about a minute to set up; reload the work item then.</Text>
      </SectionMessage>
    );
  }

  const { item, evaluation } = panel;
  return (
    <Stack space="space.300">
      <GateBanner item={item} evaluation={evaluation} />
      {notice && (
        <SectionMessage appearance={notice.appearance}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      )}
      <ChecksSection evaluation={evaluation} busy={busy} act={act} />
      <ApprovalSection item={item} evaluation={evaluation} reviewer={panel.reviewer} settings={panel.settings} busy={busy} act={act} />
      {rovoEnabled && evaluation.lessons.length > 0 && (
        <ButtonGroup>
          <Button onClick={() => rovo.open({ ...AGENT, prompt: `Why is ${item.key} blocked, and what is left to do?` }).catch(() => {})}>
            Analyze in Rovo
          </Button>
        </ButtonGroup>
      )}
      <LessonsSection item={item} sourced={panel.sourced} busy={busy} act={act} />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
