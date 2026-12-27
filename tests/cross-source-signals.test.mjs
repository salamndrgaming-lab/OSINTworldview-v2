// Fixtures mirror exactly what the seed-*.mjs scripts write to Redis.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildSignals } from '../scripts/lib/cross-source-signals.mjs';
import { normalizeTheater, theaterFromPoint } from '../scripts/lib/theaters.mjs';
import { detectSurges, MIN_SAMPLES } from '../scripts/lib/signal-baseline.mjs';
import { checkQuakeAlerts } from '../scripts/lib/alert-rules.mjs';

const NOW = Date.UTC(2026, 11, 26, 18);
const H = 3600_000;
const flights = (n, lat = 34, lon = 35) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, lat, lon, operator: 'usaf', operatorCountry: 'USA' }));
const milFeed = (n, at = NOW) => ({ 'military:flights:v1': { flights: flights(n), fetchedAt: at } });
const unrest = (n, over = {}) => ({ 'unrest:events:v1': { events: Array.from({ length: n }, (_, i) => ({ id: `u${i}`, country: 'Ukraine', region: 'Kherson', location: { latitude: 46.6, longitude: 32.6 }, occurredAt: NOW - H, severity: 'SEVERITY_LEVEL_HIGH', ...over })) } });
const cyber = (n) => ({ 'cyber:threats-bootstrap:v2': { threats: Array.from({ length: n }, () => ({ severity: 'CRITICALITY_LEVEL_HIGH', country: 'UA' })) } });
const steady = (metric, theater, count, n = MIN_SAMPLES + 2) => ({ [`${metric}|${theater}`]: Array.from({ length: n }, (_, i) => [NOW - (n - i) * 3 * H, count]) });
const run = (data, series = {}) => buildSignals(data, { series }, NOW).signals;

describe('theaters', () => {
  it('maps codes, names, slugs and coordinates to the same theater', () => {
    for (const x of ['UA', 'Ukraine', 'ukraine-russia', 'Kyiv, Ukraine']) assert.equal(normalizeTheater(x), 'Eastern Europe', x);
    assert.equal(theaterFromPoint(50.4, 30.5), 'Eastern Europe');
    assert.equal(normalizeTheater('iran-iraq'), 'Middle East');
  });
  it('matches whole words only', () => {
    assert.equal(normalizeTheater('Romania'), 'Eastern Europe'); // not Oman
    assert.equal(normalizeTheater('Nigeria'), 'Sub-Saharan Africa');
    assert.equal(normalizeTheater('Papua New Guinea'), 'Oceania');
  });
  it('point lookup agrees with country lookup for capitals', () => {
    const capitals = { TR: [39.9, 32.9], EG: [30, 31.2], LY: [32.9, 13.2], SD: [15.5, 32.5], YE: [15.3, 44.2], IL: [31.8, 35.2], IR: [35.7, 51.4], AF: [34.5, 69.2], IN: [28.6, 77.2], TW: [25, 121.5], PH: [14.6, 121], VN: [21, 105.8], KP: [39, 125.7], JP: [35.7, 139.7], ID: [-6.2, 106.8], AU: [-35.3, 149.1], PL: [52.2, 21], DE: [52.5, 13.4], AT: [48.2, 16.4], HU: [47.5, 19], GR: [38, 23.7], GE: [41.7, 44.8], RU: [55.7, 37.6], GB: [51.5, -0.1], US: [38.9, -77], MX: [19.4, -99.1], BR: [-15.8, -47.9], VE: [10.5, -66.9], ET: [9, 38.7], UZ: [41.3, 69.2] };
    for (const [cc, [lat, lon]] of Object.entries(capitals)) assert.equal(theaterFromPoint(lat, lon), normalizeTheater(cc), cc);
  });
  it('does not invent a place', () => {
    assert.equal(normalizeTheater(''), 'Global');
    assert.equal(normalizeTheater('Atlantis'), 'Other');
    assert.equal(theaterFromPoint(null, null), 'Other');
  });
});

describe('baselines', () => {
  it('stays silent until it has enough history', () => {
    assert.deepEqual(run(milFeed(40)), []);
  });
  it('routine activity is not a surge; a real jump is', () => {
    const series = steady('military-flights', 'Middle East', 8);
    assert.deepEqual(run(milFeed(9), structuredClone(series)), []);
    const [s] = run(milFeed(30), structuredClone(series));
    assert.equal(s.type, 'CROSS_SOURCE_SIGNAL_TYPE_MILITARY_FLIGHT_SURGE');
    assert.equal(s.theater, 'Middle East'); // location, not operator country
  });
  it('ignores a feed that stopped updating', () => {
    assert.deepEqual(run(milFeed(30, NOW - 10 * H), steady('military-flights', 'Middle East', 8)), []);
  });
  it('records quiet runs as zero and ignores immediate re-runs', () => {
    const history = { series: steady('m', 'X', 5) };
    const before = history.series['m|X'].length;
    detectSurges('m', new Map(), history, { nowMs: NOW });
    detectSurges('m', new Map([['X', 50]]), history, { nowMs: NOW + 60_000 });
    assert.equal(history.series['m|X'].length, before + 1);
    assert.equal(history.series['m|X'].at(-1)[1], 0);
  });
});

