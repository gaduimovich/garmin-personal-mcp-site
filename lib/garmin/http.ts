import { Buffer } from 'node:buffer';
import { Vault, type Storage } from './vault';
import { GarminClient, SafeError, limited } from './client';
import { Service } from './service';
import { tools, today } from './tools';
import { runMocks } from './mock';

export interface Runtime {
  DB: D1Database;
  VAULT_KEY: string;
  GARMIN_PERSONAL_API_KEY?: string;
  GARMIN_OWNER_EMAIL?: string;
}
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });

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
  if (!apiKey) throw new SafeError('The owner has not configured the Garmin Personal API managed secret.');
  if (!now) {
    const settings = await store.get('settings');
    now = settings?.todayOverride ?? today(settings?.timeZone ?? 'UTC');
  }
  return new Service(store, new GarminClient(store, fetch, apiKey), now).call(name, args);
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
      if (msg.params?.name === 'garmin_download_activity_file' && result?.blob && result?.download_path) {
        const { blob, ...meta } = result;
        const uri = origin + meta.download_path;
        return ok({ content: [
          { type: 'text', text: JSON.stringify({ ...meta, download_url: uri }) },
          { type: 'resource', resource: { uri, mimeType: 'application/zip', blob } },
        ], isError: false });
      }
      return ok({ content: [{ type: 'text', text: JSON.stringify(result) }], isError: false });
    } finally { await release(); }
  } catch (e) { return ok({ content: [{ type: 'text', text: safe(e) }], isError: true }); }
}

function accessError(request: Request, env: Runtime, user: string | null): AccessError | undefined {
  if (!user) return { status: 401, message: 'Sign in to the personal Site.' };
  const owner = env.GARMIN_OWNER_EMAIL?.trim().toLowerCase();
  if (!owner) return { status: 503, message: 'Configure GARMIN_OWNER_EMAIL in the private Site settings.' };
  if (request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase() !== owner) {
    return { status: 403, message: 'This Garmin connection is restricted to its owner.' };
  }
  if (!env.DB || !env.VAULT_KEY) return { status: 503, message: 'Encrypted storage is not configured.' };
}

export async function handle(request: Request, env: Runtime) {
  const url = new URL(request.url), user = request.headers.get('oai-authenticated-user-id');
  const denied = accessError(request, env, user);
  const store = !denied && user ? new Vault(env.DB, env.VAULT_KEY, user, env.GARMIN_PERSONAL_API_KEY) : null;
  try {
    if (url.pathname === '/mcp') {
      if (request.method !== 'POST') return json({ error: 'Use MCP JSON-RPC POST.' }, 405);
      const origin = request.headers.get('origin');
      if ((origin !== null && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Invalid origin.' }, 403);
      return await rpc(await body(request), store, url.origin, undefined, env.GARMIN_PERSONAL_API_KEY, denied);
    }
    if (denied) return json({ error: denied.message }, denied.status);
    if (!store) return json({ error: 'Encrypted storage is not configured.' }, 503);
    const action = url.pathname.slice('/api/garmin/'.length);
    if (action === 'status' && request.method === 'GET') {
      const settings = await store.get('settings'), timeZone = settings?.timeZone ?? 'UTC';
      return json({ configured: !!env.GARMIN_PERSONAL_API_KEY, encryption: 'AES-256-GCM', tool_count: tools.length, timeZone, server_date: today(timeZone) });
    }
    if (action.startsWith('files/') && request.method === 'GET') {
      const id = action.slice(6);
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return json({ error: 'Invalid file.' }, 400);
      if (!env.GARMIN_PERSONAL_API_KEY) return json({ error: 'Garmin connection is not configured.' }, 503);
      const file = await store.get('file:' + id);
      if (!file || file.expires <= Date.now()) return json({ error: 'Download expired. Request it again.' }, 404);
      return new Response(Buffer.from(file.blob, 'base64'), { headers: {
        ...headers, 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="' + file.filename + '"',
      } });
    }
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
    if (request.headers.get('origin') !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Invalid origin.' }, 403);
    const input = await body(request);
    if (action === 'configure') return json({ error: 'Configure the managed Garmin secret in Site settings.' }, 403);
    if (action === 'mock-tests') return json(await runMocks());
    if (!['disconnect', 'verify', 'call'].includes(action)) return json({ error: 'Unknown endpoint.' }, 404);
    const release = await store.lock();
    try {
      if (action === 'disconnect') {
        await store.clear();
        const configured = !!env.GARMIN_PERSONAL_API_KEY;
        const keyStatus = configured ? 'The managed Garmin key remains configured in Site settings.' : 'No managed Garmin key is configured.';
        return json({ configured, message: 'Encrypted bearer tokens and cached Garmin data were deleted. ' + keyStatus });
      }
      if (action === 'verify') {
        await new GarminClient(store, fetch, env.GARMIN_PERSONAL_API_KEY).request('/userprofile-service/userprofile/settings');
        return json({ verified: true, message: 'Garmin accepted the managed credential.' });
      }
      const result = await call(store, input.name, input.arguments, env.GARMIN_PERSONAL_API_KEY);
      if (input.name === 'garmin_download_activity_file' && result?.blob) {
        const { blob, ...meta } = result;
        return json(meta);
      }
      return json({ result });
    } finally { await release(); }
  } catch (e) { return json({ error: safe(e) }, 400); }
}
