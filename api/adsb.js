// Live aircraft.
//   /api/adsb?tile=ROW_COL  every aircraft in one map tile (adsb.lol, ODbL)
//   /api/adsb               worldwide: all aircraft with OpenSky credentials, else military only
import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';
import { tileCenter, FLIGHT_TILE } from './_tiles.js';

export const config = { runtime: 'edge' };

const ADSB_LOL = 'https://api.adsb.lol/v2';
const OPENSKY_TOKEN = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';
const UA = 'WorldMonitor/2.6 (+https://osintworldview.vercel.app)';
const RADIUS_NM = 250; // the most adsb.lol allows
const FIELDS = ['hex', 'flight', 'r', 't', 'desc', 'ownOp', 'lat', 'lon', 'alt_baro', 'gs', 'track', 'baro_rate', 'squawk', 'emergency', 'category', 'dbFlags', 'seen_pos'];

async function getJson(url, headers = {}, timeout = 12_000) {
  const resp = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(timeout) });
  if (!resp.ok) throw Object.assign(new Error(`HTTP ${resp.status}`), { status: resp.status });
  return resp.json();
}

/** Keeps only what the map draws. Raw records are about four times larger. */
export function slim(aircraft) {
  const out = [];
  for (const ac of aircraft ?? []) {
    if (ac?.t === 'GND' || ac?.t === 'TWR' || /^C/.test(ac?.category ?? '')) continue; // airport vehicles and masts
    if (!ac?.hex || !Number.isFinite(ac.lat) || !Number.isFinite(ac.lon)) continue;
    const row = {};
    for (const f of FIELDS) if (ac[f] != null && ac[f] !== '') row[f] = typeof ac[f] === 'string' ? ac[f].trim() : ac[f];
    out.push(row);
  }
  return out;
}

/** OpenSky state vectors (metres, m/s) to the field names used above (feet, knots). */
export function fromOpenSky(states, nowSec) {
  return (states ?? []).filter((s) => s[5] != null && s[6] != null).map((s) => ({
    hex: s[0],
    ...(s[1]?.trim() && { flight: s[1].trim() }),
    ownOp: s[2] ? `Registered in ${s[2]}` : undefined,
    lat: s[6], lon: s[5],
    alt_baro: s[8] ? 'ground' : Math.round((s[7] ?? s[13] ?? 0) * 3.28084),
    gs: Math.round((s[9] ?? 0) * 1.94384),
    track: s[10] ?? 0,
    baro_rate: Math.round((s[11] ?? 0) * 196.85),
    ...(s[14] && { squawk: s[14] }),
    seen_pos: Math.max(0, nowSec - (s[3] ?? s[4] ?? nowSec)),
  }));
}

let token = null;
async function openSkyToken() {
  const id = process.env.OPENSKY_CLIENT_ID;
  const secret = process.env.OPENSKY_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (token && token.until > Date.now()) return token.value;
  const resp = await fetch(OPENSKY_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!resp.ok) throw new Error(`OpenSky sign-in HTTP ${resp.status}`);
  const body = await resp.json();
  token = { value: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 };
  return token.value;
}

async function worldwide() {
  let problem;
  try {
    const bearer = await openSkyToken();
    if (bearer) {
      const data = await getJson('https://opensky-network.org/api/states/all', { Authorization: `Bearer ${bearer}` }, 18_000);
      const ac = fromOpenSky(data.states, data.time);
      // 4 credits a call and 4,000 a day: one call every two minutes stays inside it.
      if (ac.length) return { ac, scope: 'world', source: 'OpenSky Network', maxAge: 120 };
    }
  } catch (err) { problem = err.message; }
  const data = await getJson(`${ADSB_LOL}/mil`, lolKey());
  return { ac: slim(data.ac), scope: 'military', source: 'adsb.lol', maxAge: 60, ...(problem && { problem }) };
}

const lolKey = () => (process.env.ADSBLOL_API_KEY ? { 'x-api-key': process.env.ADSBLOL_API_KEY } : {});

export default async function handler(req) {
  const cors = getCorsHeaders(req, 'GET, OPTIONS');
  const send = (status, body, cache = 'no-store') => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': cache, ...cors },
  });
  if (isDisallowedOrigin(req)) return send(403, { error: 'Origin not allowed' });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const tile = new URL(req.url).searchParams.get('tile');
  const center = tile == null ? null : tileCenter(tile, FLIGHT_TILE);
  if (tile != null && !center) return send(400, { error: 'Unknown tile' });
  try {
    let result;
    if (center) {
      const data = await getJson(`${ADSB_LOL}/lat/${center.lat}/lon/${center.lon}/dist/${RADIUS_NM}`, lolKey());
      result = { ac: slim(data.ac), scope: 'area', source: 'adsb.lol', maxAge: 25 };
    } else {
      result = await worldwide();
    }
    const { maxAge, ...body } = result;
    return send(200, { ...body, total: body.ac.length, now: Date.now() / 1000 }, `public, s-maxage=${maxAge}, stale-while-revalidate=${maxAge}`);
  } catch (err) {
    // Cache the refusal briefly so every visitor does not repeat it.
    return send(err.status === 429 ? 429 : 502, { error: `Aircraft source unavailable (${err.message})` }, 'public, s-maxage=20');
  }
}
