import {GarminClient,SafeError,MAX_JSON} from './client';
import {parse,iso,today,dateRange,shift} from './tools';
import type {Storage} from './vault';
import { Buffer } from 'node:buffer';
import { compactCacheKind, projectCompactResponse, trendAliases } from './cache';
import { MAX_SUMMARY_ITEMS, projection, selectRaw, summarize } from './output';
export { summarize } from './output';

function rows(value:any):any[]{
 if(Array.isArray(value))return value.flatMap(rows);
 if(!value||typeof value!=='object')return [];
 for(const key of ['dailySummaries','summaries','daily','items','results','data'])if(Array.isArray(value[key]))return value[key];
 return Object.keys(value).length?[value]:[];
}
function recordCount(value:any):number{
 if(Array.isArray(value))return value.length;
 if(!value||typeof value!=='object')return 0;
 for(const key of ['activities','activityList','dailySummaries','summaries','items','results','data'])if(Array.isArray(value[key]))return value[key].length;
 return Object.keys(value).length?1:0;
}
function trendSummary(value:any,start:string,end:string){
 const list=rows(value);
 const totals:Record<string,number>={},daily_averages:Record<string,number>={};
 for(const [out,keys]of Object.entries(trendAliases)){
  const values=list.map(row=>keys.map(key=>row?.[key]).find(v=>typeof v==='number')).filter((v):v is number=>typeof v==='number');
  if(values.length){totals[out]=Math.round(values.reduce((a,b)=>a+b,0)*100)/100;daily_averages[out]=Math.round(totals[out]/values.length*100)/100}
 }
 return {start_date:start,end_date:end,days_requested:(Date.parse(end)-Date.parse(start))/86400000+1,days_available:list.length,totals,daily_averages,daily:list.map(row=>summarize(row))};
}
// Hold the owner lease until sibling reads (including their cache writes) settle.
async function compositeReads(reads: Promise<any>[]) {
  const results = await Promise.allSettled(reads);
  return results.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

export class Service {
 constructor(private store:Storage,private client=new GarminClient(store),private now=today()){}
 private async read(path: string, q: Record<string, unknown>, refresh: boolean, raw: boolean) {
   const kind = raw ? undefined : compactCacheKind(path);
   if (!kind) return this.client.request(path, q);
   // Keep the cache: prefix for credential isolation; never reuse a v17 full response.
   const key = 'cache:compact-v1:' + path + ':' + JSON.stringify(q);
   if (!refresh) {
     const old = await this.store.get(key);
     if (old?.expires > Date.now()) return old.data;
   }
   const data = await this.client.request(path, q);
   const compact = projectCompactResponse(data, kind);
   if (compact === undefined) {
     // Invalidate an earlier reusable projection if refresh finds a different shape.
     if (refresh) await this.store.put(key, null, 0);
     return data;
   }
   const expires = Date.now() + 300000;
   await this.store.put(key, { data: compact, expires }, expires);
   return compact;
 }

 async call(name:string,input:unknown){
 const a=parse(name,input),date=iso(a.date??a.day,this.now),range=()=>dateRange(a,this.now);
 const raw = a.raw || a.include_raw;
 // Sync returns counts and warms eligible projections even when its own result is requested raw.
 const sync = name === 'garmin_sync';
 const get = (p: string, q: Record<string, unknown> = {}) => this.read(p, q, a.refresh || (sync && raw), raw && !sync);
 const fields = projection(a.fields);
 const shape = (value: any) => (a.raw || a.include_raw) ? selectRaw(value, fields) : summarize(value, 0, fields);
 let data:any;
 const ranged = async (chunk: number, fetchChunk: (start: string, end: string) => Promise<any>) => {
   const { start, end, days } = dateRange(a, this.now);
   const count = Math.ceil(days / chunk);
   if (count === 1) return shape(await fetchChunk(start, end));
   const chunks = [];
   let bytes = 0;
   for (let i = 0; i < count; i++) {
     const first = shift(start, i * chunk);
     const last = i + 1 === count ? end : shift(first, chunk - 1);
     const value = await fetchChunk(first, last);
     if (fields && !Object.hasOwn(fields, 'chunks')) continue;
     if (a.raw) {
       const part = selectRaw(value, fields?.chunks);
       bytes += Buffer.byteLength(JSON.stringify(part));
       if (bytes > MAX_JSON) throw new SafeError('Range result exceeds the Site size limit. Request a shorter date range.');
       chunks.push(part);
     } else if (chunks.length < MAX_SUMMARY_ITEMS) {
       chunks.push(summarize(value, 2, fields?.chunks));
     }
   }
   if (fields && !Object.hasOwn(fields, 'chunks')) return {};
   if (a.raw) return { chunks };
   return { chunks: { count, items: chunks, ...(count > chunks.length ? { omitted_count: count - chunks.length } : {}) } };
 };
 switch(name){
 case 'garmin_get_user_settings':data=await get('/userprofile-service/userprofile/settings');break;
 case 'garmin_search_activities':{if(a.start_date&&a.end_date)dateRange(a,this.now);const q={start:a.start,limit:a.limit,startDate:a.start_date?iso(a.start_date,this.now):undefined,endDate:a.end_date?iso(a.end_date,this.now):undefined,activityType:a.activity_type,activitySubType:a.activity_sub_type};data=await get('/activitylist-service/activities/search/activities',q);break}
 case 'garmin_get_activity':{const activity=await get('/activity-service/activity/'+a.activity_id);data=a.include_samples?{activity,samples:await get('/activity-service/activity/'+a.activity_id+'/details',{maxChartSize:500,maxPolylineSize:1000})}:activity;break}
 case 'garmin_get_activity_workouts':data=await get('/activity-service/activity/'+a.activity_id+'/workouts');break;
 case 'garmin_download_activity_file':{if(!a.raw)return {download_requires_raw:true,message:'Set raw=true to opt in to downloading the complete activity file.'};const bytes=await this.client.request('/download-service/files/activity/'+a.activity_id,{},true) as Uint8Array;const id=crypto.randomUUID();const file={blob:Buffer.from(bytes).toString('base64'),filename:'activity-'+a.activity_id+'.zip',expires:Date.now()+900000};await this.store.put('file:'+id,file,file.expires);return {download_path:'/api/garmin/files/'+id,filename:file.filename,mimeType:'application/zip',size_bytes:bytes.length,blob:file.blob}}
 case 'garmin_get_daily_summary':data=await get('/usersummary-service/v2/dailysummaries',{startDate:date,endDate:date});break;
 case 'garmin_get_daily_summaries':return ranged(366,(s,e)=>get('/usersummary-service/v2/dailysummaries',{startDate:s,endDate:e}));
 case 'garmin_get_steps':case 'garmin_get_stress':case 'garmin_get_hydration':{const metric=name.replace('garmin_get_','');return ranged(metric==='hydration'?31:28,(s,e)=>get('/usersummary-service/stats/'+metric+'/daily/'+s+'/'+e))}
 case 'garmin_get_wellness_activities':return ranged(366,(s,e)=>get('/wellnessactivity-service/activity/summary/range/'+s+'/'+e));
 case 'garmin_get_sleep':{if(a.date&&a.day&&iso(a.date,this.now)!==iso(a.day,this.now))throw new SafeError('Pass the same value for date and day, or use only one.');data=await get('/sleep-service/sleep/dailySleep',{date});break}
 case 'garmin_get_sleep_summaries':return ranged(28,(s,e)=>get('/sleep-service/sleep/dailySleepSummariesByDate',{startDate:s,endDate:e}));
 case 'garmin_get_heart_rate':data=await get('/wellness-service/wellness/dailyHeartRate',{date});break;
 case 'garmin_get_heart_rate_zones':data=await get('/biometric-service/heartRateZones/v2');break;
 case 'garmin_get_hrv':data=await get('/hrv-service/hrv/'+date);break;
 case 'garmin_get_hrv_summaries':return ranged(366,(s,e)=>get('/hrv-service/hrv/daily/'+s+'/'+e));
 case 'garmin_get_body_battery':return ranged(31,(s,e)=>get('/wellness-service/wellness/bodyBattery/reports/daily',{startDate:s,endDate:e,chunks:a.chunks}));
 case 'garmin_get_spo2':data=await get('/wellness-service/wellness/daily/spo2acclimation/'+date);break;
 case 'garmin_get_fitness_age':data=await get('/fitnessage-service/fitnessage/v2/'+date);break;
 case 'garmin_get_weight_entries':case 'garmin_get_weight_summary':return ranged(366,(s,e)=>get('/weight-service/weight/range/'+s+'/'+e,{includeAll:name==='garmin_get_weight_entries'}));
 case 'garmin_get_weight_goals':return ranged(366,(s,e)=>get('/goal-service/goal/user/effective/weightgoal/'+s+'/'+e));
 case 'garmin_get_nutrition_log':data=await get('/nutrition-service/food/logs/'+date);break;
 case 'garmin_get_menstrual_cycle_summary':data=await get('/periodichealth-service/menstrualcycle/summary/'+date);break;
 case 'garmin_get_menstrual_cycle_day':data=await get('/periodichealth-service/menstrualcycle/dayview/'+date,{todayDate:iso(a.today_date,this.now)});break;
 case 'garmin_connection_status':{
  if(a.verify){await this.client.request('/userprofile-service/userprofile/settings');data={configured:true,verified:true,method:'direct_personal_api'};}
  else data={configured:this.client.credentialConfigured,verified:false,method:'direct_personal_api'};
  break
 }
 case 'garmin_sync':{
  const end=this.now,start=shift(end,1-a.days);
  const [daily,activities]=await compositeReads([
   get('/usersummary-service/v2/dailysummaries',{startDate:start,endDate:end}),
   get('/activitylist-service/activities/search/activities',{start:0,limit:100,startDate:start,endDate:end})
  ]);
  data={status:'completed',days:a.days,start_date:start,end_date:end,daily_summary_records:recordCount(daily),activity_records:recordCount(activities),cache_encrypted:true};
  break
 }
 case 'garmin_get_day':{
  const day=iso(a.day,this.now);
  const [summary,sleep,hrv]=await compositeReads([
   get('/usersummary-service/v2/dailysummaries',{startDate:day,endDate:day}),
   get('/sleep-service/sleep/dailySleep',{date:day}),
   get('/hrv-service/hrv/'+day)
  ]);
  data={date:day,daily_summary:summary,sleep,hrv};
  break
 }
 case 'garmin_list_activities':{
  const end=iso(a.end_date,this.now),start=iso(a.start_date,this.now);
  if(Date.parse(end)<Date.parse(start)||(Date.parse(end)-Date.parse(start))/86400000>366)throw new SafeError('Activity queries are limited to 366 days.');
  data=await get('/activitylist-service/activities/search/activities',{start:0,limit:a.limit,startDate:start,endDate:end,activityType:a.activity_type});
  break
 }
 case 'garmin_get_training_status':{
  const day=iso(a.day,this.now);
  const [status,readiness]=await compositeReads([
   get('/metrics-service/metrics/trainingstatus/aggregated/'+day),
   get('/metrics-service/metrics/trainingreadiness/'+day)
  ]);
  data={date:day,status,readiness};
  break
 }
 case 'garmin_get_body_metrics':{
  const {start,end}=range();
  const [body_composition,blood_pressure]=await compositeReads([
   get('/weight-service/weight/dateRange',{startDate:start,endDate:end}),
   get('/bloodpressure-service/bloodpressure/range/'+start+'/'+end,{includeAll:true})
  ]);
  data={start_date:start,end_date:end,body_composition,blood_pressure};
  break
 }
 case 'garmin_get_trends':{
  const {start,end}=range(),summary=await get('/usersummary-service/v2/dailysummaries',{startDate:start,endDate:end});
  data=trendSummary(summary,start,end);
  break
 }
 case 'garmin_compare_periods':{
  const firstRange=dateRange({start_date:a.first_start,end_date:a.first_end},this.now),secondRange=dateRange({start_date:a.second_start,end_date:a.second_end},this.now),firstStart=firstRange.start,firstEnd=firstRange.end,secondStart=secondRange.start,secondEnd=secondRange.end;
  const [firstRaw,secondRaw]=await compositeReads([
   get('/usersummary-service/v2/dailysummaries',{startDate:firstStart,endDate:firstEnd}),
   get('/usersummary-service/v2/dailysummaries',{startDate:secondStart,endDate:secondEnd})
  ]);
  const first=trendSummary(firstRaw,firstStart,firstEnd),second=trendSummary(secondRaw,secondStart,secondEnd),changes:Record<string,any>={};
  for(const key of new Set([...Object.keys(first.daily_averages),...Object.keys(second.daily_averages)])){
   const before=first.daily_averages[key],after=second.daily_averages[key];
   if(before!==undefined&&after!==undefined){const delta=Math.round((after-before)*100)/100;changes[key]={first_average:before,second_average:after,absolute_change:delta,percent_change:before?Math.round(delta/before*10000)/100:null}}
  }
  data={first_period:first,second_period:second,changes};
  break
 }
 case 'garmin_recent_overview':{
  const end=this.now,start=shift(end,1-a.days);
  const [summary,activities]=await compositeReads([
   get('/usersummary-service/v2/dailysummaries',{startDate:start,endDate:end}),
   get('/activitylist-service/activities/search/activities',{start:0,limit:100,startDate:start,endDate:end})
  ]);
  data={trends:trendSummary(summary,start,end),activities};
  break
 }
 default:throw new SafeError('Unknown tool.');
 }
 return shape(data);
 }
}
