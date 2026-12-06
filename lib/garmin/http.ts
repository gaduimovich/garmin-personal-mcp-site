import { Buffer } from 'node:buffer';
import { EXPIRY_BATCH, Vault, type Storage } from './vault';
import { GarminClient, SafeError, limited } from './client';
import { Service } from './service';
import { tools, today, parse } from './tools';
import { runMocks } from './mock';

export interface Runtime {
  DB: D1Database;
  VAULT_KEY: string;
  GARMIN_PERSONAL_API_KEY?: string;
  GARMIN_OWNER_EMAIL?: string;
}
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });

const readySchemas = new WeakMap<D1Database, Promise<boolean>>();
// A separate singleton, unaffected by cache cleanup, key rotations, or Clear saved data.
const createOwnerPin = `CREATE TABLE IF NOT EXISTS garmin_owner_pin (
  slot integer PRIMARY KEY NOT NULL CHECK (slot = 1), user_id text NOT NULL
)`;
async function pinnedOwner(db: D1Database) {
  return (await db.prepare('SELECT user_id FROM garmin_owner_pin WHERE slot=1').first<{ user_id: string }>())?.user_id;
}

// Only used for the blank local/template database path; hosted databases
// install these same triggers via the append-only migration.
const leaseCleanupTriggers = [
  `CREATE TRIGGER IF NOT EXISTS garmin_expiry_after_lease_insert AFTER INSERT ON leases
BEGIN
  DELETE FROM encrypted_records WHERE id IN (
    SELECT id FROM encrypted_records
    WHERE owner=NEW.owner AND expires_at<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
    ORDER BY expires_at LIMIT ${EXPIRY_BATCH}
  );
END;`,
  `CREATE TRIGGER IF NOT EXISTS garmin_expiry_after_lease_takeover AFTER UPDATE OF nonce ON leases WHEN OLD.nonce<>NEW.nonce
BEGIN
  DELETE FROM encrypted_records WHERE id IN (
    SELECT id FROM encrypted_records
    WHERE owner=NEW.owner AND expires_at<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
    ORDER BY expires_at LIMIT ${EXPIRY_BATCH}
  );
END;`,
];

async function prepareStorage(db: D1Database) {
  const schema = await db.prepare(`SELECT
    (SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('leases','encrypted_records','encrypted_record_parts')) AS tables,
    (SELECT count(*) FROM pragma_table_info('encrypted_records') WHERE name='expires_at') AS expiry,
    (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='leases' AND
      name IN ('garmin_expiry_after_lease_insert','garmin_expiry_after_lease_takeover')) AS expiry_triggers
    `).first<{ tables: number; expiry: number; expiry_triggers: number }>();
  if (schema?.tables === 3 && schema.expiry === 1) return schema.expiry_triggers === 2;
  if (!schema || schema.tables !== 0) throw new SafeError('Apply the pending Garmin storage migration before using this Site.');
  // Preserve v16 first-use setup only for a new database. Existing records are migrated explicitly.
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS leases (owner text PRIMARY KEY NOT NULL, nonce text NOT NULL, until integer NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS encrypted_records (id text PRIMARY KEY NOT NULL, owner text NOT NULL, payload text NOT NULL, expires_at integer)'),
    db.prepare('CREATE TABLE IF NOT EXISTS encrypted_record_parts (id text NOT NULL REFERENCES encrypted_records(id) ON DELETE CASCADE, part integer NOT NULL, payload text NOT NULL, PRIMARY KEY(id,part))'),
    db.prepare('CREATE INDEX IF NOT EXISTS records_owner_expiry ON encrypted_records(owner,expires_at)'),
    db.prepare(createOwnerPin),
    ...leaseCleanupTriggers.map(sql => db.prepare(sql)),
  ]);
  return true;
}

function ensureStorage(db: D1Database) {
  let pending = readySchemas.get(db);
  if (!pending) {
    pending = prepareStorage(db).catch(error => { readySchemas.delete(db); throw error; });
    readySchemas.set(db, pending);
  }
  return pending;
}

export async function body(request: Request) {
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new SafeError('JSON content type required.');
  const bytes = await limited(request, 30000, 'Request too large.');
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new SafeError('Invalid JSON.'); }
}

export function safe(error: unknown) {
  return error instanceof SafeError ? error.message : 'Request failed. Check your inputs and connection, then try again.';
}

async function call(store: Storage, name: string, args: unknown, apiKey?: string, now?: string) {
  if (!apiKey && name !== 'garmin_connection_status') throw new SafeError('The owner has not configured the Garmin Personal API managed secret.');
  if (!now) {
    const settings = await store.get('settings');
    now = settings?.todayOverride ?? today(settings?.timeZone ?? 'UTC');
  }
  return new Service(store, new GarminClient(store, undefined, apiKey), now).call(name, args);
}

