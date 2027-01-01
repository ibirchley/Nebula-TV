// Sky (UK) numbering, ported from Nebula TV so a channel gets the same number here as in the app.
'use strict';
const { SKY_UK_DATA, UK_REGIONS, UK_REGION_TOKENS, BBC1_REG, UK_FAMILIES, NUMW } = require('./sky_data');

function key(s, camel) {
  s = String(s || '');
  if (camel) s = s.replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
  s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  for (let i = 0; i < 2; i++) s = s.replace(/^\s*[\[(|]?\s*(?:uk|gb|en|eng|united kingdom|british)\s*(?:[\])|:]|\s-\s|-)\s*/, '');
  s = s.replace(/[\[(]([^\])]*)[\])]/g, (m, x) => /\+\s*1/.test(x) ? ' +1 ' : ' ');
  s = s.replace(/\bplus\s*1\b/g, '+1 ').replace(/&/g, ' and ').replace(/\+\s*1\b/g, '+1 ');
  s = s.replace(/\b(uhd|fhd|hd|sd|4k|8k|hevc|h\.?26[45]|1080[pi]?|720p|576[pi]?|50\s?fps|60\s?fps|hdr|raw|vip|backup|bkp|alt|multi|uk|gb|eng|tv|channel|ch)\b/g, ' ');
  s = s.replace(/\b(one|two|three|four|five)\b/g, w => NUMW[w]);
  return s.replace(/[^a-z0-9+]/g, '');
}

let INDEX = null;
function index() {
  if (INDEX) return INDEX;
  const exact = new Map(), names = new Map();
  for (const line of SKY_UK_DATA.split('\n')) {
    const p = line.split('|').map(x => x.trim());
    const n = parseInt(p[0], 10);
    if (!n || !p[1]) continue;
    names.set(n, p[1]);
    for (const a of [p[1], ...(p[2] || '').split(',')]) { const k = key(a); if (k && !exact.has(k)) exact.set(k, n); }
  }
  for (const [r, n] of Object.entries(BBC1_REG)) if (!names.has(n)) names.set(n, 'BBC One ' + ((UK_REGIONS.find(x => x[0] === r) || [, ''])[1]));
  if (!names.has(968)) names.set(968, 'BBC Two Wales');
  if (!names.has(969)) names.set(969, 'BBC Two NI');
  INDEX = { exact, names };
  return INDEX;
}

function match(c, region) {
  const I = index();
  const keys = [key(c.name), c.tvgId ? key(c.tvgId.replace(/\.[a-z]{2,3}$/i, ''), true) : ''].filter(Boolean);
  for (const k of keys) {
    if (I.exact.has(k)) { const n = I.exact.get(k); return [[n, n <= 103 ? 70 : 50]]; }
    for (const [base, num] of UK_FAMILIES) {
      if (k.length > base.length && k.startsWith(base)) {
        const reg = UK_REGION_TOKENS[k.slice(base.length)];
        if (reg) {
          const out = [[num, 40 + (reg === region ? 60 : reg === 'eng' && !['scot', 'wales', 'ni'].includes(region) ? 35 : 0)]];
          if (base === 'bbc1' && BBC1_REG[reg]) out.push([BBC1_REG[reg], 50]);
          if (base === 'bbc2' && reg === 'wales') out.push([968, 50]);
          if (base === 'bbc2' && reg === 'ni') out.push([969, 50]);
          return out;
        }
      }
    }
    if (k.endsWith('+1')) {
      const b = k.slice(0, -2);
      if (I.exact.has(b)) { const n = I.exact.get(b) + 100; if (n >= 200 && n < 300 && I.names.has(n)) return [[n, 45]]; }
    }
  }
  return [];
}

function quality(c, q, hasGuide) {
  const n = String(c.name || '').normalize('NFKD').toLowerCase();
  const uhd = /\b(uhd|4k|2160p?)\b/.test(n), fhd = /\b(fhd|1080[pi]?)\b/.test(n), hd = /\bhd\b|\b720p\b/.test(n), sd = /\b(sd|576[pi]?|480p)\b/.test(n);
  let s = q === 'uhd' ? (uhd ? 30 : fhd ? 25 : hd ? 20 : sd ? 0 : 12) : q === 'sd' ? (sd ? 30 : hd ? 15 : fhd ? 10 : uhd ? 0 : 20) : (fhd ? 30 : hd ? 28 : uhd ? 15 : sd ? 5 : 20);
  if (/\b(backup|bkp|alt|test)\b/.test(n)) s -= 15;
  if (hasGuide) s += 8;
  return s;
}

function genre(n) {
  return n < 200 ? 'Entertainment' : n < 300 ? '+1 Channels' : n < 350 ? 'Movies' : n < 400 ? 'Music' : n < 500 ? 'Sports' : n < 580 ? 'News' : n < 600 ? 'Religion' : n < 660 ? 'Kids' : n < 700 ? 'Shopping' : n < 800 ? 'International' : n >= 950 ? 'Regional' : 'Other';
}

/**
 * items: [{key,name,tvgId,logo,group}]  edits: {key:{num,name,group,hidden,epg}}
 * Returns {lineup:[{...item,num,name,group,skyName,auto}], spare:[items not in the lineup], alts:Map(num->[keys])}
 */
function build(items, opts, edits, guideIds) {
  const region = opts.region || 'wm', q = opts.quality || 'hd';
  const I = index();
  const cands = new Map(), unmatched = [];
  for (const c of items) {
    const e = edits[c.key] || {};
    if (e.hidden) { unmatched.push(c); continue; }
    const m = e.num ? [[+e.num, 1000]] : match(c, region);
    if (!m.length) { unmatched.push(c); continue; }
    const sc = quality(c, q, !!(c.tvgId && guideIds && guideIds.has(c.tvgId))) - (opts.dead && opts.dead.has(c.key) ? 400 : 0);   // a version that didn't play loses to one that did
    for (const [n, s] of m) { if (!cands.has(n)) cands.set(n, []); cands.get(n).push({ c, score: s + sc }); }
  }
  const used = new Set(), lineup = [], alts = new Map();
  for (const n of [...cands.keys()].sort((a, b) => a - b)) {
    const list = cands.get(n).filter(x => !used.has(x.c.key)).sort((a, b) => b.score - a.score);
    if (!list.length) continue;
    if (opts.blocked && opts.blocked.has(n) && list[0].score < 1000) continue;
    const ch = list[0].c;
    used.add(ch.key);
    alts.set(n, list.map(x => x.c.key));
    const e = edits[ch.key] || {};
    lineup.push({
      ...ch, num: n, rawName: ch.name, skyName: I.names.get(n) || '',
      name: e.name || I.names.get(n) || ch.name,
      group: e.group || genre(n),
      manual: !!e.num,
    });
  }
  const spare = items.filter(c => !used.has(c.key));
  return { lineup, spare, alts };
}

module.exports = { key, match, build, genre, index, quality, UK_REGIONS };
