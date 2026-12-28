// Turns GDELT's 15-minute event files into map events. Pure logic, no I/O.
// GDELT is machine-coded from news reports: it says what was reported, not what was confirmed.

/** Countries with ongoing armed conflict, in GDELT's FIPS codes. Checked 2026-12. */
const CONFLICT_ZONES = new Set(['UP', 'RS', 'IS', 'GZ', 'WE', 'LE', 'SY', 'YM', 'IR', 'IZ', 'SU', 'OD', 'BM', 'CG', 'ML', 'UV', 'NG', 'NI', 'SO', 'ET', 'ER', 'AF', 'PK', 'LY', 'CT', 'CD', 'CM', 'MZ', 'HA', 'RW']);
const ARMED = new Set(['MIL', 'REB', 'INS', 'SEP', 'UAF', 'SPY']);

// Order matters: the first match wins, so the most specific wording comes first.
const WORDS = [
  ['nuclear', /\b(chemical (weapon|attack)|nerve agent|dirty bomb|nuclear (strike|test|weapon))/],
  ['airdefence', /\b(intercept\w*|shoots? down|shot down|downed|air defen[cs]es?|iron dome|patriot (missile|system|batter)\w*)\b/],
  ['drone', /\b(drones?|uavs?|shahed|fpv|quadcopters?|droni|drohnen?|drones)\b/],
  ['missile', /\b(missiles?|ballistic|rockets?|himars|iskander|misiles?|rakete\w*)\b/],
  ['airstrike', /\b(air ?strikes?|air ?raids?|warplanes?|bombardments?|glide bombs?|bombardeos?|fighter jets?)\b/],
  ['bombing', /\b(car bomb\w*|suicide bomb\w*|roadside bomb\w*|bomb(ing|ings|s|ed)?|ieds?|explosions?|blasts?|landmines?)\b/],
  ['artillery', /\b(shell(ing|ed|s)|artillery|mortars?|howitzers?)\b/],
  ['naval', /\b(warships?|aircraft carriers?|carrier (strike )?group|frigates?|destroyers?|submarines?|navy|naval|blockade)\b/],
  ['armor', /\b(battle tanks?|tanks|armou?red (vehicles?|column|brigade))\b/],
  ['territory', /\b(captur(e|es|ed)|seiz(e|es|ed)|recaptur\w+|occup(y|ied|ation)|advances?|retak(e|es|en))\b/],
  ['troops', /\b(troops?|soldiers? deploy\w*|deploys?|deployment|battalions?|brigades?|reinforcements?|mobili[sz]\w+)\b/],
  ['battle', /\b(clash(es)?|gun ?battles?|firefights?|fighting|offensive|ambush\w*|raids?|militants?|insurgents?|gunmen)\b/],
];

const CODES = [
  ['nuclear', /^204/], ['drone', /^1952/], ['airstrike', /^195/], ['artillery', /^194/], ['bombing', /^183/],
  ['naval', /^191/], ['territory', /^192/], ['atrocity', /^20[0-3]/], ['assassination', /^18[56]/],
  ['ceasefire', /^196/], ['troops', /^15[024]/], ['battle', /^19/],
];

/** Codes worth reading at all. Everything else (talks, aid, protests, police) is ignored. */
const RELEVANT = /^(15[024]|18[356]|19|20)/;
const NOISE = /\b(movie|film|trailer|review|game|games|nfl|nba|nhl|mlb|football|soccer|cricket|rugby|basketball|hockey|playoffs?|quarterback|coach|season|recipe|celebrit\w+|box office|netflix|anniversary|history|museum|wwii|world war|holiday|christmas|stocks?|shares|horoscope|police officer|shoplift\w*|fireworks?)\b/;

const LABELS = {
  drone: 'Drone attack', missile: 'Missile or rocket fire', airstrike: 'Airstrike', airdefence: 'Air defence', artillery: 'Shelling',
  battle: 'Ground fighting', bombing: 'Bombing or explosion', troops: 'Troop movement', armor: 'Armour', naval: 'Naval activity',
  territory: 'Territory taken', atrocity: 'Mass violence', assassination: 'Targeted killing', ceasefire: 'Ceasefire violation', nuclear: 'Chemical or nuclear',
};

