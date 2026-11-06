// Lessons are scoped to Jira component *names*, not IDs: an incident and the
// change it should protect usually live in different projects, and each project
// has its own component IDs. Names are compared after normalisation, so
// "Payments DB", " payments  db " and "payments db" are the same component.

const MAX_COMPONENT_LENGTH = 255;

// Returns the normalised name, or null when nothing usable is left.
export const normalizeComponent = (name) => {
  if (typeof name !== 'string') return null;
  const normalized = name.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalized || normalized.length > MAX_COMPONENT_LENGTH) return null;
  return normalized;
};

// Normalises a list (strings or Jira component objects with a `name`), drops
// empty entries and duplicates, and sorts it so stamps compare reliably.
export const normalizeComponents = (list) => {
  const names = (Array.isArray(list) ? list : [])
    .map((entry) => normalizeComponent(typeof entry === 'string' ? entry : entry?.name))
    .filter(Boolean);
  return [...new Set(names)].sort();
};

// True when the two lists share at least one component.
export const intersects = (left, right) => {
  const set = new Set(right);
  return left.some((name) => set.has(name));
};
