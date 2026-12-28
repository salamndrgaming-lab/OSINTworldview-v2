import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FLIGHT_TILE, SHIP_TILE, advance, columns, tilesInView } from '../src/services/live/tiles.ts';
import { classifyPlane, classifySatellite, classifyShip } from '../src/services/live/classify.ts';
import { ALL_LIVE_ICONS, EVENT_TYPES, LIVE_ICON_MAPPING, iconSvg } from '../src/config/live-icons.ts';
// @ts-expect-error plain JS module
import * as api from '../api/_tiles.js';
// @ts-expect-error plain JS module
import { classify, headlineFromUrl, mergeEvents, missingFiles, parseRow, placeFit } from '../api/_conflict-events.js';
// @ts-expect-error plain JS module
import { fromOpenSky, slim } from '../api/adsb.js';
// @ts-expect-error plain JS module
import { toShips } from '../api/live-ships.js';
// @ts-expect-error plain JS module
import { unzipFirst } from '../api/live-conflicts.js';

const NM = 60;

describe('map tiles', () => {
  it('match between browser and server', () => {
    assert.deepEqual(api.FLIGHT_TILE, FLIGHT_TILE);
    assert.deepEqual(api.SHIP_TILE, SHIP_TILE);
    for (const grid of [FLIGHT_TILE, SHIP_TILE]) for (let row = 0; row < 180 / grid.rowDeg; row++) assert.equal(api.columns(row, grid), columns(row, grid));
  });
  it('fit inside the 250 nm circle the aircraft source allows', () => {
    for (let row = 0; row < 36; row++) {
      const b = api.tileBounds(`${row}_0`, FLIGHT_TILE);
      const c = api.tileCenter(`${row}_0`, FLIGHT_TILE);
      for (const lat of [b.south, b.north]) {
        const toRad = Math.PI / 180;
        const cos = Math.sin(c.lat * toRad) * Math.sin(lat * toRad) + Math.cos(c.lat * toRad) * Math.cos(lat * toRad) * Math.cos((b.west - c.lon) * toRad);
        assert.ok((Math.acos(Math.min(1, cos)) / toRad) * NM <= 250.5, `row ${row} corner is out of range`);
      }
    }
  });
  it('rejects anything that is not a tile', () => { for (const id of ['', '99_0', '0_99', '1', '../x', '-1_2']) assert.equal(api.tileBounds(id, SHIP_TILE), null); });
  it('starts with the tile in the middle of the view', () => {
    const { ids, total } = tilesInView({ south: 40, west: -20, north: 60, east: 20 }, SHIP_TILE, 3);
    assert.equal(ids.length, 3);
    assert.equal(total, 15);
    assert.match(ids[0]!, /^1[34]_1[78]$/);
  });
});

describe('movement', () => {
  it('moves along the course', () => {
    const [lon, lat] = advance(0, 0, 600, 90, 3600);
    assert.ok(Math.abs(lon - 10) < 0.01 && Math.abs(lat) < 0.01);
    assert.ok(Math.abs(advance(10, 50, 60, 0, 3600)[1] - 51) < 0.01);
    assert.ok(advance(179.9, 0, 600, 90, 600)[0] < 0, 'crosses the date line');
  });
});

