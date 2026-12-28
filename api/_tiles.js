// Fixed map tiles, so visitors looking at the same area share one cached answer.
// src/services/live/tiles.ts holds the same maths; tests/live-map.test.mts keeps them equal.

/** 5-degree rows; columns widen towards the poles. Each fits inside a 250 nm circle. */
export const FLIGHT_TILE = { rowDeg: 5, colDeg: 6, widen: true };
/** 10 x 10 degrees: the largest area the ship source answers without an account. */
export const SHIP_TILE = { rowDeg: 10, colDeg: 10, widen: false };

export function columns(row, grid) {
  if (!grid.widen) return 360 / grid.colDeg;
  const south = -90 + row * grid.rowDeg;
  const north = south + grid.rowDeg;
  const nearest = south < 0 && north > 0 ? 0 : Math.min(Math.abs(south), Math.abs(north));
  return Math.max(1, Math.ceil((360 / grid.colDeg) * Math.cos((nearest * Math.PI) / 180)));
}

export function tileBounds(id, grid) {
  const m = /^(\d{1,2})_(\d{1,2})$/.exec(id);
  if (!m) return null;
  const row = Number(m[1]);
  const col = Number(m[2]);
  if (row >= 180 / grid.rowDeg || col >= columns(row, grid)) return null;
  const width = 360 / columns(row, grid);
  const south = -90 + row * grid.rowDeg;
  const west = -180 + col * width;
  return { south, west, north: south + grid.rowDeg, east: west + width };
}

export function tileCenter(id, grid) {
  const b = tileBounds(id, grid);
  return b && { lat: Number(((b.south + b.north) / 2).toFixed(3)), lon: Number(((b.west + b.east) / 2).toFixed(3)) };
}
