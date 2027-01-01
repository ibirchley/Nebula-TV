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
  vod: path.join(CACHE, 'vod_categories.json'),
  dead: path.join(CACHE, 'channel_check.json'),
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
// Sky's categories always come first, in Sky's order; every other group follows, in your order
const SKY_GROUPS = ['Entertainment', '+1 Channels', 'Movies', 'Music', 'Sports', 'News', 'Religion', 'Kids', 'Shopping', 'International', 'Other', 'Regional'];
function skyIndex(g) {   // also true for a Sky category you renamed
  let i = SKY_GROUPS.indexOf(g); if (i >= 0 && !groups.renames[g]) return i;
  for (const [from, to] of Object.entries(groups.renames)) if (to === g) { i = SKY_GROUPS.indexOf(from); if (i >= 0) return i; }
  return -1;
}
const groupRank = g => { const k = skyIndex(g); if (k >= 0) return k; const i = groups.order.indexOf(g); return 1000 + (i < 0 ? 1e6 : i); };
const saveGroups = () => writeJSON(F.groups, groups);
let items = readJSON(F.items, []);
let guide = readJSON(F.guide, {});            // id -> {name, icon}
let state = { busy: false, step: '', error: '', built: null };
let lineup = readJSON(F.lineup, null);        // {list:[...], spare:[...], builtAt, version}

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 11) Nebula-Organiser/1.0' };
const base = () => cfg.server.replace(/\/+$/, '');

