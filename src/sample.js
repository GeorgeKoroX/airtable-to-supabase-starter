// Reads the bundled sample data instead of calling Airtable, so the kit can
// be tried without an Airtable account. The files have the same shape as an
// Airtable API response.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export function sampleSource(dir = fileURLToPath(new URL('../sample-data/', import.meta.url))) {
  return {
    name: 'sample data',
    async fetchAll(tableName) {
      const text = await readFile(`${dir}/${tableName}.json`, 'utf8');
      return JSON.parse(text).records;
    },
  };
}
