import { tr } from '../i18n/index.js';
import { schedule, transition, type HostEvent } from './kernel.js';
import { HostFault } from './common.js';
import type { HostRecord, HostRole, HostStep } from './types.js';
import type { HostRun, LoopResult } from './loop.js';
import { failureKey } from './check.js';

export function log(run: HostRun, kind: HostRecord['kind'], message: string, nodeId?: string) {
  const events = run.host.events;
  events.push({ seq: (events.at(-1)?.seq ?? 0) + 1, at: Date.now(), kind, message, nodeId });
  if (events.length > 400) events.splice(0, events.length - 400);
}

function title(role: HostRole, h: HostRun['host']) {
  switch (role) {
    case 'plan':
      return tr('拆解目标');
    case 'probe':
      return tr('补充调查');
    case 'produce':
      return h.mode === 'inspect' ? tr('整理结论') : tr('提出修改');
    case 'gate':
      return tr('确认修改与验证');
    case 'apply':
      return tr('写入已确认的修改');
    case 'check':
      return tr('运行验证');
    case 'review':
      return tr('独立复核');
    case 'repair':
      return tr('修正方案');
    case 'deliver':
      return tr('交付结果');
  }
}

export function append(run: HostRun, role: HostRole, dependsOn: string[], instruction?: string, name?: string) {
  const id = 'n' + (run.workflow.length + 1);
  if (run.workflow.length >= 64 || run.nodes[id]) throw new HostFault(tr('任务图已达到节点上限'));
  run.workflow.push({ kind: 'host', id, role, dependsOn, title: name ?? title(role, run.host), instruction });
  run.nodes[id] = { state: 'pending', sessionIds: [] };
  return id;
}

export function dispatch(run: HostRun, parallel: number) {
  return schedule(
    run.workflow.map((n) => ({
      id: n.id,
      dependsOn: n.dependsOn,
      state: run.nodes[n.id].state,
      access: n.role === 'gate' ? 'manual' : n.role === 'apply' || n.role === 'check' ? 'exclusive' : 'normal',
    })),
    parallel,
    run.workflow,
  );
}

/** The graph is append-only. Every repair or new investigation is visible;
 * its predecessors stay immutable even when the original verification failed. */
export function advance(
  run: HostRun,
  step: HostStep,
  result: LoopResult | { event: 'applied' | 'passed' | 'failed' | 'revise'; text: string },
) {
  const h = run.host;
  let event: HostEvent;
  const { text } = result;
  if (result.event === 'finding') {
    // Only the last completed member of this frontier may create the join.
    const probes = run.workflow.filter((s) => s.role === 'probe');
    if (!probes.every((s) => s.id === step.id || run.nodes[s.id].state === 'done')) return;
    event = 'joined';
  } else event = result.event;
  let repeated = false;
  if (result.event === 'proposed') {
    const current = result.patch;
    repeated = h.patches.some((p) => JSON.stringify(p.changes) === JSON.stringify(current.changes));
    if (repeated) throw new HostFault(tr('模型重复提出同一份修改，已停止'));
    h.patches.push(current);
    h.draft = text;
  }
  if (event === 'answered') h.draft = text;
  if (event === 'accepted' || event === 'rejected') {
    if (event === 'rejected') repeated = h.verdict === text;
    h.verdict = text;
  }
  if (event === 'failed' && h.checks.length >= 2) {
    const last = h.checks.at(-1)!;
    repeated = h.checks.slice(0, -1).some((c) => !c.ok && failureKey(c) === failureKey(last));
  }
  const next = transition(event, h.mode === 'edit', h.repairs, h.limits.maxRepairs, repeated);
  if (next === 'review' && result.event === 'clarified') {
    h.draft = result.text;
    append(run, 'review', [step.id]);
    run.workflow.at(-1)!.citation = result.citation;
    log(run, 'result', tr('已核对引用的源代码行，交由复核模型复查，未写入文件'), step.id);
    return;
  }
  if (next === 'expand' && result.event === 'planned') {
    const ids: string[] = [];
    for (const task of result.plan) {
      const deps = task.after.length ? task.after.map((i) => ids[i - 1]) : [step.id];
      const source = result.sources?.[ids.length];
      ids.push(append(run, 'probe', deps, source ? undefined : (task.task ?? task.title), task.title));
      if (source) run.workflow.at(-1)!.source = source;
      if (h.branches) run.workflow.at(-1)!.branch = ids.length;
    }
    dispatch(run, 1);
    return;
  }
  if (next === 'produce') {
    const last = run.workflow.map((s) => s.role).lastIndexOf('review');
    append(
      run,
      next,
      run.workflow
        .slice(last + 1)
        .filter((s) => s.role === 'probe')
        .map((s) => s.id),
    );
    return;
  }
  if (next === 'investigate' || next === 'repair') {
    h.repairs++;
    log(run, 'retry', tr('第 {n} 次修正', { n: h.repairs }), step.id);
    append(run, next === 'investigate' ? 'probe' : 'repair', [step.id], text);
    return;
  }
  if (next === 'stop' || next === 'expand') {
    throw new HostFault(repeated ? tr('同一问题再次出现，已停止重试') : tr('验收未通过，已用完允许的修正次数'));
  }
  append(run, next, [step.id]);
}

/** Deliver only after checking the history, not just the final model reply. */
export function assertDeliverable(run: HostRun, version: string) {
  const h = run.host,
    last = h.checks.at(-1),
    p = h.patches.at(-1);
  const reviewer = run.workflow.at(-2);
  if (
    h.profile.protocol === 'proof' &&
    (!h.proof || h.calls.length || h.mode !== 'inspect' || h.proof.nodeId !== reviewer?.id)
  ) {
    throw new HostFault(tr('缺少当前文件版本的验收记录，无法交付'));
  }
  if (
    !h.draft ||
    !reviewer ||
    reviewer.role !== 'review' ||
    run.nodes[reviewer.id]?.state !== 'done' ||
    !h.verdict ||
    (h.mode === 'edit' &&
      (!p?.appliedAt ||
        !last?.ok ||
        last.version !== version ||
        last.id !== h.check ||
        last.startedAt < p.appliedAt ||
        p.choice !== 'approve'))
  ) {
    throw new HostFault(tr('缺少当前文件版本的验收记录，无法交付'));
  }
  return h.draft;
}
