import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';

export const config = { runtime: 'edge' };

const REDIS_KEY = 'intelligence:satellites:tle:v1';

/** Stored data from before the compact format: 7 MB of repeated field names. */
const compactGp = (g) => [g.OBJECT_NAME, g.NORAD_CAT_ID, g.EPOCH, g.MEAN_MOTION, g.ECCENTRICITY, g.INCLINATION, g.RA_OF_ASC_NODE, g.ARG_OF_PERICENTER, g.MEAN_ANOMALY, g.BSTAR, g.MEAN_MOTION_DOT];

let cached = null;
let cachedAt = 0;
const CACHE_TTL = 600_000;

let negUntil = 0;
const NEG_TTL = 60_000;

async function readFromRedis(key) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const resp = await fetch(`${url}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(3_000),
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  if (!data.result) return null;
  try { return JSON.parse(data.result); } catch { return null; }
}

async function fetchSatelliteData() {
  const now = Date.now();
  if (cached && now - cachedAt < CACHE_TTL) return cached;
  if (now < negUntil) return null;
  let data;
  try { data = await readFromRedis(REDIS_KEY); } catch { data = null; }
  if (!data) {
    negUntil = now + NEG_TTL;
    return null;
  }
  cached = data;
  cachedAt = now;
  return data;
}

export default async function handler(req) {
  const corsHeaders = getCorsHeaders(req, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (isDisallowedOrigin(req)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }
  const data = await fetchSatelliteData();
  if (!data) {
    return new Response(JSON.stringify({ error: 'Satellite data temporarily unavailable' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache, no-store', ...corsHeaders },
    });
  }
  return new Response(JSON.stringify(Array.isArray(data) ? { satellites: data.map(compactGp) } : data), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, s-maxage=10800, stale-while-revalidate=3600, stale-if-error=3600',
      ...corsHeaders,
    },
  });
}
