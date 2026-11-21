// Jira work item keys a pull request names. Bitbucket itself links work items
// the same way: from the source branch name, the title, the description and
// the commit messages. Keys are upper-case project key, dash, number. The
// number ends at anything but a letter or a digit: "_" is a word character, so
// a closing \b would miss PAY-48 in the branch "feature/PAY-48_add_index" and
// let that pull request pass as naming no work item.
const KEY = /\b([A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,9})(?![A-Za-z0-9])/g;
export const MAX_KEYS = 20;

// Branch names are often lower-case ("feature/pay-48-index"); Jira keys are
// not, so the branch is upper-cased before matching, the texts are not.
export const keysIn = (text, { caseless = false } = {}) => {
  if (typeof text !== 'string' || !text) return [];
  const source = caseless ? text.toUpperCase() : text;
  return [...source.matchAll(KEY)].map((match) => match[1]);
};

// Keys from every source, in order of first appearance, without duplicates,
// at most MAX_KEYS. `more` says whether anything was cut.
export const collectKeys = ({ branch, title, description, commitMessages = [] }) => {
  const seen = new Set();
  const keys = [];
  const add = (found) => {
    for (const key of found) {
      if (seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
  };
  add(keysIn(branch, { caseless: true }));
  add(keysIn(title));
  add(keysIn(description));
  for (const message of commitMessages) add(keysIn(message));
  return { keys: keys.slice(0, MAX_KEYS), more: keys.length > MAX_KEYS };
};
