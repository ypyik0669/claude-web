import { useMemo, useRef, useState } from 'react';
import type { NodeRun, OrchRuntimeNode } from '@shared';
import { Icon } from '@/ui/icons';
import { useStore } from '@/store';
import { layers } from '@/ui/node-graph/layout';
import { LazyNodeGraph } from '@/ui/node-graph';
import { useColumnFit } from '@/ui/node-graph/useColumnFit';
import { KIND_ICON, ORCH_FIT, orchestraGraph, orchestraLayout } from './orch-graph';
import { tr } from '@/i18n';
export { KIND_ICON, STATE_L } from './orch-graph';

/**
 * Execution graph (spec 2026-10-24 D3): the run view and the editor preview share the node graph; columns are the
 * same topological layers as before. `runs` gives cards their state (the running step glows, the edge into it is
 * strong, a failed one red); without it the graph is a plain preview. Review D5: fitted to the panel's width down to
 * 50 % (then it pans), as tall as that scale needs; the wheel zooms only once the graph was clicked.
 */
export function Graph({ nodes, runs, selected, onSelect }: { nodes: OrchRuntimeNode[]; runs?: Record<string, NodeRun>; selected?: string | null; onSelect?: (id: string) => void }) {
  // RunView already ticks once a second. Read that render's time immediately when
  // a paused run resumes, even before its first tick. Previews don't need a clock.
  const now = runs && Object.values(runs).some(r => r.state === 'running') ? Date.now() : 0;
  const graph = useMemo(() => orchestraGraph(nodes, runs, now), [nodes, runs, now]);
  const box = useRef<HTMLDivElement>(null);
  const phone = useStore(s => s.mobile);
  const [showMap, toggleMap] = useState(false);
  const columns = useMemo(() => layers(nodes), [nodes]);
  const { height, fit, width, layout } = useColumnFit(box, graph.nodes, graph.edges, ORCH_FIT, w => orchestraLayout(w, columns.length));
  const narrow = phone || (width > 0 && width < 384);
  const steps = narrow && !showMap ? columns : null;
  const cards = new Map(graph.nodes.map(n => [n.id, n]));
  // the same div either way (React keeps the element): the width is measured from the first render on
  if (!nodes.length) return <div className="orch-graph empty" ref={box}>{tr('还没有节点')}</div>;
  return (
    <div className="orch-graph" data-slim={(layout.cardW ?? 0) < 150 || undefined} ref={box}>
      {narrow && <button type="button" className="orch-view" onClick={() => toggleMap(!showMap)}>
        <Icon name={showMap ? 'tasks' : 'orchestra'} size={14}/>
        {showMap ? tr('按步骤查看') : tr('查看连线图')}
      </button>}
      {steps ? <ol className="orch-steps" aria-label={tr('执行顺序')}>
        {steps.map((step, i) => <li key={i}>
          <span aria-hidden>{String(i + 1).padStart(2, '0')}</span>
          {step.map(n => {
            const card = cards.get(n.id)!;
            return <button type="button" key={n.id} data-node={n.id} data-state={card.state}
              aria-current={selected === n.id || undefined} onClick={() => onSelect?.(n.id)}>
              <Icon name={card.state === 'done' ? 'check' : KIND_ICON[n.kind]} size={15} />
              <span>{card.title}</span><small>{card.subtitle}</small>
            </button>;
          })}
        </li>)}
      </ol> : <LazyNodeGraph graph={graph} ariaLabel={tr('执行图')} height={height} fit={fit} embedded {...layout} entrance selected={selected ?? null} onSelect={onSelect} />}
    </div>
  );
}
