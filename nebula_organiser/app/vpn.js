// The add-on's own Surfshark (WireGuard) connection, so nothing it sends to the IPTV provider leaves without the VPN.
'use strict';
const fs = require('fs'), path = require('path');
const { execFile } = require('child_process');
const sh = (cmd, args, t) => new Promise(r => execFile(cmd, args, { timeout: t || 30000 }, (e, out, err) => r({ ok: !e, out: String(out || ''), err: String(err || (e && e.message) || '') })));

module.exports = function ({ DATA, log }) {
  const CONF = path.join(DATA, 'wg0.conf'), SCRIPT = path.join(__dirname, 'vpn.sh');
  const st = { up: false, connected: false, hand: 0, err: '', exitIp: '', endpoint: '', rx: 0, tx: 0 };
  function check(text) {
    const t = String(text || '');
    if (!/\[Interface\]/i.test(t) || !/PrivateKey\s*=\s*\S+/i.test(t)) return 'That doesn\u2019t look like a WireGuard file: it needs an [Interface] with a PrivateKey';
    if (!/\[Peer\]/i.test(t) || !/PublicKey\s*=\s*\S+/i.test(t) || !/Endpoint\s*=\s*\S+:\d+/i.test(t)) return 'The [Peer] part needs a PublicKey and an Endpoint (server:port)';
    if (!/Address\s*=\s*\S+/i.test(t)) return 'The [Interface] part needs an Address line';
    return '';
  }
  async function apply(cfg) {
    const v = cfg.vpn || {};
    if (!v.on || !v.conf) { if (st.up) { await sh('sh', [SCRIPT, 'down']); log('vpn: off'); } Object.assign(st, { up: false, connected: false, exitIp: '', err: '' }); return st; }
    fs.writeFileSync(CONF, v.conf.replace(/\r/g, ''), { mode: 0o600 });
    st.endpoint = ((v.conf.match(/Endpoint\s*=\s*([^\s:]+)/i) || [])[1] || '');
    const r = await sh('sh', [SCRIPT, 'up', CONF], 45000);
    st.up = r.ok && /up/.test(r.out); st.err = st.up ? '' : (r.out.trim().split('\n').pop() || r.err.trim().split('\n').pop() || 'Couldn\u2019t start the VPN');
    log('vpn:', st.up ? 'up via ' + st.endpoint : 'failed: ' + st.err);
    if (st.up) { await new Promise(r2 => setTimeout(r2, 3000)); await status(true); }
    return st;
  }
  async function status(ip) {
    if (!st.up) { st.connected = false; return st; }
    const h = await sh('wg', ['show', 'wg0', 'latest-handshakes']), x = await sh('wg', ['show', 'wg0', 'transfer']);
    const hs = +((h.out.trim().split(/\s+/)[1]) || 0) * 1000; st.hand = hs;
    const tr = x.out.trim().split(/\s+/); st.rx = +tr[1] || 0; st.tx = +tr[2] || 0;
    st.connected = !!hs && Date.now() - hs < 180e3;
    if (!st.connected && st.up) {   // no handshake yet: nudge it with a tiny request through the tunnel
      try { await fetch('https://1.1.1.1/cdn-cgi/trace', { signal: AbortSignal.timeout(6000) }); } catch { }
      const h2 = await sh('wg', ['show', 'wg0', 'latest-handshakes']); const hs2 = +((h2.out.trim().split(/\s+/)[1]) || 0) * 1000; st.hand = hs2; st.connected = !!hs2 && Date.now() - hs2 < 180e3;
    }
    if (st.connected && (ip || !st.exitIp)) { try { const r = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(8000) }); st.exitIp = (await r.json()).ip || ''; } catch { } }
    return st;
  }
  return { apply, status, check, st, blocked: cfg => !!(cfg.vpn && cfg.vpn.on && cfg.vpn.conf) && !st.connected };
};
