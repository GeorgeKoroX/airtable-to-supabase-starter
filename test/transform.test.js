import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeName } from '../src/attachments.js';
import { convert, ident, linkedIds } from '../src/transform.js';

test('blank cells (missing from the API response) become null, false or an empty list', () => {
  assert.equal(convert(undefined, { type: 'text' }), null);
  assert.equal(convert(undefined, { type: 'number' }), null);
  assert.equal(convert(undefined, { type: 'number', default: 0 }), 0);
  assert.equal(convert(undefined, { type: 'date' }), null);
  assert.equal(convert(undefined, { type: 'boolean' }), false);
  assert.deepEqual(convert(undefined, { type: 'tags' }), []);
});

test('values keep a real type', () => {
  assert.equal(convert('  Acme  ', { type: 'text' }), 'Acme');
  assert.equal(convert(12.5, { type: 'number' }), 12.5);
  assert.equal(convert('2026-09-01', { type: 'date' }), '2026-09-01');
  assert.equal(convert(true, { type: 'boolean' }), true);
  assert.deepEqual(convert(['web', 'mobile'], { type: 'tags' }), ['web', 'mobile']);
});

test('bad values fail loudly instead of loading as text', () => {
  assert.throws(() => convert('twelve', { type: 'number' }, 'Tasks rec1 "Hours"'), /Tasks rec1 "Hours".*not a number/);
  assert.throws(() => convert('next week', { type: 'date' }), /not a date/);
});

test('a single-select option with no mapping stops the load', () => {
  const spec = { type: 'enum', values: { Active: 'active' } };
  assert.equal(convert('Active', spec), 'active');
  assert.throws(() => convert('Archived', spec), /option "Archived" has no mapping/);
});

test('linked-record fields are lists of record IDs', () => {
  assert.deepEqual(linkedIds(undefined), []);
  assert.deepEqual(linkedIds(['recA', 'recB']), ['recA', 'recB']);
  assert.throws(() => linkedIds('recA'), /expected a list/);
});

test('only plain identifiers reach SQL', () => {
  assert.equal(ident('project_members'), '"project_members"');
  assert.throws(() => ident('tasks; drop table tasks'), /not a safe SQL identifier/);
});

test('file names are made safe for storage paths', () => {
  assert.equal(safeName('Ordering site brief.pdf'), 'Ordering_site_brief.pdf');
  assert.equal(safeName('../../etc/passwd'), '.._.._etc_passwd');
});
