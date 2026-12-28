import type { EventType, VehicleIcon } from '@/config/live-icons';
import { PLANE_CATEGORIES, SHIP_CATEGORIES, classifyPlane, classifyShip, type AircraftRecord, type Rgb } from './classify';

/** Something that moves. Positions are carried forward between reports using speed and course. */
export interface Track {
  id: string;
  lon: number; lat: number;           // where it is drawn now
  fixLon: number; fixLat: number;     // last reported position
  fixAt: number;                      // when that was, ms
  knots: number; course: number; heading: number;
  category: string; icon: VehicleIcon; color: Rgb;
  label: string;
  path: Array<[number, number]>;      // reported positions seen while the page was open
  plane?: AircraftRecord;
  ship?: { mmsi: string; type: number; nav: number | null; dest: string };
}

export interface ConflictEvent {
  id: string; type: EventType; lat: number; lon: number; place: string; title: string; time: number; reports: number;
  links: Array<{ domain: string; url: string }>; actors?: string; fit?: number;
}

export class FeedError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function getJson<T>(url: string): Promise<T> {
  const resp = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  const body = await resp.json().catch(() => null) as (T & { error?: string }) | null;
  if (!resp.ok || !body) throw new FeedError(body?.error ?? `HTTP ${resp.status}`, resp.status);
  return body;
}

const colorOf = (list: typeof PLANE_CATEGORIES, id: string): Rgb => list.find((c) => c.id === id)!.color;

export function planeTrack(a: AircraftRecord, now: number): Track {
  const { category, icon } = classifyPlane(a);
  const course = a.track ?? 0;
  return {
    id: a.hex, lon: a.lon, lat: a.lat, fixLon: a.lon, fixLat: a.lat, fixAt: now - (a.seen_pos ?? 0) * 1000,
    knots: a.alt_baro === 'ground' ? 0 : a.gs ?? 0, course, heading: course,
    category, icon, color: colorOf(PLANE_CATEGORIES, category),
    label: a.flight || a.r || a.hex.toUpperCase(), path: [[a.lon, a.lat]], plane: a,
  };
}

type ShipRow = [number, string, number, number, number, number | null, number | null, number | null, number | null, string, number];

export function shipTrack(row: ShipRow, now: number): Track {
  const [mmsi, name, lon, lat, type, sog, cog, heading, nav, dest, age] = row;
  const category = classifyShip(type);
  const still = nav === 1 || nav === 5 || (sog ?? 0) < 0.5; // at anchor or moored
  return {
    id: String(mmsi), lon, lat, fixLon: lon, fixLat: lat, fixAt: now - age * 1000,
    knots: still ? 0 : Math.min(sog ?? 0, 60), course: cog ?? 0, heading: heading ?? cog ?? 0,
    category, icon: SHIP_CATEGORIES.find((c) => c.id === category)!.icon, color: colorOf(SHIP_CATEGORIES, category),
    label: name || `MMSI ${mmsi}`, path: [[lon, lat]], ship: { mmsi: String(mmsi), type, nav, dest },
  };
}

export interface PlaneFeed { tracks: Track[]; scope: 'world' | 'military' | 'area'; source: string }

export async function fetchPlanes(tile?: string): Promise<PlaneFeed> {
  const now = Date.now();
  const data = await getJson<{ ac: AircraftRecord[]; scope: PlaneFeed['scope']; source: string; now: number }>(`/api/adsb${tile ? `?tile=${tile}` : ''}`);
  // The answer may be a cached copy: count its age as well.
  const age = Math.max(0, Math.min(300_000, now - data.now * 1000));
  return { tracks: data.ac.map((a) => planeTrack(a, now - age)), scope: data.scope, source: data.source };
}

export async function fetchShips(tile: string): Promise<{ tracks: Track[]; attribution: string[] }> {
  const now = Date.now();
  const data = await getJson<{ ships: ShipRow[]; attribution: string[]; now: number }>(`/api/live-ships?tile=${tile}`);
  const age = Math.max(0, Math.min(900_000, now - data.now));
  return { tracks: data.ships.map((s) => shipTrack(s, now - age)), attribution: data.attribution };
}

export async function fetchConflicts(): Promise<{ events: ConflictEvent[]; updatedAt: number; hoursCovered: number }> {
  return getJson('/api/live-conflicts');
}
