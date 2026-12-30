// Copies attachment files out of Airtable and into Supabase Storage.
// Airtable attachment URLs expire within hours, so the bytes have to be
// copied; keeping the URL is not enough. Files already copied are skipped,
// so this is safe to run again.

import { ident } from './transform.js';

export async function copyAttachments({ db, source, tables, supabaseUrl, serviceKey, bucket = 'attachments', log = () => {} }) {
  if (!supabaseUrl || !serviceKey) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  const storage = `${supabaseUrl.replace(/\/$/, '')}/storage/v1`;
  const auth = { authorization: `Bearer ${serviceKey}`, apikey: serviceKey };

  await ensureBucket(storage, auth, bucket);

  let copied = 0;
  let skipped = 0;
  for (const t of tables) {
    if (!t.attachments?.length) continue;
    // Fetch right now: the URLs in this response are only valid for a while.
    const records = await source.fetchAll(t.airtable);
    const { rows: owners } = await db.query(`select legacy_id, id from ${ident(t.table)}`);
    const ownerIds = new Map(owners.map((r) => [r.legacy_id, r.id]));

    for (const spec of t.attachments) {
      const { rows: done } = await db.query(`select legacy_id from ${ident(spec.table)}`);
      const already = new Set(done.map((r) => r.legacy_id));

      for (const record of records) {
        const owner = ownerIds.get(record.id);
        for (const file of record.fields[spec.field] ?? []) {
          if (already.has(file.id)) {
            skipped++;
            continue;
          }
          if (!owner) throw new Error(`${t.airtable} ${record.id} is not in ${t.table} yet; run the migration first`);

          const download = await fetch(file.url);
          if (!download.ok) throw new Error(`could not download "${file.filename}" (${download.status}); the URL may have expired, run again`);
          const bytes = Buffer.from(await download.arrayBuffer());

          const path = [t.table, record.id, file.id, safeName(file.filename)].join('/');
          const upload = await fetch(`${storage}/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`, {
            method: 'POST',
            headers: { ...auth, 'content-type': file.type || 'application/octet-stream', 'x-upsert': 'true' },
            body: bytes,
          });
          if (!upload.ok) throw new Error(`upload of "${file.filename}" failed (${upload.status}): ${(await upload.text()).slice(0, 300)}`);

          await db.query(
            `insert into ${ident(spec.table)} (legacy_id, ${ident(spec.ownColumn)}, bucket, path, filename, content_type, size_bytes)
             values ($1, $2, $3, $4, $5, $6, $7)
             on conflict (legacy_id) do nothing`,
            [file.id, owner, bucket, path, file.filename, file.type ?? null, bytes.length],
          );
          copied++;
          log(`copied  ${path}`);
        }
      }
    }
  }
  return { copied, skipped };
}

async function ensureBucket(storage, auth, bucket) {
  const response = await fetch(`${storage}/bucket`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ id: bucket, name: bucket, public: false }),
  });
  if (response.ok) return;
  const body = await response.text();
  if (/already exists|duplicate/i.test(body)) return;
  throw new Error(`could not create storage bucket "${bucket}" (${response.status}): ${body.slice(0, 300)}`);
}

export function safeName(filename) {
  return String(filename ?? 'file').normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120) || 'file';
}
