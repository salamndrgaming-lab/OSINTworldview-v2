// Live ships in one 10 x 10 degree tile, from Open Waters AIS.
// aisstream.io, used before, shuts down on 2026-12-31.
import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';
import { tileBounds, SHIP_TILE } from './_tiles.js';

export const config = { runtime: 'edge' };

const UA = 'WorldMonitor/2.6 (+https://osintworldview.vercel.app)';

/** Rows, not objects: a busy tile holds 10,000 ships. Order is read by src/services/live/feeds.ts. */
export function toShips(geojson, now = Date.now()) {
  const rows = [];
  for (const f of geojson?.features ?? []) {
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const p = f.properties ?? {};
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !p.mmsi || (p.kind && p.kind !== 'vessel')) continue;
    rows.push([
      Number(p.mmsi), p.name ?? '', Number(lon.toFixed(4)), Number(lat.toFixed(4)), p.type ?? 0, p.sog ?? null, p.cog ?? null,
      p.heading != null && p.heading < 360 ? p.heading : null, p.nav_status ?? null, p.destination ?? '',
      p.seen ? Math.max(0, Math.round((now - Date.parse(p.seen)) / 1000)) : 0,
    ]);
  }
  return rows;
}

export default async function handler(req) {
  const cors = getCorsHeaders(req, 'GET, OPTIONS');
  const send = (status, body, cache = 'no-store') => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': cache, ...cors },
  });
  if (isDisallowedOrigin(req)) return send(403, { error: 'Origin not allowed' });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const b = tileBounds(new URL(req.url).searchParams.get('tile') ?? '', SHIP_TILE);
  if (!b) return send(400, { error: 'Unknown tile' });
  try {
    const token = process.env.OPENWATERS_AIS_TOKEN;
    const resp = await fetch(`https://ais.openwaters.io/v1/vessels?bbox=${b.south},${b.west},${b.north},${b.east}&kind=vessel&max_age=30m`, {
      headers: { Accept: 'application/json', 'User-Agent': UA, ...(token && { Authorization: `Bearer ${token}` }) },
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) throw Object.assign(new Error(`HTTP ${resp.status}`), { status: resp.status });
    const data = await resp.json();
    return send(200, { ships: toShips(data), truncated: Boolean(data.truncated), attribution: Object.values(data.attribution ?? {}), now: Date.now() },
      'public, s-maxage=110, stale-while-revalidate=60');
  } catch (err) {
    return send(err.status === 429 ? 429 : 502, { error: `Ship source unavailable (${err.message})` }, 'public, s-maxage=30');
  }
}
