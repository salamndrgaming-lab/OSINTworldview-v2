// Every icon used on the live map, drawn on a 32 x 32 grid.
// Vehicles point north, are white, and get their colour on the map. Events are coloured badges.

const HULL = 'M16 1.500l5.500 8V27c0 1.700-1.300 3-3 3h-5c-1.700 0-3-1.300-3-3V9.500z';
const JET = 'M16 1.500c1.100 0 1.900 1.700 1.900 4.200v6l11.100 7v2.700l-11.100-3.500v6.700l3.500 2.700v2.100L16 27.800l-5.400 1.600v-2.100l3.500-2.700v-6.700L3 21.400v-2.700l11.100-7v-6c0-2.500.8-4.200 1.900-4.200z';
const ENGINES = 'M8 12.500h2.300v4H8zM21.700 12.500H24v4h-2.300z';
const PANELS = 'M1.500 12h9.500v8H1.500zM21 12h9.500v8H21z';
const p = (d: string, extra = ''): string => `<path fill="#fff" fill-rule="evenodd" d="${d}" ${extra}/>`;
const line = (d: string, w = 2): string => `<path fill="none" stroke="#fff" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`;

/** Shapes that turn to face the way they are going (aircraft, ships) or stay upright (satellites). */
const VEHICLES = {
  // Aircraft
  airliner: p(JET),
  heavy: p(JET) + p(ENGINES) + p('M4.500 15.500h2v3.500h-2zM25.500 15.500h2V19h-2z'),
  tanker: p(JET) + p(ENGINES) + p('M15.100 27h1.800v5h-1.800z'),
  radar: p(JET) + '<circle cx="16" cy="17.500" r="5.500" fill="#fff"/>',
  prop: p('M16 4c1.200 0 1.800 1.100 1.800 2.800v4.400H29v3.300l-11.200 1.200v8l4.200 1.800v2.300l-6-.9-6 .9v-2.300l4.200-1.800v-8L3 14.500v-3.300h11.200V6.800C14.200 5.100 14.800 4 16 4z') + p('M10.500 2.400h11v1.500h-11z'),
  helicopter: p('M16 8c2.500 0 4.200 1.900 4.200 4.300v4.200c0 2.200-1.200 3.700-3 4.200V27h2.600v2.200h-7.600V27h2.600v-6.300c-1.800-.5-3-2-3-4.200v-4.200C11.800 9.900 13.500 8 16 8z') + line('M4.500 2.500l23 23M27.500 2.500l-23 23', 1.700),
  fighter: p('M16 1l2 7.500 1.300 4.500L28.500 22v2.800L19.600 23l.6 4 2.300 1.800v1.700L16 29.300l-6.500 1.200v-1.700l2.300-1.800.6-4-8.900 1.800V22l9.200-9L14 8.500z'),
  bomber: p('M16 7.500L31 19.500l-3 2.700-4.500-2.700-3.500 3.200-4-3.200-4 3.200-3.500-3.200L4 22.200l-3-2.700z'),
  uav: p('M16 3c1.500 0 2.200 1.400 2.200 3.500v6.300H31v2.400H18.200l-.7 8.800 4.500 3.500-1.200 1.500-4.800-2.700-4.800 2.700L10 27.500l4.500-3.500-.7-8.800H1v-2.400h12.800V6.500C13.800 4.400 14.500 3 16 3z'),
  // Ships
  cargo: p(`${HULL}M13 10.500v3.500h6v-3.500zM13 15.500V19h6v-3.500zM13 20.500V24h6v-3.500z`),
  oiltanker: p(`${HULL}M16 9.500a2.300 2.300 0 100 4.600 2.300 2.300 0 000-4.600zM16 15.300a2.300 2.300 0 100 4.600 2.300 2.300 0 000-4.600zM16 21.100a2.300 2.300 0 100 4.600 2.300 2.300 0 000-4.600z`),
  passenger: p(`${HULL}M13.200 12.500c0-1.500 1.300-2.500 2.800-2.500s2.800 1 2.800 2.500v11.300h-5.600z`) + p('M15 14h2v8h-2z'),
  fishing: p('M16 5l4.200 6.500V24c0 1.400-1 2.500-2.400 2.500h-3.600c-1.400 0-2.400-1.100-2.400-2.500V11.500z') + line('M4 11l8 5M28 11l-8 5', 1.500),
  tug: p('M16 6c4 1.500 6 4.500 6 8v10c0 1.700-1.300 3-3 3h-6c-1.700 0-3-1.300-3-3V14c0-3.500 2-6.500 6-8zM13 14v5h6v-5z'),
  sail: p('M16 3c3 4.500 4.500 9 4.500 14 0 5-1.500 9-4.500 11.500-3-2.500-4.500-6.500-4.500-11.500 0-5 1.500-9.500 4.500-14z') + line('M16 9L24 21', 1.500),
  vessel: p('M16 4l5 8v14c0 1.200-1 2-2 2h-6c-1 0-2-.8-2-2V12z'),
  warship: p('M16 1l4.300 11.500V26L18 30.500h-4L11.700 26V12.500zM16 9l-1.800 3L16 15l1.800-3zM14 17v4h4v-4zM14 23v3h4v-3z'),
  carrier: p('M12 1h7.500l1.500 4v5.500l3.500 3V26L22 31H12l-2.500-4V5zM13.600 27.500l5-21-1.500-.4-5 21z') + p('M21.500 15h2v5h-2z'),
  // Satellites
  station: p('M15 2h2v28h-2zM10 13.500h12v5H10zM2 3h11v6H2zM19 3h11v6H19zM2 23h11v6H2zM19 23h11v6H19z'),
  satellite: p('M12.500 11h7v10h-7z') + p(PANELS) + p('M15.200 21h1.600v3h-1.600z') + p('M11.500 23.500h9a4.500 4.500 0 01-9 0z'),
  recon: p('M12.500 4h7v15l3 7h-13l3-7z') + p('M1.500 8h9v7h-9zM21.500 8h9v7h-9z') + p('M12 27.500h8v2.500h-8z'),
  navsat: p('M12.500 14h7v9h-7z') + p('M1.500 15h9.500v7H1.500zM21 15h9.500v7H21z') + line('M11 10c3-3 7-3 10 0M8 6.500c5-5 11-5 16 0', 1.800),
  weathersat: p('M12.500 4h7v8h-7z') + p('M1.500 5h9.500v6H1.500zM21 5h9.500v6H21z') + p('M10 27a4 4 0 01.300-8 5.700 5.700 0 0111 .8A3.700 3.700 0 0121 27z'),
  comsat: p('M13 9h6v6h-6z') + p('M12 16.500h8V31h-8z'),
} as const;

