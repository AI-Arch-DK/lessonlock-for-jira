import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intersects, normalizeComponent, normalizeComponents } from '../../src/core/components.js';

test('component names are compared after normalisation', () => {
  assert.equal(normalizeComponent('  Payments   DB '), 'payments db');
  assert.equal(normalizeComponent(''), null);
  assert.equal(normalizeComponent('   '), null);
  assert.equal(normalizeComponent(42), null);
  assert.equal(normalizeComponent('x'.repeat(256)), null);
});

test('lists accept Jira component objects, drop duplicates and sort', () => {
  const list = normalizeComponents([{ id: '10001', name: 'Payments-DB' }, 'payments-db', { name: 'API' }, null, { name: '' }]);
  assert.deepEqual(list, ['api', 'payments-db']);
  assert.deepEqual(normalizeComponents(undefined), []);
});

test('intersects', () => {
  assert.equal(intersects(['a', 'b'], ['c', 'b']), true);
  assert.equal(intersects(['a'], []), false);
});
