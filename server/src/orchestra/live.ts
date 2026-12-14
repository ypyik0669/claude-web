import type { HostState, HostStep, NodeRun, OrchRun, OrchRunSummary } from './types.js';

/** This module is shared with the browser. The index contains no patch, file,
 * tool or model output. A gate's random approval capability stays in detail. */
export function runSummary(r: OrchRun): OrchRunSummary {
  const nodes = Object.values(r.nodes),
    h = r.host;
  const gate =
    h?.gate && r.state === 'waiting'
      ? r.workflow.find((s) => s.kind === 'host' && s.role === 'gate' && r.nodes[s.id]?.state === 'waiting')
      : undefined;
  return {
    id: r.id,
    workflowId: r.workflowId,
    name: r.name,
    cwd: r.cwd,
    state: r.state,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    total: nodes.length,
    done: nodes.filter((n) => n.state === 'done').length,
    waiting: nodes.filter((n) => n.state === 'waiting').length,
    ...(h ? { revision: h.revision } : {}),
    ...(h?.paused ? { paused: true } : {}),
    ...(gate ? { attention: { id: gate.id, title: gate.title, at: r.nodes[gate.id].startedAt } } : {}),
  };
}

type Lane = 'calls' | 'events' | 'tools' | 'checks' | 'patches';
type Change<T> = { at: number; tail: T[] };
export interface HostDelta {
  from: number;
  steps: Change<HostStep>;
  nodes: Record<string, NodeRun>;
  state: Pick<OrchRun, 'state' | 'finishedAt' | 'error'>;
  values: Partial<Omit<HostState, Lane>>;
  unset: (keyof Omit<HostState, Lane>)[];
  lanes: { [K in Lane]?: Change<HostState[K][number]> };
}

export type HostUpdate = {
  kind: 'orchestra.host.update';
  summary: OrchRunSummary;
  delta?: HostDelta;
  removed?: boolean;
};

/** Recover on gaps, including reconnects, before incorporating a patch. Stable
 * entries retain their identity for memoized children. No nested path writes. */
export function mergeHostUpdate(previous: OrchRun | undefined, { summary, delta: d }: HostUpdate): OrchRun | undefined {
  if (
    !previous?.host ||
    previous.id !== summary.id ||
    !d ||
    previous.host.revision !== d.from ||
    summary.revision !== d.values.revision ||
    d.steps.at > previous.workflow.length
  )
    return;
  const host = { ...previous.host, ...d.values };
  for (const key of d.unset) delete host[key];
  for (const key of Object.keys(d.lanes) as Lane[]) {
    const part = d.lanes[key]!;
    if (part.at > host[key].length) return;
    Object.assign(host, { [key]: [...host[key].slice(0, part.at), ...part.tail] });
  }
  return {
    ...previous,
    state: d.state.state,
    finishedAt: d.state.finishedAt,
    error: d.state.error,
    workflow:
      d.steps.tail.length || d.steps.at !== previous.workflow.length
        ? [...previous.workflow.slice(0, d.steps.at), ...d.steps.tail]
        : previous.workflow,
    nodes: { ...previous.nodes, ...d.nodes },
    host,
  };
}
