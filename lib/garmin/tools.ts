import {z} from 'zod';
import {tools} from './catalog';
export {tools} from './catalog';
export function today(timeZone='UTC'){return new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}
export function iso(value:unknown,now=today()):string {if(value===undefined||value==='today')return now;if(value==='yesterday')return shift(now,-1);if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)throw new Error('Use a real YYYY-MM-DD date, today, or yesterday.');return value}
export function shift(d:string,n:number){return new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10)}
export function dateRange(a:any,now:string){const end=iso(a.end_date,now),start=a.start_date?iso(a.start_date,now):shift(end,1-(a.days??7));const days=(Date.parse(end)-Date.parse(start))/86400000+1;if(days<1||days>366)throw new Error('Date ranges must contain 1 to 366 days.');return {start,end,days}}
const schemas = new Map<string, z.ZodTypeAny>();

export function parse(name: string, args: unknown) {
  let schema = schemas.get(name);
  if (!schema) {
    const def = tools.find(tool => tool.name === name);
    if (!def) throw new Error('Unknown tool.');
    const properties: Record<string, z.ZodTypeAny> = {};
    for (const [key, prop] of Object.entries(def.inputSchema.properties as Record<string, any>)) {
      let field: z.ZodTypeAny;
      if (key === 'activity_id') {
        field = z.union([z.string().regex(/^[1-9]\d{0,24}$/), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)]);
      } else if (prop.type === 'integer') {
        field = z.number().int().min(prop.minimum ?? 0).max(prop.maximum ?? 100000);
      } else if (prop.type === 'boolean') {
        field = z.boolean();
      } else if (prop.type === 'array') {
        const path = z.string().min(1).max(100).refine(value =>
          value.split('.').every(segment => segment.length > 0 && !['__proto__', 'constructor', 'prototype'].includes(segment)));
        field = z.array(path).max(prop.maxItems ?? 40);
      } else {
        field = z.string().max(200);
      }
      if (!def.inputSchema.required.includes(key)) {
        field = prop.default !== undefined ? field.default(prop.default) : field.optional();
      }
      properties[key] = field;
    }
    schema = z.object(properties).strict();
    schemas.set(name, schema);
  }
  return schema.parse(args ?? {}) as any;
}
