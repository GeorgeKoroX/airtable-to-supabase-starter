#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tables } from '../mapping.js';
import { airtableSource } from './airtable.js';
import { copyAttachments } from './attachments.js';
import { connect } from './db.js';
import { migrate } from './load.js';
import { sampleSource } from './sample.js';
import { validate } from './validate.js';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const [command, ...flags] = process.argv.slice(2);
const useSample = flags.includes('--sample');
const log = (line) => console.log(line);

function source() {
  if (useSample) return sampleSource();
  return airtableSource({ token: process.env.AIRTABLE_TOKEN, baseId: process.env.AIRTABLE_BASE_ID, log });
}

const commands = {
  async schema(db) {
    const dir = fileURLToPath(new URL('../schema/', import.meta.url));
    for (const file of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      await db.query(await readFile(dir + file, 'utf8'));
      log(`applied ${file}`);
    }
  },

  async migrate(db) {
    const from = source();
    log(`Loading from ${from.name}\n`);
    const { summary, warnings } = await migrate({ db, source: from, tables, prune: flags.includes('--prune'), log });
    log('');
    for (const row of summary) {
      log(`${row.table.padEnd(18)} ${String(row.inserted).padStart(6)} new ${String(row.updated).padStart(6)} updated ${String(row.deleted).padStart(6)} deleted`);
    }
    if (warnings.length) {
      log(`\n${warnings.length} warning(s):`);
      for (const warning of warnings) log(`  - ${warning}`);
    }
    log('\nLoaded. Now run the validation.');
  },

  async validate(db) {
    const from = source();
    log(`Comparing ${from.name} with Postgres\n`);
    const { ok, checks } = await validate({ db, source: from, tables });
    checks.sort((a, b) => a.layer.trim().localeCompare(b.layer.trim()));
    const width = Math.max(...checks.map((c) => c.name.length));
    log(`${'layer'.padEnd(11)} ${'check'.padEnd(width)}  ${'source'.padStart(7)} ${'postgres'.padStart(8)}`);
    for (const check of checks) {
      const status = check.ok ? (check.note ? 'SKIP' : 'ok') : 'FAIL';
      log(`${check.layer.padEnd(11)} ${check.name.padEnd(width)}  ${String(check.expected).padStart(7)} ${String(check.actual).padStart(8)}  ${status}${check.note ? `  ${check.note}` : ''}`);
      for (const line of check.detail) log(`${' '.repeat(12)}${line}`);
    }
    log(ok ? '\nAll checks passed.' : '\nValidation FAILED. Do not cut over.');
    if (!ok) process.exitCode = 1;
  },

  async attachments(db) {
    if (useSample) throw new Error('The sample data has no real files to copy. Run this against a real Airtable base.');
    const { copied, skipped } = await copyAttachments({
      db,
      source: source(),
      tables,
      supabaseUrl: process.env.SUPABASE_URL,
      serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      bucket: process.env.SUPABASE_BUCKET || 'attachments',
      log,
    });
    log(`\n${copied} file(s) copied, ${skipped} already there.`);
  },
};

if (!commands[command]) {
  console.error('Usage: node src/cli.js <schema|migrate|validate|attachments> [--sample] [--prune]');
  process.exit(2);
}

let db;
try {
  db = await connect();
  await commands[command](db);
} catch (error) {
  console.error(`\nError: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db?.end();
}
