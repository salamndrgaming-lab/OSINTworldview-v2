/**
 * Builds the Intelligence Link Graph snapshot from seeded data. Pure functions.
 *
 * Every link states its evidence: who/what, where, when and which source. "Why"
 * and "how" are not in these feeds, so they are never guessed here.
 */
import { readFileSync } from 'node:fs';
import { normalizeTheater, NON_THEATERS } from './theaters.mjs';

const NAME_TO_CODE = JSON.parse(readFileSync(new URL('../shared/country-names.json', import.meta.url), 'utf8'));

const pad = (s) => ` ${String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;
const slug = (s) => pad(s).trim().replace(/ /g, '-');

// Places that appear in headlines without their country.
const PLACES = {
  kyiv: 'UA', kiev: 'UA', kharkiv: 'UA', odesa: 'UA', odessa: 'UA', dnipro: 'UA', zaporizhzhia: 'UA', kherson: 'UA', lviv: 'UA', donetsk: 'UA', crimea: 'UA',
  moscow: 'RU', belgorod: 'RU', kursk: 'RU', kremlin: 'RU',
  gaza: 'PS', rafah: 'PS', 'khan younis': 'PS', 'west bank': 'PS',
  'tel aviv': 'IL', haifa: 'IL', jerusalem: 'IL', damascus: 'SY', aleppo: 'SY', baghdad: 'IQ', erbil: 'IQ',
  tehran: 'IR', isfahan: 'IR', sanaa: 'YE', hodeidah: 'YE', houthi: 'YE', houthis: 'YE', beirut: 'LB', khartoum: 'SD', darfur: 'SD',
  mogadishu: 'SO', kabul: 'AF', kashmir: 'IN', pyongyang: 'KP', beijing: 'CN', taipei: 'TW', tripoli: 'LY',
};
const DISPLAY = { US: 'United States', GB: 'United Kingdom', AE: 'United Arab Emirates', CD: 'DR Congo', CG: 'Republic of the Congo', KP: 'North Korea', KR: 'South Korea', PS: 'Palestinian Territories', CI: "Côte d'Ivoire", SA: 'Saudi Arabia' };
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countryLabel = (code) => DISPLAY[code] ?? regionNames.of(code) ?? code;

const TERMS = [...Object.entries(PLACES), ...Object.entries(NAME_TO_CODE)]
  .map(([name, code]) => [pad(name), code])
  .filter(([name]) => name.trim().length > 2) // "us", "uk": too ambiguous inside sentences
  .sort((a, b) => b[0].length - a[0].length);

/** All country codes named in a text, longest match first ("south sudan" is not "sudan"). */
export function countriesIn(text) {
  let hay = pad(text);
  const codes = [];
  for (const [term, code] of TERMS) {
    if (!hay.includes(term)) continue;
    hay = hay.replaceAll(term, ' | ');
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

const day = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : null);
const words = (s) => String(s ?? '').replace(/^(SEVERITY_LEVEL|UNREST_EVENT_TYPE|EVENT_TYPE)_/, '').replace(/_/g, ' ').toLowerCase();
const clip = (s, n) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

export function buildEntityGraph({ poi, forecasts, missiles, diseases, unrest } = {}, nowMs = Date.now()) {
  const nodes = new Map();
  const links = new Map();

  const addNode = (n) => { if (!nodes.has(n.id)) nodes.set(n.id, { source: 'seed', ...n }); return n.id; };
  const addLink = (source, target, type, weight, context) => {
    if (source === target) return;
    const key = `${source}>${target}`;
    const old = links.get(key);
    if (!old || old.weight < weight) links.set(key, { source, target, type, weight, context });
  };
  const country = (code) => {
    const id = `country-${code.toLowerCase()}`;
    if (!nodes.has(id)) {
      const label = countryLabel(code);
      addNode({ id, label, type: 'Country', code, source: 'reference' });
      const theater = normalizeTheater(code);
      if (!NON_THEATERS.has(theater)) {
        const regionId = addNode({ id: `region-${slug(theater)}`, label: theater, type: 'Region', source: 'reference' });
        addLink(id, regionId, 'IN_REGION', 1, `${label} is in ${theater}`);
      }
    }
    return id;
  };

  const people = [];
  for (const p of (poi?.persons ?? []).slice(0, 50)) {
    if (!p?.name || /deceased/i.test(p.role || '')) continue; // no "last seen" for the dead
    const former = /\b(former|ex)\b/i.test(p.role || '');
    const id = addNode({ id: `person-${slug(p.name)}`, label: p.name, type: 'Person', source: 'Tracked persons list', role: p.role || '', riskLevel: p.riskLevel, mentions: p.mentionCount || 0, lastSeen: nowMs });
    people.push({ id, name: p.name, terms: [p.name, p.name.split(/\s+/).at(-1)].filter((t) => t.length > 3).map(pad) });
    // The role names what they lead ("President of Russia"); the location is only where they were seen.
    const [led] = countriesIn(p.role);
    const leads = led && !former && /\b(president|prime minister|supreme leader|king|crown prince|chancellor)\b/i.test(p.role);
    if (led) addLink(id, country(led), leads ? 'LEADS' : former ? 'FORMERLY_LED' : 'HOLDS_ROLE_IN', leads ? 6 : former ? 2 : 4, `${p.name}: ${p.role}`);
    const [seen] = countriesIn(p.lastKnownLocation);
    // Without a real sighting the seed falls back to the country's capital; that is not evidence.
    if (seen && seen !== led && /^ai-/.test(p.locationSource || '')) addLink(id, country(seen), 'LOCATED_IN', 2, `${p.name} was last reported in ${p.lastKnownLocation}`);
  }

  for (const f of (forecasts?.forecasts ?? []).filter((x) => x.predictedLogFatalities > 0.5 && /^[A-Z]{2}$/.test(x.countryCode ?? '')).slice(0, 30)) {
    const v = f.predictedLogFatalities;
    const node = nodes.get(country(f.countryCode));
    node.riskLevel = v > 5 ? 'extreme' : v > 3 ? 'high' : v > 1 ? 'elevated' : 'moderate';
    node.source = 'VIEWS conflict forecast';
  }

  const addEvent = ({ id, title, kind, severity, at, sources, url, codes, place }) => {
    const src = (sources ?? []).filter(Boolean).join(', ') || 'unknown source';
    const evidence = [title ? `"${clip(title, 140)}"` : null, place ? `Where: ${place}` : null, day(at) ? `When: ${day(at)}` : null, `Source: ${src}`].filter(Boolean).join(' · ');
    addNode({ id, label: clip(title || `${kind} in ${place}`, 60), type: 'Event', subtype: kind, severity: words(severity), date: day(at), location: place || '', source: src, sourceUrl: url || undefined, lastSeen: at || nowMs });
    codes.forEach((code, i) => addLink(id, country(code), i === 0 ? 'OCCURRED_IN' : 'MENTIONS', i === 0 ? 5 : 2, `${i === 0 ? `${kind} in` : `${kind} report also names`} ${countryLabel(code)} · ${evidence}`));
    const hay = pad(title);
    for (const p of people) if (p.terms.some((t) => hay.includes(t))) addLink(p.id, id, 'NAMED_IN', 4, `${p.name} is named in this report · ${evidence}`);
  };
  // Same story from several outlets, or the same id twice, is one event.
  const seenTitles = new Set();
  const fresh = (list, days, time) => (list ?? []).filter((e) => {
    const t = Number(time(e));
    const key = slug(e.title).slice(0, 60);
    if (!key || seenTitles.has(key) || (t > 0 && nowMs - t > days * 86400_000)) return false;
    seenTitles.add(key);
    return true;
  }).sort((a, b) => time(b) - time(a));

  for (const e of fresh(missiles?.events, 7, (x) => x.timestamp).slice(0, 25)) {
    const where = countriesIn(e.locationName);
    addEvent({ id: `event-strike-${slug(e.title).slice(0, 60)}`, title: e.title, kind: `Reported ${words(e.eventType) || 'strike'}`, severity: e.severity, at: e.timestamp, sources: e.sources, url: e.sourceUrl, place: e.locationName, codes: [...new Set([...where, ...countriesIn(e.title)])].slice(0, 4) });
  }
  for (const e of fresh(diseases?.events, 90, (x) => x.timestamp).slice(0, 15)) {
    addEvent({ id: `event-disease-${slug(e.title).slice(0, 60)}`, title: e.title, kind: 'Disease outbreak', severity: e.severity, at: e.timestamp, sources: ['WHO'], url: e.sourceUrl, place: countriesIn(e.country).map(countryLabel)[0] ?? e.country, codes: [...new Set([...countriesIn(e.country), ...countriesIn(e.title)])].slice(0, 3) });
  }
  for (const e of fresh(unrest?.events, 14, (x) => x.occurredAt).slice(0, 25)) {
    const place = [...new Set([e.city, e.country])].filter(Boolean).join(', ');
    // GDELT counts news mentions of a place; only ACLED records confirmed events.
    const mediaOnly = (e.sources ?? []).join() === 'GDELT';
    addEvent({ id: `event-unrest-${slug(e.title).slice(0, 60)}`, title: e.title, kind: mediaOnly ? 'News coverage of unrest' : words(e.eventType) || 'unrest', severity: e.severity, at: e.occurredAt, sources: e.sources, place, codes: /^[A-Z]{2}$/.test(e.country ?? '') ? [e.country] : countriesIn(e.country).slice(0, 1) });
  }

  // An entity with no links tells the analyst nothing.
  const linked = new Set([...links.values()].flatMap((l) => [l.source, l.target]));
  const outNodes = [...nodes.values()].filter((n) => linked.has(n.id));
  const outLinks = [...links.values()];
  return { nodes: outNodes, links: outLinks, nodeCount: outNodes.length, linkCount: outLinks.length, builtAt: new Date(nowMs).toISOString(), source: 'seed-entity-graph' };
}