const G = {
  drone: line('M10.500 10.500l11 11M21.500 10.500l-11 11', 2.200) + p('M13 13.200h6v5.600h-6z') + ['9.500 9.500', '22.500 9.500', '9.500 22.500', '22.500 22.500'].map((c) => `<circle cx="${c.split(' ')[0]}" cy="${c.split(' ')[1]}" r="3.200" fill="none" stroke="#fff" stroke-width="1.600"/>`).join(''),
  missile: `<g transform="rotate(45 16 16)">${p('M16 5c2 2 2.800 4.300 2.800 6.500V20l2.700 3v3l-3.700-1.700h-3.600L10.500 26v-3l2.700-3v-8.500C13.200 9.300 14 7 16 5z')}${line('M16 26.500v2', 2)}</g>`,
  airstrike: `<g transform="translate(6.400 3.500) scale(.6)">${VEHICLES.fighter}</g>` + p('M9.500 21.500h2.500v4l-1.250 1.800-1.250-1.800zM14.750 23h2.500v4L16 28.800 14.750 27zM20 21.500h2.500v4l-1.250 1.800L20 25.500z'),
  airdefence: p('M16 5.500l9 3v7c0 5.500-3.700 9.500-9 11.500-5.300-2-9-6-9-11.500v-7zM16 10.500l-5 6h3.300V22h3.400v-5.500H21z'),
  artillery: `<g transform="rotate(-32 13 18)">${p('M11 15.800h14.500v3.600H11z')}</g>` + '<circle cx="12" cy="20.500" r="4.200" fill="none" stroke="#fff" stroke-width="2"/>' + p('M4.500 23.500l5-3 .9 1.600-5 3z') + '<circle cx="25.500" cy="7.500" r="1.700" fill="#fff"/>',
  battle: line('M8 8l13 13M24 8L11 21', 2.400) + line('M18 23.500l5.500-5.500M14 23.500L8.500 18M22.500 22.500l2 2M9.500 22.500l-2 2', 2.200),
  bombing: p('M14.500 11.500a7.200 7.200 0 11-.01 0z') + line('M18.500 12l2-3c1-1.300 2.500-1 3 .3', 1.900) + line('M25 6l1.500-1.500M26 9.500h2M22.500 6V4', 1.500),
  troops: ['9', '23'].map((x) => `<circle cx="${x}" cy="12" r="2.600" fill="#fff"/>`).join('') + p('M5 22c0-3.500 1.500-6 4-6s3 .8 3.500 2L11 22zM27 22c0-3.500-1.500-6-4-6s-3 .8-3.500 2L21 22z') + '<circle cx="16" cy="11" r="3.400" fill="#fff"/>' + p('M10.500 25c0-5 2-8.500 5.500-8.500s5.500 3.500 5.500 8.500z'),
  armor: p('M11 11h8.500l1.500 2h7v2h-7v2.500H9.500z') + p('M6 18.500h20c1.700 0 2.500 1.200 2.500 2.500S27 24 25.500 24h-19C5 24 3.500 22.500 3.500 21S4.300 18.500 6 18.500zM8 20.300a1 1 0 100 2 1 1 0 000-2zM13.300 20.300a1 1 0 100 2 1 1 0 000-2zM18.600 20.300a1 1 0 100 2 1 1 0 000-2zM24 20.300a1 1 0 100 2 1 1 0 000-2z'),
  naval: p('M4 18.500h24l-3 6H7.500z') + p('M10 14h11v3.500H10zM13 10h5v3.500h-5z') + line('M15.500 10V6M21 15.500l5-1.500', 1.600),
  territory: line('M10 6.500v19', 2.200) + p('M11 7.500h13l-3.500 4.500 3.500 4.500H11z'),
  atrocity: p('M16 6l11 19H5zM14.700 12.500l.5 6.500h1.600l.5-6.500zM16 20.300a1.400 1.400 0 100 2.800 1.400 1.400 0 000-2.800z'),
  assassination: '<circle cx="16" cy="16" r="7" fill="none" stroke="#fff" stroke-width="2.200"/>' + line('M16 5.500v6M16 20.500v6M5.500 16h6M20.500 16h6', 2.200),
  ceasefire: p('M10.500 9H14v14h-3.500zM18 9h3.500v14H18z') + line('M7 25L25 7', 2.400),
  nuclear: '<circle cx="16" cy="16" r="2.300" fill="#fff"/>' + [0, 120, 240].map((a) => `<path fill="#fff" transform="rotate(${a} 16 16)" d="M14 12.500L11.200 7.700a9.600 9.600 0 019.600 0L18 12.500a4 4 0 00-4 0z"/>`).join(''),
} as const;

