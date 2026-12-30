// The validation script. Three layers, each comparing Airtable with Postgres:
//   1. record counts per table must match exactly
//   2. relationships must match: the same pairs of linked records on both sides
//   3. computed values (rollups, counts, formulas rebuilt as SQL views) must
//      match what Airtable shows for the same record
// Run it after every load. Do not cut over on a failing run.

import { ident, linkedIds } from './transform.js';

const SAMPLE = 5;

export async function validate({ db, source, tables }) {
  const data = new Map();
  for (const t of tables) data.set(t.table, await source.fetchAll(t.airtable));

  const checks = [];
  for (const t of tables) {
    const records = data.get(t.table);

    // Layer 1: counts
    const { rows } = await db.query(`select count(*)::int as n from ${ident(t.table)}`);
    checks.push(result('1 counts', t.table, records.length, rows[0].n));

    // Layer 2: relationships
    for (const [column, link] of Object.entries(t.links ?? {})) {
      const expected = pairsFromSource(records, link.field);
      const { rows: found } = await db.query(
        `select c.legacy_id as a, p.legacy_id as b
         from ${ident(t.table)} c join ${ident(link.to)} p on p.id = c.${ident(column)}`,
      );
      checks.push(comparePairs(`${t.table}.${column} -> ${link.to}`, expected, found));
    }
    for (const join of t.joins ?? []) {
      const expected = pairsFromSource(records, join.field);
      const { rows: found } = await db.query(
        `select o.legacy_id as a, p.legacy_id as b
         from ${ident(join.table)} j
         join ${ident(t.table)} o on o.id = j.${ident(join.ownColumn)}
         join ${ident(join.to)} p on p.id = j.${ident(join.otherColumn)}`,
      );
      checks.push(comparePairs(`${join.table} (${t.table} <-> ${join.to})`, expected, found));
    }

    // Layer 3: computed values
    for (const computed of t.computed ?? []) {
      const { rows: found } = await db.query(
        `select legacy_id, ${ident(computed.column)} as value from ${ident(computed.view)}`,
      );
      const actual = new Map(found.map((r) => [r.legacy_id, r.value]));
      const wrong = [];
      for (const record of records) {
        const want = record.fields[computed.field];
        const got = actual.get(record.id);
        if (!sameValue(want, got)) wrong.push(`${record.id}: Airtable ${show(want)}, Postgres ${show(got)}`);
      }
      checks.push({
        layer: '3 computed',
        name: `"${computed.field}" = ${computed.view}.${computed.column}`,
        expected: records.length,
        actual: records.length - wrong.length,
        ok: wrong.length === 0,
        detail: wrong.slice(0, SAMPLE),
      });
    }

    // Attachments: reported, but not a failure until you have copied them.
    for (const attachment of t.attachments ?? []) {
      const expected = records.reduce((n, r) => n + (r.fields[attachment.field]?.length ?? 0), 0);
      const { rows: found } = await db.query(`select count(*)::int as n from ${ident(attachment.table)}`);
      const check = result('  files', attachment.table, expected, found[0].n);
      if (!check.ok && found[0].n === 0) {
        check.ok = true;
        check.note = 'not copied yet (npm run attachments)';
      }
      checks.push(check);
    }
  }
  return { ok: checks.every((c) => c.ok), checks };
}

function result(layer, name, expected, actual) {
  return { layer, name, expected, actual, ok: expected === actual, detail: [] };
}

function pairsFromSource(records, field) {
  const pairs = new Set();
  for (const record of records) {
    for (const linkedId of linkedIds(record.fields[field])) pairs.add(`${record.id} -> ${linkedId}`);
  }
  return pairs;
}

function comparePairs(name, expected, foundRows) {
  const found = new Set(foundRows.map((r) => `${r.a} -> ${r.b}`));
  const missing = [...expected].filter((p) => !found.has(p));
  const extra = [...found].filter((p) => !expected.has(p));
  return {
    layer: '2 links',
    name,
    expected: expected.size,
    actual: found.size,
    ok: missing.length === 0 && extra.length === 0,
    detail: [
      ...missing.slice(0, SAMPLE).map((p) => `missing in Postgres: ${p}`),
      ...extra.slice(0, SAMPLE).map((p) => `only in Postgres: ${p}`),
    ],
  };
}

function sameValue(a, b) {
  const blankA = a === undefined || a === null || a === '';
  const blankB = b === undefined || b === null || b === '';
  if (blankA || blankB) return blankA && blankB;
  const numA = Number(a);
  const numB = Number(b);
  if (Number.isFinite(numA) && Number.isFinite(numB)) return Math.abs(numA - numB) < 0.005;
  return String(a) === String(b);
}

const show = (v) => (v === undefined || v === null ? '(blank)' : JSON.stringify(v));