interface AccessError { message: string; status: number }
export async function rpc(msg: any, store: Storage | null, origin: string, now?: string, apiKey?: string, denied?: AccessError) {
  const validId = msg?.id == null || ['string', 'number'].includes(typeof msg.id);
  const id = validId ? msg?.id ?? null : null;
  const ok = (result: unknown) => json({ jsonrpc: '2.0', id, result });
  const err = (code: number, message: string) => json({ jsonrpc: '2.0', id, error: { code, message } });
  if (!validId || msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(-32600, 'Invalid JSON-RPC request.');
  switch (msg.method) {
    case 'server/discover': return ok({ supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
    case 'initialize': return ok({
      protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'Garmin Personal Site', version: '1.0.0' },
      instructions: 'Use only for the owner’s Garmin data. Configure credentials on the private Site.',
    });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools });
    case 'tools/call': break;
    default: return msg.method.startsWith('notifications/') ? new Response(null, { status: 202, headers }) : err(-32601, 'Method not found.');
  }
  if (!store) return err(-32001, denied?.message ?? 'Sign in to the personal Site.');
  try {
    const release = await store.lock();
    try {
      const result = await call(store, msg.params?.name, msg.params?.arguments, apiKey, now);
      if (msg.params?.name === 'garmin_download_activity_file' && result?.blob) {
        const { blob, ...meta } = result;
        const activityId = parse(msg.params.name, msg.params.arguments).activity_id;
        const uri = store instanceof Vault
          ? origin + await store.exportLink(activityId)
          : 'urn:garmin:activity-export:' + activityId;
        return ok({ content: [
          { type: 'text', text: JSON.stringify({ ...meta, ...(store instanceof Vault ? { download_url: uri } : {}) }) },
          { type: 'resource', resource: { uri, mimeType: 'application/zip', blob } },
        ], isError: false });
      }
      return ok({ content: [{ type: 'text', text: JSON.stringify(result) }], isError: false });
    } finally { await release(); }
  } catch (e) { return ok({ content: [{ type: 'text', text: safe(e) }], isError: true }); }
}

const signIn: AccessError = { status: 401, message: 'Sign in to the personal Site.' };
const ownerOnly: AccessError = { status: 403, message: 'This Garmin connection is restricted to its owner.' };
const ownerSetup: AccessError = { status: 503, message: 'Pin your ChatGPT account on the private Garmin Site before using its tools.' };
const storageUnavailable: AccessError = { status: 503, message: 'Encrypted storage is not configured.' };
const deniedReply = (error: AccessError) => json({ error: error.message }, error.status);

function hasEnrollmentEmail(request: Request, env: Runtime) {
  const owner = env.GARMIN_OWNER_EMAIL?.trim().toLowerCase();
  return !!owner && request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase() === owner;
}

