'use strict';
const byId = (id) => document.getElementById(id);
const verify = byId('verify'), cleanup = byId('cleanup'), clear = byId('clear');
const result = byId('result'), confirmation = byId('confirmation');
let configured = false, ready = false, busy = false;

function syncControls() {
  verify.disabled = !configured || busy;
  cleanup.disabled = clear.disabled = !ready || busy;
}
function showConfirmation(show) {
  confirmation.hidden = !show;
  clear.setAttribute('aria-expanded', String(show));
  (show ? byId('cancel') : clear).focus();
}
async function run(action) {
  if (!ready || busy || (action === 'verify' && !configured)) return;
  if (action === 'disconnect' && confirmation.hidden) return;
  if (!confirmation.hidden) showConfirmation(false);
  busy = true;
  syncControls();
  result.textContent = 'Working…';
  try {
    const response = await fetch('/api/garmin/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', cache: 'no-store',
    });
    const data = await response.json();
    const detail = data?.[response.ok ? 'message' : 'error'];
    result.textContent = typeof detail === 'string' ? detail : response.ok ? 'Done.' : 'That didn’t work.';
  } catch {
    result.textContent = 'Could not complete the request. Try again.';
  } finally {
    busy = false;
    syncControls();
  }
}
verify.addEventListener('click', () => run('verify'));
cleanup.addEventListener('click', () => run('cleanup-expired'));
clear.addEventListener('click', () => { if (ready && !busy) showConfirmation(true); });
byId('confirm').addEventListener('click', () => run('disconnect'));
byId('cancel').addEventListener('click', () => showConfirmation(false));
confirmation.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') showConfirmation(false);
});
const pin = byId('pin-owner');
pin.addEventListener('click', async () => {
  if (pin.disabled) return;
  pin.disabled = true;
  result.textContent = 'Working…';
  try {
    const response = await fetch('/api/garmin/pin-owner', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', cache: 'no-store',
    });
    const data = await response.json();
    result.textContent = response.ok ? data.message : data.error;
    if (response.ok || response.status === 409) await loadStatus();
  } catch {
    result.textContent = 'Could not pin your account. Try again.';
  } finally {
    pin.disabled = false;
  }
});
async function loadStatus() {
  try {
    const response = await fetch('/api/garmin/status', { cache: 'no-store' });
    const status = await response.json();
    if (!response.ok || status?.error) throw new Error(typeof status?.error === 'string' ? status.error : 'Could not load connection status.');
    byId('owner-pin-setup').hidden = status.owner_pin_required !== true;
    byId('actions').hidden = status.owner_pin_required === true;
    if (status.owner_pin_required === true) {
      byId('key-status').textContent = 'Owner setup required';
      return;
    }
    ready = true;
    configured = status.configured === true;
    byId('key-status').textContent = configured ? 'Configured' : 'Not configured';
    byId('tool-count').textContent = Number.isInteger(status.tool_count) ? String(status.tool_count) : '—';
    byId('cleanup-status').textContent = status.automatic_cleanup === true ? 'On during use' : '—';
    syncControls();
  } catch (error) {
    byId('key-status').textContent = 'Unavailable';
    byId('status-error-detail').textContent = error instanceof Error ? error.message : 'Could not load connection status.';
    byId('status-error').hidden = false;
    byId('actions').hidden = true;
  }
}
void loadStatus();