// ---------- provider ----------
async function getJSON(action, extra) {
  const u = `${base()}/player_api.php?username=${encodeURIComponent(cfg.user)}&password=${encodeURIComponent(cfg.pass)}&action=${action}${extra || ''}`;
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

// ---------- films and series: only the categories (the TVs load the titles straight from the provider) ----------
let vod = readJSON(F.vod, { cats: [], t: 0 });
const ADULT = /\b(xxx|adult|adults|18\+|porn|erotic|for adults)\b/i;
async function fetchVod() {
  state.step = 'Getting film and series categories';
  const safe = a => getJSON(a).then(r => Array.isArray(r) ? r : []).catch(() => []);
  const [vc, vs, sc, ss] = await Promise.all(['get_vod_categories', 'get_vod_streams', 'get_series_categories', 'get_series'].map(safe));
  const count = list => { const m = {}; for (const x of list) { const k = String(x.category_id); m[k] = (m[k] || 0) + 1; } return m; };
  const vn = count(vs), sn = count(ss), cats = [];
  for (const [kind, list, n] of [['movie', vc, vn], ['series', sc, sn]]) for (const c of list) {
    const name = String(c.category_name || '').trim(); if (!name) continue;
    cats.push({ kind, name, count: n[String(c.category_id)] || 0, country: world.country({ name: '', group: name }) || '', adult: ADULT.test(name) });
  }
  vod = { cats, t: Date.now(), movies: vs.length, series: ss.length };
  let auth = null; try { const a = await getJSON(''); if (a && a.user_info) auth = { user_info: { auth: a.user_info.auth, status: a.user_info.status, exp_date: a.user_info.exp_date, max_connections: a.user_info.max_connections, is_trial: a.user_info.is_trial }, server_info: { timezone: (a.server_info || {}).timezone } }; } catch { }
  VL.setRaw({ vc, vs, sc, ss, auth });
  writeJSON(F.vod, vod); log('films', vs.length, 'series', ss.length, 'categories', cats.length);
}
const vodCfg = () => Object.assign({ hidden: null, renames: {}, order: [], tidy: true }, cfg.vod || {});
const ENGLISH = new Set(['uk', 'us', 'ie', 'ca', 'au', 'nz', 'za', '']);
function vodState() {
  const v = vodCfg();
  const hidden = new Set(v.hidden || vod.cats.filter(c => c.adult || !ENGLISH.has(c.country)).map(c => c.kind + '|' + c.name));   // first time: English-speaking, no adult
  const tidyName = c => {
    let t = world.clean(c.name).replace(/^\s*[\[(]?\s*(en|eng|english|vod|4k|uhd|fhd|hd)\s*[\])|:\-]+\s*/i, '').replace(/[|:]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return c.name;
    if (t === t.toUpperCase()) t = t.toLowerCase().replace(/\b[a-z]/g, x => x.toUpperCase()).replace(/\b(Tv|Uk|Usa|Us|Hd|4k|Bbc|Itv|Hbo|Amc)\b/g, x => x.toUpperCase());
    const cn = c.country && c.country !== 'uk' ? (world.COUNTRIES[c.country] || [c.country.toUpperCase()])[0] : '';
    return cn && !t.toLowerCase().startsWith(cn.toLowerCase()) ? cn + ' · ' + t : t;
  };
  const oi = k => { const i = v.order.indexOf(k); return i < 0 ? 1e6 : i; };
  return vod.cats.map((c, i) => { const k = c.kind + '|' + c.name; return Object.assign({}, c, { key: k, shown: !hidden.has(k), label: v.renames[k] || (v.tidy ? tidyName(c) : c.name), i }); })
    .sort((a, b) => oi(a.key) - oi(b.key) || a.i - b.i);
}
function vodOut() {   // what Nebula needs: the provider login plus which categories to show, their names and order
  const st = vodState();
  return { v: 1, provider: { server: cfg.server, user: cfg.user, pass: cfg.pass, format: cfg.ext === 'm3u8' ? 'm3u8' : 'ts' },
    provider2: cfg.user2 && cfg.pass2 ? { server: cfg.server, user: cfg.user2, pass: cfg.pass2 } : null, main: 'a',
    cat: cfg.vodPrep === false ? 0 : VL.st.catT || 0, det: cfg.vodPrep === false ? 0 : VL.st.detT || 0,
    hidden: st.filter(c => !c.shown).map(c => c.key), renames: Object.fromEntries(st.filter(c => c.label !== c.name).map(c => [c.key, c.label])), order: st.filter(c => c.shown).map(c => c.key) };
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
const X = require('./extras')({ CACHE, DATA, log, walkXml, attr, unesc });
const P = require('./push')({ CACHE, DATA, log });
const VPN = require('./vpn')({ DATA, log });
const vpnWait = () => VPN.blocked(cfg);   // VPN switched on but not connected: nothing goes to the provider
VPN.apply(cfg).then(() => { if (cfg.server && !lineup && !vpnWait()) setTimeout(() => refresh(), 2000); }).catch(e => log('vpn', e.message));
setInterval(() => { if (cfg.vpn && cfg.vpn.on) VPN.status().then(async s2 => { if (!s2.up && cfg.vpn.conf) await VPN.apply(cfg); }).catch(() => { }); }, 60000);
const Lw = require('./lib')({ CACHE, log });
const VL = require('./vodlib')({ CACHE, DATA, log });
const shownSet = () => new Set(vodState().filter(c => c.shown).map(c => c.key));
const vodBuild = () => { try { return VL.build(shownSet(), Lw.get()); } catch (e) { log('catalogue', e.message); return false; } };
let libJob = false;
async function runLibJob(force) {   // posters and details: slow and steady, never in the way
  if (libJob || !VL.hasRaw() || cfg.vodPrep === false || vpnWait()) return; libJob = true;
  try {
    const step = t => { VL.st.msg = t; };
    await VL.posters(shownSet(), Lw.get(), +cfg.posterMax || 3000, step); vodBuild(); pushAll(1000);
    await VL.details(shownSet(), Lw.get(), getJSON, { films: +cfg.posterMax || 3000, series: Math.round((+cfg.posterMax || 3000) / 2), perRun: force ? 400 : 1500, gap: 700 }, step);
    vodBuild(); pushAll(1000); VL.st.msg = ''; cfg.libJobAt = Date.now(); writeJSON(F.cfg, cfg);
  } catch (e) { log('library job', e.message); } finally { libJob = false; }
}
setInterval(() => { if (!libJob && VL.hasRaw() && new Date().getHours() === 3 && Date.now() - (cfg.libJobAt || 0) > 20 * 3600e3) runLibJob(false); }, 10 * 60e3);
const C = require('./check')({ log });
Object.assign(C.st, readJSON(F.dead, {}), { running: false });
let checkCred = null;
async function loginInfo(u, p) { try { const r = await fetch(`${base()}/player_api.php?username=${encodeURIComponent(u)}&password=${encodeURIComponent(p)}`, { headers: UA, signal: AbortSignal.timeout(15000) }); const j = await r.json(); const x = (j && j.user_info) || {}; return { max: +x.max_connections || 0, active: +x.active_cons || 0, exp: x.exp_date ? +x.exp_date * 1000 : 0, status: x.status || '' }; } catch { return null; } }
async function freeLogin() {   // {max, active} of the login the check will use next
  const L = [[cfg.user, cfg.pass]]; if (cfg.user2 && cfg.pass2) L.push([cfg.user2, cfg.pass2]);
  let last = null;
  for (const [u, p] of L) { const a = await loginInfo(u, p); last = a; if (!a || !a.max || a.active < a.max) { checkCred = [u, p]; return a || { max: 0, active: 0 }; } }
  return last;
}
const checkUrl = c => { const [u, p] = checkCred || [cfg.user, cfg.pass]; return `${base()}/live/${encodeURIComponent(u)}/${encodeURIComponent(p)}/${c.key}.${cfg.ext === 'm3u8' ? 'm3u8' : 'ts'}`; };
async function runCheck() {
  if (!lineup || C.st.running || vpnWait()) return;
  const byKey = new Map(items.map(c => [c.key, c]));
  const dead = await C.run({
    list: lineup.list,
    alts: c => ((lineup.alts[c.num] || []).filter(k => k !== c.key)).map(k => byKey.get(k)).filter(Boolean),
    url: checkUrl,
    account: freeLogin,
  });
  const keep = ({ t, ok, bad, swapped, none, dead, msg, blocked }) => ({ t, ok, bad, swapped, none, dead, msg, blocked });
  writeJSON(F.dead, keep(C.st));
  if (dead) { rebuildSoon(); }
  if (dead && C.st.none > 0 && cfg.alerts !== false && cfg.alertCheck !== false) HA.notify(cfg.notifyService || 'script.notify_family', '📺 Channel check', `${C.st.none} channel${C.st.none === 1 ? ' isn\u2019t' : 's aren\u2019t'} working${C.st.swapped ? `, ${C.st.swapped} switched to a working version` : ''}.`).catch(() => { });
  sensors().catch(() => { });
}
// Every 45 minutes: try the broken versions again, best picture first, and switch back as soon as one works
async function runRecheck() {
  if (!lineup || C.st.running || cfg.check === false || vpnWait()) return;
  const byKey = new Map(items.map(c => [c.key, c])), dead = C.st.dead || {}, want = [];
  for (const c of lineup.list) for (const k of lineup.alts[c.num] || [c.key]) if (dead[k] && byKey.has(k)) want.push(byKey.get(k));
  if (!want.length) return;
  want.sort((a, b) => sky.quality(b, cfg.quality || 'hd', false) - sky.quality(a, cfg.quality || 'hd', false));
  const back = await C.recheck({ items: want, url: checkUrl, account: freeLogin });
  if (back.length) { writeJSON(F.dead, Object.assign(readJSON(F.dead, {}), { dead: C.st.dead })); rebuildSoon(); }
}
setInterval(() => { if (!state.busy) runRecheck().catch(e => log('recheck', e.message)); }, 45 * 60e3);
// ---------- sharing watching between TVs, live scores, Home Assistant sensors and alerts ----------
const SP = require('./sport')({ log });
const HA = require('./ha')({ log });
const tvPage = {}, tvState = {}, sentSig = {};
const WD = require('./watch')({ file: path.join(CACHE, 'watchdog.json'), log });
const sig = j => crypto.createHash('sha1').update(JSON.stringify(Object.assign({}, j, { t: 0, name: '' }))).digest('hex');
setInterval(async () => {   // what each TV is doing (cheap), and live scores while one is on the Sports page
  for (const tv of cfg.tvs || []) { if (tv.on === false) continue; try { tvPage[tv.id] = Object.assign(JSON.parse(await P.get(tv, '/org/page')), { at: Date.now() }); WD.add(tv.name, tvPage[tv.id].stalls); } catch { tvPage[tv.id] = { at: 0 }; } }
  if (cfg.watchdog !== false && lineup) {
    const byNum = new Map(lineup.list.map(c => [c.num, c]));
    const moved = WD.analyse(e => (byNum.get(e.num) || {}).name);
    if (moved.length) { rebuildSoon(); sensors().catch(() => { }); }
    const h = WD.health(); if (h.state === 'struggling' && cfg.alerts !== false && cfg.alertBuffer !== false) { cfg.alertDay = cfg.alertDay || {}; const today = new Date().toDateString(); if (cfg.alertDay.buffer !== today && await HA.notify(cfg.notifyService || 'script.notify_family', '📺 Buffering', h.why + '.')) { cfg.alertDay.buffer = today; writeJSON(F.cfg, cfg); } }
  }
  if (cfg.sport === false) return;
  const watching = (cfg.tvs || []).filter(t => { const x = tvPage[t.id]; return x && x.at && x.page === 'sport' && x.visible !== false; });
  const stale = Date.now() - SP.st.at;
  const targets = watching.length ? (stale > 55e3 ? watching : []) : (stale > 20 * 60e3 ? (cfg.tvs || []).filter(t => tvPage[t.id] && tvPage[t.id].at) : []);
  if (!targets.length || SP.st.busy) return;
  if (await SP.load()) { const body = Buffer.from(JSON.stringify({ at: SP.st.at, ev: SP.st.ev })); for (const tv of targets) P.put(tv, 'sport.json', body, 'sport').catch(() => { }); }
}, 20000);
setInterval(async () => {   // share favourites, Continue watching, resume points and Watch later between TVs
  const tvs = (cfg.tvs || []).filter(t => t.on !== false); if (cfg.sync === false || tvs.length < 2) return;
  for (const tv of tvs) { try { const j = JSON.parse(await P.get(tv, '/org/state')); if (j && j.ok) tvState[tv.id] = j; } catch { } }
  for (const tv of tvs) {
    const others = tvs.filter(o => o.id !== tv.id && tvState[o.id]).map(o => tvState[o.id]).filter(j => (sentSig[tv.id + '|' + j.name] !== sig(j)));
    if (!others.length) continue;
    try { await P.put(tv, 'sync.json', Buffer.from(JSON.stringify(others)), 'sync'); for (const j of others) sentSig[tv.id + '|' + j.name] = sig(j); } catch { }
  }
}, 120000);
// Nightly backup of every TV (kept for two weeks), restored with one tap
const BKDIR = path.join(DATA, 'backups');
const tvBackups = id => { try { return fs.readdirSync(path.join(BKDIR, id)).filter(f => f.endsWith('.json')).sort().reverse(); } catch { return []; } };
async function backupTv(tv) {
  const txt = await P.get(tv, '/org/backup', 45000); const j = JSON.parse(txt);
  if (!j || !j.nebula) throw new Error('No backup from the TV');
  const dir = path.join(BKDIR, tv.id); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, new Date().toISOString().slice(0, 10) + '.json'), txt);
  for (const f of tvBackups(tv.id).slice(14)) try { fs.unlinkSync(path.join(dir, f)); } catch { }
  log('backup saved', tv.name, Math.round(txt.length / 1024) + ' KB');
}
setInterval(async () => { if (new Date().getHours() !== 2) return; for (const tv of cfg.tvs || []) { const last = tvBackups(tv.id)[0]; if (last && last.startsWith(new Date().toISOString().slice(0, 10))) continue; try { await backupTv(tv); } catch (e) { log('backup', tv.name, e.message); } } }, 15 * 60e3);
// "Now playing" on each TV, for dashboards and automations
const slug = s => String(s || 'tv').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'tv';
const PAGE_NAME = { home: 'Home screen', guide: 'TV guide', live: 'Channels', movies: 'Films', series: 'Series', sport: 'Sports centre', radio: 'Radio', settings: 'Settings', search: 'Search', apps: 'Apps' };
async function nowPlaying() {
  if (!HA.on()) return;
  for (const tv of cfg.tvs || []) {
    const x = tvPage[tv.id] || {}, n = x.now || null, on = !!x.at;
    const value = !on ? 'off' : n ? (n.kind === 'live' ? n.name : n.show || n.name) : (x.visible === false ? 'another app' : (PAGE_NAME[x.page] || 'on'));
    await HA.state(`sensor.nebula_${slug(tv.name)}_now_playing`, value, { friendly_name: `${tv.name} TV`, icon: n ? (n.kind === 'live' ? 'mdi:television-play' : 'mdi:movie-open-play') : 'mdi:television', tv: tv.name, watching: !!n, paused: !!x.paused, kind: n ? n.kind : null, channel: n && n.kind === 'live' ? n.name : null, number: n && n.num || null, programme: n && n.programme || null, programme_ends: n && n.ends ? new Date(n.ends).toISOString() : null, page: on ? x.page || null : null });
  }
}
setInterval(() => nowPlaying().catch(() => { }), 20000);
let acct = { a: null, b: null, at: 0 }, refreshFails = 0;
async function sensors() {
  if (!HA.on()) return;
  if (Date.now() - acct.at > 4 * 60e3 && cfg.server && !vpnWait()) { acct = { a: await loginInfo(cfg.user, cfg.pass), b: cfg.user2 ? await loginInfo(cfg.user2, cfg.pass2) : null, at: Date.now() }; }
  const k = C.st, L = lineup ? lineup.list : [];
  await HA.state('sensor.nebula_organiser_channels', L.length, { friendly_name: 'Nebula channels', icon: 'mdi:television-classic', unit_of_measurement: 'channels', working: k.ok || 0, swapped: k.swapped || 0, not_working: k.none || 0, with_guide: L.filter(c => c.guideOk).length, last_check: k.t ? new Date(k.t).toISOString() : null, last_refresh: cfg.lastRefresh ? new Date(cfg.lastRefresh).toISOString() : null });
  const exp = (acct.a && acct.a.exp) || 0;
  if (exp) await HA.state('sensor.nebula_provider_expiry', new Date(exp).toISOString(), { friendly_name: 'IPTV subscription ends', device_class: 'timestamp', icon: 'mdi:calendar-alert', days_left: Math.floor((exp - Date.now()) / 864e5), status: acct.a.status });
  const a = acct.a || {}, b = acct.b || {};
  await HA.state('sensor.nebula_connections', (a.active || 0) + (b.active || 0), { friendly_name: 'IPTV connections in use', icon: 'mdi:connection', unit_of_measurement: 'connections', login_1: `${a.active || 0} of ${a.max || '?'}`, ...(cfg.user2 ? { login_2: `${b.active || 0} of ${b.max || '?'}` } : {}), max_total: (a.max || 0) + (b.max || 0) });
  const tvs = cfg.tvs || [];
  await HA.state('sensor.nebula_tvs', tvs.filter(t => tvPage[t.id] && tvPage[t.id].at).length, { friendly_name: 'Nebula TVs reachable', icon: 'mdi:television', ...Object.fromEntries(tvs.map(t => [t.name, tvPage[t.id] && tvPage[t.id].at ? (tvPage[t.id].playing ? 'watching' : (tvPage[t.id].page || 'on')) : 'off'])) });
  { const w = WD.summary(); await HA.state('sensor.nebula_stream_health', w.health, { friendly_name: 'IPTV stream health', icon: w.health === 'good' ? 'mdi:check-network' : w.health === 'struggling' ? 'mdi:network-strength-1-alert' : 'mdi:network-strength-3', detail: w.why || null, stalls_last_24h: w.stalls24, worst_channels: w.worst, stalls_by_login: w.byLogin, moved_today: w.moved.map(x => `${x.num} ${x.name}`), channels_on_steadier_version: w.flaky }); }
  if (cfg.vpn && cfg.vpn.on) await HA.state('binary_sensor.nebula_organiser_vpn', VPN.st.connected ? 'on' : 'off', { friendly_name: 'Nebula Organiser VPN', device_class: 'connectivity', server: VPN.st.endpoint || null, exit_ip: VPN.st.exitIp || null, last_handshake: VPN.st.hand ? new Date(VPN.st.hand).toISOString() : null });
  const why = [vpnWait() && 'VPN not connected (the organiser is waiting for it)', state.error && 'Refresh: ' + state.error, k.blocked && 'Channel check couldn\u2019t reach the streams', ...tvs.filter(t => { const x = P.status[t.id]; return x && !x.ok && Date.now() - x.at < 3600e3; }).map(t => t.name + ': ' + P.status[t.id].msg)].filter(Boolean);
  await HA.state('binary_sensor.nebula_organiser_problem', why.length ? 'on' : 'off', { friendly_name: 'Nebula Organiser problem', device_class: 'problem', reasons: why });
  // alerts, at most once a day each
  const today = new Date().toDateString(); cfg.alertDay = cfg.alertDay || {};
  const alert = async (kind, title, msg) => { if (cfg.alerts === false || cfg.alertDay[kind] === today) return; if (await HA.notify(cfg.notifyService || 'script.notify_family', title, msg)) { cfg.alertDay[kind] = today; writeJSON(F.cfg, cfg); } };
  if (exp) { const d = Math.floor((exp - Date.now()) / 864e5); if (d <= 7) await alert('expiry', '📺 IPTV subscription', d < 0 ? 'Your IPTV subscription has ended.' : `Your IPTV subscription ends in ${d} day${d === 1 ? '' : 's'} (${new Date(exp).toLocaleDateString('en-GB')}).`); }
  if (refreshFails >= 2) await alert('refresh', '📺 Nebula Organiser', 'Couldn\u2019t update the channel list from your provider: ' + (state.error || 'no answer'));
}
setInterval(() => sensors().catch(e => log('sensors', e.message)), 5 * 60e3);
setTimeout(() => sensors().catch(() => { }), 30000);
// Every night at about 4 am (Home Assistant's time zone)
setInterval(() => { if (cfg.check !== false && lineup && !C.st.running && !state.busy && new Date().getHours() === (+cfg.checkHour || 4) && Date.now() - (C.st.t || 0) > 20 * 3600e3) runCheck(); }, 10 * 60e3);
const pushCtx = () => ({ lineup, makeM3U, logoFile: h => path.join(DATA, 'logos', h), epgOut: F.epgOut, org: vod.cats.length ? vodOut() : null, lib: Lw.get(), vl: cfg.vodPrep === false ? null : VL });
const pushAll = ms => { if ((cfg.tvs || []).length && lineup) P.soon(cfg.tvs, pushCtx, ms); };
setInterval(() => { for (const tv of cfg.tvs || []) { const st = P.status[tv.id]; if (tv.on !== false && lineup && (!st || (!st.ok && !st.busy))) P.send(tv, pushCtx(), false); } }, 20 * 60e3);
const allGuide = () => Object.assign({}, X.channels(), guide);
// Keep programmes from a little before now up to the chosen number of days ahead
const xt = v => { const m = String(v || '').match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?\s*([+-]\d{4})?/); if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)); const z = m[7] ? (m[7][0] === '-' ? -1 : 1) * (+m[7].slice(1, 3) * 60 + +m[7].slice(3)) * 60000 : 0; return t - z; };
const keeper = () => { const from = Date.now() - 3 * 3600e3, to = Date.now() + (Math.max(1, Math.min(14, +cfg.guideDays || 7))) * 86400e3;
  return el => { const st = xt(attr(el, 'start')), sp = xt(attr(el, 'stop')); if (isNaN(st)) return true; return (isNaN(sp) ? st + 3600e3 : sp) >= from && st <= to; }; };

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
  const guideIds = new Set(Object.keys(allGuide()));
  // UK (and unknown) channels go on the Sky list; other countries get their own blocks
  const home = [], away = [];
  for (const c of items) {
    c._cc = world.country(c);
    const e = edits[c.key] || {};
    (c._cc && c._cc !== 'uk' && !e.num && !e.hidden ? away : home).push(c);
  }
  // A channel you gave a new number leaves its old spot empty, so another copy of it doesn't slip in
  const blocked = new Set(), D0 = world.dtv();
  for (const c of items) {
    const e = edits[c.key]; if (!e || !e.num) continue;
    if (c._cc === 'us') { const n = D0.exact.get(world.nkey(c.name)); if (n != null) blocked.add(1000 + n); }
    else if (!c._cc || c._cc === 'uk') for (const [n] of sky.match(c, cfg.region || 'wm')) blocked.add(n);
  }
  for (const e of Object.values(edits)) if (e.num) blocked.delete(+e.num);
  const deadSet = new Set([...Object.keys(C.st.dead || {}), ...(cfg.watchdog !== false ? Object.keys(WD.flaky()) : [])]);
  const s1 = sky.build(home, Object.assign({}, cfg, { blocked, dead: deadSet }), edits, guideIds);
  const used = new Set([...s1.lineup.map(c => c.num), ...blocked]);
  const s2 = world.build(away, Object.assign({}, cfg, { dead: deadSet }), edits, guideIds, used);
  // A channel you gave a new number keeps its own name and group (not the ones that go with that number)
  const D = world.dtv(), SI = sky.index(), orig = new Map(items.map(c => [c.key, c]));
  for (const c of s1.lineup) {
    c.country = c._cc && c._cc !== 'uk' ? c._cc : 'uk';
    if (!c.manual) continue;
    const e = edits[c.key] || {}, o = orig.get(c.key) || c;
    let name = '', group = '';
    if (c.country === 'us') { const n = D.exact.get(world.nkey(o.name)); name = n != null ? D.names.get(n) : world.clean(o.name); group = n != null ? 'USA · ' + world.US_GENRE(n) : 'USA · More'; }
    else if (c.country !== 'uk') { name = world.clean(o.name); group = (world.COUNTRIES[c.country] || [c.country.toUpperCase()])[0]; }
    else { const m = sky.match(o, cfg.region || 'wm'); if (m.length) { name = SI.names.get(m[0][0]) || o.name; group = sky.genre(m[0][0]); } else { name = world.clean(o.name); group = niceGroup(o.group, ''); } }
    c.skyName = c.country === 'uk' && name !== world.clean(o.name) ? name : '';
    c.name = e.name || name; c.group = e.group || group;
  }
  const all = s1.lineup.concat(s2.lineup).sort((a, b) => a.num - b.num);
  for (const c of all) { const g = groups.renames[c.group]; if (g) c.group = g; }
  const taken = new Set(all.map(c => c.key));
  const r = { lineup: all, spare: items.filter(c => !taken.has(c.key)), alts: new Map([...s1.alts, ...s2.alts]) };
  const gk = guideKeyIndex(), GA = allGuide();
  for (const c of r.lineup) {
    const e = edits[c.key] || {};
    c.guideAuto = false; c.guideExt = false;
    if (e.epg !== undefined && e.epg !== '') c.epg = e.epg;
    else if (c.tvgId && guideIds.has(c.tvgId)) c.epg = c.tvgId;
    else {
      const k = [sky.key(c.skyName), sky.key(c.rawName), sky.key(c.name), world.nkey(c.rawName)].find(x => x && gk.has(x));
      c.epg = k ? gk.get(k) : '';
      c.guideAuto = !!k;
      if (!c.epg) { const x = X.match(c); if (x) { c.epg = x; c.guideAuto = true; c.guideExt = true; } }
    }
    if (c.epg && c.epg.startsWith('x:')) c.guideExt = true;
    c.guideOk = !!(c.epg && GA[c.epg]);
    c.logoH = cfg.logos === false ? '' : X.logoFor(c.key);
    c.logoPick = e.logo || '';
    c.dead = deadSet.has(c.key);
  }
  // Playlist order: your group order first, then by number inside each group
  r.lineup.sort((a, b) => groupRank(a.group) - groupRank(b.group) || a.num - b.num);
  { const byKey = new Map(items.map(c => [c.key, c])), dead = C.st.dead || {}; ALTS = {};
    for (const c of r.lineup) { const ks = (r.alts.get(c.num) || []).filter(k => k !== c.key && !dead[k]); if (ks.length) ALTS[c.num] = ks.map(k => byKey.get(k)).filter(Boolean); } }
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