export async function handle(request: Request, env: Runtime) {
  const url = new URL(request.url), user = request.headers.get('oai-authenticated-user-id');
  try {
    if (url.pathname === '/mcp') {
      if (request.method !== 'POST') return json({ error: 'Use MCP JSON-RPC POST.' }, 405);
      const origin = request.headers.get('origin');
      if ((origin !== null && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Invalid origin.' }, 403);
      const msg = await body(request);
      // Discovery is schema-only and is used by Sites during publication.
      if (msg?.jsonrpc !== '2.0' || msg.method !== 'tools/call') return rpc(msg, null, url.origin);
      if (!user) return rpc(msg, null, url.origin, undefined, undefined, signIn);
      if (!env.DB || !env.VAULT_KEY) return rpc(msg, null, url.origin, undefined, undefined, storageUnavailable);
      const pin = await pinnedOwner(env.DB);
      if (pin !== user) return rpc(msg, null, url.origin, undefined, undefined,
        !pin && hasEnrollmentEmail(request, env) ? ownerSetup : ownerOnly);
      await ensureStorage(env.DB);
      return await rpc(msg, new Vault(env.DB, env.VAULT_KEY, user, env.GARMIN_PERSONAL_API_KEY),
        url.origin, undefined, env.GARMIN_PERSONAL_API_KEY);
    }
    if (!user) return deniedReply(signIn);
    if (!env.DB || !env.VAULT_KEY) return deniedReply(storageUnavailable);
    const action = url.pathname.slice('/api/garmin/'.length);
    const pinOwner = action === 'pin-owner' && request.method === 'POST';
    const getStatus = action === 'status' && request.method === 'GET';
    const enrollmentEmail = (pinOwner || getStatus) && hasEnrollmentEmail(request, env);
    // Blank local databases may be initialized during owner setup. Live databases
    // get the table from the additive migration; no fallback grants data access.
    if (enrollmentEmail) await ensureStorage(env.DB);
    const pin = await pinnedOwner(env.DB);
    if (pinOwner) {
      if (pin) return pin === user ? json({ error: 'An owner is already pinned.' }, 409) : deniedReply(ownerOnly);
      if (!enrollmentEmail) return deniedReply(ownerOnly);
      if (request.headers.get('origin') !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site') {
        return json({ error: 'Invalid origin.' }, 403);
      }
      const input: unknown = await body(request);
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length) {
        return json({ error: 'Owner pinning does not accept input.' }, 400);
      }
      const inserted = await env.DB.prepare('INSERT INTO garmin_owner_pin (slot,user_id) VALUES (1,?) ON CONFLICT(slot) DO NOTHING')
        .bind(user).run();
      if (!inserted.meta.changes) return json({ error: 'An owner is already pinned.' }, 409);
      return json({ message: 'Garmin is now pinned to your ChatGPT account.' });
    }
    if (!pin && enrollmentEmail && getStatus) return json({ owner_pin_required: true });
    if (pin !== user) return deniedReply(ownerOnly);
    const store = new Vault(env.DB, env.VAULT_KEY, user, env.GARMIN_PERSONAL_API_KEY);
    if (action === 'status' && request.method === 'GET') {
      const automatic_cleanup = await ensureStorage(env.DB);
      const settings = await store.get('settings'), timeZone = settings?.timeZone ?? 'UTC';
      return json({ configured: !!env.GARMIN_PERSONAL_API_KEY, encryption: 'AES-256-GCM', tool_count: tools.length, automatic_cleanup, timeZone, server_date: today(timeZone) });
    }
    if (action.startsWith('files/') && request.method === 'GET') {
      if (!env.GARMIN_PERSONAL_API_KEY) return json({ error: 'Garmin connection is not configured.' }, 503);
      const id = await store.exportActivityId(action.slice(6));
      if (!id) return json({ error: 'Download expired. Request it again.' }, 404);
      await ensureStorage(env.DB);
      const release = await store.lock();
      try {
        const bytes = await new GarminClient(store, undefined, env.GARMIN_PERSONAL_API_KEY)
          .request('/download-service/files/activity/' + id, {}, true) as Uint8Array<ArrayBuffer>;
        return new Response(bytes, { headers: {
          ...headers, 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="activity-' + id + '.zip"',
        } });
      } finally { await release(); }
    }
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
    if (request.headers.get('origin') !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Invalid origin.' }, 403);
    const input = await body(request);
    if (action === 'configure') return json({ error: 'Configure the managed Garmin secret in Site settings.' }, 403);
    if (action === 'discovery') {
      const metadata = (method: string) => rpc({ jsonrpc: '2.0', id: 1, method }, null, url.origin).then(r => r.json() as Promise<any>);
      const [discovery, listing] = await Promise.all([metadata('server/discover'), metadata('tools/list')]);
      if (discovery.error || listing.error) return json({ error: 'MCP metadata is unavailable.' }, 500);
      const names = listing.result.tools.map((tool: { name: string }) => tool.name);
      return json({ discovery: discovery.result, tools: names, verified: names.length === tools.length && tools.every((tool, i) => names[i] === tool.name) });
    }
    if (action === 'mock-tests') return json(await runMocks());
    if (!['disconnect', 'cleanup-expired', 'verify', 'call'].includes(action)) return json({ error: 'Unknown endpoint.' }, 404);
    await ensureStorage(env.DB);
    if (action === 'cleanup-expired') {
      // An atomic expired-only delete needs no acquisition or second batch.
      const deleted = await store.cleanupExpired();
      return json({ deleted_records: deleted, limit: EXPIRY_BATCH, message: `Removed ${deleted} expired records.` });
    }
    const release = await store.lock();
    try {
      if (action === 'disconnect') {
        await store.clear();
        if (await store.hasRecords()) throw new SafeError('Could not verify that all saved records were cleared.');
        const configured = !!env.GARMIN_PERSONAL_API_KEY;
        const keyStatus = configured ? 'The managed Garmin key remains configured in Site settings.' : 'No managed Garmin key is configured.';
        return json({ configured, verified_empty: true, message: 'Clear verified: no saved records remain for this owner under the current vault key. ' + keyStatus });
      }
      if (action === 'verify') {
        await new GarminClient(store, undefined, env.GARMIN_PERSONAL_API_KEY).request('/userprofile-service/userprofile/settings');
        return json({ verified: true, message: 'Garmin accepted the managed credential.' });
      }
      const result = await call(store, input.name, input.arguments, env.GARMIN_PERSONAL_API_KEY);
      if (input.name === 'garmin_download_activity_file' && result?.blob) {
        const { blob, ...meta } = result;
        return json({ ...meta, download_path: await store.exportLink(parse(input.name, input.arguments).activity_id) });
      }
      return json({ result });
    } finally { await release(); }
  } catch (e) { return json({ error: safe(e) }, 400); }
}
