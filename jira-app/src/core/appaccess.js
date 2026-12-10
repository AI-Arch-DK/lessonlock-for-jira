// When the app cannot see a work item (decision S1, 2026-11-09). The workflow
// validator reads the work item as the app, since a transition carries no user.
// When Jira refuses that read (403 or 404), the gate blocks every transition it
// is on. What to check is a permission scheme that does not grant the project
// role `atlassian-addons-project-access` Browse projects, and an issue security
// level whose members do not include that role, though neither hid a work item
// from the app in our live checks (README, "Fitting Lessonlock into an existing
// Jira"). An organization's data security policy that blocks apps in the
// project is not this case: there Jira refuses the gated transition itself, in
// its own words, before the gate is asked, and hides the panel (measured on
// 2026-12-09, docs/design/companion-key-false-positives.md). None of these
// texts is shown under such a policy, so they say that it is not the cause
// rather than send the reader to an organization admin. The message names
// what to check instead of "try again in a minute", the panel
// warns before anyone tries, and a person who may edit the work item can send
// the request for access to the project administrators, the Jira
// administrators or both, as a comment of their own on the work item. Pure:
// no Forge imports; jira.js reads the project role, the resolver posts the
// comment.
import { CODES } from './codes.js';

export const APP_ROLE = 'atlassian-addons-project-access';

// The gate's message. It keeps the CHECKS_UNVERIFIABLE code (the companion's
// static outputs and the reason code table know it) and says what to change.
// The panel is offered only "if it is shown": it is added per work item or per
// project, and where it is not there the request goes to a Jira
// administrator, who changes the permission scheme and the security levels.
export const NOT_THE_POLICY =
  'A data security policy is not the cause: where one blocks apps in a project, Jira refuses the transition itself ' +
  'and hides the Lessonlock panel.';

export const unreadableMessage = (key) =>
  `Lessonlock: ${CODES.CHECKS_UNVERIFIABLE}. Lessonlock cannot see ${key} as an app, so the transition is blocked. ` +
  `Check that the project's permission scheme gives the project role ${APP_ROLE} "Browse projects" and that the work ` +
  `item's security level includes that role. ${NOT_THE_POLICY} If the Lessonlock panel is shown on the work item, it ` +
  'can send that request; otherwise ask a Jira administrator.';

// The panel's warning, shown before anyone tries the transition. The panel
// holds no copy of these words: it renders the title and the body from here,
// so the gate and the panel cannot drift apart.
export const UNREADABLE_TITLE = 'Lessonlock cannot see this work item as an app';

export const unreadableWarning = (key) =>
  `Check that the project's permission scheme gives the project role ${APP_ROLE} "Browse projects" and that the work ` +
  `item's security level includes that role, though neither hid a work item from the app in our own checks. ` +
  `${NOT_THE_POLICY} If the workflow has the Lessonlock gate, every gated transition of ${key} is blocked with ` +
  'CHECKS_UNVERIFIABLE until the app can read the work item.';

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
  // The scheme and the levels are what to check. The comment is sent from the
  // panel, which a data security policy would have hidden, so the policy is
  // named once, as not the cause, and nobody is sent to an organization admin.
  if (toJira) {
    asks.push(paragraph(text(
      `Jira administrators: check that this project's permission scheme gives the project role ${APP_ROLE} "Browse ` +
      'projects" (and "Add comments"), and that the security levels of the project\'s work item security scheme ' +
      'include that role.',
    )));
  }
  // Check, not move: no security level hid a work item from the app in our
  // own checks, so moving a work item to a wider level would expose it and
  // most likely change nothing. The permission scheme is a Jira
  // administrator's, so the request goes on to one either way.
  if (toProject) {
    asks.push(paragraph(text(
      'Project administrators: if the work item has a security level, check that the level includes the role ' +
      `${APP_ROLE} (in our own checks no level hid a work item from the app, so do not move it to a wider level for ` +
      'this alone); either way, pass this request on to a Jira administrator, who can check the project\'s ' +
      'permission scheme.',
    )));
  }
  asks.push(paragraph(text(NOT_THE_POLICY)));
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
