// Sensors and alerts in Home Assistant, through the Supervisor (the add-on is given a token for this).
'use strict';
module.exports = function ({ log }) {
  const TOKEN = process.env.SUPERVISOR_TOKEN || '', BASE = process.env.HA_API || 'http://supervisor/core/api';
  const on = () => !!TOKEN || !!process.env.HA_API;
  const H = () => ({ Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' });
  const last = {};
  async function state(entity, value, attrs) {
    if (!on()) return;
    const body = JSON.stringify({ state: String(value), attributes: attrs || {} });
    if (last[entity] === body) return;   // only when something changed
    try { const r = await fetch(`${BASE}/states/${entity}`, { method: 'POST', headers: H(), body, signal: AbortSignal.timeout(10000) }); if (r.ok) last[entity] = body; else log('HA sensor', entity, r.status); } catch (e) { log('HA sensor', entity, e.message); }
  }
  /** service like "script.notify_family" or "notify.mobile_app_phone" */
  async function notify(service, title, message) {
    if (!on() || !service) return false;
    const [d, s] = String(service).split('.'); if (!d || !s) return false;
    const data = d === 'script' ? { title, message } : { title, message };
    try {
      const r = await fetch(`${BASE}/services/${d}/${s}`, { method: 'POST', headers: H(), body: JSON.stringify(data), signal: AbortSignal.timeout(15000) });
      await fetch(`${BASE}/events/nebula_organiser_alert`, { method: 'POST', headers: H(), body: JSON.stringify({ title, message }), signal: AbortSignal.timeout(10000) }).catch(() => { });
      log('alert', title, r.status); return r.ok;
    } catch (e) { log('alert failed', e.message); return false; }
  }
  return { state, notify, on, resetCache: () => { for (const k of Object.keys(last)) delete last[k]; } };
};
