// Which films and series are Netflix, Prime Video, Apple TV+, Disney+, HBO Max or Paramount+ originals,
// from Wikipedia's lists: the same pages and rules Nebula uses, done here so the TVs don't have to.
'use strict';
const fs = require('fs'), path = require('path');
const LIB_WIKI = {
  netflix: [['List of Netflix original films', 'List of Netflix original stand-up comedy specials'], ['List of Netflix original programming', 'List of ended Netflix original programming']],
  prime: [['List of Amazon Prime Video original films'], ['List of Amazon Prime Video original programming', 'List of ended Amazon Prime Video original programming']],
  apple: [['List of Apple TV+ original films', 'List of Apple TV original films'], ['List of Apple TV+ original programming', 'List of Apple TV original programming']],
  disney: [['List of Disney+ original films'], ['List of Disney+ original programming']],
  max: [['List of Max original films', 'List of HBO Max original films'], ['List of Max original programming', 'List of HBO Max original programming']],
  paramount: [['List of Paramount+ original films'], ['List of Paramount+ original programming']],
};
const WIKI = process.env.WIKI_API || 'https://en.wikipedia.org/w/api.php';
const UA = { 'User-Agent': 'NebulaOrganiser/1.10 (Home Assistant add-on; https://github.com/ibirchley/Nebula-TV)' };
const normT = t => String(t || '').toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function wikiPage(title) {
  const u = WIKI + '?action=parse&format=json&formatversion=2&redirects=1&prop=text%7Clinks&page=' + encodeURIComponent(title);
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(String(r.status));
  const j = await r.json(); if (j.error) return null;
  return { title: j.parse.title, html: j.parse.text || '', links: (j.parse.links || []).filter(l => l.exists !== false && (l.ns === 0 || l.ns === undefined)).map(l => l.title) };
}
// titles from the first italic name in each table row, with the first year in that row
function wikiTitles(html) {
  const out = [];
  for (const tb of html.split(/<table[^>]*class="[^"]*wikitable/).slice(1)) {
    const body = tb.split('</table>')[0];
    for (const row of body.split(/<tr[\s>]/).slice(1)) {
      const m = row.match(/<i>\s*(?:<a [^>]*>)?([^<]{2,120}?)(?:<\/a>)?\s*<\/i>/); if (!m) continue;
      const t = m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
      const txt = row.replace(/<[^>]+>/g, ' ');
      const y = (txt.slice(txt.indexOf(t) + t.length).match(/\b(19[5-9]\d|20[0-4]\d)\b/) || [])[1];
      out.push([t, y ? +y : 0]);
    }
  }
  return out;
}

module.exports = function ({ CACHE, log }) {
  const file = path.join(CACHE, 'lib_originals.json');
  let data = null; try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { }
  let busy = false;
  async function update(force, setStep) {
    if (busy) return false;
    if (!force && data && Date.now() - data.t < 20 * 3600e3) return false;
    busy = true; const out = { t: Date.now(), movie: {}, series: {} }; let n = 0;
    try {
      for (const [svc, [films, shows]] of Object.entries(LIB_WIKI)) for (const [kind, seeds] of [['movie', films], ['series', shows]]) {
        const done = new Set();
        for (const seed of seeds) {
          setStep && setStep(`Finding streaming originals (${svc})`);
          let p = null; try { p = await wikiPage(seed); } catch { }
          if (!p || done.has(p.title)) continue; done.add(p.title); const pages = [p];
          const base = p.title.replace(/\s*\(.*\)$/, '');
          for (const l of p.links) if (l.startsWith(base + ' (') && !done.has(l) && pages.length < 14) { await sleep(250); try { const q = await wikiPage(l); if (q && !done.has(q.title)) { done.add(q.title); pages.push(q); } } catch { } }
          for (const pg of pages) for (const [t, y] of wikiTitles(pg.html)) {
            const k = normT(t).replace(/^the /, ''); if (k.length < 2) continue;
            const a = out[kind][k] || (out[kind][k] = []); if (!a.some(x => x[0] === svc && x[1] === y)) { a.push([svc, y]); n++; }
          }
          await sleep(250);
        }
      }
    } finally { busy = false; }
    if (n > 50) { data = out; fs.writeFileSync(file, JSON.stringify(out)); log('streaming originals', n); return true; }
    log('streaming originals: too few found', n); return false;
  }
  return { update, get: () => data, busy: () => busy };
};
