import {Vault, type Storage} from './vault';
import {GarminClient,SafeError} from './client';
import {Service} from './service';
import {tools,today} from './tools';
import {runMocks} from './mock';
export interface Runtime { DB:D1Database; VAULT_KEY:string; GARMIN_PERSONAL_API_KEY?:string }
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const schemaReady=new WeakMap<D1Database,Promise<void>>();
const json=(data:any,status=200)=>new Response(JSON.stringify(data),{status,headers:{...headers,'Content-Type':'application/json'}});
async function ensureSchema(db:D1Database){let ready=schemaReady.get(db);if(!ready){ready=(async()=>{await db.prepare('CREATE TABLE IF NOT EXISTS leases (owner text PRIMARY KEY NOT NULL, nonce text NOT NULL, until integer NOT NULL)').run();await db.prepare('CREATE TABLE IF NOT EXISTS encrypted_records (id text PRIMARY KEY NOT NULL, owner text NOT NULL, payload text NOT NULL)').run()})();schemaReady.set(db,ready);void ready.catch(()=>schemaReady.delete(db))}await ready}
export async function body(request:Request){if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))throw new SafeError('JSON content type required.');const data=await request.text();if(data.length>30000)throw new SafeError('Request too large.');try{return JSON.parse(data)}catch{throw new SafeError('Invalid JSON.')}}
export function safe(error:unknown){return error instanceof SafeError?error.message:'Request failed. Check your inputs and connection, then try again.'}
export async function rpc(msg:any,store:Storage|null,origin:string,now:string,apiKey?:string){const id=msg?.id??null;const ok=(result:any)=>json({jsonrpc:'2.0',id,result});const err=(code:number,message:string)=>json({jsonrpc:'2.0',id,error:{code,message}});if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string')return err(-32600,'Invalid JSON-RPC request.');
 if(msg.method==='server/discover')return ok({supportedVersions:['2026-07-28'],capabilities:{tools:{}}});
 if(msg.method==='initialize')return ok({protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'Garmin Personal Site',version:'1.0.0'},instructions:'Use only for the owner’s Garmin data. Never request API keys through tools. Configure credentials on the private Site.'});
 if(msg.method.startsWith('notifications/'))return new Response(null,{status:202,headers});
 if(msg.method==='ping')return ok({});if(msg.method==='tools/list')return ok({tools});
 if(msg.method!=='tools/call')return err(-32601,'Method not found.');if(!store)return err(-32001,'Sign in to the personal Site.');
 let release:(()=>Promise<void>)|undefined;try{release=await store.lock();const result=await new Service(store,new GarminClient(store,fetch,apiKey),now).call(msg.params?.name,msg.params?.arguments);if(result?.blob&&result?.download_path){const {blob,...meta}=result;return ok({content:[{type:'text',text:JSON.stringify({...meta,download_url:origin+meta.download_path})},{type:'resource',resource:{uri:origin+meta.download_path,mimeType:'application/zip',blob}}],isError:false})}return ok({content:[{type:'text',text:JSON.stringify(result)}],isError:false})}catch(e){return ok({content:[{type:'text',text:safe(e)}],isError:true})}finally{await release?.()}}
export async function handle(request:Request,env:Runtime){const u=new URL(request.url);const user=request.headers.get('oai-authenticated-user-id');let store:Vault|null=null;try{if(user&&env.DB&&env.VAULT_KEY){await ensureSchema(env.DB);store=new Vault(env.DB,env.VAULT_KEY,user)}
 if(u.pathname==='/mcp'){if(request.method!=='POST')return json({error:'Use MCP JSON-RPC POST.'},405);if(request.headers.get('origin')&&request.headers.get('origin')!==u.origin)return json({error:'Invalid origin.'},403);return rpc(await body(request),store,u.origin,store?(await store.get('settings'))?.todayOverride??today((await store.get('settings'))?.timeZone??'UTC'):today(),env.GARMIN_PERSONAL_API_KEY)}
 if(!user)return json({error:'Sign in to your personal Site.'},401);if(!store)return json({error:'Encrypted storage is not configured.'},503);
 const action=u.pathname.replace('/api/garmin/','');
 if(action==='status'&&request.method==='GET'){const s=await store.get('settings');return json({configured:!!env.GARMIN_PERSONAL_API_KEY,encryption:'AES-256-GCM',tool_count:tools.length,timeZone:s?.timeZone??'UTC',server_date:today(s?.timeZone??'UTC')})}
 if(action.startsWith('files/')&&request.method==='GET'){const id=action.slice(6);if(!/^[a-f0-9-]{36}$/.test(id))return json({error:'Invalid file.'},400);const file=await store.get('file:'+id);if(!file||file.expires<Date.now())return json({error:'Download expired. Request it again.'},404);return new Response(Uint8Array.from(atob(file.blob),c=>c.charCodeAt(0)),{headers:{...headers,'Content-Type':'application/zip','Content-Disposition':'attachment; filename="'+file.filename+'"'}})}
 if(request.method!=='POST')return json({error:'Method not allowed.'},405);
 if(request.headers.get('origin')!==u.origin||request.headers.get('sec-fetch-site')==='cross-site')return json({error:'Invalid origin.'},403);
 const input=await body(request);let release:(()=>Promise<void>)|undefined;
 try{release=await store.lock();
 if(action==='discovery'){
  const settings=await store.get('settings'),now=settings?.todayOverride??today(settings?.timeZone??'UTC');
  const discovery=await rpc({jsonrpc:'2.0',id:1,method:'server/discover'},store,u.origin,now,env.GARMIN_PERSONAL_API_KEY);
  const listing=await rpc({jsonrpc:'2.0',id:2,method:'tools/list'},store,u.origin,now,env.GARMIN_PERSONAL_API_KEY);
  const d=await discovery.json() as any,l=await listing.json() as any;
  if(d.error||l.error)return json({error:'MCP metadata is unavailable.'},500);
  const names=l.result?.tools?.map((tool:any)=>tool.name)??[];
  return json({discovery:d.result,tools:names,verified:names.length===tools.length&&tools.every((tool,index)=>names[index]===tool.name)});
 }
 if(action==='configure'){return json({error:'Credential entry is disabled; configure the managed Garmin secret.'},403)}
 if(action==='disconnect'){await store.clear();return json({configured:!!env.GARMIN_PERSONAL_API_KEY,message:'Encrypted bearer tokens and cached Garmin data were deleted. The managed Garmin key remains configured in Site settings.'})}
 if(action==='verify'){await new GarminClient(store,fetch,env.GARMIN_PERSONAL_API_KEY).request('/userprofile-service/userprofile/settings');return json({verified:true,message:'Garmin accepted the managed credential.'})}
 if(action==='mock-tests')return json(await runMocks());
 if(action==='call'){const result=await new Service(store,new GarminClient(store,fetch,env.GARMIN_PERSONAL_API_KEY),today((await store.get('settings'))?.timeZone??'UTC')).call(input.name,input.arguments);if(result?.blob){const {blob,...meta}=result;return json(meta)}return json({result})}
 return json({error:'Unknown endpoint.'},404);
 }finally{await release?.()}
 }catch(e){return json({error:safe(e)},400)}}
