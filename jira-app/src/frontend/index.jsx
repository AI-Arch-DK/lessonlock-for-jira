import React, { useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Button,
  ButtonGroup,
  Checkbox,
  Code,
  Em,
  Heading,
  HelperMessage,
  Inline,
  Label,
  Link,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Tag,
  Text,
  TextArea,
  Textfield,
  User,
} from '@forge/react';
import { events, invoke, rovo } from '@forge/bridge';
import { UNREADABLE_TITLE, unreadableWarning } from '../core/appaccess.js';
import { GATE_TITLES, PANEL_CHANGED } from '../core/gatestatus.js';
import { attestationHint, followLesson, openAttestation, typeAttestation } from '../core/lessonform.js';
import { emptyProposal, INVITATION_ANSWERS, INVITATION_LEAD, invitesPostmortem, NO_COMPONENT_NOTE, POSTMORTEM_QUESTIONS, PROPOSE_HINT } from '../core/postmortem.js';
import { CURRENT_APPROVAL_NOTE, ISSUE_CHANGED, newerOnly, runPanelAction, showsCurrentApprovalNote } from '../core/panelaction.js';
import { REPLACED_LINE, replacedLine } from '../core/provenance.js';
import { NOT_SEEN_TITLE, notSeenHint } from '../core/sightings.js';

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
const formatDate = (iso) => (iso ? new Date(iso).toLocaleDateString() : '');
const versionList = (versions) => Object.entries(versions ?? {}).map(([component, version]) => `${component} v${version}`).join(', ');

// The gate message starts with "Lessonlock: CODE. " for Jira's error dialog;
// the panel shows the code as a lozenge instead.
const plainMessage = (message) => String(message ?? '').replace(/^Lessonlock: [A-Z_]+\. /, '');

// How the panel names where a lesson came from.
const SOURCE_WORDS = Object.freeze({
  manual: '(written by hand)',
  rovo: '(drafted by the Lessonlock agent in Rovo, Atlassian-hosted model)',
  mcp: '(drafted through an MCP client)',
  'forge-llm': '(drafted by Atlassian-hosted Claude through Forge LLM)',
  confluence: '(quoted from a Confluence page)',
  review: '(from a review)',
});

// Who proposed a lesson that names no proposer: an MCP call names no user,
// and a Forge LLM draft is stored by the app, so anyone who may edit the
// incident confirms it (decision O).
const NO_PROPOSER_WORDS = Object.freeze({
  mcp: 'an AI client outside Atlassian (MCP calls name no user)',
  'forge-llm': 'Lessonlock, on a person\'s request (anyone who may edit the incident confirms it)',
});

// What an MCP client declared about its model (N1), shown as text and as
// declared, never verified: "qwen2.5:7b, on the user's machine".
const ROUTE_WORDS = Object.freeze({
  'host-local': "on the user's machine",
  'org-internal': 'inside the organization',
  openrouter: 'through OpenRouter',
  huggingface: 'through Hugging Face',
  'vendor-api': "through the model vendor's API",
  undeclared: 'route not declared',
});
const mcpSourceWords = (declared) => {
  if (!declared || (!declared.model && declared.route === 'undeclared')) return '(drafted through an MCP client · model not declared)';
  const route = ROUTE_WORDS[declared.route] ?? ROUTE_WORDS.undeclared;
  return `(drafted through an MCP client · ${declared.model ?? 'model not named'}, ${route} — declared, not verified)`;
};

// Appended to a success message when the saved text looks like it holds
// personal data: it was stored, and the card flags it (decision J).
const personalNote = (result) =>
  (result?.personal ? ` It looks like it contains ${result.personal}: check it before confirming, because a lesson is shown on every work item with its component.` : '');
const evidenceNote = (result) =>
  (result?.personal ? ` The evidence looks like it contains ${result.personal}: everyone who can see this work item sees it, and the audit log keeps it.` : '');

const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

// Where a lesson came from and what it replaced (decision J). `shown` lists
// the texts already on screen, so a quote equal to one of them is not repeated
// (a lesson written by hand quotes itself). With `lead`, a lesson from a
// single incident says which one; lesson cards say it in their source line.
// `state` is the lesson's own: a rejected replacement says nothing about the
// lesson it was written to replace (core/provenance.js replacedLine).
const ProvenanceLines = ({ provenance, state, shown = [], lead = false }) => {
  if (!provenance) return null;
  // A source the viewer cannot see comes without key and quote (S2).
  const keys = provenance.sources.map((source) => source.issueKey).filter(Boolean);
  const hidden = provenance.hidden ?? 0;
  const named = [...keys, ...(hidden === 1 ? ['a work item you cannot see'] : hidden > 1 ? [`${hidden} work items you cannot see`] : [])];
  const quotes = provenance.sources.filter((source) => source.quote && !shown.some((text) => sameText(text, source.quote)));
  const { previously, replacement } = provenance;
  const replaced = replacedLine(state, previously);
  return (
    <Stack space="space.050">
      {provenance.incidents > 1 && <Text>Confirmed by {provenance.incidents} incidents: {named.join(', ')}</Text>}
      {lead && provenance.incidents === 1 && <Text>Learned from {named[0]}</Text>}
      {quotes.map((source) => (
        <Em key={`${source.issueKey}-${source.first}`}>{source.issueKey}: “{source.quote}”</Em>
      ))}
      {replaced === REPLACED_LINE.REPLACES && (
        <Text>Replaces “{previously.title}” once confirmed; until then that lesson keeps applying.</Text>
      )}
      {replaced === REPLACED_LINE.PREVIOUSLY && (
        <Text>Previously: “{previously.statement}”{previously.retiredAt ? `, retired ${formatDate(previously.retiredAt)}` : ''}</Text>
      )}
      {replacement && replacement.state === 'PROPOSED' && <Text>A replacement is proposed: “{replacement.title}”</Text>}
      {replacement && replacement.state === 'CONFIRMED' && <Text>Replaced by “{replacement.title}”</Text>}
    </Stack>
  );
};

