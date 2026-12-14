import { layers } from '@/ui/node-graph/layout';
import type { OrchRuntimeNode } from '@shared';
type Subject = Pick<OrchRuntimeNode, 'id' | 'dependsOn'>;
export interface Station {
  id: string;
  layer: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Preserve the dependency levels. Fold a long serial stretch onto successive
 * rows in reading order. Branches always get a row of their own. No CSS zoom. */
export function route(nodes: Subject[], width: number) {
  const pad = 16,
    gap = 26,
    height = 54;
  const slots = Math.max(1, Math.min(4, Math.floor((width - pad * 2 + gap) / (135 + gap))));
  const positions = new Map<string, Station>();
  const bands = layers(nodes);
  let row = 0;
  const line = (items: Subject[], layer: number, chain: boolean) => {
    const columns = items.length;
    const w = Math.min(slots === 1 ? 284 : 180, Math.floor((width - 2 * pad - (columns - 1) * gap) / columns));
    const origin = (width - columns * w - (columns - 1) * gap) / 2;
    for (const [i, item] of items.entries()) {
      const x = origin + (chain && row % 2 ? columns - 1 - i : i) * (w + gap);
      positions.set(item.id, {
        id: item.id,
        layer: chain ? layer + i : layer,
        row,
        x,
        y: pad + row * (height + gap),
        width: w,
        height,
      });
    }
    row++;
  };
  for (let i = 0; i < bands.length;) {
    const band = bands[i];
    if (band.length === 1) {
      const items = [band[0]];
      while (items.length < slots && bands[i + items.length]?.length === 1) items.push(bands[i + items.length][0]);
      line(items, i, true);
      i += items.length;
    } else {
      for (let n = 0; n < band.length; n += slots) line(band.slice(n, n + slots), i, false);
      i++;
    }
  }
  const edges = nodes.flatMap((b) => {
    const to = positions.get(b.id)!;
    return b.dependsOn.flatMap((dep) => {
      const from = positions.get(dep);
      if (!from || from.row > to.row || from.id === b.id) return [];
      const forward = from.x < to.x;
      let x = to.x + to.width / 2,
        y = to.y,
        angle = 90,
        d: string;
      const ax = from.x + from.width / 2,
        ay = from.y + height;
      if (from.row === to.row) {
        x = forward ? to.x : to.x + to.width;
        y = to.y + height / 2;
        angle = forward ? 0 : 180;
        d = 'M' + (forward ? from.x + from.width : from.x) + ' ' + y + 'H' + x;
      } else if (to.row === from.row + 1) {
        const mid = (ay + y) / 2;
        d = 'M' + ax + ' ' + ay + 'C' + ax + ' ' + (mid + 4) + ' ' + x + ' ' + (mid - 4) + ' ' + x + ' ' + y;
      } else {
        // Skip edges travel in a gutter outside all intermediate cards.
        const edge = ax + x < width ? 7 : width - 7;
        d =
          'M' +
          ax +
          ' ' +
          ay +
          'v5 Q' +
          ax +
          ' ' +
          (ay + 10) +
          ' ' +
          (ax + (edge < ax ? -5 : 5)) +
          ' ' +
          (ay + 10) +
          ' H' +
          edge +
          ' V' +
          (y - 10) +
          ' H' +
          (x + (edge < x ? -5 : 5)) +
          ' Q' +
          x +
          ' ' +
          (y - 10) +
          ' ' +
          x +
          ' ' +
          (y - 5) +
          'V' +
          y;
      }
      return [{ from: dep, to: b.id, d, x, y, angle }];
    });
  });
  return { positions, edges, height: row * (height + gap) - gap + pad * 2 };
}
