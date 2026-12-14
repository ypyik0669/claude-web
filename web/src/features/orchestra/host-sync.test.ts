import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { runSummary, type OrchRun, type ServerEvent } from '@shared';
import { installOrchestra, useOrch, watchRun } from './state';

const bus = vi.hoisted(() => ({
  request: vi.fn(),
  on: vi.fn(),
  toast: vi.fn(),
}));
vi.mock('@/ws/client', () => ({ ws: bus }));
vi.mock('@/desktop', () => ({ desktop: null }));
vi.mock('@/store', () => ({ useStore: { getState: () => ({ toast: bus.toast }) } }));
vi.mock('@/features/automation/state', () => ({ openAutomation: vi.fn() }));
vi.mock('@/features/workbench/right-panel', () => ({ showPanel: vi.fn() }));
vi.mock('@/ui/dialog', () => ({ dlg: {} }));
vi.mock('@/i18n', () => ({ tr: (s: string) => s }));

const deliver = (event: ServerEvent) => bus.on.mock.calls[0][0](event);
const snapshot = (revision: number, waiting = false) =>
  ({
    id: 'job',
    state: waiting ? 'waiting' : 'running',
    input: 'task',
    name: 'task',
    workflow: [{ kind: 'host', role: 'gate', id: 'approval', title: 'review', dependsOn: [] }],
    nodes: { approval: { state: waiting ? 'waiting' : 'pending', sessionIds: [] } },
    host: { revision, ...(waiting ? { gate: 'only-in-detail' } : {}) },
  }) as unknown as OrchRun;
const update = (revision: number, waiting = false) =>
  deliver({ kind: 'orchestra.host.update', summary: runSummary(snapshot(revision, waiting)) });
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeAll(async () => {
  vi.stubGlobal('window', {});
  bus.request.mockResolvedValue([]);
  installOrchestra();
  await flush();
});

it('keeps newer broadcasts and removals across delayed lists and off-screen snapshots', async () => {
  const lists: ((v: unknown[]) => void)[] = [];
  let detail!: (r: OrchRun) => void;
  bus.request.mockImplementation(({ kind }) => {
    if (kind === 'orchestra.runs.list') return new Promise((resolve) => lists.push(resolve));
    if (kind === 'orchestra.run.get')
      return new Promise<OrchRun>((resolve) => {
        detail = resolve;
      });
    return Promise.resolve([]);
  });
  update(8);
  const { loadAll, loadRun } = useOrch.getState();
  const prior = loadAll(),
    missing = loadRun('job');
  deliver({ kind: 'orchestra.host.update', summary: runSummary(snapshot(9)), removed: true });
  deliver({ kind: 'orchestra.host.update', summary: runSummary({ ...snapshot(1), id: 'new' }) });
  lists[0]([runSummary(snapshot(8))]);
  detail(snapshot(8));
  await Promise.all([prior, missing]);
  expect(useOrch.getState().runs.map((r) => r.id)).toEqual(['new']);
  expect(useOrch.getState().full.job).toBeUndefined();
  const first = loadAll(),
    last = loadAll();
  lists[2]([]);
  await last;
  lists[1]([runSummary(snapshot(8))]);
  await first;
  expect(useOrch.getState().runs).toEqual([]);
});
afterAll(() => vi.unstubAllGlobals());

it('coalesces gaps across panels, recovers on reconnect and discards stale snapshots on close', async () => {
  let current = snapshot(1);
  const replies: ((run: OrchRun) => void)[] = [];
  const gets: (boolean | undefined)[] = [];
  bus.request.mockImplementation(async ({ kind, watch }) => {
    if (kind === 'orchestra.run.get') {
      gets.push(watch);
      if (watch === false) return null;
      return new Promise<OrchRun>((resolve) => replies.push(resolve));
    }
    return kind === 'orchestra.runs.list' ? [runSummary(current)] : [];
  });
  const page = watchRun('job'),
    dock = watchRun('job');
  update(2);
  update(3);
  update(4);
  expect(gets).toEqual([true]);
  replies[0](snapshot(1));
  await flush();
  expect(gets).toEqual([true, true]);
  replies[1](snapshot(2));
  await flush();
  expect(gets).toHaveLength(2);
  current = snapshot(5);
  deliver({ kind: 'hello' } as ServerEvent);
  await flush();
  replies[2](current);
  await flush();
  expect(useOrch.getState().full.job.host?.revision).toBe(5);
  page();
  page();
  expect(gets).toHaveLength(3);
  update(6, true);
  update(6, true);
  expect(bus.toast).toHaveBeenCalledTimes(1);
  dock();
  expect(gets).toEqual([true, true, true, true, false]);
  replies[3](snapshot(6, true));
  await flush();
  expect(useOrch.getState().full.job).toBeUndefined();
  expect(useOrch.getState().runs[0].attention?.id).toBe('approval');
  const reopen = watchRun('job');
  deliver({ kind: 'orchestra.host.update', summary: runSummary(snapshot(7)), removed: true });
  replies[4](snapshot(6, true));
  await flush();
  expect(useOrch.getState().full.job).toBeUndefined();
  expect(useOrch.getState().runs).toEqual([]);
  reopen();
});
