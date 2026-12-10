import type { Storage } from './vault';
export type Transport = typeof fetch;
export class SafeError extends Error {}
export const BASE = 'https://personal.connectapi.garmin.com';
export const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
export const MAX_JSON = 8 * 1024 * 1024;
const MAX_FILE = 4 * 1024 * 1024;
const ACCEPT_ACTIVITY_FILE = 'application/zip, application/x-zip-compressed, application/octet-stream';

export async function limited(message: Request | Response, max: number, error = 'Garmin response exceeds the Site size limit.') {
  const stream = message.body;
  if (Number(message.headers.get('content-length')) > max) {
    await stream?.cancel();
    throw new SafeError(error);
  }
  if (!stream) return new Uint8Array();
  const reader = stream.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel();
        throw new SafeError(error);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

async function check(response: Response) {
  if (response.ok) return;
  await response.body?.cancel();
  const messages: Record<number, string> = {
    401: 'Garmin rejected the credential. Create a fresh Personal API key.',
    403: 'Garmin denied access to this data or hosted client.',
    429: 'Garmin rate limit reached. Wait before trying again.',
    404: 'Garmin has no resource at this endpoint for this account.',
  };
  throw new SafeError(messages[response.status] ?? 'Garmin request failed (HTTP ' + response.status + ').');
}

export function jwtExpiry(token: string) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error();
    const { exp } = JSON.parse(atob(parts[1].replaceAll('-', '+').replaceAll('_', '/')));
    if (!Number.isFinite(exp) || exp <= Date.now() / 1000) throw new Error();
    return exp as number;
  } catch { throw new SafeError('Garmin did not return a valid unexpired bearer token.'); }
}

interface Bearer { access_token: string; expires_at: number; obtained_at: number }
export class GarminClient {
  private bearer?: Bearer;
  constructor(private store: Storage, private transport: Transport = globalThis.fetch, private managedApiKey?: string) {}

  get credentialConfigured() { return !!this.managedApiKey; }

  private async send(input: RequestInfo | URL, init: RequestInit) {
    const transport = this.transport;
    try {
      // The native Worker fetch must retain its receiver and be invoked directly.
      return await (transport === globalThis.fetch
        ? globalThis.fetch(input, init)
        : transport.call(globalThis, input, init));
    } catch {
      throw new SafeError('The Site could not connect to Garmin. Please try again later.');
    }
  }

  async exchange(key: string): Promise<Bearer> {
    const r = await this.send(BASE + TOKEN_PATH, {
      method: 'POST', headers: { Authorization: 'ApiKey ' + key, Accept: '*/*' },
      cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(25000),
    });
    await check(r);
    let token = new TextDecoder().decode(await limited(r, 65536)).trim();
    try {
      const parsed = JSON.parse(token);
      token = typeof parsed === 'string' ? parsed : parsed?.access_token;
    } catch { /* Garmin also returns a plain JWT. */ }
    if (typeof token !== 'string') throw new SafeError('Garmin returned an invalid token.');
    return { access_token: token, expires_at: jwtExpiry(token), obtained_at: Date.now() / 1000 };
  }

  async token(force = false) {
    if (!this.managedApiKey) throw new SafeError('The owner has not configured the Garmin Personal API managed secret.');
    if (!force) {
      const token: Bearer | null = this.bearer ?? await this.store.get('bearer');
      if (token && token.expires_at - Date.now() / 1000 > Math.min(3600, (token.expires_at - token.obtained_at) / 2)) {
        this.bearer = token;
        return token.access_token;
      }
    }
    this.bearer = undefined;
    const token = await this.exchange(this.managedApiKey);
    await this.store.put('bearer', token, token.expires_at * 1000);
    this.bearer = token;
    return token.access_token;
  }

  async request(path: string, params: Record<string, unknown> = {}, binary = false) {
    if (!path.startsWith('/') || path.startsWith('//') || /[?#\\]/.test(path) || path.includes('..')) throw new SafeError('Invalid Garmin path.');
    const url = new URL(BASE + path);
    if (url.origin !== BASE) throw new SafeError('Invalid Garmin origin.');
    for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
    const run = (token: string) => this.send(url, {
      headers: { Authorization: 'Bearer ' + token, Accept: binary ? ACCEPT_ACTIVITY_FILE : 'application/json' },
      cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(25000),
    });
    let response = await run(await this.token());
    if (response.status === 401) {
      await response.body?.cancel();
      response = await run(await this.token(true));
    }
    await check(response);
    const bytes = await limited(response, binary ? MAX_FILE : MAX_JSON);
    if (binary) {
      if (!bytes.length) throw new SafeError('Garmin returned an empty activity file.');
      return bytes;
    }
    if (!bytes.length) return null;
    try { return JSON.parse(new TextDecoder().decode(bytes)); }
    catch { throw new SafeError('Garmin returned an invalid JSON response.'); }
  }
}
