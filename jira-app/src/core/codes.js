// The gate's reason codes, in a module that imports nothing: the issue panel
// needs them too, and a UI Kit bundle cannot take what core/evaluate.js
// imports (node:crypto, for the stamp hash). test/core/bundle-safe.test.mjs
// keeps every frontend import chain free of server-side modules.

export const CODES = Object.freeze({
  NO_LESSONS: 'NO_LESSONS',
  CLEARED: 'CLEARED',
  KNOWLEDGE_CHANGED: 'KNOWLEDGE_CHANGED',
  SCOPE_CHANGED: 'SCOPE_CHANGED',
  CHECKS_OPEN: 'CHECKS_OPEN',
  APPROVAL_MISSING: 'APPROVAL_MISSING',
  EVIDENCE_CHANGED: 'EVIDENCE_CHANGED',
  CHECKS_UNVERIFIABLE: 'CHECKS_UNVERIFIABLE',
  // A project admin let this work item through one transition despite the
  // block (SCOPE stretch 8, core/override.js).
  OVERRIDDEN: 'OVERRIDDEN',
});

// The blocks a project admin may override. Not CHECKS_UNVERIFIABLE: when the
// data cannot be read, neither can the override.
export const OVERRIDABLE = Object.freeze(new Set([
  CODES.KNOWLEDGE_CHANGED, CODES.SCOPE_CHANGED, CODES.CHECKS_OPEN, CODES.APPROVAL_MISSING, CODES.EVIDENCE_CHANGED,
]));
