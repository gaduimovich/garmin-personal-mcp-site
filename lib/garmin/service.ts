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
export class Service {
 constructor(private store:Storage,private client=new GarminClient(store),private now=today()){}
 async read(path:string,q:Record<string,any>,refresh:boolean){const key='cache:'+path+':'+JSON.stringify(q);const old=await this.store.get(key);if(!refresh&&old?.expires>Date.now())return old.data;const data=await this.client.request(path,q);await this.store.put(key,{data,expires:Date.now()+300000});return data}
 async call(name:string,input:unknown){const a=parse(name,input),date=iso(a.date,this.now),range=()=>dateRange(a,this.now),get=(p:string,q:Record<string,any>={})=>this.read(p,q,a.refresh);let data:any;
 const ranged=async(chunk:number,fn:(s:string,e:string)=>Promise<any>)=>{const {start,end}=range();const out=[];for(let s=start;s<=end;s=shift(s,chunk)){const e=shift(s,chunk-1)<end?shift(s,chunk-1):end;const d=await fn(s,e);out.push(d)}return out.length===1?out[0]:{chunks:out}};
 switch(name){
 case 'garmin_get_user_settings':data=await get('/userprofile-service/userprofile/settings');break;
 case 'garmin_search_activities':{if(a.start_date&&a.end_date)dateRange(a,this.now);const q={start:a.start,limit:a.limit,startDate:a.start_date?iso(a.start_date,this.now):undefined,endDate:a.end_date?iso(a.end_date,this.now):undefined,activityType:a.activity_type,activitySubType:a.activity_sub_type};data=await get('/activitylist-service/activities/search/activities',q);break}
 case 'garmin_get_activity':data=await get('/activity-service/activity/'+a.activity_id);break;
 case 'garmin_get_activity_workouts':data=await get('/activity-service/activity/'+a.activity_id+'/workouts');break;
 case 'garmin_download_activity_file':{if(!a.raw)return {download_requires_raw:true,message:'Set raw=true to opt in to downloading the complete activity file.'};const bytes=await this.client.request('/download-service/files/activity/'+a.activity_id,{},true) as Uint8Array;const id=crypto.randomUUID();const file={blob:base64(bytes),filename:'activity-'+a.activity_id+'.zip',expires:Date.now()+900000};await this.store.put('file:'+id,file);return {download_path:'/api/garmin/files/'+id,filename:file.filename,mimeType:'application/zip',size_bytes:bytes.length,blob:file.blob}}
 case 'garmin_get_daily_summary':data=await get('/usersummary-service/v2/dailysummaries',{startDate:date,endDate:date});break;
 case 'garmin_get_daily_summaries':data=await ranged(366,(s,e)=>get('/usersummary-service/v2/dailysummaries',{startDate:s,endDate:e}));break;
 case 'garmin_get_steps':case 'garmin_get_stress':case 'garmin_get_hydration':{const metric=name.replace('garmin_get_','');data=await ranged(metric==='hydration'?31:28,(s,e)=>get('/usersummary-service/stats/'+metric+'/daily/'+s+'/'+e));break}
 case 'garmin_get_wellness_activities':data=await ranged(366,(s,e)=>get('/wellnessactivity-service/activity/summary/range/'+s+'/'+e));break;
 case 'garmin_get_sleep':data=await get('/sleep-service/sleep/dailySleep',{date});break;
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
 default:throw new SafeError('Unknown tool.');
 }
 if(a.fields?.length)return select(data,a.fields);
 return a.raw?data:summarize(data);
 }
}
