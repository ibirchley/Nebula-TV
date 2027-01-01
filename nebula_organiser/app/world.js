// USA (DirecTV numbers + 1000) and other countries (their own blocks from 2000), kept clear of Sky's numbers.
'use strict';
const sky = require('./sky');

// ---------- which country a channel is from ----------
const COUNTRIES = {
  us: ['USA', ['us', 'usa', 'united states', 'america', 'american']],
  ca: ['Canada', ['ca', 'can', 'canada', 'canadian']],
  ie: ['Ireland', ['ie', 'irl', 'ire', 'ireland', 'irish', 'eire']],
  au: ['Australia', ['au', 'aus', 'australia', 'australian']],
  nz: ['New Zealand', ['nz', 'new zealand']],
  za: ['South Africa', ['za', 'south africa']],
  in: ['India', ['in', 'ind', 'india', 'indian', 'hindi']],
  pk: ['Pakistan', ['pk', 'pak', 'pakistan']],
  fr: ['France', ['fr', 'fra', 'france', 'french']],
  de: ['Germany', ['de', 'ger', 'germany', 'german', 'deutschland']],
  es: ['Spain', ['es', 'esp', 'spain', 'spanish']],
  it: ['Italy', ['it', 'ita', 'italy', 'italian']],
  nl: ['Netherlands', ['nl', 'netherlands', 'dutch', 'holland']],
  pt: ['Portugal', ['pt', 'por', 'portugal', 'portuguese']],
  pl: ['Poland', ['pl', 'pol', 'poland', 'polish']],
  tr: ['Turkey', ['tr', 'tur', 'turkey', 'turkish']],
  ar: ['Arabic', ['ar', 'arab', 'arabic']],
  mx: ['Mexico', ['mx', 'mex', 'mexico']],
  br: ['Brazil', ['br', 'bra', 'brazil']],
  uk: ['UK', ['uk', 'gb', 'united kingdom', 'british', 'england', 'scotland', 'wales', 'northern ireland']],
};
const CODE = new Map(), WORD = new Map();
for (const [c, [, ws]] of Object.entries(COUNTRIES)) for (const w of ws) { (w.length <= 3 ? CODE : WORD).set(w, c); WORD.set(w, c); }
const norm = s => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const PREFIX = /^\s*[\[(|]?\s*([a-z]{2,3}|united states|united kingdom|new zealand|south africa)\s*(?:[\])|:]|\s[-|]\s?|-)/;

function country(c) {
  const n = norm(c.name), g = norm(c.group);
  let m = n.match(PREFIX); if (m && WORD.has(m[1])) return WORD.get(m[1]);
  m = g.match(PREFIX); if (m && WORD.has(m[1])) return WORD.get(m[1]);
  const first = (g.match(/[a-z]+(?: [a-z]+)?/) || [''])[0];
  for (const w of [first, first.split(' ')[0]]) if (w && w.length > 3 && WORD.has(w)) return WORD.get(w);
  const w1 = first.split(' ')[0]; if (['us', 'usa', 'uk', 'gb', 'ca', 'ie', 'irl', 'au', 'aus', 'nz'].includes(w1) && /^\W*[a-z]{2,3}\b\W/.test(g)) return CODE.get(w1);
  for (const w of g.split(/[^a-z]+/)) if (w.length > 3 && WORD.has(w)) return WORD.get(w);
  return '';
}

// Name without country, quality or feed words, so "US: FOX News Channel HD (East)" -> "foxnews"
function nkey(s) {
  s = norm(s);
  for (let i = 0; i < 2; i++) { const m = s.match(PREFIX); if (m && WORD.has(m[1])) s = s.slice(m[0].length); }
  s = s.replace(/\((?:e|east|w|west|pacific)\)/g, ' ').replace(/\b(the|east|eastern|west|pacific|feed|network)\b/g, ' ');
  return sky.key(s);
}
// "IE: RTÉ One HD" -> "RTÉ One"
function clean(s) {
  s = String(s || '');
  for (let i = 0; i < 2; i++) { const m = norm(s).match(PREFIX); if (m && WORD.has(m[1])) s = s.slice(m[0].length); else break; }
  return s.replace(/[\[(](?:uhd|fhd|hd|sd|4k|hevc|h\.?26[45]|1080[pi]?|720p)[\])]/gi, ' ').replace(/\b(uhd|fhd|hd|sd|4k|8k|hevc|h\.?26[45]|1080[pi]?|720p|50\s?fps|60\s?fps|hdr|raw|vip|backup|bkp)\b/gi, ' ').replace(/\s{2,}/g, ' ').replace(/^[\s|:\-]+|[\s|:\-]+$/g, '') || String(s).trim();
}
const isWest = s => /\((?:w|west|pacific)\)|\b(west|pacific)\b/i.test(norm(s));