describe('extractors read real seed shapes', () => {
  it('old unrest is not "past 24h"', () => {
    assert.deepEqual(run(unrest(20, { occurredAt: NOW - 40 * 24 * H }), steady('unrest', 'Eastern Europe', 1)), []);
    assert.equal(run(unrest(20), steady('unrest', 'Eastern Europe', 1)).length, 1);
  });
  it('sees prefixed cyber severities', () => {
    assert.equal(run(cyber(30), steady('cyber', 'Eastern Europe', 3)).length, 1);
  });
  it('outages: major and ongoing only', () => {
    const o = (x) => run({ 'infra:outages:v1': { outages: [{ country: 'Iran', severity: 'OUTAGE_SEVERITY_TOTAL', endedAt: 0, ...x }] } }).length;
    assert.equal(o({}), 1);
    assert.equal(o({ endedAt: NOW - H }), 0);
    assert.equal(o({ severity: 'OUTAGE_SEVERITY_PARTIAL' }), 0);
  });
  it('travel advisories: new ones only', () => {
    const a = (days) => run({ 'intelligence:advisories-bootstrap:v1': { advisories: [{ title: 'Mali - Level 4: Do Not Travel', country: 'ML', level: 'do-not-travel', pubDate: new Date(NOW - days * 24 * H).toISOString() }] } });
    assert.equal(a(1)[0].theater, 'Sub-Saharan Africa');
    assert.equal(a(90).length, 0);
  });
  it('radiation needs two independent sensors', () => {
    const r = (ids) => run({ 'environment:radiation:v1': { readings: ids.map((deviceId) => ({ isAnomaly: true, latitude: 37.4, longitude: 141, cpm: 400, capturedAt: new Date(NOW - H).toISOString(), deviceId })) } }).length;
    assert.equal(r([1]), 0);
    assert.equal(r([1, 2]), 1);
  });
  it('thermal spike needs a baseline', () => {
    const t = (x) => run({ 'thermal:escalation:v1': { clusters: [{ id: 'c', regionLabel: 'Ukraine', status: 'THERMAL_STATUS_SPIKE', zScore: 3, observationCount: 20, baselineExpectedCount: 4, lastDetectedAt: new Date(NOW).toISOString(), ...x }] } }).length;
    assert.equal(t({}), 1);
    assert.equal(t({ baselineExpectedCount: 0 }), 0);
  });
});

describe('composite escalation', () => {
  const gps = { 'intelligence:gpsjam:v2': { fetchedAt: NOW, hexes: [{ level: 'high', npAvg: 0.2, region: 'ukraine-russia' }] } };
  const series = () => ({ ...steady('unrest', 'Eastern Europe', 1), ...steady('cyber', 'Eastern Europe', 3) });
  it('joins three feeds that name the place differently', () => {
    const [c] = run({ ...gps, ...unrest(20), ...cyber(30) }, series());
    assert.equal(c.type, 'CROSS_SOURCE_SIGNAL_TYPE_COMPOSITE_ESCALATION');
    assert.equal(c.theater, 'Eastern Europe');
  });
  it('two categories are not enough', () => {
    assert.ok(run({ ...gps, ...unrest(20) }, series()).every((s) => !s.type.endsWith('COMPOSITE_ESCALATION')));
  });
  it('fires and thermal spikes count as one source', () => {
    const fires = { 'wildfire:fires:v1': { fireDetections: Array.from({ length: 30 }, () => ({ region: 'Ukraine', frp: 200 })) } };
    const thermal = { 'thermal:escalation:v1': { clusters: [{ id: 'c', regionLabel: 'Ukraine', status: 'THERMAL_STATUS_SPIKE', zScore: 3, observationCount: 20, baselineExpectedCount: 4 }] } };
    const out = run({ ...gps, ...fires, ...thermal }, steady('wildfire', 'Eastern Europe', 1));
    assert.equal(out.length, 3);
    assert.ok(out.every((s) => !s.type.endsWith('COMPOSITE_ESCALATION')));
  });
});

describe('earthquake alerts', () => {
  const quake = (x = {}) => ({ earthquakes: [{ id: 'us1', place: 'near Tokyo, Japan', magnitude: 7.8, depthKm: 10, location: { latitude: 35, longitude: 139 }, occurredAt: NOW - 10 * 60_000, ...x }] });
  it('alerts once on a strong recent quake', () => {
    const seen = new Set();
    const [a] = checkQuakeAlerts(quake(), seen, NOW);
    assert.equal(a.severity, 'critical');
    assert.match(a.details, /10km/);
    assert.deepEqual(checkQuakeAlerts(quake(), seen, NOW), []);
  });
  it('catches quakes between 3-hourly runs, skips old and weak ones', () => {
    assert.equal(checkQuakeAlerts(quake({ occurredAt: NOW - 5 * H }), new Set(), NOW).length, 1);
    assert.equal(checkQuakeAlerts(quake({ occurredAt: NOW - 20 * H }), new Set(), NOW).length, 0);
    assert.equal(checkQuakeAlerts(quake({ magnitude: 5 }), new Set(), NOW).length, 0);
  });
});
