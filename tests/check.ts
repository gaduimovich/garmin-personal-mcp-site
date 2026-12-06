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
const tests:{name:string,passed:boolean}[]=[];
async function test(name:string,f:()=>any){await f();tests.push({name,passed:true});console.log('PASS '+name)}
function database() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync('drizzle').filter(f => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync('drizzle/' + file, 'utf8'));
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
await test('26 exact tool names, unique; mock execution covers every tool',async()=>{assert.equal(tools.length,26);assert.equal(new Set(tools.map(t=>t.name)).size,26);const m=await runMocks();assert.equal(m.count,26);assert.ok(m.passed)});
await test('Real SQLite contains encrypted credentials and health payloads only',async()=>{await vault.put('credential',{key:'sensitive-api-key'});await vault.put('cache:2026-12-05',{steps:9876,menstrualCycle:'sensitive-health'});const rows=JSON.stringify(db.prepare('SELECT * FROM encrypted_records').all());for(const word of ['sensitive-api-key','9876','sensitive-health','2026-12-05','owner-A'])assert.ok(!rows.includes(word));assert.equal((await vault.get('credential')).key,'sensitive-api-key');assert.equal((await vault.list('cache:')).length,1)});
await test('Fresh IV, tamper rejection, record binding, wrong-key rejection',async()=>{const a=await vault.seal({v:'secret'},'record');const b=await vault.seal({v:'secret'},'record');assert.notEqual(a,b);await assert.rejects(()=>vault.open(a,'other'));await assert.rejects(()=>vault.open(a.slice(0,-4)+'AAAA','record'));await assert.rejects(()=>new Vault(api,btoa('b'.repeat(32)),'owner-A').open(a,'record'))});
await test('User isolation and lease exclusion use SQLite',async()=>{assert.equal(await new Vault(api,secret,'owner-B').get('credential'),null);assert.deepEqual(await new Vault(api,secret,'owner-B').list(''),[]);const release=await vault.lock();await assert.rejects(()=>vault.lock());await release();await (await vault.lock())()});
await test('Server rejects anonymous and service-only identities, cross-origin writes and readback',async()=>{const env={DB:api,VAULT_KEY:secret,...ownerEnv},origin='https://test.chatgpt.site';assert.equal((await handle(new Request(origin+'/api/garmin/status'),env)).status,401);const status=await handle(new Request(origin+'/api/garmin/status',{headers:{...ownerHeaders}}),env);assert.equal(status.status,200);const text=await status.text();assert.ok(!text.includes('sensitive-api-key'));const serviceOnly=await handle(new Request(origin+'/mcp',{method:'POST',headers:{'OAI-Sites-Authorization':'Bearer FAKE-SERVICE-CANARY','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'garmin_get_sleep',arguments:{date:'2026-12-05'}}})}),env);const serviceResult=await serviceOnly.json() as any;assert.equal(serviceResult.error.code,-32001);assert.match(serviceResult.error.message,/Sign in to the personal Site/);const response=await handle(new Request(origin+'/api/garmin/disconnect',{method:'POST',headers:{...ownerHeaders,origin:'https://evil.test','Content-Type':'application/json'},body:'{}'}),env);assert.equal(response.status,403);assert.ok(await vault.get('credential'))});
await test('MCP discovery, initialize, tools/list and safe unconfigured failure',async()=>{const store=new MemoryStore(),send=async(method:string,params?:any)=>(await rpc({jsonrpc:'2.0',id:1,method,params},store,'https://test.chatgpt.site','2026-12-05')).json() as Promise<any>;assert.equal((await send('server/discover')).result.supportedVersions[0],'2026-07-28');assert.ok((await send('initialize')).result.capabilities.tools);assert.equal((await send('tools/list')).result.tools.length,26);const c=await send('tools/call',{name:'garmin_get_sleep',arguments:{date:'2026-12-05'}});assert.equal(c.result.isError,true);assert.match(c.result.content[0].text,/managed secret/)});
const jwt=(exp=Date.now()/1000+86400)=>'header.'+btoa(JSON.stringify({exp})).replaceAll('=','')+'.signature';
await test('Official key exchange format, encrypted token cache and no redirect',async()=>{const m=new MemoryStore();await m.put('credential',{key:'PERSONAL-KEY'});let n=0;const client=new GarminClient(m,async(url,init)=>{n++;assert.equal(String(url),BASE+TOKEN_PATH);assert.equal(new Headers(init?.headers).get('Authorization'),'ApiKey PERSONAL-KEY');assert.equal(init?.method,'POST');assert.equal(init?.cache,'no-store');assert.equal(init?.redirect,'manual');return new Response(jwt())},'PERSONAL-KEY');assert.ok(await client.token());await client.token();assert.equal(n,1)});
await test('401 refresh retries once, 429/403 errors never leak upstream text',async()=>{const m=new MemoryStore();await m.put('credential',{key:'PERSONAL-KEY'});let gets=0;const c=new GarminClient(m,async(url)=>{if(String(url).includes(TOKEN_PATH))return new Response(jwt());gets++;return gets===1?new Response('SECRET',{status:401}):Response.json({ok:true})},'PERSONAL-KEY');assert.deepEqual(await c.request('/userprofile-service/userprofile/settings'),{ok:true});assert.equal(gets,2);for(const status of [429,403]){const bad=new GarminClient(m,async()=>new Response('sensitive-token',{status}),'PERSONAL-KEY');await assert.rejects(()=>bad.request('/foo'),e=>e instanceof SafeError&&!e.message.includes('sensitive-token'))}});
await test('28-day and 31-day endpoint chunk boundaries are inclusive without gaps',async()=>{for(const [name,chunk,metric]of [['garmin_get_steps',28,'steps'],['garmin_get_hydration',31,'hydration']] as const){const m=new MemoryStore();await m.put('credential',{key:'k'});const urls:URL[]=[];const c=new GarminClient(m,async(url)=>{if(String(url).includes(TOKEN_PATH))return new Response(jwt());urls.push(new URL(String(url)));return Response.json([])},'k');await new Service(m,c,'2026-12-05').call(name,{start_date:'2026-01-01',end_date:'2026-02-05'});assert.equal(urls.length,2);assert.equal(urls[0].pathname,`/usersummary-service/stats/${metric}/daily/2026-01-01/2026-01-${chunk}`);assert.match(urls[1].pathname,chunk===28?/2026-01-29\/2026-02-05$/:/2026-02-01\/2026-02-05$/)}});
await test('Validation blocks invalid dates, IDs, unknown fields, long ranges and prototype paths',()=>{assert.throws(()=>iso('2026-02-30'));assert.throws(()=>parse('garmin_get_activity',{activity_id:'../secret'}));assert.throws(()=>parse('garmin_get_sleep',{key:'leak'}));assert.throws(()=>dateRange({start_date:'2020-01-01',end_date:'2026-01-01'},'2026-12-05'));assert.throws(()=>parse('garmin_get_sleep',{fields:['__proto__.x']}));assert.equal(iso('yesterday','2026-12-05'),'2026-12-04')});
await test('Default summaries omit identifiers and cap arrays; raw data requires opt-in',async()=>{const fixture={calendarDate:'2026-12-05',steps:9876,userId:'private-user',heartRate:{min:42,values:[1,2,3,4,5]}};const client={request:async()=>fixture} as unknown as GarminClient;const service=new Service(new MemoryStore(),client,'2026-12-05');const compact=await service.call('garmin_get_daily_summary',{date:'2026-12-05'});assert.equal(compact.userId,undefined);assert.equal(compact.heartRate.values.count,5);assert.deepEqual(compact.heartRate.values.items,[1,2,3]);assert.equal(compact.heartRate.values.omitted_count,2);const complete=await service.call('garmin_get_daily_summary',{date:'2026-12-05',raw:true});assert.equal(complete.userId,'private-user');assert.equal(complete.heartRate.values.length,5);assert.deepEqual(summarize({name:'Owner',date_of_birth:'2000-01-01',userProfileId:'x',activityName:'Private note'}),{})});
await test('Full activity file download is blocked until raw=true is explicit',async()=>{let downloads=0;const client={request:async(_path:string,_query?:any,binary?:boolean)=>{assert.equal(binary,true);downloads++;return new Uint8Array([80,75])}} as unknown as GarminClient;const service=new Service(new MemoryStore(),client,'2026-12-05');const safe=await service.call('garmin_download_activity_file',{activity_id:'123'});assert.equal(safe.download_requires_raw,true);assert.equal(downloads,0);const full=await service.call('garmin_download_activity_file',{activity_id:'123',raw:true});assert.equal(full.mimeType,'application/zip');assert.equal(downloads,1)});
await test('Disconnect clears encrypted records but preserves managed-secret status',async()=>{await vault.put('cache:synthetic',{steps:123});await vault.put('bearer',{access_token:'FAKE-ONLY'});const origin='https://test.chatgpt.site';const response=await handle(new Request(origin+'/api/garmin/disconnect',{method:'POST',headers:{...ownerHeaders,origin,'Content-Type':'application/json'},body:'{}'}),{DB:api,VAULT_KEY:secret,...ownerEnv,GARMIN_PERSONAL_API_KEY:'MOCK-ONLY-CANARY'});const result=await response.json() as any;assert.equal(result.configured,true);assert.match(result.message,/remains configured/);assert.equal(await vault.get('cache:synthetic'),null);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM encrypted_records').get()?.n,0)});
await test('Owner pin gates every data route and rejects missing identity before storage', async () => {
  const { api, counts } = database();
  const origin = 'https://fixture.invalid';
  const env = { DB: api, VAULT_KEY: secret, GARMIN_PERSONAL_API_KEY: 'synthetic', ...ownerEnv };
  const routes = ['status', 'files/12345678-1234-1234-1234-123456789012', 'verify', 'disconnect', 'call', 'mock-tests'];
  for (const identity of [{ ...ownerHeaders, 'oai-authenticated-user-email': 'second@example.invalid' }, { 'oai-authenticated-user-id': 'owner-A' }]) {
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
  assert.equal((await handle(status, { ...env, GARMIN_OWNER_EMAIL: '  ' })).status, 503);
  assert.deepEqual(counts, { reads: 0, writes: 0 });
  assert.equal((await handle(status, { ...env, GARMIN_OWNER_EMAIL: ' OWNER@EXAMPLE.INVALID ' })).status, 200);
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
  await new Vault(api, secret, 'a', 'first').put('bearer', 'synthetic', future);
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
    for (const [refresh, reads, hits] of [[false,16,15],[false,15,0],[true,2,14]] as const) {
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
  const status = await response.json() as { configured: boolean; message: string };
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
        assert.match(errorText, failWithBody ? /Garmin denied access/ : /Request failed/);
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
console.log(JSON.stringify({passed:true,checks:tests.length,toolMocks:26,tests},null,2));
