import {env} from 'cloudflare:workers';
import {handle,type Runtime} from '@/lib/garmin/http';
export const dynamic='force-dynamic';
export const POST=(request:Request)=>handle(request,env as unknown as Runtime);
export const GET=(request:Request)=>handle(request,env as unknown as Runtime);
