import { describe, expect, it } from 'vitest';
import type { BgSession, OrchRunSummary, SessionSummary } from '@shared';
import { endedBeacons, indexSessions, liveBeacons, percentage, remember, type Signals } from './beacon';

const session = (sessionId: string, more: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId, title: 'chat', cwd: '/demo', lastModified: 5, ...more,
});
const run = (more: Partial<OrchRunSummary> = {}): OrchRunSummary => ({
  id: 'a', workflowId: 'wf', cwd: '/demo', name: 'tests', state: 'running',
  total: 5, done: 2, waiting: 0, startedAt: 200, ...more,
});
const bg = (status: 'running' | 'completed' | 'stopped' = 'running'): BgSession => ({
  sessionId: 'a', updatedAt: 500, tasks: ['x', 'y', 'z'].map(id => ({
    id, description: id, kind: 'agent', startedAt: 100, status,
    agents: [{ key: id, label: 'demo', beats: [], state: 'running', color: 1 }],
  })), events: [],
});
const data = (more: Partial<Signals> = {}): Signals => ({
  ...indexSessions([session('a')]), meta: {}, open: {}, runs: [], background: {}, ...more,
});

describe('task rail', () => {
  it('one ring per conversation, with permission priority and independent workflow ids', () => {
    const signals = data({ background: { a: bg() }, runs: [run()], open: {
      a: { state: 'running', pending: 0 }, b: { state: 'waiting', pending: 1 },
    } });
    const rows = liveBeacons(signals);
    expect(rows.map(r => [r.kind, r.id, r.state])).toEqual([
      ['session', 'b', 'waiting'], ['bg', 'a', 'running'], ['orch', 'a', 'running'],
    ]);
    expect(rows[1].taskIds).toHaveLength(3);
    expect(rows[1].progress).toBeUndefined();
    expect(rows[0].progress).toBeUndefined();
    expect(rows[2].progress).toEqual({ done: 2, total: 5 });
    signals.open.a.pending++;
    expect(liveBeacons(signals)[0].kind).toBe('session');
  });
  it('only uses the count of known workflow branches, not the shrinking pool of independent tasks', () => {
    const snapshot = bg();
    const task = snapshot.tasks[0];
    task.kind = 'workflow';
    task.agents = snapshot.tasks.flatMap(t => t.agents);
    task.agents[1].state = 'done';
    snapshot.tasks = [task];
    const [row] = liveBeacons(data({ background: { a: snapshot } }));
    expect(row.progress).toEqual({ done: 1, total: 3 });
  });
  it('keeps a live conversation visible even when its tab is closed, without scanning the transcript list per tick', () => {
    const past = Array.from({ length: 1000 }, (_, i) => session('past-' + i));
    const lookups = indexSessions([...past, session('remote', { live: 'waiting' })]);
    expect(lookups.sessions.size).toBe(1001);
    expect(lookups.liveIds).toEqual(['remote']);
    expect(liveBeacons(data(lookups)).map(r => r.id)).toEqual(['remote']);
    expect(liveBeacons(data({ ...lookups, background: { a: bg() } })).map(r => r.id)).toEqual(['remote', 'a']);
  });
  it('skips archived, offline and bot rows, honours live while just reading history', () => {
    const signals = data({
      ...indexSessions([
        session('live', { live: 'waiting', customTitle: 'renamed' }),
        session('arch', { live: 'running', archived: true }),
        session('peer', { live: 'running', peer: { id: 'other', name: 'Mac', offline: true } }),
        session('bot', { live: 'running' }),
      ]), meta: { bot: { botId: 'desk' } }, open: { live: { state: 'history', pending: 0 } },
    });
    expect(liveBeacons(signals).map(r => r.title)).toEqual(['renamed']);
  });
  it('never reports partial or lost work as a success, even on reconnect or rehydration', () => {
    const prev = liveBeacons(data({ background: { a: bg() }, runs: [run()] }));
    const next = data({ background: { a: bg('completed') }, runs: [run({ state: 'done' })] });
    expect(endedBeacons([], [], next)).toHaveLength(0);
    expect(endedBeacons(prev, [], data())).toHaveLength(0);
    expect(endedBeacons(prev, [], next).map(r => r.state)).toEqual(['done', 'done']);
    next.background.a.tasks[2].status = 'stopped';
    next.runs = [run({ state: 'failed' })];
    expect(endedBeacons(prev, [], next).map(r => r.state)).toEqual(['failed']);
  });
  it('requires a new successful result at an idle transition, and excludes continued work', () => {
    const prev = liveBeacons(data({ open: { a: { state: 'running', pending: 0, result: 'before' } } }));
    const idle = (result?: string) => data({ open: { a: { state: 'idle', pending: 0, result } } });
    expect(endedBeacons(prev, [], idle())).toHaveLength(0);
    expect(endedBeacons(prev, [], idle('before'))).toHaveLength(0);
    expect(endedBeacons(prev, [], idle('after'))).toHaveLength(1);
    expect(endedBeacons(prev, prev, idle('after'))).toHaveLength(0);
  });
  it('shows only real workflow fractions, preserving 0% and avoiding premature 100%', () => {
    const rows = liveBeacons(data({ runs:[run({ done:0 }),run({ done:900,total:901 }),run({ done:1.5 }),run({ done:5 })] }));
    expect(rows.map(r => percentage(r.progress))).toEqual([0,99,undefined,100]);
    expect(rows[0].since).toBe(200);
    expect(percentage(undefined)).toBeUndefined();
  });
  it('preserves the failure of one sibling when another finishes last', () => {
    const partial = bg();
    partial.tasks[0].status = 'failed';
    const before = liveBeacons(data({ background:{ a:bg() } }));
    const visible = liveBeacons(data({ background:{ a:partial } }));
    expect(visible[0].taskIds).toHaveLength(2);
    const seen = remember(before,visible);
    expect(seen[0].taskIds).toHaveLength(3);
    const after = bg('completed');
    after.tasks[0].status = 'failed';
    expect(endedBeacons(seen,[],data({ background:{ a:after } }))[0].state).toBe('failed');
  });
  it('reports a new error once, skips a historical error and handles a result preceding idle', () => {
    const start = liveBeacons(data({ open:{ a:{ state:'running',pending:0,failure:'old' } } }));
    const early = liveBeacons(data({ open:{ a:{ state:'running',pending:0,failure:'next' } } }));
    const end = (failure:string) => data({open:{a:{state:'idle',pending:0,failure}}});
    const prev = remember(start,early);
    expect(endedBeacons(prev,[],end('old'))).toHaveLength(0);
    expect(endedBeacons(prev,[],end('next'))[0].state).toBe('failed');
  });
});
