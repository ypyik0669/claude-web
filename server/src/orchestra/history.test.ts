import { it, beforeEach, afterEach, expect, vi } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { OrchestraService, type OrchDeps } from './service.js';
import { handleOrchestra } from './handlers.js';
import { blankUsage } from '../harness/common.js';
import type { OrchRun } from './types.js';

const id = (i: number) => i.toString(16).padStart(24, '0');
let dir: string;
const make = () =>
  new OrchestraService({
    dir,
    open: () => {
      throw Error('No CLI');
    },
    maxParallel: () => 2,
  } as unknown as OrchDeps);
const name = (i: number) => path.join(dir, id(i) + '.json');
const cache = () => path.join(dir, '.host-history-v1');
const data = (i: number): OrchRun => ({
  id: id(i),
  name: 'Task ' + i,
  workflowId: 'host',
  state: 'done',
  startedAt: i,
  finishedAt: i + 1,
  cwd: dir,
  input: 'Private task ' + i,
  workflow: [{ id: 'n1', kind: 'host', role: 'deliver', dependsOn: [], title: 'Done' }],
  nodes: { n1: { state: 'done', sessionIds: [], output: 'Private result ' + i } },
  host: {
    version: 1,
    revision: i + 10,
    mode: 'inspect',
    rootId: 'x',
    profile: {
      providerId: 'local',
      origin: 'http://localhost:17142',
      pin: 'pin',
      model: 'test',
      protocol: 'chat',
      name: 'Test',
    },
    answer: 'Private result ' + i,
    tools: [],
    checks: [],
    patches: [],
    events: [],
    calls: [],
    repairs: 0,
    elapsedMs: 2,
    usage: blankUsage(),
    limits: { tokenLimit: 0, maxCalls: 8, maxRepairs: 0, minutes: 1 },
  },
});
const seed = async (i: number, r = data(i)) => fs.writeFile(name(i), JSON.stringify(r));
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-history-'));
  await Promise.all(Array.from({ length: 18 }, (_, i) => seed(i)));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 6 });
});

it('restores unchanged history from summaries, reads one detail once and removes it from both layers', async () => {
  let o = make();
  await o.init();
  const rows = o.list();
  expect(rows).toHaveLength(18);
  expect(rows[0].id).toBe(id(17));
  const index = await fs.readFile(cache(), 'utf8');
  expect(index).not.toMatch(/Private|localhost|usage|patches|pin/);
  if (process.platform !== 'win32') expect((await fs.stat(cache())).mode & 0o077).toBe(0);
  await o.shutdown();
  const reader = vi.spyOn(fs, 'readFile');
  o = make();
  await o.init();
  expect(o.list()).toEqual(rows);
  const fullReads = () => reader.mock.calls.filter(([f]) => String(f).endsWith('.json')).length;
  expect(fullReads()).toBe(0);
  const fetch = () => handleOrchestra(o, { kind: 'orchestra.run.get', runId: id(3) });
  expect(await Promise.all([fetch(), fetch(), fetch()])).toEqual([data(3), data(3), data(3)]);
  expect(fullReads()).toBe(1);
  expect(await o.cancel(id(7))).toEqual(data(7));
  await o.remove(id(5), true);
  expect(o.list()).toHaveLength(17);
  expect(await fs.readFile(cache(), 'utf8')).not.toContain(id(5));
  expect(() => o.snapshot(id(5))).toThrow();
  await o.shutdown();
  o = make();
  await o.init();
  expect(o.list().map((r) => r.id)).not.toContain(id(5));
  await o.shutdown();
});

it('revalidates file identities before trusting a summary and treats interrupted work as live recovery', async () => {
  let o = make();
  await o.init();
  await o.shutdown();
  await fs.rm(name(0));
  const run = data(1);
  run.state = 'running';
  run.nodes.n1.state = 'running';
  delete run.finishedAt;
  delete run.host!.answer;
  await seed(1, run);
  await seed(2, { ...data(2), name: 'renamed by restore' });
  await fs.writeFile(name(3), '{');
  o = make();
  await o.init();
  expect(o.list()).toHaveLength(16);
  expect(o.get(id(1)).host?.paused).toBe(true);
  expect(o.get(id(1)).state).toBe('waiting');
  expect(o.list().find((row) => row.id === id(2))?.name).toBe('renamed by restore');
  await fs.writeFile(name(13), '{}');
  await expect(o.snapshot(id(13))).rejects.toThrow();
  expect(() => o.snapshot('../' + id(3))).toThrow();
  await o.shutdown();
});

it('ignores malformed or missing indexes and never hydrates a foreign id', async () => {
  await fs.writeFile(cache(), '[{"summary":{"id":"../bogus"}}]');
  let o = make();
  await o.init();
  await o.shutdown();
  await fs.writeFile(cache(), '{');
  o = make();
  await o.init();
  expect(o.list()).toHaveLength(18);
  await o.shutdown();
  o = make();
  await o.init();
  await seed(12, data(9));
  await expect(o.snapshot(id(12))).rejects.toThrow();
  await o.shutdown();
});

it('does not evict a worktree, an unsent decision or a running graph', async () => {
  const waiting = data(8);
  waiting.state = 'waiting';
  waiting.host!.gate = 'secret-approval';
  waiting.nodes.n1.state = 'waiting';
  await seed(8, waiting);
  await seed(1, { ...data(1), baseBranch: 'main' });
  const o = make();
  await o.init();
  expect(o.get(id(1)).baseBranch).toBe('main');
  expect(o.get(id(8)).host?.gate).toBe('secret-approval');
  const index = await fs.readFile(cache(), 'utf8');
  expect(index).not.toContain('secret-approval');
  expect(index).not.toContain(id(1));
  expect(index).not.toContain(id(8));
  await o.shutdown();
});
