# Airtable to Supabase starter

A small, working example of the data part of an Airtable to Supabase migration:

- a **Postgres schema** that turns linked records into foreign keys and rollups into views
- a **loader** that reads the Airtable API and can be run again and again without creating duplicates
- a **validation script** that proves nothing was lost: record counts, relationships and computed values

It is the companion code for the guide
[How to migrate from Airtable to Supabase without breaking your business](https://www.lowcodesolutions.dev/blog/how-to-migrate-airtable-to-supabase),
and covers its phase 3 (redesign the schema) and phase 4 (move the data).

You can try it in a few minutes with the bundled sample data. No Airtable or Supabase account is needed for that.

## Why not just export CSVs?

A CSV export flattens linked records into comma-separated names, freezes rollups as plain numbers, imports every column as text, and leaves attachments as URLs that expire within hours. This kit does the opposite on each point:

| Airtable concept | What it becomes here | Where to look |
| --- | --- | --- |
| Record ID (`rec...`) | `uuid` primary key plus a `legacy_id` column | every table |
| Linked record, one to many | Foreign key | `projects.client_id` |
| Linked record, many to many | Join table | `project_members` |
| Single select | Enum | `project_status` |
| Multiple select | `text[]` | `projects.tags` |
| Lookup | Join in a view | `project_summary.client_name` |
| Rollup and count | Aggregate in a view | `hours_logged`, `project_count` |
| Formula | SQL expression in a view | `hours_remaining` |
| Attachment | Supabase Storage plus a files table | `project_files` |
| Permissions | Row-level security, on from the start | end of the schema file |

The `legacy_id` column does two jobs. It is the key the loader matches on, so a second run updates rows instead of duplicating them. And it lets a new application answer old Airtable-style links with a redirect, so nobody's bookmark breaks.

## Try it with the sample data

You need Node.js 22 or newer and Docker.

```bash
git clone https://github.com/GeorgeKoroX/airtable-to-supabase-starter.git
cd airtable-to-supabase-starter
npm install
cp .env.example .env
npm run db:up      # starts a throwaway local Postgres on port 54329
npm run demo       # applies the schema, loads the sample base, validates it
```

The sample is a made-up agency base with four tables: Clients, People, Projects and Tasks. The demo ends with the validation report:

```text
layer       check                                                 source postgres
1 counts    clients                                                    4        4  ok
1 counts    people                                                     5        5  ok
1 counts    projects                                                   8        8  ok
1 counts    tasks                                                     16       16  ok
2 links     projects.client_id -> clients                              7        7  ok
2 links     project_members (projects <-> people)                     12       12  ok
2 links     tasks.project_id -> projects                              15       15  ok
2 links     tasks.assignee_id -> people                               14       14  ok
3 computed  "Project Count" = client_summary.project_count             4        4  ok
3 computed  "Hours Logged" = project_summary.hours_logged              8        8  ok
3 computed  "Hours Remaining" = project_summary.hours_remaining        8        8  ok
  files     project_files                                              1        0  SKIP  not copied yet (npm run attachments)

All checks passed.
```

Run `npm run migrate -- --sample` a second time: every row is reported as updated, none as new. Then break something on purpose and watch the validation catch it:

```bash
docker compose exec db psql -U postgres -d starter -c "update tasks set project_id = null where legacy_id = 'recTSK00000000001'"
npm run validate -- --sample
```

The report names the exact link that went missing, the rollups that no longer match, and exits with a failure code. `npm run db:down` removes the local database when you are done.

## Use it on a real base

1. **Design your schema.** Replace `schema/001_schema.sql` with your own tables. This is the real work of a migration and no tool can do it for you: decide the direction of every link, give every field a real type, and rebuild each rollup and formula as a view.
2. **Describe the mapping.** Edit `mapping.js` so each Airtable table and field points at its Postgres table and column. The loader and the validator both read this one file.
3. **Fill in `.env`.**
   - `DATABASE_URL`: your Supabase connection string (Project > Connect, session pooler).
   - `DATABASE_CA_CERT`: the path to the Supabase CA certificate (Project Settings > Database > SSL Configuration). The connection is always encrypted and verified for remote databases.
   - `AIRTABLE_TOKEN` and `AIRTABLE_BASE_ID`: a personal access token with the `data.records:read` scope on that base. Read-only is enough; the kit never writes to Airtable.
4. **Run it.**

```bash
npm run schema
npm run migrate
npm run validate
```

Run the load every day of the build. The business keeps working in Airtable while the new system catches up, and the validation tells you each time whether the two still agree.

### Commands

| Command | What it does |
| --- | --- |
| `npm run schema` | Applies every `.sql` file in `schema/`. Safe to repeat. |
| `npm run migrate` | Reads Airtable and upserts into Postgres, in one transaction. |
| `npm run migrate -- --prune` | Also deletes rows whose record no longer exists in Airtable. |
| `npm run validate` | Compares Airtable with Postgres in three layers. Exits 1 on any difference. |
| `npm run attachments` | Copies attachment files into Supabase Storage. Needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. |
| `npm test` | Runs the test suite. The database tests need `npm run db:up`. |

Add `-- --sample` to `migrate` or `validate` to use the bundled data instead of Airtable.

## How it works

**The loader** (`src/load.js`) reads every table from Airtable first, then writes in two passes inside one transaction. Pass one upserts each record's plain fields, matched on `legacy_id`. Pass two fills in foreign keys and join tables, now that every row has a `uuid`. Two passes mean table order does not matter. If anything fails, nothing is saved.

**The Airtable reader** (`src/airtable.js`) follows the 100-record pages, spaces its requests to stay under the limit of 5 per second per base, and waits out the 30-second penalty if Airtable answers 429 anyway.

**The validator** (`src/validate.js`) checks three things:

1. **Counts.** Each table has exactly as many rows as Airtable has records.
2. **Relationships.** For each linked-record field, the same pairs of records are linked on both sides. Not just the same number of links: the same links.
3. **Computed values.** For every record, the view that replaced a rollup or formula gives the value Airtable shows.

**Strict by default.** A single-select option that is not in `mapping.js`, text in a number field, or a malformed date stops the load with the table, record ID and field name. A link to a record that was not loaded is reported as a warning. Bad data should be loud during a migration, not discovered a month after cutover.

## What this does not cover

This is the data layer only. A real migration also needs the audit, the automations (Make scenarios and Airtable automations do not carry over), an admin interface your team can edit in, an access model with row-level security policies, and a parallel run before cutover. The [guide](https://www.lowcodesolutions.dev/blog/how-to-migrate-airtable-to-supabase) walks through all eight phases.

Known limits of the code itself:

- The loader holds each table in memory. That is fine for tens of thousands of records; a very large base would want streaming.
- The attachment copier uploads one file at a time and reads each file into memory.
- The validator compares every record, which means a full read of the base on each run.
- The tests run against plain Postgres and a stand-in for Supabase Storage, not a live Supabase project. Try the kit on a test project before you point it at a real one.

## Licence

MIT. Use it, change it, ship it.

---

Built by [George Koroxenidis](https://www.lowcodesolutions.dev). I move businesses from Airtable, Make and Noloco onto Supabase and Next.js. If you are planning a move, [the migration service page](https://www.lowcodesolutions.dev/services/airtable-to-supabase-migration) explains how I work.
