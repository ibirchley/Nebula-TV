// Live scores for Nebula's Sports centre, fetched here instead of on each TV (same sources and format as Nebula).
'use strict';
const COMP = require('./sport_comp');
const HOSTS = (process.env.SPORT_HOSTS || 'site.api.espn.com,site.web.api.espn.com').split(',');
const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 11; TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36' };
const TSDB = process.env.TSDB_BASE || 'https://www.thesportsdb.com/api/v1/json/123/';

function parse(j, comp) {   // the same shape Nebula's spcParse makes
  const [sport, lg, name, cat] = comp; const out = [];
  for (const e of j.events || []) {
    const c = (e.competitions && e.competitions[0]) || {}, cs = c.competitors || []; const st = e.status || c.status || {}, ty = st.type || {};
    const base = { id: sport + '/' + lg + '/' + e.id, eid: String(e.id), sport, lg, comp: name, cat, start: Date.parse(e.date), end: e.endDate ? Date.parse(e.endDate) : 0, state: ty.state || 'pre', clock: st.displayClock || '', detail: ty.shortDetail || ty.detail || '', name: e.name || e.shortName || '',
      tv: [...new Set([...(c.broadcasts || []).flatMap(b => b.names || []), ...(c.geoBroadcasts || []).map(b => b.media && b.media.shortName).filter(Boolean)])] };
    if (cs.length === 2 && cs.every(x => x.team)) {
      const h = cs.find(x => x.homeAway === 'home') || cs[0], a = cs.find(x => x.homeAway === 'away') || cs[1];
      const tm = x => ({ id: String(x.team.id || ''), name: x.team.displayName || x.team.name || '', short: x.team.shortDisplayName || x.team.name || '', abbr: x.team.abbreviation || '', logo: x.team.logo || '', color: x.team.color ? '#' + x.team.color : '' });
      out.push({ ...base, home: tm(h), away: tm(a), hs: h.score != null ? String(h.score) : '', as: a.score != null ? String(a.score) : '' });
    } else out.push(base);
  }
  return out;
}
async function sportsDb() {   // back-up for football when the scores service refuses
  const out = [], seen = new Set();
  for (const n of [0, 1]) {
    const d = new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const r = await fetch(TSDB + 'eventsday.php?d=' + d + '&s=Soccer', { headers: UA, signal: AbortSignal.timeout(20000) }); const j = await r.json();
    for (const e of (j && j.events) || []) {
      if (seen.has(e.idEvent)) continue; seen.add(e.idEvent);
      const st = String(e.strStatus || ''); const fin = /^(FT|AET|PEN|Match Finished)$/i.test(st), live = /^(1H|2H|HT|ET|BT|P|LIVE)$/i.test(st) || /^\d+'?$/.test(st);
      const start = Date.parse((e.strTimestamp || (e.dateEvent + 'T' + (e.strTime || '00:00:00'))).replace(/(\+00:00)?$/, '') + 'Z');
      out.push({ id: 'tsdb/' + e.idEvent, eid: String(e.idEvent), sport: 'soccer', lg: 'tsdb' + (e.idLeague || ''), comp: e.strLeague || 'Football', cat: 'football', start, end: 0, state: fin ? 'post' : live ? 'in' : 'pre', clock: live && /\d/.test(st) ? st : '', detail: fin ? 'FT' : live ? (st === 'HT' ? 'HT' : st) : '', name: e.strEvent || '', tv: [],
        home: { id: String(e.idHomeTeam || ''), name: e.strHomeTeam || '', short: e.strHomeTeam || '', abbr: '', logo: e.strHomeTeamBadge || '', color: '' }, away: { id: String(e.idAwayTeam || ''), name: e.strAwayTeam || '', short: e.strAwayTeam || '', abbr: '', logo: e.strAwayTeamBadge || '', color: '' },
        hs: e.intHomeScore != null ? String(e.intHomeScore) : '', as: e.intAwayScore != null ? String(e.intAwayScore) : '' });
    }
  }
  return out;
}
module.exports = function ({ log }) {
  const st = { at: 0, ev: [], busy: false, host: '', err: '' };
  async function load() {
    if (st.busy) return false; st.busy = true; const all = []; let ok = 0, err = '';
    const hosts = st.host ? [st.host, ...HOSTS.filter(h => h !== st.host)] : HOSTS;
    const one = async comp => { let e1; for (const h of hosts) { try { const r = await fetch(`${h.includes('://') ? h : 'https://' + h}/apis/site/v2/sports/${comp[0]}/${comp[1]}/scoreboard`, { headers: UA, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('HTTP ' + r.status); const j = await r.json(); st.host = h; return j; } catch (e) { e1 = e1 || e; } } throw e1; };
    const q = [...COMP];
    const work = async () => { while (q.length) { const c = q.shift(); try { all.push(...parse(await one(c), c)); ok++; } catch (e) { err = err || String(e.message || e); } } };
    try {
      await Promise.all([work(), work(), work(), work()]);
      if (!ok) { try { const x = await sportsDb(); if (x.length) { all.push(...x); ok = 1; err = ''; } } catch (e) { err = err || e.message; } }
      if (ok) { st.ev = all; st.at = Date.now(); st.err = ''; } else { st.err = err; log('live scores failed', err); }
    } finally { st.busy = false; }
    return !!ok;
  }
  return { load, st };
};
