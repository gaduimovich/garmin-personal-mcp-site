import type {Storage} from './vault';
import {GarminClient,TOKEN_PATH} from './client';
import {Service} from './service';
import {tools} from './tools';
export class MemoryStore implements Storage {
 data=new Map<string,any>();async get(k:string){return this.data.get(k)??null}async put(k:string,v:any){this.data.set(k,v)}async list(prefix:string){return [...this.data].filter(([k])=>k.startsWith(prefix)).map(([key,value])=>({key,value}))}async clear(){this.data.clear()}async lock(){return async()=>{}}
}
export async function runMocks(){const store=new MemoryStore();await store.put('credential',{key:'MOCK_ONLY_NOT_A_CREDENTIAL'});const calls:string[]=[];const transport:typeof fetch=async(input,init)=>{const url=new URL(String(input));calls.push(url.pathname);if(url.pathname===TOKEN_PATH){const p=btoa(JSON.stringify({exp:Math.floor(Date.now()/1000)+86400})).replaceAll('=','');return new Response('mock.'+p+'.signature')}if(url.pathname.startsWith('/download-service/'))return new Response(new Uint8Array([80,75,3,4]));return Response.json({mock:true,path:url.pathname,query:Object.fromEntries(url.searchParams),data:[{calendarDate:'2026-12-05',steps:8000}]})};
 const service=new Service(store,new GarminClient(store,transport),'2026-12-05');const results=[];for(const tool of tools){const args=tool.inputSchema.required.includes('activity_id')?{activity_id:'123'}:{};try{const r=await service.call(tool.name,args);results.push({name:tool.name,passed:r!==undefined})}catch{results.push({name:tool.name,passed:false})}}return {mode:'mock',passed:results.every(x=>x.passed),count:results.length,network:'Injected in-memory responses; no Garmin requests or real credentials.',results}}
