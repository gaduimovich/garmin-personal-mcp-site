import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {mock} from 'node:test';
import {formatWithOptions} from 'node:util';
import {Vault} from '../lib/garmin/vault';
import {GarminClient,SafeError,TOKEN_PATH,BASE} from '../lib/garmin/client';
import {Service,summarize} from '../lib/garmin/service';
import {MemoryStore,runMocks} from '../lib/garmin/mock';
import {rpc,handle,body} from '../lib/garmin/http';
import {tools,parse,iso,dateRange} from '../lib/garmin/tools';
// Every upstream response in this suite must come from an explicit fixture.
globalThis.fetch = async () => { throw new Error('Unexpected outbound fetch in synthetic test'); };
const deploymentNames=['garmin_get_user_settings','garmin_search_activities','garmin_get_activity','garmin_get_activity_workouts','garmin_download_activity_file','garmin_get_daily_summary','garmin_get_daily_summaries','garmin_get_steps','garmin_get_stress','garmin_get_hydration','garmin_get_wellness_activities','garmin_get_sleep','garmin_get_sleep_summaries','garmin_get_heart_rate','garmin_get_heart_rate_zones','garmin_get_hrv','garmin_get_hrv_summaries','garmin_get_body_battery','garmin_get_spo2','garmin_get_fitness_age','garmin_get_weight_entries','garmin_get_weight_summary','garmin_get_weight_goals','garmin_get_nutrition_log','garmin_get_menstrual_cycle_summary','garmin_get_menstrual_cycle_day'];
const tests:{name:string,passed:boolean}[]=[];
async function test(name:string,f:()=>any){await f();tests.push({name,passed:true});console.log('PASS '+name)}
function database(applySchema = true) {
  const db = new DatabaseSync(':memory:');
  if (applySchema) {
    for (const file of readdirSync('drizzle').filter(f => f.endsWith('.sql')).sort()) db.exec(readFileSync('drizzle/' + file, 'utf8'));
    db.prepare('INSERT INTO garmin_owner_pin(slot,user_id) VALUES (1,?)').run('owner-A');
  }
  const counts = { reads: 0, writes: 0 };
  const api = {
    prepare(sql: string) {
      let args: any[] = [];
      const p = {
        bind(...values: any[]) { args = values; return p; },
        async first() { counts.reads++; return db.prepare(sql).get(...args) ?? null; },
        async all() { counts.reads++; return { results: db.prepare(sql).all(...args) }; },
        async run() { counts.writes++; return { meta: { changes: Number(db.prepare(sql).run(...args).changes) } }; },
      };
      return p;
    },
    async batch(statements: { run(): Promise<unknown> }[]) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const statement of statements) out.push(await statement.run());
        db.exec('COMMIT');
        return out;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
  return { db, api: api as unknown as D1Database, counts };
}
const ownerHeaders = { 'oai-authenticated-user-id': 'owner-A', 'oai-authenticated-user-email': 'owner@example.invalid' };
const ownerEnv = { GARMIN_OWNER_EMAIL: 'owner@example.invalid' };
const {db,api}=database(),secret=btoa('a'.repeat(32)),vault=new Vault(api,secret,'owner-A');
await test('All 26 deployment names plus 9 upstream-compatible tools are unique and mock-executable',async()=>{assert.equal(deploymentNames.length,26);assert.ok(deploymentNames.every(name=>tools.some(tool=>tool.name===name)));assert.equal(tools.length,35);assert.equal(new Set(tools.map(t=>t.name)).size,35);const m=await runMocks();assert.equal(m.count,35);assert.ok(m.passed)});
await test('Real SQLite contains encrypted credentials and health payloads only',async()=>{await vault.put('credential',{key:'sensitive-api-key'});await vault.put('cache:2026-12-05',{steps:9876,menstrualCycle:'sensitive-health'});const rows=JSON.stringify(db.prepare('SELECT * FROM encrypted_records').all());for(const word of ['sensitive-api-key','9876','sensitive-health','2026-12-05','owner-A'])assert.ok(!rows.includes(word));assert.equal((await vault.get('credential')).key,'sensitive-api-key');assert.equal((await vault.list('cache:')).length,1)});
await test('Fresh IV, tamper rejection, record binding, wrong-key rejection',async()=>{const a=await vault.seal({v:'secret'},'record');const b=await vault.seal({v:'secret'},'record');assert.notEqual(a,b);await assert.rejects(()=>vault.open(a,'other'));await assert.rejects(()=>vault.open(a.slice(0,-4)+'AAAA','record'));await assert.rejects(()=>new Vault(api,btoa('b'.repeat(32)),'owner-A').open(a,'record'))});
await test('Stateless export links expire and bind to owner and current Garmin key', async () => {
  const {api, counts} = database();
  const a = new Vault(api, secret, 'owner-A', 'key-A');
  const token = (await a.exportLink(55)).split('/').at(-1)!;
  assert.equal(await a.exportActivityId(token), '55');
  assert.equal(await new Vault(api, secret, 'owner-B', 'key-A').exportActivityId(token), null);
  assert.equal(await new Vault(api, secret, 'owner-A', 'key-B').exportActivityId(token), null);
  const timer = mock.method(Date, 'now', () => 9999999999999);
  try { assert.equal(await a.exportActivityId(token), null); } finally { timer.mock.restore(); }
  assert.deepEqual(counts, {reads: 0, writes: 0});
});
await test('User isolation and lease exclusion use SQLite',async()=>{assert.equal(await new Vault(api,secret,'owner-B').get('credential'),null);assert.deepEqual(await new Vault(api,secret,'owner-B').list(''),[]);const release=await vault.lock();await assert.rejects(()=>vault.lock());await release();await (await vault.lock())()});
await test('Server rejects anonymous and service-only identities, cross-origin writes and readback',async()=>{const env={DB:api,VAULT_KEY:secret,...ownerEnv},origin='https://test.chatgpt.site';assert.equal((await handle(new Request(origin+'/api/garmin/status'),env)).status,401);const status=await handle(new Request(origin+'/api/garmin/status',{headers:{...ownerHeaders}}),env);assert.equal(status.status,200);const text=await status.text();assert.ok(!text.includes('sensitive-api-key'));const serviceOnly=await handle(new Request(origin+'/mcp',{method:'POST',headers:{'OAI-Sites-Authorization':'Bearer FAKE-SERVICE-CANARY','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'garmin_get_sleep',arguments:{date:'2026-12-05'}}})}),env);const serviceResult=await serviceOnly.json() as any;assert.equal(serviceResult.error.code,-32001);assert.match(serviceResult.error.message,/Sign in to the personal Site/);const response=await handle(new Request(origin+'/api/garmin/disconnect',{method:'POST',headers:{...ownerHeaders,origin:'https://evil.test','Content-Type':'application/json'},body:'{}'}),env);assert.equal(response.status,403);assert.ok(await vault.get('credential'))});
await test('MCP discovery, initialize, tools/list and safe unconfigured failure',async()=>{const store=new MemoryStore(),send=async(method:string,params?:any)=>(await rpc({jsonrpc:'2.0',id:1,method,params},store,'https://test.chatgpt.site','2026-12-05')).json() as Promise<any>;assert.equal((await send('server/discover')).result.supportedVersions[0],'2026-07-28');assert.ok((await send('initialize')).result.capabilities.tools);assert.equal((await send('tools/list')).result.tools.length,35);const c=await send('tools/call',{name:'garmin_get_sleep',arguments:{date:'2026-12-05'}});assert.equal(c.result.isError,true);assert.match(c.result.content[0].text,/managed secret/)});
const jwt=(exp=Date.now()/1000+86400)=>'header.'+btoa(JSON.stringify({exp})).replaceAll('=','')+'.signature';
await test('Official key exchange format, encrypted token cache and no redirect',async()=>{const m=new MemoryStore();await m.put('credential',{key:'PERSONAL-KEY'});let n=0;const client=new GarminClient(m,async(url,init)=>{n++;assert.equal(String(url),BASE+TOKEN_PATH);assert.equal(new Headers(init?.headers).get('Authorization'),'ApiKey PERSONAL-KEY');assert.equal(init?.method,'POST');assert.equal(init?.cache,'no-store');assert.equal(init?.redirect,'manual');return new Response(jwt())},'PERSONAL-KEY');assert.ok(await client.token());await client.token();assert.equal(n,1)});
await test('401 refresh retries once, 429/403 errors never leak upstream text',async()=>{const m=new MemoryStore();await m.put('credential',{key:'PERSONAL-KEY'});let gets=0;const c=new GarminClient(m,async(url)=>{if(String(url).includes(TOKEN_PATH))return new Response(jwt());gets++;return gets===1?new Response('SECRET',{status:401}):Response.json({ok:true})},'PERSONAL-KEY');assert.deepEqual(await c.request('/userprofile-service/userprofile/settings'),{ok:true});assert.equal(gets,2);for(const status of [429,403]){const bad=new GarminClient(m,async()=>new Response('sensitive-token',{status}),'PERSONAL-KEY');await assert.rejects(()=>bad.request('/foo'),e=>e instanceof SafeError&&!e.message.includes('sensitive-token'))}});
await test('28-day and 31-day endpoint chunk boundaries are inclusive without gaps',async()=>{for(const [name,chunk,metric]of [['garmin_get_steps',28,'steps'],['garmin_get_hydration',31,'hydration']] as const){const m=new MemoryStore();await m.put('credential',{key:'k'});const urls:URL[]=[];const c=new GarminClient(m,async(url)=>{if(String(url).includes(TOKEN_PATH))return new Response(jwt());urls.push(new URL(String(url)));return Response.json([])},'k');await new Service(m,c,'2026-12-05').call(name,{start_date:'2026-01-01',end_date:'2026-02-05'});assert.equal(urls.length,2);assert.equal(urls[0].pathname,`/usersummary-service/stats/${metric}/daily/2026-01-01/2026-01-${chunk}`);assert.match(urls[1].pathname,chunk===28?/2026-01-29\/2026-02-05$/:/2026-02-01\/2026-02-05$/)}});
await test('Validation blocks invalid dates, IDs, unknown fields, long ranges and prototype paths',()=>{assert.throws(()=>iso('2026-02-30'));assert.throws(()=>parse('garmin_get_activity',{activity_id:'../secret'}));assert.throws(()=>parse('garmin_get_sleep',{key:'leak'}));assert.throws(()=>dateRange({start_date:'2020-01-01',end_date:'2026-01-01'},'2026-12-05'));assert.throws(()=>parse('garmin_get_sleep',{fields:['__proto__.x']}));assert.equal(iso('yesterday','2026-12-05'),'2026-12-04')});
await test('Default summaries omit identifiers and cap arrays; raw data requires opt-in',async()=>{const fixture={calendarDate:'2026-12-05',steps:9876,userId:'private-user',heartRate:{min:42,values:[1,2,3,4,5]}};const client={request:async()=>fixture} as unknown as GarminClient;const service=new Service(new MemoryStore(),client,'2026-12-05');const compact=await service.call('garmin_get_daily_summary',{date:'2026-12-05'});assert.equal(compact.userId,undefined);assert.equal(compact.heartRate.values.count,5);assert.deepEqual(compact.heartRate.values.items,[1,2,3]);assert.equal(compact.heartRate.values.omitted_count,2);const selected=await service.call('garmin_get_daily_summary',{date:'2026-12-05',fields:['userId','steps']});assert.equal(selected.userId,undefined);assert.equal(selected.steps,9876);assert.equal(Object.hasOwn(selected,'calendarDate'),false);const explicitlyRaw=await service.call('garmin_get_daily_summary',{date:'2026-12-05',fields:['userId','steps'],raw:true});assert.equal(explicitlyRaw.userId,'private-user');assert.equal(explicitlyRaw.steps,9876);const complete=await service.call('garmin_get_daily_summary',{date:'2026-12-05',raw:true});assert.equal(complete.userId,'private-user');assert.equal(complete.heartRate.values.length,5);assert.deepEqual(summarize({name:'Owner',date_of_birth:'2000-01-01',userProfileId:'x',activityName:'Private note'}),{})});
await test('Full activity file download is blocked until raw=true is explicit',async()=>{let downloads=0;const client={request:async(_path:string,_query?:any,binary?:boolean)=>{assert.equal(binary,true);downloads++;return new Uint8Array([80,75])}} as unknown as GarminClient;const service=new Service(new MemoryStore(),client,'2026-12-05');const safe=await service.call('garmin_download_activity_file',{activity_id:'123'});assert.equal(safe.download_requires_raw,true);assert.equal(downloads,0);const full=await service.call('garmin_download_activity_file',{activity_id:'123',raw:true});assert.equal(full.mimeType,'application/zip');assert.equal(downloads,1)});
await test('Disconnect clears encrypted records but preserves managed-secret status',async()=>{await vault.put('cache:synthetic',{steps:123});await vault.put('bearer',{access_token:'FAKE-ONLY'});const origin='https://test.chatgpt.site';const response=await handle(new Request(origin+'/api/garmin/disconnect',{method:'POST',headers:{...ownerHeaders,origin,'Content-Type':'application/json'},body:'{}'}),{DB:api,VAULT_KEY:secret,...ownerEnv,GARMIN_PERSONAL_API_KEY:'MOCK-ONLY-CANARY'});const result=await response.json() as any;assert.equal(result.configured,true);assert.match(result.message,/remains configured/);assert.equal(await vault.get('cache:synthetic'),null);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM encrypted_records').get()?.n,0)});
await test('Owner ID gates every data route, including a second account with the same email and a Site key', async () => {
  const { api, counts } = database();
  const origin = 'https://fixture.invalid';
  const env = { DB: api, VAULT_KEY: secret, GARMIN_PERSONAL_API_KEY: 'synthetic', ...ownerEnv };
  const routes = ['status', 'files/12345678-1234-1234-1234-123456789012', 'verify', 'disconnect', 'cleanup-expired', 'call', 'mock-tests'];
  for (const identity of [{ ...ownerHeaders, 'oai-authenticated-user-id': 'owner-B', 'OAI-Sites-Authorization': 'Bearer synthetic' }, { 'oai-authenticated-user-id': 'owner-C' }]) {
    for (const route of routes) {
      const method = route === 'status' || route.startsWith('files/') ? 'GET' : 'POST';
      const response = await handle(new Request(origin + '/api/garmin/' + route, {
        method, headers: { ...identity, origin, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined,
      }), env);
      assert.equal(response.status, 403, route);
    }
    const r = await handle(new Request(origin + '/mcp', { method:'POST', headers: { ...identity, 'content-type':'application/json' },
      body: JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'garmin_get_sleep'}}) }), env);
    assert.equal((await r.json() as any).error.code, -32001);
  }
  const status = new Request(origin + '/api/garmin/status', { headers: ownerHeaders });
  assert.equal(counts.writes, 0);
  assert.equal((await handle(status, { ...env, GARMIN_OWNER_EMAIL: '  ' })).status, 200);
  const changedEmail = new Request(origin + '/api/garmin/status', { headers: { 'oai-authenticated-user-id': 'owner-A' } });
  assert.equal((await handle(changedEmail, env)).status, 200);
});

await test('A Site key without a Site user ID cannot use Garmin or reach storage', async () => {
  const origin = 'https://fixture.invalid';
  const { api, counts } = database();
  const env = { DB: api, VAULT_KEY: secret, GARMIN_PERSONAL_API_KEY: 'synthetic-garmin-key', ...ownerEnv };
  const headers = { 'OAI-Sites-Authorization': 'Bearer synthetic-site-key', origin, 'content-type': 'application/json' };
  const previousFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => { upstreamCalls++; throw new Error('unexpected Garmin request'); };
  try {
    // Even a matching email cannot replace a verified Site user ID.
    for (const identity of [headers, { ...headers, 'oai-authenticated-user-email': ownerEnv.GARMIN_OWNER_EMAIL }]) {
      const mcp = await handle(new Request(origin + '/mcp', {
        method: 'POST', headers: identity,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'garmin_connection_status', arguments: { verify: true },
        } }),
      }), env);
      assert.equal((await mcp.json() as any).error.code, -32001);
      for (const action of ['status', 'verify', 'pin-owner', 'disconnect', 'cleanup-expired']) {
        const method = action === 'status' ? 'GET' : 'POST';
        const response = await handle(new Request(origin + '/api/garmin/' + action, {
          method, headers: identity, body: method === 'POST' ? '{}' : undefined,
        }), env);
        assert.equal(response.status, 401, action);
      }
    }
    assert.deepEqual(counts, { reads: 0, writes: 0 });
    assert.equal(upstreamCalls, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

await test('Bound JSON before parsing, including unadvertised multibyte streams', async () => {
  const options = { method: 'POST', headers: { 'content-type':'application/json; charset=utf-8' } };
  const req = (value: string) => new Request('https://fixture.invalid/mcp', { ...options, body: value });
  assert.equal((await body(req(JSON.stringify('x'.repeat(29998))))).length, 29998);
  await assert.rejects(body(req(JSON.stringify('é'.repeat(15000)))), /too large/);
  let cancelled = false;
  const stream = new ReadableStream({pull(c) { c.enqueue(new Uint8Array(12000)); }, cancel() { cancelled = true; }});
  await assert.rejects(body(new Request('https://fixture.invalid/mcp', { ...options, body: stream, duplex:'half' } as RequestInit)), /too large/);
  assert.ok(cancelled);
  await assert.rejects(body(new Request('https://fixture.invalid', { ...options, headers:{'content-type':'application/json-more'},body:'{}' })), /content type/);
});

await test('Raw field selection, nested arrays and summaries obey the same policy on warm caches', async () => {
  const fixture = [{ activityId:'123', locationName:'CANARY', description:'CANARY', unusualField:'CANARY',
    data:[{steps:8000, latitude:45, nestedText:'CANARY'}, {steps:'CANARY'}, {steps:500}, {steps:100}] }];
  const s = new Service(new MemoryStore(), { request: async () => fixture } as unknown as GarminClient);
  const fields = ['activityId','locationName','description','unusualField','data.steps','data.nestedText','data.latitude'];
  const raw = await s.call('garmin_search_activities', {fields, raw:true});
  assert.equal(raw[0].data[0].nestedText, 'CANARY');
  assert.deepEqual(JSON.parse(JSON.stringify(await s.call('garmin_search_activities', {raw:true,fields:['data.steps']}))),
    [{ data:[{steps:8000},{steps:'CANARY'},{steps:500},{steps:100}] }]);
  const compact = await s.call('garmin_search_activities', {fields});
  assert.equal(compact.items[0].activityId,'123');
  assert.deepEqual(compact.items[0].data, {count:4,items:[{steps:8000},{},{steps:500}],omitted_count:1});
  assert.ok(!JSON.stringify(compact).includes('CANARY'));
  assert.deepEqual(await s.call('garmin_search_activities',{fields:['description']}),{count:1,items:[{}]});
  assert.deepEqual(summarize({ data: [[[[[[[1]]]]]]] }),{data:{count:1,items:[{count:1,items:[{count:1,items:[{count:1}]}]}]}});
});

await test('Expired parts, replacement, rotation and clear preserve owner isolation', async () => {
  const { api, db } = database();
  const a = new Vault(api, secret, 'a', 'first'), b = new Vault(api, secret, 'b', 'first');
  const huge = 'synthetic-only-'.repeat(130000), future = Date.now() + 60000;
  await a.put('cache:record', huge, future);
  assert.equal(await a.get('cache:record'), huge);
  assert.equal(await b.get('cache:record'), null);
  assert.equal(await new Vault(api, secret, 'a', 'rotated').get('cache:record'), null);
  assert.ok(Number(db.prepare('SELECT count(*) AS n FROM encrypted_record_parts').get()?.n) > 0);
  await a.put('cache:record', 'small', future);
  assert.equal(db.prepare('SELECT count(*) AS n FROM encrypted_record_parts').get()?.n, 0);
  await b.put('cache:private', 'keep', future);
  await a.put('file:old', huge, Date.now() - 1);
  assert.equal(await a.get('file:old'), null);
  const snapshot = new Vault(api, secret, 'a', 'first');
  const unlock = await snapshot.lock();
  try { await snapshot.put('bearer', 'synthetic', future); } finally { await unlock(); }
  assert.equal(db.prepare('SELECT count(*) AS n FROM encrypted_record_parts').get()?.n, 0);
  await a.clear();
  assert.equal(await b.get('cache:private'), 'keep');
});

await test('Authenticated protocol metadata uses zero D1 statements and one year reuses one bearer read', async () => {
  const { api, counts } = database();
  const origin = 'https://fixture.invalid';
  const env = { DB:api, VAULT_KEY:secret, GARMIN_PERSONAL_API_KEY:'fake', ...ownerEnv };
  const send = async (method: string, args: Record<string, unknown> = {}) => {
    const r = await handle(new Request(origin + '/mcp', { method:'POST', headers: { ...ownerHeaders, 'content-type':'application/json' },
      body: JSON.stringify({jsonrpc:'2.0',id:1,method,params:{name:'garmin_get_steps',arguments:args}}) }), env);
    return (await r.json() as any).result;
  };
  for (const method of ['server/discover','initialize','ping','tools/list']) assert.ok(await send(method));
  assert.deepEqual(counts,{reads:0,writes:0});
  const originalFetch = globalThis.fetch;
  let upstream = 0;
  globalThis.fetch = async url => { upstream++; return String(url).includes(TOKEN_PATH) ? new Response(jwt()) : Response.json([{steps:8000}]); };
  try {
    for (const [refresh, reads, hits] of [[false,18,15],[false,16,0],[true,3,14]] as const) {
      counts.reads=0; upstream=0;
      const result=await send('tools/call',{days:366,refresh});
      assert.equal(result.isError,false);
      const { chunks } = JSON.parse(result.content[0].text);
      assert.equal(chunks.count,14); assert.equal(chunks.items.length,3); assert.equal(chunks.omitted_count,11);
      assert.equal(counts.reads,reads); assert.equal(upstream,hits);
    }
  } finally { globalThis.fetch=originalFetch; }
});
await test('Redirect responses end the credential exchange and authenticated data request', async () => {
  for (const redirectAt of ['exchange', 'data']) {
    const calls: string[] = [];
    const client = new GarminClient(new MemoryStore(), async (url, init) => {
      const u = new URL(String(url));
      calls.push(u.pathname);
      assert.equal(u.origin, BASE);
      assert.equal(init?.redirect, 'manual');
      assert.equal(init?.cache, 'no-store');
      if (u.pathname === TOKEN_PATH && redirectAt === 'data') return new Response(jwt());
      return new Response(null, {status: 307, headers: {location: 'https://fixture.invalid/elsewhere'}});
    }, 'synthetic');
    await assert.rejects(() => client.request('/summary'), /HTTP 307/);
    assert.deepEqual(calls, redirectAt === 'exchange' ? [TOKEN_PATH] : [TOKEN_PATH, '/summary']);
  }
});
await test('Delayed writes cannot repopulate records after a replacement lease clears the owner', async () => {
  const {api, db} = database();
  const slow = new Vault(api,secret,'a','fixture'), next = new Vault(api,secret,'a','fixture');
  const releaseSlow = await slow.lock();
  await slow.put('cache:example','before');
  db.exec('UPDATE leases SET until=0');
  const releaseNext = await next.lock();
  await next.clear();
  await assert.rejects(slow.put('cache:example','old response'.repeat(200000),Date.now()+5000));
  assert.equal(await next.get('cache:example'),null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM encrypted_record_parts').get()?.n,0);
  await releaseSlow();
  await assert.rejects(() => slow.lock());
  await releaseNext();
});
await test('Rotated and removed keys cannot enumerate prior Garmin records; owner clear spans generations', async () => {
  const { api, db } = database();
  const old = new Vault(api, secret, 'owner-A', 'fixture-old');
  const current = new Vault(api, secret, 'owner-A', 'fixture-new');
  const removed = new Vault(api, secret, 'owner-A');
  const other = new Vault(api, secret, 'owner-B', 'fixture-other');
  const expiry = Date.now() + 60000;
  await old.put('bearer', 'old-bearer', expiry);
  await old.put('file:old', 'fixture'.repeat(150000), expiry);
  await current.put('bearer', 'new-bearer', expiry);
  await other.put('cache:keep', 'other-owner', expiry);
  assert.equal(await current.get('file:old'), null);
  assert.deepEqual(await current.list(''), [{ key: 'bearer', value: 'new-bearer' }]);
  assert.deepEqual(await old.list('bearer'), [{ key: 'bearer', value: 'old-bearer' }]);
  assert.deepEqual(await removed.list(''), []);
  assert.ok(Number(db.prepare('SELECT count(*) AS n FROM encrypted_record_parts').get()?.n) > 0);

  const origin = 'https://fixture.invalid';
  const clear = () => handle(new Request(origin + '/api/garmin/disconnect', {
    method: 'POST', headers: { ...ownerHeaders, origin, 'content-type': 'application/json' }, body: '{}',
  }), { ...ownerEnv, DB: api, VAULT_KEY: secret });
  const response = await clear();
  assert.equal(response.status, 200);
  const status = await response.json() as { configured: boolean; verified_empty: boolean; message: string };
  assert.equal(status.verified_empty, true);
  assert.equal(status.configured, false);
  assert.match(status.message, /No managed Garmin key is configured/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM encrypted_record_parts').get()?.n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM encrypted_records').get()?.n, 1);
  assert.equal(await other.get('cache:keep'), 'other-owner');
  assert.equal((await clear()).status, 200);
});

await test('A stale clear cannot delete data written under a replacement lease', async () => {
  const { api, db } = database();
  const old = new Vault(api, secret, 'owner-A', 'fixture-old');
  const current = new Vault(api, secret, 'owner-A', 'fixture-new');
  const releaseOld = await old.lock();
  db.exec('UPDATE leases SET until=0');
  const releaseCurrent = await current.lock();
  try {
    await current.put('bearer', 'replacement', Date.now() + 60000);
    await assert.rejects(old.clear(), /storage lease/);
    assert.equal(await current.get('bearer'), 'replacement');
    await current.clear();
    assert.equal(await current.get('bearer'), null);
  } finally { await releaseCurrent(); await releaseOld(); }
});

await test('Garmin error responses and application console output omit credential and health canaries', async () => {
  const { api } = database();
  const origin = 'https://fixture.invalid';
  const key = 'fixture-key-canary', note = 'fixture-health-canary';
  const token = jwt() + '-fixture-token-canary';
  const env = { ...ownerEnv, DB: api, VAULT_KEY: secret, GARMIN_PERSONAL_API_KEY: key };
  const privateValues = [key, token, note, env.VAULT_KEY, env.GARMIN_OWNER_EMAIL];
  const detail = privateValues.join(' ');
  const output: string[] = [];
  const record = (...args: unknown[]) => { output.push(formatWithOptions({ depth: 6 }, ...args)); };
  const methods = ['debug', 'info', 'log', 'warn', 'error', 'trace', 'dir'] as const;
  const spies = methods.map(method => mock.method(console, method, record));
  const originalFetch = globalThis.fetch;
  try {
    for (const failWithBody of [true, false]) {
      let attempts = 0;
      globalThis.fetch = async url => {
        if (new URL(String(url)).pathname === TOKEN_PATH) return new Response(token);
        attempts++;
        if (failWithBody) return new Response(detail, { status: 403 });
        throw new Error(detail);
      };
      for (const path of ['/api/garmin/verify', '/mcp']) {
        const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'garmin_get_sleep' } };
        const response = await handle(new Request(origin + path, {
          method: 'POST', headers: { ...ownerHeaders, origin, 'content-type': 'application/json' },
          body: JSON.stringify(path === '/mcp' ? message : {}),
        }), env);
        const payload = await response.json() as any;
        if (path === '/mcp') assert.equal(payload.result.isError, true);
        else assert.equal(response.status, 400);
        const errorText = path === '/mcp' ? payload.result.content[0].text : payload.error;
        assert.match(errorText, failWithBody ? /Garmin denied access/ : /could not connect to Garmin/);
        output.push(JSON.stringify(payload));
      }
      assert.equal(attempts, 2);
    }
  } finally {
    globalThis.fetch = originalFetch;
    for (const spy of spies) spy.mock.restore();
  }
  for (const value of privateValues) {
    assert.ok(output.every(line => !line.includes(value)), 'Private fixture appeared in console output or a response');
  }
});
await test('Owner enrollment is one-time and accepts only the verified browser ID', async () => {
  const {api, db} = database(false), origin = 'https://test.chatgpt.site';
  const env = {DB: api, VAULT_KEY: secret, ...ownerEnv};
  const setup = (identity: Record<string,string>, data = '{}', from = origin) =>
    handle(new Request(origin+'/api/garmin/pin-owner',{method:'POST',headers:{...identity,origin:from,'content-type':'application/json'},body:data}),env);
  const status = () => handle(new Request(origin+'/api/garmin/status',{headers:ownerHeaders}),env);
  assert.deepEqual(await (await status()).json(), {owner_pin_required:true});
  const rpcDenied = await handle(new Request(origin+'/mcp',{method:'POST',headers:{...ownerHeaders,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'garmin_connection_status'}})}),env);
  assert.equal((await rpcDenied.json() as any).error.code, -32001);
  assert.equal((await setup({'OAI-Sites-Authorization':'Bearer synthetic'})).status,401);
  assert.equal((await setup({...ownerHeaders,'oai-authenticated-user-email':'wrong@example.invalid'})).status,403);
  assert.equal((await setup(ownerHeaders,'{}','https://other.invalid')).status,403);
  assert.equal((await setup(ownerHeaders,'{"user_id":"owner-B"}')).status,400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM garmin_owner_pin').get()?.n,0);
  const result = await setup(ownerHeaders);
  assert.equal(result.status,200);
  assert.doesNotMatch(await result.text(),/owner-A/);
  assert.equal((await setup(ownerHeaders)).status,409);
  assert.equal((await setup({...ownerHeaders,'oai-authenticated-user-id':'owner-B'})).status,403);
  assert.equal((await (await status()).json() as any).tool_count,35);
  assert.equal(db.prepare('SELECT user_id FROM garmin_owner_pin').get()?.user_id,'owner-A');
  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row=>row.name);
  assert.deepEqual(tables,['encrypted_record_parts','encrypted_records','garmin_owner_pin','leases']);
});
await test('Owner diagnostics route returns canonical MCP discovery and all tools without Garmin requests',async()=>{const prior=globalThis.fetch;let calls=0;globalThis.fetch=(async()=>{calls++;throw new Error('unexpected network call')}) as typeof fetch;try{const response=await handle(new Request('https://test.chatgpt.site/api/garmin/discovery',{method:'POST',headers:{...ownerHeaders,origin:'https://test.chatgpt.site','Content-Type':'application/json'},body:'{}'}),{DB:api,VAULT_KEY:secret,...ownerEnv,GARMIN_PERSONAL_API_KEY:'MOCK-ONLY-CANARY'}),result=await response.json() as any;assert.equal(response.status,200);assert.equal(result.verified,true);assert.equal(result.tools.length,35);assert.ok(deploymentNames.every(name=>result.tools.includes(name)));assert.equal(result.discovery.supportedVersions[0],'2026-07-28');assert.equal(calls,0);assert.equal((await handle(new Request('https://test.chatgpt.site/api/garmin/discovery',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}),{DB:api,VAULT_KEY:secret,...ownerEnv})).status,401)}finally{globalThis.fetch=prior}});
await test('Upstream-compatible composite operations use fixed endpoints and bounded summaries',async()=>{const store=new MemoryStore(),urls:URL[]=[],transport:typeof fetch=async(input)=>{const u=new URL(String(input));urls.push(u);if(u.pathname===TOKEN_PATH)return new Response(jwt());if(u.pathname==='/usersummary-service/v2/dailysummaries')return Response.json([{calendarDate:'2026-12-01',steps:1000,totalDistanceMeters:500,totalCalories:100,activeCalories:20,restingHeartRate:60,averageStress:25},{calendarDate:'2026-12-02',steps:3000,totalDistanceMeters:1500,totalCalories:300,activeCalories:60,restingHeartRate:62,averageStress:35}]);if(u.pathname==='/activitylist-service/activities/search/activities')return Response.json([{activityId:123,activityName:'Private run'}]);return Response.json({status:'synthetic',userId:'private-user',email:'private@example.test'})};const service=new Service(store,new GarminClient(store,transport,'MOCK_ONLY_CANARY'),'2026-12-05');const status=await service.call('garmin_connection_status',{});assert.equal(status.configured,true);assert.equal(urls.length,0);const verified=await service.call('garmin_connection_status',{verify:true});assert.equal(verified.verified,true);assert.ok(urls.some(u=>u.pathname==='/userprofile-service/userprofile/settings'));await service.call('garmin_get_day',{day:'2026-12-05'});const training=await service.call('garmin_get_training_status',{day:'2026-12-05'});assert.ok(training.status);assert.ok(urls.some(u=>u.pathname==='/metrics-service/metrics/trainingstatus/aggregated/2026-12-05'));assert.ok(urls.some(u=>u.pathname==='/metrics-service/metrics/trainingreadiness/2026-12-05'));await service.call('garmin_get_body_metrics',{start_date:'2026-12-04',end_date:'2026-12-05'});assert.ok(urls.some(u=>u.pathname==='/weight-service/weight/dateRange'));assert.ok(urls.some(u=>u.pathname==='/bloodpressure-service/bloodpressure/range/2026-12-04/2026-12-05'));const trends=await service.call('garmin_get_trends',{start_date:'2026-12-01',end_date:'2026-12-02'});assert.equal(trends.daily_averages.steps,2000);assert.equal(trends.totals.steps,4000);const comparison=await service.call('garmin_compare_periods',{first_start:'2026-12-01',first_end:'2026-12-02',second_start:'2026-12-03',second_end:'2026-12-04'});assert.equal(comparison.changes.steps.absolute_change,0);const sync=await service.call('garmin_sync',{days:7});assert.equal(sync.status,'completed');assert.equal(sync.daily_summary_records,2);assert.equal(sync.activity_records,1);await service.call('garmin_recent_overview',{days:7});assert.ok(urls.every(u=>u.origin===BASE));assert.ok(urls.every(u=>!u.href.includes('private-user')&&!u.href.includes('private@example.test')))});
await test('Authenticated HTTP MCP tools/call returns a sanitized synthetic result',async()=>{const prior=globalThis.fetch,calls:{url:string,authorization:string|null}[]=[];globalThis.fetch=(async(input,init)=>{const url=String(input),authorization=new Headers(init?.headers).get('Authorization');calls.push({url,authorization});return url===BASE+TOKEN_PATH?new Response(jwt()):Response.json({userId:'private-user',email:'synthetic@example.test',steps:1234,samples:[1,2,3,4]})}) as typeof fetch;try{db.prepare('UPDATE garmin_owner_pin SET user_id=? WHERE slot=1').run('owner-mcp');const origin='https://test.chatgpt.site',response=await handle(new Request(origin+'/mcp',{method:'POST',headers:{...ownerHeaders,'oai-authenticated-user-id':'owner-mcp',origin,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'garmin_get_steps',arguments:{start_date:'2026-12-05',end_date:'2026-12-05'}}})}),{DB:api,VAULT_KEY:secret,...ownerEnv,GARMIN_PERSONAL_API_KEY:'MOCK-ONLY-CANARY'}),result=await response.json() as any,content=JSON.parse(result.result.content[0].text);assert.equal(result.id,7);assert.equal(result.result.isError,false);assert.equal(content.steps,1234);assert.deepEqual(content.samples,{count:4});assert.equal(content.userId,undefined);assert.equal(content.email,undefined);assert.equal(calls[0].authorization,'ApiKey MOCK-ONLY-CANARY');assert.ok(calls[1].url.startsWith(BASE+'/usersummary-service/stats/steps/daily/'));const rows=JSON.stringify(db.prepare('SELECT * FROM encrypted_records').all());for(const word of ['MOCK-ONLY-CANARY','synthetic@example.test','private-user','1234'])assert.ok(!rows.includes(word))}finally{db.prepare('UPDATE garmin_owner_pin SET user_id=? WHERE slot=1').run('owner-A');globalThis.fetch=prior}});
await test('Transport errors return a safe message without leaking a managed key or raw error',async()=>{const client=new GarminClient(new MemoryStore(),async()=>{throw new Error('MOCK-ONLY-CANARY transport details')},'MOCK-ONLY-CANARY');await assert.rejects(()=>client.token(),e=>e instanceof SafeError&&e.message==='The Site could not connect to Garmin. Please try again later.'&&!e.message.includes('MOCK-ONLY-CANARY'))});
await test('Owner verify uses only the managed key and returns no Garmin payload',async()=>{const prior=globalThis.fetch,calls:{url:string,authorization:string|null}[]=[];globalThis.fetch=(async(input,init)=>{const url=String(input),authorization=new Headers(init?.headers).get('Authorization');calls.push({url,authorization});return url===BASE+TOKEN_PATH?new Response(jwt()):Response.json({email:'synthetic@example.test',steps:1234})}) as typeof fetch;try{const origin='https://test.chatgpt.site',response=await handle(new Request(origin+'/api/garmin/verify',{method:'POST',headers:{...ownerHeaders,origin,'Content-Type':'application/json'},body:'{}'}),{DB:api,VAULT_KEY:secret,...ownerEnv,GARMIN_PERSONAL_API_KEY:'MOCK-ONLY-CANARY'}),text=await response.text();assert.equal(response.status,200);assert.match(text,/Garmin accepted the managed credential/);assert.ok(!text.includes('MOCK-ONLY-CANARY')&&!text.includes('synthetic@example.test')&&!text.includes('1234'));assert.equal(calls[0].url,BASE+TOKEN_PATH);assert.equal(calls[0].authorization,'ApiKey MOCK-ONLY-CANARY');assert.equal(calls[1].authorization?.startsWith('Bearer '),true)}finally{globalThis.fetch=prior}});
await test('Clear data deletes only this owner records and preserves managed-secret status',async()=>{await vault.put('cache:synthetic',{steps:123});await vault.put('bearer',{access_token:'FAKE-ONLY'});const origin='https://test.chatgpt.site';const response=await handle(new Request(origin+'/api/garmin/disconnect',{method:'POST',headers:{...ownerHeaders,'oai-authenticated-user-id':'owner-A',origin,'Content-Type':'application/json'},body:'{}'}),{DB:api,VAULT_KEY:secret,...ownerEnv,GARMIN_PERSONAL_API_KEY:'MOCK-ONLY-CANARY'});const result=await response.json() as any;assert.equal(result.configured,true);assert.match(result.message,/remains configured/);assert.deepEqual(await vault.list(''),[]);assert.ok((await new Vault(api,secret,'owner-mcp','MOCK-ONLY-CANARY').list('')).length>0)});
await test('Garmin transport invokes the native Worker fetch directly and preserves its receiver',async()=>{let calls=0;const previous=globalThis.fetch;try{const workerFetch=async function(this:typeof globalThis,url:RequestInfo|URL){assert.equal(this,globalThis);calls++;return String(url).includes(TOKEN_PATH)?new Response(jwt()):Response.json({ok:true})};Object.defineProperty(workerFetch,'call',{value:()=>{throw new Error('INVALID_ARGUMENT')}});globalThis.fetch=workerFetch as typeof fetch;const c=new GarminClient(new MemoryStore(),undefined,'synthetic-key');assert.deepEqual(await c.request('/fixture'),{ok:true});assert.equal(calls,2)}finally{globalThis.fetch=previous}});
await test('Garmin redirects are rejected and never followed',async()=>{let calls=0;const client=new GarminClient(new MemoryStore(),async(url,init)=>{calls++;assert.equal(init?.redirect,'manual');return String(url).includes(TOKEN_PATH)?new Response(jwt()):new Response(null,{status:302,headers:{Location:'https://example.invalid/never'}})},'synthetic');await assert.rejects(()=>client.request('/fixture'),/HTTP 302/);assert.equal(calls,2)});
await test('Garmin activity ZIP sends the official binary Accept list and preserves response bytes',async()=>{let calls=0;const client=new GarminClient(new MemoryStore(),async(url,init)=>{if(String(url).includes(TOKEN_PATH))return new Response(jwt());calls++;assert.equal(new Headers(init?.headers).get('Accept'),'application/zip, application/x-zip-compressed, application/octet-stream');return new Response(new Uint8Array([0x50,0x4b,0x03,0x04]),{headers:{'Content-Type':'application/x-zip-compressed'}})},'synthetic');const bytes=await client.request('/download-service/files/activity/123',{},true) as Uint8Array;assert.deepEqual([...bytes],[0x50,0x4b,0x03,0x04]);assert.equal(calls,1)});
await test('The additive retention migration preserves v16 ciphertext, settings and leases', async () => {
  const { db, api } = database(false);
  db.exec(readFileSync('drizzle/0000_noisy_glorian.sql', 'utf8'));
  const bytes = Uint8Array.from(atob(secret), c => c.charCodeAt(0)), enc = new TextEncoder();
  const hmac = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hash = async (s: string) => Buffer.from(await crypto.subtle.sign('HMAC', hmac, enc.encode(s))).toString('base64');
  const owner = await hash('owner:owner-A'), id = await hash('record:owner-A:settings');
  const aes = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = JSON.stringify({ key:'settings', value:{ timeZone:'America/Toronto' } });
  const encrypted = await crypto.subtle.encrypt({ name:'AES-GCM', iv, additionalData:enc.encode(id) }, aes, enc.encode(plain));
  const payload = ['v1', Buffer.from(iv).toString('base64'), Buffer.from(encrypted).toString('base64')].join('.');
  db.prepare('INSERT INTO encrypted_records VALUES (?,?,?)').run(id, owner, payload);
  db.prepare('INSERT INTO leases VALUES (?,?,?)').run(owner, 'fixture-lease', 12345);
  const status = () => handle(new Request('https://fixture.invalid/api/garmin/status', { headers:ownerHeaders }),
    { DB:api, VAULT_KEY:secret, ...ownerEnv });
  const before = await status();
  assert.match((await before.json() as any).error, /migration/);
  assert.deepEqual(db.prepare('PRAGMA table_info(encrypted_records)').all().map(row=>row.name), ['id','owner','payload']);
  db.exec(readFileSync('drizzle/0001_encrypted_record_retention.sql', 'utf8'));
  assert.deepEqual({...db.prepare('SELECT * FROM encrypted_records').get()}, { id, owner, payload, expires_at:null });
  assert.deepEqual({...db.prepare('SELECT * FROM leases').get()}, { owner, nonce:'fixture-lease', until:12345 });
  db.exec(readFileSync('drizzle/0003_owner_user_id.sql', 'utf8'));
  db.prepare('INSERT INTO garmin_owner_pin(slot,user_id) VALUES(1,?)').run('owner-A');
  assert.equal((await (await status()).json() as any).timeZone, 'America/Toronto');
});

