import type { VehicleIcon } from '@/config/live-icons';

export type Rgb = [number, number, number];
export interface Category { id: string; label: string; icon: VehicleIcon; color: Rgb }

export const PLANE_CATEGORIES: Category[] = [
  { id: 'emergency', label: 'Emergency', icon: 'airliner', color: [255, 224, 51] },
  { id: 'military', label: 'Military and state', icon: 'fighter', color: [255, 92, 92] },
  { id: 'cargo', label: 'Cargo', icon: 'heavy', color: [190, 140, 255] },
  { id: 'private', label: 'Private and light', icon: 'prop', color: [190, 198, 208] },
  { id: 'airline', label: 'Airline', icon: 'airliner', color: [84, 178, 255] },
];
export const SHIP_CATEGORIES: Category[] = [
  { id: 'navy', label: 'Naval', icon: 'warship', color: [255, 92, 92] },
  { id: 'tanker', label: 'Tanker', icon: 'oiltanker', color: [255, 158, 61] },
  { id: 'cargo', label: 'Cargo', icon: 'cargo', color: [64, 201, 190] },
  { id: 'passenger', label: 'Passenger', icon: 'passenger', color: [180, 150, 255] },
  { id: 'fishing', label: 'Fishing', icon: 'fishing', color: [130, 212, 120] },
  { id: 'service', label: 'Tug and service', icon: 'tug', color: [240, 212, 90] },
  { id: 'other', label: 'Other or unknown', icon: 'vessel', color: [176, 190, 205] },
];
export const SAT_CATEGORIES: Category[] = [
  { id: 'station', label: 'Crewed station', icon: 'station', color: [255, 255, 255] },
  { id: 'recon', label: 'Military and imaging', icon: 'recon', color: [255, 110, 110] },
  { id: 'nav', label: 'Navigation', icon: 'navsat', color: [120, 230, 150] },
  { id: 'weather', label: 'Weather and science', icon: 'weathersat', color: [110, 200, 255] },
  { id: 'comms', label: 'Communications', icon: 'comsat', color: [205, 170, 255] },
  { id: 'starlink', label: 'Starlink', icon: 'comsat', color: [140, 150, 175] },
  { id: 'other', label: 'Other', icon: 'satellite', color: [225, 205, 150] },
];

export interface AircraftRecord {
  hex: string; flight?: string; r?: string; t?: string; desc?: string; ownOp?: string;
  lat: number; lon: number; alt_baro?: number | 'ground'; gs?: number; track?: number; baro_rate?: number;
  squawk?: string; emergency?: string; category?: string; dbFlags?: number; seen_pos?: number;
}

const MIL_CALLSIGN = /^(RCH|REACH|EVAC|SAM|NAVY|ARMY|DUKE|SPAR|GAF|BAF|RRR|CNV|IAM|CTM|CFC|PLF|HAF|HVK|SVF|NATO|LAGR|FORTE|JAKE|RSD|ASY|MMF|SHF|FAF|UAF|IFC)\d/;
const CARGO_CALLSIGN = /^(FDX|UPS|GTI|CLX|CKS|ABX|ATN|PAC|SOO|WGN|BOX|GEC|MPH|NCA|TAY|BCS|DHK|DHL|ABW|CAO|CKK|SQC|ICL|LCO|QTR8)\d/;
const HELI = /^(H(47|53|60|64|1|125|135|145|160|175|500|269)|EC[1-7]\d|AS[356]\d|B(06|105|212|222|407|412|429|430|505)|R(22|44|66)|S(61|64|65|70|76|92)|A(109|119|139|149|169|189)|AW\w+|UH\w*|CH47|NH90|MI\d+|KA\d+|LYNX|PUMA|GAZL|V22|EH10|TIGR|BK17)$/;
const FIGHTER = /^(F(1[4-8][A-Z]?|18[HS]|22|35|5|4|104)|EUFI|RFAL|MIR\w+|GRIF|JAS39|TOR|SU(2[4-9]|3\d|57)|MG\d+|J(8|10|11|15|16|20)|JH7|A(10|4|37)|AV8\w?|HAWK|T38|L39|M346|T50|JF17|FA50|KFIR)$/;
const BOMBER = /^(B(52|1|2|21)|TU(95|22|142)|T160|H6)$/;
const DRONE = /^(Q\d+|MQ\d+\w?|RQ\d+\w?|HRON|GHWK|TB2|ANKA|EURO|WLNG|CH4|CH5)$/;
const RADAR = /^(E(2|3[A-Z]*|6|7|8|737|767)|A50|SB20|P8|P3|RC35|R135|U2|GLF5E|S4|RJ85X)$/;
const TANKER = /^(K35\w|KC\d+|K46|MRTT|IL78|VC10)$/;
const TRANSPORT = /^(C17|C5M?|C130|C30J|A400|AN(12|22|24|26|72|124|225)|A124|A225|IL76|C(2|27J|295|390|1)|CN35|Y(8|9|20)|KC39)$/;
const LIGHT = /^(C(1[2-9]\d|20\d|210|82\w)|P(28\w|A\d+\w?|46T)|PA\d+|BE(2\d|3\d|58|9\w)|DA(20|40|42|62)|SR2\w?|M20\w|AA\d|TB\d+|RV\d+|GLID|BALL|ULAC|DV20|AT\d+|PC12|TBM\w)$/;

