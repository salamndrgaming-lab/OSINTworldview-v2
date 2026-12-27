/**
 * Geography normaliser: maps ISO2 codes, country names, region slugs and
 * coordinates to one shared set of theater names, so signals from different
 * feeds ("UA", "Ukraine", "ukraine-russia", 50.4/30.5) land in the same bucket.
 */
import { readFileSync } from 'node:fs';

const COUNTRY_NAMES = JSON.parse(
  readFileSync(new URL('../shared/country-names.json', import.meta.url), 'utf8'),
);

/** Buckets that are not a place. Composite escalation must never use them. */
export const NON_THEATERS = new Set(['Global', 'Global Markets', 'Other']);

const THEATER_CODES = {
  'Eastern Europe': 'UA RU BY MD PL RO BG HU SK CZ LT LV EE GE AM AZ',
  'Western Europe': 'GB IE FR DE NL BE LU CH AT IT ES PT DK NO SE FI IS GR MT CY AL RS HR SI BA ME MK XK VA SM MC AD LI',
  'Middle East': 'IL PS IR IQ SY LB YE SA AE QA KW BH OM JO TR EG',
  'East Asia': 'CN TW HK MO JP KR KP MN',
  'Southeast Asia': 'PH VN TH MY SG ID MM KH LA BN TL',
  'South Asia': 'IN PK BD LK NP BT MV AF',
  'Central Asia': 'KZ UZ TM KG TJ',
  'North Africa': 'LY DZ TN MA EH',
  'Sub-Saharan Africa': 'SD SS ET ER SO DJ KE UG TZ RW BI CD CG CF CM TD NE NG ML BF MR SN GM GN GW SL LR CI GH TG BJ GA GQ ST CV AO ZM ZW MW MZ MG NA BW ZA LS SZ KM SC MU',
  'Latin America': 'MX GT HN SV NI CR PA BZ CU HT DO JM TT BS BB CO VE EC PE BO BR PY UY AR CL GY SR PR',
  'North America': 'US CA GL',
  Oceania: 'AU NZ PG FJ SB VU NC WS TO',
};

const CODE_TO_THEATER = Object.fromEntries(
  Object.entries(THEATER_CODES).flatMap(([theater, codes]) => codes.split(' ').map((c) => [c, theater])),
);

// Regions, seas and slugs that are not countries. Checked before country names.
const REGION_TERMS = [
  ['global markets', 'Global Markets'],
  ['red sea', 'Red Sea'], ['gulf of aden', 'Red Sea'], ['bab el mandeb', 'Red Sea'],
  ['persian gulf', 'Persian Gulf'], ['strait of hormuz', 'Persian Gulf'],
  ['south china sea', 'East Asia'], ['taiwan strait', 'East Asia'],
  ['indo pacific', 'East Asia'], ['black sea', 'Eastern Europe'],
  ['eastern europe', 'Eastern Europe'], ['western europe', 'Western Europe'],
  ['northern europe', 'Western Europe'], ['balkans', 'Western Europe'],
  ['middle east', 'Middle East'], ['levant', 'Middle East'], ['gaza', 'Middle East'],
  ['west bank', 'Middle East'], ['southeast asia', 'Southeast Asia'],
  ['east asia', 'East Asia'], ['south asia', 'South Asia'], ['central asia', 'Central Asia'],
  ['north korea', 'East Asia'], ['south korea', 'East Asia'], ['korea', 'East Asia'],
  ['north africa', 'North Africa'], ['east africa', 'Sub-Saharan Africa'],
  ['sahel', 'Sub-Saharan Africa'], ['latin america', 'Latin America'],
  ['north america', 'North America'], ['europe', 'Western Europe'],
  ['arctic', 'Arctic'], ['global', 'Global'], ['worldwide', 'Global'],
];

const pad = (s) => ` ${String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

// Longest name first so "papua new guinea" wins over "guinea".
const COUNTRY_TERMS = Object.entries(COUNTRY_NAMES)
  .filter(([, code]) => CODE_TO_THEATER[code])
  .map(([name, code]) => [pad(name), CODE_TO_THEATER[code]])
  .sort((a, b) => b[0].length - a[0].length);
const PADDED_REGION_TERMS = REGION_TERMS.map(([t, theater]) => [pad(t), theater]);

/** Text or ISO2 code to theater. Returns 'Other' for unknown places, 'Global' for empty input. */
export function normalizeTheater(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return 'Global';
  if (/^[A-Z]{2}$/.test(text)) return CODE_TO_THEATER[text] || 'Other';
  const hay = pad(text);
  for (const [term, theater] of PADDED_REGION_TERMS) if (hay.includes(term)) return theater;
  for (const [term, theater] of COUNTRY_TERMS) if (hay.includes(term)) return theater;
  return 'Other';
}

// [south, north, west, east, theater]. First match wins; approximate by design.
const BOXES = [
  [38.9, 44, 43.5, 50.5, 'Eastern Europe'], // South Caucasus
  [12, 16, 42, 63, 'Middle East'],
  [16, 42, 36, 63, 'Middle East'],
  [22, 42, 26, 36, 'Middle East'],
  [41.2, 60, 22, 50, 'Eastern Europe'],
  [49, 55, 14.2, 27, 'Eastern Europe'],
  [45.8, 49, 16.9, 27, 'Eastern Europe'],
  [50, 70, 27, 60, 'Eastern Europe'],
  [36, 72, -25, 27, 'Western Europe'],
  [17, 37, -17, 26, 'North Africa'],
  [-36, 22, -19, 52, 'Sub-Saharan Africa'],
  [5, 37, 63, 92, 'South Asia'],
  [35, 55, 46, 87, 'Central Asia'],
  [5, 22, 109.5, 118.5, 'East Asia'], // South China Sea
  [22, 54, 87, 150, 'East Asia'],
  [-11, 22, 92, 141, 'Southeast Asia'],
  [-50, 0, 110, 180, 'Oceania'],
  [24, 84, -170, -52, 'North America'],
  [-56, 24, -118, -34, 'Latin America'],
];

/** Coordinates to theater; 'Other' for open ocean or invalid input. */
export function theaterFromPoint(lat, lon) {
  if (lat == null || lon == null) return 'Other';
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return 'Other';
  for (const [s, n, w, e, theater] of BOXES) {
    if (la >= s && la <= n && lo >= w && lo <= e) return theater;
  }
  return 'Other';
}
