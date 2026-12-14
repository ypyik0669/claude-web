import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HostRole, OrchRun } from '@shared';
import { Icon, type IconName } from '@/ui/icons';
import { tr } from '@/i18n';
import { STATE_L } from './orch-graph';
import { route } from './host-layout';

const marks: Record<HostRole, IconName> = {
  plan: 'plan',
  probe: 'search',
  produce: 'edit',
  gate: 'approval',
  apply: 'write',
  check: 'terminal',
  repair: 'undo',
  review: 'eye',
  deliver: 'checkCircle',
};

export function HostMap({
  run,
  selected,
  onSelect,
}: {
  run: OrchRun;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const [width, measure] = useState(0);
  useLayoutEffect(() => {
    const el = parent.current!;
    measure(el.clientWidth);
    const observer = new ResizeObserver(() => measure(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const graph = useMemo(() => route(run.workflow, Math.max(100, width)), [run.workflow, width]);
  return (
    <div className="host-map" role="group" aria-label={tr('执行图')} ref={parent} style={{ height: graph.height }}>
      <svg width="100%" height={graph.height} aria-hidden>
        {graph.edges.map((e) => (
          <g key={e.from + '-' + e.to} data-lit={selected === e.from || selected === e.to || undefined}>
            <path d={e.d} stroke="currentColor" strokeWidth="1.6" fill="none" />
            <path
              transform={'translate(' + e.x + ' ' + e.y + ') rotate(' + e.angle + ')'}
              d="M0 0L-6 -3V3Z"
              fill="currentColor"
            />
          </g>
        ))}
      </svg>
      {run.workflow.map((step, i) => {
        const box = graph.positions.get(step.id)!;
        const state = run.nodes[step.id];
        return (
          <button
            key={step.id}
            type="button"
            style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
            aria-current={step.id === selected ? 'step' : undefined}
            data-state={state.state}
            title={step.title}
            onClick={() => onSelect(step.id)}
          >
            <Icon name={step.kind === 'host' ? marks[step.role] : 'workflow'} size={15} />
            <span>{step.title}</span>
            <small>
              {String(i + 1).padStart(2, '0')} · {state.queued ? tr('排队中') : STATE_L[state.state]}
            </small>
          </button>
        );
      })}
    </div>
  );
}
