import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeError } from '../../src/log.js';

test('a logged error keeps codes, never the values a database attaches', () => {
  // The shape spike 01 saw for a duplicate key, with the message a database
  // writes for it; the key here is an account ID.
  const error = Object.assign(new Error('Unknown SQL execution error'), {
    name: 'ForgeSQLError',
    code: 'SQL_EXECUTION_ERROR',
    context: {
      debug: {
        code: 'ER_DUP_ENTRY',
        errno: 1062,
        sqlState: '23000',
        sqlMessage: "Duplicate entry '5be24ad8b1653240376955d2' for key 'PRIMARY'",
        query: 'INSERT INTO personal_data_reports (account_id) VALUES (?)',
      },
      params: ['5be24ad8b1653240376955d2'],
    },
  });
  const logged = describeError(error);
  assert.deepEqual(logged, {
    name: 'ForgeSQLError',
    code: 'SQL_EXECUTION_ERROR',
    message: 'Unknown SQL execution error',
    debug: { code: 'ER_DUP_ENTRY', errno: 1062, sqlState: '23000' },
  });
  assert.ok(!JSON.stringify(logged).includes('5be24ad8b1653240376955d2'));
});

test('other errors: no debug, a long message cut', () => {
  assert.deepEqual(describeError(new TypeError('x'.repeat(400))), { name: 'TypeError', code: undefined, message: 'x'.repeat(300), debug: undefined });
  assert.deepEqual(describeError(undefined), { name: undefined, code: undefined, message: '', debug: undefined });
});
