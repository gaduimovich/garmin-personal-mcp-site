export interface Storage { get(key:string):Promise<any>; put(key:string,value:any):Promise<void>; list(prefix:string):Promise<{key:string,value:any}[]>; clear():Promise<void>; lock():Promise<()=>Promise<void>> }
const enc = new TextEncoder();
function bytes(s:string){return Uint8Array.from(atob(s),c=>c.charCodeAt(0))}
function b64(a:Uint8Array){return btoa(String.fromCharCode(...a))}
export class Vault implements Storage {
  constructor(private db:D1Database, private secret:string, private user:string){}
  private async key(){ if(!this.secret || bytes(this.secret).length!==32) throw new Error('Encryption is not configured'); return crypto.subtle.importKey('raw',bytes(this.secret),'AES-GCM',false,['encrypt','decrypt']) }
  private async hash(s:string){const k=await crypto.subtle.importKey('raw',bytes(this.secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);return b64(new Uint8Array(await crypto.subtle.sign('HMAC',k,enc.encode(s))))}
  private owner(){return this.hash('owner:'+this.user)}
  private id(k:string){return this.hash('record:'+this.user+':'+k)}
  async seal(value:any,id:string){const iv=crypto.getRandomValues(new Uint8Array(12)); const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(id)},await this.key(),enc.encode(JSON.stringify(value)));return 'v1.'+b64(iv)+'.'+b64(new Uint8Array(cipher))}
  async open(payload:string,id:string){const [v,iv,cipher]=payload.split('.');if(v!=='v1')throw new Error('Invalid encryption version');return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(iv),additionalData:enc.encode(id)},await this.key(),bytes(cipher))))}
  async get(key:string){const id=await this.id(key);const r=await this.db.prepare('SELECT payload FROM encrypted_records WHERE id=? AND owner=?').bind(id,await this.owner()).first<{payload:string}>();return r ? (await this.open(r.payload,id)).value : null}
  async put(key:string,value:any){const id=await this.id(key); await this.db.prepare('INSERT INTO encrypted_records (id,owner,payload) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').bind(id,await this.owner(),await this.seal({key,value},id)).run()}
  async list(prefix:string){const r=await this.db.prepare('SELECT id,payload FROM encrypted_records WHERE owner=?').bind(await this.owner()).all<{id:string,payload:string}>(); const out=[];for(const x of r.results){const item=await this.open(x.payload,x.id);if(item.key.startsWith(prefix))out.push(item)}return out}
  async clear(){await this.db.prepare('DELETE FROM encrypted_records WHERE owner=?').bind(await this.owner()).run()}
  async lock(){const owner=await this.owner(),nonce=crypto.randomUUID();const r=await this.db.prepare('INSERT INTO leases (owner,nonce,until) VALUES (?,?,?) ON CONFLICT(owner) DO UPDATE SET nonce=excluded.nonce,until=excluded.until WHERE leases.until < ?').bind(owner,nonce,Date.now()+600000,Date.now()).run();if(!r.meta.changes)throw new Error('Another request is running. Try again shortly.');return async()=>{await this.db.prepare('DELETE FROM leases WHERE owner=? AND nonce=?').bind(owner,nonce).run()}}
}
