/**
 * Pure merge logic for the Intelligence Link Graph.
 *
 * Rules:
 *  - Entities the user added are never removed or renamed by a live refresh.
 *  - Live entities and links are replaced by the newest live snapshot.
 *  - The same real-world entity under different names ("USA", "United States")
 *    is one node.
 */

export type NodeCategory = 'country' | 'person' | 'organization' | 'event' | 'topic' | 'location';
export type Origin = 'user' | 'live';

export interface MergeNode {
  id: string;
  label: string;
  category: NodeCategory;
  notes?: string;
  origin?: Origin;
}

export interface MergeEdge {
  id: string;
  source: string | { id: string };
  target: string | { id: string };
  strength: number;
  reason: string;
  autoDiscovered: boolean;
  origin?: Origin;
}

type Raw = Record<string, unknown>;

const LIVE_TYPES: Record<string, NodeCategory> = {
  Person: 'person',
  Country: 'country',
  Event: 'event',
  Region: 'location',
  Organization: 'organization',
  Location: 'location',
};

// Alternative names -> the name used by the curated connection list.
const ALIASES: Record<string, string> = {
  'united states': 'usa', 'united states of america': 'usa', us: 'usa', 'u s': 'usa', america: 'usa',
  'russian federation': 'russia',
  "people's republic of china": 'china', prc: 'china',
  'islamic republic of iran': 'iran',
  dprk: 'north korea',
  turkiye: 'turkey',
  ksa: 'saudi arabia',
  'vladimir putin': 'putin',
  'xi': 'xi jinping',
  'volodymyr zelensky': 'zelensky', 'volodymyr zelenskyy': 'zelensky', zelenskyy: 'zelensky',
  'benjamin netanyahu': 'netanyahu',
  'ali khamenei': 'khamenei',
  'gadi eisenkot': 'eisenkot',
  'abu mohammed al julani': 'ahmed al sharaa',
  'recep tayyip erdogan': 'erdogan',
  'narendra modi': 'modi',
};

/** Stable comparison key: case, accents, punctuation and known aliases removed. */
export function canonicalLabel(label: string): string {
  const key = label
    .toLowerCase()
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .trim();
  return ALIASES[key] ?? key;
}

export function endpointId(end: string | { id: string }): string {
  return typeof end === 'object' ? end.id : end;
}

/** Older saved graphs have no origin; live entities were tagged "Source: ..." in their notes. */
export function inferOrigin(node: { origin?: Origin; notes?: string }): Origin {
  return node.origin ?? (/(^|· )Source: /.test(node.notes ?? '') ? 'live' : 'user');
}

function liveNotes(n: Raw): string | undefined {
  const parts: string[] = [];
  if (n.role) parts.push(String(n.role));
  if (n.riskLevel) parts.push('Risk: ' + String(n.riskLevel));
  if (n.severity && n.severity !== 'unknown') parts.push('Severity: ' + String(n.severity));
  if (n.location) parts.push('Where: ' + String(n.location));
  if (n.date) parts.push('When: ' + String(n.date));
  if (n.source) parts.push('Source: ' + String(n.source));
  return parts.length ? parts.join(' · ') : undefined;
}

export interface MergeResult<N, E> {
  nodes: N[];
  edges: E[];
  /** Nodes that did not exist before this merge. */
  added: N[];
  linked: number;
  /** Live links whose endpoints were not in the snapshot. */
  dropped: number;
}

export function mergeLiveGraph<N extends MergeNode, E extends MergeEdge>(
  current: { nodes: N[]; edges: E[] },
  live: { nodes: Raw[]; links: Raw[] },
  make: {
    node: (label: string, category: NodeCategory, notes: string | undefined) => N;
    edge: (sourceId: string, targetId: string, strength: number, reason: string) => E;
  },
  describe: (type: string, sourceLabel: string, targetLabel: string) => string,
): MergeResult<N, E> {
  const byKey = new Map(current.nodes.map((n) => [canonicalLabel(n.label), n]));
  const byPayloadId = new Map<string, N>();
  const seen = new Set<string>();
  const added: N[] = [];

  for (const raw of live.nodes) {
    const label = String(raw.label || raw.id || '').trim();
    const key = canonicalLabel(label);
    if (!key) continue;
    const category = LIVE_TYPES[String(raw.type)] ?? 'topic';
    const notes = liveNotes(raw);

    let node = byKey.get(key);
    if (!node) {
      node = make.node(label, category, notes);
      node.origin = 'live';
      byKey.set(key, node);
      added.push(node);
    } else if (inferOrigin(node) === 'live') {
      node.origin = 'live';
      // The same place can arrive as both Country and Location; Country wins.
      if (!seen.has(node.id) || category === 'country') {
        node.category = category;
        node.notes = notes;
      }
    } else {
      node.origin = 'user';
      node.notes ??= notes;
    }
    seen.add(node.id);
    // Links refer to payload ids ("person-vladimir-putin"), not to our node ids.
    if (raw.id != null) byPayloadId.set(String(raw.id), node);
  }

  const nodes = [...current.nodes, ...added].filter((n) => inferOrigin(n) === 'user' || seen.has(n.id));
  const kept = new Set(nodes.map((n) => n.id));

  const edges = current.edges.filter(
    (e) => e.origin !== 'live' && kept.has(endpointId(e.source)) && kept.has(endpointId(e.target)),
  );
  const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const pairs = new Set(edges.map((e) => pair(endpointId(e.source), endpointId(e.target))));
  const resolve = (ref: unknown) => byPayloadId.get(String(ref)) ?? byKey.get(canonicalLabel(String(ref)));

  let linked = 0;
  let dropped = 0;
  for (const link of live.links) {
    const s = resolve(link.source);
    const t = resolve(link.target);
    if (!s || !t || !kept.has(s.id) || !kept.has(t.id)) { dropped++; continue; }
    if (s.id === t.id) continue; // both names resolved to one entity
    const p = pair(s.id, t.id);
    if (pairs.has(p)) continue;
    pairs.add(p);
    const reason = link.context ? String(link.context) : describe(String(link.type || 'related'), s.label, t.label);
    const edge = make.edge(s.id, t.id, Math.min(10, Math.max(1, Number(link.weight) || 3)), reason);
    edge.origin = 'live';
    edges.push(edge);
    linked++;
  }

  return { nodes, edges, added, linked, dropped };
}