// The banner titles are shared with the right-hand column (core/gatestatus.js).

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
// lessonScope 'project' (decision S2): lessons from other projects never
// apply here, so the note says "from this project", and on an incident that
// could confirm one of them it says how to make it apply here.
const noLessonsNote = (item, lessonScope, elsewhere = 0) => {
  const components = item.components.join(', ');
  if (!item.components.length) return 'Lessons apply through components, and this work item has none.';
  const scoped = lessonScope === 'project';
  const fromHere = scoped ? ' from this project' : '';
  const why = scoped ? ': on this site lessons apply only in the project of the incident they came from.' : '.';
  const link = scoped && elsewhere > 0
    ? ` Lessons from another project name ${components}: if this incident confirms one, link it below with Link an existing lesson, and it applies in this project too.`
    : '';
  if (!item.ownLessons) return `No confirmed lesson${fromHere} names ${components}${why}${link}`;
  const lessons = item.ownLessons === 1 ? 'The lesson learned from this work item applies' : `The ${item.ownLessons} lessons learned from this work item apply`;
  return `No other confirmed lesson${fromHere} names ${components}${why} ${lessons} to other work items on ${components}, not to the incident ${item.ownLessons === 1 ? 'it' : 'they'} came from.${link}`;
};

const GateBanner = ({ item, evaluation, lessonScope, elsewhere }) => {
  const { gate } = evaluation;
  if (gate.code === 'NO_LESSONS') {
    return (
      <SectionMessage appearance="information" title={GATE_TITLES.NO_LESSONS}>
        <Text>
          {evaluation.skipped === 'SUBTASK'
            ? 'This is a sub-task, and on this site the gate does not apply to sub-tasks (a Lessonlock admin setting). Its parent and other work items are checked as usual.'
            : noLessonsNote(item, lessonScope, elsewhere)}
        </Text>
      </SectionMessage>
    );
  }
  // An override lets one transition through, but the work item is not ready.
  const overridden = gate.code === 'OVERRIDDEN';
  return (
    <SectionMessage appearance={gate.pass && !overridden ? 'success' : 'warning'} title={GATE_TITLES[gate.code] ?? gate.code}>
      {/* The code on a line of its own: beside a long message a narrow panel squeezed it to its first letter. */}
      <Stack space="space.050">
        <Lozenge appearance={overridden ? 'moved' : gate.pass ? 'success' : 'removed'} maxWidth="100%">{gate.code}</Lozenge>
        <Text>{plainMessage(gate.message)}</Text>
      </Stack>
    </SectionMessage>
  );
};

// The app cannot see this work item (decision S1): the gate, which reads as the
// app, blocks every gated transition of it. The warning says why, and a person
// who may edit the work item sends the request for access as a comment of
// their own, to the project administrators, the Jira administrators or both.
const RECIPIENT_OPTIONS = [
  { value: 'both', label: 'The project and the Jira administrators' },
  { value: 'project', label: 'The project administrators' },
  { value: 'jira', label: 'The Jira administrators' },
];

const AppAccessWarning = ({ item, busy, act }) => {
  const [to, setTo] = useState(RECIPIENT_OPTIONS[0]);
  if (item.appCanRead !== false) return null;
  return (
    <SectionMessage appearance="warning" title={UNREADABLE_TITLE}>
      <Stack space="space.100">
        {/* One wording for the gate and the panel: core/appaccess.js. */}
        <Text>{unreadableWarning(item.key)}</Text>
        {item.viewerCanEdit && (
          <Stack space="space.050">
            <Label labelFor="app-access-to">Ask for access, as a comment of yours on this work item, addressed to</Label>
            <Select inputId="app-access-to" options={RECIPIENT_OPTIONS} value={to} onChange={(option) => setTo(option ?? RECIPIENT_OPTIONS[0])} />
            <ButtonGroup>
              <LoadingButton
                appearance="warning"
                isLoading={busy === 'requestAppAccess'}
                isDisabled={Boolean(busy)}
                onClick={() => act('requestAppAccess', { to: to.value }, (result) =>
                  `Request posted as your comment${result.mentioned ? `, ${result.mentioned} project ${result.mentioned === 1 ? 'administrator' : 'administrators'} mentioned` : ''}.`)}
              >
                Ask for access
              </LoadingButton>
            </ButtonGroup>
          </Stack>
        )}
      </Stack>
    </SectionMessage>
  );
};

// Proposals for this work item's components that wait for a person (decision
// J). A hint only: they are not checks, and nothing here changes the gate.
const PendingLessons = ({ pending }) => {
  if (!pending?.length) return null;
  return (
    <Stack space="space.100">
      {pending.map((group) => (
        <SectionMessage
          key={group.component}
          appearance="discovery"
          title={`${group.count} proposed ${group.count === 1 ? 'lesson' : 'lessons'} for ${group.component} ${group.count === 1 ? 'awaits' : 'await'} confirmation`}
        >
          <Stack space="space.050">
            {group.lessons.map((lesson) => (
              <Text key={lesson.id}>• {lesson.title}{lesson.sourceKey ? ` (from ${lesson.sourceKey})` : ''}</Text>
            ))}
            {group.count - group.lessons.length - (group.hidden ?? 0) > 0 && <Text>… and {group.count - group.lessons.length - (group.hidden ?? 0)} more.</Text>}
            {group.hidden > 0 && <Text>{group.hidden} more from work items you cannot see.</Text>}
            <Em>
              Not checks yet: they do not block this work item. Once a person confirms one, its checks apply here too, and a
              current approval of this work item expires.
            </Em>
          </Stack>
        </SectionMessage>
      ))}
    </Stack>
  );
};