// ---------- DirecTV (satellite, English channels) — checked against DirecTV's 2026 lineup ----------
// number|name|other names people use
const DTV = `2|CBS|cbs east,cbs national
4|NBC|nbc east,nbc national
5|FOX|fox east,fox national
7|ABC|abc east,abc national
9|MyNetworkTV|my network tv,mytv
11|The CW|cw
13|PBS|pbs national
77|MeTV|me tv
80|Cozi TV|cozi
81|GRIT|
82|Bounce TV|bounce
83|GREAT|
84|Start TV|
85|True CRMZ|
86|MovieSphere Gold|
88|ION Mystery|
189|Kids Mix Channel|
202|CNN|cnn usa
204|HLN|headline news,cnn headline news
206|ESPN|
207|ESPNEWS|espn news
208|ESPNU|espn u
209|ESPN2|espn 2
211|NFL RedZone|redzone,nfl red zone
212|NFL Network|nfl
213|MLB Network|mlb
214|RACER Network|racer
215|NHL Network|nhl
216|NBA TV|nba
217|Tennis Channel|tennis
218|GOLF Channel|golf
219|FS1|fox sports 1,fox sports one
221|CBS Sports Network|cbs sports,cbssn
223|Celebrity Shopping|
226|Shop LC|
228|GEM Shopping Network|
229|HGTV|home and garden,home & garden tv
230|Magnolia Network|magnolia,diy
231|Food Network|food
232|Cooking Channel|cooking
233|Game Show Network|gsn,game show
235|Tastemade|
236|E!|e entertainment,e! entertainment,e
237|Bravo|
238|REELZ|
239|SundanceTV|sundance
240|HSN|
241|Paramount Network|paramount,spike
242|USA Network|usa
244|Syfy|sci fi,scifi
245|TNT|tnt east
246|truTV|tru tv
247|TBS|
248|FX|fx east
249|Comedy Central|comedy
251|Oxygen True Crime|oxygen
252|Lifetime|
253|LMN|lifetime movie network,lifetime movies
254|AMC|
256|TCM|turner classic movies
258|FX Movie Channel|fxm,fx movie
259|FXX|
260|WE tv|we,wetv
261|Discovery Life|
264|BBC America|bbca
265|A&E|a and e,ae
266|fyi|
267|EarthX|
269|HISTORY Channel|history
271|VICE|vice tv,viceland
272|Logo|
273|Pop TV|pop
274|Ovation|
276|National Geographic|nat geo,natgeo,national geographic channel
277|Travel Channel|travel
278|Discovery|discovery channel
279|OWN|oprah winfrey network,own oprah winfrey
280|TLC|
281|Discovery Turbo|
282|Animal Planet|
283|Nat Geo WILD|national geographic wild,natgeo wild
284|Science|science channel
285|Investigation Discovery|id,investigation discovery id
286|Destination America|
287|American Heroes Channel|ahc
288|PBS Kids|
289|Disney Junior|disney jr
290|Disney Channel|disney
292|Disney XD|
293|BabyFirst TV|baby first
294|Discovery Family Channel|discovery family
295|MeTV Toons|
296|Cartoon Network|cartoon network east,cn
298|Boomerang|
299|Nickelodeon|nick,nickelodeon nick at nite,nick at nite
301|Nick Jr.|nick jr,nickjr
302|Nicktoons|
303|TeenNick|teen nick
304|TV Land|
305|ION Television|ion,ion tv
307|NewsNation|news nation,wgn america
308|LooLoo Kids|
310|HSN2|
311|Freeform|
312|Hallmark Channel|hallmark
313|Jewelry TV|
314|Family Movie Classics|fmc
315|QVC2|
317|QVC|
318|QVC3|
320|Scientology Network|
322|NHK|nhk world
323|FETV|
324|In Touch +|
326|Great American Family|gac family
327|CMT|
328|TV One|
329|BET|
330|BET HER|
331|MTV|
332|MTV2|
333|IFC|
334|Revolt|
335|VH1|
336|MTV Classic|
338|UPTV|up tv,up
339|Fuse|
340|AXS TV|axs
342|TheGrio|
343|i24 News|
344|SonLife Broadcasting Network|sonlife
345|RFD-TV|rfd
346|BBC News|bbc world news
347|The First|
348|Free Speech TV|
349|Newsmax|
350|C-SPAN|cspan
351|C-SPAN2|cspan2
353|Bloomberg TV|bloomberg
354|Cheddar News|cheddar
355|CNBC|
356|MS NOW|msnbc,ms now
357|CNBC World|
358|CNN International|
359|FOX Business Network|fox business
360|FOX News Channel|fox news
361|AccuWeather|
362|Weather Channel|weather,the weather channel,twc
363|FOX Weather|
364|INSP|
365|GOD TV|
366|Victory|
367|World Harvest Television|wht
368|Hope Channel|
369|Daystar|
370|EWTN|
371|TBN Inspire|
372|Trinity Broadcasting Network|tbn
373|Word Network|
374|BYUtv|byu
375|Blossom|
376|CTN|
377|TCT Network|tct
378|NRB|
379|Living Faith Network|
380|IMPACT|
381|ASPiRE|aspire
382|Comedy TV|
383|Justice Central|
385|Heroes & Icons|heroes and icons,h and i
386|FM2|
387|Recipe TV|
388|JBS|
501|HBO|hbo east
502|HBO Hits|hbo 2,hbo2
503|HBO Drama|hbo signature
504|HBO West|
506|HBO Comedy|
509|HBO Movies|
511|HBO Latino|
515|Cinemax|cinemax east,max
517|Cinemax Hits|
519|Cinemax Action|
520|Cinemax Classics|
523|Cinemax (more)|
525|STARZ|starz east
527|STARZ Kids & Family|starz kids
528|STARZ Comedy|
529|STARZ Edge|
530|STARZ in Black|
531|STARZ Cinema|
535|STARZ ENCORE|encore
537|STARZ ENCORE Classic|
538|STARZ ENCORE Westerns|
539|STARZ ENCORE Suspense|
540|STARZ ENCORE Black|
541|STARZ ENCORE Action|
542|STARZ ENCORE Family|
545|Paramount+ with SHOWTIME|showtime,showtime east,paramount+ showtime,paramount plus with showtime
547|SHOWTIME 2|showtime2
548|SHOxBET|
549|SHOWTIME EXTREME|
550|SHOWTIME SHOWCASE|
551|SHOWTIME NEXT|
553|The Movie Channel|tmc
555|The Movie Channel Xtra|tmc xtra
556|FLIX|
558|MGM+|mgm plus,epix
559|MGM+ Hits|epix 2,mgm plus hits
560|MGM+ MARQUEE|
561|Lionsgate Collection|
563|So Yummy|
564|Hallmark Family|hallmark drama
565|Hallmark Mystery|hallmark movies and mysteries,hallmark movies & mysteries
566|HDNet Movies|
567|Tribeca Festival+|
568|Sony Movies|
570|Smithsonian Channel|smithsonian
571|Crime & Investigation|crime and investigation,crime+investigation
573|ShortsTV|
602|FanDuel TV|tvg
603|Cowboy Channel|
604|Pursuit|
605|Sportsman Channel|
606|Outdoor Channel|
610|Big Ten Network|btn,big ten
611|SEC Network|sec
612|ACC Network|acc
618|FS2|fox sports 2
623|Next Level Sports|
625|Willow|willow cricket
626|Willow 2|
628|NESN|
630|NBC Sports Boston|
631|YES Network|yes
634|MSG|
635|MSG SportsNet|msg plus
639|SNY|
640|MASN|
642|Monumental Sports Network|
645|BravesVision|
659|SportsNet Pittsburgh|
662|MLB Cleveland Guardians|
663|Detroit SportsNet|
664|Marquee Sports Network|marquee
665|Chicago Sports Network|
670|MLB Milwaukee Brewers|
672|MLB St. Louis Cardinals|
674|Space City Home Network|
675|NBA Oklahoma City Thunder|
677|Texas Rangers|
681|Altitude Sports|altitude
683|MLB Colorado Rockies|
686|MLB Arizona Diamondbacks|
687|MLB Seattle Mariners|
688|NHL Kraken|
690|Spectrum SportsNet Los Angeles|spectrum sportsnet la
691|Spectrum SportsNet|
692|Angels Broadcast Television|
694|MLB San Diego Padres|
696|NBC Sports Bay Area|
698|NBC Sports California|`;

