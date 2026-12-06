'use client';

import { useEffect, useState } from 'react';

type Status = { configured?: boolean; tool_count?: number; automatic_cleanup?: boolean; error?: string };
type Action = 'verify' | 'disconnect' | 'cleanup-expired';

export default function GarminSetup() {
  const [status, setStatus] = useState<Status | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/garmin/status', { cache: 'no-store', signal: controller.signal })
      .then(async response => setStatus(await response.json() as Status))
      .catch(() => {
        if (!controller.signal.aborted) setStatus({ error: 'Could not load connection status.' });
      });
    return () => controller.abort();
  }, []);

  async function run(action: Action) {
    if (busy) return;
    setBusy(true);
    setConfirmClear(false);
    setMessage('');
    try {
      const response = await fetch('/api/garmin/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', cache: 'no-store',
      });
      const result: unknown = await response.json();
      const field = response.ok ? 'message' : 'error';
      const detail = result && typeof result === 'object' ? (result as Record<string, unknown>)[field] : null;
      setMessage(typeof detail === 'string' ? detail : response.ok ? 'Done.' : 'That didn’t work.');
    } catch {
      setMessage('Could not complete the request. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <p className="tag">Private · ChatGPT MCP</p>
      <h1>Garmin connection</h1>
      <p>Use the Garmin plugin in ChatGPT to request your data.</p>
      <dl>
        <div><dt>Managed key</dt><dd>{status?.error ? 'Unavailable' : status === null ? 'Checking…' : status.configured ? 'Configured' : 'Not configured'}</dd></div>
        <div><dt>MCP tools</dt><dd>{status?.tool_count ?? '—'}</dd></div>
        <div><dt>Expired cache cleanup</dt><dd>{status?.automatic_cleanup ? 'On during use' : '—'}</dd></div>
      </dl>
      {status?.error ? (
        <p role="alert">{status.error} <a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in</a></p>
      ) : (
        <div className="actions" aria-label="Connection controls">
          <button type="button" disabled={busy || !status?.configured} onClick={() => void run('verify')}>Verify connection</button>
          <button type="button" disabled={busy || !status} onClick={() => void run('cleanup-expired')}>Delete expired cache</button>
          <button type="button" disabled={busy || !status} onClick={() => setConfirmClear(true)}>Clear saved data</button>
        </div>
      )}
      {confirmClear && (
        <section className="confirmation" aria-label="Confirm deletion">
          <p>This clears encrypted cache and bearer tokens stored by this Site. It doesn’t change your managed Garmin key.</p>
          <button type="button" onClick={() => void run('disconnect')}>Confirm clear</button>{' '}
          <button type="button" onClick={() => setConfirmClear(false)}>Cancel</button>
        </section>
      )}
      <p role="status">{busy ? 'Working…' : message}</p>
    </main>
  );
}
