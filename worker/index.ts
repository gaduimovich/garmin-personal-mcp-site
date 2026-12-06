import { handle, type Runtime } from '../lib/garmin/http';

declare const UI_HTML: string;
declare const UI_CSS: string;
declare const UI_SCRIPT: string;
declare const UI_FAVICON: string;

const ui = new Map([
  ['/', [UI_HTML, 'text/html; charset=utf-8']],
  ['/garmin.css', [UI_CSS, 'text/css; charset=utf-8']],
  ['/garmin.js', [UI_SCRIPT, 'text/javascript; charset=utf-8']],
  ['/favicon.svg', [UI_FAVICON, 'image/svg+xml']],
]);
const uiHeaders = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export default {
  fetch(request: Request, env: Runtime) {
    const path = new URL(request.url).pathname;
    if (path === '/mcp' || path.startsWith('/api/garmin/')) return handle(request, env);
    const asset = ui.get(path);
    if (!asset) return new Response('Not found', { status: 404, headers: uiHeaders });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { ...uiHeaders, Allow: 'GET, HEAD' } });
    }
    return new Response(request.method === 'HEAD' ? null : asset[0], {
      headers: { ...uiHeaders, 'Content-Type': asset[1] },
    });
  },
};
