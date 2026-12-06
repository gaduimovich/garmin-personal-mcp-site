import { Buffer } from 'node:buffer';

export interface Storage {
  get(key: string): Promise<any>;
  put(key: string, value: any, expiresAt?: number): Promise<void>;
  clear(): Promise<void>;
  lock(): Promise<() => Promise<void>>;
}

const enc = new TextEncoder();
// D1 limits each row to 2 MB. Split the authenticated envelope before binding SQL values.
const PART_CHARS = 1024 * 1024;
export const EXPIRY_BATCH = 32;
const deleteExpired = `DELETE FROM encrypted_records WHERE id IN
  (SELECT id FROM encrypted_records WHERE owner=? AND expires_at<=? ORDER BY expires_at LIMIT ?)`;

export class Vault implements Storage {
  private aes?: Promise<CryptoKey>;
  private hmac?: Promise<CryptoKey>;
  private ownerHash?: Promise<string>;
  private connectionHash?: Promise<string>;
  private leaseNonce?: string;

  constructor(private db: D1Database, private secret: string, private user: string, private apiKey?: string) {}

  private keyBytes() {
    const raw = Uint8Array.from(atob(this.secret), c => c.charCodeAt(0));
    if (raw.length !== 32) throw new Error('Encryption is not configured');
    return raw;
  }

  private key() {
    return this.aes ??= crypto.subtle.importKey('raw', this.keyBytes(), 'AES-GCM', false, ['encrypt', 'decrypt']);
  }