const CheckRow = ({ check, busy, attesting, setAttesting, act }) => {
  const [evidence, setEvidence] = useState('');
  const open = attesting === check.id;
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Lozenge appearance={check.passed ? 'success' : 'removed'}>{check.passed ? 'Done' : 'Open'}</Lozenge>
        <Text>{check.title}</Text>
      </Inline>
      {check.kind === 'ATTESTATION' && check.attestation && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text>Attested by</Text>
          {check.attestation.attestedBy ? <User accountId={check.attestation.attestedBy} /> : <Text>a former user</Text>}
          <Text>· {check.attestation.evidence}</Text>
          {check.attestation.personal?.length > 0 && <Lozenge appearance="moved">Possible personal data</Lozenge>}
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
          <Em>Lessonlock records your statement and the evidence as you typed it; it does not open the link or read any document.</Em>
          <ButtonGroup>
            <LoadingButton
              appearance="primary"
              isLoading={busy === `attest${check.id}`}
              onClick={async () => {
                const result = await act('attest', { checkId: check.id, evidence }, (outcome) => `Check attested.${evidenceNote(outcome)}`);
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
      {check.kind === 'FIELD_RULE' && !check.passed && check.rule?.type === 'field' && check.reason !== 'FIELD_UNAVAILABLE' && (
        <Em>Fill in the field {check.rule.name ?? check.rule.fieldId}; the check reads it live.</Em>
      )}
      {check.kind === 'FIELD_RULE' && !check.passed && check.rule?.type === 'link' && (
        <Em>
          {check.rule.targetTypeName
            ? `Link a work item of type ${check.rule.targetTypeName} to this one (${check.rule.linkLabel}); the check reads the links live.`
            : `Add a "${check.rule.linkLabel}" link to this work item; the check reads the links live.`}
        </Em>
      )}
      {check.kind === 'FIELD_RULE' && check.reason === 'FIELD_UNAVAILABLE' && (
        <Em>
          The field {check.rule?.name ?? check.rule?.fieldId} is not available on this work item (not on its screens, or not in
          its project and type), so this check cannot pass here. An admin adds the field, or the lesson is replaced.
        </Em>
      )}
    </Stack>
  );
};

const ChecksSection = ({ evaluation, provenance, busy, act }) => {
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
          <ProvenanceLines provenance={provenance?.[lesson.id]} shown={[lesson.title]} lead />
          {lesson.checks.map((check) => (
            <CheckRow key={check.id} check={check} busy={busy} attesting={attesting} setAttesting={setAttesting} act={act} />
          ))}
        </Stack>
      ))}
    </Stack>
  );
};

// A reviewer may send the work item back instead of approving it (SCOPE
// stretch 7): the reason stays in this block until the next approval, is
// posted as their comment, and is proposed as a lesson unless they untick it
// or may not edit the work item; an expired approval ends with it.
const SendBackForm = ({ busy, act, onDone }) => {
  const [reason, setReason] = useState('');
  const [propose, setPropose] = useState(true);
  return (
    <Stack space="space.100">
      <Label labelFor="send-back-reason">Why it goes back (at least 10 characters; posted as your comment on the work item)</Label>
      <TextArea id="send-back-reason" value={reason} onChange={(event) => setReason(event.target.value)} />
      <Checkbox
        id="send-back-propose"
        label="Propose this as a lesson for the work item's components (another person confirms it)"
        isChecked={propose}
        onChange={() => setPropose(!propose)}
      />
      <ButtonGroup>
        <LoadingButton
          appearance="warning"
          isLoading={busy === 'sendBack'}
          isDisabled={Boolean(busy) || reason.trim().length < 10}
          onClick={() => act('sendBack', { reason, propose }, (result) =>
            `Sent back.${result.lessonId ? ' The reason is proposed as a lesson below.' : ''}` +
            `${result.notProposed ? ' No lesson was proposed: you may not edit this work item.' : ''}` +
            `${result.approvalEnded ? ' The expired approval has ended.' : ''}` +
            `${result.commented ? '' : ' The comment could not be posted on the work item.'}` +
            `${result.personal ? ` It looks like it contains ${result.personal}; the lesson is flagged.` : ''}`).then((result) => {
            if (result?.ok) onDone();
          })}
        >
          Send back
        </LoadingButton>
        <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={onDone}>Cancel</Button>
      </ButtonGroup>
    </Stack>
  );
};

// A project admin may override a block for one transition (SCOPE stretch 8),
// with a reason that is posted as their comment and kept in the audit log.
const OverrideForm = ({ busy, act, onDone }) => {
  const [reason, setReason] = useState('');
  return (
    <Stack space="space.100">
      <Label labelFor="override-reason">Why this work item goes through despite the block (at least 10 characters; posted as your comment)</Label>
      <TextArea id="override-reason" value={reason} onChange={(event) => setReason(event.target.value)} />
      <Em>The next transition through the gate uses it up; it lapses after 24 hours, or as soon as a lesson is confirmed for a component of this work item.</Em>
      <ButtonGroup>
        <LoadingButton
          appearance="warning"
          isLoading={busy === 'overrideBlock'}
          isDisabled={Boolean(busy) || reason.trim().length < 10}
          onClick={() => act('overrideBlock', { reason }, (result) =>
            `Block overridden for one transition${result.expiresAt ? `, until ${formatTime(result.expiresAt)}` : ''}.` +
            `${result.commented ? '' : ' The comment could not be posted on the work item.'}` +
            `${result.personal ? ` It looks like it contains ${result.personal}.` : ''}`).then((result) => {
            if (result?.ok) onDone();
          })}
        >
          Override once
        </LoadingButton>
        <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={onDone}>Cancel</Button>
      </ButtonGroup>
    </Stack>
  );
};

