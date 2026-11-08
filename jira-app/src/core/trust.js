// Trusting a declared internal model (decision N, N2; docs/design/model-trust.md).
// An MCP client may declare the route of its model (N1, core/declared.js).
// Lessonlock cannot check that, so a declaration on its own changes nothing.
// Two switches per project, both off by default, let an admin widen what a
// declared internal model gets:
//   internal  — "MCP clients that declare an internal model": a route of
//               class internal (org-internal) or local (host-local) gets the
//               Rovo agent's row of the disclosure and drafting matrices;
//   hostLocal — "Drafts by a model on the user's machine": at SEALED, a route
//               of class local may draft, and only with the first switch on.
// The policy never raises a privacy level and never replaces the caller
// anywhere but in the matrix lookups: tool names, refusals and the audit
// client stay MCP.
import { routeClass } from './declared.js';
import { CALLERS, disclosureFor } from './disclosure.js';
import { draftingAllowed } from './draft.js';

export const TRUST_KINDS = Object.freeze({ internal: 'internal', hostLocal: 'hostLocal' });
// The values an audit entry records in `widened`.
export const WIDENED = Object.freeze({ INTERNAL: 'internal', HOST_LOCAL: 'host-local' });

const on = (map, projectId) => Boolean(projectId) && map?.[projectId] === true;

const isInternal = (route) => ['internal', 'local'].includes(routeClass(route));

// Whether a status answer for this route is widened: the first switch must be
// on in every project the answer involves (the work item's and those of the
// incidents whose lessons it would disclose). A project that could not be
// read (null) counts as off, so does an empty list.
export const widenedStatus = ({ route, projectIds, policy }) =>
  isInternal(route) && projectIds.length > 0 && projectIds.every((projectId) => on(policy?.internal, projectId));

// How drafting from an incident is widened for this route at this level, or
// null. Only the incident's project counts: the drafts are stored there.
//   OPEN, FILTERED — the first switch and an internal route: WIDENED.INTERNAL;
//   SEALED         — both switches and a local route: WIDENED.HOST_LOCAL.
export const draftingWidened = ({ route, level, projectId, policy }) => {
  if (!on(policy?.internal, projectId) || !isInternal(route)) return null;
  if (level === 'OPEN' || level === 'FILTERED') return WIDENED.INTERNAL;
  if (level === 'SEALED' && routeClass(route) === 'local' && on(policy?.hostLocal, projectId)) return WIDENED.HOST_LOCAL;
  return null;
};

// The status decision for a caller: the matrix row is the Rovo agent's only
// for an MCP request the policy widens. `widened` is set only when that row
// changes the decision (at OPEN both rows send the full status), so the audit
// never credits the policy with what the client would have got anyway.
export const statusDecision = ({ caller, level, route, projectIds, policy }) => {
  const plain = disclosureFor(caller, level);
  if (caller !== CALLERS.MCP || !widenedStatus({ route, projectIds, policy })) return { decision: plain, widened: null };
  const wide = disclosureFor(CALLERS.ROVO, level);
  return wide === plain ? { decision: plain, widened: null } : { decision: wide, widened: WIDENED.INTERNAL };
};

// Whether an AI client may read an incident's text and draft lessons on it,
// and whether the admin's policy is what allows it (same rule as above:
// `widened` only when the plain answer would be a refusal).
export const draftingDecision = ({ caller, level, route, projectId, policy }) => {
  if (draftingAllowed(level, caller)) return { allowed: true, widened: null };
  if (caller !== CALLERS.MCP) return { allowed: false, widened: null };
  const widened = draftingWidened({ route, level, projectId, policy });
  return widened ? { allowed: true, widened } : { allowed: false, widened: null };
};

// The policy for one project as the admin page shows it.
export const projectTrust = (policy, projectId) => ({
  trustInternal: on(policy?.internal, projectId),
  trustHostLocal: on(policy?.hostLocal, projectId),
});
