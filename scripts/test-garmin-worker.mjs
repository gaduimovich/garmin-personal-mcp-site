import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

// Use the simulator and workerd binary paired with this project's Wrangler.
const require = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve('wrangler'))('miniflare');
const root = path.resolve('dist/server');
const config = JSON.parse(readFileSync(path.join(root, 'wrangler.json'), 'utf8'));
const files = readdirSync(root, { recursive: true }).filter(file => file.endsWith('.js') && file !== config.main);
const modules = [config.main, ...files].map(file => ({
  type: 'ESModule', path: path.join(root, file), contents: readFileSync(path.join(root, file)),
}));

const origin = 'https://garmin.invalid';
const owner = { 'oai-authenticated-user-id': 'fixture', 'oai-authenticated-user-email': 'owner@example.invalid' };
const viewer = { ...owner, 'oai-authenticated-user-email': 'viewer@example.invalid' };
const fileBytes = 4 * 1024 * 1024;
let requests = 0;
const worker = new Miniflare(convertV4MiniflareOptions({
  modulesRoot: root, modules, host: '127.0.0.1', port: 0,
  compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags, d1Databases: ['DB'],
  bindings: { GARMIN_OWNER_EMAIL: 'owner@example.invalid', GARMIN_PERSONAL_API_KEY: 'synthetic', VAULT_KEY: btoa('v'.repeat(32)) },
  outboundService(request) {
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://personal.connectapi.garmin.com');
    requests++;
    if (url.pathname.endsWith('/personal-api-key/token')) {
      return new Response('fake.' + btoa(JSON.stringify({ exp: Date.now() / 1000 + 86400 })) + '.sig');
    }
    if (url.pathname === '/download-service/files/activity/55') return new Response(new Uint8Array(fileBytes).fill(42));
    assert.equal(url.pathname, '/usersummary-service/v2/dailysummaries');
    return Response.json([{ steps: 4321, privateText: 'fixture-sensitive' }]);
  },
}));

const post = (pathname, payload) => worker.dispatchFetch(origin + pathname, {
  method: 'POST', headers: { 'Content-Type': 'application/json', origin, ...owner }, body: JSON.stringify(payload),
});
async function rpc(method, params) {
  const response = await post('/mcp', { jsonrpc: '2.0', id: 1, method, params });
  assert.equal(response.status, 200);
  return (await response.json()).result;
}