export type VehicleIcon = keyof typeof VEHICLES;
export type EventType = keyof typeof G;

export const EVENT_TYPES: Record<EventType, { label: string; color: string }> = {
  drone: { label: 'Drone attack', color: '#d9480f' },
  missile: { label: 'Missile or rocket', color: '#c92a2a' },
  airstrike: { label: 'Airstrike', color: '#a61e4d' },
  airdefence: { label: 'Air defence', color: '#1971c2' },
  artillery: { label: 'Shelling', color: '#8f5a00' },
  battle: { label: 'Ground fighting', color: '#7a2e2e' },
  bombing: { label: 'Bombing or explosion', color: '#b02a5b' },
  troops: { label: 'Troop movement', color: '#2f7d32' },
  armor: { label: 'Armour', color: '#56691b' },
  naval: { label: 'Naval activity', color: '#0b6e8a' },
  territory: { label: 'Territory taken', color: '#6741d9' },
  atrocity: { label: 'Mass violence', color: '#3d3d46' },
  assassination: { label: 'Targeted killing', color: '#5f3dc4' },
  ceasefire: { label: 'Ceasefire violation', color: '#5c677d' },
  nuclear: { label: 'Chemical or nuclear', color: '#947600' },
};

const badge = (type: EventType): string =>
  `<circle cx="16" cy="16" r="15" fill="${EVENT_TYPES[type].color}" stroke="#fff" stroke-width="1.600"/><g transform="translate(2.900 2.900) scale(.82)">${G[type]}</g>`;

const ART: Record<string, string> = { ...VEHICLES };
for (const type of Object.keys(G) as EventType[]) ART[`event-${type}`] = badge(type);

const CELL = 72;
const PAD = 4;
const COLUMNS = 8;

export interface IconBox { x: number; y: number; width: number; height: number; mask: boolean }

export const LIVE_ICON_MAPPING: Record<string, IconBox> = {};
const NAMES = Object.keys(ART);
NAMES.forEach((name, i) => {
  LIVE_ICON_MAPPING[name] = { x: (i % COLUMNS) * CELL, y: Math.floor(i / COLUMNS) * CELL, width: CELL, height: CELL, mask: !name.startsWith('event-') };
});

/** All icons in one image, so the map draws each layer in a single pass. */
export const LIVE_ICON_ATLAS: string = (() => {
  const w = COLUMNS * CELL;
  const h = Math.ceil(NAMES.length / COLUMNS) * CELL;
  const cells = NAMES.map((name) => {
    const box = LIVE_ICON_MAPPING[name]!;
    return `<svg x="${box.x + PAD}" y="${box.y + PAD}" width="${CELL - 2 * PAD}" height="${CELL - 2 * PAD}" viewBox="0 0 32 32">${ART[name]}</svg>`;
  }).join('');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${cells}</svg>`)}`;
})();

/** One icon as inline markup for legends and cards. */
export function iconSvg(name: string, color = '#ffffff', size = 16): string {
  const art = name.startsWith('event-') ? ART[name] : ART[name]?.replaceAll('#fff', color);
  return `<svg width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true">${art ?? ''}</svg>`;
}

export const ALL_LIVE_ICONS: readonly string[] = NAMES;
