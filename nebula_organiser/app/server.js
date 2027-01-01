// Nebula Organiser: keeps your Sky-style channel list and tidy TV guide, and serves them to every Nebula TV.
// No extra packages: plain Node (18+).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const { Readable } = require('stream');
const sky = require('./sky');
const world = require('./world');

const DATA = process.env.DATA_DIR || '/data';
const PORT = +process.env.PORT || 8799;
const CACHE = path.join(DATA, 'cache');
fs.mkdirSync(CACHE, { recursive: true });

const F = {
  cfg: path.join(DATA, 'organiser.json'),
  edits: path.join(DATA, 'edits.json'),
  groups: path.join(DATA, 'groups.json'),
  items: path.join(CACHE, 'channels.json'),
  guide: path.join(CACHE, 'guide_channels.json'),
  epgRaw: path.join(CACHE, 'epg_raw.xml'),
  epgOut: path.join(CACHE, 'epg.xml'),
  lineup: path.join(CACHE, 'lineup.json'),
};
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJSON = (f, v) => { fs.writeFileSync(f + '.tmp', JSON.stringify(v)); fs.renameSync(f + '.tmp', f); };

let cfg = Object.assign({ server: '', user: '', pass: '', region: 'wm', quality: 'hd', ext: 'ts', refreshHours: 12, token: '', lastRefresh: 0 }, readJSON(F.cfg, {}));
if (!cfg.token) { cfg.token = crypto.randomBytes(9).toString('base64url'); writeJSON(F.cfg, cfg); }
let edits = readJSON(F.edits, {});
let groups = Object.assign({ order: [], renames: {}, custom: [] }, readJSON(F.groups, {}));
const saveGroups = () => writeJSON(F.groups, groups);
let items = readJSON(F.items, []);
let guide = readJSON(F.guide, {});            // id -> {name, icon}
let state = { busy: false, step: '', error: '', built: null };
let lineup = readJSON(F.lineup, null);        // {list:[...], spare:[...], builtAt, version}

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 11) Nebula-Organiser/1.0' };
const base = () => cfg.server.replace(/\/+$/, '');

// ---------- provider ----------
async function getJSON(action) {
  const u = `${base()}/player_api.php?username=${encodeURIComponent(cfg.user)}&password=${encodeURIComponent(cfg.pass)}&action=${action}`;
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`The provider answered ${r.status} for ${action}`);
  return r.json();
}

async function fetchChannels() {
  state.step = 'Getting the channel list';
  const cats = await getJSON('get_live_categories');
  const catName = new Map((Array.isArray(cats) ? cats : []).map(c => [String(c.category_id), c.category_name]));
  const streams = await getJSON('get_live_streams');
  if (!Array.isArray(streams)) throw new Error('The provider did not send a channel list (check the login)');
  items = streams.map(s => ({
    key: String(s.stream_id),
    name: String(s.name || '').trim(),
    tvgId: String(s.epg_channel_id || '').trim(),
    logo: s.stream_icon || '',
    group: catName.get(String(s.category_id)) || '',
  })).filter(c => c.name);
  writeJSON(F.items, items);
  log('channels', items.length);
}

async function fetchGuide() {
  state.step = 'Downloading the TV guide';
  const u = `${base()}/xmltv.php?username=${encodeURIComponent(cfg.user)}&password=${encodeURIComponent(cfg.pass)}`;
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(15 * 60000) });
  if (!r.ok) throw new Error(`The provider answered ${r.status} for the TV guide`);
  const tmp = F.epgRaw + '.dl';
  await new Promise((res, rej) => {
    const src = Readable.fromWeb(r.body);
    let first = true, out = fs.createWriteStream(tmp), gz = null;
    src.on('data', chunk => {
      if (first) { first = false; if (chunk[0] === 0x1f && chunk[1] === 0x8b) { gz = zlib.createGunzip(); gz.pipe(out); } }
      (gz || out).write(chunk);
    });
    src.on('end', () => { (gz || out).end(); });
    src.on('error', rej);
    out.on('finish', res);
    out.on('error', rej);
  });
  fs.renameSync(tmp, F.epgRaw);
}

