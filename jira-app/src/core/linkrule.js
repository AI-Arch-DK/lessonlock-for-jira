// "Link" rules (SCOPE stretch 5, 2026-11-09): a confirmed lesson can require a
// work item to be linked, by a given link type and direction, to a work item
// of a given type (a rollback plan, say). This module decides which links the
// lesson form offers, what a rule is named, and whether the work item has such
// a link. Pure: no Forge imports; jira.js reads the link types, the work item
// types and the work item's links, service.js passes them in.
//
// A link rule is a FIELD_RULE with rule.type 'link', like label and field
// rules: rule_json { type: 'link', linkTypeId, linkTypeName, direction,
// linkLabel, targetTypeId, targetTypeName }. IDs decide; names are for people
// and always come from Jira, never from the browser.

const ID = /^\d{1,18}$/;
const DIRECTIONS = new Set(['outward', 'inward']);

const clean = (value) => (typeof value === 'string' ? value.trim() : '');
// An ID or a key as text: a number reads as its digits; anything else is ''.
const textOf = (value) => (typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');

// The lesson form's choices: one per direction of each link type ("blocks",
// "is blocked by"), one when both directions read the same ("relates to"),
// which then matches a link either way. From /rest/api/3/issueLinkType.
export const linkOptions = (linkTypes) => {
  const options = [];
  for (const type of Array.isArray(linkTypes) ? linkTypes : []) {
    const id = String(type?.id ?? '');
    const name = clean(type?.name);
    const outward = clean(type?.outward);
    const inward = clean(type?.inward);
    if (!ID.test(id) || !name || !outward || !inward) continue;
    if (outward.toLowerCase() === inward.toLowerCase()) {
      options.push({ linkTypeId: id, linkTypeName: name, direction: null, linkLabel: outward });
    } else {
      options.push({ linkTypeId: id, linkTypeName: name, direction: 'outward', linkLabel: outward });
      options.push({ linkTypeId: id, linkTypeName: name, direction: 'inward', linkLabel: inward });
    }
  }
  return options.sort((left, right) => left.linkLabel.localeCompare(right.linkLabel) || left.linkTypeName.localeCompare(right.linkTypeName));
};

// The value of an option in the form's select, and back.
export const linkOptionValue = ({ linkTypeId, direction }) => `${linkTypeId}:${direction ?? 'any'}`;

// The work item types a link may have to reach, by name, from
// /rest/api/3/issuetype (the whole site: a lesson is scoped by components,
// not by project). Types with the same name in several projects stay apart.
export const targetTypeOptions = (issueTypes) => {
  const seen = new Set();
  return (Array.isArray(issueTypes) ? issueTypes : [])
    .map((type) => ({ id: String(type?.id ?? ''), name: clean(type?.name) }))
    .filter((type) => ID.test(type.id) && type.name && !seen.has(type.id) && seen.add(type.id))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
};

export const linkRuleTitle = ({ linkLabel, targetTypeName }) =>
  targetTypeName ? `Linked to a work item of type ${targetTypeName} (${linkLabel})` : `Has a "${linkLabel}" link`;

// Words for the panel when the link is missing.
export const linkRuleHint = ({ linkLabel, targetTypeName }) =>
  targetTypeName
    ? `Link a work item of type ${targetTypeName} to this one (${linkLabel}); the check reads the links live.`
    : `Add a "${linkLabel}" link to this work item; the check reads the links live.`;

// A link rule as the browser sent it: IDs only ({ linkTypeId, direction,
// targetTypeId }). Returns the rule to resolve, or null when it is not one.
export const parseLinkRule = (link) => {
  const linkTypeId = String(link?.linkTypeId ?? '');
  const direction = link?.direction ?? null;
  const targetTypeId = link?.targetTypeId === undefined || link?.targetTypeId === null || link?.targetTypeId === '' ? null : String(link.targetTypeId);
  if (!ID.test(linkTypeId) || (direction !== null && !DIRECTIONS.has(direction)) || (targetTypeId !== null && !ID.test(targetTypeId))) return null;
  return { type: 'link', linkTypeId, direction, targetTypeId };
};

// Checks as the panel sent them, with every link rule matched against the
// site's link types and work item types: names, the direction's words and the
// check's title come from Jira. Returns { ok: true, checks } or
// { ok: false, message }.
export const resolveLinkRules = (checks, linkTypes, issueTypes) => {
  const options = new Map(linkOptions(linkTypes).map((option) => [linkOptionValue(option), option]));
  const targets = new Map(targetTypeOptions(issueTypes).map((type) => [type.id, type]));
  const resolved = [];
  for (const check of checks ?? []) {
    if (check?.kind !== 'FIELD_RULE' || check.rule?.type !== 'link') {
      resolved.push(check);
      continue;
    }
    const option = options.get(linkOptionValue(check.rule));
    if (!option) return { ok: false, message: 'Choose a link from the list: this one does not exist here.' };
    const target = check.rule.targetTypeId ? targets.get(check.rule.targetTypeId) : null;
    if (check.rule.targetTypeId && !target) return { ok: false, message: 'Choose a work item type from the list: this one does not exist here.' };
    const rule = {
      type: 'link',
      linkTypeId: option.linkTypeId,
      linkTypeName: option.linkTypeName,
      direction: option.direction,
      linkLabel: option.linkLabel,
      targetTypeId: target?.id ?? null,
      targetTypeName: target?.name ?? null,
    };
    resolved.push({ kind: 'FIELD_RULE', title: linkRuleTitle(rule), rule });
  }
  return { ok: true, checks: resolved };
};

// Whether any check of the lessons is a link rule: the work item's links are
// then read (one more field, asked for only then).
export const hasLinkRules = (lessons) =>
  (lessons ?? []).some((lesson) => (lesson.checks ?? []).some((check) => check.kind === 'FIELD_RULE' && check.rule?.type === 'link'));

// The links of a work item as Jira returns them (fields.issuelinks), one entry
// per link: its type, which side the other work item is on, and that work
// item's type. "outward" means this work item <outward words> the other one
// ("PAY-48 blocks PAY-50"). Entries wrapped as { add: … } (the shape of an
// edit) are read the same way. Anything else is skipped.
export const normalizeLinks = (issuelinks) =>
  (Array.isArray(issuelinks) ? issuelinks : [])
    .map((entry) => (entry && typeof entry === 'object' && entry.add && typeof entry.add === 'object' ? entry.add : entry))
    .map((link) => {
      const typeId = String(link?.type?.id ?? '');
      const other = link?.outwardIssue ?? link?.inwardIssue ?? null;
      if (!other || typeof other !== 'object' || Array.isArray(other)) return null;
      // A link names the work item at its other end, by ID or by key; one that
      // names neither is not a link (TD-LL-028, 2026-12-11).
      const otherId = textOf(other.id);
      const otherKey = textOf(other.key);
      if (!otherId && !otherKey) return null;
      return {
        typeId,
        typeName: clean(link?.type?.name),
        direction: link.outwardIssue ? 'outward' : 'inward',
        otherRef: otherId || otherKey,
        otherId,
        otherKey,
        otherTypeId: other.fields?.issuetype?.id === undefined ? null : String(other.fields.issuetype.id),
      };
    })
    .filter(Boolean);

// Whether the links satisfy the rule. A link whose type is named but not
// numbered (an edit that gives only the name) matches by name. A rule's
// direction is null for either side (parseLinkRule); any other value that is
// not the link's side matches nothing, an empty string included.
export const evaluateLinkRule = (rule, issuelinks) => {
  if (!ID.test(String(rule?.linkTypeId ?? ''))) return { passed: false, reason: 'UNKNOWN_RULE' };
  const passed = normalizeLinks(issuelinks).some((link) =>
    (link.typeId ? link.typeId === rule.linkTypeId : Boolean(link.typeName) && link.typeName === rule.linkTypeName) &&
    (rule.direction === null || rule.direction === undefined || link.direction === rule.direction) &&
    (!rule.targetTypeId || link.otherTypeId === rule.targetTypeId));
  return { passed, reason: passed ? null : 'LINK_MISSING' };
};

// Links set on the transition screen are added to the stored ones: a screen
// adds links, it does not remove them. Entries that name the same other work
// item by the same type and direction count once, also when one names it by
// ID and the other by key.
export const mergeLinks = (stored, added) => {
  const list = [...(Array.isArray(stored) ? stored : []), ...(Array.isArray(added) ? added : added && typeof added === 'object' ? [added] : [])];
  const seen = new Set();
  return list.filter((entry) => {
    const [link] = normalizeLinks([entry]);
    if (!link) return false;
    const base = `${link.typeId || link.typeName}|${link.direction}|`;
    const keys = [link.otherId && `${base}id:${link.otherId}`, link.otherKey && `${base}key:${link.otherKey.toUpperCase()}`].filter(Boolean);
    if (keys.some((key) => seen.has(key))) return false;
    keys.forEach((key) => seen.add(key));
    return true;
  });
};

// The other ends whose work item type the links do not carry (a link added on
// the transition screen may name only the other work item): service.js reads
// their types as the app and fills them in with withTargetTypes.
export const linksWithoutTargetType = (issuelinks) =>
  [...new Set(normalizeLinks(issuelinks).filter((link) => link.otherRef && link.otherTypeId === null).map((link) => link.otherRef))];

export const withTargetTypes = (issuelinks, typeByRef) =>
  (Array.isArray(issuelinks) ? issuelinks : []).map((entry) => {
    const link = entry?.add && typeof entry.add === 'object' ? entry.add : entry;
    const side = link?.outwardIssue ? 'outwardIssue' : link?.inwardIssue ? 'inwardIssue' : null;
    if (!side) return entry;
    const other = link[side];
    const typeId = typeByRef.get(String(other?.id ?? other?.key ?? ''));
    if (!typeId || other?.fields?.issuetype?.id !== undefined) return entry;
    return { ...link, [side]: { ...other, fields: { ...other.fields, issuetype: { id: typeId } } } };
  });