const ApprovalSection = ({ item, evaluation, reviewer, sentBack, override, viewerIsProjectAdmin, review, settings, busy, act }) => {
  const [sending, setSending] = useState(false);
  const [overriding, setOverriding] = useState(false);
  if (!evaluation.lessons.length) return null;
  const { clearance } = evaluation;
  const canApprove = evaluation.openChecks === 0 && clearance.status !== 'VALID';
  const blockedAsAssignee = item.viewerIsAssignee && !settings.allowSelfApproval;
  // Who may approve, send back and revoke is an admin setting (decision S3);
  // the server checks it again.
  const notReviewer = review?.allowed === false;
  // Send back is open whenever there is no current approval, open checks or not.
  const canSendBack = clearance.status !== 'VALID' && !blockedAsAssignee && !notReviewer;
  // Overrides: on in Settings, for a project admin, on a block (not on their
  // own work item unless self-approval is allowed; the server checks again).
  const canOverride = settings.allowProjectAdminOverride && viewerIsProjectAdmin && !override && !evaluation.gate.pass &&
    evaluation.gate.code !== 'CHECKS_UNVERIFIABLE' && !blockedAsAssignee;
  return (
    <Stack space="space.100">
      <Heading as="h4">Approval</Heading>
      {override && (
        <Inline space="space.050" alignBlock="center" shouldWrap>
          <Lozenge appearance="moved">Block overridden</Lozenge>
          <Text>by</Text>
          {override.grantedBy ? <User accountId={override.grantedBy} /> : <Text>a former user</Text>}
          <Text>on {formatTime(override.grantedAt)}: “{override.reason}” (one transition past {override.code}, until {formatTime(override.expiresAt)})</Text>
        </Inline>
      )}
      {sentBack && (
        <Inline space="space.050" alignBlock="center" shouldWrap>
          <Lozenge appearance="moved">Sent back</Lozenge>
          <Text>by</Text>
          {sentBack.reviewer ? <User accountId={sentBack.reviewer} /> : <Text>a former user</Text>}
          <Text>on {formatTime(sentBack.sentAt)}: “{sentBack.reason}”{sentBack.lessonId ? ' — proposed as a lesson below' : ''}</Text>
        </Inline>
      )}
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
      {!canApprove && blockedAsAssignee && clearance.status !== 'NONE' && (
        <Em>You are the assignee, so another person revokes this approval.</Em>
      )}
      {notReviewer && (
        <Em>
          On this site only {review.rule} may approve it, send it back or revoke its approval (a Lessonlock admin setting).
        </Em>
      )}
      {evaluation.openChecks > 0 && <Em>Approval opens once every check is done ({evaluation.openChecks} open).</Em>}
      {showsCurrentApprovalNote({ clearanceStatus: clearance.status, blockedAsAssignee, notReviewer }) && <Em>{CURRENT_APPROVAL_NOTE}</Em>}
      <ButtonGroup>
        <LoadingButton
          appearance="primary"
          isDisabled={!canApprove || blockedAsAssignee || notReviewer || Boolean(busy)}
          isLoading={busy === 'approve'}
          onClick={() => act('approve', {}, (result) =>
            `Approved at ${versionList(result.versions) || 'the current knowledge versions'}; stamp ${result.stamp}. ` +
            'The same stamp appears in the audit log and in every message about this approval.')}
        >
          {clearance.status === 'EXPIRED' ? 'Approve again' : 'Approve'}
        </LoadingButton>
        {clearance.status !== 'NONE' && (
          <Button appearance="subtle" isDisabled={blockedAsAssignee || notReviewer || Boolean(busy)} onClick={() => act('revoke', {}, 'Approval revoked.')}>
            Revoke approval
          </Button>
        )}
        {!sending && (
          <Button appearance="subtle" isDisabled={!canSendBack || Boolean(busy)} onClick={() => setSending(true)}>
            Send back…
          </Button>
        )}
        {canOverride && !overriding && (
          <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => setOverriding(true)}>
            Override this block…
          </Button>
        )}
        {override && viewerIsProjectAdmin && (
          <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => act('revokeOverride', {}, 'Override revoked: the block applies again.')}>
            Revoke override
          </Button>
        )}
      </ButtonGroup>
      {sending && <SendBackForm busy={busy} act={act} onDone={() => setSending(false)} />}
      {overriding && <OverrideForm busy={busy} act={act} onDone={() => setOverriding(false)} />}
    </Stack>
  );
};

