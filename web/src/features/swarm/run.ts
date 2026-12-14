// A single projection for the task map and timeline. The background snapshot wins over a tool result
// (which may only mean the task was accepted). History without a result must never spin indefinitely.
import type { BgAgent, BgSession, BgTask } from '@shared';
import type { ToolUseBlock } from '@/model/conversation';
import { tr } from '@/i18n';
import { stepState, type StepState } from '../chat/step-view';

export type State = StepState | 'unknown' | 'launched';
export interface Activity {
  text: string;
  tool?: ToolUseBlock;
  name?: string;
}
export interface Branch {
  id: string;
  label: string;
  kind: string;
  state: State;
  color: number;
  source: ToolUseBlock;
  agent?: BgAgent;
  task?: BgTask;
  since?: number;
  until?: number;
  ms?: number;
  calls?: number;
  tokens?: number;
  activity: Activity[];
  outcome?: string;
}

const string = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
const stamp = (s?: string) => s ? number(Date.parse(s)) : undefined;
export const isDelegate = (name: string) => name === 'Agent' || name === 'Task' || name === 'Workflow';

export function branchTitle(t: ToolUseBlock) {
  return (string(t.input?.description) || string(t.input?.name) || string(t.input?.prompt)).split('\n')[0].slice(0, 160)
    || (t.name === 'Workflow' ? tr('工作流') : tr('子代理'));
}

const agentState: Record<BgAgent['state'], State> = {
  running: 'active', queued: 'pending', stopped: 'stopped', failed: 'failed', done: 'done',
};
const taskState: Record<BgTask['status'], State> = {
  running: 'active', completed: 'done', stopped: 'stopped', failed: 'failed',
};

