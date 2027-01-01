// Checks which channels actually play, from Home Assistant, one at a time and never while someone's watching.
'use strict';
module.exports = function ({ log }) {
  const st = { running: false, stop: false, done: 0, total: 0, msg: '', t: 0, ok: 0, bad: 0, swapped: 0, none: 0, blocked: false, dead: {} };
  const UA = { 'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20' };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // A stream works if it answers and sends real video data (MPEG-TS packets or an HLS playlist) within a few seconds
  async function probe(url) {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 9000);
    try {
      const r = await fetch(url, { headers: UA, signal: ctl.signal, redirect: 'follow' });
      if (!r.ok) return false;
      const rd = r.body.getReader(); let got = Buffer.alloc(0);
      while (got.length < 2048) { const { done, value } = await rd.read(); if (done) break; got = Buffer.concat([got, Buffer.from(value)]); }
      try { await rd.cancel(); } catch { }
      if (got.length >= 376 && got[0] === 0x47 && got[188] === 0x47) return true;
      const txt = got.slice(0, 400).toString();
      if (/#EXTM3U/.test(txt)) return true;
      return got.length >= 1024 && !/<html|error|denied|expired/i.test(txt);
    } catch { return false; } finally { clearTimeout(to); ctl.abort(); }
  }

  /**
   * list: channels in the list; alts(c): other versions (items) for its number; url(item); account(): {max, active}
   * Returns a Set of keys that don't work.
   */
  async function run({ list, alts, url, account }) {
    if (st.running) return null;
    Object.assign(st, { running: true, stop: false, done: 0, total: list.length, msg: 'Starting', blocked: false });
    const dead = {}, t = Date.now(); let ok = 0, bad = 0, swapped = 0, none = 0, first = 0, firstOk = 0;
    const waitFree = async () => {   // never take a connection someone's watching on
      for (let i = 0; i < 90 && !st.stop; i++) {
        let a = null; try { a = await account(); } catch { }
        if (!a || !a.max || a.active < a.max) return true;
        st.msg = 'Paused: someone is watching'; await sleep(60000);
      }
      return false;
    };
    try {
      for (const c of list) {
        if (st.stop) break;
        if (st.done % 25 === 0 && !(await waitFree())) break;
        st.msg = `Checking ${c.name}`;
        const good = await probe(url(c));
        if (first < 20) { first++; if (good) firstOk++; if (first === 20 && firstOk === 0) { st.blocked = true; break; } }
        if (good) ok++;
        else {
          dead[c.key] = t; bad++;
          let found = false;
          for (const a of alts(c).slice(0, 3)) { if (st.stop) break; if (await probe(url(a))) { found = true; break; } dead[a.key] = t; await sleep(300); }
          found ? swapped++ : none++;
        }
        st.done++; await sleep(400);
      }
    } finally { st.running = false; }
    if (st.blocked) { st.msg = 'Home Assistant couldn\u2019t play any channels, so nothing was changed. Your broadband may block the provider without the VPN.'; log('check: blocked'); return null; }
    if (st.stop && st.done < list.length / 2) { st.msg = 'Stopped'; return null; }
    Object.assign(st, { t, ok, bad, swapped, none, dead, msg: `${ok} working, ${swapped} swapped to a working version, ${none} not working` });
    log('check:', st.msg);
    return dead;
  }
  /** Try the broken versions again (best ones first); returns the keys that work now */
  async function recheck({ items, url, account }) {
    if (st.running || !items.length) return [];
    st.running = true; st.msg = 'Re-checking broken channels'; const back = [];
    try {
      for (const it of items.slice(0, 40)) {
        if (st.stop) break;
        let a = null; try { a = await account(); } catch { }
        if (a && a.max && a.active >= a.max) break;   // someone's watching: try next time
        if (await probe(url(it))) { back.push(it.key); delete st.dead[it.key]; }
        await sleep(500);
      }
    } finally { st.running = false; st.msg = back.length ? `${back.length} channel${back.length === 1 ? '' : 's'} working again` : st.msg; }
    if (back.length) log('recheck: working again', back.length);
    return back;
  }
  return { run, recheck, probe, st };
};
