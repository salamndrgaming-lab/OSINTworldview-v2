#!/usr/bin/env node
/**
 * seed-orbital.mjs — Fetch active satellite TLE data from CelesTrak
 *
 * Writes: orbital:tle (consumed by satellite layer)
 * TTL: 7200s (2h)
 */
import { loadEnvFile, CHROME_UA, writeExtraKey, withRetry } from './_seed-utils.mjs';

loadEnvFile(import.meta.url);

const CANONICAL_KEY = 'intelligence:satellites:tle:v1';
const TTL           = 7200; // 2h

async function seedOrbital() {
  const tles = await withRetry(async () => {
    const res = await fetch('https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=json', {
      headers: { 'User-Agent': CHROME_UA },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`CelesTrak HTTP ${res.status}`);
    return res.json();
  });

  if (!Array.isArray(tles) || tles.length === 0) {
    console.warn('  No TLE data returned from CelesTrak — skipping');
    return;
  }

  console.log(`  Fetched ${tles.length} active satellite TLEs`);
  await withRetry(() => writeExtraKey(CANONICAL_KEY, {
    // Field order is read by src/services/satellites.ts and api/satellites.js.
    satellites: tles.map((g) => [g.OBJECT_NAME, g.NORAD_CAT_ID, g.EPOCH, g.MEAN_MOTION, g.ECCENTRICITY, g.INCLINATION, g.RA_OF_ASC_NODE, g.ARG_OF_PERICENTER, g.MEAN_ANOMALY, g.BSTAR, g.MEAN_MOTION_DOT]),
  }, TTL));
  console.log(`✅ Orbital TLE seeded (${tles.length} satellites)`);
}

seedOrbital().catch(err => {
  console.error('FATAL:', err.message || err);
  process.exit(0);
});