const US_GENRE = n => n < 100 ? 'Local & free' :
  [202, 204, 307, 322, 343, 346, 347, 348, 349, 350, 351, 353, 354, 355, 356, 357, 358, 359, 360, 361, 362, 363].includes(n) ? 'News' :
  (n >= 205 && n <= 221) || (n >= 600 && n < 700) ? 'Sports' :
  (n >= 288 && n <= 303) || n === 189 || n === 308 ? 'Kids' :
  (n >= 500 && n < 570) || [256, 258, 314, 86].includes(n) ? 'Movies & premium' :
  [261, 267, 269, 276, 278, 281, 282, 283, 284, 285, 286, 287, 570, 571].includes(n) ? 'Documentaries' :
  [327, 331, 332, 334, 335, 336, 339, 340].includes(n) || n >= 799 ? 'Music' :
  [223, 226, 228, 240, 310, 313, 315, 317, 318].includes(n) ? 'Shopping' :
  (n >= 365 && n <= 381) || [320, 344].includes(n) ? 'Faith' : 'Entertainment';

let DI = null;
function dtv() {
  if (DI) return DI;
  const exact = new Map(), names = new Map();
  for (const line of DTV.split('\n')) {
    const [n0, name, al] = line.split('|'); const n = +n0;
    names.set(n, name);
    for (const a of [name, ...(al || '').split(',')]) { const k = nkey(a); if (k && !exact.has(k)) exact.set(k, n); }
  }
  return (DI = { exact, names });
}