await test('v16 sleep aliases, sample opt-in and typed composite output survive the privacy merge', async () => {
  const urls: URL[] = [];
  const client = new GarminClient(new MemoryStore(), async input => {
    const url = new URL(String(input));
    if (url.pathname === TOKEN_PATH) return new Response(jwt());
    urls.push(url);
    return Response.json({ steps:4321, privateText:'private-fixture' });
  }, 'synthetic');
  const service = new Service(new MemoryStore(), client, '2026-12-05');
  const sleep = await service.call('garmin_get_sleep', { day:'yesterday', include_raw:true });
  assert.equal(sleep.privateText, 'private-fixture');
  assert.equal(urls[0].searchParams.get('date'), '2026-12-04');
  await assert.rejects(service.call('garmin_get_sleep', { date:'today', day:'yesterday' }), /same value/);
  const details = await service.call('garmin_get_activity', { activity_id:123, include_samples:true });
  assert.deepEqual(details, { activity:{steps:4321}, samples:{steps:4321} });
  assert.ok(urls.some(url => url.pathname.endsWith('/123/details') && url.searchParams.get('maxChartSize')==='500'));
  const day = await service.call('garmin_get_day', { day:'today' });
  assert.deepEqual(day, { date:'2026-12-05', daily_summary:{steps:4321}, sleep:{steps:4321}, hrv:{steps:4321} });
  const status = await new Service(new MemoryStore()).call('garmin_connection_status', {});
  assert.deepEqual(status, { configured:false, verified:false, method:'direct_personal_api' });
});
await test('Compact cache persists only reviewed fields and never satisfies raw reads', async () => {
  const { api } = database(), vault = new Vault(api, secret, 'owner', 'fixture');
  let steps = 100, requests = 0;
  const payload = () => [{ calendarDate:'2026-12-05', steps, email:'private-fixture', latitude:43,
    userProfile:{weight:90}, polyline:[43,-79], notes:'private-fixture' }];
  const service = new Service(vault, {request: async () => { requests++; return payload(); }} as unknown as GarminClient, '2026-12-05');
  const name = 'garmin_get_daily_summary', compact = () => service.call(name, {});
  const legacy = 'cache:/usersummary-service/v2/dailysummaries:{"startDate":"2026-12-05","endDate":"2026-12-05"}';
  await vault.put(legacy, {data:[{steps:-1}], expires:Date.now()+60000}, Date.now()+60000);
  assert.equal((await compact()).items[0].steps, 100);
  assert.equal((await compact()).items[0].steps, 100);
  assert.equal(requests, 1);
  const stored = await vault.list('cache:compact-v1:');
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0].value.data, [{calendarDate:'2026-12-05', steps:100}]);
  steps = 200;
  assert.deepEqual(await service.call(name, {raw:true}), payload());
  assert.equal((await service.call(name, {raw:true, fields:['email']}))[0].email, 'private-fixture');
  assert.equal(requests, 3);
  assert.equal((await service.call(name, {refresh:true})).items[0].steps, 200);
  assert.equal((await compact()).items[0].steps, 200);
  assert.equal(requests, 4);
  assert.deepEqual((await vault.list('cache:compact-v1:'))[0].value.data, [{ calendarDate:'2026-12-05', steps:200 }]);
});

