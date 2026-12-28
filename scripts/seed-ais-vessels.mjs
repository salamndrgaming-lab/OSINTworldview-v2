#!/usr/bin/env node
/**
 * seed-ais-vessels.mjs: worldwide overview of ship positions.
 *
 * Asks Open Waters AIS (https://openwaters.io/ais/) for the main shipping areas. No key needed.
 * aisstream.io, used before, shuts down on 2026-12-31.
 * The live map loads ships by area through /api/live-ships; this is what it shows when zoomed out.
 *
 * Writes: ais:vessel-snapshot:v1 and ais:snapshot:latest
 */

import { loadEnvFile, writeExtraKey, withRetry } from './_seed-utils.mjs';

loadEnvFile(import.meta.url);

const CANONICAL_KEY = 'ais:vessel-snapshot:v1';
const TTL = 10800;
const PER_AREA = 220;          // keeps one busy port from filling the map
const PAUSE_MS = 3_500;        // 20 area requests a minute are allowed without an account

// [south, west, north, east], each at most 100 square degrees.
const AREAS = [
  [0, 98, 8, 106], [-8, 105, 0, 117], [24, 48, 30, 58], [10, 40, 16, 52], [16, 34, 24, 42], [28, 30, 34, 36],
  [34, 22, 42, 30], [34, 10, 42, 18], [35, -8, 43, 2], [49, -6, 56, 6], [54, 6, 60, 18], [57, 18, 66, 28],
  [40, 27, 47, 38], [10, 106, 20, 115], [20, 112, 28, 122], [28, 118, 38, 126], [32, 129, 40, 141], [4, 77, 14, 87],
  [36, -78, 44, -68], [24, -84, 32, -74], [26, -97, 32, -86], [32, -124, 40, -116], [7, -82, 12, -74], [-36, 14, -28, 24],
];

// Ship type codes → human-readable categories
const SHIP_TYPES = {
  // Cargo
  70: 'Cargo', 71: 'Cargo (DG)', 72: 'Cargo (DG)', 73: 'Cargo (DG)', 74: 'Cargo (DG)',
  75: 'Cargo', 76: 'Cargo', 77: 'Cargo', 78: 'Cargo', 79: 'Cargo',
  // Tanker
  80: 'Tanker', 81: 'Tanker (DG)', 82: 'Tanker (DG)', 83: 'Tanker (DG)', 84: 'Tanker (DG)',
  85: 'Tanker', 86: 'Tanker', 87: 'Tanker', 88: 'Tanker', 89: 'Tanker',
  // Passenger
  60: 'Passenger', 61: 'Passenger', 62: 'Passenger', 63: 'Passenger', 64: 'Passenger',
  65: 'Passenger', 66: 'Passenger', 67: 'Passenger', 68: 'Passenger', 69: 'Passenger',
  // Other
  30: 'Fishing', 31: 'Towing', 32: 'Towing (Large)', 33: 'Dredger',
  34: 'Diving', 35: 'Military', 36: 'Sailing', 37: 'Pleasure',
  50: 'Pilot', 51: 'SAR', 52: 'Tug', 53: 'Port Tender', 54: 'Anti-Pollution',
  55: 'Law Enforcement',
};

function getShipCategory(typeCode) {
  if (!typeCode) return 'Unknown';
  return SHIP_TYPES[typeCode] || (typeCode >= 70 && typeCode <= 79 ? 'Cargo' : typeCode >= 80 && typeCode <= 89 ? 'Tanker' : 'Other');
}

function getNavStatus(code) {
  const statuses = {
    0: 'Under Way', 1: 'At Anchor', 2: 'Not Under Command', 3: 'Restricted Maneuverability',
    4: 'Constrained by Draught', 5: 'Moored', 6: 'Aground', 7: 'Engaged in Fishing',
    8: 'Under Way Sailing', 11: 'Power-driven Towing Astern', 12: 'Power-driven Pushing',
    14: 'AIS-SART Active',
  };
  return statuses[code] || 'Unknown';
}

async function readArea([south, west, north, east]) {
  const token = process.env.OPENWATERS_AIS_TOKEN;
  const resp = await fetch(`https://ais.openwaters.io/v1/vessels?bbox=${south},${west},${north},${east}&kind=vessel&max_age=30m&min_sog=0.5`, {
    headers: { Accept: 'application/json', 'User-Agent': 'WorldMonitor/2.6 (+https://osintworldview.vercel.app)', ...(token && { Authorization: `Bearer ${token}` }) },
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const { features = [] } = await resp.json();
  // Naval ships first, then the largest classes.
  const rank = (t = 0) => (t === 35 ? 0 : t >= 80 && t < 90 ? 1 : t >= 70 && t < 80 ? 2 : t >= 60 && t < 70 ? 3 : 4);
  return features
    .filter((f) => f.properties?.mmsi && Number.isFinite(f.geometry?.coordinates?.[1]))
    .sort((a, b) => rank(a.properties.type) - rank(b.properties.type))
    .slice(0, PER_AREA)
    .map(({ geometry, properties: p }) => ({
      mmsi: String(p.mmsi), name: p.name ?? '', lat: geometry.coordinates[1], lon: geometry.coordinates[0],
      speed: p.sog ?? null, course: p.cog ?? null, heading: p.heading ?? null, navStatus: getNavStatus(p.nav_status),
      shipType: p.type ?? 0, shipCategory: getShipCategory(p.type), destination: p.destination ?? '', flag: p.flag ?? '',
      lastUpdate: p.seen ?? new Date().toISOString(),
    }));
}

async function collectVesselPositions() {
  const vessels = new Map();
  for (const area of AREAS) {
    try {
      for (const v of await readArea(area)) vessels.set(v.mmsi, v);
    } catch (err) {
      console.warn(`  Area ${area.join(',')}: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
  return [...vessels.values()];
}

async function main() {
  console.log('=== seed-ais-vessels: ship overview ===');
  const vessels = await collectVesselPositions();
  // Keep the last good overview instead of replacing it with nothing.
  if (!vessels.length) throw new Error('no area could be read');

  // Categorize for stats
  const categories = {};
  for (const v of vessels) {
    const cat = v.shipCategory || 'Unknown';
    categories[cat] = (categories[cat] || 0) + 1;
  }

  console.log('  Categories:', JSON.stringify(categories));

  const payload = {
    vessels,
    count: vessels.length,
    categories,
    collectedAt: new Date().toISOString(),
    source: 'Open Waters AIS',
    boundingBoxes: AREAS.length,
  };

  await withRetry(() => writeExtraKey(CANONICAL_KEY, payload, TTL));

  // Also write to the key that /api/ais-snapshot reads for backward compat
  // The ais-snapshot API falls back to this when the relay isn't running
  const snapshotPayload = {
    vessels: vessels.map(v => ({
      mmsi: v.mmsi,
      name: v.name,
      lat: v.lat,
      lon: v.lon,
      speed: v.speed,
      course: v.course,
      heading: v.heading,
      shipType: v.shipType,
      flag: v.flag,
      destination: v.destination,
      navStatus: v.navStatus,
      lastAisUpdate: v.lastUpdate,
    })),
    timestamp: new Date().toISOString(),
    source: 'seed-ais-vessels',
    configured: true,
  };

  await withRetry(() => writeExtraKey('ais:snapshot:latest', snapshotPayload, TTL));

  console.log('  ✅ Wrote ' + vessels.length + ' vessels to Redis');
  console.log('=== Done ===');
}

main().catch(err => {
  console.error('FATAL:', err.message || err);
  process.exit(1);
});