// Channels people expect first in each country's block
const FIRST = {
  ie: ['rte1', 'rte2', 'virginmedia1', 'tg4', 'virginmedia2', 'virginmedia3', 'rtenews', 'rtejr', 'oireachtas', 'rte1+1', 'rte2+1', 'virginmedia1+1'],
  ca: ['cbc', 'ctv', 'global', 'citytv', 'ctv2', 'cbcnews', 'ctvnews', 'cp24', 'tsn1', 'tsn2', 'tsn3', 'tsn4', 'tsn5', 'sportsnet', 'sportsnetone', 'sportsnet360', 'sportsnetontario', 'sportsnetpacific'],
  au: ['abc', 'sbs', '7', 'seven', '9', 'nine', '10', 'ten', 'abcnews', 'sbsviceland', '7two', '7mate', '9gem', '9go', '10bold', '10peach'],
  nz: ['tvnz1', 'tvnz2', 'three', 'eden', 'bravo', 'duke', 'sky', 'prime', 'maoritv'],
};

const US_START = 1000, US_EXTRA = 1900;
function defaults() {
  return { us: { on: true, start: US_START, extras: false }, ie: { on: true, start: 2001 }, ca: { on: true, start: 2101 }, au: { on: true, start: 2201 }, nz: { on: true, start: 2301 } };
}
function settings(cfg) {
  const d = defaults(), s = Object.assign({}, d, cfg.countries || {});
  for (const k of Object.keys(s)) s[k] = Object.assign({}, d[k] || { on: false, start: 0 }, s[k]);
  s.us.start = US_START;
  return s;
}
// A country's numbers run from its start up to just before the next block
function blockEnd(code, S) {
  const st = S[code].start; if (code === 'us') return 1999;
  let end = 9999;
  for (const [k, v] of Object.entries(S)) if (k !== code && v.start > st && v.start - 1 < end) end = v.start - 1;
  return Math.min(end, 9999);
}

/**
 * items: foreign channels with no number of their own. used: numbers already taken.
 * Returns {lineup, spare, alts}
 */
