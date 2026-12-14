import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { WASM, SOURCE } from './kernel.generated.js';
import { schedule, transition, admit, type GraphRow } from './kernel.js';

const node = (
  id: string,
  dependsOn: string[] = [],
  state: GraphRow['state'] = 'pending',
  access: GraphRow['access'] = 'normal',
): GraphRow => ({ id, dependsOn, state, access });
it('ships a matching self-contained Rust kernel', () => {
  const source = readFileSync(new URL('../../harness-kernel/lib.rs', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  expect(createHash('sha256').update(source).digest('hex')).toEqual(SOURCE);
  const wasm = new WebAssembly.Module(Buffer.from(WASM, 'base64'));
  expect(WebAssembly.Module.imports(wasm)).toHaveLength(0);
  expect(WebAssembly.Module.exports(wasm).map((m) => m.name)).toEqual(
    expect.arrayContaining(['admit', 'transition', 'table', 'dispatch', 'memory']),
  );
});
it('dispatches only eligible tasks, independent of input order, and cascades a failure', () => {
  const rows = [
    node('join', ['a', 'b']),
    node('c', ['join']),
    node('a', ['plan']),
    node('b', ['plan']),
    node('plan', [], 'done'),
  ];
  const { rows: r } = schedule(rows, 1);
  expect(r.map((x) => x.action)).toEqual(['hold', 'hold', 'dispatch', 'hold', 'hold']);
  expect(r.map((x) => x.layer)).toEqual([2, 3, 1, 1, 0]);
  rows[2].state = 'failed';
  expect(schedule(rows, 1).rows.map((x) => x.action)).toEqual(['skip', 'skip', 'hold', 'dispatch', 'hold']);
  rows[3].state = 'done';
  expect(schedule(rows, 1).state).toBe('failed');
  rows[2].state = 'done';
  expect(schedule(rows, 1).rows[0].action).toBe('dispatch');
});
it('checks every bit including the sign bit and rejects invalid graphs', () => {
  const many = Array.from({ length: 64 }, (_, i) => node('n' + i, i === 63 ? [] : ['n' + (i + 1)]));
  const r = schedule(many, 64);
  expect(r.rows[0].layer).toBe(63);
  expect(r.rows[63].action).toBe('dispatch');
  for (const broken of [
    [],
    [node('a', ['?'])],
    [node('a'), node('a')],
    [node('a'), node('b', ['a', 'a'])],
    [...many, node('65')],
    [node('a'), node('b', ['a'], 'done')],
    [node('a', ['a'])],
    [...many.slice(0, -1), node('n63', ['n0'])],
  ])
    expect(() => schedule(broken, 3)).toThrow();
  expect(() => schedule(many, 0)).toThrow();
});
it('excludes mutations and never grants its own approvals', () => {
  const rows = [node('x', [], 'pending', 'exclusive'), node('a'), node('b', [], 'pending', 'manual')];
  expect(schedule(rows, 6).rows.map((x) => x.action)).toEqual(['dispatch', 'hold', 'ask']);
  rows[0].state = 'running';
  expect(schedule(rows, 6).rows[1].action).toBe('hold');
  rows[0].state = rows[1].state = 'done';
  expect(schedule(rows, 6).state).toBe('waiting');
  rows[2].state = 'done';
  expect(schedule(rows, 6).state).toBe('done');
});
it('validates in-place graph mutations, cached plans, interleaving and exclusive state', () => {
  const deps = ['a'],
    g = [node('a', [], 'done'), node('b', deps), node('c')];
  const call = () => schedule(g, 2).rows.map((r) => r.action);
  expect(call()).toEqual(['hold', 'dispatch', 'dispatch']);
  g[1].access = 'manual';
  expect(call()).toEqual(['hold', 'ask', 'dispatch']);
  deps[0] = 'b';
  expect(call).toThrow();
  expect(call).toThrow();
  deps[0] = 'c';
  expect(call()).toEqual(['hold', 'hold', 'dispatch']);
  schedule([node('x'), node('y', ['x']), node('z', ['y'])], 1);
  expect(call()).toEqual(['hold', 'hold', 'dispatch']);
  g.push(node('new', ['b']));
  expect(call()).toEqual(['hold', 'hold', 'dispatch', 'hold']);
  g[2].state = 'done';
  expect(call()).toEqual(['hold', 'ask', 'hold', 'hold']);
  deps[0] = 'missing';
  expect(call).toThrow();
  expect(() => schedule([node('x', [], 'running', 'exclusive'), node('y', [], 'running')], 2)).toThrow();
});
it('matches a separate layer traversal on 1,024 generated DAGs with sparse and dense joins', () => {
  let seed = 987655;
  const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 6) % n;
  const choices = ['normal', 'normal', 'normal', 'manual', 'exclusive'] as const;
  for (let test = 0; test < 1024; test++) {
    const size = 1 + pick(64),
      available = 1 + pick(8),
      cutoff = pick(size + 1);
    const initial: GraphRow[] = [];
    const rank = new Map<string, number>();
    const chance = 1 + pick(12);
    for (let i = 0; i < size; i++) {
      const id = 'n' + i,
        deps = initial.filter(() => !pick(chance)).map((r) => r.id);
      const state = i < cutoff ? 'done' : pick(8) === 0 ? 'failed' : 'pending';
      rank.set(id, deps.length ? 1 + Math.max(...deps.map((d) => rank.get(d)!)) : 0);
      initial.push(node(id, deps, state, choices[pick(choices.length)]));
    }
    const input = [...initial];
    for (let i = input.length - 1; i > 0; i--) {
      const j = pick(i + 1);
      [input[i], input[j]] = [input[j], input[i]];
    }
    const ordered = input.slice().sort((x, y) => rank.get(x.id)! - rank.get(y.id)!);
    const failed = new Set(input.filter((r) => r.state === 'failed').map((r) => r.id));
    const finished = new Set(input.filter((r) => r.state === 'done').map((r) => r.id));
    const decision = new Map<string, string>();
    let launched = 0,
      exclusive = false,
      waiting = false;
    for (const r of ordered) {
      if (r.state !== 'pending') continue;
      if (r.dependsOn.some((d) => failed.has(d))) {
        failed.add(r.id);
        decision.set(r.id, 'skip');
        continue;
      }
      if (!r.dependsOn.every((d) => finished.has(d))) continue;
      if (r.access === 'manual') {
        waiting = true;
        decision.set(r.id, 'ask');
        continue;
      }
      if (launched >= available || exclusive || (r.access === 'exclusive' && launched)) continue;
      launched++;
      exclusive = r.access === 'exclusive';
      decision.set(r.id, 'dispatch');
    }
    const actual = schedule(input, available);
    const expected = {
      state: launched ? 'running' : waiting ? 'waiting' : finished.size === size ? 'done' : 'failed',
      rows: input.map(({ id }) => ({ id, action: decision.get(id) ?? 'hold', layer: rank.get(id) })),
    };
    expect(actual).toEqual(expected);
    expect(schedule(input, available)).toEqual(expected);
  }
});
it('requires checks after edits, bounds repairs and stops a repeated failure', () => {
  expect(transition('applied', true, 0, 1)).toBe('check');
  expect(transition('applied', false, 0, 1)).toBe('stop');
  expect(transition('answered', true, 0, 1)).toBe('stop');
  expect(transition('failed', true, 0, 1)).toBe('repair');
  expect(transition('failed', true, 1, 1)).toBe('stop');
  expect(transition('failed', true, 0, 3, true)).toBe('stop');
  expect(transition('rejected', false, 0, 2)).toBe('investigate');
  expect(transition('accepted', true, 1, 1)).toBe('deliver');
  expect(transition('clarified', true, 1, 1)).toBe('review');
  expect(transition('clarified', false, 1, 1)).toBe('stop');
  expect(transition('clarified', true, 0, 1)).toBe('stop');
});
it('uses saturating counts and does not treat an unknown bill as zero', () => {
  expect(admit(0, 1, 0, 1, false, 1, 2)).toBe('allow');
  expect(admit(0, 1, 0, 1, true, 1, 2)).toBe('unknown');
  expect(admit(0, 1, 2 ** 32, 100, false, 1, 2)).toBe('tokens');
  expect(admit(1, 1, 0, 0, false, 0, 10)).toBe('calls');
  expect(admit(0, 1, 0, 0, false, 10, 10)).toBe('timeout');
  expect(() => admit(-1, 1, 0, 0, false, 10, 10)).toThrow();
});
