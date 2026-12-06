type Props=Record<string,any>;
const date={type:'string',description:'YYYY-MM-DD, today, or yesterday; defaults to today.'};
const range={start_date:date,end_date:date,days:{type:'integer',minimum:1,maximum:366,default:7}};
const activity_id={type:['string','integer'],description:'Positive activity ID from search results.'};
const shape={fields:{type:'array',items:{type:'string'},maxItems:40,description:'Select top-level or nested fields. Compact mode still applies the reviewed field list and size limits. Use raw=true for other fields.'},raw:{type:'boolean',default:false,description:'Opt in to the complete Garmin response. Compact results include reviewed measurements, dates and activity IDs.'},refresh:{type:'boolean',default:false,description:'Refetch eligible compact projections. Raw and sensitive detail reads fetch directly.'}};
const defs:[string,string,Props,string[]?][]=[
 ['garmin_get_user_settings','Read personal Garmin settings.',{}],
 ['garmin_search_activities','Search recorded activities, newest first. Use start for pagination.',{start:{type:'integer',minimum:0,maximum:100000,default:0},limit:{type:'integer',minimum:1,maximum:100,default:20},start_date:date,end_date:date,activity_type:{type:'string'},activity_sub_type:{type:'string'}}],
 ['garmin_get_activity','Read details for one recorded activity. Samples are omitted unless explicitly requested.',{activity_id,include_samples:{type:'boolean',default:false}},['activity_id']],
 ['garmin_get_activity_workouts','Read the structured workouts followed during an activity.',{activity_id},['activity_id']],
 ['garmin_download_activity_file','Download the original activity ZIP. Set raw=true to opt in. Returns an embedded base64 MCP resource and a 15-minute private download link that fetches a fresh copy; no export cache. Maximum 4 MiB.',{activity_id},['activity_id']],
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
 ['garmin_sync','Warm the encrypted compact cache with eligible daily summaries and activity-list fields. Limited to 31 days.',{days:{type:'integer',minimum:1,maximum:31,default:7}}],
 ['garmin_get_day','Get a consolidated daily summary, sleep, and HRV for one date.',{day:date,refresh:{type:'boolean',default:false}},['day']],
 ['garmin_list_activities','List activities in an inclusive date range, compatible with the upstream tool name.',{start_date:date,end_date:date,activity_type:{type:'string'},limit:{type:'integer',minimum:1,maximum:100,default:20},refresh:{type:'boolean',default:false}},['start_date','end_date']],
 ['garmin_get_training_status','Get aggregated training status and readiness for one date.',{day:date,refresh:{type:'boolean',default:false}},['day']],
 ['garmin_get_body_metrics','Get body composition and blood-pressure records for an inclusive date range.',{start_date:date,end_date:date,refresh:{type:'boolean',default:false}},['start_date','end_date']],
 ['garmin_get_trends','Calculate totals and daily averages from Garmin daily summaries for a date range.',{start_date:date,end_date:date},['start_date','end_date']],
 ['garmin_compare_periods','Compare daily averages across two date ranges.',{first_start:date,first_end:date,second_start:date,second_end:date},['first_start','first_end','second_start','second_end']],
 ['garmin_recent_overview','Return recent summary trends and activities for up to 90 days.',{days:{type:'integer',minimum:1,maximum:90,default:7}}]
];
export const tools=defs.map(([name,description,p,required=[]])=>({name,description,inputSchema:{type:'object',properties:{...p,...shape},required,additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true}}));