function build(items, cfg, edits, guideIds, used) {
  const S = settings(cfg), q = cfg.quality || 'hd', D = dtv();
  const byC = {};
  for (const c of items) (byC[c._cc] = byC[c._cc] || []).push(c);
  const lineup = [], alts = new Map(), taken = new Set();
  const place = (c, n, group, name, extra) => { used.add(n); taken.add(c.key); const e = edits[c.key] || {};
    lineup.push(Object.assign({ ...c, num: n, rawName: c.name, skyName: '', name: e.name || name || c.name, group: e.group || group, manual: false, country: c._cc }, extra || {})); };
  const score = c => sky.quality(c, q, !!(c.tvgId && guideIds && guideIds.has(c.tvgId))) - (cfg.dead && cfg.dead.has(c.key) ? 400 : 0);

  for (const [cc, list] of Object.entries(byC)) {
    const st = S[cc]; if (!st || !st.on || !st.start) continue;
    const label = (COUNTRIES[cc] || [cc.toUpperCase()])[0];
    if (cc === 'us') {
      const cands = new Map(), rest = [];
      for (const c of list) {
        const n = D.exact.get(nkey(c.name));
        if (n == null) { rest.push(c); continue; }
        const s = score(c) - (isWest(c.name) && !/west/i.test(D.names.get(n)) ? 12 : 0);
        (cands.get(n) || cands.set(n, []).get(n)).push({ c, s });
      }
      for (const n of [...cands.keys()].sort((a, b) => a - b)) {
        const num = US_START + n; if (used.has(num)) continue;
        const L = cands.get(n).sort((a, b) => b.s - a.s);
        place(L[0].c, num, 'USA · ' + US_GENRE(n), D.names.get(n), { dtv: n });
        alts.set(num, L.map(x => x.c.key));
      }
      if (st.extras) {
        let n = US_EXTRA; const seen = new Set();
        for (const c of rest.sort((a, b) => score(b) - score(a))) {
          const k = nkey(c.name); if (seen.has(k)) continue; seen.add(k);
          while (used.has(n) && n <= 1999) n++; if (n > 1999) break;
          place(c, n, 'USA · More', clean(c.name)); n++;
        }
      }
      continue;
    }
    // Other countries: one of each channel (best picture), the main ones first, then A–Z
    const groups = new Map();
    for (const c of list) { const k = nkey(c.name); if (!k) continue; (groups.get(k) || groups.set(k, []).get(k)).push(c); }
    const first = FIRST[cc] || [];
    const fi = k => { let i = first.indexOf(k); if (i < 0) i = first.findIndex(f => f.length > 2 && k.startsWith(f)); return i; };
    const keys = [...groups.keys()].sort((a, b) => { const ia = fi(a), ib = fi(b);
      if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib); return a.localeCompare(b); });
    let n = st.start; const end = blockEnd(cc, S);
    for (const k of keys) {
      while (used.has(n) && n <= end) n++; if (n > end) break;
      const L = groups.get(k).sort((a, b) => score(b) - score(a));
      place(L[0], n, label, clean(L[0].name));
      alts.set(n, L.map(x => x.key)); n++;
    }
  }
  return { lineup, taken, alts };
}

// Suggest a free number for a channel that isn't in the list, never one of Sky's
function suggest(c, cfg, used) {
  const S = settings(cfg), cc = c._cc || country(c), I = sky.index();
  const free = (from, to) => { for (let n = from; n <= to; n++) if (!used.has(n) && !I.names.has(n)) return n; return 0; };
  if (cc === 'us') { const n = dtv().exact.get(nkey(c.name)); if (n != null && !used.has(US_START + n)) return { num: US_START + n, why: `DirecTV ${n}` }; return { num: free(US_EXTRA, 1999) || free(1000, 1999), why: 'USA' }; }
  if (cc && cc !== 'uk' && S[cc] && S[cc].start) return { num: free(S[cc].start, blockEnd(cc, S)), why: (COUNTRIES[cc] || [cc])[0] };
  if (cc && cc !== 'uk') { // a country with no block yet: next empty hundred from 2400
    const starts = Object.values(S).map(v => v.start).filter(Boolean); let st = 2401; while (starts.some(x => Math.abs(x - st) < 100)) st += 100;
    return { num: free(st, st + 99), why: (COUNTRIES[cc] || [cc])[0], newBlock: st };
  }
  const m = sky.match(c, cfg.region || 'wm'); if (m.length && !used.has(m[0][0])) return { num: m[0][0], why: 'Sky number' };
  const g = norm(c.group + ' ' + c.name);
  const R = /news/.test(g) ? [500, 579] : /sport/.test(g) ? [400, 499] : /movie|film|cinema/.test(g) ? [300, 349] : /kid|child|cartoon/.test(g) ? [600, 659] : /music|radio/.test(g) ? [350, 399] : /docu|history|nature|science/.test(g) ? [100, 199] : [800, 949];
  return { num: free(R[0], R[1]) || free(800, 949), why: 'next free number, not a Sky one' };
}

module.exports = { US_GENRE, country, nkey, clean, build, suggest, settings, blockEnd, COUNTRIES, dtv };
