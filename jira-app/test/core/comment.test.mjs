import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { commentPayload } from '../../src/core/comment.js';

test('every comment Lessonlock adds is internal in a service desk project', () => {
  const body = { type: 'doc', version: 1, content: [] };
  assert.deepEqual(commentPayload(body), { body, properties: [{ key: 'sd.public.comment', value: { internal: true } }] });
  // Both calls that add a comment send that payload, and nothing else posts one.
  const source = readFileSync(new URL('../../src/jira.js', import.meta.url), 'utf8');
  assert.equal((source.match(/\/comment`, \{\n\s+method: 'POST'/g) ?? []).length, 2);
  assert.equal((source.match(/body: JSON\.stringify\(commentPayload\(body\)\)/g) ?? []).length, 2);
});
