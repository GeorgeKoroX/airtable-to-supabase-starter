// A minimal Airtable API reader: follows the 100-record pages and stays under
// the rate limit of 5 requests per second per base. If Airtable answers 429
// anyway, it waits out the 30-second penalty and tries the same page again.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function airtableSource({
  token,
  baseId,
  apiUrl = 'https://api.airtable.com/v0',
  minIntervalMs = 250, // 4 requests per second: a little under the limit
  retryWaitMs = 30_000,
  maxRetries = 5,
  log = () => {},
}) {
  if (!token || !baseId) throw new Error('AIRTABLE_TOKEN and AIRTABLE_BASE_ID are required');
  let lastRequestAt = 0;

  async function getPage(tableName, offset) {
    const url = new URL(`${apiUrl}/${baseId}/${encodeURIComponent(tableName)}`);
    url.searchParams.set('pageSize', '100');
    if (offset) url.searchParams.set('offset', offset);

    for (let attempt = 0; ; attempt++) {
      const wait = lastRequestAt + minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();

      const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      if (response.ok) return response.json();

      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= maxRetries) {
        const body = await response.text();
        throw new Error(`Airtable ${response.status} on table "${tableName}": ${body.slice(0, 300)}`);
      }
      log(`  Airtable answered ${response.status}; waiting ${Math.round(retryWaitMs / 1000)}s before retrying`);
      await sleep(retryWaitMs);
    }
  }

  return {
    name: 'Airtable API',
    async fetchAll(tableName) {
      const records = [];
      let offset;
      do {
        const page = await getPage(tableName, offset);
        records.push(...page.records);
        offset = page.offset;
      } while (offset);
      return records;
    },
  };
}