// readOnly: a lesson learned elsewhere that this work item confirms; it is
// decided on in the panel of the work item it was learned from.
const LessonCard = ({ lesson, provenance, readOnly = false, allowSelfApproval = false, mayRetire = false, busy, act, onEdit, onReplace }) => {
  // The person who wrote the version shown — the last editor, or the
  // proposer if nobody else edited it — does not confirm it unless an admin
  // allows it (D1, core/lessondecision.js); nobody does while its last edit
  // is not on record. The server decides again.
  const ownProposal = lesson.mine === true && lesson.editedByOther !== true && !allowSelfApproval;
  const ownEdit = !ownProposal && lesson.editedLast === true && !allowSelfApproval;
  const editUnrecorded = lesson.editUnrecorded === true;
  const state = LESSON_STATES[lesson.state] ?? { appearance: 'default', text: lesson.state };
  const replacementPending = provenance?.replacement?.state === 'PROPOSED';
  const sourceWords = provenance?.previously
    ? '(rewritten by hand to replace an earlier lesson)'
    : lesson.source?.field === 'mcp' && lesson.declared !== undefined
      ? mcpSourceWords(lesson.declared)
      : lesson.source?.field === 'confluence' && lesson.page
        ? `(quoted from ${lesson.page.words})`
        : SOURCE_WORDS[lesson.source?.field] ?? `${lesson.source?.field ?? ''} via ${lesson.extractor}`;
  return (
    <Stack space="space.075">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Lozenge appearance={state.appearance}>{state.text}</Lozenge>
        <Strong>{lesson.title}</Strong>
      </Inline>
      {lesson.statement !== lesson.title && <Text>{lesson.statement}</Text>}
      <Text>
        {lesson.components.length ? `Components: ${lesson.components.join(', ')}` : 'No components yet: add one with Edit before confirming.'}
      </Text>
      {lesson.checks.map((check) => (
        <Text key={check.id}>• {check.kind === 'ATTESTATION' ? 'Attest' : 'Rule'}: {check.title}</Text>
      ))}
      {lesson.rationale && <Em>Why: {lesson.rationale}</Em>}
      <Inline space="space.050" alignBlock="center" shouldWrap>
        <Text>
          Source: {lesson.source?.hidden ? 'a work item you cannot see' : lesson.source?.issueKey ?? 'unknown'} {sourceWords},
          proposed {formatTime(lesson.proposedAt)} by
        </Text>
        {lesson.proposedBy
          ? <User accountId={lesson.proposedBy} />
          : <Text>{NO_PROPOSER_WORDS[lesson.source?.field] ?? 'a former user'}</Text>}
      </Inline>
      {lesson.page?.url && <Link href={lesson.page.url} openNewTab>Open the page in Confluence</Link>}
      {lesson.grounding === 'found' && lesson.source?.excerpt && (
        <Text>{lesson.source?.field === 'confluence' ? 'Quoted from the postmortem page' : 'Found in the postmortem'}: “{lesson.source.excerpt}”</Text>
      )}
      {lesson.grounding === 'not-found' && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance="moved">Not in the postmortem</Lozenge>
          <Text>Written by the AI, not found in the incident's description or comments. Check it against the incident before confirming.</Text>
        </Inline>
      )}
      {lesson.grounding === 'not-checked' && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge>Not checked against the postmortem</Lozenge>
          <Text>Lessonlock had nothing to check this against when it was drafted: the incident's text could not be read, was empty, or held no complete sentence. Check it against the incident before confirming.</Text>
        </Inline>
      )}
      <ProvenanceLines provenance={provenance} state={lesson.state} shown={[lesson.title, lesson.statement, ...(lesson.grounding === 'found' ? [lesson.source?.excerpt] : [])]} />
      {lesson.personal?.length > 0 && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance="moved">Possible personal data</Lozenge>
          <Text>
            Looks like it contains {lesson.personal.join(', ')}.
            {lesson.state === 'PROPOSED' ? ' Remove it before confirming, unless the team really needs it.' : ''}
          </Text>
        </Inline>
      )}
      {!readOnly && lesson.state === 'PROPOSED' && (
        <ButtonGroup>
          <Button isDisabled={Boolean(busy)} onClick={() => onEdit(lesson)}>Edit</Button>
          <LoadingButton
            appearance="primary"
            isDisabled={Boolean(busy) || ownProposal || ownEdit || editUnrecorded}
            isLoading={busy === `decideLesson${lesson.id}`}
            onClick={() => act('decideLesson', { lessonId: lesson.id, action: 'confirm', revision: lesson.revision }, (result) =>
              `Lesson confirmed. Knowledge versions now: ${Object.entries(result.versions ?? {}).map(([name, version]) => `${name} v${version}`).join(', ')}.` +
              (result.replaced ? ` It replaces “${result.replaced}”, which is now retired.` : '') +
              (result.noticeQueued ? ' Open work items whose approval this expires get a Lessonlock comment.' : '') +
              (result.noticeQueued === false ? ' The comments on work items whose approval this expires could not be queued; the approvals expired anyway, since the gate checks every transition live.' : ''))}
          >
            Confirm
          </LoadingButton>
          <Button appearance="subtle" isDisabled={Boolean(busy)} onClick={() => act('decideLesson', { lessonId: lesson.id, action: 'reject' }, 'Lesson rejected.')}>
            Reject
          </Button>
        </ButtonGroup>
      )}
      {!readOnly && lesson.state === 'PROPOSED' && ownProposal && (
        <Em>You proposed this lesson, so another person confirms it. You can still edit or reject it.</Em>
      )}
      {!readOnly && lesson.state === 'PROPOSED' && ownEdit && (
        <Em>You edited this proposal last, so another person confirms it. You can still edit or reject it.</Em>
      )}
      {!readOnly && lesson.state === 'PROPOSED' && editUnrecorded && (
        <Em>The last edit of this proposal is not in the audit log, so nobody can confirm it yet. Reload the panel in a moment; if this stays, edit and save it again.</Em>
      )}
      {!readOnly && lesson.state === 'CONFIRMED' && (
        <ButtonGroup>
          <Button isDisabled={Boolean(busy) || replacementPending} onClick={() => onReplace(lesson)}>Replace…</Button>
          <Button appearance="subtle" isDisabled={Boolean(busy) || !mayRetire} onClick={() => act('decideLesson', { lessonId: lesson.id, action: 'retire' }, 'Lesson retired. Its checks no longer apply.')}>
            Retire
          </Button>
        </ButtonGroup>
      )}
      {!readOnly && lesson.state === 'CONFIRMED' && !mayRetire && (
        <Em>Only a person who administers this project (Administer Projects) can retire a lesson. You can still propose a replacement with Replace.</Em>
      )}
    </Stack>
  );
};

