// Fixed map tiles. Must match api/_tiles.js (tests/live-map.test.mts checks it).

export interface TileGrid { rowDeg: number; colDeg: number; widen: boolean }
export interface Bounds { south: number; west: number; north: number; east: number }

export const FLIGHT_TILE: TileGrid = { rowDeg: 5, colDeg: 6, widen: true };
export const SHIP_TILE: TileGrid = { rowDeg: 10, colDeg: 10, widen: false };

export function columns(row: number, grid: TileGrid): number {
  if (!grid.widen) return 360 / grid.colDeg;
  const south = -90 + row * grid.rowDeg;
  const north = south + grid.rowDeg;
  const nearest = south < 0 && north > 0 ? 0 : Math.min(Math.abs(south), Math.abs(north));
  return Math.max(1, Math.ceil((360 / grid.colDeg) * Math.cos((nearest * Math.PI) / 180)));
}

/** Tiles covering the view, nearest to its centre first. */
export function tilesInView(view: Bounds, grid: TileGrid, limit: number): { ids: string[]; total: number } {
  const midLat = (view.south + view.north) / 2;
  const midLon = (view.west + view.east) / 2;
  const found: Array<{ id: string; d: number }> = [];
  const lastRow = 180 / grid.rowDeg - 1;
  const clampRow = (lat: number) => Math.max(0, Math.min(lastRow, Math.floor((lat + 90) / grid.rowDeg)));
  for (let row = clampRow(view.south); row <= clampRow(view.north); row++) {
    const n = columns(row, grid);
    const width = 360 / n;
    const first = Math.max(0, Math.floor((view.west + 180) / width));
    const last = Math.min(n - 1, Math.floor((view.east + 180) / width));
    for (let col = first; col <= last; col++) {
      const lat = -90 + (row + 0.5) * grid.rowDeg;
      const lon = -180 + (col + 0.5) * width;
      const dx = (lon - midLon) * Math.cos((midLat * Math.PI) / 180);
      found.push({ id: `${row}_${col}`, d: dx * dx + (lat - midLat) ** 2 });
    }
  }
  found.sort((a, b) => a.d - b.d);
  return { ids: found.slice(0, limit).map((t) => t.id), total: found.length };
}

/** Where something moving in a straight line is now. Speed in knots, course in degrees. */
export function advance(lon: number, lat: number, knots: number, course: number, seconds: number): [number, number] {
  const degrees = (knots * seconds) / 216_000; // 3,600 seconds x 60 nautical miles per degree
  const rad = (course * Math.PI) / 180;
  const nextLat = Math.max(-89.9, Math.min(89.9, lat + degrees * Math.cos(rad)));
  const nextLon = lon + (degrees * Math.sin(rad)) / Math.max(0.02, Math.cos((lat * Math.PI) / 180));
  return [((nextLon + 540) % 360) - 180, nextLat];
}