await test('Sensitive detail reads and unrecognized shapes stay request-local', async () => {
  const { api } = database(), vault = new Vault(api, secret, 'owner', 'fixture');
  const fixture = { userProfile:{weight:81}, userData:{fitnessAge:53}, samples:[[43,-79]], description:'fixture-secret', steps:4 };
  let calls = 0;
  const service = new Service(vault, {request:async () => { calls++; return fixture; }} as unknown as GarminClient);
  for (const name of ['garmin_get_sleep', 'garmin_get_user_settings', 'garmin_get_nutrition_log',
    'garmin_get_menstrual_cycle_day', 'garmin_get_weight_entries', 'garmin_get_heart_rate', 'garmin_get_activity']) {
    const args = name === 'garmin_get_activity' ? {activity_id:123} : {};
    const before = calls;
    const expected = { steps:4, samples:{ count:1, items:[{count:2}] } };
    assert.deepEqual(await service.call(name, args), expected);
    assert.deepEqual(await service.call(name, args), expected);
    assert.deepEqual(await service.call(name, {...args,raw:true}), fixture);
    assert.equal(calls - before, 3);
  }
  assert.deepEqual(await service.call('garmin_get_sleep', {include_raw:true}), fixture);
  assert.equal((await vault.list('cache:')).length, 0);
  // An otherwise cacheable endpoint with extra structured measurements must retain them in its output.
  await service.call('garmin_get_daily_summary', {});
  assert.equal((await vault.list('cache:')).length, 0);
});