let ALTS = {};   // number -> spare versions, for Nebula's Versions button
function makeM3U(list, epgUrl, baseUrl) {
  const lines = [`#EXTM3U${epgUrl ? ` url-tvg="${epgUrl}" x-tvg-url="${epgUrl}"` : ''}`];
  for (const c of list) {
    if (c.dead && cfg.hideDead) continue;
    const a = s => String(s || '').replace(/["\r\n]/g, ' ').trim();   // playlist attributes are plain text, not XML
    lines.push(`#EXTINF:-1 tvg-id="${a(c.epg)}" tvg-chno="${c.num}" tvg-name="${a(c.name)}" tvg-logo="${a(c.logoH && baseUrl ? `${baseUrl}/logo/${c.logoH}.png` : c.logo)}" group-title="${a(c.group)}",${a(c.name)}`);
    lines.push(streamUrl(c));
  }
  for (const c of list) {
    if (c.dead && cfg.hideDead) continue;
    for (const v of (ALTS[c.num] || []).slice(0, 4)) {
      const a = s => String(s || '').replace(/["\r\n]/g, ' ').trim();
      lines.push(`#EXTINF:-1 tvg-id="${a(c.epg)}" tvg-chno="${c.num}" nebula-alt="${c.num}" tvg-name="${a(v.name)}" tvg-logo="${a(c.logoH && baseUrl ? `${baseUrl}/logo/${c.logoH}.png` : c.logo)}" group-title="Other versions",${a(v.name)}`);
      lines.push(streamUrl(v));
    }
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
  let n = 0; const keep = keeper();
  await walkXml(F.epgRaw, (tag, el) => {
    if (tag !== 'programme') return;
    if (want.has(unesc(attr(el, 'channel'))) && keep(el)) { out.write(el + '\n'); n++; }
  });
  n += await X.writeProgrammes(want, out, keep);
  out.write('</tv>\n');
  await new Promise(r => out.end(r));
  fs.renameSync(F.epgOut + '.tmp', F.epgOut);
  log('guide programmes', n);
  pushAll();
}

// Free guides for channels the provider has no listings for, then logos
function needs() {
  const cc = new Set(); let local = false;
  for (const c of lineup.list) if (!c.guideOk || c.guideExt) { cc.add(c.country || 'uk'); if (c.country === 'us' && /\b[KW][A-Z]{2,3}\b/.test(String(c.rawName).toUpperCase())) local = true; }
  return { cc, local };
}
async function extrasStep(force, only) {
  const step = t => { state.step = t; };
  try {
    if (only !== 'logos') { const n = needs(); await X.updateGuides(cfg, n.cc, n.local, force, step); buildLineup(); }
    if (only !== 'guides') { await X.updateLogoIndex(cfg, force, step); if (await X.cacheLogos(lineup.list, cfg, step)) buildLineup(); else buildLineup(); }
  } catch (e) { log('extras', e.message); }
}

async function refresh(full) {
  if (state.busy) return;
  if (!cfg.server || !cfg.user) { state.error = 'Add your provider details in Settings first'; return; }
  if (vpnWait()) { state.error = 'Waiting for the VPN to connect: nothing is sent to your provider without it'; return; }
  state.busy = true; state.error = '';
  try {
    await fetchChannels();
    if (full !== false) { await fetchVod(); try { await Lw.update(false, t => { state.step = t; }); } catch (e) { log('originals', e.message); } vodBuild(); await fetchGuide(); await readGuideChannels(); }
    state.step = 'Building your channel list';
    buildLineup();
    await extrasStep(false);
    await writeGuide();
    cfg.lastRefresh = Date.now(); writeJSON(F.cfg, cfg); refreshFails = 0;
    state.step = '';
    log('refresh done', lineup.list.length, 'channels in the list');
  } catch (e) {
    state.error = String(e.message || e); state.step = ''; refreshFails++;
    log('refresh failed', state.error);
  } finally { state.busy = false; }
}

// Rebuild after an edit: quick (no downloads), then the guide file in the background.
let rebuildTimer = null;
function rebuildSoon() {
  if (items.length) { try { buildLineup(); } catch (e) { log('rebuild', e.message); } }   // the list changes straight away
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(async function go() {                                        // the guide file follows
    if (!items.length) return;
    if (state.busy) { rebuildTimer = setTimeout(go, 3000); return; }
    state.busy = true;
    try { await writeGuide(); if (cfg.logos !== false && await X.cacheLogos(lineup.list, cfg, t => { state.step = t; })) buildLineup(); } catch (e) { state.error = String(e.message || e); } finally { state.busy = false; state.step = ''; }
  }, 2500);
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
// ---------- smart tidy-ups ----------
function guideProposals() {
  if (!lineup) return [];
  const G = Object.entries(allGuide()).map(([id, v]) => ({ id, name: v.name, k: world.nkey(v.name), ik: world.nkey(id.replace(/^x:[^:]+:/, '').replace(/\.[a-z]{2,3}\d*$/i, '')), cc: v.cc !== undefined ? (v.cc === 'uk' ? 'uk' : v.cc) : (id.match(/\.([a-z]{2})$/i) || [, ''])[1].toLowerCase() }));
  const out = [];
  for (const c of lineup.list) {
    if (c.guideOk) continue;
    const ks = [world.nkey(c.name), world.nkey(c.rawName)].filter(x => x && x.length > 1);
    const cc = c.country === 'uk' ? ['uk', 'gb'] : [c.country];
    let best = null;
    for (const g of G) {
      let sc = 0;
      for (const k of ks) {
        for (const gk of [g.k, g.ik]) {
          if (!gk) continue;
          if (gk === k) sc = Math.max(sc, 100);
          else if (k.length >= 3 && gk.length >= 3 && (gk.startsWith(k) || k.startsWith(gk))) sc = Math.max(sc, 78 - Math.abs(gk.length - k.length) * 2);
          else if (k.length >= 4 && gk.includes(k)) sc = Math.max(sc, 62);
        }
      }
      if (!sc) continue;
      if (g.cc && cc.includes(g.cc)) sc += 15; else if (g.cc) sc -= 10;
      if (!best || sc > best.sc) best = { sc, g };
    }
    if (best && best.sc >= 60) out.push({ key: c.key, num: c.num, name: c.name, epg: best.g.id, guideName: best.g.name, sure: best.sc >= 95 });
  }
  return out;
}
function duplicates() {
  if (!lineup) return [];
  const m = new Map();
  for (const c of lineup.list) { const k = (c.country || 'uk') + '|' + world.nkey(c.name); (m.get(k) || m.set(k, []).get(k)).push(c); }
  return [...m.values()].filter(v => v.length > 1).map(v => { v.sort((a, b) => (b.guideOk - a.guideOk) || a.num - b.num);
    return { keep: { key: v[0].key, num: v[0].num, name: v[0].name }, drop: v.slice(1).map(c => ({ key: c.key, num: c.num, name: c.name })) }; });
}
function niceGroup(g, cc) {
  let s = world.clean(g).replace(/[|:]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/\b[a-z]/g, x => x.toUpperCase());
  if (!s) s = 'Other';
  return cc && cc !== 'uk' ? (world.COUNTRIES[cc] || [cc.toUpperCase()])[0] + ' · ' + s : s;
}
function providerGroups() {
  const inList = new Set(lineup ? lineup.list.map(c => c.key) : []);
  const m = new Map();
  for (const c of items) {
    const g = m.get(c.group) || m.set(c.group, { name: c.group, country: c._cc || world.country(c) || 'uk', total: 0, inList: 0, hidden: 0 }).get(c.group);
    g.total++; if (inList.has(c.key)) g.inList++; else if ((edits[c.key] || {}).hidden) g.hidden++;
  }
  return [...m.values()].sort((a, b) => a.country.localeCompare(b.country) || a.name.localeCompare(b.name));
}
function addProviderGroup(group) {
  const inList = new Set(lineup ? lineup.list.map(c => c.key) : []);
  const used = new Set(lineup ? lineup.list.map(c => c.num) : []);
  const best = new Map();
  for (const c of items) {
    if (c.group !== group || inList.has(c.key) || (edits[c.key] || {}).hidden) continue;
    const k = world.nkey(c.name) || c.key, sc = sky.quality(c, cfg.quality || 'hd', false);
    if (!best.has(k) || sc > best.get(k).sc) best.set(k, { c, sc });
  }
  let n = 0;
  for (const { c } of [...best.values()].sort((a, b) => a.c.name.localeCompare(b.c.name))) {
    c._cc = c._cc || world.country(c);
    const sg = world.suggest(c, cfg, used); if (!sg.num) continue;
    used.add(sg.num);
    edits[c.key] = Object.assign({}, edits[c.key], { num: sg.num, group: niceGroup(group, c._cc), name: world.clean(c.name) });
    if (sg.newBlock) { const S = world.settings(cfg); S[c._cc] = Object.assign({}, S[c._cc], { start: sg.newBlock }); cfg.countries = S; writeJSON(F.cfg, cfg); }
    n++;
  }
  writeJSON(F.edits, edits);
  return n;
}
function setNums(pairs) { for (const [k, n] of pairs) edits[k] = Object.assign({}, edits[k], { num: n }); writeJSON(F.edits, edits); }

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
    server: cfg.server, user: cfg.user, hasPass: !!cfg.pass, user2: cfg.user2 || '', hasPass2: !!cfg.pass2, region: cfg.region, quality: cfg.quality, ext: cfg.ext, refreshHours: cfg.refreshHours,
    token: cfg.token, lastRefresh: cfg.lastRefresh, busy: state.busy, step: state.step, error: state.error,
    counts: lineup ? { list: lineup.list.length, spare: lineup.spare.length, noGuide: lineup.list.filter(c => !c.guideOk).length, guide: Object.keys(guide).length, all: items.length } : null,
    extGuide: cfg.extGuide !== false, usLocal: cfg.usLocal !== false, logos: cfg.logos !== false, logoExtra: cfg.logoExtra !== false, guideDays: +cfg.guideDays || 7, extraGuides: cfg.extraGuides || [],
    watchdog: Object.assign({ on: cfg.watchdog !== false, alert: cfg.alertBuffer !== false }, WD.summary()),
    vpn: { on: !!(cfg.vpn && cfg.vpn.on), hasConf: !!(cfg.vpn && cfg.vpn.conf), up: VPN.st.up, connected: VPN.st.connected, hand: VPN.st.hand, exitIp: VPN.st.exitIp, endpoint: VPN.st.endpoint, err: VPN.st.err, rx: VPN.st.rx, tx: VPN.st.tx },
    ha: { on: HA.on(), alerts: cfg.alerts !== false, alertCheck: cfg.alertCheck !== false, notifyService: cfg.notifyService || 'script.notify_family' },
    share: { sync: cfg.sync !== false, sport: cfg.sport !== false, scoresAt: SP.st.at, scoresErr: SP.st.err, pages: Object.fromEntries((cfg.tvs || []).map(t => [t.id, tvPage[t.id] || null])) },
    vodPrep: { on: cfg.vodPrep !== false, posterMax: +cfg.posterMax || 3000, posters: VL.st.posters, details: VL.st.details, films: (VL.st.counts || {}).films || 0, series: (VL.st.counts || {}).series || 0, running: libJob, msg: VL.st.msg || '', at: cfg.libJobAt || 0 },
    check: { on: cfg.check !== false, hideDead: !!cfg.hideDead, running: C.st.running, done: C.st.done, total: C.st.total, msg: C.st.msg, t: C.st.t || 0, ok: C.st.ok || 0, swapped: C.st.swapped || 0, none: C.st.none || 0, blocked: !!C.st.blocked },
    ctlUrl: `/list/${cfg.token}/ctl`, tvSlugs: (cfg.tvs || []).map(t => [t.name, slug(t.name)]),
    tvs: (cfg.tvs || []).map(t => ({ id: t.id, name: t.name, ip: t.ip, main: t.main || 'a', on: t.on !== false, backups: tvBackups(t.id).slice(0, 14), status: P.status[t.id] || null })),
    guides: X.guideStatus(), logoInfo: X.logoStatus(lineup && lineup.list),
    version: lineup && lineup.version, regions: sky.UK_REGIONS, setupDone: !!cfg.setupDone || (!!cfg.server && !!lineup && !!cfg.lastRefresh),
    pair: { code: pairCode().code, until: pair.until },
    countries: countryState(),
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;

    // What the TVs load (needs the private key in the address)
    const lg = p.match(/^\/list\/([^/]+)\/logo\/([0-9a-f]{16})\.png$/);
    if (lg) { if (lg[1] !== cfg.token) return send(res, 403, 'text/plain', 'Wrong key'); return X.serveLogo(lg[2], res); }
    const vf = p.match(/^\/list\/([^/]+)\/(vod\.json\.gz|details\.json\.gz|poster\/([0-9a-f]{16})\.jpg)$/);
    if (vf) {
      if (vf[1] !== cfg.token) return send(res, 403, 'text/plain', 'Wrong key');
      const f = vf[3] ? VL.posterPath(vf[3]) : vf[2] === 'vod.json.gz' ? VL.files.cat : VL.files.detgz;
      if (!fs.existsSync(f)) return send(res, 404, 'text/plain', 'Not ready');
      res.writeHead(200, { 'Content-Type': vf[3] ? 'image/jpeg' : 'application/gzip', 'Cache-Control': vf[3] ? 'public, max-age=604800' : 'no-store', 'Access-Control-Allow-Origin': '*' });
      return fs.createReadStream(f).pipe(res);
    }
    const cj = p.match(/^\/list\/([^/]+)\/ctl$/);
    if (cj) {
      if (cj[1] !== cfg.token) return send(res, 403, 'text/plain', 'Wrong key');
      const b = req.method === 'POST' ? await body(req) : Object.fromEntries(u.searchParams);
      const want = String(b.tv || '').toLowerCase().trim(), cmd = String(b.cmd || b.do || 'status').toLowerCase().replace(/[^a-z]/g, ''), v = String(b.value != null ? b.value : b.v || '');
      const tvs = (cfg.tvs || []).filter(t => !want || t.name.toLowerCase() === want || t.id === want || slug(t.name) === slug(want));
      if (!tvs.length) return json(res, { ok: false, msg: 'No TV called ' + (b.tv || '') }, 404);
      const out = [];
      for (const tv of (want ? tvs.slice(0, 1) : tvs)) { try { out.push(JSON.parse(await P.get(tv, `/link?op=ctl&do=${encodeURIComponent(cmd)}&v=${encodeURIComponent(v)}`))); } catch (e) { out.push({ ok: false, tv: tv.name, msg: e.message }); } }
      setTimeout(() => { for (const tv of tvs) P.get(tv, '/org/page').then(t => { tvPage[tv.id] = Object.assign(JSON.parse(t), { at: Date.now() }); nowPlaying().catch(() => { }); }).catch(() => { }); }, 2500);
      return json(res, out.length === 1 ? out[0] : { ok: out.every(o => o.ok !== false), results: out });
    }
    const lj = p.match(/^\/list\/([^/]+)\/lib\.json$/);
    if (lj) { if (lj[1] !== cfg.token) return send(res, 403, 'text/plain', 'Wrong key'); return json(res, Lw.get() || {}); }
    const oj = p.match(/^\/list\/([^/]+)\/org\.json$/);
    if (oj) { if (oj[1] !== cfg.token) return send(res, 403, 'text/plain', 'Wrong key'); return json(res, vod.cats.length ? vodOut() : {}); }
    const m = p.match(/^\/list\/([^/]+)\/(playlist\.m3u|epg\.xml|version)$/);
    if (m) {
      if (m[1] !== cfg.token) return send(res, 403, 'text/plain', 'Wrong key');
      if (!lineup) return send(res, 503, 'text/plain', 'Not ready yet');
      const host = req.headers.host || `localhost:${PORT}`;
      if (m[2] === 'version') return json(res, { version: lineup.version, builtAt: lineup.builtAt, channels: lineup.list.length });
      if (m[2] === 'playlist.m3u') return send(res, 200, 'audio/x-mpegurl; charset=utf-8', makeM3U(lineup.list, `http://${host}/list/${cfg.token}/epg.xml`, `http://${host}/list/${cfg.token}`), { 'X-Nebula-List-Version': lineup.version });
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
    // the phone remote: the TV's own remote page, with its buttons passed to the TV through Home Assistant
    if (p === '/remote') {
      const tv = (cfg.tvs || []).find(t => t.id === u.searchParams.get('tv')) || (cfg.tvs || [])[0];
      if (!tv) return send(res, 404, 'text/html; charset=utf-8', '<p style="font-family:sans-serif">Add a TV under Setup → Send to TVs first.</p>');
      let html = ''; try { html = await P.get(tv, '/org/remotepage', 20000); } catch (e) { }
      if (!html || html.length < 60 || !/<html/i.test(html)) return send(res, 503, 'text/html; charset=utf-8', `<body style="background:#0b1226;color:#f4f6fb;font-family:sans-serif;padding:24px"><h3>${xesc(tv.name)} isn\u2019t answering</h3><p>Is it on, with Nebula TV (build 305 or later) opened since it started?</p></body>`);
      const shim = `<script>window.NEBR={api:function(o){return fetch('api/remote?tv=${encodeURIComponent(tv.id)}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(o)}).then(function(r){if(!r.ok)throw new Error('tv');return r.json()})}};</script>`;
      return send(res, 200, 'text/html; charset=utf-8', html.replace(/<head>/i, '<head>' + shim));
    }
    if (p === '/api/remote' && req.method === 'POST') {
      const tv = (cfg.tvs || []).find(t => t.id === u.searchParams.get('tv'));
      if (!tv) return json(res, { ok: false, msg: 'No such TV' }, 404);
      const b = await body(req);
      try {
        let r = JSON.parse(await P.post(tv, '/org/remote', Buffer.from(JSON.stringify(b))));
        for (let i = 0; r && r.pending && i < 40; i++) { await new Promise(z => setTimeout(z, 250)); r = JSON.parse(await P.get(tv, '/org/remoteres?id=' + encodeURIComponent(r.pending))); }
        return json(res, r && !r.pending ? r : { ok: false, msg: 'The TV took too long to answer' });
      } catch (e) { return json(res, { ok: false, msg: e.message }, 502); }
    }
    if (p === '/api/state') return json(res, publicState());
    if (p === '/api/config' && req.method === 'POST') {
      const b = await body(req);
      for (const k of ['server', 'user', 'region', 'quality', 'ext']) if (typeof b[k] === 'string') cfg[k] = b[k].trim();
      if (typeof b.pass === 'string' && b.pass) cfg.pass = b.pass;
      if (typeof b.user2 === 'string') { cfg.user2 = b.user2.trim(); if (!cfg.user2) cfg.pass2 = ''; }
      if (typeof b.pass2 === 'string' && b.pass2) cfg.pass2 = b.pass2;
      if (b.refreshHours) cfg.refreshHours = Math.max(2, Math.min(48, +b.refreshHours || 12));
      if (b.newToken) cfg.token = crypto.randomBytes(9).toString('base64url');
      if (b.newCode) pairCode(true);
      if ('setupDone' in b) cfg.setupDone = !!b.setupDone;
      for (const k of ['check', 'hideDead', 'vodPrep', 'sync', 'sport', 'alerts', 'alertCheck', 'watchdog', 'alertBuffer']) if (k in b) cfg[k] = !!b[k];
      if (typeof b.notifyService === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(b.notifyService.trim())) cfg.notifyService = b.notifyService.trim();
      if ('posterMax' in b) cfg.posterMax = Math.max(200, Math.min(10000, Math.round(+b.posterMax) || 3000));
      for (const k of ['extGuide', 'usLocal', 'logos', 'logoExtra']) if (k in b) cfg[k] = !!b[k];
      if ('guideDays' in b) cfg.guideDays = Math.max(1, Math.min(14, Math.round(+b.guideDays) || 7));
      if (Array.isArray(b.extraGuides)) cfg.extraGuides = b.extraGuides.map(x => String(x).trim()).filter(x => /^https?:\/\/\S+$/i.test(x)).slice(0, 6);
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
      const GA = allGuide();
      return json(res, { list: lineup.list.map(c => ({ key: c.key, num: c.num, country: c.country || 'uk', dtv: c.dtv || 0, name: c.name, rawName: c.rawName, skyName: c.skyName, group: c.group, logo: c.logoH ? `list/${cfg.token}/logo/${c.logoH}.png` : c.logo, epg: c.epg, guideOk: c.guideOk, guideAuto: c.guideAuto, guideExt: !!c.guideExt, dead: !!c.dead, manual: c.manual, alts: (lineup.alts[c.num] || []).length, guideName: c.epg && GA[c.epg] ? GA[c.epg].name + (c.guideExt ? ' (free guide)' : '') : '' })), spare: lineup.spare });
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
      for (const [id, v] of Object.entries(allGuide())) {
        const k = sky.key(v.name);
        if (!q || k.includes(q) || id.toLowerCase().includes(raw) || v.name.toLowerCase().includes(raw)) { out.push({ id, name: v.name }); if (out.length >= 40) break; }
      }
      return json(res, out);
    }
    if (p === '/api/test' && req.method === 'POST') {   // check a login without saving it
      const b = await body(req);
      try {
        const sv = String(b.server || cfg.server || '').trim().replace(/\/+$/, ''), us = String(b.user || (b.second ? cfg.user2 : cfg.user) || ''), pw = String(b.pass || (b.second ? cfg.pass2 : cfg.pass) || '');
        if (!/^https?:\/\//i.test(sv)) return json(res, { ok: false, msg: 'The server address should start with http:// or https://' });
        const r = await fetch(`${sv}/player_api.php?username=${encodeURIComponent(us)}&password=${encodeURIComponent(pw)}`, { headers: UA, signal: AbortSignal.timeout(20000) });
        const j = await r.json().catch(() => ({}));
        const ui = j.user_info || {};
        if (!r.ok || String(ui.auth) !== '1') return json(res, { ok: false, msg: 'The provider didn\u2019t accept that username and password' });
        return json(res, { ok: true, status: ui.status || '', exp: ui.exp_date ? +ui.exp_date * 1000 : 0, max: +ui.max_connections || 0 });
      } catch (e) { return json(res, { ok: false, msg: 'Couldn\u2019t reach that server' }); }
    }
    if (p === '/api/fix') return json(res, { guides: guideProposals(), dups: duplicates(), noGuide: lineup ? lineup.list.filter(c => !c.guideOk).length : 0 });
    if (p === '/api/applyguides' && req.method === 'POST') {
      const b = await body(req);
      const GA = allGuide();
      for (const x of b.items || []) if (x.key && x.epg && GA[x.epg]) edits[x.key] = Object.assign({}, edits[x.key], { epg: String(x.epg) });
      writeJSON(F.edits, edits); rebuildSoon(); return json(res, { ok: true });
    }
    if (p === '/api/hide' && req.method === 'POST') {
      const b = await body(req);
      for (const k of b.keys || []) edits[k] = Object.assign({}, edits[k], { hidden: true });
      writeJSON(F.edits, edits); rebuildSoon(); return json(res, { ok: true });
    }
    if (p === '/api/pgroups') return json(res, providerGroups());
    if (p === '/api/pgroup') {   // the channels in one provider group, with a suggested number for each one not in the list
      const g = u.searchParams.get('g'), used = new Set(lineup ? lineup.list.map(c => c.num) : []);
      const byKey = new Map(lineup ? lineup.list.map(c => [c.key, c]) : []);
      return json(res, items.filter(c => c.group === g).map(c => { const l = byKey.get(c.key);
        if (l) return { key: c.key, name: c.name, logo: c.logo, num: l.num, inList: true };
        c._cc = c._cc || world.country(c); const sg = world.suggest(c, cfg, used); if (sg.num) used.add(sg.num);
        return { key: c.key, name: c.name, logo: c.logo, suggest: sg.num, why: sg.why, hidden: !!(edits[c.key] || {}).hidden }; }));
    }
    if (p === '/api/addgroup' && req.method === 'POST') {
      const b = await body(req); const n = addProviderGroup(String(b.group || ''));
      rebuildSoon(); return json(res, { ok: true, added: n });
    }
    if (p === '/api/renumber' && req.method === 'POST') {
      const b = await body(req), g = String(b.group || ''); let n = Math.round(+b.start);
      if (!lineup || !n || n < 1 || n > 9999) return json(res, { ok: false, msg: 'Pick a start number from 1 to 9999' }, 400);
      const mine = lineup.list.filter(c => c.group === g).sort((a, b2) => a.num - b2.num);
      const other = new Set(lineup.list.filter(c => c.group !== g).map(c => c.num));
      const pairs = [];
      for (const c of mine) { while (other.has(n)) n++; pairs.push([c.key, n++]); }
      setNums(pairs); rebuildSoon(); return json(res, { ok: true, from: pairs.length ? pairs[0][1] : 0, to: n - 1 });
    }
    if (p === '/api/order' && req.method === 'POST') {   // drag inside a group: the group's numbers follow the new order
      const b = await body(req);
      if (!lineup || !Array.isArray(b.keys)) return json(res, { ok: false }, 400);
      const by = new Map(lineup.list.map(c => [c.key, c]));
      const list = b.keys.map(k => by.get(k)).filter(Boolean);
      const nums = list.map(c => c.num).sort((a, b2) => a - b2);
      setNums(list.map((c, i) => [c.key, nums[i]]).filter(([k, n]) => by.get(k).num !== n));
      rebuildSoon(); return json(res, { ok: true });
    }
    if (p === '/api/extras' && req.method === 'POST') {   // fetch free guides / logos again now
      const b = await body(req);
      if (state.busy || !lineup) return json(res, { ok: false, msg: 'Busy, try again in a minute' });
      state.busy = true;
      (async () => { try { await extrasStep(true, b.what); await writeGuide(); } catch (e) { state.error = String(e.message || e); } finally { state.busy = false; state.step = ''; } })();
      return json(res, { ok: true });
    }
    if (p === '/api/vpn' && req.method === 'POST') {   // the WireGuard file is kept in the add-on and never sent back
      const b = await body(req); cfg.vpn = cfg.vpn || {};
      if (typeof b.conf === 'string' && b.conf.trim()) { const e = VPN.check(b.conf); if (e) return json(res, { ok: false, msg: e }); cfg.vpn.conf = b.conf.trim(); }
      if ('on' in b) cfg.vpn.on = !!b.on;
      if (b.forget) { cfg.vpn = { on: false }; }
      writeJSON(F.cfg, cfg);
      const st2 = await VPN.apply(cfg);
      if (cfg.vpn.on && st2.connected && cfg.server && !state.busy) setTimeout(() => refresh(), 1000);
      return json(res, { ok: !cfg.vpn.on || st2.connected, msg: !cfg.vpn.on ? 'VPN off: the organiser uses your broadband directly' : st2.connected ? `Connected through ${st2.endpoint}${st2.exitIp ? ' (' + st2.exitIp + ')' : ''}` : (st2.err || 'Not connected yet: the organiser sends nothing to your provider until it is') });
    }
    if (p === '/api/check' && req.method === 'POST') {
      const b = await body(req);
      if (b.stop) { C.st.stop = true; return json(res, { ok: true }); }
      if (b.recheck) { runRecheck().catch(() => { }); return json(res, { ok: true }); }
      if (b.testAlert) { const ok = await HA.notify(cfg.notifyService || 'script.notify_family', '📺 Nebula Organiser', 'Test alert: alerts from the organiser reach you.'); return json(res, { ok, msg: ok ? 'Test alert sent' : 'Home Assistant didn\u2019t accept that: check the service name' }); }
      if (b.library) { if (libJob) return json(res, { ok: false, msg: 'Already getting posters and details' }); runLibJob(true); return json(res, { ok: true }); }
      if (C.st.running) return json(res, { ok: false, msg: 'A check is already running' });
      if (!lineup) return json(res, { ok: false, msg: 'No list yet' });
      runCheck(); return json(res, { ok: true });
    }
    if (p === '/api/vod') {
      if (req.method === 'POST') {
        const b = await body(req), v = vodCfg(), st = vodState();
        let hidden = new Set(st.filter(c => !c.shown).map(c => c.key));
        for (const k of b.hide || []) hidden.add(k);
        for (const k of b.show || []) hidden.delete(k);
        if (b.preset === 'english') hidden = new Set(st.filter(c => c.adult || !ENGLISH.has(c.country)).map(c => c.key));
        if (b.preset === 'noadult') for (const c of st) if (c.adult) hidden.add(c.key);
        if (b.preset === 'all') hidden = new Set(st.filter(c => c.adult).map(c => c.key));
        if (b.preset === 'none') hidden = new Set(st.map(c => c.key));
        if (b.rename && b.rename.key) { const l = String(b.rename.label || '').trim().slice(0, 60); if (l) v.renames[b.rename.key] = l; else delete v.renames[b.rename.key]; }
        if ('tidy' in b) v.tidy = !!b.tidy;
        if (Array.isArray(b.order)) { const rest = v.order.filter(k => !b.order.includes(k)); v.order = [...b.order.map(String), ...rest]; }
        v.hidden = [...hidden]; cfg.vod = v; writeJSON(F.cfg, cfg);
        vodBuild(); pushAll(1500);
      }
      return json(res, { cats: vodState(), movies: vod.movies || 0, series: vod.series || 0, t: vod.t, tidy: vodCfg().tidy });
    }
    if (p === '/api/tvs' && req.method === 'POST') {   // TVs the list is sent to
      const b = await body(req); cfg.tvs = cfg.tvs || [];
      if (b.add) {
        const ip = String(b.add.ip || '').trim(), key = String(b.add.key || '').trim();
        if (!/^(\d{1,3}\.){3}\d{1,3}$|^[a-z0-9.-]+$/i.test(ip) || !key) return json(res, { ok: false, msg: 'Type the TV\u2019s address and Nebula\u2019s control key' });
        const tv = { id: crypto.randomBytes(4).toString('hex'), name: String(b.add.name || 'TV').trim().slice(0, 40) || 'TV', ip, port: 8660, key, on: true };
        cfg.tvs.push(tv); writeJSON(F.cfg, cfg);
        if (lineup) { const st = await P.send(tv, pushCtx(), true);
          if (!st.ok && /key/.test(st.msg)) { cfg.tvs = cfg.tvs.filter(t => t.id !== tv.id); writeJSON(F.cfg, cfg); delete P.status[tv.id]; return json(res, { ok: false, msg: st.msg + '. Check the key and try again.' }); }
          return json(res, { ok: st.ok, msg: st.ok ? st.msg : st.msg + ' It\u2019s saved and will be sent when the TV can be reached.' }); }
        return json(res, { ok: true, msg: 'Saved: it will be sent once your list is ready' });
      }
      if (b.remove) { cfg.tvs = cfg.tvs.filter(t => t.id !== b.remove); writeJSON(F.cfg, cfg); return json(res, { ok: true }); }
      if (b.backup) { const tv = cfg.tvs.find(t => t.id === b.backup); if (!tv) return json(res, { ok: false }); try { await backupTv(tv); return json(res, { ok: true, msg: 'Backed up ' + tv.name }); } catch (e) { return json(res, { ok: false, msg: e.message }); } }
      if (b.restore && b.restore.id) {
        const tv = cfg.tvs.find(t => t.id === b.restore.id), f = path.join(BKDIR, b.restore.id, String(b.restore.file || '').replace(/[^0-9a-z.-]/gi, ''));
        if (!tv || !fs.existsSync(f)) return json(res, { ok: false, msg: 'That backup isn\u2019t there' });
        try { await P.put(tv, 'restore.json', fs.readFileSync(f), 'restore'); return json(res, { ok: true, msg: `Restoring ${tv.name}: Nebula restarts with that backup` }); } catch (e) { return json(res, { ok: false, msg: e.message }); }
      }
      if (b.main && b.main.id) { const tv = cfg.tvs.find(t => t.id === b.main.id); if (tv) { tv.main = b.main.v === 'b' ? 'b' : 'a'; writeJSON(F.cfg, cfg); if (lineup) { const st = await P.send(tv, pushCtx(), true); return json(res, { ok: st.ok, msg: st.msg }); } } return json(res, { ok: true }); }
      if (b.send) { const tv = cfg.tvs.find(t => t.id === b.send); if (!tv || !lineup) return json(res, { ok: false, msg: 'Nothing to send yet' }); const st = await P.send(tv, pushCtx(), true); return json(res, { ok: st.ok, msg: st.msg }); }
      return json(res, { ok: false }, 400);
    }
    if (p === '/api/logos') {
      const c = lineup && lineup.list.find(x => x.key === u.searchParams.get('key'));
      return json(res, c ? X.candidates(c) : []);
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
      const gi = groupRank;
      const firstNum = {}; if (lineup) for (const c of lineup.list) if (!(c.group in firstNum) || c.num < firstNum[c.group]) firstNum[c.group] = c.num;
      names.sort((a, b) => gi(a) - gi(b) || (firstNum[a] || 1e9) - (firstNum[b] || 1e9));
      return json(res, names.map(g => ({ name: g, count: count[g] || 0, custom: groups.custom.includes(g), sky: skyIndex(g) >= 0 })));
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
      for (const k of ['name', 'group', 'epg', 'logo']) if (k in b) { if (b[k] === '' || b[k] === null) delete e[k]; else e[k] = String(b[k]); }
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

// Straight after an update: fetch logos, free guides and film categories if they've never been fetched
setTimeout(async () => {
  if (state.busy || !lineup || !cfg.server) return;
  const li = X.logoStatus(lineup.list), needLogos = cfg.logos !== false && !li.tl, needGuides = cfg.extGuide !== false && !X.guideStatus().length && lineup.list.some(c => !c.guideOk), needVod = !vod.t || !VL.hasRaw(), needLib = !Lw.get();
  setTimeout(() => { if (!state.busy) { vodBuild(); pushAll(2000); } if (!cfg.libJobAt) runLibJob(true); }, 90000);
  if (!needLogos && !needGuides && !needVod && !needLib) return;
  state.busy = true;
  try { if (needVod) await fetchVod(); if (needLib) await Lw.update(true, t => { state.step = t; }).catch(() => { }); if (needLogos || needGuides) await extrasStep(false); await writeGuide(); } catch (e) { log('catch-up', e.message); } finally { state.busy = false; state.step = ''; }
}, 12000);

// Keep the list fresh
setInterval(() => { if (cfg.server && Date.now() - (cfg.lastRefresh || 0) > cfg.refreshHours * 3600e3) refresh(); }, 10 * 60e3);
setTimeout(() => { if (cfg.server && (!lineup || Date.now() - (cfg.lastRefresh || 0) > cfg.refreshHours * 3600e3)) refresh(); }, 5000);
