import { describe, expect, it, vi } from 'vitest';
vi.mock('./labels', () => ({ agentLabel: (k: string) => k }));   // labels reads the store (agent names); not needed here
import type { NodeRun, OrchNode } from '@shared';
import { layoutNodes } from '@/ui/node-graph/layout';
import { fitHeight, fitView } from '@/ui/node-graph/viewport';
import { ORCH_FIT, orchestraGraph, orchestraLayout } from './orch-graph';

const task = (id: string, dependsOn: string[] = []) => ({ id, kind: 'task', title: id.toUpperCase(), agent: 'claude', prompt: 'p', dependsOn, workspace: 'shared' }) as unknown as OrchNode;
const nodes = [task('a'), task('b', ['a', 'a', 'ghost']), task('c', ['b'])];
const run = (state: NodeRun['state'], extra: Partial<NodeRun> = {}) => ({ state, sessionIds: [], ...extra }) as NodeRun;

describe('orchestra graph', () => {
  it('the editor preview: one card per node, plain edges, same columns as before', () => {
    const g = orchestraGraph(nodes, undefined, 0);
    expect(g.nodes.map((n) => [n.id, n.title, n.state])).toEqual([['a', 'A', undefined], ['b', 'B', undefined], ['c', 'C', undefined]]);
    expect(g.edges.map((e) => [e.id, e.style])).toEqual([['a>b', 'normal'], ['b>c', 'normal']]);
    expect(layoutNodes(g.nodes, g.edges).cols).toEqual([['a'], ['b'], ['c']]);
  });
  it.each([384, 422, 540, 880])('keeps a three-way review readable at %ipx without cutting off the join', width => {
    const sketch = [task('b1'), task('b2'), task('b3'), task('review', ['b1','b2','b3']), task('join', ['review'])];
    const graph = orchestraGraph(sketch, undefined, 0);
    const { width:w, height:h, boxes } = layoutNodes(graph.nodes, graph.edges, orchestraLayout(width, 3));
    const { height } = fitHeight({ w, h }, width, ORCH_FIT);
    const view = fitView({ w, h }, { w:width, h:height }, ORCH_FIT);
    expect(view.scale).toBe(1);
    expect(boxes.b2.y).toBe(boxes.review.y);
    expect(boxes.b2.y).toBe(boxes.join.y);
    expect(boxes.b1.w).toBeGreaterThanOrEqual(100);
    expect(boxes.join.x + boxes.join.w + view.x).toBeLessThanOrEqual(width - ORCH_FIT.pad);
    expect(new Set(graph.nodes.slice(0, 3).map(n => n.accent)).size).toBe(3);
  });
  it('a run: the running step glows and its incoming edge is strong', () => {
    const g = orchestraGraph(nodes, { a: run('done', { startedAt: 0, finishedAt: 4000 }), b: run('running', { startedAt: 5000 }), c: run('pending') }, 10_000);
    expect(g.nodes.map((n) => n.state)).toEqual(['done', 'running', 'idle']);
    expect(g.nodes[0].icon).toBe('check');
    expect(g.edges.map((e) => e.style)).toEqual(['strong', 'normal']);
    expect(g.nodes[1].subtitle).toMatch(/·/);
  });
  it('never shows a negative time while resuming after an approval or with clock skew', () => {
    const g = orchestraGraph(nodes, { a: run('done', { startedAt: 1_000, finishedAt: 900 }), b: run('running', { startedAt: 18_000 }) }, 1_000);
    for (const n of g.nodes.slice(0, 2)) expect(n.subtitle).not.toMatch(/-\d/);
  });
  it('a failed step: red edge, no dot', () => {
    const g = orchestraGraph(nodes, { a: run('done'), b: run('failed'), c: run('cancelled') }, 0);
    expect([g.edges[0].style, g.edges[0].pulse]).toEqual(['error', false]);
    expect(g.nodes[2].state).toBe('stopped');
    expect(g.nodes[1].icon).toBe('close');
  });
  it('a card says its whole title on hover; an id like constructor is a node like any other (review D5 / D1)', () => {
    const g = orchestraGraph([task('constructor'), task('b', ['constructor'])], { b: run('running') }, 0);
    expect(g.nodes.map((n) => [n.tip, n.state])).toEqual([['CONSTRUCTOR', undefined], ['B', 'running']]);
    expect(g.edges.map((e) => e.id)).toEqual(['constructor>b']);
  });
});
