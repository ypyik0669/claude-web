import { it, expect } from 'vitest';
import { route } from './host-layout';
const n = (id: string, ...dependsOn: string[]) => ({ id, dependsOn });
const chain = Array.from({ length: 12 }, (_, i) => n('c' + i, i ? 'c' + (i - 1) : 'join'));
const all = [
  n('plan'),
  ...['a', 'b', 'c', 'd', 'e'].map((x) => n(x, 'plan')),
  n('join', 'a', 'b', 'c', 'd', 'e'),
  ...chain,
];
it.each([204, 280, 320, 390, 427, 600, 664, 720, 860])(
  'retains every link and readable, nonoverlapping steps at %ipx',
  (width) => {
    const result = route(all, width);
    expect(result.edges).toHaveLength(22);
    expect(result.positions.size).toBe(19);
    const cells = [...result.positions.values()];
    for (const [i, s] of cells.entries()) {
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.x + s.width).toBeLessThanOrEqual(width);
      expect(s.width).toBeGreaterThanOrEqual(135);
      expect(s.y + s.height).toBeLessThanOrEqual(result.height);
      expect(cells.slice(0, i).some((other) => s.row === other.row && Math.abs(s.x - other.x) < s.width)).toBe(false);
    }
    for (const edge of result.edges) {
      expect(result.positions.get(edge.from)!.layer).toBeLessThan(result.positions.get(edge.to)!.layer);
      expect(edge.d).not.toContain('NaN');
    }
  },
);