describe('icons', () => {
  it('give every event type its own picture and colour', () => {
    const types = Object.keys(EVENT_TYPES);
    assert.equal(new Set(types.map((x) => iconSvg(`event-${x}`))).size, types.length);
    assert.equal(new Set(Object.values(EVENT_TYPES).map((x) => x.color)).size, types.length);
    for (const name of ALL_LIVE_ICONS) assert.ok(LIVE_ICON_MAPPING[name]);
  });
  it('cover every type the server can send', () => {
    const src = readFileSync(new URL('../api/_conflict-events.js', import.meta.url), 'utf8');
    for (const [, type] of src.matchAll(/^ {2}\['(\w+)',/gm)) assert.ok(type! in EVENT_TYPES, `${type} has no icon`);
  });
});

describe('classification', () => {
  const plane = (x: object) => classifyPlane({ hex: 'a', lat: 0, lon: 0, ...x });
  it('aircraft', () => {
    assert.deepEqual(plane({ t: 'C17', dbFlags: 1, flight: 'RCH123' }), { category: 'military', icon: 'heavy' });
    assert.deepEqual(plane({ t: 'F35', dbFlags: 1 }), { category: 'military', icon: 'fighter' });
    assert.deepEqual(plane({ t: 'A20N', flight: 'EZY12AB' }), { category: 'airline', icon: 'airliner' });
    assert.equal(plane({ t: 'B77L', flight: 'FDX9012' }).category, 'cargo');
    assert.equal(plane({ t: 'EC35', category: 'A7' }).icon, 'helicopter');
    assert.equal(plane({ t: 'A20N', flight: 'EZY12AB', squawk: '7700' }).category, 'emergency');
  });
  it('ships and satellites', () => {
    assert.deepEqual([35, 84, 70, 60, 30, 52, 0].map(classifyShip), ['navy', 'tanker', 'cargo', 'passenger', 'fishing', 'service', 'other']);
    assert.deepEqual(['ISS (ZARYA)', 'STARLINK-1234', 'YAOGAN-30', 'NAVSTAR 81', 'NOAA 20', 'ONEWEB-0012', 'CALSPHERE 1'].map(classifySatellite), ['station', 'starlink', 'recon', 'nav', 'weather', 'comms', 'other']);
  });
});

describe('source formats', () => {
  it('drops airport vehicles and records without a position', () => {
    assert.deepEqual(slim([{ hex: 'a', t: 'GND', lat: 1, lon: 1 }, { hex: 'b' }, { hex: 'c', lat: 1, lon: 2, flight: 'BA1  ', junk: 1 }]), [{ hex: 'c', flight: 'BA1', lat: 1, lon: 2 }]);
  });
  it('converts OpenSky units', () => {
    const [a] = fromOpenSky([['abc', 'DLH1 ', 'Germany', 990, 1000, 8, 50, 10000, false, 250, 90, 0, null, 10100, '1000']], 1000);
    assert.equal(a.alt_baro, 32808);
    assert.equal(a.gs, 486);
    assert.equal(a.seen_pos, 10);
  });
  it('shrinks ships to rows', () => {
    const rows = toShips({ features: [{ geometry: { coordinates: [1.23456, 50] }, properties: { mmsi: 1, name: 'X', type: 70, sog: 5, heading: 511, seen: '2026-01-01T00:00:00Z' } }, { geometry: { coordinates: [0, 0] }, properties: { mmsi: 2, kind: 'aton' } }] }, Date.parse('2026-01-01T00:01:00Z'));
    assert.deepEqual(rows, [[1, 'X', 1.2346, 50, 70, 5, null, null, null, '', 60]]);
  });
  it('unzips a GDELT file', async () => {
    const { deflateRawSync } = await import('node:zlib');
    const data = deflateRawSync(Buffer.from('hello\tworld'));
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(1, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(data.length, 20);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt32LE(31 + data.length, 16);
    const zip = Buffer.concat([local, Buffer.from('a'), data, central, end]);
    assert.equal(await unzipFirst(new Uint8Array(zip).buffer), 'hello\tworld');
  });
});

describe('conflict events', () => {
  const NOW = Date.UTC(2026, 11, 28, 3);
  const row = (o: { code?: string; type1?: string; place?: string; cc?: string; geo?: string; url?: string; date?: string; id?: string }) => {
    const c = Array(61).fill('');
    Object.assign(c, { 0: o.id ?? '1', 1: o.date ?? '20261228', 6: 'RUSSIA', 12: o.type1 ?? 'MIL', 26: o.code ?? '190', 33: '4', 51: o.geo ?? '4', 52: o.place ?? "Odesa, Odes'ka Oblast', Ukraine", 53: o.cc ?? 'UP', 56: '46.48', 57: '30.72', 59: '20261228024500', 60: o.url ?? 'https://www.x.com/2026/12/28/russian-drone-attack-hits-odesa-port-88123456.html' });
    return c.join('\t');
  };
  it('reads a located report', () => {
    const e = parseRow(row({}));
    assert.equal(e.type, 'drone');
    assert.equal(e.title, 'Russian drone attack hits odesa port');
    assert.equal(e.links[0].domain, 'x.com');
  });
  it('ignores stories that are not armed conflict, not recent or not located', () => {
    assert.equal(parseRow(row({ url: 'https://x.com/raiders-attack-wins-football-game-tonight' })), null);
    assert.equal(parseRow(row({ date: '20261201' })), null);
    assert.equal(parseRow(row({ geo: '1' })), null);
    assert.equal(parseRow(row({ code: '042' })), null);
    assert.equal(parseRow(row({ cc: 'US', type1: 'COP', place: 'Chicago, Illinois, United States', url: 'https://x.com/man-killed-in-chicago-attack-overnight' })), null);
    assert.equal(parseRow(row({ place: "Kinzhal, Magadanskaya Oblast', Russia", url: 'https://x.com/first-missile-strike-on-russia-territory' })), null);
  });
  it('knows who was hit from who attacked', () => {
    assert.ok(placeFit('Strike near the lebanese capital kills three', 'Beirut, Beyrouth, Lebanon') > 0);
    assert.equal(placeFit('Israel strikes targets in southern lebanon', 'Tel Aviv, Israel'), 0);
  });
  it('picks the most specific type', () => {
    const type = (h: string) => classify('190', h).type;
    assert.equal(type('Air defence shoots down 40 drones over kyiv'), 'airdefence');
    assert.equal(type('Us aircraft carrier enters red sea'), 'naval');
    assert.equal(type('Nato sends troops to border'), 'troops');
    assert.equal(type('Army captures key town'), 'territory');
    assert.equal(type('Israel kills hezbollah commander'), 'assassination');
    assert.equal(classify('194', 'Something happened there').type, 'artillery');
  });
  it('shows one marker per story and counts separate outlets', () => {
    const base = { type: 'drone', lat: 46.48, lon: 30.72, place: 'Odesa', title: 'Drones hit odesa', reports: 2, fit: 5, time: NOW };
    const merged = mergeEvents([
      { ...base, id: 'a', links: [{ domain: 'x.com', url: '1' }] },
      { ...base, id: 'b', lat: 55, lon: 37, place: 'Moscow', fit: 2, links: [{ domain: 'x.com', url: '1' }] },
      { ...base, id: 'c', title: 'Odesa under attack', links: [{ domain: 'y.com', url: '2' }], time: NOW - 3600_000 },
      { ...base, id: 'd', title: 'Old', links: [{ domain: 'z.com', url: '3' }], time: NOW - 72 * 3600_000 },
    ], NOW);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].place, 'Odesa');
    assert.equal(merged[0].links.length, 2);
  });
  it('asks only for the files it lacks, newest first', () => {
    assert.deepEqual(missingFiles('20261228003000', new Set(['20261228001500']), 4), ['20261228003000', '20261228000000', '20261227234500']);
  });
  it('keeps numbers that are part of the headline', () => {
    assert.equal(headlineFromUrl('https://x.com/34-killed-in-attack-on-village/'), '34 killed in attack on village');
    assert.equal(headlineFromUrl('https://x.com/2026-12-27-rebels-attack-town-in-mali'), 'Rebels attack town in mali');
  });
  it('skips talk of what might happen', () => { assert.equal(parseRow(row({ url: 'https://x.com/zelensky-warns-of-massive-strike-on-odesa' })), null); });
  it('makes no title it cannot support', () => { assert.equal(headlineFromUrl('https://x.com/news/articles/c99abcd1x'), ''); });
});

describe('radiation alerts', () => {
  it('do not call one device many sensors', async () => {
    // @ts-expect-error plain JS module
    const { checkRadiationAlerts } = await import('../scripts/lib/alert-rules.mjs');
    const reading = (deviceId: number) => ({ isAnomaly: true, latitude: 1, longitude: 1, cpm: 1364, deviceId, capturedAt: new Date().toISOString() });
    const alert = (devices: number[]) => checkRadiationAlerts({ readings: devices.map(reading), anomalyThreshold: 100 }, new Set())[0];
    assert.equal(alert([7, 7, 7, 7]).severity, 'medium');
    assert.match(alert([7, 7, 7, 7]).title, /1 sensor\)/);
    assert.equal(alert([1, 2, 3]).severity, 'critical');
  });
});