  private async hash(text: string) {
    this.hmac ??= crypto.subtle.importKey('raw', this.keyBytes(), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return Buffer.from(await crypto.subtle.sign('HMAC', await this.hmac, enc.encode(text))).toString('base64');
  }

  private owner() { return this.ownerHash ??= this.hash('owner:' + this.user); }
  private async id(key: string) {
    if (this.apiKey && (key === 'bearer' || key.startsWith('cache:') || key.startsWith('file:'))) {
      this.connectionHash ??= this.hash('garmin-credential:' + this.apiKey);
      return this.hash('record:v2:' + JSON.stringify([this.user, await this.connectionHash, key]));
    }
    return this.hash('record:' + this.user + ':' + key);
  }

  async seal(value: unknown, id: string) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(id) }, await this.key(), enc.encode(JSON.stringify(value)),
    );
    return 'v1.' + Buffer.from(iv).toString('base64') + '.' + Buffer.from(cipher).toString('base64');
  }

  async open(payload: string, id: string) {
    const [version, iv, cipher] = payload.split('.');
    if (version !== 'v1') throw new Error('Invalid encryption version');
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: Buffer.from(iv, 'base64'), additionalData: enc.encode(id) },
      await this.key(), Buffer.from(cipher, 'base64'),
    );
    return JSON.parse(new TextDecoder().decode(plain));
  }

  private async read(id: string) {
    // Both arms use the same SQLite snapshot, including during a refresh or disconnect.
    const result = await this.db.prepare(`
      WITH record AS (SELECT id, payload FROM encrypted_records
        WHERE id=? AND owner=? AND (expires_at IS NULL OR expires_at>?))
      SELECT 0 AS part, payload FROM record
      UNION ALL SELECT p.part, p.payload FROM encrypted_record_parts p JOIN record r ON p.id=r.id
      ORDER BY part`).bind(id, await this.owner(), Date.now()).all<{ payload: string }>();
    if (!result.results.length) return null;
    return this.open(result.results.map(row => row.payload).join(''), id);
  }

  // The file itself is never stored. The link carries only an encrypted, short-lived
  // activity ID, bound to this owner and Garmin credential.
  async exportLink(id: string | number) {
    const activityId = String(id);
    if (!/^[1-9]\d{0,24}$/.test(activityId)) throw new Error('Invalid activity ID.');
    const scope = await this.id('file:stateless-export-v1');
    const token = await this.seal({ activityId, expires: Date.now() + 900000 }, scope);
    return '/api/garmin/files/' + Buffer.from(token).toString('base64url');
  }

  async exportActivityId(token: string): Promise<string | null> {
    if (!/^[A-Za-z0-9_-]{32,384}$/.test(token)) return null;
    try {
      const encoded = Buffer.from(token, 'base64url');
      if (encoded.toString('base64url') !== token) return null;
      const value = await this.open(encoded.toString('utf8'), await this.id('file:stateless-export-v1'));
      return typeof value?.activityId === 'string' && /^[1-9]\d{0,24}$/.test(value.activityId) &&
        Number.isSafeInteger(value.expires) && value.expires > Date.now() ? value.activityId : null;
    } catch { return null; }
  }

  async get(key: string) { return (await this.read(await this.id(key)))?.value ?? null; }

  async put(key: string, value: unknown, expiresAt?: number) {
    const [id, owner] = await Promise.all([this.id(key), this.owner()]);
    const payload = await this.seal({ key, value }, id);
    // REPLACE cascades to any old parts. The batch commits the replacement and all new parts atomically.
    const first = payload.slice(0, PART_CHARS);
    const insert = 'INSERT OR REPLACE INTO encrypted_records (id,owner,payload,expires_at)';
    // A lost lease yields NULL for the required owner, aborting the whole batch.
    // This prevents a delayed Garmin response from restoring data after Clear.
    const record = this.leaseNonce
      ? this.db.prepare(insert + ` VALUES (?,(SELECT owner FROM leases
          WHERE owner=? AND nonce=? AND until>?),?,?)`)
          .bind(id, owner, this.leaseNonce, Date.now(), first, expiresAt ?? null)
      : this.db.prepare(insert + ' VALUES (?,?,?,?)').bind(id, owner, first, expiresAt ?? null);
    const statements = [record];
    for (let start = PART_CHARS; start < payload.length; start += PART_CHARS) {
      statements.push(this.db.prepare('INSERT INTO encrypted_record_parts (id,part,payload) VALUES (?,?,?)')
        .bind(id, start / PART_CHARS, payload.slice(start, start + PART_CHARS)));
    }
    if (statements.length === 1) await statements[0].run();
    else await this.db.batch(statements);
  }

  async list(prefix: string) {
    const rows = await this.db.prepare('SELECT id FROM encrypted_records WHERE owner=? AND (expires_at IS NULL OR expires_at>?)')
      .bind(await this.owner(), Date.now()).all<{ id: string }>();
    const out = [];
    for (const { id } of rows.results) {
      const item = await this.read(id);
      // The owner index spans rotations so Clear can remove every generation.
      // Return only records addressable by get() with the current credential.
      if (item?.key.startsWith(prefix) && await this.id(item.key) === id) out.push(item);
    }
    return out;
  }

  async cleanupExpired() {
    // RETURNING counts parent records only, regardless of the number of file parts.
    const rows = await this.db.prepare(deleteExpired + ' RETURNING 1 AS removed')
      .bind(await this.owner(), Date.now(), EXPIRY_BATCH).all();
    return rows.results.length;
  }

  async hasRecords() {
    const row = await this.db.prepare('SELECT 1 FROM encrypted_records WHERE owner=? LIMIT 1')
      .bind(await this.owner()).first();
    return row !== null;
  }

  async clear() {
    const owner = await this.owner();
    if (!this.leaseNonce) {
      await this.db.prepare('DELETE FROM encrypted_records WHERE owner=?').bind(owner).run();
      return;
    }
    const lease = 'SELECT owner FROM leases WHERE owner=? AND nonce=? AND until>?';
    const args = [owner, this.leaseNonce, Date.now()] as const;
    const removed = await this.db.prepare('DELETE FROM encrypted_records WHERE owner=(' + lease + ')').bind(...args).run();
    if (!removed.meta.changes && !await this.db.prepare(lease).bind(...args).first()) {
      throw new Error('The request no longer holds the storage lease.');
    }
  }

  async lock() {
    const owner = await this.owner(), nonce = crypto.randomUUID(), now = Date.now();
    const lease = await this.db.prepare(`INSERT INTO leases (owner,nonce,until) VALUES (?,?,?)
      ON CONFLICT(owner) DO UPDATE SET nonce=excluded.nonce,until=excluded.until WHERE leases.until < ?`)
      .bind(owner, nonce, now + 600000, now).run();
    if (!lease.meta.changes) throw new Error('Another request is running. Try again shortly.');
    this.leaseNonce = nonce;
    return async () => {
      await this.db.prepare('DELETE FROM leases WHERE owner=? AND nonce=?').bind(owner, nonce).run();
      if (this.leaseNonce === nonce) this.leaseNonce = undefined;
    };
  }
}
