import {GarminClient,SafeError} from './client';
import {parse,iso,today,dateRange,shift} from './tools';
import type {Storage} from './vault';
export function base64(bytes:Uint8Array){let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(s)}
function select(value:any,paths:string[]):any{if(Array.isArray(value))return value.map(x=>select(x,paths));if(!value||typeof value!=='object')return value;const out:Record<string,any>={};for(const path of paths){const [head,...tail]=path.split('.');if(Object.hasOwn(value,head))out[head]=tail.length?{...out[head],...select(value[head],[tail.join('.')])}:value[head]}return out}
const privateField=/^(?:name|firstname|lastname|fullname|displayname|username|email|phone|address|street|postalcode|zipcode|dateofbirth|birthdate|dob|latitude|longitude|lat|lon|location|coordinates)$/i;
const SUMMARY_KEYS=24,SUMMARY_ITEMS=3,SUMMARY_DEPTH=3,SUMMARY_STRING=160;
function isPrivateField(key:string){const normalized=key.replace(/[^a-z0-9]/gi,'').toLowerCase();return privateField.test(normalized)||normalized.endsWith('name')||/(?:userid|accountid|profileid)$/.test(normalized)}
export function summarize(value:any,depth=0):any{
 if(typeof value==='string')return value.length>SUMMARY_STRING?value.slice(0,SUMMARY_STRING)+'…':value;
 if(Array.isArray(value)){const items=value.slice(0,SUMMARY_ITEMS).map(x=>summarize(x,depth+1));return {count:value.length,items,...(value.length>SUMMARY_ITEMS?{omitted_count:value.length-SUMMARY_ITEMS}:{})}}
 if(!value||typeof value!=='object')return value;
 const entries=Object.entries(value).filter(([key])=>!isPrivateField(key));
 if(depth>=SUMMARY_DEPTH)return {type:'object',field_count:entries.length};
 const kept=entries.slice(0,SUMMARY_KEYS),out:Record<string,any>={};
 for(const [key,item] of kept)out[key]=summarize(item,depth+1);
 if(entries.length>SUMMARY_KEYS)out.omitted_field_count=entries.length-SUMMARY_KEYS;
 return out;
}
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
 const list=rows(value), aliases:Record<string,string[]>={steps:['steps','totalSteps'],distance_meters:['distance_meters','totalDistanceMeters','totalDistance'],total_calories:['totalCalories','totalKilocalories','totalCaloriesBurned'],active_calories:['activeCalories','activeKilocalories'],resting_heart_rate:['restingHeartRate','restingHeartRateInBeatsPerMinute'],average_stress:['averageStress','averageStressLevel'],body_battery:['bodyBattery','bodyBatteryLevel'],moderate_intensity_minutes:['moderateIntensityMinutes'],vigorous_intensity_minutes:['vigorousIntensityMinutes']};
 const totals:Record<string,number>={},daily_averages:Record<string,number>={};
 for(const [out,keys]of Object.entries(aliases)){
  const values=list.map(row=>keys.map(key=>row?.[key]).find(v=>typeof v==='number')).filter((v):v is number=>typeof v==='number');
  if(values.length){totals[out]=Math.round(values.reduce((a,b)=>a+b,0)*100)/100;daily_averages[out]=Math.round(totals[out]/values.length*100)/100}
 }
 return {start_date:start,end_date:end,days_requested:(Date.parse(end)-Date.parse(start))/86400000+1,days_available:list.length,totals,daily_averages,daily:list.map(row=>summarize(row))};
}
export class Service {
 constructor(private store:Storage,private client=new GarminClient(store),private now=today()){}
 async read(path:string,q:Record<string,any>,refresh:boolean){const key='cache:'+path+':'+JSON.stringify(q);const old=await this.store.get(key);if(!refresh&&old?.expires>Date.now())return old.data;const data=await this.client.request(path,q);await this.store.put(key,{data,expires:Date.now()+300000});return data}
 async call(name:string,input:unknown){const a=parse(name,input),date=iso(a.date??a.day,this.now),range=()=>dateRange(a,this.now),get=(p:string,q:Record<string,any>={})=>this.read(p,q,a.refresh);let data:any;
 const ranged=async(chunk:number,fn:(s:string,e:string)=>Promise<any>)=>{const {start,end}=range();const out=[];for(let s=start;s<=end;s=shift(s,chunk)){const e=shift(s,chunk-1)<end?shift(s,chunk-1):end;const d=await fn(s,e);out.push(d)}return out.length===1?out[0]:{chunks:out}};
 switch(name){
 case 'garmin_get_user_settings':data=await get('/userprofile-service/userprofile/settings');break;
 case 'garmin_search_activities':{if(a.start_date&&a.end_date)dateRange(a,this.now);const q={start:a.start,limit:a.limit,startDate:a.start_date?iso(a.start_date,this.now):undefined,endDate:a.end_date?iso(a.end_date,this.now):undefined,activityType:a.activity_type,activitySubType:a.activity_sub_type};data=await get('/activitylist-service/activities/search/activities',q);break}
 case 'garmin_get_activity':{const activity=await get('/activity-service/activity/'+a.activity_id);data=a.include_samples?{activity,samples:await get('/activity-service/activity/'+a.activity_id+'/details',{maxChartSize:500,maxPolylineSize:1000})}:activity;break}
 case 'garmin_get_activity_workouts':data=await get('/activity-service/activity/'+a.activity_id+'/workouts');break;
 case 'garmin_download_activity_file':{if(!a.raw)return {download_requires_raw:true,message:'Set raw=true to opt in to downloading the complete activity file.'};const bytes=await this.client.request('/download-service/files/activity/'+a.activity_id,{},true) as Uint8Array;const id=crypto.randomUUID();const file={blob:base64(bytes),filename:'activity-'+a.activity_id+'.zip',expires:Date.now()+900000};await this.store.put('file:'+id,file);return {download_path:'/api/garmin/files/'+id,filename:file.filename,mimeType:'application/zip',size_bytes:bytes.length,blob:file.blob}}
 case 'garmin_get_daily_summary':data=await get('/usersummary-service/v2/dailysummaries',{startDate:date,endDate:date});break;
 case 'garmin_get_daily_summaries':data=await ranged(366,(s,e)=>get('/usersummary-service/v2/dailysummaries',{startDate:s,endDate:e}));break;
 case 'garmin_get_steps':case 'garmin_get_stress':case 'garmin_get_hydration':{const metric=name.replace('garmin_get_','');data=await ranged(metric==='hydration'?31:28,(s,e)=>get('/usersummary-service/stats/'+metric+'/daily/'+s+'/'+e));break}
 case 'garmin_get_wellness_activities':data=await ranged(366,(s,e)=>get('/wellnessactivity-service/activity/summary/range/'+s+'/'+e));break;
 case 'garmin_get_sleep':{if(a.date&&a.day&&iso(a.date,this.now)!==iso(a.day,this.now))throw new SafeError('Pass the same value for date and day, or use only one.');data=await get('/sleep-service/sleep/dailySleep',{date});break}
 case 'garmin_get_sleep_summaries':data=await ranged(28,(s,e)=>get('/sleep-service/sleep/dailySleepSummariesByDate',{startDate:s,endDate:e}));break;
 case 'garmin_get_heart_rate':data=await get('/wellness-service/wellness/dailyHeartRate',{date});break;
 case 'garmin_get_heart_rate_zones':data=await get('/biometric-service/heartRateZones/v2');break;
 case 'garmin_get_hrv':data=await get('/hrv-service/hrv/'+date);break;
 case 'garmin_get_hrv_summaries':data=await ranged(366,(s,e)=>get('/hrv-service/hrv/daily/'+s+'/'+e));break;
 case 'garmin_get_body_battery':data=await ranged(31,(s,e)=>get('/wellness-service/wellness/bodyBattery/reports/daily',{startDate:s,endDate:e,chunks:a.chunks}));break;
 case 'garmin_get_spo2':data=await get('/wellness-service/wellness/daily/spo2acclimation/'+date);break;
 case 'garmin_get_fitness_age':data=await get('/fitnessage-service/fitnessage/v2/'+date);break;
 case 'garmin_get_weight_entries':case 'garmin_get_weight_summary':data=await ranged(366,(s,e)=>get('/weight-service/weight/range/'+s+'/'+e,{includeAll:name==='garmin_get_weight_entries'}));break;
 case 'garmin_get_weight_goals':data=await ranged(366,(s,e)=>get('/goal-service/goal/user/effective/weightgoal/'+s+'/'+e));break;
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
  const [daily,activities]=await Promise.all([
   get('/usersummary-service/v2/dailysummaries',{startDate:start,endDate:end}),
   get('/activitylist-service/activities/search/activities',{start:0,limit:100,startDate:start,endDate:end})
  ]);
  data={status:'completed',days:a.days,start_date:start,end_date:end,daily_summary_records:recordCount(daily),activity_records:recordCount(activities),cache_encrypted:true};
  break
 }
 case 'garmin_get_day':{
  const day=iso(a.day,this.now);
  const [summary,sleep,hrv]=await Promise.all([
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
  const [status,readiness]=await Promise.all([
   get('/metrics-service/metrics/trainingstatus/aggregated/'+day),
   get('/metrics-service/metrics/trainingreadiness/'+day)
  ]);
  data={date:day,status,readiness};
  break
 }
 case 'garmin_get_body_metrics':{
  const {start,end}=range();
  const [body_composition,blood_pressure]=await Promise.all([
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
  const [firstRaw,secondRaw]=await Promise.all([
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
  const [summary,activities]=await Promise.all([
   get('/usersummary-service/v2/dailysummaries',{startDate:start,endDate:end}),
   get('/activitylist-service/activities/search/activities',{start:0,limit:100,startDate:start,endDate:end})
  ]);
  data={trends:trendSummary(summary,start,end),activities};
  break
 }
 default:throw new SafeError('Unknown tool.');
 }
 const selected=a.fields?.length?select(data,a.fields):data;
 return a.raw||a.include_raw?selected:summarize(selected);
 }
}
