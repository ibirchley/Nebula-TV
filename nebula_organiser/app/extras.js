// Free TV guides and channel logos, fetched once here so the TVs don't have to.
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { Readable } = require('stream');
const { execFile } = require('child_process');
const sky = require('./sky'), world = require('./world');

const EPGSHARE = process.env.EPGSHARE_BASE || 'https://epgshare01.online/epgshare01/epg_ripper_';
const US_LOCAL = process.env.US_LOCAL_EPG || 'https://raw.githubusercontent.com/acidjesuz/EPGTalk/master/US_local_guide.xml.gz';
const LOGO_TREE = process.env.LOGO_TREE || 'https://api.github.com/repos/tv-logo/tv-logos/git/trees/main?recursive=1';
const LOGO_RAW = process.env.LOGO_RAW || 'https://raw.githubusercontent.com/tv-logo/tv-logos/main/';
const IO_CH = process.env.IO_CH || 'https://iptv-org.github.io/api/channels.json';
const IO_LG = process.env.IO_LG || 'https://iptv-org.github.io/api/logos.json';
// The same epgshare01 files Nebula uses for each country
const FILES = { uk: ['UK1'], us: ['US2', 'US_SPORTS1'], ca: ['CA2'], ie: ['IE1'], au: ['AU1'], nz: ['NZ1'], de: ['DE1'], fr: ['FR1'], it: ['IT1'], nl: ['NL1'], pt: ['PT1'], in: ['IN1'], za: ['ZA1'] };
const UA = { 'User-Agent': 'NebulaOrganiser/1.4 (+Home Assistant add-on)' };

