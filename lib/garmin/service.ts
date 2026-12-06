import {GarminClient,SafeError,MAX_JSON} from './client';
import {parse,iso,today,dateRange,shift} from './tools';
import type {Storage} from './vault';
import { Buffer } from 'node:buffer';
import { MAX_SUMMARY_ITEMS, projection, selectRaw, summarize } from './output';
export { summarize } from './output';

export class Service {
 constructor(private store:Storage,private client=new GarminClient(store),private now=today()){}
 async read(path: string, q: Record<string, unknown>, refresh: boolean) {
   const key = 'cache:' + path + ':' + JSON.stringify(q);
   if (!refresh) {
     const old = await this.store.get(key);
     if (old?.expires > Date.now()) return old.data;
   }
   const data = await this.client.request(path, q);
   const expires = Date.now() + 300000;
   await this.store.put(key, { data, expires }, expires);
   return data;
 }

 async call(name:string,input:unknown){
 const a=parse(name,input),date=iso(a.date,this.now),get=(p:string,q:Record<string,any>={})=>this.read(p,q,a.refresh);
 const fields = projection(a.fields);
 const shape = (value: any) => a.raw ? selectRaw(value, fields) : summarize(value, 0, fields);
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
 case 'garmin_get_activity':data=await get('/activity-service/activity/'+a.activity_id);break;
 case 'garmin_get_activity_workouts':data=await get('/activity-service/activity/'+a.activity_id+'/workouts');break;
 case 'garmin_download_activity_file':{if(!a.raw)return {download_requires_raw:true,message:'Set raw=true to opt in to downloading the complete activity file.'};const bytes=await this.client.request('/download-service/files/activity/'+a.activity_id,{},true) as Uint8Array;const id=crypto.randomUUID();const file={blob:Buffer.from(bytes).toString('base64'),filename:'activity-'+a.activity_id+'.zip',expires:Date.now()+900000};await this.store.put('file:'+id,file,file.expires);return {download_path:'/api/garmin/files/'+id,filename:file.filename,mimeType:'application/zip',size_bytes:bytes.length,blob:file.blob}}
 case 'garmin_get_daily_summary':data=await get('/usersummary-service/v2/dailysummaries',{startDate:date,endDate:date});break;
 case 'garmin_get_daily_summaries':return ranged(366,(s,e)=>get('/usersummary-service/v2/dailysummaries',{startDate:s,endDate:e}));
 case 'garmin_get_steps':case 'garmin_get_stress':case 'garmin_get_hydration':{const metric=name.replace('garmin_get_','');return ranged(metric==='hydration'?31:28,(s,e)=>get('/usersummary-service/stats/'+metric+'/daily/'+s+'/'+e))}
 case 'garmin_get_wellness_activities':return ranged(366,(s,e)=>get('/wellnessactivity-service/activity/summary/range/'+s+'/'+e));
 case 'garmin_get_sleep':data=await get('/sleep-service/sleep/dailySleep',{date});break;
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
 default:throw new SafeError('Unknown tool.');
 }
 return shape(data);
 }
}
