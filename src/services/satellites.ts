// TODO: Phase 2 — Orbital Surveillance Analysis Panel
// - Overhead Pass Prediction: compute next pass times over user-selected locations
//   (hotspots, conflict zones, bases). "GAOFEN-12 will be overhead Tartus in 14 min"
// - Revisit Time Analysis: how often a location is observed by hostile/friendly sats
// - Imaging Window Alerts: notify when SAR/optical sats are overhead a watched region
// - Sensor Swath Visualization: show ground coverage cone (FOV-based) not just nadir dot
// - Cross-Layer Correlation: satellite overhead + GPS jamming zone = EW context;
//   satellite overhead + conflict zone = battlefield ISR; satellite + AIS gap = maritime recon
// - Satellite Intel Summary Panel: table of tracked sats with orbit type, operator,
//   sensor capability, current position, next pass over user POI
// - Historical Pass Log: which sats passed over a location in the last 24h
//   (useful for identifying imaging windows after events)

import { toApiUrl } from '@/services/runtime';
import { json2satrec, propagate, eciToGeodetic, gstime, degreesLong, degreesLat } from 'satellite.js';
import type { SatRec } from 'satellite.js';
import { classifySatellite } from '@/services/live/classify';

/** One satellite's orbit. Field order is written by scripts/seed-orbital.mjs. */
export type SatelliteElements = [name: string, noradId: number, epoch: string, meanMotion: number, eccentricity: number, inclination: number,
  raan: number, argPericenter: number, meanAnomaly: number, bstar: number, meanMotionDot: number];

export interface SatellitePosition {
  noradId: string;
  name: string;
  lat: number;
  lng: number;
  alt: number;
  type: string;
  country: string;
  velocity: number;
  inclination: number;
  trail: [number, number, number][];
}

export interface SatRecEntry {
  satrec: SatRec;
  meta: { noradId: string; name: string; type: string; country: string };
}

let cachedData: SatelliteElements[] | null = null;
let cachedAt = 0;
const CACHE_TTL = 10 * 60 * 1000;

let failures = 0;
let cooldownUntil = 0;
const MAX_FAILURES = 3;
const COOLDOWN_MS = 10 * 60 * 1000;

export async function fetchSatelliteTLEs(): Promise<SatelliteElements[] | null> {
  const now = Date.now();
  if (now < cooldownUntil) return cachedData;
  if (cachedData && now - cachedAt < CACHE_TTL) return cachedData;

  try {
    const resp = await fetch(toApiUrl('/api/satellites'), {
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) return cachedData;

    const raw = await resp.json();
    const satellites = (raw.satellites ?? []) as SatelliteElements[];
    cachedData = satellites;
    cachedAt = now;
    failures = 0;
    return cachedData;
  } catch {
    failures++;
    if (failures >= MAX_FAILURES) {
      cooldownUntil = now + COOLDOWN_MS;
    }
    return cachedData;
  }
}

export function toSatRec(e: SatelliteElements): SatRec {
  return json2satrec({
    OBJECT_NAME: e[0], OBJECT_ID: '', NORAD_CAT_ID: e[1], EPOCH: e[2], MEAN_MOTION: e[3], ECCENTRICITY: e[4], INCLINATION: e[5],
    RA_OF_ASC_NODE: e[6], ARG_OF_PERICENTER: e[7], MEAN_ANOMALY: e[8], BSTAR: e[9], MEAN_MOTION_DOT: e[10], MEAN_MOTION_DDOT: 0,
    EPHEMERIS_TYPE: 0, CLASSIFICATION_TYPE: 'U', ELEMENT_SET_NO: 999, REV_AT_EPOCH: 0,
  });
}

/** The 3D globe draws each satellite as a page element, so it gets only the notable ones. */
const GLOBE_LIMIT = 150;

export function initSatRecs(elements: SatelliteElements[]): SatRecEntry[] {
  const rank = ['station', 'recon', 'weather', 'nav'];
  return elements
    .map((e) => ({ e, type: classifySatellite(e[0]) }))
    .filter((x) => rank.includes(x.type))
    .sort((a, b) => rank.indexOf(a.type) - rank.indexOf(b.type))
    .slice(0, GLOBE_LIMIT)
    .map(({ e, type }) => ({ satrec: toSatRec(e), meta: { noradId: String(e[1]), name: e[0], type, country: '' } }));
}

export function propagatePositions(satRecs: SatRecEntry[], date?: Date): SatellitePosition[] {
  const now = date || new Date();
  const gmst = gstime(now);
  const positions: SatellitePosition[] = [];

  for (const { satrec, meta } of satRecs) {
    try {
      const pv = propagate(satrec, now);
      if (!pv || !pv.position || typeof pv.position === 'boolean') continue;
      const geo = eciToGeodetic(pv.position, gmst);
      const lat = degreesLat(geo.latitude);
      const lng = degreesLong(geo.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      const alt = geo.height;

      let velocity = 0;
      if (pv.velocity && typeof pv.velocity !== 'boolean') {
        const { x, y, z } = pv.velocity;
        velocity = Math.sqrt(x * x + y * y + z * z);
      }

      const trail: [number, number, number][] = [];
      for (let t = 1; t <= 15; t++) {
        const pastDate = new Date(now.getTime() - t * 60_000);
        const pastGmst = gstime(pastDate);
        try {
          const pastPv = propagate(satrec, pastDate);
          if (!pastPv || !pastPv.position || typeof pastPv.position === 'boolean') continue;
          const pastGeo = eciToGeodetic(pastPv.position, pastGmst);
          const tLat = degreesLat(pastGeo.latitude);
          const tLng = degreesLong(pastGeo.longitude);
          if (!Number.isFinite(tLat) || !Number.isFinite(tLng)) continue;
          trail.push([tLng, tLat, pastGeo.height]);
        } catch { /* skip */ }
      }

      const inclination = satrec.inclo * (180 / Math.PI);
      positions.push({ ...meta, lat, lng, alt, velocity, inclination, trail });
    } catch { /* skip propagation errors */ }
  }
  return positions;
}

export function startPropagationLoop(
  satRecs: SatRecEntry[],
  callback: (positions: SatellitePosition[]) => void,
  intervalMs = 3000,
): () => void {
  const id = setInterval(() => {
    const positions = propagatePositions(satRecs);
    callback(positions);
  }, intervalMs);
  return () => clearInterval(id);
}

export function getSatelliteStatus(): string {
  if (Date.now() < cooldownUntil) return 'cooldown';
  if (failures > 0) return 'degraded';
  return 'ok';
}
