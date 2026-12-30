// The loader. It can run again and again: every row is matched on legacy_id
// (the Airtable record ID), so a second run updates rows instead of creating
// duplicates. That is what lets the business keep working in Airtable while
// the new system is being built.
//
// It works in two passes inside one transaction:
//   1. upsert every record's plain fields, for every table
//   2. now that every row has a uuid, fill in foreign keys and join tables
// Two passes mean table order does not matter, and links that point in a
// circle (A links to B, B links back to A) still load.

import { convert, ident, linkedIds } from './transform.js';

const CHUNK = 500;

export async function migrate({ db, source, tables, prune = false, log = () => {} }) {
  // Read everything before touching the database. If Airtable fails half way,
  // nothing has been written.
  const data = new Map();
  for (const t of tables) {
    const records = await source.fetchAll(t.airtable);
    data.set(t.table, records);
    log(`read ${String(records.length).padStart(6)}  ${t.airtable}`);
  }

  const summary = [];
  const warnings = [];
  await db.query('begin');
  try {
    for (const t of tables) {
      const { inserted, updated } = await upsertRows(db, t, data.get(t.table));
      summary.push({ table: t.table, inserted, updated, deleted: 0 });
    }

    const ids = new Map();
    for (const t of tables) ids.set(t.table, await idMap(db, t.table));

    for (const t of tables) {
      const records = data.get(t.table);
      for (const [column, link] of Object.entries(t.links ?? {})) {
        await setForeignKey(db, t, column, link, records, ids, warnings);
      }
      for (const join of t.joins ?? []) {
        await syncJoinTable(db, t, join, records, ids, warnings);
      }
    }

    if (prune) {
      for (const t of tables) {
        const row = summary.find((s) => s.table === t.table);
        row.deleted = await deleteMissing(db, t, data.get(t.table));
      }
    }
    await db.query('commit');
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
  return { summary, warnings };
}

async function upsertRows(db, t, records) {
  const columns = Object.keys(t.columns);
  const all = ['legacy_id', 'created_at', ...columns];
  const updates = columns.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(', ');
  let inserted = 0;
  let updated = 0;

  for (let start = 0; start < records.length; start += CHUNK) {
    const chunk = records.slice(start, start + CHUNK);
    const params = [];
    const rows = chunk.map((record) => {
      const values = [
        record.id,
        record.createdTime ?? new Date().toISOString(),
        ...columns.map((c) =>
          convert(record.fields[t.columns[c].field], t.columns[c], `${t.airtable} ${record.id} "${t.columns[c].field}"`),
        ),
      ];
      return `(${values.map((v) => `$${params.push(v)}`).join(', ')})`;
    });

    const result = await db.query(
      `insert into ${ident(t.table)} (${all.map(ident).join(', ')})
       values ${rows.join(',\n')}
       on conflict (legacy_id) do update set ${updates}
       returning (xmax = 0) as inserted`,
      params,
    );
    for (const row of result.rows) row.inserted ? inserted++ : updated++;
  }
  return { inserted, updated };
}

async function idMap(db, table) {
  const { rows } = await db.query(`select legacy_id, id from ${ident(table)}`);
  return new Map(rows.map((r) => [r.legacy_id, r.id]));
}

// Linked record (one) -> foreign key.
async function setForeignKey(db, t, column, link, records, ids, warnings) {
  const targets = ids.get(link.to);
  if (!targets) throw new Error(`${t.table}.${column} links to "${link.to}", which is not in mapping.js`);

  const legacy = [];
  const foreign = [];
  for (const record of records) {
    const linked = linkedIds(record.fields[link.field]);
    if (linked.length > 1) {
      warnings.push(`${t.airtable} ${record.id}: "${link.field}" has ${linked.length} links but ${column} holds one; kept the first`);
    }
    const target = linked.length ? targets.get(linked[0]) : null;
    if (linked.length && !target) {
      warnings.push(`${t.airtable} ${record.id}: "${link.field}" points to ${linked[0]}, which was not loaded`);
    }
    legacy.push(record.id);
    foreign.push(target ?? null);
  }

  await db.query(
    `update ${ident(t.table)} as x set ${ident(column)} = v.fk
     from unnest($1::text[], $2::uuid[]) as v(legacy_id, fk)
     where x.legacy_id = v.legacy_id`,
    [legacy, foreign],
  );
}

// Linked record (many) -> join table. The join rows for the loaded records
// are replaced, so a link removed in Airtable is removed here too.
async function syncJoinTable(db, t, join, records, ids, warnings) {
  const own = ids.get(t.table);
  const targets = ids.get(join.to);
  if (!targets) throw new Error(`${join.table} links to "${join.to}", which is not in mapping.js`);

  const left = [];
  const right = [];
  for (const record of records) {
    for (const linkedId of new Set(linkedIds(record.fields[join.field]))) {
      const target = targets.get(linkedId);
      if (!target) {
        warnings.push(`${t.airtable} ${record.id}: "${join.field}" points to ${linkedId}, which was not loaded`);
        continue;
      }
      left.push(own.get(record.id));
      right.push(target);
    }
  }

  await db.query(`delete from ${ident(join.table)} where ${ident(join.ownColumn)} = any($1::uuid[])`, [
    records.map((r) => own.get(r.id)),
  ]);
  await db.query(
    `insert into ${ident(join.table)} (${ident(join.ownColumn)}, ${ident(join.otherColumn)})
     select * from unnest($1::uuid[], $2::uuid[])
     on conflict do nothing`,
    [left, right],
  );
}

// Optional: remove rows whose record no longer exists in Airtable.
async function deleteMissing(db, t, records) {
  if (records.length === 0) {
    const { rows } = await db.query(`select count(*)::int as n from ${ident(t.table)}`);
    if (rows[0].n > 0) {
      // An empty answer is far more likely a wrong token or table name than a
      // genuinely emptied table. Refuse to delete everything.
      throw new Error(`--prune: Airtable returned 0 records for "${t.airtable}" but ${t.table} has ${rows[0].n} rows; refusing to delete them all`);
    }
    return 0;
  }
  const result = await db.query(`delete from ${ident(t.table)} where legacy_id <> all($1::text[])`, [
    records.map((r) => r.id),
  ]);
  return result.rowCount;
}
