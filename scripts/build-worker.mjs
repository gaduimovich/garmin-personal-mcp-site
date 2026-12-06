import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const read = (path) => readFile(path, 'utf8');
const hosting = JSON.parse(await read('.openai/hosting.json'));
const variables = Object.fromEntries(await Promise.all(Object.entries({
  UI_HTML: 'index.html', UI_CSS: 'garmin.css', UI_SCRIPT: 'garmin.js', UI_FAVICON: 'favicon.svg',
}).map(async ([name, filename]) => [name, JSON.stringify(await read('worker/ui/' + filename))])));
await rm('dist', { recursive: true, force: true });
await mkdir('dist/.openai', { recursive: true });
await build({
  entryPoints: ['worker/index.ts'], outfile: 'dist/server/index.js',
  bundle: true, format: 'esm', platform: 'node', target: 'es2022', minify: true, define: variables,
});
await cp('.openai/hosting.json', 'dist/.openai/hosting.json');
await cp('drizzle', 'dist/.openai/drizzle', { recursive: true });
await writeFile('dist/server/wrangler.json', JSON.stringify({
  name: 'garmin-personal-mcp-site', main: 'index.js',
  compatibility_date: '2026-12-01', compatibility_flags: ['nodejs_compat'], no_bundle: true,
  d1_databases: hosting.d1 ? [{
    binding: hosting.d1, database_name: 'site-creator-d1',
    database_id: '00000000-0000-4000-8000-000000000000', migrations_dir: '../../drizzle',
  }] : [],
}, null, 2) + '\n');
