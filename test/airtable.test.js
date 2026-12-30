import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { airtableSource } from '../src/airtable.js';

// A tiny stand-in for the Airtable API: 250 records in pages of 100, and it
// answers 429 to the first request for the second page.
let server;
let apiUrl;
const seen = [];
let throttledOnce = false;

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    seen.push({ path: url.pathname, auth: req.headers.authorization, offset: url.searchParams.get('offset') });
    if (req.headers.authorization !== 'Bearer test-token') {
      res.writeHead(401).end('{"error":"AUTHENTICATION_REQUIRED"}');
      return;
    }
    const start = Number(url.searchParams.get('offset') ?? 0);
    if (start === 100 && !throttledOnce) {
      throttledOnce = true;
      res.writeHead(429).end('{"errors":[{"error":"RATE_LIMIT_REACHED"}]}');
      return;
    }
    const records = Array.from({ length: Math.min(100, 250 - start) }, (_, i) => ({ id: `rec${start + i}`, fields: {} }));
    const body = { records };
    if (start + 100 < 250) body.offset = String(start + 100);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  apiUrl = `http://127.0.0.1:${server.address().port}/v0`;
});

after(() => server.close());

test('follows every page and retries after a rate-limit answer', async () => {
  const source = airtableSource({ token: 'test-token', baseId: 'appTEST', apiUrl, minIntervalMs: 20, retryWaitMs: 30 });
  const started = Date.now();
  const records = await source.fetchAll('My Table');

  assert.equal(records.length, 250);
  assert.equal(new Set(records.map((r) => r.id)).size, 250, 'no page was read twice');
  assert.equal(seen.length, 4, 'three pages plus one retry');
  assert.ok(seen.every((r) => r.path === '/v0/appTEST/My%20Table'), 'table name is URL-encoded');
  assert.ok(Date.now() - started >= 3 * 20, 'requests are spaced out');
});

test('a wrong token is reported, not retried', async () => {
  const source = airtableSource({ token: 'wrong', baseId: 'appTEST', apiUrl, minIntervalMs: 0, retryWaitMs: 10 });
  const before = seen.length;
  await assert.rejects(source.fetchAll('Clients'), /Airtable 401 on table "Clients"/);
  assert.equal(seen.length, before + 1);
});