await test('Sync warms minimized activity and daily records without truncating later trends', async () => {
  const { api } = database(), vault = new Vault(api, secret, 'owner', 'fixture');
  const rows = Array.from({length:7}, (_,i)=>({totalSteps:i+1, activeKilocalories:10, privateNote:'private-fixture'}));
  const activity = { activityId:'23', activityName:'private-fixture', startLatitude:40, distance:500,
    activityType:{ typeKey:'walking', privateNote:'private-fixture' } };
  let reads = 0;
  const service = new Service(vault, { request:async (path: string) => {
    reads++; return path.startsWith('/activitylist') ? [activity] : {dailySummaries:rows};
  }} as unknown as GarminClient, '2026-12-07');
  const sync = await service.call('garmin_sync', {days:7});
  assert.equal(sync.daily_summary_records, 7); assert.equal(sync.activity_records, 1);
  const trends = await service.call('garmin_get_trends', {start_date:'2026-12-01',end_date:'2026-12-07'});
  assert.equal(trends.totals.steps, 28); assert.equal(trends.daily_averages.steps, 4);
  const overview = await service.call('garmin_recent_overview', {days:7});
  assert.deepEqual(overview.activities.items[0], {activityId:'23', distance:500, activityType:{typeKey:'walking'}});
  const cached = await vault.list('cache:');
  assert.equal(cached.length, 2); assert.equal(reads, 2);
  assert.ok(!JSON.stringify(cached).includes('private-fixture'));
  assert.ok(!JSON.stringify(cached).includes('Latitude'));
});