/** "…/2026/12/27/russian-drone-attack-hits-odesa-2387.html" -> "Russian drone attack hits odesa" */
export function headlineFromUrl(url) {
  let path;
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return ''; }
  const best = path.split('/').map((seg) => seg.replace(/\.\w{2,5}$/, '').split(/[-_+ ]+/)
    .filter((w) => w && !/^\d{5,}$/.test(w) && !/^(?=.*\d)[a-z0-9]{8,}$/i.test(w)))
    .sort((a, b) => b.length - a.length)[0] ?? [];
  if (best.length < 4) return '';
  while (best.length > 4 && /^(\d+|html?|id|n|a|article)$/i.test(best[best.length - 1])) best.pop();
  const text = best.join(' ').toLowerCase();
  return (text[0].toUpperCase() + text.slice(1)).slice(0, 140);
}

export function classify(code, headline) {
  const text = headline.toLowerCase();
  const byWord = WORDS.find(([, re]) => re.test(text))?.[0];
  const byCode = CODES.find(([, re]) => re.test(code))?.[0];
  return { type: byWord ?? byCode, byWord: Boolean(byWord) };
}

const stamp = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +(s.slice(8, 10) || 0), +(s.slice(10, 12) || 0));

/** One tab-separated GDELT 2.0 row to an event, or null if it is not a located, recent, armed event. */
export function parseRow(line) {
  const c = line.split('\t');
  if (c.length < 61 || !RELEVANT.test(c[26])) return null;
  const geoType = Number(c[51]);
  if (geoType !== 3 && geoType !== 4) return null; // only city-level places; a country's middle is not a location
  const lat = Number(c[56]);
  const lon = Number(c[57]);
  if (!c[56] || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const reported = stamp(c[59]);
  if (reported - stamp(c[1]) > 3 * 86400_000) return null; // a new article about an old event
  const headline = headlineFromUrl(c[60]);
  if (NOISE.test(headline.toLowerCase())) return null;
  const { type, byWord } = classify(c[26], headline);
  if (!type) return null;
  const armed = [c[12], c[13], c[22], c[23]].some((t) => ARMED.has(t));
  const zone = CONFLICT_ZONES.has(c[53]);
  // In a war zone the code is enough. Elsewhere the headline must say so and an armed group be named.
  if (zone ? !(byWord || armed) : !(byWord && armed)) return null;
  let domain = '';
  try { domain = new URL(c[60]).hostname.replace(/^www\./, ''); } catch { return null; }
  return {
    id: `g${c[0]}`, type, lat: Number(lat.toFixed(3)), lon: Number(lon.toFixed(3)),
    place: c[52].split(',').map((s) => s.trim()).filter((s, i, a) => s && a.indexOf(s) === i).join(', '),
    title: headline || `${LABELS[type]} reported near ${c[52].split(',')[0]}`,
    time: reported, reports: Number(c[33]) || 1, links: [{ domain, url: c[60] }],
    ...((c[6] || c[16]) && { actors: [c[6], c[16]].filter(Boolean).map((s) => s[0] + s.slice(1).toLowerCase()).join(' / ') }),
  };
}

/** Same kind of event, same place, within six hours: one marker with several sources. */
export function mergeEvents(events, now, { maxAge = 48 * 3600_000, limit = 800 } = {}) {
  const groups = new Map();
  const seen = new Set();
  for (const e of [...events].sort((a, b) => b.time - a.time)) {
    if (now - e.time > maxAge || seen.has(e.id)) continue;
    seen.add(e.id);
    const key = `${e.type}:${e.lat.toFixed(1)}:${e.lon.toFixed(1)}`;
    const near = groups.get(key)?.find((g) => g.time - e.time < 6 * 3600_000);
    if (!near) { groups.set(key, [...(groups.get(key) ?? []), { ...e, links: [...e.links] }]); continue; }
    const fresh = e.links.filter((l) => !near.links.some((x) => x.domain === l.domain));
    // Repeats from the same outlet are not extra confirmation.
    near.reports = Math.max(near.reports, e.reports);
    near.links = [...near.links, ...fresh].slice(0, 6);
    if (/ reported near /.test(near.title) && !/ reported near /.test(e.title)) near.title = e.title;
  }
  return [...groups.values()].flat().sort((a, b) => b.time - a.time).slice(0, limit);
}

/** The 15-minute file names still missing, newest first. */
export function missingFiles(latest, have, count = 96) {
  const out = [];
  const t = stamp(latest);
  for (let i = 0; i < count; i++) {
    const name = new Date(t - i * 900_000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
    if (!have.has(name)) out.push(name);
  }
  return out;
}
