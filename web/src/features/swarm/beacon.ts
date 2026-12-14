import type { BgSession, OrchRunSummary, RunnerState, SessionMeta, SessionSummary } from '@shared';
import { tr } from '@/i18n';

export interface Runner {
  state: RunnerState | 'history';
  pending: number;
  result?: string;
  failure?: string;
  since?: number;
}

export interface Beacon {
  key: string;
  id: string;
  title: string;
  kind: 'session' | 'bg' | 'orch';
  agent?: string;
  state: 'running' | 'waiting' | 'done' | 'failed';
  taskIds?: string[];
  result?: string;
  failure?: string;
  since?: number;
  detail?: string;
  progress?: { done: number; total: number };
}
// The history can be large. Build both lookups only when the session list changes,
// never in response to a streamed background update or a single workflow tick.
export function indexSessions(list: readonly SessionSummary[]) {
  const sessions = new Map<string, SessionSummary>();
  const liveIds: string[] = [];
  for (const s of list) {
    sessions.set(s.sessionId, s);
    if (s.live) liveIds.push(s.sessionId);
  }
  return { sessions, liveIds };
}

export interface Signals extends ReturnType<typeof indexSessions> {
  meta: Record<string, Pick<SessionMeta, 'botId'>>;
  open: Record<string, Runner>;
  background: Record<string, BgSession>;
  runs: readonly OrchRunSummary[];
}

function progress(done: number, total: number) {
  if (Number.isSafeInteger(total) && Number.isSafeInteger(done) && total > 0 && done >= 0 && done <= total) return { done, total };
}

/** Never round a work in progress up to a completed task. */
export function percentage(p: Beacon['progress']) {
  if (!p) return undefined;
  return p.done === p.total ? 100 : Math.min(99, Math.round(100 * p.done / p.total));
}

/** One ring per conversation, even if it has dispatched many tasks. A permission always wins over
 *  a background run. An open history reader has no runner of its own, so consult the live list. */
export function liveBeacons({ sessions, liveIds, meta, open, background, runs }: Signals): Beacon[] {
  const rows: Beacon[] = [];
  const ids = new Set([...Object.keys(open), ...Object.keys(background), ...liveIds]);
  for (const id of ids) {
    const s = sessions.get(id);
    if (s?.peer?.offline || s?.archived || meta[id]?.botId) continue;
    const o = open[id];
    const state = o && o.state !== 'history' ? o.state : s?.live;
    const wait = !!o?.pending || state === 'waiting';
    const tasks = background[id]?.tasks.filter(t => t.status === 'running') ?? [];
    if (!wait && state !== 'running' && state !== 'starting' && !tasks.length) continue;
    // The number of standalone tasks still running is not a stable denominator.
    const agents = tasks.length === 1 && tasks[0].kind === 'workflow' ? tasks[0].agents : [];
    const showBg = !wait && tasks.length > 0;
    const active = agents.find(a => a.state === 'running');
    const latest = tasks.length > 1 && background[id].events.slice().reverse().find(e =>
      e.tone === 'tool' && tasks.some(t => t.id === e.taskId));
    const detail = active?.lastSummary || active?.label || (latest && latest.text) ||
      tasks[0]?.agents.find(a => a.state === 'running')?.lastSummary || tasks[0]?.description;
    rows.push({
      key: 's:' + id, id, kind: showBg ? 'bg' : 'session', state: wait ? 'waiting' : 'running',
      agent: s?.agent, title: s?.customTitle || s?.title || tasks[0]?.description || tr('新对话'),
      taskIds: showBg ? tasks.map(t => t.id) : undefined, result: o?.result, failure:o?.failure,
      detail: showBg ? detail : undefined,
      since: showBg ? Math.min(...tasks.map(t => t.startedAt)) : o?.since,
      // Never display an invented percentage for work of unknown length.
      progress: showBg && agents.length > 1 ? progress(agents.filter(a => a.state === 'done').length, agents.length) : undefined,
    });
  }
  for (const r of runs) {
    if (r.state !== 'running' && r.state !== 'waiting') continue;
    rows.push({ key: 'o:' + r.id, id: r.id, title: r.name || tr('编排'), kind: 'orch',
      since:r.startedAt, state: r.waiting ? 'waiting' : r.state, progress: progress(r.done, r.total) });
  }
  return rows.sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting'));
}

// A result can arrive before idle. Keep the original result id until the transition,
// and remember earlier siblings so one final success doesn't hide an earlier failure.
export function remember(prev: readonly Beacon[], live: readonly Beacon[]): Beacon[] {
  const seen = new Map(prev.map(r => [r.key, r]));
  return live.map(r => {
    const old = seen.get(r.key);
    if (!old) return r;
    return { ...r, result:old.result, failure:old.failure, taskIds:r.kind === 'bg' && old.taskIds ?
      [...new Set([...old.taskIds, ...r.taskIds ?? []])] : r.taskIds };
  });
}

function outcome(r:Beacon, signals:Signals): 'done' | 'failed' | undefined {
  if (r.kind === 'orch') {
    const state = signals.runs.find(x => x.id === r.id)?.state;
    return state === 'done' || state === 'failed' ? state : undefined;
  }
  const s = signals.sessions.get(r.id);
  if (s?.archived || s?.peer?.offline || signals.meta[r.id]?.botId) return;
  if (r.kind === 'bg') {
    const tasks = signals.background[r.id]?.tasks;
    if (!r.taskIds?.length || !tasks) return;
    const final = r.taskIds.map(id => tasks.find(t => t.id === id)?.status);
    if (final.includes('failed')) return 'failed';
    if (final.every(st => st === 'completed')) return 'done';
    return;
  }
  const o = signals.open[r.id];
  if (o?.state === 'error' || (o?.state === 'idle' && o.failure && o.failure !== r.failure)) return 'failed';
  if (o?.state === 'idle' && o.result && o.result !== r.result) return 'done';
}

/** Only report a transition we witnessed. Loading history, a dropped connection, cancellation,
 *  or a disappeared runner is never by itself proof that a task finished. */
export function endedBeacons(prev: readonly Beacon[], next: readonly Beacon[], signals: Signals): Beacon[] {
  const active = new Set(next.map(r => r.key));
  const ended: Beacon[] = [];
  for (const row of prev) {
    if (active.has(row.key)) continue;
    const state = outcome(row, signals);
    if (state) ended.push({ ...row, state, detail:undefined, progress:undefined, since:undefined });
  }
  return ended;
}
