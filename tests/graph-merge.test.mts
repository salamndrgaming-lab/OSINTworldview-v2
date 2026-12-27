import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalLabel, inferOrigin, mergeLiveGraph, type MergeEdge, type MergeNode } from '../src/utils/graph-merge';

let seq = 0;
const make = {
  node: (label: string, category: MergeNode['category'], notes?: string): MergeNode => ({ id: `n${seq++}`, label, category, notes }),
  edge: (source: string, target: string, strength: number, reason: string): MergeEdge => ({ id: `e${seq++}`, source, target, strength, reason, autoDiscovered: true }),
};
const merge = (cur: { nodes: MergeNode[]; edges: MergeEdge[] }, nodes: object[], links: object[] = []) =>
  mergeLiveGraph(cur, { nodes: nodes as never, links: links as never }, make, (t) => t);
const user = (id: string, label: string, notes?: string): MergeNode => ({ id, label, category: 'topic', notes, origin: 'user' });
// Shape written by scripts/seed-entity-graph.mjs
const PUTIN = { id: 'person-vladimir-putin', label: 'Vladimir Putin', type: 'Person', source: 'seed', role: 'President' };
const RUSSIA = { id: 'country-russia', label: 'Russia', type: 'Country', source: 'seed' };
const LEADS = { source: PUTIN.id, target: RUSSIA.id, type: 'LEADS', weight: 3, context: 'Vladimir Putin serves as President of Russia' };

describe('mergeLiveGraph', () => {
  it('keeps user nodes, notes and links', () => {
    const cur = { nodes: [user('a', 'My source', 'secret'), user('b', 'Acme')], edges: [{ id: 'x', source: 'a', target: 'b', strength: 5, reason: 'mine', autoDiscovered: false }] };
    const r = merge(cur, [PUTIN, RUSSIA], [LEADS]);
    assert.equal(r.nodes.length, 4);
    assert.equal(r.nodes[0]!.notes, 'secret');
    assert.ok(r.edges.some((e) => e.id === 'x'));
  });
  it('connects live links, which use payload ids', () => {
    const r = merge({ nodes: [], edges: [] }, [PUTIN, RUSSIA], [LEADS]);
    assert.equal(r.linked, 1);
    assert.equal(r.dropped, 0);
    assert.equal(r.edges[0]!.reason, LEADS.context);
  });
  it('is stable across refreshes and drops live nodes that left the feed', () => {
    const one = merge({ nodes: [user('a', 'Mine')], edges: [] }, [PUTIN, RUSSIA], [LEADS]);
    const two = merge(one, [PUTIN, RUSSIA], [LEADS]);
    assert.deepEqual(two.nodes.map((n) => n.id), one.nodes.map((n) => n.id));
    assert.equal(two.edges.length, 1);
    const three = merge(two, [RUSSIA], []);
    assert.deepEqual(three.nodes.map((n) => n.label), ['Mine', 'Russia']);
    assert.equal(three.edges.length, 0);
  });
  it('treats name variants as one entity and leaves the user label', () => {
    const r = merge({ nodes: [user('a', 'USA')], edges: [] }, [{ id: 'c', label: 'United States', type: 'Country' }]);
    assert.equal(r.nodes.length, 1);
    assert.equal(r.nodes[0]!.label, 'USA');
    assert.equal(canonicalLabel('Recep Tayyip Erdoğan'), 'erdogan');
    assert.notEqual(canonicalLabel('Niger'), canonicalLabel('Nigeria'));
  });
  it('maps regions to locations and reports unresolvable links', () => {
    const r = merge({ nodes: [], edges: [] }, [{ id: 'region-europe', label: 'Europe', type: 'Region' }], [{ source: 'region-europe', target: 'gone' }]);
    assert.equal(r.nodes[0]!.category, 'location');
    assert.equal(r.dropped, 1);
  });
  it('recognises live nodes in graphs saved by older versions', () => {
    assert.equal(inferOrigin({ notes: 'President · Source: seed' }), 'live');
    assert.equal(inferOrigin({ notes: 'my note' }), 'user');
    assert.equal(inferOrigin({}), 'user');
  });
});
