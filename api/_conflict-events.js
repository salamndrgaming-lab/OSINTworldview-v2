// Turns GDELT's 15-minute event files into map events. Pure logic, no I/O.
// GDELT is machine-coded from news reports: it says what was reported, not what was confirmed.

/** Countries with ongoing armed conflict, in GDELT's FIPS codes. Checked 2026-12. */
const CONFLICT_ZONES = new Set(['UP', 'RS', 'IS', 'GZ', 'WE', 'LE', 'SY', 'YM', 'IR', 'IZ', 'SU', 'OD', 'BM', 'CG', 'ML', 'UV', 'NG', 'NI', 'SO', 'ET', 'ER', 'AF', 'PK', 'LY', 'CT', 'CD', 'CM', 'MZ', 'HA', 'RW']);
const ARMED = new Set(['MIL', 'REB', 'INS', 'SEP', 'UAF', 'SPY']);

// Order matters: the first match wins, so the most specific wording comes first.
const WORDS = [
  ['nuclear', /\b(chemical (weapon|attack)s?|nerve agent|dirty bomb|nuclear (strike|test)s?)\b/],
  ['airdefence', /\b(intercept\w*|shoots? down|shot down|downed|downs|air defen[cs]es?|iron dome)\b/],
  ['drone', /\b(drones?|uavs?|shahed|fpv|quadcopters?)\b/],
  ['missile', /\b(missiles?|ballistic|rockets?|himars|iskander)\b/],
  ['bombing', /\b(car bomb\w*|suicide bomb\w*|roadside bomb\w*|ieds?|explosions?|blasts?|landmines?|bomb (attack|blast|kills)\w*)\b/],
  ['airstrike', /\b(air ?strikes?|air ?raids?|warplanes?|bombards?|bombardments?|glide bombs?|bombings?|bombs|fighter jets?)\b/],
  ['artillery', /\b(shelling|shelled|shells|artillery|mortars?|howitzers?)\b/],
  ['assassination', /\b(assassinat\w*|(kills?|killed|targets?|targeted|eliminat\w+)( \w+){0,3} (commander|chief|leader|official|general))\b/],
  ['atrocity', /\b(massacre\w*|behead\w*|mass (grave|killing|execution)s?|ethnic cleansing)\b/],
  ['ceasefire', /\b(ceasefire|truce)( \w+){0,2} (violat\w+|breach\w*)|\b(violat\w+|breach\w*)( \w+){0,3} (ceasefire|truce)\b/],
  ['airstrike', /\b(strikes? (on|in|inside|near|kills?|hits?|targets?|destroys?)|strikes|struck)\b/],
  ['naval', /\b(warships?|aircraft carriers?|carrier (strike )?group|frigates?|destroyers?|submarines?|navy|naval|blockade)\b/],
  ['armor', /\b(battle tanks?|tanks|armou?red (vehicles?|column|brigade))\b/],
  ['territory', /\b(capture[sd]?|seize[sd]?|recaptur\w+|retak(e|es|en)|retook|overr(a|u)n)\b/],
  ['troops', /\b(troops?|soldiers|forces|battalions?|brigades?)\b.*\b(deploy\w*|sen(t|ds?)|mass(ing|ed)?|withdr\w+|arriv\w+|reinforc\w+|cross(es|ed)?|enter(s|ed)?|pull(s|ed)? (out|back))\b|\b(deploy(s|ed|ing)?|sends?|mass(es|ing)|withdraws?|reinforc\w+)\b.*\b(troops?|soldiers|forces|battalions?|brigades?)\b/],
  ['battle', /\b(clash(es)?|gun ?battles?|firefights?|fighting|offensive|ambush\w*|raids?|militants?|insurgents?|gunmen|attacks?)\b/],
];

const CODES = [
  ['nuclear', /^204/], ['drone', /^1952/], ['airstrike', /^195/], ['artillery', /^194/], ['bombing', /^183/],
  ['naval', /^191/], ['territory', /^192/], ['atrocity', /^20[0-3]/], ['assassination', /^18[56]/],
  ['ceasefire', /^196/], ['troops', /^15[024]/], ['battle', /^19/],
];

