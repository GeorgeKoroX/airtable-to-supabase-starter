// End-to-end tests against a real Postgres. They need the local demo
// database (npm run db:up) and are skipped when it is not reachable.
// Everything runs in its own schema, so your loaded data is left alone.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { tables } from '../mapping.js';
import { copyAttachments } from '../src/attachments.js';
import '../src/db.js';
import { migrate } from '../src/load.js';
import { sampleSource } from '../src/sample.js';
import { validate } from '../src/validate.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:54329/starter';
const schema = `kit_test_${process.pid}`;
let db;
let available = true;

// A copy of the sample data that a test can change, as if Airtable had been edited.
async function editableSource() {
  const sample = sampleSource();
  const data = {};
  for (const t of tables) data[t.airtable] = structuredClone(await sample.fetchAll(t.airtable));
  return { name: 'edited sample', data, fetchAll: async (name) => data[name] };
}
const count = async (table) => (await db.query(`select count(*)::int as n from ${table}`)).rows[0].n;

before(async () => {
  db = new pg.Client({ connectionString: url });
  try {
    await db.connect();
  } catch {
    available = false;
    return;
  }
  await db.query(`create schema ${schema}; set search_path to ${schema}`);
  await db.query(await readFile(new URL('../schema/001_schema.sql', import.meta.url), 'utf8'));
});

after(async () => {
  if (!available) return;
  await db.query(`drop schema ${schema} cascade`);
  await db.end();
});

test('the schema file can be applied twice', async (t) => {
  if (!available) return t.skip('no database');
  await db.query(await readFile(new URL('../schema/001_schema.sql', import.meta.url), 'utf8'));
});

test('first load passes all three validation layers', async (t) => {
  if (!available) return t.skip('no database');
  const { summary, warnings } = await migrate({ db, source: sampleSource(), tables });
  assert.deepEqual(summary.map((s) => [s.table, s.inserted, s.updated]), [
    ['clients', 4, 0], ['people', 5, 0], ['projects', 8, 0], ['tasks', 16, 0],
  ]);
  assert.deepEqual(warnings, []);
  const report = await validate({ db, source: sampleSource(), tables });
  assert.ok(report.ok, JSON.stringify(report.checks.filter((c) => !c.ok)));
});

test('values land with real types', async (t) => {
  if (!available) return t.skip('no database');
  const { rows } = await db.query(
    `select p.status::text, p.start_date::text, p.budget_hours, p.tags, c.name as client
     from projects p join clients c on c.id = p.client_id where p.legacy_id = 'recPRJ00000000001'`,
  );
  assert.deepEqual(rows[0], {
    status: 'in_progress', start_date: '2026-09-01', budget_hours: 120, tags: ['web', 'e-commerce'], client: 'Northwind Bakery',
  });
});

test('running again creates no duplicates and keeps every uuid', async (t) => {
  if (!available) return t.skip('no database');
  const before = (await db.query('select legacy_id, id from projects order by 1')).rows;
  const { summary } = await migrate({ db, source: sampleSource(), tables });
  assert.deepEqual(summary.map((s) => [s.inserted, s.updated]), [[0, 4], [0, 5], [0, 8], [0, 16]]);
  assert.deepEqual((await db.query('select legacy_id, id from projects order by 1')).rows, before);
  assert.equal(await count('project_members'), 12);
});

test('edits made in Airtable arrive on the next run', async (t) => {
  if (!available) return t.skip('no database');
  const source = await editableSource();
  const project = source.data.Projects[0];
  project.fields.Name = 'Online ordering site v2';
  project.fields.Client = ['recCLT00000000002']; // moved to another client
  project.fields.Team = ['recPPL00000000005']; // team replaced
  source.data.Clients[0].fields['Project Count'] = 1;
  source.data.Clients[1].fields['Project Count'] = 3;
  source.data.Tasks.push({ id: 'recTSKNEW00000001', fields: { Title: 'New task', Project: [project.id], Hours: 2 } });
  project.fields['Hours Logged'] += 2;
  project.fields['Hours Remaining'] -= 2;

  await migrate({ db, source, tables });
  const { rows } = await db.query(
    `select p.name, c.legacy_id as client, array_agg(pe.legacy_id) as team
     from projects p join clients c on c.id = p.client_id
     join project_members m on m.project_id = p.id join people pe on pe.id = m.person_id
     where p.legacy_id = $1 group by 1, 2`,
    [project.id],
  );
  assert.deepEqual(rows[0], { name: 'Online ordering site v2', client: 'recCLT00000000002', team: ['recPPL00000000005'] });
  assert.equal(await count('tasks'), 17);
  const report = await validate({ db, source, tables });
  assert.ok(report.ok, JSON.stringify(report.checks.filter((c) => !c.ok)));
});