try {
  const db = await worker.getD1Database('DB');
  for (const file of readdirSync('drizzle').filter(file => file.endsWith('.sql')).sort()) {
    const migration = readFileSync(path.join('drizzle', file), 'utf8');
    for (const sql of migration.split('--> statement-breakpoint')) await db.prepare(sql.trim()).run();
  }
  const prePin = await worker.dispatchFetch(origin + '/api/garmin/status', { headers: owner });
  assert.deepEqual(await prePin.json(), {owner_pin_required:true});
  assert.equal((await post('/api/garmin/pin-owner', {})).status, 200);
  const home = await worker.dispatchFetch(origin + '/', { headers: owner });
  assert.equal(home.status, 200);
  const html = await home.text();
  for (const label of ['Garmin connection', 'Verify connection', 'Delete expired cache', 'Clear saved data']) {
    assert.ok(html.includes(label), 'minimal owner page is missing ' + label);
  }
  assert.ok(!html.includes('Every tool, within reach.'), 'legacy dashboard must not render');
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(html, /name="description" content="Read your Garmin Connect workouts/);
  assert.match(html, /What was my latest workout/);
  assert.match(html, /rel="icon" href="\/favicon\.svg"/);
  const favicon = await worker.dispatchFetch(origin + '/favicon.svg');
  assert.equal(favicon.status, 200);
  assert.match(favicon.headers.get('content-type'), /^image\/svg\+xml/);
  assert.match(await favicon.text(), /watch with activity trace/);
  const script = await worker.dispatchFetch(origin + '/garmin.js');
  assert.match(script.headers.get('content-type'), /^text\/javascript/);
  assert.match((await worker.dispatchFetch(origin + '/garmin.css')).headers.get('content-type'), /^text\/css/);
  assert.equal((await worker.dispatchFetch(origin + '/unknown')).status, 404);
  const controls = new Map();
  const control = id => {
    if (!controls.has(id)) controls.set(id, {
      hidden: id === 'confirmation' || id === 'status-error',
      callbacks: {}, addEventListener(type, fn) { this.callbacks[type] = fn; },
      setAttribute() {}, focus() {},
    });
    return controls.get(id);
  };
  const operations = [];
  runInNewContext(await script.text(), {
    document: { getElementById: control },
    fetch: async (url, options) => {
      operations.push([url, options.method ?? 'GET']);
      return Response.json(url.endsWith('/status')
        ? { configured: true, tool_count: 35, automatic_cleanup: true } : { message: 'Fixture done.' });
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(control('key-status').textContent, 'Configured');
  assert.equal(control('tool-count').textContent, '35');
  assert.equal(control('cleanup-status').textContent, 'On during use');
  await control('confirm').callbacks.click();
  assert.equal(operations.length, 1);
  control('clear').callbacks.click();
  assert.equal(control('confirmation').hidden, false);
  control('cancel').callbacks.click();
  assert.equal(control('confirmation').hidden, true);
  assert.equal(operations.length, 1);
  await control('verify').callbacks.click();
  await control('cleanup').callbacks.click();
  control('clear').callbacks.click();
  await control('confirm').callbacks.click();
  assert.deepEqual(operations, [
    ['/api/garmin/status', 'GET'], ['/api/garmin/verify', 'POST'],
    ['/api/garmin/cleanup-expired', 'POST'], ['/api/garmin/disconnect', 'POST'],
  ]);
  assert.equal(control('result').textContent, 'Fixture done.');
  assert.equal((await rpc('tools/list')).tools.length, 35);
  const statusUrl = origin + '/api/garmin/status';
  assert.equal((await worker.dispatchFetch(statusUrl)).status, 401);
  assert.equal((await worker.dispatchFetch(statusUrl, { headers: { ...viewer, 'oai-authenticated-user-id': 'other-id' } })).status, 403);
  const status = await worker.dispatchFetch(statusUrl, { headers: owner });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).automatic_cleanup, true);
  assert.equal(requests, 0);

  const query = { name: 'garmin_get_daily_summary', arguments: {} };
  const summary = await rpc('tools/call', query);
  assert.equal(summary.isError, false, summary.content[0].text);
  assert.ok(!JSON.stringify(summary).includes('fixture-sensitive'));
  assert.equal(JSON.parse(summary.content[0].text).items[0].steps, 4321);
  const repeat = await post('/api/garmin/call', query);
  assert.equal((await repeat.json()).result.items[0].steps, 4321);
  assert.equal(requests, 2);

  const countRecords = async () => (await db.prepare('SELECT count(*) AS n FROM encrypted_records').first()).n;
  const beforeExport = await countRecords();
  const file = await rpc('tools/call', { name: 'garmin_download_activity_file', arguments: { activity_id: '55', raw: true } });
  assert.equal(file.isError, false, file.content[0].text);
  const resource = file.content[1].resource;
  assert.equal((await worker.dispatchFetch(resource.uri, { headers: { ...viewer, 'oai-authenticated-user-id': 'other-id' } })).status, 403);
  assert.equal((await worker.dispatchFetch(resource.uri, { headers: { ...owner, 'oai-authenticated-user-id': 'another' } })).status, 403);
  const download = await worker.dispatchFetch(resource.uri, { headers: { ...owner, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('cache-control'), 'private, no-store');
  const buffer = Buffer.from(await download.arrayBuffer());
  assert.equal(buffer.length, fileBytes);
  assert.ok(buffer.every(byte => byte === 42));
  assert.deepEqual(Buffer.from(resource.blob, 'base64'), buffer);
  assert.equal(requests, 4, 'an HTTP download refetches from Garmin');
  assert.equal(await countRecords(), beforeExport, 'exports never create persisted records');
  assert.equal((await db.prepare('SELECT count(*) AS n FROM encrypted_record_parts').first()).n, 0);

  // Mark the synthetic bearer and compact response expired.
  await db.prepare('UPDATE encrypted_records SET expires_at=0 WHERE id NOT IN (SELECT id FROM encrypted_record_parts)').run();
  const cleanup = await post('/api/garmin/cleanup-expired', {});
  assert.equal(cleanup.status, 200);
  assert.equal((await cleanup.json()).deleted_records, 2);
  const cleared = await post('/api/garmin/disconnect', {});
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).verified_empty, true);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM encrypted_record_parts').first()).n, 0);
  assert.equal(requests, 4);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM garmin_owner_pin').first()).n, 1);
  console.log('Built Worker passed owner access, private summaries, cache reuse, 4 MiB uncached MCP and HTTP downloads, and cache clear in local D1.');
} finally {
  await worker.dispose();
}