module.exports = function (ctx) {
  const { CACHE, DATA, log, walkXml, attr, unesc } = ctx;
  const EXTDIR = path.join(CACHE, 'guides'), LOGODIR = path.join(DATA, 'logos');
  for (const d of [EXTDIR, LOGODIR]) fs.mkdirSync(d, { recursive: true });
  const F = { ext: path.join(CACHE, 'ext_guides.json'), lidx: path.join(CACHE, 'logo_index.json'), lmap: path.join(CACHE, 'logo_map.json') };
  const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const writeJSON = (f, v) => { fs.writeFileSync(f + '.tmp', JSON.stringify(v)); fs.renameSync(f + '.tmp', f); };
  let ext = readJSON(F.ext, { sources: {} });   // sources[id] = {url, cc, t, ids:{id:name}}
  let lidx = readJSON(F.lidx, { tl: null, io: null });
  let lmap = readJSON(F.lmap, {});              // channel key -> {url, h}
  let keyIdx = null, all = null;

  async function download(url, dest, maxMB) {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20 * 60000) });
    if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`);
    const tmp = dest + '.dl'; let bytes = 0;
    await new Promise((res, rej) => {
      const src = Readable.fromWeb(r.body); let first = true, gz = null; const out = fs.createWriteStream(tmp);
      src.on('data', ch => {
        bytes += ch.length; if (maxMB && bytes > maxMB * 1048576) { src.destroy(new Error('too big')); return; }
        if (first) { first = false; if (ch[0] === 0x1f && ch[1] === 0x8b) { gz = zlib.createGunzip(); gz.on('error', rej); gz.pipe(out); } }
        (gz || out).write(ch);
      });
      src.on('end', () => (gz || out).end()); src.on('error', rej); out.on('finish', res); out.on('error', rej);
    });
    fs.renameSync(tmp, dest);
  }
  const getJSON = async url => { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(120000) }); if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`); return r.json(); };

  // ---------- guides ----------
  const srcFile = id => path.join(EXTDIR, id.replace(/[^A-Za-z0-9_-]/g, '_') + '.xml');
  const xid = (src, id) => 'x:' + src + ':' + id;
  function invalidate() { keyIdx = null; all = null; }

  /** Download the guide files the list needs. needCC: Set of countries with channels lacking a guide. */
  async function updateGuides(cfg, needCC, wantLocal, force, setStep) {
    if (cfg.extGuide === false && !(cfg.extraGuides || []).length) return;
    const want = new Map();
    if (cfg.extGuide !== false) {
      for (const cc of needCC) for (const f of FILES[cc] || []) want.set(f, { url: EPGSHARE + f + '.xml.gz', cc });
      if (wantLocal && cfg.usLocal !== false) want.set('USLOCAL', { url: US_LOCAL, cc: 'us', local: true });
    }
    (cfg.extraGuides || []).slice(0, 6).forEach((u, i) => { if (/^https?:\/\//i.test(u)) want.set('MY' + (i + 1), { url: u, cc: '' }); });
    let changed = false;
    for (const id of Object.keys(ext.sources)) if (!want.has(id)) { delete ext.sources[id]; try { fs.unlinkSync(srcFile(id)); } catch { } changed = true; }
    for (const [id, w] of want) {
      const cur = ext.sources[id];
      if (!force && cur && cur.url === w.url && Date.now() - cur.t < 20 * 3600e3 && fs.existsSync(srcFile(id))) continue;
      try {
        setStep && setStep(`Getting extra TV guide (${id})`);
        await download(w.url, srcFile(id), 400);
        const ids = {};
        await walkXml(srcFile(id), (tag, el) => {
          if (tag !== 'channel') return;
          const cid = unesc(attr(el, 'id')); if (!cid) return;
          const dn = [...el.matchAll(/<display-name[^>]*>([^<]*)<\/display-name>/g)].map(m => unesc(m[1]).trim()).filter(Boolean);
          ids[cid] = dn.length ? dn : [cid];
        });
        ext.sources[id] = Object.assign({}, w, { t: Date.now(), ids, n: Object.keys(ids).length });
        log('extra guide', id, ext.sources[id].n, 'channels'); changed = true;
      } catch (e) { log('extra guide failed', id, e.message); if (cur) cur.err = e.message; }
    }
    if (changed) { writeJSON(F.ext, ext); invalidate(); }
  }

  // Look-ups: per source, a name key -> guide id
  const usIdKey = id => world.nkey(String(id).replace(/\.us\d*$/i, '').replace(/[._]+/g, ' ').replace(/\b(pacific|west|national feed|feed|outer market|overflow|alternate)\b/gi, ' '));
  function index() {
    if (keyIdx) return keyIdx;
    keyIdx = {};
    for (const [sid, s] of Object.entries(ext.sources)) {
      const m = new Map(), put = (k, id) => { if (k && !m.has(k)) m.set(k, id); };
      const ids = Object.keys(s.ids);
      if (s.cc === 'us') ids.sort((a, b) => (/pacific|west/i.test(a) ? 1 : 0) - (/pacific|west/i.test(b) ? 1 : 0));
      for (const id of ids) {
        if (s.local) { for (const t of id.toUpperCase().split(/[^A-Z0-9]+/)) if (/^[KW][A-Z]{2,3}$/.test(t)) put('cs:' + t, id); for (const n of s.ids[id]) { const x = n.toUpperCase().match(/^([KW][A-Z]{2,3})(DT|TV|HD)?\d*/); if (x) put('cs:' + x[1], id); } continue; }
        if (s.cc === 'us') put(usIdKey(id), id);
        for (const n of s.ids[id]) { put(world.nkey(n), id); put(sky.key(n), id); }
        put(world.nkey(id.replace(/\.[a-z]{2,3}\d*$/i, '').replace(/[._]+/g, ' ')), id);
      }
      keyIdx[sid] = m;
    }
    return keyIdx;
  }
  /** A guide id from the extra sources for a channel, or '' */
  function match(c) {
    const I = index(), cc = c.country || 'uk';
    const keys = [...new Set([world.nkey(c.name), world.nkey(c.rawName), c.skyName ? sky.key(c.skyName) : '', sky.key(c.rawName)].filter(k => k && k.length > 1))];
    const order = Object.entries(ext.sources).filter(([, s]) => !s.local && (s.cc === cc || !s.cc)).sort((a, b) => (a[1].cc ? 0 : 1) - (b[1].cc ? 0 : 1));
    for (const [sid] of order) { const m = I[sid]; if (!m) continue; for (const k of keys) { const id = m.get(k); if (id) return xid(sid, id); } }
    if (cc === 'us') {
      const cs = (String(c.rawName || '').toUpperCase().match(/\b([KW][A-Z]{2,3})\b/) || [])[1];
      if (cs) for (const [sid, s] of Object.entries(ext.sources)) if (s.local && I[sid] && I[sid].get('cs:' + cs)) return xid(sid, I[sid].get('cs:' + cs));
    }
    return '';
  }
  /** Every extra guide channel as {id: {name, cc}} for search and checks */
  function channels() {
    if (all) return all;
    all = {};
    for (const [sid, s] of Object.entries(ext.sources)) for (const [id, names] of Object.entries(s.ids)) all[xid(sid, id)] = { name: names[0] + (s.local ? '' : ''), cc: s.cc, src: sid };
    return all;
  }
  /** Stream the programmes for the wanted extra ids into the guide file */
  async function writeProgrammes(want, out, keep) {
    const bySrc = new Map();
    for (const id of want.keys()) { const m = id.match(/^x:([^:]+):(.*)$/); if (!m) continue; (bySrc.get(m[1]) || bySrc.set(m[1], new Set()).get(m[1])).add(m[2]); }
    let n = 0;
    for (const [sid, ids] of bySrc) {
      await walkXml(srcFile(sid), (tag, el) => {
        if (tag !== 'programme') return;
        const ch = unesc(attr(el, 'channel')); if (!ids.has(ch) || !keep(el)) return;
        out.write(el.replace(/\schannel="[^"]*"/, ` channel="${xml(xid(sid, ch))}"`) + '\n'); n++;
      });
    }
    return n;
  }
  const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function guideStatus() { return Object.entries(ext.sources).map(([id, s]) => ({ id, cc: s.cc, channels: s.n || 0, updated: s.t, error: s.err || '', url: id.startsWith('MY') ? s.url : '' })); }

  // ---------- logos ----------
  const lkey = s => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/\+/g, 'plus').replace(/[^a-z0-9]/g, '');
  async function updateLogoIndex(cfg, force, setStep) {
    if (cfg.logos === false) return;
    if (force || !lidx.tl || Date.now() - lidx.tl.t > 7 * 86400e3) {
      try {
        setStep && setStep('Updating the logo list');
        const j = await getJSON(LOGO_TREE); const idx = {}; let n = 0;
        for (const e of j.tree || []) {
          const m = String(e.path).match(/^countries\/(?:[^/]+\/)*([a-z0-9-]+)\.png$/i); if (!m) continue;
          const cm = m[1].toLowerCase().match(/^(.*?)(-hz)?-([a-z]{2,3})$/); if (!cm) continue;
          const k = lkey(cm[1]); if (!k) continue; (idx[k] = idx[k] || []).push([cm[3], cm[2] ? 1 : 0, e.path]); n++;
        }
        if (n) { lidx.tl = { t: Date.now(), idx, n }; log('logo list', n); }
      } catch (e) { log('logo list failed', e.message); }
    }
    if (cfg.logoExtra !== false && (force || !lidx.io || Date.now() - lidx.io.t > 14 * 86400e3)) {
      try {
        setStep && setStep('Updating the extra logo list');
        const lg = await getJSON(IO_LG), best = {};
        for (const l of lg) { if (l.feed || !l.url) continue; const sc = (l.in_use !== false ? 1000 : 0) + Math.min(+l.width || 0, 1200) - (/svg/i.test(l.format || '') ? 300 : 0); if (!best[l.channel] || best[l.channel][0] < sc) best[l.channel] = [sc, l.url]; }
        const chs = await getJSON(IO_CH), idx = {}, ids = {}; let n = 0;
        for (const c of chs) { const b = best[c.id]; if (!b || c.closed) continue; ids[c.id.toLowerCase()] = b[1]; n++; for (const nm of [c.name, ...(c.alt_names || [])]) { const k = lkey(nm); if (k) (idx[k] = idx[k] || []).push([String(c.country || '').toLowerCase(), b[1]]); } }
        if (n) { lidx.io = { t: Date.now(), idx, ids, n }; log('extra logo list', n); }
      } catch (e) { log('extra logo list failed', e.message); }
    }
    writeJSON(F.lidx, lidx);
  }
  // Same order of preference as Nebula: tv-logos for the right country, then iptv-org
  function pick(c) {
    const cc = c.country === 'us' ? 'us' : (c.country && c.country !== 'uk' ? c.country : 'uk'), iso = cc === 'uk' ? 'gb' : cc;
    const D = world.dtv();
    const base = [c.skyName, world.clean(c.rawName), c.name, c.dtv ? D.names.get(c.dtv) : ''].filter(Boolean);
    const names = [...new Set(base.flatMap(n => [n, n.replace(/\s+(uk|us|usa|gb|ie|ca|au|en|eng)$/i, ''), n.replace(/\s+(east|west|europe|international|intl)$/i, ''), n.replace(/^\s*(?:u\s*&\s*|uktv\s+)/i, '')]))];
    const TL = lidx.tl && lidx.tl.idx, IO = lidx.io;
    const PL1 = /\s*(?:\+\s?1|plus\s?1)(?:\s*(?:hd|fhd|sd|uhd|4k))?\s*$/i;
    if (TL) for (const n of names) { if (!PL1.test(n)) continue; const L = TL[lkey(n.replace(PL1, '')) + 'plus']; const p = L && L.filter(x => x[0] === cc).sort((a, b) => a[1] - b[1])[0]; if (p) return LOGO_RAW + p[2]; }
    if (IO && c.tvgId && IO.ids[c.tvgId.toLowerCase()]) return IO.ids[c.tvgId.toLowerCase()];
    if (TL) for (const n of names) { const k = lkey(n); const L = TL[k] || TL[k.replace(/(hd|fhd|uhd)$/, '')]; const p = L && L.filter(x => x[0] === cc).sort((a, b) => a[1] - b[1])[0]; if (p) return LOGO_RAW + p[2]; }
    if (IO) for (const n of names) { const L = IO.idx[lkey(n)]; const p = L && L.find(x => x[0] === iso); if (p) return p[1]; }
    if (cc === 'us') {
      const GEN = /^(news|sports?|movies?|kids|music|local|live|tv|channel|entertainment|other)$/;
      if (TL) for (const n of names) { const k = lkey(n); if (k.length < 3 || GEN.test(k)) continue; const L = TL[k]; if (L) { const p = L.find(x => x[0] === 'ca') || L.find(x => x[0] === 'int') || L[0]; return LOGO_RAW + p[2]; } }
    }
    return '';
  }
  let vips = null;
  const hasVips = () => vips !== null ? Promise.resolve(vips) : new Promise(r => execFile('vipsthumbnail', ['--version'], e => r(vips = !e)));
  const shrink = (inp, outp) => new Promise(r => execFile('vipsthumbnail', [inp, '-s', '320x180', '-o', outp + '[strip]'], { timeout: 20000 }, e => r(!e)));
  const kind = b => b[0] === 0x89 && b[1] === 0x50 ? 'png' : b[0] === 0xff && b[1] === 0xd8 ? 'jpg' : b.slice(0, 4).toString() === 'RIFF' ? 'webp' : b.slice(0, 3).toString() === 'GIF' ? 'gif' : /<svg|<\?xml/i.test(b.slice(0, 200).toString()) ? 'svg' : '';
  const logoPath = h => path.join(LOGODIR, h);
  /** Fetch and shrink the logo for every channel in the list (only ones not done yet) */
  async function cacheLogos(list, cfg, setStep) {
    if (cfg.logos === false) return 0;
    const jobs = [];
    for (const c of list) {
      const url = (c.logoPick) || pick(c) || c.logo; if (!url || !/^https?:\/\//i.test(url)) { delete lmap[c.key]; continue; }
      const h = crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);
      if (lmap[c.key] && lmap[c.key].h === h && fs.existsSync(logoPath(h))) continue;
      if (fs.existsSync(logoPath(h))) { lmap[c.key] = { url, h, found: url !== c.logo }; continue; }
      jobs.push({ c, url, h });
    }
    if (!jobs.length) { writeJSON(F.lmap, lmap); return 0; }
    setStep && setStep(`Getting ${jobs.length} channel logos`);
    const useVips = await hasVips(); let done = 0;
    const work = async () => {
      for (let j; (j = jobs.shift());) {
        try {
          const r = await fetch(j.url, { headers: UA, signal: AbortSignal.timeout(15000) });
          if (!r.ok) throw new Error(r.status);
          const b = Buffer.from(await r.arrayBuffer()); if (b.length > 3 * 1048576) throw new Error('too big');
          const k = kind(b); if (!k) throw new Error('not a picture');
          const tmp = logoPath(j.h) + '.in.' + k; fs.writeFileSync(tmp, b);
          let ok = false;
          if (useVips && k !== 'svg' && b.length > 30000) ok = await shrink(tmp, logoPath(j.h) + '.png').then(x => x && (fs.renameSync(logoPath(j.h) + '.png', logoPath(j.h)), true));
          if (!ok) fs.renameSync(tmp, logoPath(j.h)); else try { fs.unlinkSync(tmp); } catch { }
          lmap[j.c.key] = { url: j.url, h: j.h, found: j.url !== j.c.logo }; done++;
        } catch (e) { if (j.url !== j.c.logo && j.c.logo) jobs.push({ c: j.c, url: j.c.logo, h: crypto.createHash('sha1').update(j.c.logo).digest('hex').slice(0, 16) }); }
      }
    };
    await Promise.all(Array.from({ length: 6 }, work));
    writeJSON(F.lmap, lmap); log('logos saved', done);
    return done;
  }
  function logoFor(key) { const m = lmap[key]; return m && fs.existsSync(logoPath(m.h)) ? m.h : ''; }
  function serveLogo(h, res) {
    if (!/^[0-9a-f]{16}$/.test(h) || !fs.existsSync(logoPath(h))) { res.writeHead(404); return res.end(); }
    const fd = fs.openSync(logoPath(h), 'r'), b = Buffer.alloc(200); fs.readSync(fd, b, 0, 200, 0); fs.closeSync(fd);
    const k = kind(b);
    res.writeHead(200, { 'Content-Type': { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' }[k] || 'application/octet-stream', 'Cache-Control': 'public, max-age=604800, immutable', 'Access-Control-Allow-Origin': '*' });
    fs.createReadStream(logoPath(h)).pipe(res);
  }
  function logoStatus(list) { let found = 0, prov = 0, none = 0; for (const c of list || []) { const m = lmap[c.key]; if (m && fs.existsSync(logoPath(m.h))) (m.found ? found++ : prov++); else none++; } return { found, provider: prov, none, tl: lidx.tl ? lidx.tl.n : 0, io: lidx.io ? lidx.io.n : 0, updated: lidx.tl ? lidx.tl.t : 0 }; }
  function candidates(c) {   // a few logos to choose from in the editor
    const out = new Set(); const p = pick(c); if (p) out.add(p);
    const TL = lidx.tl && lidx.tl.idx;
    if (TL) for (const n of [c.skyName, world.clean(c.rawName), c.name].filter(Boolean)) { const L = TL[lkey(n)]; if (L) for (const x of L.slice(0, 6)) out.add(LOGO_RAW + x[2]); }
    if (lidx.io) for (const n of [world.clean(c.rawName), c.name]) { const L = lidx.io.idx[lkey(n)]; if (L) for (const x of L.slice(0, 4)) out.add(x[1]); }
    if (c.logo) out.add(c.logo);
    return [...out].slice(0, 12);
  }

  return { updateGuides, match, channels, writeProgrammes, guideStatus, invalidate, updateLogoIndex, cacheLogos, logoFor, serveLogo, logoStatus, candidates, FILES };
};
