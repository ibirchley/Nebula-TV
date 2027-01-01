// Send the list, guide and logos to each TV's Nebula (port 8660), for TVs that can't reach Home Assistant themselves (e.g. a VPN on the TV).
'use strict';
const http = require('http'), fs = require('fs'), zlib = require('zlib'), path = require('path');

module.exports = function ({ CACHE, DATA, log }) {
  const gzFile = path.join(CACHE, 'epg.xml.gz');
  const status = {};   // tv id -> {at, ok, msg, version}

  function req(tv, method, p, body, timeout) {
    return new Promise((res, rej) => {
      const r = http.request({ host: tv.ip, port: +tv.port || 8660, path: p, method, timeout: timeout || 15000,
        headers: body ? { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length } : {} }, resp => {
        let d = ''; resp.on('data', c => { d += c; }); resp.on('end', () => resp.statusCode === 200 ? res(d) : rej(new Error(resp.statusCode === 403 ? 'Nebula says the control key is wrong' : `Nebula answered ${resp.statusCode}`)));
      });
      r.on('timeout', () => r.destroy(new Error('No answer from the TV: is Nebula open on it?')));
      r.on('error', e => rej(new Error(/ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT/.test(e.code || e.message) ? 'Couldn\u2019t reach the TV: is it on, with Nebula opened since it started?' : e.message)));
      if (body) r.end(body); else r.end();
    });
  }
  const put = (tv, f, body, done) => req(tv, 'POST', `/org/put?ck=${encodeURIComponent(tv.key)}&f=${encodeURIComponent(f)}${done ? '&done=' + (done === true ? '1' : encodeURIComponent(done)) : ''}`, body, 120000);

  /** lineup: {list, version}; makeM3U(list, epgUrl, logoBase); logoFile(hash) -> path; epgOut: guide file */
  async function send(tv, { lineup, makeM3U, logoFile, epgOut, org, lib, vl }, force) {
    const st = status[tv.id] = Object.assign(status[tv.id] || {}, { busy: true });
    try {
      const have = JSON.parse(await req(tv, 'GET', `/org/have?ck=${encodeURIComponent(tv.key)}`));
      const base = 'http://127.0.0.1:' + (+tv.port || 8660) + '/org';
      // logos the TV doesn't have yet
      const got = new Set(have.logos || []); let sent = 0;
      for (const c of lineup.list) {
        if (!c.logoH || got.has(c.logoH)) continue; got.add(c.logoH);
        const f = logoFile(c.logoH); if (!fs.existsSync(f)) continue;
        await put(tv, `logo/${c.logoH}.png`, fs.readFileSync(f)); sent++;
      }
      // the guide, if it changed since the last send
      const gm = fs.existsSync(epgOut) ? fs.statSync(epgOut).mtimeMs : 0;
      if (gm && (force || st.guideAt !== gm)) {
        if (!fs.existsSync(gzFile) || fs.statSync(gzFile).mtimeMs < gm) fs.writeFileSync(gzFile, zlib.gzipSync(fs.readFileSync(epgOut), { level: 6 }));
        await put(tv, 'epg.xml.gz', fs.readFileSync(gzFile)); st.guideAt = gm;
      }
      // which film and series categories to show (Nebula loads those straight from the provider)
      const oj = org ? Buffer.from(JSON.stringify(Object.assign({}, org, { main: tv.main === 'b' ? 'b' : 'a' }))) : null;
      if (oj && (force || st.org !== oj.toString())) { await put(tv, 'org.json', oj); st.org = oj.toString(); st.orgNew = true; }
      // films and series: posters the TV doesn't have, then the slim catalogue and the details
      if (vl) {
        const pg = new Set(have.posters || []); let np = 0;
        for (const h of vl.posterHashes()) { if (pg.has(h)) continue; await put(tv, `poster/${h}.jpg`, fs.readFileSync(vl.posterPath(h))); np++; }
        if (np) { st.posterN = np; log('posters sent', np); }
        if (vl.st.catT && fs.existsSync(vl.files.cat) && (force || st.catT !== vl.st.catT)) { await put(tv, 'vod.json.gz', fs.readFileSync(vl.files.cat)); st.catT = vl.st.catT; st.orgNew = true; }
        if (vl.st.detT && fs.existsSync(vl.files.detgz) && (force || st.detT !== vl.st.detT)) { await put(tv, 'details.json.gz', fs.readFileSync(vl.files.detgz)); st.detT = vl.st.detT; st.orgNew = true; }
      }
      // streaming originals (Netflix, Prime Video…) so Nebula doesn't look them up itself
      if (lib && lib.t && (force || st.libT !== lib.t)) { await put(tv, 'lib.json', Buffer.from(JSON.stringify(lib))); st.libT = lib.t; st.orgNew = true; }
      // the list last, which tells Nebula to load everything
      if (force || st.version !== lineup.version || sent || st.orgNew) { st.orgNew = false;
        const m3u = makeM3U(lineup.list, base + '/epg.xml.gz', base);
        await put(tv, 'playlist.m3u', Buffer.from(m3u, 'utf8'), true); st.version = lineup.version;
      }
      Object.assign(st, { at: Date.now(), ok: true, msg: `Sent ${lineup.list.length} channels${sent ? `, ${sent} logos` : ''}` });
      log('sent to', tv.name || tv.ip, st.msg);
    } catch (e) { Object.assign(st, { at: Date.now(), ok: false, msg: e.message }); log('send to', tv.ip, 'failed', e.message); }
    finally { st.busy = false; }
    return st;
  }
  let timer = null;
  function soon(tvs, ctx, ms) { clearTimeout(timer); timer = setTimeout(async () => { for (const tv of tvs || []) if (tv.on !== false) await send(tv, ctx(), false); }, ms || 5000); }
  return { send, soon, status, post: (tv, p, body, ms) => req(tv, 'POST', p + (p.includes('?') ? '&' : '?') + 'ck=' + encodeURIComponent(tv.key), body, ms || 20000),
    get: (tv, p, ms) => req(tv, 'GET', p + (p.includes('?') ? '&' : '?') + 'ck=' + encodeURIComponent(tv.key), null, ms || 10000), put };
};