// The edit form covers the two kinds of check the panel offers: one
// attestation, one required label, one required field and one required link.
// Other checks (further field and link rules) are kept.
// With `replacing`, it starts from a confirmed lesson and proposes the new
// wording as its replacement; the confirmed lesson itself never changes.
// The check to attest follows the Lesson text while it is the one suggested
// from it and nobody typed in it (core/lessonform.js).
const EditLessonModal = ({ lesson, replacing = false, busy, act, onClose }) => {
  const attestation = lesson.checks.find((check) => check.kind === 'ATTESTATION');
  const labelRule = lesson.checks.find((check) => check.kind === 'FIELD_RULE' && check.rule?.type === 'label');
  const fieldRule = lesson.checks.find((check) => check.kind === 'FIELD_RULE' && check.rule?.type === 'field');
  const linkRule = lesson.checks.find((check) => check.kind === 'FIELD_RULE' && check.rule?.type === 'link');
  // The required field: the site's fields that a rule may name, loaded when
  // the form opens; the server matches the choice against Jira again.
  const [fieldOptions, setFieldOptions] = useState(null);
  const [field, setField] = useState(
    fieldRule ? { value: fieldRule.rule.fieldId, label: fieldRule.rule.name ?? fieldRule.rule.fieldId } : null,
  );
  useEffect(() => {
    invoke('listFields').then((result) => {
      setFieldOptions(result?.ok ? result.fields.map((option) => ({ value: option.id, label: `${option.name} — ${option.fieldType}` })) : []);
    }).catch(() => setFieldOptions([]));
  }, []);
  // The required link: a link type in one direction, and optionally the type
  // of the work item at its other end, from the site's lists.
  const [linkChoices, setLinkChoices] = useState(null);
  const [link, setLink] = useState(
    linkRule ? { value: `${linkRule.rule.linkTypeId}:${linkRule.rule.direction ?? 'any'}`, label: `${linkRule.rule.linkLabel} (${linkRule.rule.linkTypeName})` } : null,
  );
  const [target, setTarget] = useState(
    linkRule?.rule.targetTypeId ? { value: linkRule.rule.targetTypeId, label: linkRule.rule.targetTypeName ?? linkRule.rule.targetTypeId } : null,
  );
  useEffect(() => {
    invoke('listLinkOptions').then((result) => {
      setLinkChoices(result?.ok
        ? {
          links: result.links.map((option) => ({ value: option.value, label: `${option.linkLabel} (${option.linkTypeName})` })),
          targets: result.targets.map((type) => ({ value: type.id, label: type.name })),
        }
        : { links: [], targets: [] });
    }).catch(() => setLinkChoices({ links: [], targets: [] }));
  }, []);
  const [title, setTitle] = useState(lesson.title);
  const [statement, setStatement] = useState(lesson.statement);
  const [components, setComponents] = useState(lesson.components.join(', '));
  const [attestationField, setAttestationField] = useState(() => openAttestation(lesson));
  const attestationTitle = attestationField.value;
  const hint = attestationHint(attestationField, { replacing });
  const [label, setLabel] = useState(labelRule?.rule.label ?? '');
  // The revision of the proposal as this form opened it: the save sends it,
  // so an edit someone saved meanwhile is refused rather than overwritten.
  // Kept apart from the panel's reload after a refused save, so a second
  // click cannot overwrite their edit either.
  const [revision] = useState(lesson.revision);

  const save = async () => {
    const asLink = (value, targetTypeId) => {
      const [linkTypeId, direction] = value.split(':');
      return { kind: 'FIELD_RULE', link: { linkTypeId, direction: direction === 'any' ? null : direction, targetTypeId: targetTypeId ?? null } };
    };
    const others = lesson.checks
      .filter((check) => check !== attestation && check !== labelRule && check !== fieldRule && check !== linkRule)
      .flatMap((check) => {
        if (check.rule?.type === 'field') return [{ kind: 'FIELD_RULE', fieldId: check.rule.fieldId, title: check.title }];
        if (check.rule?.type === 'link') return [asLink(`${check.rule.linkTypeId}:${check.rule.direction ?? 'any'}`, check.rule.targetTypeId)];
        return [];
      });
    const checks = [
      ...(attestationTitle.trim() ? [{ kind: 'ATTESTATION', title: attestationTitle }] : []),
      ...(label.trim() ? [{ kind: 'FIELD_RULE', label }] : []),
      ...(field ? [{ kind: 'FIELD_RULE', fieldId: field.value }] : []),
      ...(link ? [asLink(link.value, target?.value)] : []),
      ...others,
    ];
    const fields = { lessonId: lesson.id, title, statement, components, checks };
    const result = replacing
      ? await act('replaceLesson', fields, (outcome) =>
        'Replacement proposed. The current lesson keeps applying until someone confirms the replacement; confirming it retires the current one.' +
        personalNote(outcome))
      : await act('updateLesson', { ...fields, revision }, (outcome) => `Lesson saved.${personalNote(outcome)}`);
    if (result?.ok) onClose();
  };

  return (
    <Modal onClose={onClose}>
      <ModalHeader>
        <ModalTitle>{replacing ? 'Replace a confirmed lesson' : 'Edit proposed lesson'}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.100">
          {replacing && (
            <Text>
              A confirmed lesson does not change. Write the better wording here: it is proposed as a replacement, the current
              lesson keeps applying until someone confirms it, and confirming it retires the current one. Approvals then
              expire, because the team learned something.
            </Text>
          )}
          <Label labelFor="lesson-title">Title</Label>
          <Textfield id="lesson-title" value={title} onChange={(event) => setTitle(event.target.value)} />
          <Label labelFor="lesson-statement">Lesson</Label>
          <TextArea
            id="lesson-statement"
            value={statement}
            onChange={(event) => {
              const { value } = event.target;
              setStatement(value);
              setAttestationField((current) => followLesson(current, value));
            }}
          />
          <Label labelFor="lesson-components">Components (comma-separated Jira component names)</Label>
          <Textfield id="lesson-components" value={components} onChange={(event) => setComponents(event.target.value)} />
          <Label labelFor="lesson-attestation">Check to attest (leave empty for none)</Label>
          <Textfield
            id="lesson-attestation"
            value={attestationTitle}
            onChange={(event) => {
              const { value } = event.target;
              setAttestationField((current) => typeAttestation(current, value));
            }}
          />
          {hint && <HelperMessage>{hint}</HelperMessage>}
          <Label labelFor="lesson-label">Required label (leave empty for none)</Label>
          <Textfield id="lesson-label" value={label} onChange={(event) => setLabel(event.target.value)} />
          <Label labelFor="lesson-field">Required field: must not be empty (leave empty for none)</Label>
          <Select
            inputId="lesson-field"
            isClearable
            isSearchable
            isLoading={fieldOptions === null}
            placeholder="Search the fields of this site"
            options={fieldOptions ?? []}
            value={field}
            onChange={(option) => setField(option ?? null)}
          />
          <Label labelFor="lesson-link">Required link: must be linked by (leave empty for none)</Label>
          <Select
            inputId="lesson-link"
            isClearable
            isSearchable
            isLoading={linkChoices === null}
            placeholder="Search the link types of this site"
            options={linkChoices?.links ?? []}
            value={link}
            onChange={(option) => setLink(option ?? null)}
          />
          <Label labelFor="lesson-link-target">…to a work item of type (optional)</Label>
          <Select
            inputId="lesson-link-target"
            isClearable
            isSearchable
            isDisabled={!link}
            isLoading={linkChoices === null}
            placeholder="Any type"
            options={linkChoices?.targets ?? []}
            value={link ? target : null}
            onChange={(option) => setTarget(option ?? null)}
          />
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onClose}>Cancel</Button>
        <LoadingButton appearance="primary" isLoading={busy === (replacing ? 'replaceLesson' : 'updateLesson') + lesson.id} onClick={save}>
          {replacing ? 'Propose replacement' : 'Save'}
        </LoadingButton>
      </ModalFooter>
    </Modal>
  );
};

