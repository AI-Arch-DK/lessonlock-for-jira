// When the app cannot see a work item (decision S1, 2026-11-09). The workflow
// validator reads the work item as the app, since a transition carries no user.
// When Jira refuses that read (403 or 404), the gate blocks every transition it
// is on. The cause known to block apps is an organization's data security
// policy that blocks apps in the project, so the texts name it first. A
// permission scheme that does not grant the project role
// `atlassian-addons-project-access` Browse projects, or an issue security level
// whose members do not include that role, is the other thing to check, though
// neither hid a work item from the app in our live checks (README, "Fitting
// Lessonlock into an existing Jira"). The message names the cause instead of
// "try again in a minute", the panel
// warns before anyone tries, and a person who may edit the work item can send
// the request for access to the project administrators, the Jira
// administrators or both, as a comment of their own on the work item. Pure:
// no Forge imports; jira.js reads the project role, the resolver posts the
// comment.
import { CODES } from './codes.js';

export const APP_ROLE = 'atlassian-addons-project-access';

// The gate's message. It keeps the CHECKS_UNVERIFIABLE code (the companion's
// static outputs and the reason code table know it) and says what to change.
// The panel is offered only "if it is shown": under a data security policy,
// the cause we know of, Jira hides the app's panel in the project, so the
// request cannot come from there and goes to an organization admin.
export const unreadableMessage = (key) =>
  `Lessonlock: ${CODES.CHECKS_UNVERIFIABLE}. Lessonlock cannot see ${key} as an app, so the transition is blocked. ` +
  'Ask an organization admin whether a data security policy blocks apps in this project (Atlassian Administration → ' +
  `Security → Data security policy). Also check that the project's permission scheme gives the project role ${APP_ROLE} ` +
  '"Browse projects" and that the work item\'s security level includes that role. If the Lessonlock panel is shown on ' +
  'the work item, it can send that request; otherwise ask an organization admin.';

// The panel's warning, shown before anyone tries the transition. The panel
// holds no copy of these words: it renders the title and the body from here,
// so the gate and the panel cannot drift apart.
export const UNREADABLE_TITLE = 'Lessonlock cannot see this work item as an app';

export const unreadableWarning = (key) =>
  'The cause we know of is an organization\'s data security policy that blocks apps in this project ' +
  '(Atlassian Administration → Security → Data security policy). Also check that the project\'s permission scheme ' +
  `gives the project role ${APP_ROLE} "Browse projects" and that the work item's security level includes that ` +
  `role, though neither hid a work item from the app in our own checks. If the workflow has the Lessonlock gate, ` +
  `every gated transition of ${key} is blocked with CHECKS_UNVERIFIABLE until that changes.`;

// Who the request goes to. The project administrators can change the work
// item's security level (or ask on); the Jira administrators change the
// permission scheme and the security scheme's levels.
export const RECIPIENTS = Object.freeze({
  project: 'the project administrators',
  jira: 'the Jira administrators',
  both: 'the project and the Jira administrators',
});

export const parseRecipients = (value) => (typeof value === 'string' && Object.hasOwn(RECIPIENTS, value) ? value : null);

export const askProject = (recipients) => recipients === 'project' || recipients === 'both';
export const askJira = (recipients) => recipients === 'jira' || recipients === 'both';

const text = (value, marks) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const mention = (accountId) => ({ type: 'mention', attrs: { id: accountId } });
const paragraph = (...content) => ({ type: 'paragraph', content });

// The comment, in Atlassian Document Format, posted as the person who asks.
// projectAdmins: the account IDs of the project role Administrators, as the
// app could read them (an empty list when it could not, or when the request
// does not go to them); they are mentioned so that Jira notifies them. The
// Jira administrators cannot be looked up without the scope `read:jira-user`,
// so they are addressed by role.
export const accessRequestComment = ({ key, recipients, projectAdmins = [] }) => {
  const toProject = askProject(recipients);
  const toJira = askJira(recipients);
  const admins = toProject ? [...new Set(projectAdmins.filter((id) => typeof id === 'string' && id))] : [];
  const address = [];
  if (admins.length) {
    address.push(text('Project administrators '));
    admins.forEach((id, index) => {
      if (index) address.push(text(' '));
      address.push(mention(id));
    });
    if (toJira) address.push(text(' and Jira administrators'));
  } else if (toProject && toJira) {
    address.push(text('Project administrators and Jira administrators'));
  } else if (toProject) {
    address.push(text('Project administrators'));
  } else {
    address.push(text('Jira administrators'));
  }
  address.push(text(': '));
  address.push(text('Lessonlock cannot see this work item as an app', [{ type: 'strong' }]));
  address.push(text(`, so the Lessonlock gate blocks the transitions of ${key} with CHECKS_UNVERIFIABLE.`));
  const asks = [];
  // The data security policy first, as in the gate's message: it is the cause
  // known to block apps; the scheme and the levels are what to check as well.
  if (toJira) {
    asks.push(paragraph(text(
      'Jira administrators: ask an organization admin whether a data security policy blocks apps in this project ' +
      '(Atlassian Administration → Security → Data security policy). Also check that this project\'s permission scheme ' +
      `gives the project role ${APP_ROLE} "Browse projects" (and "Add comments"), and that the security levels of the ` +
      'project\'s work item security scheme include that role.',
    )));
  }
  // Sent to the project administrators alone, the request has no Jira
  // administrators' paragraph to name the policy first, so it says it before
  // their own: they can only pass it on, and must know that it comes first.
  if (toProject && !toJira) {
    asks.push(paragraph(text(
      'The cause we know of is an organization\'s data security policy that blocks apps in this project ' +
      '(Atlassian Administration → Security → Data security policy), which only an organization admin can change.',
    )));
  }
  // Check, not move: no security level hid a work item from the app in our
  // own checks, so moving a work item to a wider level would expose it and
  // most likely change nothing. The request goes on to the policy either way.
  if (toProject) {
    asks.push(paragraph(text(
      'Project administrators: if the work item has a security level, check that the level includes the role ' +
      `${APP_ROLE} (in our own checks no level hid a work item from the app, so do not move it to a wider level for ` +
      'this alone); either way, pass this request on to a Jira administrator, who can ask an organization admin ' +
      'whether a data security policy blocks apps in this project.',
    )));
  }
  return {
    type: 'doc',
    version: 1,
    content: [
      paragraph(...address),
      ...asks,
      paragraph(text('Sent from the Lessonlock panel. Lessonlock checks every transition live; the gate opens as soon as the app can read the work item.', [{ type: 'em' }])),
    ],
  };
};