// Walk an XMLTV file element by element without loading it all.
function walkXml(file, onEl) {
  return new Promise((res, rej) => {
    if (!fs.existsSync(file)) return res();
    const dec = new StringDecoder('utf8');
    let buf = '';
    const rs = fs.createReadStream(file, { highWaterMark: 1 << 20 });
    const pump = () => {
      for (;;) {
        const ic = buf.indexOf('<channel '), ip = buf.indexOf('<programme ');
        let i = -1, tag = '';
        if (ic >= 0 && (ip < 0 || ic < ip)) { i = ic; tag = 'channel'; } else if (ip >= 0) { i = ip; tag = 'programme'; }
        if (i < 0) { buf = buf.slice(Math.max(0, buf.length - 20)); return; }
        const endTag = `</${tag}>`;
        let j = buf.indexOf(endTag, i);
        let end;
        if (j >= 0) end = j + endTag.length;
        else {
          const sc = buf.indexOf('/>', i), gt = buf.indexOf('>', i);   // self-closing element
          if (sc >= 0 && sc + 1 === gt) end = sc + 2; else { buf = buf.slice(i); return; }
        }
        onEl(tag, buf.slice(i, end));
        buf = buf.slice(end);
      }
    };
    rs.on('data', d => { buf += dec.write(d); pump(); });
    rs.on('end', () => { buf += dec.end(); pump(); res(); });
    rs.on('error', rej);
  });
}
const attr = (s, a) => { const m = s.match(new RegExp(`\\s${a}="([^"]*)"`)); return m ? m[1] : ''; };
const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
const xesc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function readGuideChannels() {
  state.step = 'Reading the TV guide';
  const g = {};
  await walkXml(F.epgRaw, (tag, el) => {
    if (tag !== 'channel') return;
    const id = unesc(attr(el, 'id'));
    if (!id) return;
    const dn = el.match(/<display-name[^>]*>([^<]*)<\/display-name>/);
    const ic = el.match(/<icon[^>]*src="([^"]*)"/);
    g[id] = { name: dn ? unesc(dn[1]).trim() : id, icon: ic ? unesc(ic[1]) : '' };
  });
  guide = g;
  writeJSON(F.guide, guide);
  log('guide channels', Object.keys(guide).length);
}

// ---------- building the list ----------
function guideKeyIndex() {
  const m = new Map();
  for (const [id, v] of Object.entries(guide)) {
    for (const k of [sky.key(v.name), sky.key(id.replace(/\.[a-z]{2,3}$/i, ''), true)]) if (k && !m.has(k)) m.set(k, id);
  }
  return m;
}

function buildLineup() {
  const guideIds = new Set(Object.keys(guide));
  // UK (and unknown) channels go on the Sky list; other countries get their own blocks
  const home = [], away = [];
  for (const c of items) {
    c._cc = world.country(c);
    const e = edits[c.key] || {};
    (c._cc && c._cc !== 'uk' && !e.num && !e.hidden ? away : home).push(c);
  }
  const s1 = sky.build(home, cfg, edits, guideIds);
  const used = new Set(s1.lineup.map(c => c.num));
  const s2 = world.build(away, cfg, edits, guideIds, used);
  const D = world.dtv();
  for (const c of s1.lineup) {          // a USA channel you numbered yourself keeps a tidy name
    c.country = c._cc && c._cc !== 'uk' ? c._cc : 'uk';
    if (c.manual && c.country === 'us' && c.num >= 1000 && c.num < 2000 && D.names.has(c.num - 1000) && !(edits[c.key] || {}).name) { c.name = D.names.get(c.num - 1000); if (!(edits[c.key] || {}).group) c.group = 'USA'; }
  }
  const all = s1.lineup.concat(s2.lineup).sort((a, b) => a.num - b.num);
  for (const c of all) { const g = groups.renames[c.group]; if (g) c.group = g; }
  const taken = new Set(all.map(c => c.key));
  const r = { lineup: all, spare: items.filter(c => !taken.has(c.key)), alts: new Map([...s1.alts, ...s2.alts]) };
  const gk = guideKeyIndex();
  for (const c of r.lineup) {
    const e = edits[c.key] || {};
    c.guideAuto = false;
    if (e.epg !== undefined && e.epg !== '') c.epg = e.epg;
    else if (c.tvgId && guideIds.has(c.tvgId)) c.epg = c.tvgId;
    else {
      const k = [sky.key(c.skyName), sky.key(c.rawName), sky.key(c.name), world.nkey(c.rawName)].find(x => x && gk.has(x));
      c.epg = k ? gk.get(k) : '';
      c.guideAuto = !!k;
    }
    c.guideOk = !!(c.epg && guideIds.has(c.epg));
  }
  // Playlist order: your group order first, then by number inside each group
  const gi = g => { const i = groups.order.indexOf(g); return i < 0 ? 1e6 : i; };
  r.lineup.sort((a, b) => gi(a.group) - gi(b.group) || a.num - b.num);
  const m3u = makeM3U(r.lineup);
  lineup = {
    list: r.lineup,
    spare: r.spare.map(c => ({ key: c.key, name: c.name, group: c.group, logo: c.logo, country: c._cc || 'uk', hidden: !!(edits[c.key] || {}).hidden })),
    alts: Object.fromEntries([...r.alts].filter(([, v]) => v.length > 1)),
    builtAt: Date.now(),
    version: crypto.createHash('sha1').update(m3u).digest('hex').slice(0, 12),
  };
  writeJSON(F.lineup, lineup);
  fs.writeFileSync(path.join(CACHE, 'playlist.m3u'), m3u);
  return lineup;
}

