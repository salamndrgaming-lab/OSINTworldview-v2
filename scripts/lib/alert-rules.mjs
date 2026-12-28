/**
 * Alert rules: pure functions that turn seeded Redis payloads into alerts.
 * Kept separate from seed-alerts.mjs so they can be tested without Redis.
 */

// ---------- Alert Generators ----------

function createAlert(type, severity, title, details, source) {
  return {
    id: `alert-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type,       // 'missile' | 'conflict' | 'disease' | 'radiation' | 'unrest' | 'quake'
    severity,   // 'critical' | 'high' | 'medium'
    title,
    details,
    source,
    timestamp: Date.now(),
  };
}

// Check for new critical/high severity missile strikes in the last 6 hours
export function checkMissileAlerts(data, seenIds) {
  const alerts = [];
  if (!data?.events) return alerts;

  const sixHoursAgo = Date.now() - 6 * 3600_000;
  const recent = data.events.filter(e => e.timestamp >= sixHoursAgo);
  const critical = recent.filter(e => e.severity === 'critical' || e.severity === 'high');

  for (const e of critical) {
    const dedupKey = `missile:${e.locationName}:${Math.floor(e.timestamp / 3600_000)}`;
    if (seenIds.has(dedupKey)) continue;
    seenIds.add(dedupKey);

    alerts.push(createAlert(
      'missile',
      e.severity,
      `${e.eventType === 'drone' ? '🛩️ Drone' : e.eventType === 'airstrike' ? '💣 Air' : '🚀 Missile'} strike — ${e.locationName}`,
      e.title?.slice(0, 150) || '',
      'GDELT',
    ));
  }

  // Also alert if there's a volume spike (>10 events in 6 hours)
  if (recent.length > 10) {
    const dedupKey = `missile:spike:${Math.floor(Date.now() / 3600_000)}`;
    if (!seenIds.has(dedupKey)) {
      seenIds.add(dedupKey);
      alerts.push(createAlert(
        'missile',
        'high',
        `🚀 Strike surge: ${recent.length} events in 6 hours`,
        `${critical.length} critical/high severity across multiple locations`,
        'GDELT',
      ));
    }
  }

  return alerts;
}

// Check for extreme conflict forecast jumps
export function checkConflictAlerts(data, seenIds) {
  const alerts = [];
  if (!data?.forecasts) return alerts;

  // Alert on countries with very high predicted fatalities (log > 5 = ~150+ predicted deaths/month)
  const extreme = data.forecasts.filter(f => f.predictedLogFatalities > 5);
  for (const f of extreme) {
    const dedupKey = `conflict:${f.countryCode}:${f.monthId || 'latest'}`;
    if (seenIds.has(dedupKey)) continue;
    seenIds.add(dedupKey);

    alerts.push(createAlert(
      'conflict',
      'high',
      `📊 Extreme conflict forecast — ${f.countryName || f.countryCode}`,
      `Predicted ~${f.estimatedFatalities} fatalities/month (VIEWS model)`,
      'VIEWS',
    ));
  }

  return alerts;
}

// Check for critical disease outbreaks (hemorrhagic or high severity)
export function checkDiseaseAlerts(data, seenIds) {
  const alerts = [];
  if (!data?.events) return alerts;

  const thirtyDaysAgo = Date.now() - 30 * 86400_000;
  const recent = data.events.filter(e => e.timestamp >= thirtyDaysAgo);
  const critical = recent.filter(e => e.severity === 'critical' || e.diseaseType === 'hemorrhagic');

  for (const e of critical) {
    const dedupKey = `disease:${e.country}:${e.diseaseType}`;
    if (seenIds.has(dedupKey)) continue;
    seenIds.add(dedupKey);

    const icon = e.diseaseType === 'hemorrhagic' ? '🩸' : '🦠';
    alerts.push(createAlert(
      'disease',
      'critical',
      `${icon} ${e.diseaseType.toUpperCase()} outbreak — ${e.country}`,
      e.title?.slice(0, 150) || '',
      'WHO-DON',
    ));
  }

  return alerts;
}

// Check for radiation anomalies
export function checkRadiationAlerts(data, seenIds) {
  const alerts = [];
  if (!data?.readings) return alerts;

  const recent = (r) => !r.capturedAt || Date.now() - new Date(r.capturedAt).getTime() < 48 * 3600_000;
  const anomalies = data.readings.filter(r => r.isAnomaly && recent(r));
  if (anomalies.length === 0) return alerts;

  // Group anomalies by rough region (1° grid)
  const regions = new Map();
  for (const a of anomalies) {
    const regionKey = `${Math.round(a.latitude)}:${Math.round(a.longitude)}`;
    if (!regions.has(regionKey)) regions.set(regionKey, []);
    regions.get(regionKey).push(a);
  }

  for (const [regionKey, readings] of regions) {
    const dedupKey = `radiation:${regionKey}`;
    if (seenIds.has(dedupKey)) continue;
    seenIds.add(dedupKey);

    const maxCpm = Math.max(...readings.map(r => r.cpm));
    // One device sending many readings is still one device, and may simply be faulty.
    const devices = new Set(readings.map(r => r.deviceId ?? r.id)).size;
    alerts.push(createAlert(
      'radiation',
      devices >= 3 && maxCpm > 300 ? 'critical' : devices >= 2 ? 'high' : 'medium',
      `☢️ High radiation reading — ${maxCpm.toFixed(0)} CPM (${devices} ${devices === 1 ? 'sensor' : 'sensors'})`,
      `Volunteer sensors, not verified. ${readings.length} readings near [${regionKey}] above ${data.anomalyThreshold} CPM`,
      'Safecast',
    ));
  }

  return alerts;
}

// How far back to look for quakes. The seed runs every 3h and GitHub cron can
// slip, so look back 8h; the dedup set (12h) prevents repeats.
const QUAKE_LOOKBACK_MS = 8 * 3600_000;

// Check for significant earthquakes. Input: seismology:earthquakes:v1
// ({ earthquakes: [{ id, place, magnitude, depthKm, location, occurredAt }] })
export function checkQuakeAlerts(data, seenIds, nowMs = Date.now()) {
  const alerts = [];
  if (!data?.earthquakes) return alerts;

  const significant = data.earthquakes.filter(q =>
    q.magnitude >= 5.5 && q.occurredAt >= nowMs - QUAKE_LOOKBACK_MS
  );

  for (const q of significant) {
    const dedupKey = `quake:${q.id || `${q.location?.latitude}:${q.location?.longitude}:${q.occurredAt}`}`;
    if (seenIds.has(dedupKey)) continue;
    seenIds.add(dedupKey);

    const depth = Number.isFinite(q.depthKm) ? `${Math.round(q.depthKm)}km` : 'unknown';
    alerts.push(createAlert(
      'quake',
      q.magnitude >= 7.0 ? 'critical' : q.magnitude >= 6.0 ? 'high' : 'medium',
      `🌍 M${q.magnitude.toFixed(1)} earthquake — ${q.place || 'Unknown location'}`,
      `Depth: ${depth} · ${new Date(q.occurredAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
      'USGS',
    ));
  }

  return alerts;
}
