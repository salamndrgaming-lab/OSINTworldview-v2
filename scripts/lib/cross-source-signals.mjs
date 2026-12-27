/**
 * Cross-source signal extraction and composite escalation. Pure functions: no
 * Redis, no network. The seed script (seed-cross-source-signals.mjs) does I/O.
 */
import { NON_THEATERS, normalizeTheater, theaterFromPoint } from './theaters.mjs';
import { detectSurges, surgeFactor } from './signal-baseline.mjs';

// ── Signal category mapping for composite detection ────────────────────────────
const TYPE_CATEGORY = {
  CROSS_SOURCE_SIGNAL_TYPE_THERMAL_SPIKE: 'kinetic',
  CROSS_SOURCE_SIGNAL_TYPE_GPS_JAMMING: 'electronic_warfare',
  CROSS_SOURCE_SIGNAL_TYPE_MILITARY_FLIGHT_SURGE: 'military',
  CROSS_SOURCE_SIGNAL_TYPE_UNREST_SURGE: 'civil',
  CROSS_SOURCE_SIGNAL_TYPE_TRAVEL_ADVISORY: 'diplomatic',
  CROSS_SOURCE_SIGNAL_TYPE_VIX_SPIKE: 'financial',
  CROSS_SOURCE_SIGNAL_TYPE_COMMODITY_SHOCK: 'economic',
  CROSS_SOURCE_SIGNAL_TYPE_CYBER_ESCALATION: 'cyber',
  CROSS_SOURCE_SIGNAL_TYPE_SHIPPING_DISRUPTION: 'maritime',
  CROSS_SOURCE_SIGNAL_TYPE_SANCTIONS_SURGE: 'diplomatic',
  CROSS_SOURCE_SIGNAL_TYPE_EARTHQUAKE_SIGNIFICANT: 'natural',
  CROSS_SOURCE_SIGNAL_TYPE_RADIATION_ANOMALY: 'radiological',
  CROSS_SOURCE_SIGNAL_TYPE_INFRASTRUCTURE_OUTAGE: 'infrastructure',
  // Same NASA FIRMS feed as THERMAL_SPIKE: must share its category, or one
  // source would count as two independent ones in composite detection.
  CROSS_SOURCE_SIGNAL_TYPE_WILDFIRE_ESCALATION: 'kinetic',
  CROSS_SOURCE_SIGNAL_TYPE_DISPLACEMENT_SURGE: 'humanitarian',
  CROSS_SOURCE_SIGNAL_TYPE_FORECAST_DETERIORATION: 'intelligence',
  CROSS_SOURCE_SIGNAL_TYPE_MARKET_STRESS: 'financial',
  CROSS_SOURCE_SIGNAL_TYPE_WEATHER_EXTREME: 'natural',
  CROSS_SOURCE_SIGNAL_TYPE_MEDIA_TONE_DETERIORATION: 'information',
  CROSS_SOURCE_SIGNAL_TYPE_RISK_SCORE_SPIKE: 'intelligence',
};