function streamUrl(c) { return `${base()}/live/${encodeURIComponent(cfg.user)}/${encodeURIComponent(cfg.pass)}/${c.key}.${cfg.ext === 'm3u8' ? 'm3u8' : 'ts'}`; }

function makeM3U(list, epgUrl) {
  const lines = [`#EXTM3U${epgUrl ? ` url-tvg="${epgUrl}" x-tvg-url="${epgUrl}"` : ''}`];
  for (const c of list) {
    const a = s => String(s || '').replace(/["\r\n]/g, ' ').trim();   // playlist attributes are plain text, not XML
    lines.push(`#EXTINF:-1 tvg-id="${a(c.epg)}" tvg-chno="${c.num}" tvg-name="${a(c.name)}" tvg-logo="${a(c.logo)}" group-title="${a(c.group)}",${a(c.name)}`);
    lines.push(streamUrl(c));
  }
  return lines.join('\n') + '\n';
}

async function writeGuide() {
  state.step = 'Making your TV guide';
  const want = new Map();        // guide id -> our channel
  for (const c of lineup.list) if (c.guideOk && !want.has(c.epg)) want.set(c.epg, c);
  const out = fs.createWriteStream(F.epgOut + '.tmp');
  out.write('<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="Nebula Organiser">\n');
  for (const [id, c] of want) {
    out.write(`<channel id="${xesc(id)}"><display-name>${xesc(c.name)}</display-name>${c.logo ? `<icon src="${xesc(c.logo)}"/>` : ''}</channel>\n`);
  }
  let n = 0;
  await walkXml(F.epgRaw, (tag, el) => {
    if (tag !== 'programme') return;
    if (want.has(unesc(attr(el, 'channel')))) { out.write(el + '\n'); n++; }
  });
  out.write('</tv>\n');
  await new Promise(r => out.end(r));
  fs.renameSync(F.epgOut + '.tmp', F.epgOut);
  log('guide programmes', n);
}

async function refresh(full) {
  if (state.busy) return;
  if (!cfg.server || !cfg.user) { state.error = 'Add your provider details in Settings first'; return; }
  state.busy = true; state.error = '';
  try {
    await fetchChannels();
    if (full !== false) { await fetchGuide(); await readGuideChannels(); }
    state.step = 'Building your channel list';
    buildLineup();
    await writeGuide();
    cfg.lastRefresh = Date.now(); writeJSON(F.cfg, cfg);
    state.step = '';
    log('refresh done', lineup.list.length, 'channels in the list');
  } catch (e) {
    state.error = String(e.message || e); state.step = '';
    log('refresh failed', state.error);
  } finally { state.busy = false; }
}

// Rebuild after an edit: quick (no downloads), then the guide file in the background.
let rebuildTimer = null;
function rebuildSoon() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(async () => {
    if (state.busy || !items.length) return;
    state.busy = true;
    try { buildLineup(); await writeGuide(); } catch (e) { state.error = String(e.message || e); } finally { state.busy = false; state.step = ''; }
  }, 1500);
}

// ---------- web ----------
const isAdmin = req => {
  const ip = (req.socket.remoteAddress || '').replace('::ffff:', '');
  return ip === '172.30.32.2' || ip === '127.0.0.1' || ip === '::1' || process.env.OPEN_ADMIN === '1';
};
const send = (res, code, type, body, extra) => { res.writeHead(code, Object.assign({ 'Content-Type': type, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }, extra || {})); res.end(body); };
const json = (res, v, code) => send(res, code || 200, 'application/json; charset=utf-8', JSON.stringify(v));
const body = req => new Promise(r => { let d = ''; req.on('data', c => { d += c; if (d.length > 2e6) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(d || '{}')); } catch { r({}); } }); });