// This work item, an incident, confirms a lesson learned elsewhere: pick the
// lesson and paste the sentence of the description that shows it. The quote
// is checked against the description on the server.
const LinkLessonForm = ({ candidates, busy, act, onClose }) => {
  const options = candidates.map((lesson) => ({ label: lesson.elsewhere ? `${lesson.title} (another project)` : lesson.title, value: lesson.id }));
  const fromElsewhere = new Set(candidates.filter((lesson) => lesson.elsewhere).map((lesson) => lesson.id));
  const [choice, setChoice] = useState(options[0] ?? null);
  const [quote, setQuote] = useState('');
  return (
    <Stack space="space.050">
      <Label labelFor="link-lesson">Lesson that this incident confirms</Label>
      <Select inputId="link-lesson" options={options} value={choice} onChange={(option) => setChoice(option ?? null)} />
      <Label labelFor="link-quote">Quote from this work item's description, word for word</Label>
      <TextArea id="link-quote" value={quote} onChange={(event) => setQuote(event.target.value)} />
      <ButtonGroup>
        <LoadingButton
          appearance="primary"
          isDisabled={!choice}
          isLoading={busy === `linkLesson${choice?.value ?? ''}`}
          onClick={async () => {
            const result = await act('linkLesson', { lessonId: choice?.value, quote }, (outcome) =>
              `Linked. The lesson is now confirmed by ${outcome.incidents} incidents. ` +
              (fromElsewhere.has(outcome.id)
                ? 'It applies in this project from now on: work items here on its components get its checks, and an approval that did not cover it expires.'
                : 'Its checks and every approval stay as they are.') +
              personalNote(outcome));
            if (result?.ok) onClose();
          }}
        >
          Link
        </LoadingButton>
        <Button appearance="subtle" onClick={onClose}>Cancel</Button>
      </ButtonGroup>
    </Stack>
  );
};