test('validation catches a lost row, a broken link and a wrong rollup', async (t) => {
  if (!available) return t.skip('no database');
  await migrate({ db, source: sampleSource(), tables, prune: true });
  await db.query('begin');
  try {
    await db.query(`delete from tasks where legacy_id = 'recTSK00000000016'`);
    await db.query(`update tasks set project_id = null where legacy_id = 'recTSK00000000001'`);
    await db.query(`delete from project_members where project_id = (select id from projects where legacy_id = 'recPRJ00000000002')`);
    const report = await validate({ db, source: sampleSource(), tables });
    const failed = report.checks.filter((c) => !c.ok).map((c) => c.name);
    assert.equal(report.ok, false);
    assert.deepEqual(failed.sort(), [
      '"Hours Logged" = project_summary.hours_logged',
      '"Hours Remaining" = project_summary.hours_remaining',
      'project_members (projects <-> people)',
      'tasks',
      'tasks.project_id -> projects',
    ]);
    const link = report.checks.find((c) => c.name === 'tasks.project_id -> projects');
    assert.deepEqual(link.detail, ['missing in Postgres: recTSK00000000001 -> recPRJ00000000001']);
  } finally {
    await db.query('rollback');
  }
});

test('records deleted in Airtable stay unless --prune is used', async (t) => {
  if (!available) return t.skip('no database');
  const source = await editableSource();
  source.data.Tasks = source.data.Tasks.filter((r) => r.id !== 'recTSK00000000016');

  await migrate({ db, source, tables });
  assert.equal(await count('tasks'), 16, 'kept without --prune');
  assert.equal((await validate({ db, source, tables })).ok, false, 'and validation flags the difference');

  const { summary } = await migrate({ db, source, tables, prune: true });
  assert.equal(summary.find((s) => s.table === 'tasks').deleted, 1);
  assert.equal(await count('tasks'), 15);
  assert.ok((await validate({ db, source, tables })).ok);
});

test('--prune refuses to empty a table when Airtable returns nothing', async (t) => {
  if (!available) return t.skip('no database');
  const source = await editableSource();
  source.data.People = [];
  await assert.rejects(migrate({ db, source, tables, prune: true }), /refusing to delete them all/);
  assert.equal(await count('people'), 5, 'the failed run was rolled back');
});

test('a failure half way leaves the database untouched', async (t) => {
  if (!available) return t.skip('no database');
  const source = await editableSource();
  source.data.Clients[0].fields.Name = 'Should not be saved';
  source.data.Tasks[3].fields.Status = 'Blocked'; // an option with no mapping
  await assert.rejects(migrate({ db, source, tables }), /option "Blocked" has no mapping/);
  const { rows } = await db.query(`select name from clients where legacy_id = 'recCLT00000000001'`);
  assert.equal(rows[0].name, 'Northwind Bakery');
});

test('a link to a record that was not loaded is reported as a warning', async (t) => {
  if (!available) return t.skip('no database');
  const source = await editableSource();
  source.data.Tasks[0].fields.Assignee = ['recGHOST000000001'];
  const { warnings } = await migrate({ db, source, tables });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /"Assignee" points to recGHOST000000001, which was not loaded/);
  await migrate({ db, source: sampleSource(), tables, prune: true });
});

test('attachments are copied to storage once, then skipped', async (t) => {
  if (!available) return t.skip('no database');
  // A stand-in for both the expiring Airtable file URL and Supabase Storage.
  const uploads = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === 'GET') return res.writeHead(200).end('PDF-BYTES');
    if (req.url === '/storage/v1/bucket') return res.writeHead(400).end('{"statusCode":"409","error":"Duplicate","message":"The resource already exists"}');
    if (req.headers.authorization !== 'Bearer service-key') return res.writeHead(401).end('nope');
    uploads.push({ url: req.url, type: req.headers['content-type'], body: Buffer.concat(chunks).toString() });
    res.writeHead(200).end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const source = await editableSource();
    source.data.Projects[0].fields.Brief[0].url = `${base}/download/brief.pdf`;
    const options = { db, source, tables, supabaseUrl: base, serviceKey: 'service-key', bucket: 'attachments' };

    assert.deepEqual(await copyAttachments(options), { copied: 1, skipped: 0 });
    assert.deepEqual(uploads, [{
      url: '/storage/v1/object/attachments/projects/recPRJ00000000001/attBRF00000000001/Ordering_site_brief.pdf',
      type: 'application/pdf',
      body: 'PDF-BYTES',
    }]);
    const { rows } = await db.query(
      `select f.filename, f.size_bytes, p.legacy_id as project from project_files f join projects p on p.id = f.project_id`,
    );
    assert.deepEqual(rows, [{ filename: 'Ordering site brief.pdf', size_bytes: 9, project: 'recPRJ00000000001' }]);

    assert.deepEqual(await copyAttachments(options), { copied: 0, skipped: 1 });
    assert.equal(uploads.length, 1);
    const files = (await validate({ db, source, tables })).checks.find((c) => c.name === 'project_files');
    assert.deepEqual([files.expected, files.actual, files.ok, files.note], [1, 1, true, undefined]);
  } finally {
    server.close();
  }
});