// Pairing: a short code shown in the editor lets a TV fetch the private key, so nobody types the long link
const pair = { code: '', until: 0, fails: 0, lockUntil: 0 };
function pairCode(renew) {
  if (renew || !pair.code || Date.now() > pair.until) { pair.code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); pair.until = Date.now() + 15 * 60e3; }
  return pair;
}
function countryState() {
  const S = world.settings(cfg), n = {};
  for (const c of items) { const k = c._cc || world.country(c); if (k && k !== 'uk') n[k] = (n[k] || 0) + 1; }
  const inList = {}; if (lineup) for (const c of lineup.list) if (c.country && c.country !== 'uk') inList[c.country] = (inList[c.country] || 0) + 1;
  for (const k of Object.keys(n)) if (!S[k]) S[k] = { on: false, start: 0 };
  return Object.keys(Object.assign({}, n, S)).filter(k => n[k] || S[k].on).map(k => ({ code: k, name: (world.COUNTRIES[k] || [k.toUpperCase()])[0], channels: n[k] || 0, inList: inList[k] || 0, on: !!S[k].on, start: S[k].start || 0, end: S[k].start ? world.blockEnd(k, S) : 0, extras: !!S[k].extras }))
    .sort((a, b) => (a.start || 99999) - (b.start || 99999) || b.channels - a.channels);
}
function publicState() {
  return {
    server: cfg.server, user: cfg.user, hasPass: !!cfg.pass, region: cfg.region, quality: cfg.quality, ext: cfg.ext, refreshHours: cfg.refreshHours,
    token: cfg.token, lastRefresh: cfg.lastRefresh, busy: state.busy, step: state.step, error: state.error,
    counts: lineup ? { list: lineup.list.length, spare: lineup.spare.length, noGuide: lineup.list.filter(c => !c.guideOk).length, guide: Object.keys(guide).length, all: items.length } : null,
    version: lineup && lineup.version, regions: sky.UK_REGIONS,
    pair: { code: pairCode().code, until: pair.until },
    countries: countryState(),
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;

    // What the TVs load (needs the private key in the address)
    const m = p.match(/^\/list\/([^/]+)\/(playlist\.m3u|epg\.xml|version)$/);
    if (m) {
      if (m[1] !== cfg.token) return send(res, 403, 'text/plain', 'Wrong key');
      if (!lineup) return send(res, 503, 'text/plain', 'Not ready yet');
      const host = req.headers.host || `localhost:${PORT}`;
      if (m[2] === 'version') return json(res, { version: lineup.version, builtAt: lineup.builtAt, channels: lineup.list.length });
      if (m[2] === 'playlist.m3u') return send(res, 200, 'audio/x-mpegurl; charset=utf-8', makeM3U(lineup.list, `http://${host}/list/${cfg.token}/epg.xml`), { 'X-Nebula-List-Version': lineup.version });
      if (!fs.existsSync(F.epgOut)) return send(res, 503, 'text/plain', 'Guide not ready yet');
      const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' }, gz ? { 'Content-Encoding': 'gzip' } : {}));
      const rs = fs.createReadStream(F.epgOut);
      return gz ? rs.pipe(zlib.createGzip()).pipe(res) : rs.pipe(res);
    }

    // Nebula checks an address is an organiser, then swaps the pairing code for the key
    if (p === '/hello') return json(res, { app: 'nebula-organiser', ready: !!lineup, channels: lineup ? lineup.list.length : 0 });
    if (p === '/pair') {
      if (Date.now() < pair.lockUntil) return json(res, { ok: false, msg: 'Too many wrong codes. Try again in a few minutes.' }, 429);
      const code = String(u.searchParams.get('code') || '').replace(/\D/g, '');
      const cur = pairCode();
      if (!code || code !== cur.code) {
        if (++pair.fails >= 5) { pair.fails = 0; pair.lockUntil = Date.now() + 5 * 60e3; pairCode(true); }
        return json(res, { ok: false, msg: 'That code is wrong or has run out. Check the code in Nebula Organiser.' }, 403);
      }
      pair.fails = 0;
      return json(res, { ok: true, name: 'Nebula Organiser', token: cfg.token, playlist: `/list/${cfg.token}/playlist.m3u`, epg: `/list/${cfg.token}/epg.xml`, channels: lineup ? lineup.list.length : 0 });
    }

    // Everything else is the editor: only through Home Assistant
    if (!isAdmin(req)) return send(res, 403, 'text/plain', 'Open Nebula Organiser from the Home Assistant sidebar');

    if (p === '/' || p === '/index.html') return send(res, 200, 'text/html; charset=utf-8', fs.readFileSync(path.join(__dirname, 'ui.html')));
    if (p === '/api/state') return json(res, publicState());
    if (p === '/api/config' && req.method === 'POST') {
      const b = await body(req);
      for (const k of ['server', 'user', 'region', 'quality', 'ext']) if (typeof b[k] === 'string') cfg[k] = b[k].trim();
      if (typeof b.pass === 'string' && b.pass) cfg.pass = b.pass;
      if (b.refreshHours) cfg.refreshHours = Math.max(2, Math.min(48, +b.refreshHours || 12));
      if (b.newToken) cfg.token = crypto.randomBytes(9).toString('base64url');
      if (b.newCode) pairCode(true);
      if (b.countries && typeof b.countries === 'object') {
        const cur = world.settings(cfg);
        for (const [k, v] of Object.entries(b.countries)) {
          if (!/^[a-z]{2}$/.test(k) || !v) continue;
          const o = Object.assign({}, cur[k] || { on: false, start: 0 });
          if ('on' in v) o.on = !!v.on;
          if ('start' in v && k !== 'us') { const st = Math.round(+v.start); if (st >= 2000 && st <= 9900) o.start = st; }
          if ('extras' in v) o.extras = !!v.extras;
          if (o.on && !o.start && k !== 'us') { const starts = Object.values(cur).map(x => x.start).filter(Boolean); let st = 2401; while (starts.some(x => Math.abs(x - st) < 100)) st += 100; o.start = st; }
          cur[k] = o;
        }
        cfg.countries = cur;
      }
      writeJSON(F.cfg, cfg);
      if (b.refresh) refresh(); else if (items.length) rebuildSoon();
      return json(res, publicState());
    }
    if (p === '/api/refresh' && req.method === 'POST') { refresh(); return json(res, { ok: true }); }
    if (p === '/api/lineup') {
      if (!lineup) return json(res, { list: [], spare: [] });
      return json(res, { list: lineup.list.map(c => ({ key: c.key, num: c.num, country: c.country || 'uk', dtv: c.dtv || 0, name: c.name, rawName: c.rawName, skyName: c.skyName, group: c.group, logo: c.logo, epg: c.epg, guideOk: c.guideOk, guideAuto: c.guideAuto, manual: c.manual, alts: (lineup.alts[c.num] || []).length, guideName: c.epg && guide[c.epg] ? guide[c.epg].name : '' })), spare: lineup.spare });
    }
    if (p === '/api/alts') {
      const n = +u.searchParams.get('num');
      const keys = (lineup && lineup.alts[n]) || [];
      const byKey = new Map(items.map(c => [c.key, c]));
      return json(res, keys.map(k => byKey.get(k)).filter(Boolean).map(c => ({ key: c.key, name: c.name, group: c.group })));
    }
    if (p === '/api/guide') {
      const q = sky.key(u.searchParams.get('q') || '');
      const raw = (u.searchParams.get('q') || '').toLowerCase();
      const out = [];
      for (const [id, v] of Object.entries(guide)) {
        const k = sky.key(v.name);
        if (!q || k.includes(q) || id.toLowerCase().includes(raw) || v.name.toLowerCase().includes(raw)) { out.push({ id, name: v.name }); if (out.length >= 40) break; }
      }
      return json(res, out);
    }
    if (p === '/api/suggest') {
      const c = items.find(x => x.key === u.searchParams.get('key'));
      if (!c) return json(res, { num: 0 });
      const used = new Set(lineup ? lineup.list.map(x => x.num) : []);
      return json(res, world.suggest(c, cfg, used));
    }
    if (p === '/api/numinfo') {   // who has a number, so the editor can warn before a clash
      const n = +u.searchParams.get('num'), k = u.searchParams.get('key');
      const who = lineup && lineup.list.find(x => x.num === n && x.key !== k);
      return json(res, { used: who ? who.name : '', sky: n < 1000 ? (sky.index().names.get(n) || '') : '' });
    }
    if (p === '/api/groups') {
      if (req.method === 'POST') {
        const b = await body(req), clean = x => String(x || '').replace(/[\r\n"]/g, ' ').trim().slice(0, 60);
        if (Array.isArray(b.order)) groups.order = b.order.map(clean).filter(Boolean);
        if (b.add) { const g = clean(b.add); if (g && !groups.custom.includes(g)) groups.custom.push(g); if (g && !groups.order.includes(g)) groups.order.push(g); }
        if (b.rename && b.rename.from && b.rename.to) {
          const from = clean(b.rename.from), to = clean(b.rename.to);
          for (const [k, v] of Object.entries(groups.renames)) if (v === from) groups.renames[k] = to;
          groups.renames[from] = to;
          for (const e of Object.values(edits)) if (e.group === from) e.group = to;
          groups.custom = groups.custom.map(g => g === from ? to : g);
          groups.order = groups.order.map(g => g === from ? to : g);
          delete groups.renames[to];
          writeJSON(F.edits, edits);
        }
        if (b.remove) {
          const g = clean(b.remove);
          groups.custom = groups.custom.filter(x => x !== g); groups.order = groups.order.filter(x => x !== g);
          for (const [k, v] of Object.entries(groups.renames)) if (v === g) delete groups.renames[k];
          for (const [k, e] of Object.entries(edits)) if (e.group === g) { delete e.group; if (!Object.keys(e).length) delete edits[k]; }
          writeJSON(F.edits, edits);
        }
        saveGroups();
        if (items.length) buildLineup();
      }
      const count = {}; if (lineup) for (const c of lineup.list) count[c.group] = (count[c.group] || 0) + 1;
      const names = [...new Set([...groups.order, ...Object.keys(count), ...groups.custom])];
      const gi = g => { const i = groups.order.indexOf(g); return i < 0 ? 1e6 : i; };
      const firstNum = {}; if (lineup) for (const c of lineup.list) if (!(c.group in firstNum) || c.num < firstNum[c.group]) firstNum[c.group] = c.num;
      names.sort((a, b) => gi(a) - gi(b) || (firstNum[a] || 1e9) - (firstNum[b] || 1e9));
      return json(res, names.map(g => ({ name: g, count: count[g] || 0, custom: groups.custom.includes(g) })));
    }
    if (p === '/api/move' && req.method === 'POST') {
      const b = await body(req), g = String(b.group || '').trim().slice(0, 60);
      if (!Array.isArray(b.keys) || !g) return json(res, { ok: false }, 400);
      for (const k of b.keys) { const e = Object.assign({}, edits[k] || {}); e.group = g; edits[k] = e; }
      if (!groups.custom.includes(g) && !(lineup && lineup.list.some(c => c.group === g))) { groups.custom.push(g); saveGroups(); }
      writeJSON(F.edits, edits);
      if (items.length) buildLineup();
      return json(res, { ok: true });
    }
    if (p === '/api/edit' && req.method === 'POST') {
      const b = await body(req);
      if (!b.key) return json(res, { ok: false }, 400);
      const e = Object.assign({}, edits[b.key] || {});
      if ('num' in b) { if (b.num) e.num = +b.num; else delete e.num; }
      for (const k of ['name', 'group', 'epg']) if (k in b) { if (b[k] === '' || b[k] === null) delete e[k]; else e[k] = String(b[k]); }
      if ('hidden' in b) { if (b.hidden) e.hidden = true; else delete e.hidden; }
      if (b.reset) { delete edits[b.key]; } else if (Object.keys(e).length) edits[b.key] = e; else delete edits[b.key];
      writeJSON(F.edits, edits);
      rebuildSoon();
      return json(res, { ok: true });
    }
    return send(res, 404, 'text/plain', 'Not found');
  } catch (e) {
    log('error', e && e.message);
    try { send(res, 500, 'text/plain', 'Something went wrong'); } catch { }
  }
});

server.listen(PORT, '0.0.0.0', () => log(`Nebula Organiser on port ${PORT}`));

// Keep the list fresh
setInterval(() => { if (cfg.server && Date.now() - (cfg.lastRefresh || 0) > cfg.refreshHours * 3600e3) refresh(); }, 10 * 60e3);
setTimeout(() => { if (cfg.server && (!lineup || Date.now() - (cfg.lastRefresh || 0) > cfg.refreshHours * 3600e3)) refresh(); }, 5000);
