// Films and series prepared on Home Assistant: a slim catalogue of the categories you show, small posters,
// the sorting keys Nebula's library uses, and details (plot, cast, episodes) fetched slowly overnight.
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { execFile } = require('child_process');

// ---- Nebula's own title rules, so the keys match exactly ----
const COUNTRY = new Set('UK US IE CA AU NZ FR DE ES IT PT NL BE CH AT PL RO GR TR SE NO DK FI HU CZ BG AL EXYU RU UA IN PK BD AR AFR BR MX LAT CAR PH CN JP KR IL IR KU SO VN TH MY'.split(' '));
const CC_ALIAS = { GB: 'UK', ENG: 'UK', USA: 'US', IRE: 'IE', CAN: 'CA', AUS: 'AU', GER: 'DE', FRA: 'FR', ESP: 'ES', ITA: 'IT', POR: 'PT', NED: 'NL', POL: 'PL', TUR: 'TR', ARA: 'AR', IND: 'IN', PAK: 'PK', BRA: 'BR', MEX: 'MX', SWE: 'SE', NOR: 'NO', DEN: 'DK', FIN: 'FI', ROM: 'RO', GRE: 'GR', ALB: 'AL', BUL: 'BG', HUN: 'HU', RUS: 'RU', UKR: 'UA', PHI: 'PH', CHN: 'CN', KOR: 'KR', ISR: 'IL', VIE: 'VN', THA: 'TH', AF: 'AFR', YU: 'EXYU' };
const CC_PREFIX = /^\s*(?:[\[(|]\s*)?([A-Za-z]{2,4})\s*(?:[\])|:]|\s[|\-–]\s|\s\||-(?=\s))\s*/;
const ccOf = code => { const c = String(code || '').toUpperCase(); const k = CC_ALIAS[c] || c; return COUNTRY.has(k) ? k : ''; };
const REL_TAIL = /[\s._\-\[(]+(?:2160p|1080p|720p|576p|480p|4k|uhd|blu-?ray|brrip|bdrip|bdremux|remux|web-?dl|web-?rip|hdrip|dvdrip|dvdscr|hdtv|hdcam|camrip|x26[45]|h\.?26[45]|hevc|avc|10bit|hdr10\+?|dolby vision|atmos|aac|ac3|dts|ddp?5\.?1|yify|yts|rarbg|proper|repack)\b.*$/i;
function relClean(n) { let t = String(n || ''); if (!/\s/.test(t) && /[._]/.test(t)) t = t.replace(/[._]+/g, ' '); const c = t.replace(REL_TAIL, ''); if (c.trim().length >= 2) t = c; return t.replace(/_/g, ' ').replace(/\s{2,}/g, ' ').trim(); }
function metaQuery(name) {
  let t = relClean(String(name || '')); const m = t.match(CC_PREFIX); if (m && ccOf(m[1])) t = t.slice(m[0].length);
  let year = ''; const y = t.match(/[\(\[]?\b(19[2-9]\d|20[0-4]\d)\b[\)\]]?/); if (y) { year = y[1]; t = t.replace(y[0], ' '); }
  t = t.replace(/[\[\(][^\]\)]*[\]\)]/g, ' ').replace(/\b(4k|uhd|fhd|hd|sd|1080p|720p|2160p|hevc|x26[45]|multi[- ]?subs?|dual audio|subbed|dubbed|extended|remastered|unrated|director'?s cut)\b/ig, ' ').replace(/\bS\d{1,2}(E\d{1,3})?\b.*$/i, '').replace(/[._]/g, ' ').replace(/[\s\-|:]+$/, '').replace(/\s{2,}/g, ' ').trim();
  return { q: t, year };
}
const normT = t => String(t || '').toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const libKeyRaw = (name, yr) => normT(name).replace(/^the /, '') + '|' + (yr || '');
const libKey = name => { const m = metaQuery(String(name || '').replace(/^\s*[\[(|]?\s*[A-Z0-9]{2,4}\s*(?:[\])|:]+|\s[-–]\s)\s*/, '')); return libKeyRaw(m.q, m.year); };

module.exports = function ({ CACHE, DATA, log }) {
  const PDIR = path.join(DATA, 'posters'); fs.mkdirSync(PDIR, { recursive: true });
  const F = { raw: path.join(CACHE, 'vod_raw.json'), cat: path.join(CACHE, 'vod.json.gz'), det: path.join(CACHE, 'details.json'), detgz: path.join(CACHE, 'details.json.gz'), pmap: path.join(CACHE, 'poster_map.json') };
  const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  let raw = rj(F.raw, null), det = rj(F.det, { movie: {}, series: {}, t: {} }), pmap = rj(F.pmap, {});
  const st = { catT: 0, detT: 0, posters: 0, details: 0, running: false, msg: '' };
  try { st.catT = fs.statSync(F.cat).mtimeMs; } catch { }
  try { st.detT = fs.statSync(F.detgz).mtimeMs; } catch { }

  function setRaw(r) { raw = r; fs.writeFileSync(F.raw, JSON.stringify(r)); }

  // the titles people see most: recently added, streaming originals, best rated
  function priority(kind, list, lib, n) {
    const W = lib && lib[kind === 'movie' ? 'movie' : 'series'];
    const score = x => (+x.added || +x.last_modified || 0) / 1e6 + (x._sv && x._sv.length ? 5000 : 0) + (+x.rating || +x.rating_5based * 2 || 0) * 50;
    return list.slice().sort((a, b) => score(b) - score(a)).slice(0, n);
  }
  function tag(kind, x, lib) {   // the keys Nebula's library works out for each title
    const mk = libKey(x.name); x._mk = mk;
    const W = lib && lib[kind === 'movie' ? 'movie' : 'series'];
    if (W) { const i = mk.lastIndexOf('|'), y = +mk.slice(i + 1) || 0, a = W[mk.slice(0, i)]; if (a) { const sv = [...new Set(a.filter(([, yr]) => !y || !yr || Math.abs(y - yr) <= 1).map(z => z[0]))]; if (sv.length) x._sv = sv; } }
    const d = det[kind][kind === 'movie' ? x.stream_id : x.series_id]; const g = d && d.info && d.info.genre; if (g) x._genre = String(g).slice(0, 80);
  }

  /** shown: Set of "movie|Category" / "series|Category"; returns true if the catalogue changed */
  function build(shown, lib) {
    if (!raw) return false;
    const keepCat = (kind, list) => list.filter(c => shown.has(kind + '|' + String(c.category_name || '').trim()));
    const vc = keepCat('movie', raw.vc || []), sc = keepCat('series', raw.sc || []);
    const vIds = new Set(vc.map(c => String(c.category_id))), sIds = new Set(sc.map(c => String(c.category_id)));
    const vod = (raw.vs || []).filter(x => vIds.has(String(x.category_id))).map(x => {
      const o = { stream_id: x.stream_id, name: x.name, stream_icon: x.stream_icon || '', category_id: x.category_id, container_extension: x.container_extension || 'mp4', rating: x.rating || '', added: x.added || 0 };
      tag('movie', o, lib); const h = pmap['m' + x.stream_id]; if (h && fs.existsSync(path.join(PDIR, h))) o.stream_icon = 'orgp:' + h; return o; });
    const series = (raw.ss || []).filter(x => sIds.has(String(x.category_id))).map(x => {
      const o = { series_id: x.series_id, name: x.name, cover: x.cover || '', category_id: x.category_id, plot: String(x.plot || '').slice(0, 300), rating: x.rating || '', releaseDate: x.releaseDate || x.release_date || '', last_modified: x.last_modified || 0 };
      tag('series', o, lib); const h = pmap['s' + x.series_id]; if (h && fs.existsSync(path.join(PDIR, h))) o.cover = 'orgp:' + h; return o; });
    const out = JSON.stringify({ v: 1, auth: raw.auth || null, cats: { vod: vc.map(c => ({ category_id: c.category_id, category_name: c.category_name })), series: sc.map(c => ({ category_id: c.category_id, category_name: c.category_name })) }, vod, series });
    const h = crypto.createHash('sha1').update(out).digest('hex');
    if (h === st.catHash && fs.existsSync(F.cat)) return false;
    fs.writeFileSync(F.cat + '.tmp', zlib.gzipSync(out, { level: 7 })); fs.renameSync(F.cat + '.tmp', F.cat);
    st.catHash = h; st.catT = Date.now(); st.counts = { films: vod.length, series: series.length };
    log('catalogue', vod.length, 'films', series.length, 'series', Math.round(fs.statSync(F.cat).size / 1024) + ' KB');
    return true;
  }

  // ---- posters ----
  let vips = null;
  const hasVips = () => vips !== null ? Promise.resolve(vips) : new Promise(r => execFile('vipsthumbnail', ['--version'], e => r(vips = !e)));
  const shrink = (i, o) => new Promise(r => execFile('vipsthumbnail', [i, '-s', '240x360', '-o', o + '[Q=78,strip]'], { timeout: 20000 }, e => r(!e)));
  async function posters(shown, lib, max, setStep) {
    if (!raw) return 0;
    const V = await hasVips(); if (!V) max = Math.min(max, 800);   // without shrinking, keep the number down
    const vIds = new Set((raw.vc || []).filter(c => shown.has('movie|' + String(c.category_name || '').trim())).map(c => String(c.category_id)));
    const sIds = new Set((raw.sc || []).filter(c => shown.has('series|' + String(c.category_name || '').trim())).map(c => String(c.category_id)));
    const vs = (raw.vs || []).filter(x => vIds.has(String(x.category_id)) && x.stream_icon).map(x => Object.assign({ _k: 'm' + x.stream_id, _u: x.stream_icon }, x));
    const ss = (raw.ss || []).filter(x => sIds.has(String(x.category_id)) && x.cover).map(x => Object.assign({ _k: 's' + x.series_id, _u: x.cover }, x));
    for (const x of vs) tag('movie', x, lib); for (const x of ss) tag('series', x, lib);
    const want = [...priority('movie', vs, lib, Math.round(max * 0.65)), ...priority('series', ss, lib, Math.round(max * 0.35))];
    const jobs = want.filter(x => { const h = crypto.createHash('sha1').update(x._u).digest('hex').slice(0, 16); x._h = h; if (fs.existsSync(path.join(PDIR, h))) { pmap[x._k] = h; return false; } return /^https?:\/\//i.test(x._u); });
    let done = 0; const total = jobs.length;
    const work = async () => { for (let j; (j = jobs.shift());) {
      try {
        const r = await fetch(j._u, { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw 0;
        const b = Buffer.from(await r.arrayBuffer()); if (b.length < 500 || b.length > 4 * 1048576) throw 0;
        const out = path.join(PDIR, j._h), tmp = out + '.in';
        fs.writeFileSync(tmp, b);
        if (V && await shrink(tmp, out + '.jpg')) { fs.renameSync(out + '.jpg', out); fs.unlinkSync(tmp); } else fs.renameSync(tmp, out);
        pmap[j._k] = j._h; done++;
        if (setStep && done % 50 === 0) setStep(`Getting posters (${done} of ${total})`);
      } catch { }
    } };
    await Promise.all(Array.from({ length: 4 }, work));
    // drop posters no longer wanted
    const keep = new Set(Object.values(pmap)); for (const f of fs.readdirSync(PDIR)) if (!keep.has(f) && !f.includes('.')) try { fs.unlinkSync(path.join(PDIR, f)); } catch { }
    fs.writeFileSync(F.pmap, JSON.stringify(pmap)); st.posters = Object.keys(pmap).length;
    if (done) log('posters saved', done);
    return done;
  }
  const posterPath = h => path.join(PDIR, h);
  const posterHashes = () => [...new Set(Object.values(pmap))].filter(h => fs.existsSync(path.join(PDIR, h)));

  // ---- details, a few at a time so the provider isn't hammered ----
  const trimInfo = i => { if (!i) return {}; const o = {}; for (const k of ['name', 'plot', 'description', 'cast', 'director', 'genre', 'releasedate', 'release_date', 'releaseDate', 'duration', 'duration_secs', 'rating', 'tmdb_id', 'imdb_id', 'youtube_trailer', 'mpaa_rating', 'age', 'country', 'cover', 'cover_big', 'movie_image', 'episode_run_time']) if (i[k] !== undefined && i[k] !== '') o[k] = typeof i[k] === 'string' ? i[k].slice(0, 1200) : i[k]; const b = i.backdrop_path; if (b) o.backdrop_path = Array.isArray(b) ? b.slice(0, 1) : b; return o; };
  async function details(shown, lib, getJSON, opts, setStep) {
    if (!raw || st.running) return 0;
    st.running = true; let n = 0;
    try {
      const vIds = new Set((raw.vc || []).filter(c => shown.has('movie|' + String(c.category_name || '').trim())).map(c => String(c.category_id)));
      const sIds = new Set((raw.sc || []).filter(c => shown.has('series|' + String(c.category_name || '').trim())).map(c => String(c.category_id)));
      const vs = (raw.vs || []).filter(x => vIds.has(String(x.category_id))), ss = (raw.ss || []).filter(x => sIds.has(String(x.category_id)));
      for (const x of vs) tag('movie', x, lib); for (const x of ss) tag('series', x, lib);
      const old = t => !t || Date.now() - t > 14 * 86400e3;
      const mv = priority('movie', vs, lib, opts.films).filter(x => old(det.t['m' + x.stream_id])).slice(0, opts.perRun);
      const se = priority('series', ss, lib, opts.series).filter(x => old(det.t['s' + x.series_id])).slice(0, Math.round(opts.perRun / 2));
      const total = mv.length + se.length;
      for (const x of mv) {
        if (opts.stop && opts.stop()) break;
        try { const j = await getJSON('get_vod_info', '&vod_id=' + x.stream_id); if (j && (j.info || j.movie_data)) { det.movie[x.stream_id] = { info: trimInfo(j.info), movie_data: j.movie_data ? { stream_id: j.movie_data.stream_id, container_extension: j.movie_data.container_extension } : undefined }; det.t['m' + x.stream_id] = Date.now(); n++; } } catch { }
        if (setStep && n % 25 === 0) setStep(`Getting film and series details (${n} of ${total})`);
        await new Promise(r => setTimeout(r, opts.gap || 700));
      }
      for (const x of se) {
        if (opts.stop && opts.stop()) break;
        try { const j = await getJSON('get_series_info', '&series_id=' + x.series_id);
          if (j && (j.info || j.episodes)) {
            const eps = {}; for (const [sn, list] of Object.entries(j.episodes || {})) eps[sn] = (list || []).map(e => ({ id: e.id, episode_num: e.episode_num, title: String(e.title || '').slice(0, 160), container_extension: e.container_extension, season: e.season, info: e.info ? { duration: e.info.duration, duration_secs: e.info.duration_secs, plot: String(e.info.plot || '').slice(0, 400), movie_image: e.info.movie_image, releasedate: e.info.releasedate || e.info.air_date } : undefined }));
            det.series[x.series_id] = { info: trimInfo(j.info), episodes: eps, seasons: (j.seasons || []).map(s => ({ season_number: s.season_number, name: s.name, cover: s.cover })) };
            det.t['s' + x.series_id] = Date.now(); n++; } } catch { }
        if (setStep && n % 25 === 0) setStep(`Getting film and series details (${n} of ${total})`);
        await new Promise(r => setTimeout(r, opts.gap || 700));
      }
      if (n) {
        fs.writeFileSync(F.det, JSON.stringify(det));
        fs.writeFileSync(F.detgz + '.tmp', zlib.gzipSync(JSON.stringify({ v: 1, movie: det.movie, series: det.series }), { level: 7 })); fs.renameSync(F.detgz + '.tmp', F.detgz);
        st.detT = Date.now(); log('details saved', n, Math.round(fs.statSync(F.detgz).size / 1024) + ' KB');
      }
      st.details = Object.keys(det.movie).length + Object.keys(det.series).length;
    } finally { st.running = false; }
    return n;
  }
  st.posters = Object.keys(pmap).length; st.details = Object.keys(det.movie).length + Object.keys(det.series).length;
  return { setRaw, build, posters, details, posterPath, posterHashes, st, files: F, hasRaw: () => !!raw };
};
