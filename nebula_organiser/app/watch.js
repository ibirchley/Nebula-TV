// Buffering watchdog: the TVs report stalls and failed streams; a channel that keeps buffering is moved to a steadier
// version for a few hours, and lots of buffering across channels is reported as a connection problem instead.
'use strict';
const fs = require('fs');
module.exports = function ({ file, log }) {
  let st = { ev: [], flaky: {}, swaps: [] };
  try { st = Object.assign(st, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { }
  const seen = new Set(st.ev.map(e => e.tv + '|' + e.id));
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(st)); } catch { } };
  let health = { state: 'good', why: '' };

  function add(tv, list) {
    let n = 0;
    for (const e of list || []) { const k = tv + '|' + e.id; if (seen.has(k)) continue; seen.add(k); st.ev.push(Object.assign({ tv }, e)); n++; }
    const cut = Date.now() - 7 * 864e5; if (n) { st.ev = st.ev.filter(e => e.t > cut).slice(-3000); save(); }
    return n;
  }
  /** returns stream ids that just became flaky (to move off) */
  function analyse(nameOf) {
    const now = Date.now(), recent = st.ev.filter(e => now - e.t < 20 * 60e3 && e.org && e.sid);
    for (const [sid, until] of Object.entries(st.flaky)) if (until < now) delete st.flaky[sid];
    const chans = new Set(recent.filter(e => now - e.t < 10 * 60e3).map(e => e.num || e.sid));
    if (chans.size >= 3) { health = { state: 'struggling', why: `Buffering on ${chans.size} channels in the last 10 minutes: the VPN or broadband is probably struggling, not the channels` }; return []; }
    const by = {}; for (const e of recent) (by[e.sid] = by[e.sid] || []).push(e);
    const out = [];
    for (const [sid, L] of Object.entries(by)) {
      const stalls = L.filter(e => e.kind === 'stall').length, fails = L.filter(e => e.kind === 'fail').length;
      if ((stalls >= 3 || fails >= 2 || (fails >= 1 && stalls >= 1)) && !st.flaky[sid]) {
        st.flaky[sid] = now + 6 * 3600e3; out.push(sid);
        const e = L[L.length - 1]; st.swaps.push({ t: now, sid, num: e.num, name: nameOf(e) || e.name, stalls, fails, logins: [...new Set(L.map(x => x.login))] });
        st.swaps = st.swaps.filter(x => now - x.t < 7 * 864e5).slice(-200);
        log('watchdog: moving', e.num, e.name, `(${stalls} stalls, ${fails} failures)`);
      }
    }
    const hour = st.ev.filter(e => now - e.t < 3600e3).length;
    health = hour ? { state: 'some buffering', why: `${hour} stall${hour === 1 ? '' : 's'} in the last hour` } : { state: 'good', why: '' };
    if (out.length) save();
    return out;
  }
  function summary() {
    const now = Date.now(), day = st.ev.filter(e => now - e.t < 864e5), cnt = {};
    for (const e of day) { const k = (e.num || '') + ' ' + (e.name || ''); cnt[k] = (cnt[k] || 0) + 1; }
    const logins = {}; for (const e of day) logins[e.login || 'a'] = (logins[e.login || 'a'] || 0) + 1;
    return { health: health.state, why: health.why, stalls24: day.length, worst: Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${k.trim()} (${n})`), byLogin: logins, moved: st.swaps.filter(x => now - x.t < 864e5), flaky: Object.keys(st.flaky).length };
  }
  return { add, analyse, summary, flaky: () => st.flaky, health: () => health };
};
