import {z} from 'zod';
type Props=Record<string,any>;
const date={type:'string',description:'YYYY-MM-DD, today, or yesterday; defaults to today.'};
const range={start_date:date,end_date:date,days:{type:'integer',minimum:1,maximum:366,default:7}};
const activity_id={type:['string','integer'],description:'Positive activity ID from search results.'};
const shape={fields:{type:'array',items:{type:'string'},maxItems:40,description:'Explicitly return only these top-level or dot-path fields.'},raw:{type:'boolean',default:false,description:'Opt in to the complete Garmin response. By default results are summarized and personal identifiers are omitted.'},refresh:{type:'boolean',default:false,description:'Bypass the five-minute encrypted response cache.'}};
const defs:[string,string,Props,string[]?][]=[
 ['garmin_get_user_settings','Read personal Garmin settings.',{}],
 ['garmin_search_activities','Search recorded activities, newest first. Use start for pagination.',{start:{type:'integer',minimum:0,maximum:100000,default:0},limit:{type:'integer',minimum:1,maximum:100,default:20},start_date:date,end_date:date,activity_type:{type:'string'},activity_sub_type:{type:'string'}}],
 ['garmin_get_activity','Read details for one recorded activity. Samples are omitted unless explicitly requested.',{activity_id,include_samples:{type:'boolean',default:false}},['activity_id']],
 ['garmin_get_activity_workouts','Read the structured workouts followed during an activity.',{activity_id},['activity_id']],
 ['garmin_download_activity_file','Download the original activity ZIP. Set raw=true to opt in. Returns an embedded base64 MCP resource and a private Site download link; maximum 4 MiB.',{activity_id},['activity_id']],
 ['garmin_get_daily_summary','Read a single daily health summary.',{date}],
 ['garmin_get_daily_summaries','Read daily summaries for a date range.',range],
 ['garmin_get_steps','Read daily step totals, goals, and distances.',range],
 ['garmin_get_stress','Read daily stress statistics.',range],
 ['garmin_get_hydration','Read daily hydration logs and goals.',range],
 ['garmin_get_wellness_activities','Read wellness activity summaries, including breathwork and meditation.',range],
 ['garmin_get_sleep','Read one night of sleep ending on the requested date. Use date or the upstream-compatible day name; raw sleep data is opt-in.',{date,day:date,include_raw:{type:'boolean',default:false}}],
 ['garmin_get_sleep_summaries','Read nightly sleep summaries across a date range.',range],
 ['garmin_get_heart_rate','Read one day of heart rate measurements.',{date}],
 ['garmin_get_heart_rate_zones','Read sport-specific heart rate zones.',{}],
 ['garmin_get_hrv','Read overnight HRV for a date.',{date}],
 ['garmin_get_hrv_summaries','Read overnight HRV summaries across a date range.',range],
 ['garmin_get_body_battery','Read daily Body Battery reports.',{...range,chunks:{type:'integer',minimum:1,maximum:96}}],
 ['garmin_get_spo2','Read daily blood oxygen and acclimation.',{date}],
 ['garmin_get_fitness_age','Read fitness age for a date.',{date}],
 ['garmin_get_weight_entries','Read weight measurements and body composition.',range],
 ['garmin_get_weight_summary','Read Garmin weight aggregates for a range.',range],
 ['garmin_get_weight_goals','Read effective weight goals for a range.',range],
 ['garmin_get_nutrition_log','Read one day of nutrition food logs.',{date}],
 ['garmin_get_menstrual_cycle_summary','Read sensitive menstrual cycle summary only when explicitly requested.',{date}],
 ['garmin_get_menstrual_cycle_day','Read sensitive menstrual cycle day details only when explicitly requested.',{date,today_date:date}],
 ['garmin_connection_status','Check whether the direct Garmin credential is configured. Set verify=true to contact Garmin; otherwise this makes no network request.',{verify:{type:'boolean',default:false}}],
 ['garmin_sync','Fetch recent daily summaries and activities into the encrypted cache. Limited to 31 days.',{days:{type:'integer',minimum:1,maximum:31,default:7}}],
 ['garmin_get_day','Get a consolidated daily summary, sleep, and HRV for one date.',{day:date,refresh:{type:'boolean',default:false}},['day']],
 ['garmin_list_activities','List activities in an inclusive date range, compatible with the upstream tool name.',{start_date:date,end_date:date,activity_type:{type:'string'},limit:{type:'integer',minimum:1,maximum:100,default:20},refresh:{type:'boolean',default:false}},['start_date','end_date']],
 ['garmin_get_training_status','Get aggregated training status and readiness for one date.',{day:date,refresh:{type:'boolean',default:false}},['day']],
 ['garmin_get_body_metrics','Get body composition and blood-pressure records for an inclusive date range.',{start_date:date,end_date:date,refresh:{type:'boolean',default:false}},['start_date','end_date']],
 ['garmin_get_trends','Calculate totals and daily averages from Garmin daily summaries for a date range.',{start_date:date,end_date:date},['start_date','end_date']],
 ['garmin_compare_periods','Compare daily averages across two date ranges.',{first_start:date,first_end:date,second_start:date,second_end:date},['first_start','first_end','second_start','second_end']],
 ['garmin_recent_overview','Return recent summary trends and activities for up to 90 days.',{days:{type:'integer',minimum:1,maximum:90,default:7}}]
];
export const tools=defs.map(([name,description,p,required=[]])=>({name,description,inputSchema:{type:'object',properties:{...p,...shape},required,additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true}}));
export function today(timeZone='UTC'){return new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}
export function iso(value:unknown,now=today()):string {if(value===undefined||value==='today')return now;if(value==='yesterday')return shift(now,-1);if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)throw new Error('Use a real YYYY-MM-DD date, today, or yesterday.');return value}
export function shift(d:string,n:number){return new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10)}
export function dateRange(a:any,now:string){const end=iso(a.end_date,now),start=a.start_date?iso(a.start_date,now):shift(end,1-(a.days??7));const days=(Date.parse(end)-Date.parse(start))/86400000+1;if(days<1||days>366)throw new Error('Date ranges must contain 1 to 366 days.');return {start,end,days}}
export function parse(name:string,args:unknown){const def=tools.find(t=>t.name===name);if(!def)throw new Error('Unknown tool.');const props=def.inputSchema.properties as Props;const zprops:Record<string,z.ZodTypeAny>={};for(const [k,p]of Object.entries(props)){let s:z.ZodTypeAny;if(k==='activity_id')s=z.union([z.string().regex(/^[1-9]\d{0,24}$/),z.number().int().positive().max(Number.MAX_SAFE_INTEGER)]);else if(p.type==='integer')s=z.number().int().min(p.minimum??0).max(p.maximum??100000);else if(p.type==='boolean')s=z.boolean();else if(p.type==='array')s=z.array(z.string().min(1).max(100).refine(x=>x.split('.').every(y=>!['__proto__','constructor','prototype'].includes(y)))).max(p.maxItems??40);else s=z.string().max(200);if(!def.inputSchema.required.includes(k))s=p.default!==undefined?s.default(p.default):s.optional();zprops[k]=s}return z.object(zprops).strict().parse(args??{}) as any}
export const keySchema=z.string().trim().min(1).max(20000).refine(x=>!/[\x00-\x20\x7f]/.test(x),'Paste only the Personal API key.');