export interface PlaneKind { category: string; icon: VehicleIcon }

export function classifyPlane(a: AircraftRecord): PlaneKind {
  const type = (a.t ?? '').toUpperCase();
  const callsign = (a.flight ?? '').toUpperCase();
  const military = ((a.dbFlags ?? 0) & 1) === 1 || MIL_CALLSIGN.test(callsign);
  let icon: VehicleIcon = 'airliner';
  if (a.category === 'A7' || HELI.test(type)) icon = 'helicopter';
  else if (a.category === 'B6' || DRONE.test(type)) icon = 'uav';
  else if (BOMBER.test(type)) icon = 'bomber';
  else if (FIGHTER.test(type) || (military && a.category === 'A6')) icon = 'fighter';
  else if (RADAR.test(type)) icon = 'radar';
  else if (TANKER.test(type)) icon = 'tanker';
  else if (TRANSPORT.test(type)) icon = 'heavy';
  else if (LIGHT.test(type) || a.category === 'A1' || a.category === 'B1') icon = 'prop';
  else if (CARGO_CALLSIGN.test(callsign)) icon = 'heavy';

  const emergency = /^7[567]00$/.test(a.squawk ?? '') || Boolean(a.emergency && a.emergency !== 'none');
  const category = emergency ? 'emergency' : military ? 'military' : CARGO_CALLSIGN.test(callsign) ? 'cargo'
    : icon === 'prop' || icon === 'helicopter' || !/^[A-Z]{3}\d/.test(callsign) ? 'private' : 'airline';
  return { category, icon };
}

/** AIS ship type codes (ITU-R M.1371). */
export function classifyShip(type = 0): string {
  if (type === 35) return 'navy';
  if (type >= 80 && type < 90) return 'tanker';
  if (type >= 70 && type < 80) return 'cargo';
  if (type >= 40 && type < 50) return 'passenger';
  if (type >= 60 && type < 70) return 'passenger';
  if (type === 30) return 'fishing';
  if ((type >= 31 && type <= 34) || (type >= 50 && type < 60)) return 'service';
  return 'other';
}

export function classifySatellite(name: string): string {
  const n = name.toUpperCase();
  if (/^STARLINK/.test(n)) return 'starlink';
  if (/^(ISS|CSS|TIANGONG|HTV|SOYUZ|PROGRESS|SHENZHOU|TIANZHOU|CREW DRAGON|CYGNUS|DREAM CHASER|HAVEN)/.test(n)) return 'station';
  if (/^(NAVSTAR|GPS|BEIDOU|GSAT0|GALILEO|GLONASS|IRNSS|NVS|QZS|CENTISPACE|COSMOS 2[4-6]\d\d \(7)/.test(n)) return 'nav';
  if (/^(YAOGAN|USA |COSMOS|SHIYAN|SHIJIAN|TJS|PRAETORIAN|SDA|GAOFEN|JILIN|HAWK|ICEYE|CAPELLA|UMBRA|WORLDVIEW|LEGION|FLOCK|SKYSAT|PLEIADES|KH-|LACROSSE|COSMO-SKYMED|SAR-?LUPE|SARAH|OFEQ|TOPAZ|HELIOS|CSO|CSG|RISAT|CARTOSAT|KONDOR|BARS|PERSONA|LOTOS|SBIRS|MUOS|AEHF|WGS|NOSS|SUPERVIEW|GEOEYE|BLACKSKY|GLOBAL-|NUSAT|EROS|IRIDE|YUNHAI|LUDI TANCE|TIANHUI|LEMUR)/.test(n)) return 'recon';
  if (/^(NOAA|GOES|METEOSAT|METOP|METEOR|FENGYUN|HIMAWARI|INSAT|SENTINEL|LANDSAT|TERRA|AQUA|AURA|SUOMI|JPSS|ELEKTRO|TIANMU|SWOT|JASON|ICESAT|HST|SMAP|OCO|CALIPSO|CLOUDSAT|GRACE|SWARM|GPM|HAIYANG|HY-|ZIYUAN|ZY)/.test(n)) return 'weather';
  if (/^(ONEWEB|KUIPER|AMAZON LEO|QIANFAN|HULIANWANG|IRIDIUM|GLOBALSTAR|ORBCOMM|O3B|INTELSAT|EUTELSAT|SES|ASTRA|TELESAT|ANIK|VIASAT|ECHOSTAR|DIRECTV|GALAXY|INMARSAT|THURAYA|GONETS|EXPRESS|YAMAL|CHINASAT|APSTAR|ASIASAT|JCSAT|GEESAT|TIANQI|KINEIS|RASSVET|ARABSAT|NILESAT|TURKSAT|HISPASAT|BSAT|SIRIUS|XM-|TDRS|HOTBIRD|ASTROCAST|BLUEWALKER|BLUEBIRD)/.test(n)) return 'comms';
  return 'other';
}
