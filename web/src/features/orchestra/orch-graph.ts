import { fmtMs } from '@/util';
import type { IconName } from '@/ui/icons';
import type { NodeRun, OrchRuntimeNode } from '@shared';
import { own, type NgEdge, type NgNode, type NodeGraphData, type NodeState } from '@/ui/node-graph/schema';
import { agentLabel } from './labels';
import { tr } from '@/i18n';
// spec 2026-10-24 D3: the orchestra's run view and editor preview as a node graph. Pure (unit tested).

export const KIND_ICON: Record<OrchRuntimeNode['kind'], IconName> = { task: 'agent', compare: 'compare', approval: 'approval', host:'workflow' };

export function sub(n: OrchRuntimeNode): string {
  if (n.kind === 'task') return `${agentLabel(n.agent)}${n.workspace === 'worktree' ? tr(' · 独立副本') : ''}${n.untilDone ? tr(' · 直到完成') : ''}`;
  if (n.kind === 'compare') return `${n.agents.map(agentLabel).join(' / ')}${n.judge ? tr(' · 裁判') : ''}`;
  if (n.kind==='host' && n.role!=='gate') return tr('待执行');
  return tr('人工审批');
}

export const STATE_L: Record<NodeRun['state'], string> = { pending: tr('待执行'), running: tr('运行中'), waiting: tr('等你'), done: tr('完成'), failed: tr('失败'), skipped: tr('跳过'), cancelled: tr('已取消') };

const ORCH_CARD_W = 170;
/** review D5: the panel's width fits the graph down to 50 % (then it pans), 160–420 px tall, room for the zoom buttons */
export const ORCH_FIT = { min: 0.5, max: 1, pad: 10, top: 16, bottom: 44, lo: 160, hi: 420 };
// Spend the fit margin only once. In a 422px dock three 110px cards and two
// 35px gaps fit at 1:1. Keep the centre line of a fan-in on the next node.
export function orchestraLayout(width: number, columns: number) {
  const count = Math.max(columns, 1);
  const gapX = Math.min(68, Math.max(32, Math.floor(width * .085)));
  const slot = Math.floor((width - 2 * ORCH_FIT.pad - gapX * (count - 1)) / count);
  return { cardW: Math.min(ORCH_CARD_W, Math.max(100, slot)), gapX, gapY: 12, pad: 0 };
}

export function nodeAccent(n: OrchRuntimeNode, index: number) {
  if (n.kind==='host' && n.role==='probe') return `var(--agent-${index%6+1})`;
  if (n.kind==='host' && n.role==='review') return 'var(--agent-5)';
  if (n.kind === 'approval' || (n.kind==='host' && n.role==='gate')) return 'var(--warn)';
  if (n.kind === 'compare') return 'var(--info)';
  return n.dependsOn?.length ? 'var(--accent-text)' : `var(--agent-${index % 6 + 1})`;
}

const RUN: Record<NodeRun['state'], NodeState> = { pending: 'idle', running: 'running', waiting: 'waiting', done: 'done', failed: 'failed', skipped: 'stopped', cancelled: 'stopped' };

/** Cards = nodes (state from the run, when there is one); edges = dependsOn — into a running step strong, into a failed one red (no dot). */
export function orchestraGraph(nodes: OrchRuntimeNode[], runs: Record<string, NodeRun> | undefined, now: number): NodeGraphData {
  const ids = new Set(nodes.map((n) => n.id));
  const out: NgNode[] = nodes.map((n, i) => {
    const r = runs ? own(runs, n.id) : undefined;
    const secs = r?.startedAt == null ? 0 : Math.max(0, (r.finishedAt ?? now) - r.startedAt);
    const subtitle = r?.queued && r.state==='running' ? tr('排队中') : r && r.state !== 'pending' ? `${STATE_L[r.state]}${secs && (r.state === 'running' || r.finishedAt) ? ` · ${fmtMs(secs)}` : ''}` : sub(n);
    // tip: the whole title on hover — a long one is cut on the card (review D5: the old card had it)
    return { id: n.id, accent: nodeAccent(n, i), title: n.title || n.id, tip: n.title || n.id, subtitle, icon: r?.state === 'done' ? 'check' : r?.state === 'failed' ? 'close' : KIND_ICON[n.kind], state: r ? RUN[r.state] : undefined, rows: [] };
  });
  const edges: NgEdge[] = [];
  for (const n of nodes) for (const dep of new Set(n.dependsOn ?? [])) {
    if (!ids.has(dep)) continue;
    const st = runs ? own(runs, n.id)?.state : undefined;
    edges.push({ id: `${dep}>${n.id}`, from: dep, to: n.id, style: st === 'running' ? 'strong' : st === 'failed' ? 'error' : 'normal', pulse: st === 'failed' ? false : undefined });
  }
  return { nodes: out, edges };
}
