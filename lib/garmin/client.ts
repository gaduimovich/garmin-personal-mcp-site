import type {Storage} from './vault';
export type Transport=typeof fetch;
export class SafeError extends Error {}
export const BASE='https://personal.connectapi.garmin.com';
export const TOKEN_PATH='/personalapitoken-service/personal-api/personal-api-key/token';
const MAX_JSON=8*1024*1024,MAX_FILE=4*1024*1024;
export async function limited(r:Response,max:number){if(Number(r.headers.get('content-length'))>max)throw new SafeError('Garmin response exceeds the test Site size limit.');if(!r.body)return new Uint8Array();const reader=r.body.getReader(),chunks:Uint8Array[]=[];let total=0;while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>max){await reader.cancel();throw new SafeError('Garmin response exceeds the test Site size limit.')}chunks.push(value)}const out=new Uint8Array(total);let i=0;for(const c of chunks){out.set(c,i);i+=c.length}return out}
function check(r:Response){if(r.ok)return;const messages:Record<number,string>={401:'Garmin rejected the credential. Create a fresh Personal API key.',403:'Garmin denied access to this data or hosted client.',429:'Garmin rate limit reached. Wait before trying again.',404:'Garmin has no resource at this endpoint for this account.'};throw new SafeError(messages[r.status]??'Garmin request failed (HTTP '+r.status+').')}
export function jwtExpiry(token:string){try{const p=token.split('.');if(p.length!==3)throw 0;const claim=JSON.parse(atob(p[1].replaceAll('-','+').replaceAll('_','/')));if(typeof claim.exp!=='number'||!Number.isFinite(claim.exp)||claim.exp<=Date.now()/1000)throw 0;return claim.exp}catch{throw new SafeError('Garmin did not return a valid unexpired bearer token.')}}
export class GarminClient {
 constructor(private store:Storage,private transport:Transport=globalThis.fetch,private managedApiKey?:string){}
 get credentialConfigured(){return !!this.managedApiKey}
 private async send(input:RequestInfo|URL,init?:RequestInit){
  const stage=init?.method==='POST'?'token exchange':'data request';const transport=this.transport;
  try{return await (transport===globalThis.fetch?globalThis.fetch(input,init):transport.call(globalThis,input,init))}
  catch(error){const top=error as {name?:string,message?:string,cause?:{code?:string,message?:string}};const hint=[top?.name,top?.message,top?.cause?.code,top?.cause?.message].filter(Boolean).join(' ');
   const kind=/illegal invocation|incorrect .this. reference/i.test(hint)?'Worker fetch binding':/enotfound|eai_again|dns/i.test(hint)?'DNS':/certificate|\btls\b|\bssl\b/i.test(hint)?'TLS':/timeout|timed out|abort/i.test(hint)?'timeout':/forbidden|not allowed|block|policy|egress/i.test(hint)?'outbound access':'transport';
   throw new SafeError('The Site could not connect to Garmin. Please try again later. ('+stage+': '+kind+')')
  }
 }
 async exchange(key:string){const r=await this.send(BASE+TOKEN_PATH,{method:'POST',headers:{Authorization:'ApiKey '+key,Accept:'*/*'},redirect:'manual',signal:AbortSignal.timeout(25000)});check(r);let token=new TextDecoder().decode(await limited(r,65536)).trim();try{const j=JSON.parse(token);token=typeof j==='string'?j:j.access_token}catch{}if(typeof token!=='string')throw new SafeError('Garmin returned an invalid token.');const expires_at=jwtExpiry(token);return {access_token:token,expires_at,obtained_at:Date.now()/1000}}
 async token(force=false){const key=this.managedApiKey;if(!key)throw new SafeError('The owner has not configured the Garmin Personal API managed secret.');let t=await this.store.get('bearer');if(!force&&t&&t.expires_at-Date.now()/1000>Math.min(3600,(t.expires_at-t.obtained_at)/2))return t.access_token;t=await this.exchange(key);await this.store.put('bearer',t);return t.access_token}
 async request(path:string,params:Record<string,any>={},binary=false){if(!path.startsWith('/')||path.startsWith('//')||/[?#\\]/.test(path)||path.includes('..'))throw new SafeError('Invalid Garmin path.');const url=new URL(BASE+path);for(const [k,v]of Object.entries(params))if(v!==undefined&&v!==null)url.searchParams.set(k,String(v));let token=await this.token();const run=()=>this.send(url,{headers:{Authorization:'Bearer '+token,Accept:binary?'application/zip':'application/json'},redirect:'manual',signal:AbortSignal.timeout(25000)});let r=await run();if(r.status===401){await r.body?.cancel();token=await this.token(true);r=await run()}check(r);const bytes=await limited(r,binary?MAX_FILE:MAX_JSON);if(binary){if(!bytes.length)throw new SafeError('Garmin returned an empty activity file.');return bytes}if(!bytes.length)return null;try{return JSON.parse(new TextDecoder().decode(bytes))}catch{throw new SafeError('Garmin returned an invalid JSON response.')}}
}