/** Codes worth reading at all. Everything else (talks, aid, protests, police) is ignored. */
const RELEVANT = /^(15[024]|18[356]|19|20)/;
const NOISE = /\b(movie|film|trailer|review|game|games|nfl|nba|nhl|mlb|football|soccer|cricket|rugby|basketball|hockey|playoffs?|quarterback|coach|season|recipe|celebrit\w+|box office|netflix|anniversary|history|museum|wwii|world war|holiday|christmas|stocks?|shares|horoscope|police officer|shoplift\w*|fireworks?|cocaine|arrests?|(general|labou?r|workers?|nurses?|teachers?|hunger|lightning|rail|transit) strikes?|opinion|explained|explainer|quiz|podcast|gallons|diesel|smuggl\w+|drugs?)\b/;
/** Talk about what might happen, or commentary, is not an event. */
const NOT_YET = /\b(warns?|warned|warnings?|speculation|fears?|possible|could|may|might|imminent|hints?|hinted|threat|threatens?|vows?|appoints?|perceived|live|why|reveals?|voices? concern|calls? for|urges?|what|how)\b/;
/** GDELT sometimes reads weapon and group names as towns. */
const NOT_A_PLACE = /^(kinzhal|iskander|kremlin|hezbollah|hizballah|shahed|patriot|himars|hamas|wagner|azov battalion)\b|^volyn, tul/i;
/** A code alone counts only if the headline is plainly about armed conflict. */
const CONFLICT_CONTEXT = /\b(war|wars|kill\w*|dead|attack\w*|strike\w*|fight\w*|troops?|soldiers?|army|military|forces|rebels?|militants?|hezbollah|hamas|houthis?|idf|rsf|m23|al shabaab|boko haram|isis|front ?line|offensive|battle\w*)\b/;

const LABELS = {
  drone: 'Drone attack', missile: 'Missile or rocket fire', airstrike: 'Air or missile strike', airdefence: 'Air defence', artillery: 'Shelling',
  battle: 'Ground fighting', bombing: 'Bombing or explosion', troops: 'Troop movement', armor: 'Armour', naval: 'Naval activity',
  territory: 'Territory taken', atrocity: 'Mass violence', assassination: 'Targeted killing', ceasefire: 'Ceasefire violation', nuclear: 'Chemical or nuclear',
};

/** "…/2026/12/27/russian-drone-attack-hits-odesa-2387.html" -> "Russian drone attack hits odesa" */
export function headlineFromUrl(url) {
  let path;
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return ''; }
  const best = path.split('/').map((seg) => seg.replace(/\.\w{2,5}$/, '').split(/[-_+. ]+/)
    .filter((w) => w && !/^\d{5,}$/.test(w) && !/^(?=.*\d)(?=.*[a-z])[a-z0-9]{6,}$/i.test(w)))
    .sort((a, b) => b.length - a.length)[0] ?? [];
  // Leading dates and article numbers are not part of the headline.
  const lead = /^(?:(19|20)\d\d \d{1,2} \d{1,2} |\d{4,} )+/.exec(`${best.join(' ')} `)?.[0].trim().split(' ').length ?? 0;
  best.splice(0, lead);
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

/**
 * How well a place matches its headline. One story often names several places (who attacked, who
 * commented, what was hit). 5+: the town is named. 2-4: only its country is. 0: neither.
 */