// Base severity weights for each signal type
// Base severity weights per signal type. These are multiplied by a domain-
// specific factor (e.g. anomaly score, % change) to produce severityScore.
// Scoring thresholds: >=3.5 → CRITICAL, >=2.5 → HIGH, >=1.5 → MEDIUM, else LOW.
// Higher weight = a weaker domain signal can still reach HIGH/CRITICAL.
// Composite escalation starts at 4.0 and grows with categoryMap.size.
const BASE_WEIGHT = {
  CROSS_SOURCE_SIGNAL_TYPE_COMPOSITE_ESCALATION: 4.0,  // synthetic — grows with co-firing count
  CROSS_SOURCE_SIGNAL_TYPE_THERMAL_SPIKE: 3.0,          // high kinetic significance
  CROSS_SOURCE_SIGNAL_TYPE_MILITARY_FLIGHT_SURGE: 3.0,  // high kinetic significance
  CROSS_SOURCE_SIGNAL_TYPE_TRAVEL_ADVISORY: 2.0,        // government assessment — not a live attack
  CROSS_SOURCE_SIGNAL_TYPE_RADIATION_ANOMALY: 3.5,      // catastrophic potential
  CROSS_SOURCE_SIGNAL_TYPE_GPS_JAMMING: 2.5,            // active EW operation
  CROSS_SOURCE_SIGNAL_TYPE_UNREST_SURGE: 2.5,           // civil instability
  CROSS_SOURCE_SIGNAL_TYPE_CYBER_ESCALATION: 2.5,       // active APT operation
  CROSS_SOURCE_SIGNAL_TYPE_EARTHQUAKE_SIGNIFICANT: 2.5, // immediate humanitarian
  CROSS_SOURCE_SIGNAL_TYPE_RISK_SCORE_SPIKE: 2.5,       // composite CII deterioration
  CROSS_SOURCE_SIGNAL_TYPE_VIX_SPIKE: 2.0,              // financial stress indicator
  CROSS_SOURCE_SIGNAL_TYPE_COMMODITY_SHOCK: 2.0,        // supply shock proxy
  CROSS_SOURCE_SIGNAL_TYPE_SHIPPING_DISRUPTION: 2.0,    // logistics/trade impact
  CROSS_SOURCE_SIGNAL_TYPE_INFRASTRUCTURE_OUTAGE: 2.0,  // operational disruption
  CROSS_SOURCE_SIGNAL_TYPE_DISPLACEMENT_SURGE: 2.0,     // humanitarian — lagging
  CROSS_SOURCE_SIGNAL_TYPE_MARKET_STRESS: 2.0,          // broad market indicator
  CROSS_SOURCE_SIGNAL_TYPE_SANCTIONS_SURGE: 1.5,        // policy action — slow burn
  CROSS_SOURCE_SIGNAL_TYPE_WILDFIRE_ESCALATION: 1.5,    // environmental — regional
  CROSS_SOURCE_SIGNAL_TYPE_FORECAST_DETERIORATION: 1.5, // predictive — lower confidence
  CROSS_SOURCE_SIGNAL_TYPE_WEATHER_EXTREME: 1.5,        // environmental — regional
  CROSS_SOURCE_SIGNAL_TYPE_MEDIA_TONE_DETERIORATION: 1.5, // sentiment — lagging
};

function scoreTier(score) {
  if (score >= 3.5) return 'CROSS_SOURCE_SIGNAL_SEVERITY_CRITICAL';
  if (score >= 2.5) return 'CROSS_SOURCE_SIGNAL_SEVERITY_HIGH';
  if (score >= 1.5) return 'CROSS_SOURCE_SIGNAL_SEVERITY_MEDIUM';
  return 'CROSS_SOURCE_SIGNAL_SEVERITY_LOW';
}

function safeNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// ── Signal extractors (one per signal type) ───────────────────────────────────
// Called as (sourceData, history, nowMs). Field names and enum values here must
// match what the seed-*.mjs scripts WRITE; tests/cross-source-signals.test.mjs
// uses fixtures in those exact shapes.

