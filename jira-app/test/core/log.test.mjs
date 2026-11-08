import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeError, maskMessage } from '../../src/log.js';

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

test('the message never carries a quoted value or an ID', () => {
  const duplicate = new Error("Duplicate entry '5b10a2844c20165700ede21g' for key 'personal_data_reports.PRIMARY'");
  assert.equal(describeError(duplicate).message, "Duplicate entry '<value>' for key '<value>'");
  assert.equal(
    maskMessage('Account c0ffee00c0ffee00c0ffee00c0ffee00 could not be read; see "issue 10003"'),
    'Account <id> could not be read; see "<value>"',
  );
  assert.equal(maskMessage('Unknown SQL execution error'), 'Unknown SQL execution error');
  assert.equal(maskMessage('Jira answered 404 when reading a work item'), 'Jira answered 404 when reading a work item');
  assert.equal(maskMessage(undefined), '');
});

test('other errors: no debug, a long message cut', () => {
  assert.deepEqual(describeError(new TypeError('word '.repeat(80))), { name: 'TypeError', code: undefined, message: 'word '.repeat(60), debug: undefined });
  assert.deepEqual(describeError(undefined), { name: undefined, code: undefined, message: '', debug: undefined });
});