await test('Owner maintenance deletes at most 32 expired parents while idle and never reads Garmin', async () => {
  const { api, db } = database();
  const own = new Vault(api, secret, 'owner-A', 'test'), other = new Vault(api, secret, 'owner-B', 'test');
  const expiry = Date.now() + 60000;
  // Seed future rows and expire them before the maintenance request.
  await own.put('file:large', 'fixture-'.repeat(140000), expiry);
  for (let i=0; i<35; i++) await own.put('cache:old'+i, {steps:i}, expiry);
  await other.put('cache:other', {steps:9}, expiry);
  await own.put('settings', {timeZone:'UTC'});
  await own.put('cache:fresh', {steps:1}, expiry+60000);
  db.prepare('UPDATE encrypted_records SET expires_at=0 WHERE expires_at=?').run(expiry);
  const origin = 'https://fixture.invalid';
  const cleanup = (requestOrigin = origin) => handle(new Request(origin+'/api/garmin/cleanup-expired', {
    method:'POST', headers:{...ownerHeaders,origin:requestOrigin,'content-type':'application/json'}, body:'{}',
  }), {DB:api,VAULT_KEY:secret,...ownerEnv});
  assert.equal((await cleanup('https://other.invalid')).status, 403);
  const sizes = [];
  for (let i=0;i<3;i++) {
    const response = await cleanup(); assert.equal(response.status, 200);
    sizes.push((await response.json() as {deleted_records:number}).deleted_records);
  }
  assert.deepEqual(sizes, [32,4,0]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM encrypted_record_parts').get()?.n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM encrypted_records WHERE expires_at=0').get()?.n, 1);
  assert.deepEqual(await own.get('cache:fresh'), {steps:1});
  assert.deepEqual(await own.get('settings'), {timeZone:'UTC'});
});
await test('Lease acquisition removes one bounded owner batch without another cache write', async () => {
  const {api,db}=database();
  const a=new Vault(api,secret,'cleanup-owner','fixture'),b=new Vault(api,secret,'other-owner','fixture');
  const future=Date.now()+60000;
  await a.put('file:expired','fixture-'.repeat(140000),future);
  for(let i=0;i<35;i++) await a.put('cache:old'+i,i,future);
  await b.put('cache:other','other',future);
  await a.put('cache:current','current',future+60000);
  await a.put('settings',{timeZone:'UTC'});
  db.prepare('UPDATE encrypted_records SET expires_at=0 WHERE expires_at=?').run(future);
  // Make the file the oldest eligible record, independently of row ordering.
  db.exec('UPDATE encrypted_records SET expires_at=-1 WHERE id IN (SELECT id FROM encrypted_record_parts)');
  const expired=()=>Number(db.prepare('SELECT count(*) AS n FROM encrypted_records WHERE expires_at<=0').get()?.n);
  assert.equal(expired(),37);
  const unlock=await a.lock();
  assert.equal(expired(),5);
  assert.equal(db.prepare('SELECT count(*) AS n FROM encrypted_record_parts').get()?.n,0);
  await assert.rejects(new Vault(api,secret,'cleanup-owner','fixture').lock(),/Another request/);
  assert.equal(expired(),5,'failed lease does not trigger cleanup');
  db.exec('UPDATE leases SET until=0');
  assert.equal(expired(),5,'an unrelated lease update does not trigger cleanup');
  const replacement=new Vault(api,secret,'cleanup-owner','fixture');
  const unlockReplacement=await replacement.lock();
  assert.equal(expired(),1,'takeover clears remaining expired records only for its owner');
  assert.equal(await replacement.get('cache:current'),'current');
  assert.deepEqual(await replacement.get('settings'),{timeZone:'UTC'});
  await unlock(); await unlockReplacement();
  assert.equal(expired(),1);
});
console.log(JSON.stringify({passed:true,checks:tests.length,toolMocks:35,tests},null,2));
