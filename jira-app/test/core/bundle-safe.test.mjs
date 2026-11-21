import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The UI Kit bundles are built by webpack, which cannot bundle Node's own
// modules or the Forge packages that only run in a function. Unit tests run
// under Node, where those exist, so a frontend file that reaches one through a
// chain of shared modules passes every test and fails only at deploy
// (2026-11-21: index.jsx → core/appaccess.js → core/evaluate.js →
// node:crypto). This test follows the imports the way the bundler does.

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');
const FRONTEND = join(SRC, 'frontend');
// What a frontend bundle may import from packages; everything else that is
// not relative is checked against the server-side list below.
const BROWSER_PACKAGES = new Set(['react', '@forge/react', '@forge/bridge']);
const isServerSide = (specifier) =>
  specifier.startsWith('node:') || builtinModules.includes(specifier.split('/')[0]) || (specifier.startsWith('@forge/') && !BROWSER_PACKAGES.has(specifier));

// Every module a file pulls in, statically: imports, side-effect imports,
// re-exports and dynamic imports with a literal path.
const SPECIFIER = /(?:^|\n)\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const specifiersOf = (source) => [...source.matchAll(SPECIFIER)].map((match) => match[1] ?? match[2] ?? match[3]);

const resolveRelative = (from, specifier) => {
  const base = resolve(dirname(from), specifier);
  const found = [base, `${base}.js`, `${base}.jsx`, join(base, 'index.js')].find((candidate) => existsSync(candidate) && !candidate.endsWith('/'));
  assert.ok(found, `${relative(SRC, from)} imports ${specifier}, which does not resolve`);
  return found;
};

// The server-side imports reachable from a frontend file, each with the chain
// of modules that leads to it.
const serverSideReach = (entry) => {
  const found = [];
  const seen = new Set();
  const walk = (file, chain) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const specifier of specifiersOf(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('.')) walk(resolveRelative(file, specifier), [...chain, relative(SRC, file)]);
      else if (isServerSide(specifier)) found.push(`${[...chain, relative(SRC, file)].join(' → ')} → ${specifier}`);
    }
  };
  walk(entry, []);
  return found;
};

const entries = readdirSync(FRONTEND).filter((name) => name.endsWith('.jsx')).map((name) => join(FRONTEND, name));

test('the frontend bundles reach no server-side module', () => {
  assert.ok(entries.length >= 3, 'the issue panel, the admin page and the Confluence dialog');
  for (const entry of entries) assert.deepEqual(serverSideReach(entry), [], relative(SRC, entry));
});

test('the walk sees what the bundler sees: a chain through shared modules is caught', () => {
  // gate.js reaches Forge's API through jira.js; resolvers reach Forge SQL.
  assert.ok(serverSideReach(join(SRC, 'gate.js')).some((chain) => chain.endsWith('@forge/api')), 'gate.js → … → @forge/api');
  assert.ok(serverSideReach(join(SRC, 'resolvers/index.js')).some((chain) => /@forge\/sql$/.test(chain)), 'resolvers → … → @forge/sql');
  assert.deepEqual(specifiersOf("import a from './a.js';\nimport {\n  b,\n  c,\n} from '../b.js';\nexport { d } from './d.js';\nimport './e.css';\nconst f = import('./f.js');"),
    ['./a.js', '../b.js', './d.js', './e.css', './f.js']);
});
