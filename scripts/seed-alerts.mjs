#!/usr/bin/env node

// seed-alerts.mjs — Anomaly detection pipeline that reads from multiple Redis
// intelligence keys, detects significant events (spikes, new critical items,
// radiation anomalies), and pushes alert objects to a Redis list.
// The client polls /api/alerts every 30s for near-real-time notifications.

import { loadEnvFile, getRedisCredentials } from './_seed-utils.mjs';
import {
  checkMissileAlerts,
  checkConflictAlerts,
  checkDiseaseAlerts,
  checkRadiationAlerts,
  checkQuakeAlerts,
} from './lib/alert-rules.mjs';

loadEnvFile(import.meta.url);

const ALERTS_KEY = 'alerts:stream:v1';
const MAX_ALERTS = 50;       // Keep last 50 alerts in the list
const ALERT_TTL = 86400;     // 24h TTL on the alerts key
const DEDUP_KEY = 'alerts:seen:v1';
const DEDUP_TTL = 43200;     // 12h dedup window

// ---------- Redis Helpers ----------

async function redisGet(url, token, key) {
  const resp = await fetch(`${url}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5_000),
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  if (!data.result) return null;
  try { return JSON.parse(data.result); } catch { return null; }
}

async function redisCommand(url, token, args) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(5_000),
  });
  if (!resp.ok) throw new Error(`Redis command failed: ${resp.status}`);
  return resp.json();
}

async function pushAlerts(url, token, alerts) {
  if (alerts.length === 0) return;

  // LPUSH each alert as JSON string
  for (const alert of alerts) {
    await redisCommand(url, token, ['LPUSH', ALERTS_KEY, JSON.stringify(alert)]);
  }

  // Trim to MAX_ALERTS
  await redisCommand(url, token, ['LTRIM', ALERTS_KEY, '0', String(MAX_ALERTS - 1)]);

  // Set TTL
  await redisCommand(url, token, ['EXPIRE', ALERTS_KEY, String(ALERT_TTL)]);
}

async function getSeenIds(url, token) {
  const data = await redisGet(url, token, DEDUP_KEY);
  return new Set(Array.isArray(data) ? data : []);
}

async function saveSeenIds(url, token, ids) {
  const arr = [...ids].slice(-200); // Keep last 200 IDs
  await redisCommand(url, token, ['SET', DEDUP_KEY, JSON.stringify(arr), 'EX', String(DEDUP_TTL)]);
}

// ---------- Main ----------

async function main() {
  const { url, token } = getRedisCredentials();
  console.log('=== Alert Stream Seed ===');

  // Read all data sources
  const [missiles, conflicts, diseases, radiation, quakes] = await Promise.all([
    redisGet(url, token, 'intelligence:missile-events:v1'),
    redisGet(url, token, 'forecast:conflict:v1'),
    redisGet(url, token, 'health:outbreaks:v1'),
    redisGet(url, token, 'environment:radiation:v1'),
    redisGet(url, token, 'seismology:earthquakes:v1'),
  ]);

  console.log(`  Data sources loaded:`);
  console.log(`    Missiles: ${missiles?.events?.length ?? 0} events`);
  console.log(`    Conflicts: ${conflicts?.forecasts?.length ?? 0} forecasts`);
  console.log(`    Diseases: ${diseases?.events?.length ?? 0} outbreaks`);
  console.log(`    Radiation: ${radiation?.readings?.length ?? 0} readings`);
  console.log(`    Quakes: ${quakes?.earthquakes?.length ?? 0} earthquakes`);

  // Load dedup set
  const seenIds = await getSeenIds(url, token);
  console.log(`  Previously seen alert IDs: ${seenIds.size}`);

  // Generate alerts from each source
  const allAlerts = [
    ...checkMissileAlerts(missiles, seenIds),
    ...checkConflictAlerts(conflicts, seenIds),
    ...checkDiseaseAlerts(diseases, seenIds),
    ...checkRadiationAlerts(radiation, seenIds),
    ...checkQuakeAlerts(quakes, seenIds),
  ];

  // Sort by severity then recency
  const sevOrder = { critical: 0, high: 1, medium: 2 };
  allAlerts.sort((a, b) => {
    const sd = (sevOrder[a.severity] ?? 2) - (sevOrder[b.severity] ?? 2);
    return sd !== 0 ? sd : b.timestamp - a.timestamp;
  });

  console.log(`  New alerts generated: ${allAlerts.length}`);

  if (allAlerts.length > 0) {
    await pushAlerts(url, token, allAlerts);
    console.log(`  Pushed ${allAlerts.length} alerts to ${ALERTS_KEY}`);
  }

  // Save dedup state
  await saveSeenIds(url, token, seenIds);

  console.log('=== Done ===');
  process.exit(0);
}

main().catch(err => {
  console.error('FATAL:', err.message || err);
  process.exit(0); // Soft fail — don't block other seeds
});
