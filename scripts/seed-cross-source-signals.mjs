#!/usr/bin/env node

import { loadEnvFile, runSeed, getRedisCredentials, writeExtraKey } from './_seed-utils.mjs';
import { buildSignals } from './lib/cross-source-signals.mjs';

loadEnvFile(import.meta.url);

const CANONICAL_KEY = 'intelligence:cross-source-signals:v1';
const CACHE_TTL = 10800; // 3h — survives 1 missed cron cycle
const HISTORY_KEY = 'intelligence:cross-source-signals:history:v1';
const HISTORY_TTL = 21 * 86400; // longer than the 14-day baseline window

// ── Source Redis keys ─────────────────────────────────────────────────────────
const SOURCE_KEYS = [
  'thermal:escalation:v1',
  'intelligence:gpsjam:v2',
  'military:flights:v1',
  'unrest:events:v1',
  'intelligence:advisories-bootstrap:v1',
  'market:stocks-bootstrap:v1',
  'market:commodities-bootstrap:v1',
  'cyber:threats-bootstrap:v2',
  'supply_chain:shipping:v2',
  'sanctions:pressure:v1',
  'seismology:earthquakes:v1',
  'environment:radiation:v1',
  'infra:outages:v1',
  'wildfire:fires:v1',
  `displacement:summary:v1:${new Date().getFullYear()}`,
  'forecast:predictions:v2',
  'intelligence:gdelt-intel:v1',
  'gdelt:intel:tone:military',
  'gdelt:intel:tone:nuclear',
  'gdelt:intel:tone:maritime',
  'weather:alerts:v1',
  'risk:scores:sebuf:stale:v1',
  HISTORY_KEY, // read in the same request: if Redis fails, the run aborts instead of resetting baselines
];

// ── Read all source keys in parallel via Upstash pipeline ─────────────────────
async function readAllSourceKeys() {
  const { url, token } = getRedisCredentials();
  const pipeline = SOURCE_KEYS.map(k => ['GET', k]);
  const resp = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(pipeline),
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) throw new Error(`Redis pipeline: HTTP ${resp.status}`);
  const results = await resp.json();
  const data = {};
  for (let i = 0; i < SOURCE_KEYS.length; i++) {
    const raw = results[i]?.result;
    if (!raw) continue;
    try { data[SOURCE_KEYS[i]] = JSON.parse(raw); } catch { /* skip malformed */ }
  }
  return data;
}

// ── Main aggregator ───────────────────────────────────────────────────────────
let history = { series: {} };

async function aggregateCrossSourceSignals() {
  console.log('  Reading source keys...');
  const sourceData = await readAllSourceKeys();
  const foundKeys = Object.keys(sourceData);
  const missingKeys = SOURCE_KEYS.filter(k => !foundKeys.includes(k));
  console.log(`  Found ${foundKeys.length}/${SOURCE_KEYS.length} source keys populated`);
  if (missingKeys.length > 0) {
    console.log(`  Missing keys (${missingKeys.length}): ${missingKeys.join(', ')}`);
  }

  history = sourceData[HISTORY_KEY] || { series: {} };
  const result = buildSignals(sourceData, history);
  console.log(`  ${result.signals.length} signals, ${result.compositeCount} composite escalation zone(s)`);
  return result;
}

function validate(data) {
  // Allow publishing even if no signals fired (empty array is valid — no escalation)
  return Array.isArray(data?.signals);
}

runSeed('intelligence', 'cross-source-signals', CANONICAL_KEY, aggregateCrossSourceSignals, {
  ttlSeconds: CACHE_TTL,
  validateFn: validate,
  sourceVersion: 'cross-source-v2',
  recordCount: (data) => data.signals?.length ?? 0,
  afterPublish: async (data) => {
    await writeExtraKey(HISTORY_KEY, history, HISTORY_TTL);
    const { url, token } = getRedisCredentials();
    const metaKey = 'seed-meta:intelligence:cross-source-signals';
    const meta = { fetchedAt: Date.now(), recordCount: data.signals?.length ?? 0 };
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(['SET', metaKey, JSON.stringify(meta), 'EX', 86400 * 7]),
        signal: AbortSignal.timeout(5_000),
      });
      if (!resp.ok) {
        console.warn(`  seed-meta write HTTP ${resp.status} — signal-confidence panel will show missing`);
      } else {
        console.log(`  seed-meta written: ${meta.recordCount} signals`);
      }
    } catch (err) {
      console.warn(`  seed-meta write failed: ${err.message}`);
    }
  },
});