// Display a compact preview only when the delegate itself returned a result. SDK launch
// acknowledgements, workflow-wide results and internal usage trailers don't belong on a branch.
export function firstLine(text: string) {
  if (/^\s*<(?:system-reminder|task-notification|usage|tool_use_error)\b/i.test(text)) return '';
  for (const part of text.slice(0, 1000).split('\n')) {
    const s = part.trim();
    if (!s || /^(?:agentId:|<|```)/i.test(s)) continue;
    const line = s.replace(/^#{1,6}\s+/, '').replace(/^\*\*(.+?)\*\*$/, '$1');
    return line.length > 155 ? line.slice(0, 154) + '…' : line;
  }
  return '';
}

function latest(t: ToolUseBlock, bg?: BgSession, task?: BgTask, agent?: BgAgent): Activity[] {
  const recent: Activity[] = [];
  if (task && bg) {
    for (let i = bg.events.length - 1; i >= 0 && recent.length < 4; i--) {
      const ev = bg.events[i];
      if (ev.taskId !== task.id || (agent && ev.agent !== agent.key) || ev.tone !== 'tool') continue;
      if (ev.text && !recent.some(r => r.text === ev.text)) recent.unshift({ text: ev.text });
    }
  }
  // Workflow children are not attributable to a particular branch without an agent key.
  if (!recent.length && (t.name !== 'Workflow' || !agent)) {
    for (let i = t.children.length - 1; i >= 0 && recent.length < 4; i--) {
      const item = t.children[i];
      if (item.kind !== 'assistant') continue;
      for (let j = item.blocks.length - 1; j >= 0 && recent.length < 4; j--) {
        const b = item.blocks[j];
        if (b?.type === 'tool_use') recent.unshift({ text: b.name, tool: b });
      }
    }
  }
  const summary = agent?.lastSummary || agent?.lastTool ||
    (!agent ? task?.summary || task?.lastTool || t.progress?.summary || t.progress?.lastTool : '');
  const name = agent?.lastTool || (!agent ? task?.lastTool || t.progress?.lastTool : undefined);
  if (summary && !recent.some(r => r.text === summary)) recent.push({ text: summary, name });
  else if (summary && recent.at(-1)?.text === summary) recent.at(-1)!.name = name;
  return recent.slice(-4);
}

export function branches(tools: readonly ToolUseBlock[], bg: BgSession | undefined, live: boolean,
  waiting: ReadonlySet<string>, starts: ReadonlyMap<string, number>): Branch[] {
  const rows: Branch[] = [];
  const byTool = new Map(bg?.tasks.filter(t => t.toolUseId).map(t => [t.toolUseId, t]));
  for (const source of tools) {
    const task = byTool.get(source.id);
    const info = source.result?.structured as Record<string, unknown> | undefined;
    const split = !!task?.agents.length && task.kind === 'workflow';
    const ack = info?.isAsync === true || info?.status === 'async_launched' || info?.status === 'async_started';
    for (const agent of task?.agents.length ? task.agents : [undefined]) {
      const call = stepState(source, waiting);
      let state: State = agent ? agentState[agent.state] : task ? taskState[task.status] : call;
      if (!split && task && (task.status === 'failed' || task.status === 'stopped')) state = taskState[task.status];
      if (task && task.status !== 'running' && (state === 'active' || state === 'pending')) state = task.status === 'completed' ? 'unknown' : taskState[task.status];
      if (call === 'waiting' && (state === 'active' || state === 'pending')) state = 'waiting';
      if (!task && !live && (state === 'active' || state === 'pending')) state = 'unknown';
      if (!task && state === 'done') {
        if (source.result?.isError) state = 'failed';
        else if (ack) state = 'launched';
        else if (!source.result) state = 'unknown';
      }
      const own = !ack && !split && state !== 'launched' ? source.result : undefined;
      const failure = agent?.error || (!split && (task?.reason || (own?.isError && own.content))) || '';
      const success = own && !own.isError && !task?.backgrounded ? own.content : '';
      const outcome = state === 'failed' || state === 'stopped' ? firstLine(failure)
        : state === 'done' ? firstLine(success || (!split && task?.summary) || '') : '';
      rows.push({
        id: agent ? JSON.stringify([source.id, task!.id, agent.key]) : source.id,
        label: agent?.label || task?.description || branchTitle(source),
        kind: agent?.phaseTitle || agent?.agentType || string(source.input?.subagent_type) || (source.name === 'Workflow' ? tr('工作流') : tr('子代理')),
        state, source, agent, task, color: agent?.color ?? rows.length + 1,
        since: agent?.startedAt ?? (split ? undefined : task?.startedAt ?? starts.get(source.id) ?? (!source.result ? source.startedAt : undefined)),
        until: agent?.endedAt ?? (split ? undefined : task?.endedAt ?? (!task ? stamp(own?.ts) : undefined)),
        ms: !task && own ? number(info?.totalDurationMs) : undefined,
        calls: agent?.toolCalls ?? (split ? undefined : task?.toolUses ?? (own ? number(info?.totalToolUseCount) : undefined)),
        tokens: agent?.tokens ?? (split ? undefined : task?.tokens ?? (own ? number(info?.totalTokens) : undefined)),
        activity: latest(source, bg, task, agent),
        outcome: outcome || undefined,
      });
    }
  }
  return rows;
}

export function duration(b: Branch, now: number) {
  if (b.ms != null) return b.ms;
  const end = b.until ?? (b.state === 'active' || b.state === 'waiting' ? now : undefined);
  if (b.since != null && end != null && end >= b.since) return end - b.since;
  if (b.state === 'active' && !b.agent && b.source.progress?.elapsed) return b.source.progress.elapsed * 1000;
  return undefined;
}

/** Show totals only when all branches reported the metric. Wall time is not the sum of parallel durations. */
export function rollup(rows: readonly Branch[], now: number) {
  const count = (state: State) => rows.filter(r => r.state === state).length;
  const sum = (key: 'calls' | 'tokens') => rows.length && rows.every(r => r[key] != null) ?
    rows.reduce((prev, r) => prev + r[key]!, 0) : undefined;
  const started = rows.map(r => r.since);
  const ended = rows.map(r => r.until ?? (r.state === 'active' || r.state === 'waiting' ? now : undefined));
  const ms = rows.length === 1 ? duration(rows[0], now) :
    rows.length && started.every(t => t != null) && ended.every(t => t != null)
      ? number(Math.max(...ended) - Math.min(...started)) : undefined;
  return { total: rows.length, active: count('active'), waiting: count('waiting'), queued: count('pending'),
    done: count('done'), failed: count('failed'), stopped: count('stopped'), launched: count('launched'),
    calls: sum('calls'), tokens: sum('tokens'), ms };
}