const LessonsSection = ({ item, sourced, linked, candidates, provenance, allowSelfApproval, mayRetire, forgeLlm, busy, act }) => {
  const [editing, setEditing] = useState(null);
  const [replacing, setReplacing] = useState(null);
  const [writing, setWriting] = useState(false);
  const [linking, setLinking] = useState(false);
  const [draft, setDraft] = useState('');
  // A closed incident that no lesson came out of gets the three questions
  // instead of the plain sentence: the team may never have written a
  // postmortem, and this is the moment it is worth one (core/postmortem.js).
  const invites = invitesPostmortem({
    looksLikeIncident: item.looksLikeIncident,
    statusCategory: item.statusCategory,
    sourcedCount: sourced.length,
    appCanRead: item.appCanRead,
  });
  // Linking is offered on incidents: work items that look like one, or that
  // lessons were already learned from. A change has nothing to confirm.
  const canLink = candidates.length > 0 && (item.looksLikeIncident || sourced.length > 0);
  return (
    <Stack space="space.200">
      <Heading as="h4">Lessons from this work item</Heading>
      {!sourced.length && (invites
        ? (
          <Stack space="space.100">
            <Text>{INVITATION_LEAD}</Text>
            {POSTMORTEM_QUESTIONS.map(({ question, hint }) => (
              <Text key={question}><Strong>{question}</Strong> {hint}</Text>
            ))}
            {!item.components?.length && <Text><Em>{NO_COMPONENT_NOTE}</Em></Text>}
            <Text>{INVITATION_ANSWERS}</Text>
          </Stack>
        )
        : (
          <Text>
            {item.looksLikeIncident
              ? PROPOSE_HINT
              : 'If this work item is an incident, propose lessons from its postmortem.'}
          </Text>
        ))}
      <ButtonGroup>
        <LoadingButton
          appearance={item.looksLikeIncident ? 'primary' : 'default'}
          isDisabled={Boolean(busy)}
          isLoading={busy === 'proposeLessons'}
          onClick={() => act('proposeLessons', {}, (result) => {
            if (!result.found) return emptyProposal(result);
            const parts = [`${result.created} lesson(s) proposed`];
            if (result.duplicates) parts.push(`${result.duplicates} already proposed earlier`);
            if (result.blocked) parts.push(`${result.blocked} not stored because it looks like it contains ${result.secrets}; remove it from the description`);
            if (result.rationaleBlocked) parts.push(`the root cause was not stored because it looks like it contains ${result.secrets}`);
            if (result.componentsMissing) parts.push('this work item has no component, so add one to each lesson with Edit before confirming');
            return `${parts.join('; ')}.${personalNote(result)}`;
          })}
        >
          Propose lessons from description
        </LoadingButton>
        {item.looksLikeIncident && forgeLlm?.shown && (
          <LoadingButton
            isDisabled={Boolean(busy) || !forgeLlm.available}
            isLoading={busy === 'draftWithForgeLlm'}
            onClick={() => act('draftWithForgeLlm', {}, (result) => result.text)}
          >
            Draft with Forge LLM
          </LoadingButton>
        )}
        <Button isDisabled={Boolean(busy)} onClick={() => setWriting(!writing)}>Write a lesson</Button>
        {canLink && <Button isDisabled={Boolean(busy)} onClick={() => setLinking(!linking)}>Link an existing lesson…</Button>}
      </ButtonGroup>
      {item.looksLikeIncident && forgeLlm?.shown && !forgeLlm.available && forgeLlm.text && (
        <Text><Em>{forgeLlm.text}</Em></Text>
      )}
      {linking && canLink && (
        <LinkLessonForm candidates={candidates} busy={busy} act={act} onClose={() => setLinking(false)} />
      )}
      {writing && (
        <Stack space="space.050">
          <Label labelFor="new-lesson">Lesson</Label>
          <TextArea id="new-lesson" value={draft} onChange={(event) => setDraft(event.target.value)} />
          <ButtonGroup>
            <LoadingButton
              appearance="primary"
              isLoading={busy === 'addLesson'}
              onClick={async () => {
                const result = await act('addLesson', { statement: draft }, (outcome) => `Lesson proposed. Review and confirm it below.${personalNote(outcome)}`);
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
        <LessonCard
          key={lesson.id}
          lesson={lesson}
          provenance={provenance[lesson.id]}
          allowSelfApproval={allowSelfApproval}
          mayRetire={mayRetire}
          busy={busy}
          act={act}
          onEdit={setEditing}
          onReplace={setReplacing}
        />
      ))}
      {linked.length > 0 && (
        <Stack space="space.200">
          <Heading as="h4">Lessons this work item confirms</Heading>
          {linked.map((lesson) => (
            <LessonCard key={lesson.id} lesson={lesson} provenance={provenance[lesson.id]} readOnly busy={busy} act={act} />
          ))}
        </Stack>
      )}
      <ModalTransition>
        {editing && <EditLessonModal lesson={editing} busy={busy} act={act} onClose={() => setEditing(null)} />}
        {replacing && <EditLessonModal lesson={replacing} replacing busy={busy} act={act} onClose={() => setReplacing(null)} />}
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

  // An older read never replaces a newer one on screen: the panel reads again
  // after its buttons and after Jira's change event, and those reads overlap.
  const load = useMemo(() => newerOnly(() => invoke('getPanel'), setPanel), []);

  useEffect(() => {
    load();
  }, [load]);

  // Read again when Jira reports a change of the work item: a transition
  // through the gate that used up an override, a status, a label, a
  // component, a comment. Without it the panel kept its earlier state, such
  // as "Passes once", until the page was reloaded.
  useEffect(() => {
    const subscription = events.on(ISSUE_CHANGED, () => load().catch(() => {}));
    return () => {
      subscription.then((active) => active.unsubscribe()).catch(() => {});
    };
  }, [load]);

  useEffect(() => {
    rovo.isEnabled().then((enabled) => setRovoEnabled(Boolean(enabled))).catch(() => setRovoEnabled(false));
  }, []);

  // Runs a resolver, reloads the panel and then shows the outcome, so a
  // notice never points at what the panel does not show yet
  // (core/panelaction.js). A success callback may answer with
  // { appearance, text } when the resolver did its work but the outcome is
  // not something to show in green.
  const act = async (name, payload, success) => {
    setBusy(name + (payload?.checkId ?? payload?.lessonId ?? ''));
    setNotice(null);
    try {
      const { result, notice } = await runPanelAction({ call: () => invoke(name, payload), reload: load, success });
      if (notice) setNotice(notice);
      // The status in the right-hand column reloads too (core/gatestatus.js).
      events.emit(PANEL_CHANGED).catch(() => {});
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
  const provenance = panel.provenance ?? {};
  const linked = panel.linked ?? [];
  // Lessons this work item could confirm as a further incident: the ones that
  // apply to it and that it does not confirm yet, and under the project scope
  // those from another project whose incident the viewer can see (S2; a
  // lesson this item confirms applies in its project, so it is never one).
  const elsewhere = (panel.elsewhere ?? []).map((lesson) => ({ ...lesson, elsewhere: true }));
  const candidates = [...evaluation.lessons, ...elsewhere].filter((lesson) => !linked.some((other) => other.id === lesson.id));
  return (
    <Stack space="space.300">
      <GateBanner item={item} evaluation={evaluation} lessonScope={panel.settings?.lessonScope} elsewhere={elsewhere.length} />
      <AppAccessWarning item={item} busy={busy} act={act} />
      {evaluation.lessons.length > 0 && item.gateSeenAt === null && (
        <SectionMessage appearance="information" title={NOT_SEEN_TITLE}>
          <Text>{notSeenHint()}</Text>
        </SectionMessage>
      )}
      {notice && (
        <SectionMessage appearance={notice.appearance}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      )}
      <ChecksSection evaluation={evaluation} provenance={provenance} busy={busy} act={act} />
      <PendingLessons pending={panel.pending} />
      <ApprovalSection
        item={item}
        evaluation={evaluation}
        reviewer={panel.reviewer}
        sentBack={panel.sentBack}
        override={panel.override}
        viewerIsProjectAdmin={panel.viewerIsProjectAdmin}
        review={panel.review}
        settings={panel.settings}
        busy={busy}
        act={act}
      />
      {rovoEnabled && evaluation.lessons.length > 0 && (
        <ButtonGroup>
          <Button onClick={() => rovo.open({ ...AGENT, prompt: `Why is ${item.key} blocked, and what is left to do?` }).catch(() => {})}>
            Analyze in Rovo
          </Button>
        </ButtonGroup>
      )}
      <LessonsSection
        item={item}
        sourced={panel.sourced}
        linked={linked}
        candidates={candidates}
        provenance={provenance}
        allowSelfApproval={panel.settings?.allowSelfApproval === true}
        mayRetire={panel.viewerMayRetire === true}
        forgeLlm={panel.forgeLlm}
        busy={busy}
        act={act}
      />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
