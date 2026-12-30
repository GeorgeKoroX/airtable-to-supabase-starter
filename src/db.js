import { readFileSync } from 'node:fs';
import pg from 'pg';

// numeric and bigint come back as strings by default. The values in this kit
// are small, so plain numbers are easier to compare.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export async function connect(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL is required (see .env.example)');

  const host = new URL(connectionString).hostname;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  const caPath = process.env.DATABASE_CA_CERT;

  // Remote databases are always encrypted and the certificate is checked.
  const ssl = local ? false : caPath ? { ca: readFileSync(caPath, 'utf8') } : true;

  const client = new pg.Client({ connectionString, ssl });
  try {
    await client.connect();
  } catch (error) {
    if (/certificate/i.test(error.message)) {
      error.message += '\nThe database certificate could not be verified. For Supabase, download the CA certificate (Project Settings > Database > SSL Configuration) and set DATABASE_CA_CERT to its path.';
    }
    throw error;
  }
  return client;
}