export function placeFit(headline, fullName) {
  const full = ` ${headline.toLowerCase()} `;
  const parts = fullName.toLowerCase().split(',').map((s) => s.trim());
  const stem = (name) => name.replace(/[^a-z ]/g, '').replace(/^(al|as|the) /, '').slice(0, 5).trim();
  const score = (name, base) => {
    const s = stem(name);
    if (s.length < 3) return 0;
    // "Russian drones hit…", "Israel strikes Lebanon": those name the attacker, not the place hit.
    // Dropping such phrases leaves only mentions of the country as a location. A named town always counts.
    const text = base > 2 ? full : full
      .replace(new RegExp(`\\b${s}\\w*(an|li|ni|qi|di|ish|ese)( \\w+){0,2} (strikes?|airstrikes?|attacks?|drones?|missiles?|artillery|raids?|shelling|bombings?)\\b`, 'g'), ' ')
      .replace(new RegExp(`\\b${s}\\w*( (forces|army|military|says it|says|officials))? (strikes|kills|killed|pounds|hits|bombs|targets|targeted|attacks|launch\\w*|fires|steps up|signals|announces|carri\\w+|accuses)\\b`, 'g'), ' ');
    if (!new RegExp(`\\b${s}`).test(text)) return 0;
    // "strike near the Lebanese capital", "attacks on Kyiv": the place acted upon.
    const target = new RegExp(`\\b(in|on|near|at|over|inside|into|towards?|across|hits?|strikes|pounds|rocks?)( \\w+){0,2} ${s}`).test(text);
    return base + (target ? 2 : 0);
  };
  return Math.max(score(parts[0], 5), score(parts[parts.length - 1], 2));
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
  if (NOISE.test(headline.toLowerCase()) || NOT_YET.test(headline.toLowerCase())) return null;
  if (NOT_A_PLACE.test(c[52])) return null;
  const { type, byWord } = classify(c[26], headline);
  if (!type || (!byWord && (type === 'troops' || !CONFLICT_CONTEXT.test(headline.toLowerCase())))) return null;
  const armed = [c[12], c[13], c[22], c[23]].some((t) => ARMED.has(t));
  const zone = CONFLICT_ZONES.has(c[53]);
  // In a war zone the code is enough. Elsewhere the headline must say so and an armed group be named.
  if (zone ? !(byWord || armed) : !(byWord && armed)) return null;
  const fit = headline ? placeFit(headline, c[52]) : 1;
  if (fit === 0) return null; // the headline is about somewhere else
  let domain = '';
  try { domain = new URL(c[60]).hostname.replace(/^www\./, ''); } catch { return null; }
  return {
    id: `g${c[0]}`, type, lat: Number(lat.toFixed(3)), lon: Number(lon.toFixed(3)),
    place: c[52].split(',').map((s) => s.trim()).filter((s, i, a) => s && a.indexOf(s) === i).join(', '),
    fit,
    title: headline || `${LABELS[type]} reported near ${c[52].split(',')[0]}`,
    time: reported, reports: Number(c[33]) || 1, links: [{ domain, url: c[60] }],
    ...((c[6] || c[16]) && { actors: [c[6], c[16]].filter(Boolean).map((s) => s[0] + s.slice(1).toLowerCase()).join(' / ') }),
  };
}

const joinLinks = (a, b) => [...a, ...b.filter((l) => !a.some((x) => x.domain === l.domain))].slice(0, 6);

/** Same kind of event, same place, within six hours: one marker with several sources. */
export function mergeEvents(events, now, { maxAge = 48 * 3600_000, limit = 800 } = {}) {
  // Keep one place per story: the best match, then the most reported.
  const stories = new Map();
  for (const e of events) {
    const key = `${e.type}:${e.title}`;
    const best = stories.get(key);
    if (!best || e.fit > best.fit || (e.fit === best.fit && e.reports > best.reports)) {
      stories.set(key, best ? { ...e, links: joinLinks(e.links, best.links) } : e);
    } else if (best) best.links = joinLinks(best.links, e.links);
  }
  const groups = new Map();
  const seen = new Set();
  for (const e of [...stories.values()].sort((a, b) => b.time - a.time)) {
    if (now - e.time > maxAge || seen.has(e.id)) continue;
    seen.add(e.id);
    const key = `${e.type}:${e.lat.toFixed(1)}:${e.lon.toFixed(1)}`;
    const near = groups.get(key)?.find((g) => g.time - e.time < 6 * 3600_000);
    if (!near) { groups.set(key, [...(groups.get(key) ?? []), { ...e, links: [...e.links] }]); continue; }
    // Repeats from the same outlet are not extra confirmation.
    near.reports = Math.max(near.reports, e.reports);
    near.links = joinLinks(near.links, e.links);
    near.fit = Math.max(near.fit, e.fit);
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