function countBy(items, toKey) {
  const counts = new Map();
  for (const item of items) {
    const key = toKey(item);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function extractThermalSpike(d) {
  const clusters = d['thermal:escalation:v1']?.clusters;
  if (!Array.isArray(clusters)) return [];
  // Without a baseline every new cluster looks like a spike, so require one.
  return clusters
    .filter(c => c.status === 'THERMAL_STATUS_SPIKE' && safeNum(c.baselineExpectedCount) > 0)
    .slice(0, 5)
    .map(c => {
      const place = c.regionLabel || c.countryName || 'unknown';
      const byName = normalizeTheater(place);
      const theater = NON_THEATERS.has(byName) ? theaterFromPoint(c.centroid?.latitude, c.centroid?.longitude) : byName;
      const z = safeNum(c.zScore);
      const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_THERMAL_SPIKE'] * Math.min(1.5, Math.max(0.6, z / 3.5));
      return {
        id: `thermal:${c.id}`,
        type: 'CROSS_SOURCE_SIGNAL_TYPE_THERMAL_SPIKE',
        theater,
        summary: `Thermal spike: ${place} — ${safeNum(c.observationCount)} detections vs ${safeNum(c.baselineExpectedCount)} expected (z ${z.toFixed(1)})`,
        severity: scoreTier(score),
        severityScore: score,
        detectedAt: Date.parse(c.lastDetectedAt) || Date.now(),
        contributingTypes: [],
        signalCount: 0,
      };
    });
}

function extractGpsJamming(d) {
  const payload = d['intelligence:gpsjam:v2'];
  if (!payload) return [];
  const hexes = Array.isArray(payload.hexes) ? payload.hexes : [];
  const highHexes = hexes.filter(h => h.level === 'high' || (safeNum(h.npAvg) < 0.5 && safeNum(h.npAvg) > 0));
  if (highHexes.length === 0) return [];
  // Group by region
  const regionMap = new Map();
  for (const h of highHexes) {
    const theater = normalizeTheater(h.region || '');
    const existing = regionMap.get(theater) || { count: 0, theater };
    existing.count += 1;
    regionMap.set(theater, existing);
  }
  return [...regionMap.values()].slice(0, 3).map(({ theater, count }) => {
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_GPS_JAMMING'] * Math.min(2, 1 + count / 50);
    return {
      id: `gpsjam:${theater.replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_GPS_JAMMING',
      theater,
      summary: `GPS jamming detected: ${count} high-interference hexagons in ${theater}`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: safeNum(payload.fetchedAt) || Date.now(),
      contributingTypes: [],
      signalCount: 0,
    };
  });
}

function extractMilitaryFlightSurge(d, history, nowMs) {
  const payload = d['military:flights:v1'];
  const flights = payload?.flights;
  if (!Array.isArray(flights)) return [];
  // Seeds keep old data for days when an upstream fails; that is not "now".
  if (safeNum(payload.fetchedAt) < nowMs - 4 * 3600_000) return [];
  // Theater = where the aircraft IS. operatorCountry only says who owns it.
  const counts = countBy(flights, f => theaterFromPoint(f.lat, f.lon));
  const { surges, learning } = detectSurges('military-flights', counts, history, { nowMs, minCount: 5 });
  if (learning.length > 0) console.log(`  military-flights: building baseline for ${learning.join(', ')}`);
  return surges.filter(s => !NON_THEATERS.has(s.theater)).slice(0, 3).map(({ theater, count, mean, z }) => {
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_MILITARY_FLIGHT_SURGE'] * surgeFactor(z);
    return {
      id: `mil-flights:${theater.replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_MILITARY_FLIGHT_SURGE',
      theater,
      summary: `Military flight surge: ${count} aircraft in ${theater} vs ${mean.toFixed(1)} typical (z ${z.toFixed(1)})`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: nowMs,
      contributingTypes: [],
      signalCount: 0,
    };
  });
}

function extractUnrestSurge(d, history, nowMs) {
  const events = d['unrest:events:v1']?.events;
  if (!Array.isArray(events)) return [];
  const recent = events.filter(e => {
    const t = safeNum(e.occurredAt);
    return t > nowMs - 24 * 3600_000 && t <= nowMs + 3600_000;
  });
  const counts = countBy(recent, e => {
    const byName = normalizeTheater(e.country);
    return NON_THEATERS.has(byName) ? theaterFromPoint(e.location?.latitude, e.location?.longitude) : byName;
  });
  const { surges, learning } = detectSurges('unrest', counts, history, { nowMs, minCount: 3 });
  if (learning.length > 0) console.log(`  unrest: building baseline for ${learning.join(', ')}`);
  return surges.filter(s => !NON_THEATERS.has(s.theater)).slice(0, 3).map(({ theater, count, mean, z }) => {
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_UNREST_SURGE'] * surgeFactor(z);
    return {
      id: `unrest:${theater.replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_UNREST_SURGE',
      theater,
      summary: `Unrest surge: ${count} events in ${theater} in past 24h vs ${mean.toFixed(1)} typical (z ${z.toFixed(1)})`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: nowMs,
      contributingTypes: [],
      signalCount: 0,
    };
  });
}

function extractTravelAdvisory(d, _history, nowMs) {
  const advisories = d['intelligence:advisories-bootstrap:v1']?.advisories;
  if (!Array.isArray(advisories)) return [];
  // "Do not travel" is a standing status for ~20 countries. Only a newly
  // issued or re-issued one is a signal.
  const seen = new Set();
  return advisories
    .filter(a => {
      const t = Date.parse(a.pubDate);
      if (a.level !== 'do-not-travel' || !a.country || seen.has(a.country)) return false;
      if (!(t > nowMs - 7 * 86400_000 && t <= nowMs + 86400_000)) return false;
      seen.add(a.country);
      return true;
    })
    .slice(0, 3)
    .map(a => {
      const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_TRAVEL_ADVISORY'];
      return {
        id: `advisory:${String(a.country).toLowerCase()}`,
        type: 'CROSS_SOURCE_SIGNAL_TYPE_TRAVEL_ADVISORY',
        theater: normalizeTheater(a.country),
        summary: `New "Do Not Travel" advisory: ${a.title || a.country}`.slice(0, 200),
        severity: scoreTier(score),
        severityScore: score,
        detectedAt: Date.parse(a.pubDate),
        contributingTypes: [],
        signalCount: 0,
      };
    });
}

function extractVixSpike(d) {
  const payload = d['market:stocks-bootstrap:v1'];
  if (!payload) return [];
  const quotes = Array.isArray(payload.quotes) ? payload.quotes : [];
  const vix = quotes.find(q => q.symbol === '^VIX' || q.symbol === 'VIX' || q.display === 'VIX');
  if (!vix || safeNum(vix.price) < 25) return [];
  const vixVal = safeNum(vix.price);
  const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_VIX_SPIKE'] * (vixVal > 40 ? 2 : vixVal > 30 ? 1.5 : 1.2);
  return [{
    id: 'vix:global-markets',
    type: 'CROSS_SOURCE_SIGNAL_TYPE_VIX_SPIKE',
    theater: 'Global Markets',
    summary: `VIX elevated at ${vixVal.toFixed(1)} — fear index signals market stress`,
    severity: scoreTier(score),
    severityScore: score,
    detectedAt: Date.now(),
    contributingTypes: [],
    signalCount: 0,
  }];
}

function extractCommodityShock(d) {
  const payload = d['market:commodities-bootstrap:v1'];
  if (!payload) return [];
  const quotes = Array.isArray(payload.quotes) ? payload.quotes : [];
  const signals = [];
  for (const q of quotes) {
    const change = safeNum(q.change);
    if (Math.abs(change) < 5) continue;
    const theater = (q.symbol === 'OIL' || q.symbol === 'CL=F' || q.display?.includes('Oil')) ? 'Persian Gulf' : 'Global Markets';
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_COMMODITY_SHOCK'] * Math.min(2, Math.abs(change) / 5);
    signals.push({
      id: `commodity:${(q.symbol || q.display || 'unknown').replace(/[^a-z0-9]/gi, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_COMMODITY_SHOCK',
      theater,
      summary: `Commodity shock: ${q.display || q.symbol} ${change > 0 ? '+' : ''}${change.toFixed(1)}% — ${Math.abs(change) > 10 ? 'extreme' : 'significant'} move`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: Date.now(),
      contributingTypes: [],
      signalCount: 0,
    });
  }
  return signals.slice(0, 3);
}

// NOTE: `country` is where the malicious host sits, not who is being attacked.
function extractCyberEscalation(d, history, nowMs) {
  const threats = d['cyber:threats-bootstrap:v2']?.threats;
  if (!Array.isArray(threats)) return [];
  const severe = threats.filter(t => t.country && /(^|_)(critical|high)$/i.test(String(t.severity || '')));
  const counts = countBy(severe, t => normalizeTheater(t.country));
  const { surges, learning } = detectSurges('cyber', counts, history, { nowMs, minCount: 5 });
  if (learning.length > 0) console.log(`  cyber: building baseline for ${learning.join(', ')}`);
  return surges.filter(s => !NON_THEATERS.has(s.theater)).slice(0, 3).map(({ theater, count, mean, z }) => {
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_CYBER_ESCALATION'] * surgeFactor(z);
    return {
      id: `cyber:${theater.replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_CYBER_ESCALATION',
      theater,
      summary: `Cyber escalation: ${count} critical/high indicators hosted in ${theater} vs ${mean.toFixed(1)} typical (z ${z.toFixed(1)})`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: nowMs,
      contributingTypes: [],
      signalCount: 0,
    };
  });
}

function extractShippingDisruption(d) {
  const payload = d['supply_chain:shipping:v2'];
  if (!payload) return [];
  const routes = Array.isArray(payload.routes) ? payload.routes : (Array.isArray(payload) ? payload : []);
  const disrupted = routes.filter(r => r.disrupted || r.status === 'disrupted' || safeNum(r.rerouting) > 10);
  if (disrupted.length === 0) return [];
  const theater = disrupted.some(r => String(r.name || '').toLowerCase().includes('red sea') || String(r.route || '').toLowerCase().includes('red sea'))
    ? 'Red Sea' : 'Global';
  const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_SHIPPING_DISRUPTION'] * Math.min(2, 1 + disrupted.length / 3);
  return [{
    id: `shipping:${theater.replace(/\s+/g, '-').toLowerCase()}`,
    type: 'CROSS_SOURCE_SIGNAL_TYPE_SHIPPING_DISRUPTION',
    theater,
    summary: `Shipping disruption: ${disrupted.length} route${disrupted.length > 1 ? 's' : ''} affected in ${theater}`,
    severity: scoreTier(score),
    severityScore: score,
    detectedAt: Date.now(),
    contributingTypes: [],
    signalCount: 0,
  }];
}

function extractSanctionsSurge(d) {
  const payload = d['sanctions:pressure:v1'];
  if (!payload) return [];
  const newCount = safeNum(payload.newEntryCount);
  if (newCount < 5) return [];
  const topCountry = (payload.countries || [])[0];
  const theater = normalizeTheater(topCountry?.countryName || '');
  const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_SANCTIONS_SURGE'] * Math.min(2, 1 + newCount / 20);
  return [{
    id: `sanctions:${theater.replace(/\s+/g, '-').toLowerCase()}`,
    type: 'CROSS_SOURCE_SIGNAL_TYPE_SANCTIONS_SURGE',
    theater,
    summary: `Sanctions surge: ${newCount} new designations — ${topCountry?.countryName || 'multiple countries'} most targeted`,
    severity: scoreTier(score),
    severityScore: score,
    detectedAt: Date.now(),
    contributingTypes: [],
    signalCount: 0,
  }];
}

function extractEarthquakeSignificant(d) {
  const payload = d['seismology:earthquakes:v1'];
  if (!payload) return [];
  const quakes = Array.isArray(payload.earthquakes) ? payload.earthquakes : (Array.isArray(payload) ? payload : []);
  const significant = quakes.filter(q => safeNum(q.magnitude) >= 6.5);
  if (significant.length === 0) return [];
  return significant.slice(0, 2).map(q => {
    const byPoint = theaterFromPoint(q.location?.latitude, q.location?.longitude);
    const theater = byPoint === 'Other' ? normalizeTheater(q.place) : byPoint;
    const mag = safeNum(q.magnitude);
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_EARTHQUAKE_SIGNIFICANT'] * (mag >= 7.5 ? 2 : mag >= 7.0 ? 1.5 : 1.2);
    return {
      id: `quake:${q.id || q.code || `${q.location?.latitude ?? 0}-${q.location?.longitude ?? 0}-${mag.toFixed(1)}`}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_EARTHQUAKE_SIGNIFICANT',
      theater,
      summary: `M${mag.toFixed(1)} earthquake — ${q.place || theater}`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: safeNum(q.occurredAt) || Date.now(),
      contributingTypes: [],
      signalCount: 0,
    };
  });
}

function extractRadiationAnomaly(d, _history, nowMs) {
  const readings = d['environment:radiation:v1']?.readings;
  if (!Array.isArray(readings)) return [];
  // Safecast is crowd-sourced: one odd sensor is noise, so require two devices
  // in the same 1-degree cell within the last 7 days.
  const cells = new Map();
  for (const r of readings) {
    if (!r.isAnomaly) continue;
    const t = Date.parse(r.capturedAt);
    if (!(t > nowMs - 7 * 86400_000)) continue;
    const key = `${Math.round(r.latitude)}:${Math.round(r.longitude)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push({ ...r, t });
  }
  return [...cells.entries()]
    .filter(([, rs]) => new Set(rs.map(r => r.deviceId || `${r.latitude},${r.longitude}`)).size >= 2)
    .slice(0, 2)
    .map(([key, rs]) => {
      const maxCpm = Math.max(...rs.map(r => safeNum(r.cpm)));
      const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_RADIATION_ANOMALY'];
      return {
        id: `radiation:${key}`,
        type: 'CROSS_SOURCE_SIGNAL_TYPE_RADIATION_ANOMALY',
        theater: theaterFromPoint(rs[0].latitude, rs[0].longitude),
        summary: `Radiation anomaly near ${key.replace(':', ', ')}: ${rs.length} elevated readings, peak ${maxCpm.toFixed(0)} CPM`,
        severity: scoreTier(score),
        severityScore: score,
        detectedAt: Math.max(...rs.map(r => r.t)),
        contributingTypes: [],
        signalCount: 0,
      };
    });
}

function extractInfrastructureOutage(d, _history, nowMs) {
  const payload = d['infra:outages:v1'];
  if (!payload) return [];
  const outages = Array.isArray(payload.outages) ? payload.outages : (Array.isArray(payload) ? payload : []);
  const major = outages.filter(o =>
    (o.severity === 'OUTAGE_SEVERITY_MAJOR' || o.severity === 'OUTAGE_SEVERITY_TOTAL') &&
    (!safeNum(o.endedAt) || safeNum(o.endedAt) > nowMs)) // the feed covers 7 days; keep ongoing only;
  if (major.length === 0) return [];
  const regionMap = new Map();
  for (const o of major) {
    const theater = normalizeTheater(o.country);
    regionMap.set(theater, (regionMap.get(theater) || 0) + 1);
  }
  const signals = [];
  for (const [theater, count] of regionMap) {
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_INFRASTRUCTURE_OUTAGE'] * Math.min(2, 1 + count / 3);
    signals.push({
      id: `outage:${theater.replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_INFRASTRUCTURE_OUTAGE',
      theater,
      summary: `Infrastructure outage: ${count} ongoing major outage${count > 1 ? 's' : ''} in ${theater}`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: Date.now(),
      contributingTypes: [],
      signalCount: 0,
    });
  }
  return signals.slice(0, 2);
}

function extractWildfireEscalation(d, history, nowMs) {
  const fires = d['wildfire:fires:v1']?.fireDetections;
  if (!Array.isArray(fires)) return [];
  // Fire radiative power, not brightness: VIIRS brightness saturates near 367 K.
  const intense = fires.filter(f => safeNum(f.frp) >= 100);
  const counts = countBy(intense, f => normalizeTheater(f.region));
  const { surges, learning } = detectSurges('wildfire', counts, history, { nowMs, minCount: 5 });
  if (learning.length > 0) console.log(`  wildfire: building baseline for ${learning.join(', ')}`);
  return surges.filter(s => !NON_THEATERS.has(s.theater)).slice(0, 3).map(({ theater, count, mean, z }) => {
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_WILDFIRE_ESCALATION'] * surgeFactor(z);
    return {
      id: `wildfire:${theater.replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_WILDFIRE_ESCALATION',
      theater,
      summary: `Wildfire escalation: ${count} intense fires (100+ MW) in ${theater} vs ${mean.toFixed(1)} typical (z ${z.toFixed(1)})`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: nowMs,
      contributingTypes: [],
      signalCount: 0,
    };
  });
}

function extractDisplacementSurge(d) {
  const payload = d[`displacement:summary:v1:${new Date().getFullYear()}`];
  if (!payload) return [];
  const crises = Array.isArray(payload.crises) ? payload.crises : (Array.isArray(payload) ? payload : []);
  const surges = crises.filter(c => safeNum(c.newDisplacements) > 50000 || c.trend === 'rising');
  if (surges.length === 0) return [];
  return surges.slice(0, 2).map(c => {
    const theater = normalizeTheater(c.country || c.region || '');
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_DISPLACEMENT_SURGE'] * Math.min(2, 1 + safeNum(c.newDisplacements) / 100000);
    return {
      id: `displacement:${theater.replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_DISPLACEMENT_SURGE',
      theater,
      summary: `Displacement surge: ${c.country || theater} — ${safeNum(c.newDisplacements).toLocaleString()} new displaced persons`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: Date.now(),
      contributingTypes: [],
      signalCount: 0,
    };
  });
}

function extractForecastDeterioration(d) {
  const payload = d['forecast:predictions:v2'];
  if (!payload) return [];
  const predictions = Array.isArray(payload.predictions) ? payload.predictions : (Array.isArray(payload) ? payload : []);
  const deteriorating = predictions.filter(p => p.trend === 'deteriorating' || p.direction === 'negative' || safeNum(p.probability) > 0.65);
  if (deteriorating.length === 0) return [];
  return deteriorating.slice(0, 2).map(p => {
    const theater = normalizeTheater(p.region || p.country || p.theater || '');
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_FORECAST_DETERIORATION'] * Math.min(2, 1 + safeNum(p.probability));
    return {
      id: `forecast:${p.id || (p.title || p.label || theater).replace(/\s+/g, '-').toLowerCase().slice(0, 40)}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_FORECAST_DETERIORATION',
      theater,
      summary: `Forecast deterioration: ${p.title || p.label || 'Geopolitical risk'} — ${Math.round(safeNum(p.probability) * 100)}% probability`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: Date.now(),
      contributingTypes: [],
      signalCount: 0,
    };
  });
}

function extractMarketStress(d) {
  const payload = d['market:stocks-bootstrap:v1'];
  if (!payload) return [];
  const quotes = Array.isArray(payload.quotes) ? payload.quotes : [];
  const spx = quotes.find(q => q.symbol === '^GSPC' || q.symbol === 'SPX' || q.display === 'S&P 500');
  if (!spx) return [];
  const change = safeNum(spx.change);
  if (Math.abs(change) < 2) return [];
  const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_MARKET_STRESS'] * Math.min(2, Math.abs(change) / 2);
  return [{
    id: 'market-stress:global',
    type: 'CROSS_SOURCE_SIGNAL_TYPE_MARKET_STRESS',
    theater: 'Global Markets',
    summary: `Market stress: S&P 500 ${change > 0 ? '+' : ''}${change.toFixed(1)}% — ${Math.abs(change) > 4 ? 'extreme' : 'significant'} session move`,
    severity: scoreTier(score),
    severityScore: score,
    detectedAt: Date.now(),
    contributingTypes: [],
    signalCount: 0,
  }];
}

function extractWeatherExtreme(d) {
  const payload = d['weather:alerts:v1'];
  if (!payload) return [];
  const alerts = Array.isArray(payload.alerts) ? payload.alerts : (Array.isArray(payload) ? payload : []);
  const extreme = alerts.filter(a => String(a.severity).toLowerCase() === 'extreme');
  if (extreme.length === 0) return [];
  // This feed is the US National Weather Service, so every alert is in the US.
  const regionMap = new Map();
  for (const a of extreme) {
    const theater = 'North America';
    regionMap.set(theater, (regionMap.get(theater) || 0) + 1);
  }
  const signals = [];
  for (const [theater, count] of regionMap) {
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_WEATHER_EXTREME'] * Math.min(2, 1 + count / 5);
    signals.push({
      id: `weather:${theater.replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_WEATHER_EXTREME',
      theater,
      summary: `Extreme weather: ${count} active extreme alert${count > 1 ? 's' : ''} in ${theater}`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: Date.now(),
      contributingTypes: [],
      signalCount: 0,
    });
  }
  return signals.slice(0, 2);
}

const GDELT_TONE_TOPICS = ['military', 'nuclear', 'maritime'];

function extractMediaToneDeterioration(d) {
  const signals = [];
  for (const topic of GDELT_TONE_TOPICS) {
    const tonePayload = d[`gdelt:intel:tone:${topic}`];
    if (!tonePayload) continue;
    const series = Array.isArray(tonePayload.data) ? tonePayload.data : [];
    if (series.length < 3) continue;
    const last3 = series.slice(-3);
    const vals = last3.map(p => safeNum(p.value));
    const isDeclining = vals[0] > vals[1] && vals[1] > vals[2];
    const finalVal = vals[2];
    if (!isDeclining || finalVal >= -1.5) continue;
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_MEDIA_TONE_DETERIORATION'] * Math.min(2, Math.abs(finalVal) / 3);
    signals.push({
      id: `gdelt-tone:${topic}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_MEDIA_TONE_DETERIORATION',
      theater: topic === 'maritime' ? 'Indo-Pacific' : 'Global',
      summary: `Media tone deterioration: ${topic} coverage tone ${finalVal.toFixed(2)} (3-point declining trend)`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: Date.now(),
      contributingTypes: [],
      signalCount: 0,
    });
  }
  // Fallback: bundled gdelt-intel topics array if per-topic keys unavailable
  if (signals.length === 0) {
    const payload = d['intelligence:gdelt-intel:v1'];
    const topics = Array.isArray(payload?.topics) ? payload.topics : [];
    for (const topic of topics) {
      const avgTone = safeNum(topic.avgTone || topic.tone);
      if (avgTone > -3) continue;
      const theater = normalizeTheater(topic.region || topic.country || '');
      const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_MEDIA_TONE_DETERIORATION'] * Math.min(2, Math.abs(avgTone) / 3);
      signals.push({
        id: `gdelt-tone:${(topic.id || topic.label || 'unknown').replace(/\s+/g, '-').toLowerCase().slice(0, 40)}`,
        type: 'CROSS_SOURCE_SIGNAL_TYPE_MEDIA_TONE_DETERIORATION',
        theater,
        summary: `Media tone deterioration: "${topic.label || topic.topic}" avg tone ${avgTone.toFixed(1)}`,
        severity: scoreTier(score),
        severityScore: score,
        detectedAt: Date.now(),
        contributingTypes: [],
        signalCount: 0,
      });
      if (signals.length >= 2) break;
    }
  }
  return signals.slice(0, 2);
}

function extractRiskScoreSpike(d) {
  const payload = d['risk:scores:sebuf:stale:v1'];
  if (!payload) return [];
  const ciiScores = Array.isArray(payload.ciiScores) ? payload.ciiScores : [];
  const spiking = ciiScores.filter(s => safeNum(s.combinedScore) > 80 || s.trend === 'TREND_DIRECTION_RISING');
  if (spiking.length === 0) return [];
  return spiking.slice(0, 3).map(s => {
    const theater = normalizeTheater(s.region || '');
    const score = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_RISK_SCORE_SPIKE'] * Math.min(2, safeNum(s.combinedScore) / 60);
    return {
      id: `risk:${(s.region || 'unknown').replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_RISK_SCORE_SPIKE',
      theater,
      summary: `Risk score spike: ${s.region || 'unknown'} CII score ${safeNum(s.combinedScore).toFixed(0)} — trend ${s.trend === 'TREND_DIRECTION_RISING' ? 'rising' : 'elevated'}`,
      severity: scoreTier(score),
      severityScore: score,
      detectedAt: Date.now(),
      contributingTypes: [],
      signalCount: 0,
    };
  });
}

// ── Composite escalation detector ─────────────────────────────────────────────
// Fires when >=3 signals from DIFFERENT categories share the same theater.
function detectCompositeEscalation(signals) {
  const theaterMap = new Map();
  for (const sig of signals) {
    if (sig.type === 'CROSS_SOURCE_SIGNAL_TYPE_COMPOSITE_ESCALATION') continue;
    const category = TYPE_CATEGORY[sig.type] || 'other';
    if (!theaterMap.has(sig.theater)) theaterMap.set(sig.theater, new Map());
    const categoryMap = theaterMap.get(sig.theater);
    if (!categoryMap.has(category)) categoryMap.set(category, []);
    categoryMap.get(category).push(sig);
  }

  const composites = [];
  for (const [theater, categoryMap] of theaterMap) {
    if (NON_THEATERS.has(theater)) continue; // not a place: nothing is "co-located" there
    if (categoryMap.size < 3) continue; // Need >=3 distinct categories
    const contributingTypes = [];
    let totalScore = 0;
    let signalCount = 0;
    for (const [, categorySigs] of categoryMap) {
      for (const s of categorySigs) {
        contributingTypes.push(s.type.replace('CROSS_SOURCE_SIGNAL_TYPE_', '').replace(/_/g, ' ').toLowerCase());
        totalScore += s.severityScore;
        signalCount++;
      }
    }
    const compositeScore = BASE_WEIGHT['CROSS_SOURCE_SIGNAL_TYPE_COMPOSITE_ESCALATION'] * Math.min(3, 1 + categoryMap.size / 3) + totalScore * 0.2;
    composites.push({
      id: `composite:${theater.replace(/\s+/g, '-').toLowerCase()}`,
      type: 'CROSS_SOURCE_SIGNAL_TYPE_COMPOSITE_ESCALATION',
      theater,
      summary: `Composite escalation in ${theater}: ${categoryMap.size} signal categories co-firing (${contributingTypes.slice(0, 4).join(', ')}${contributingTypes.length > 4 ? ' ...' : ''})`,
      severity: scoreTier(compositeScore),
      severityScore: compositeScore,
      detectedAt: Date.now(),
      contributingTypes: [...new Set(contributingTypes)],
      signalCount,
    });
  }
  return composites;
}

const EXTRACTORS = [
  extractThermalSpike,
  extractGpsJamming,
  extractMilitaryFlightSurge,
  extractUnrestSurge,
  extractTravelAdvisory,
  extractVixSpike,
  extractCommodityShock,
  extractCyberEscalation,
  extractShippingDisruption,
  extractSanctionsSurge,
  extractEarthquakeSignificant,
  extractRadiationAnomaly,
  extractInfrastructureOutage,
  extractWildfireEscalation,
  extractDisplacementSurge,
  extractForecastDeterioration,
  extractMarketStress,
  extractWeatherExtreme,
  extractMediaToneDeterioration,
  extractRiskScoreSpike,
];

/**
 * @param {Record<string, any>} sourceData parsed payloads by Redis key
 * @param {{series?: object}} history rolling baselines; mutated with this run's counts
 */
export function buildSignals(sourceData, history = { series: {} }, nowMs = Date.now()) {
  const allSignals = [];
  for (const extractor of EXTRACTORS) {
    try {
      allSignals.push(...extractor(sourceData, history, nowMs));
    } catch (err) {
      console.warn(`  Extractor ${extractor.name} failed: ${err.message}`);
    }
  }
  const composites = detectCompositeEscalation(allSignals);
  allSignals.sort((a, b) => (b.severityScore - a.severityScore) || (b.detectedAt - a.detectedAt));

  const MAX_SIGNALS = 30;
  return {
    signals: [...composites, ...allSignals].slice(0, MAX_SIGNALS),
    evaluatedAt: nowMs,
    compositeCount: composites.length,
  };
}
