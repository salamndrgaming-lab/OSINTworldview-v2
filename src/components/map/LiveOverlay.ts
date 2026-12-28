// Live planes, ships, satellites and conflict events, drawn above the main map layers.
// Kept separate from DeckGLMap so moving icons does not rebuild its 60 other layers.
import { MapboxOverlay } from '@deck.gl/mapbox';
import type { Layer, PickingInfo } from '@deck.gl/core';
import { IconLayer, PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type maplibregl from 'maplibre-gl';
import { eciToGeodetic, gstime, propagate } from 'satellite.js';
import type { SatRec } from 'satellite.js';
import type { MapLayers } from '@/types';
import type { AisPositionData } from '@/services/maritime';
import { EVENT_TYPES, LIVE_ICON_ATLAS, LIVE_ICON_MAPPING, iconSvg, type EventType, type VehicleIcon } from '@/config/live-icons';
import { PLANE_CATEGORIES, SAT_CATEGORIES, SHIP_CATEGORIES, classifySatellite, type Category, type Rgb } from '@/services/live/classify';
import { FLIGHT_TILE, SHIP_TILE, advance, tilesInView, type Bounds } from '@/services/live/tiles';
import { FeedError, fetchConflicts, fetchPlanes, fetchShips, shipTrack, type ConflictEvent, type Track } from '@/services/live/feeds';
import { fetchSatelliteTLEs, toSatRec } from '@/services/satellites';
import { escapeHtml } from '@/utils/sanitize';

const PLANE_TILES = 6;
const PLANE_TILE_ZOOM = 3.8;
const PLANE_REFRESH = 30_000;
const SHIP_TILES = 4;
const SHIP_TILE_ZOOM = 4;
const SHIP_REFRESH = 120_000;
const MAX_TRAIL = 40;
const DEG = 180 / Math.PI;

interface Sat { id: string; name: string; rec: SatRec; category: string; icon: VehicleIcon; color: Rgb; size: number; lon: number; lat: number; altKm: number; kms: number }
interface EventCell { top: ConflictEvent; all: ConflictEvent[] }
type Section = 'events' | 'planes' | 'ships' | 'sats';
type Selected = { kind: 'track'; id: string; ship: boolean } | { kind: 'sat'; id: string } | { kind: 'events'; cell: EventCell };

const SECTIONS: Array<{ id: Section; layer: keyof MapLayers; title: string }> = [
  { id: 'events', layer: 'missileStrikes', title: 'Conflict events' },
  { id: 'planes', layer: 'flights', title: 'Aircraft' },
  { id: 'ships', layer: 'ais', title: 'Ships' },
  { id: 'sats', layer: 'satellites', title: 'Satellites' },
];
const EVENT_WINDOWS = [6, 12, 24, 48];

export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  return s < 129_600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86_400)} days ago`;
}

export class LiveOverlay {
  private deck: MapboxOverlay;
  private planes = new Map<string, Track>();
  private ships = new Map<string, Track>();
  private sats: Sat[] = [];
  private satCursor = 0;
  private satState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  private events: ConflictEvent[] = [];
  private cells: EventCell[] = [];
  private tileFetched = new Map<string, number>();
  private pausedUntil = { planes: 0, ships: 0 };
  private worldPlanesAt = 0;
  private worldScope: 'world' | 'military' | null = null;
  private eventsAt = 0;
  private shipCredits = new Set<string>();
  private status: Record<Section, string> = { events: '', planes: '', ships: '', sats: '' };
  // 14,000 of the 17,000 satellites are Starlink and other fleets. They are one click away.
  private hidden = new Set<string>(['sats:starlink', 'sats:comms', 'sats:other']);
  private windowHours = 24;
  private selected: Selected | null = null;
  private hovering = false;
  private tick = 0;
  private lastFrame = 0;
  private timer: ReturnType<typeof setInterval>;
  private pollTimer: ReturnType<typeof setInterval>;
  private moveTimer: ReturnType<typeof setTimeout> | null = null;
  private legend: HTMLElement;
  private card: HTMLElement;
  private open = new Set<Section>();
  private destroyed = false;
  private planeList: Track[] = [];
  private shipList: Track[] = [];
  private satList: Sat[] = [];

  constructor(
    private readonly map: maplibregl.Map,
    host: HTMLElement,
    private layers: MapLayers,
    private readonly onPlanes?: (tracks: Track[]) => void,
  ) {
    this.deck = new MapboxOverlay({
      interleaved: false,
      layers: [],
      pickingRadius: 6,
      useDevicePixels: Math.min(2, window.devicePixelRatio || 1),
      getTooltip: (info: PickingInfo) => this.tooltip(info),
      onHover: (info: PickingInfo) => { this.hovering = Boolean(info.object); },
      onError: (error: Error) => console.warn('[LiveOverlay]', error.message),
    });
    map.addControl(this.deck as unknown as maplibregl.IControl);
    this.legend = document.createElement('section');
    this.legend.className = 'live-legend';
    this.legend.setAttribute('aria-label', 'Live map');
    this.card = document.createElement('section');
    this.card.className = 'live-card';
    this.card.hidden = true;
    if (host.clientHeight > 620) this.open.add('events');
    host.append(this.legend, this.card);
    this.legend.addEventListener('click', this.onLegendClick);
    this.legend.addEventListener('change', this.onLegendChange);
    this.card.addEventListener('click', this.onCardClick);
    map.on('moveend', this.onMove);
    this.timer = setInterval(() => this.frame(), 200);
    this.pollTimer = setInterval(() => this.poll(), 5_000);
    this.rebuild();
    this.poll();
  }

  destroy(): void {
    this.destroyed = true;
    clearInterval(this.timer);
    clearInterval(this.pollTimer);
    if (this.moveTimer) clearTimeout(this.moveTimer);
    this.map.off('moveend', this.onMove);
    try { this.map.removeControl(this.deck as unknown as maplibregl.IControl); } catch { /* map already removed */ }
    this.legend.remove();
    this.card.remove();
  }

  setLayers(layers: MapLayers): void {
    const changed = SECTIONS.some((s) => this.layers[s.layer] !== layers[s.layer]) || this.layers.military !== layers.military;
    this.layers = { ...layers };
    if (!changed) return;
    this.rebuild();
    this.poll();
  }

  /** Positions saved by the scheduled job: the worldwide overview when zoomed out. */
  setSavedShips(vessels: AisPositionData[]): void {
    const now = Date.now();
    for (const v of vessels) {
      if (this.ships.has(String(v.mmsi))) continue;
      const track = shipTrack([Number(v.mmsi), v.name, v.lon, v.lat, v.shipType ?? 0, v.speed ?? null, v.course ?? null, v.heading ?? null, null, '', 0], now);
      track.knots = 0; // the snapshot can be hours old, so it is not moved forward
      this.ships.set(track.id, track);
    }
    this.rebuild();
  }

  /** True when a live icon is at this point, so the map below should ignore the click. */
  handleClick(x: number, y: number): boolean {
    let hit: PickingInfo | null = null;
    try { hit = this.deck.pickObject({ x, y, radius: 6 }) as PickingInfo | null; } catch { return false; }
    if (!hit?.object) return false;
    const id = hit.layer?.id;
    if (id === 'live-events') this.selected = { kind: 'events', cell: hit.object as EventCell };
    else if (id === 'live-sats') this.selected = { kind: 'sat', id: (hit.object as Sat).id };
    else this.selected = { kind: 'track', id: (hit.object as Track).id, ship: id === 'live-ships' };
    this.renderCard();
    this.draw();
    return true;
  }

  isHovering(): boolean { return this.hovering; }

  // ---- Loading -------------------------------------------------------------

  private on(section: Section): boolean {
    if (section === 'planes') return this.layers.flights || this.layers.military;
    return this.layers[SECTIONS.find((s) => s.id === section)!.layer];
  }

  private view(): Bounds {
    const b = this.map.getBounds();
    return { south: Math.max(-90, b.getSouth()), west: Math.max(-180, b.getWest()), north: Math.min(90, b.getNorth()), east: Math.min(180, b.getEast()) };
  }

  private onMove = (): void => {
    this.cells = this.groupEvents();
    if (this.moveTimer) clearTimeout(this.moveTimer);
    this.moveTimer = setTimeout(() => this.poll(), 500);
    this.draw();
  };

  private poll(): void {
    if (this.destroyed || document.hidden) return;
    const now = Date.now();
    if (this.on('planes')) void this.loadPlanes(now);
    if (this.on('ships')) void this.loadShips(now);
    if (this.on('sats') && (this.satState === 'idle' || this.satState === 'failed')) void this.loadSatellites();
    if (this.on('events') && now - this.eventsAt > (this.events.length ? 300_000 : 45_000)) void this.loadEvents(now);
    this.expire(now);
    this.renderLegend();
  }

  private async loadPlanes(now: number): Promise<void> {
    if (now - this.worldPlanesAt > (this.worldScope === 'world' ? 120_000 : 60_000)) {
      this.worldPlanesAt = now;
      fetchPlanes().then((feed) => {
        this.worldScope = feed.scope === 'world' ? 'world' : 'military';
        this.merge(this.planes, feed.tracks);
      }).catch((err: Error) => { this.status.planes = err.message; });
    }
    if (!this.layers.flights || this.map.getZoom() < PLANE_TILE_ZOOM || now < this.pausedUntil.planes) return;
    await this.loadTiles('planes', tilesInView(this.view(), FLIGHT_TILE, PLANE_TILES).ids, PLANE_REFRESH, async (tile) => {
      this.merge(this.planes, (await fetchPlanes(tile)).tracks);
    });
  }

  private async loadShips(now: number): Promise<void> {
    if (this.map.getZoom() < SHIP_TILE_ZOOM || now < this.pausedUntil.ships) return;
    await this.loadTiles('ships', tilesInView(this.view(), SHIP_TILE, SHIP_TILES).ids, SHIP_REFRESH, async (tile) => {
      const feed = await fetchShips(tile);
      feed.attribution.forEach((a) => this.shipCredits.add(a));
      this.merge(this.ships, feed.tracks);
    });
  }

  /** One request at a time with a short gap: the free sources refuse bursts. */
  private async loadTiles(kind: 'planes' | 'ships', ids: string[], every: number, load: (id: string) => Promise<void>): Promise<void> {
    for (const id of ids) {
      const key = `${kind}:${id}`;
      const now = Date.now();
      if (this.destroyed || now < this.pausedUntil[kind]) return;
      if (now - (this.tileFetched.get(key) ?? 0) < every) continue;
      this.tileFetched.set(key, now);
      try {
        await load(id);
        this.status[kind] = '';
      } catch (err) {
        this.status[kind] = (err as Error).message;
        if (err instanceof FeedError && err.status === 429) { this.pausedUntil[kind] = Date.now() + 60_000; return; }
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  private merge(store: Map<string, Track>, fresh: Track[]): void {
    for (const t of fresh) {
      const old = store.get(t.id);
      if (old) {
        if (old.fixAt > t.fixAt && old.knots > 0) continue; // an older report from another feed
        const last = old.path[old.path.length - 1]!;
        if (last[0] !== t.fixLon || last[1] !== t.fixLat) old.path.push([t.fixLon, t.fixLat]);
        t.path = old.path.slice(-MAX_TRAIL);
      }
      store.set(t.id, t);
    }
    if (store === this.planes) this.onPlanes?.([...store.values()]);
    this.rebuild();
  }

  private expire(now: number): void {
    const planeLife = this.worldScope === 'world' ? 360_000 : 150_000;
    let removed = 0;
    for (const [id, t] of this.planes) if (now - t.fixAt > planeLife) { this.planes.delete(id); removed++; }
    for (const [id, t] of this.ships) if (now - t.fixAt > 45 * 60_000 && t.knots > 0) { this.ships.delete(id); removed++; }
    if (removed) this.rebuild();
  }

  private async loadSatellites(): Promise<void> {
    this.satState = 'loading';
    const elements = await fetchSatelliteTLEs();
    if (!elements?.length) { this.satState = 'failed'; this.status.sats = 'Orbits unavailable'; return; }
    const out: Sat[] = [];
    for (let i = 0; i < elements.length; i++) {
      const e = elements[i]!;
      const category = classifySatellite(e[0]);
      const meta = SAT_CATEGORIES.find((c) => c.id === category)!;
      try {
        out.push({ id: String(e[1]), name: e[0], rec: toSatRec(e), category, icon: meta.icon, color: meta.color, size: category === 'station' ? 30 : category === 'starlink' ? 8 : category === 'comms' ? 12 : 17, lon: 0, lat: 0, altKm: 0, kms: 0 });
      } catch { /* unreadable orbit */ }
      if (i % 2000 === 1999) await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
    }
    if (this.destroyed) return;
    this.sats = out;
    this.satState = 'ready';
    this.status.sats = '';
    this.moveSatellites(out.length);
    this.rebuild();
  }

  private async loadEvents(now: number): Promise<void> {
    this.eventsAt = now;
    try {
      const data = await fetchConflicts();
      this.events = data.events.filter((e) => e.type in EVENT_TYPES);
      this.status.events = data.hoursCovered < 22 ? `Loading history: ${data.hoursCovered} of 24 hours` : '';
      if (data.hoursCovered < 22) this.eventsAt = now - 260_000; // ask again soon while it fills
    } catch (err) { this.status.events = (err as Error).message; }
    this.rebuild();
  }

  // ---- Movement ------------------------------------------------------------

  private frame(): void {
    if (this.destroyed || document.hidden) return;
    const now = Date.now();
    const zoom = this.map.getZoom();
    // Movement is invisible from far away, so fewer frames are drawn there.
    if (now - this.lastFrame < (zoom >= 6 ? 200 : zoom >= 4 ? 500 : 1000)) return;
    this.lastFrame = now;
    if (this.on('sats') && this.sats.length) this.moveSatellites(Math.ceil(this.sats.length / 6));
    if (this.on('planes')) for (const t of this.planeList) this.moveTrack(t, now, 150);
    if (this.on('ships') && zoom >= SHIP_TILE_ZOOM) for (const t of this.shipList) this.moveTrack(t, now, 900);
    if (this.planeList.length || this.shipList.length || this.satList.length) this.draw();
  }

  private moveTrack(t: Track, now: number, maxSeconds: number): void {
    if (t.knots <= 0) return;
    const pos = advance(t.fixLon, t.fixLat, t.knots, t.course, Math.max(0, Math.min(maxSeconds, (now - t.fixAt) / 1000)));
    t.lon = pos[0];
    t.lat = pos[1];
  }

  private moveSatellites(count: number): void {
    const now = new Date();
    const gmst = gstime(now);
    for (let i = 0; i < count; i++) {
      const s = this.sats[this.satCursor]!;
      this.satCursor = (this.satCursor + 1) % this.sats.length;
      const pv = propagate(s.rec, now);
      if (!pv || typeof pv.position === 'boolean' || !pv.position) { s.altKm = 0; continue; }
      const geo = eciToGeodetic(pv.position, gmst);
      s.lon = geo.longitude * DEG;
      s.lat = geo.latitude * DEG;
      s.altKm = geo.height;
      if (pv.velocity && typeof pv.velocity !== 'boolean') s.kms = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z);
    }
  }

  // ---- Drawing -------------------------------------------------------------

  /** Re-applies filters. Called when data or filters change, not on every frame. */
  private rebuild(): void {
    const shown = (section: Section, category: string) => !this.hidden.has(`${section}:${category}`);
    const militaryOnly = !this.layers.flights;
    this.planeList = this.on('planes') ? [...this.planes.values()].filter((t) => shown('planes', t.category) && (!militaryOnly || t.category === 'military')) : [];
    this.shipList = this.on('ships') ? [...this.ships.values()].filter((t) => shown('ships', t.category)) : [];
    this.satList = this.on('sats') ? this.sats.filter((s) => shown('sats', s.category)) : [];
    this.cells = this.groupEvents();
    this.renderLegend();
    this.draw();
  }

  private visibleEvents(): ConflictEvent[] {
    if (!this.on('events')) return [];
    const since = Date.now() - this.windowHours * 3600_000;
    return this.events.filter((e) => e.time >= since && !this.hidden.has(`events:${e.type}`));
  }

  /** Overlapping markers become one: the most reported on top, with a count. */
  private groupEvents(): EventCell[] {
    const scale = (512 * 2 ** this.map.getZoom()) / 30;
    const cells = new Map<string, ConflictEvent[]>();
    for (const e of this.visibleEvents()) {
      const x = (e.lon + 180) / 360;
      const y = 0.5 - Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, e.lat)) / DEG) / 2)) / (2 * Math.PI);
      const key = `${Math.floor(x * scale)}:${Math.floor(y * scale)}`;
      const cell = cells.get(key);
      if (cell) cell.push(e); else cells.set(key, [e]);
    }
    return [...cells.values()].map((all) => {
      all.sort((a, b) => b.links.length - a.links.length || b.time - a.time);
      return { top: all[0]!, all };
    });
  }

  private draw(): void {
    if (this.destroyed) return;
    this.tick++;
    const zoom = this.map.getZoom();
    const now = Date.now();
    const layers: Layer[] = [];
    const icons = { iconAtlas: LIVE_ICON_ATLAS, iconMapping: LIVE_ICON_MAPPING, pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 90] as [number, number, number, number] };
    const vehicleScale = Math.max(0.55, Math.min(1.25, 0.35 + zoom * 0.11));

    if (this.satList.length) {
      layers.push(new IconLayer<Sat>({
        ...icons, id: 'live-sats', data: this.satList, billboard: true,
        getPosition: (s) => [s.lon, s.lat], getIcon: (s) => s.icon, getColor: (s) => [...s.color, s.altKm > 0 ? (s.category === 'starlink' ? 130 : zoom < 3 ? 170 : 225) : 0] as [number, number, number, number],
        getSize: (s) => s.size, sizeScale: Math.max(0.55, Math.min(1.6, 0.25 + zoom * 0.16)),
        updateTriggers: { getPosition: this.tick, getColor: `${this.satState}:${zoom < 3}` },
      }));
    }
    if (this.shipList.length) {
      layers.push(new IconLayer<Track>({
        ...icons, id: 'live-ships', data: this.shipList, billboard: false,
        getPosition: (t) => [t.lon, t.lat], getIcon: (t) => t.icon, getColor: (t) => [...t.color, 235] as [number, number, number, number],
        getAngle: (t) => -t.heading, getSize: (t) => (t.category === 'navy' ? 26 : t.category === 'tanker' || t.category === 'cargo' ? 21 : 16), sizeScale: vehicleScale,
        updateTriggers: { getPosition: this.tick },
      }));
    }
    const trail = this.selectedPath();
    if (trail) {
      layers.push(new PathLayer<Array<[number, number]>>({
        id: 'live-trail', data: trail, getPath: (d) => d, getColor: [255, 236, 130, 190], getWidth: 2, widthUnits: 'pixels', widthMinPixels: 2,
      }));
    }
    if (this.planeList.length) {
      layers.push(new IconLayer<Track>({
        ...icons, id: 'live-planes', data: this.planeList, billboard: false,
        getPosition: (t) => [t.lon, t.lat], getIcon: (t) => t.icon, getColor: (t) => [...t.color, 245] as [number, number, number, number],
        getAngle: (t) => -t.heading, getSize: (t) => (t.category === 'military' || t.category === 'emergency' ? 28 : t.category === 'private' ? 20 : 24), sizeScale: vehicleScale,
        updateTriggers: { getPosition: this.tick },
      }));
    }
    if (zoom >= 7) {
      layers.push(new TextLayer<Track>({
        id: 'live-labels', data: zoom >= 9 ? [...this.planeList, ...this.shipList] : this.planeList, getPosition: (t) => [t.lon, t.lat], getText: (t) => t.label,
        getSize: 11, getColor: [226, 232, 240, 220], getPixelOffset: [0, 18], fontFamily: 'system-ui, sans-serif', outlineWidth: 3, outlineColor: [8, 12, 20, 230],
        fontSettings: { sdf: true }, updateTriggers: { getPosition: this.tick },
      }));
    }
    if (this.cells.length) {
      const recent = this.cells.filter((c) => now - c.top.time < 3600_000);
      const pulse = (now % 2000) / 2000;
      if (recent.length) {
        layers.push(new ScatterplotLayer<EventCell>({
          id: 'live-event-pulse', data: recent, getPosition: (c) => [c.top.lon, c.top.lat], radiusUnits: 'pixels', getRadius: 15 + pulse * 14, filled: false, stroked: true,
          lineWidthUnits: 'pixels', getLineWidth: 2, getLineColor: [255, 120, 100, Math.round(210 * (1 - pulse))], updateTriggers: { getRadius: this.tick, getLineColor: this.tick },
        }));
      }
      layers.push(new IconLayer<EventCell>({
        ...icons, id: 'live-events', data: this.cells, billboard: true, getPosition: (c) => [c.top.lon, c.top.lat], getIcon: (c) => `event-${c.top.type}`,
        getColor: (c) => [255, 255, 255, Math.round(255 - 110 * Math.min(1, (now - c.top.time) / (48 * 3600_000)))] as [number, number, number, number],
        getSize: (c) => (c.top.links.length >= 3 ? 34 : 29), updateTriggers: { getColor: Math.floor(now / 60_000) },
      }));
      layers.push(new TextLayer<EventCell>({
        id: 'live-event-counts', data: this.cells.filter((c) => c.all.length > 1), getPosition: (c) => [c.top.lon, c.top.lat], getText: (c) => String(c.all.length),
        getSize: 10, getColor: [15, 20, 30, 255], getPixelOffset: [13, -12], background: true, getBackgroundColor: [255, 255, 255, 240], backgroundPadding: [4, 1], fontFamily: 'system-ui, sans-serif', fontWeight: 700,
      }));
    }
    try { this.deck.setProps({ layers }); } catch { /* map is being torn down */ }
  }

  private selectedPath(): Array<Array<[number, number]>> | null {
    if (this.selected?.kind === 'track') {
      const t = (this.selected.ship ? this.ships : this.planes).get(this.selected.id);
      return t && t.knots > 0 ? [[...t.path, [t.lon, t.lat]]] : null;
    }
    if (this.selected?.kind !== 'sat') return null;
    const id = this.selected.id;
    const sat = this.sats.find((s) => s.id === id);
    if (!sat) return null;
    // The next full orbit, split where it crosses the date line.
    const minutes = Math.min(1440, (2 * Math.PI) / sat.rec.no);
    const parts: Array<Array<[number, number]>> = [[]];
    let last: number | null = null;
    for (let i = 0; i <= 120; i++) {
      const at = new Date(Date.now() + (i / 120) * minutes * 60_000);
      const pv = propagate(sat.rec, at);
      if (!pv || !pv.position || typeof pv.position === 'boolean') continue;
      const geo = eciToGeodetic(pv.position, gstime(at));
      const lon = geo.longitude * DEG;
      if (last !== null && Math.abs(lon - last) > 180) parts.push([]);
      parts[parts.length - 1]!.push([lon, geo.latitude * DEG]);
      last = lon;
    }
    return parts.filter((p) => p.length > 1);
  }

  // ---- Text ----------------------------------------------------------------

  private tooltip(info: PickingInfo): { html: string; className?: string } | null {
    if (!info.object) return null;
    const box = (title: string, rest: string) => ({ html: `<div class="deckgl-tooltip"><strong>${escapeHtml(title)}</strong><br/>${rest}</div>` });
    if (info.layer?.id === 'live-events') {
      const { top, all } = info.object as EventCell;
      return box(top.title, `${EVENT_TYPES[top.type].label} · ${escapeHtml(top.place)}<br/>${sourceCount(top)} · ${ago(top.time)}${all.length > 1 ? `<br/>${all.length} events here. Click for all.` : ''}`);
    }
    if (info.layer?.id === 'live-sats') {
      const s = info.object as Sat;
      return box(s.name, `${label(SAT_CATEGORIES, s.category)} · ${Math.round(s.altKm).toLocaleString()} km up`);
    }
    if (info.layer?.id !== 'live-planes' && info.layer?.id !== 'live-ships') return null;
    const t = info.object as Track;
    if (t.ship) return box(t.label, `${label(SHIP_CATEGORIES, t.category)} · ${t.knots ? `${t.knots.toFixed(1)} kn` : 'stopped'}`);
    const a = t.plane!;
    return box(t.label, `${escapeHtml(a.desc ?? a.t ?? 'Type unknown')}<br/>${altitude(a.alt_baro)} · ${Math.round(a.gs ?? 0)} kn`);
  }

  private renderCard(): void {
    const sel = this.selected;
    this.card.hidden = !sel;
    if (!sel) return;
    const rows = (pairs: Array<[string, string | undefined | null]>) => `<dl>${pairs.filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
    const head = (icon: string, title: string, sub: string) => `<header>${icon}<div><h3>${escapeHtml(title)}</h3><p>${sub}</p></div><button type="button" data-close aria-label="Close">×</button></header>`;
    if (sel.kind === 'events') {
      const { all } = sel.cell;
      this.card.innerHTML = `${head(iconSvg(`event-${all[0]!.type}`, '', 28), all.length > 1 ? `${all.length} events here` : EVENT_TYPES[all[0]!.type].label, escapeHtml(all[0]!.place))}
        <ul>${all.slice(0, 25).map((e) => `<li>${iconSvg(`event-${e.type}`, '', 20)}<div><b>${escapeHtml(e.title)}</b><span>${EVENT_TYPES[e.type].label} · ${escapeHtml(e.place)} · ${ago(e.time)}</span>
        <span>${sourceCount(e)}: ${e.links.map((l) => `<a href="${escapeHtml(/^https?:/.test(l.url) ? l.url : '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.domain)}</a>`).join(', ')}</span></div></li>`).join('')}</ul>
        <footer>Read from news by software, not confirmed. The type and place can be wrong, so open the source.</footer>`;
      return;
    }
    if (sel.kind === 'sat') {
      const s = this.sats.find((x) => x.id === sel.id);
      if (!s) { this.selected = null; this.card.hidden = true; return; }
      this.card.innerHTML = `${head(iconSvg(s.icon, `rgb(${s.color.join()})`, 28), s.name, label(SAT_CATEGORIES, s.category))}
        ${rows([['Height', `${Math.round(s.altKm).toLocaleString()} km`], ['Speed', `${s.kms.toFixed(2)} km/s`], ['One orbit', `${Math.round((2 * Math.PI) / s.rec.no)} min`], ['Tilt', `${(s.rec.inclo * DEG).toFixed(1)}°`], ['Catalogue no.', s.id]])}
        <footer>Calculated from published orbits (CelesTrak). The line is its next orbit.</footer>`;
      return;
    }
    const t = (sel.ship ? this.ships : this.planes).get(sel.id);
    if (!t) { this.selected = null; this.card.hidden = true; return; }
    const icon = iconSvg(t.icon, `rgb(${t.color.join()})`, 28);
    if (t.ship) {
      this.card.innerHTML = `${head(icon, t.label, label(SHIP_CATEGORIES, t.category))}
        ${rows([['Speed', t.knots ? `${t.knots.toFixed(1)} kn` : 'Stopped'], ['Course', t.knots ? `${Math.round(t.course)}°` : null], ['Going to', t.ship.dest && escapeHtml(t.ship.dest)], ['MMSI', t.ship.mmsi], ['Last report', ago(t.fixAt)]])}
        <footer>Ships report their own details. They can be wrong or switched off.</footer>`;
      return;
    }
    const a = t.plane!;
    const emergency = { 7500: 'Hijack code', 7600: 'Radio failure code', 7700: 'Emergency code' }[a.squawk ?? ''];
    this.card.innerHTML = `${head(icon, t.label, label(PLANE_CATEGORIES, t.category))}
      ${rows([['Alert', emergency && `<strong class="live-alert">${emergency}</strong>`], ['Aircraft', escapeHtml(a.desc ?? a.t ?? '')], ['Operator', escapeHtml(a.ownOp ?? '')], ['Registration', escapeHtml(a.r ?? '')], ['Height', altitude(a.alt_baro)],
        ['Speed', `${Math.round(a.gs ?? 0)} kn`], ['Heading', `${Math.round(t.course)}°`], ['Climb', a.baro_rate && Math.abs(a.baro_rate) > 100 ? `${a.baro_rate > 0 ? '+' : ''}${a.baro_rate} ft/min` : null],
        ['Squawk', escapeHtml(a.squawk ?? '')], ['ICAO', escapeHtml(a.hex.toUpperCase())], ['Last report', ago(t.fixAt)]])}`;
  }

  private onCardClick = (e: Event): void => {
    if (!(e.target as HTMLElement).closest('[data-close]')) return;
    this.selected = null;
    this.renderCard();
    this.draw();
  };

  private legendHtml = '';

  private renderLegend(): void {
    const active = SECTIONS.filter((s) => this.on(s.id));
    this.legend.hidden = active.length === 0;
    const events = this.on('events') ? this.events.filter((e) => e.time >= Date.now() - this.windowHours * 3600_000) : [];
    const count = (store: Iterable<{ category: string }>) => {
      const n: Record<string, number> = {};
      for (const x of store) n[x.category] = (n[x.category] ?? 0) + 1;
      return n;
    };
    const html = active.map((s) => {
      const open = this.open.has(s.id);
      let total = 0;
      let rows: Array<{ id: string; label: string; icon: string; n: number }> = [];
      if (s.id === 'events') {
        const n: Record<string, number> = {};
        for (const e of events) n[e.type] = (n[e.type] ?? 0) + 1;
        total = events.length;
        rows = (Object.keys(EVENT_TYPES) as EventType[]).map((id) => ({ id, label: EVENT_TYPES[id].label, icon: iconSvg(`event-${id}`, '', 18), n: n[id] ?? 0 }));
      } else {
        const [list, store] = s.id === 'planes' ? [PLANE_CATEGORIES, this.planes.values()] as const : s.id === 'ships' ? [SHIP_CATEGORIES, this.ships.values()] as const : [SAT_CATEGORIES, this.sats] as const;
        const n = count(store);
        rows = list.map((c: Category) => ({ id: c.id, label: c.label, icon: iconSvg(c.icon, `rgb(${c.color.join()})`, 18), n: n[c.id] ?? 0 }));
        total = rows.reduce((sum, r) => sum + (this.hidden.has(`${s.id}:${r.id}`) ? 0 : r.n), 0);
      }
      return `<div class="live-section"><button type="button" class="live-head" data-section="${s.id}" aria-expanded="${open}"><span>${s.title}</span><b>${total.toLocaleString()}</b></button>
        ${open ? `${s.id === 'events' ? `<label class="live-window">Last <select data-window>${EVENT_WINDOWS.map((h) => `<option value="${h}"${h === this.windowHours ? ' selected' : ''}>${h} hours</option>`).join('')}</select></label>` : ''}
        ${rows.map((r) => `<label class="live-row${r.n ? '' : ' live-none'}"><input type="checkbox" data-filter="${s.id}:${r.id}"${this.hidden.has(`${s.id}:${r.id}`) ? '' : ' checked'}>${r.icon}<span>${r.label}</span><b>${r.n.toLocaleString()}</b></label>`).join('')}` : ''}
        ${this.note(s.id, open)}</div>`;
    }).join('');
    // Rewriting unchanged markup would close an open menu and lose keyboard focus.
    if (html === this.legendHtml || this.legend.querySelector('select:focus')) return;
    this.legendHtml = html;
    const focus = (document.activeElement as HTMLElement | null)?.dataset;
    const top = this.legend.scrollTop;
    this.legend.innerHTML = html;
    this.legend.scrollTop = top;
    if (focus?.filter) this.legend.querySelector<HTMLElement>(`[data-filter="${focus.filter}"]`)?.focus();
    else if (focus?.section) this.legend.querySelector<HTMLElement>(`[data-section="${focus.section}"]`)?.focus();
  }

  private note(section: Section, open: boolean): string {
    const zoom = this.map.getZoom();
    const notes: string[] = [];
    if (this.status[section]) notes.push(escapeHtml(this.status[section]));
    else if (section === 'planes' && this.layers.flights && zoom < PLANE_TILE_ZOOM && this.worldScope !== 'world') notes.push('Military worldwide. Zoom in for all aircraft.');
    else if (section === 'ships' && zoom < SHIP_TILE_ZOOM) notes.push('Zoom in for live ships.');
    else if (section === 'sats' && this.satState === 'loading') notes.push('Loading orbits…');
    if (open) {
      if (section === 'events') notes.push('From news reports (GDELT). Not confirmed.');
      if (section === 'planes') notes.push('Data: <a href="https://adsb.lol" target="_blank" rel="noopener">adsb.lol</a> (ODbL)' + (this.worldScope === 'world' ? ', <a href="https://opensky-network.org" target="_blank" rel="noopener">OpenSky</a>' : ''));
      if (section === 'ships' && this.shipCredits.size) notes.push(`Data: ${[...this.shipCredits].map((c) => escapeHtml(c)).join('; ')}`);
      if (section === 'sats') notes.push('Data: <a href="https://celestrak.org" target="_blank" rel="noopener">CelesTrak</a>');
    }
    return notes.map((n) => `<p class="live-note">${n}</p>`).join('');
  }

  private onLegendClick = (e: Event): void => {
    const section = (e.target as HTMLElement).closest<HTMLElement>('[data-section]')?.dataset.section as Section | undefined;
    if (!section) return;
    if (this.open.has(section)) this.open.delete(section); else this.open.add(section);
    this.renderLegend();
  };

  private onLegendChange = (e: Event): void => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    if (el.dataset.window !== undefined) { this.windowHours = Number(el.value); el.blur(); }
    const filter = el.dataset.filter;
    if (filter) { if ((el as HTMLInputElement).checked) this.hidden.delete(filter); else this.hidden.add(filter); }
    this.rebuild();
  };
}

const label = (list: Category[], id: string): string => list.find((c) => c.id === id)?.label ?? 'Unknown';
const altitude = (a: number | 'ground' | undefined): string => (a === 'ground' ? 'On the ground' : a == null ? 'Height unknown' : `${a.toLocaleString()} ft`);
const sourceCount = (e: ConflictEvent): string => (e.links.length > 1 ? `${e.links.length} news sources` : 'One news source');
