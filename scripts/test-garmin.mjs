import {build} from 'esbuild';
import {spawnSync} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
await mkdir('.sites-runtime/tests',{recursive:true});
await build({entryPoints:['tests/check.ts'],outfile:'.sites-runtime/tests/check.mjs',platform:'node',format:'esm',bundle:true,target:'node22'});
const r=spawnSync(process.execPath,['.sites-runtime/tests/check.mjs'],{stdio:'inherit'});process.exit(r.status??1);
