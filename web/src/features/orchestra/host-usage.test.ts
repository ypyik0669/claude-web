import { describe, expect, it } from 'vitest';
import type { HostCall, HostState, OrchRun } from '@shared';
import { afterFirstPerModel, anonymousStats, byProfile, callUsage, usageTitle } from './host-usage';

function turn(input: number, cacheRead: number, cacheUnknown = false, pin = 'private-key'): HostCall {
  return {
    id: 'private-id',
    at: 2147483601,
    nodeId: 'do not copy',
    pin,
    status: 'ok',
    durationMs: 12,
    usage: { input, output: 12, cacheRead, cacheWrite: 5, costUsd: 0, costUnknown: true, unknown: false, cacheUnknown },
  };
}
describe('per-graph accounting', () => {
  it('splits namesakes by configuration and includes live time, excluding time at a gate', () => {
    const left = turn(53, 42),
      right = turn(100, 0, false, 'second');
    const h = {
      profile: { pin: left.pin, model: 'x', name: 'A' },
      branches: [{ profile: { pin: 'second', model: 'x', name: 'B' } }],
      calls: [left, right, left],
      proof: { path: 'secret' },
      elapsedMs: 250,
      activeAt: 50,
      checks: [],
      tools: [{ profiledRows: 19 }],
    } as unknown as HostState;
    expect(byProfile(h).map((row) => [row.provider, row.u.percent, row.warm.percent])).toEqual([
      ['A', 42, 42],
      ['B', 0, null],
    ]);
    const run = { state: 'running', workflow: [] } as unknown as OrchRun;
    expect(anonymousStats(run, h, 200)).toMatchObject({ elapsedMs: 400, localReview: true, profiledRecords: 19 });
    run.state = 'waiting';
    expect(anonymousStats(run, h, 200).elapsedMs).toBe(250);
  });
  it('separates full inputs, read volume, writes, output, explicit misses and partial coverage', () => {
    const hit = turn(5, 980),
      miss = turn(5, 0),
      incomplete = turn(100, 0, true);
    expect(callUsage([hit, miss, incomplete])).toMatchObject({
      calls: 3,
      input: 1105,
      output: 36,
      read: 980,
      written: 10,
      percent: 98,
      known: 3,
      covered: 2,
      coveredInput: 1000,
    });
    expect(callUsage([miss]).percent).toBe(0);
    expect(callUsage([incomplete]).percent).toBeNull();
    expect(callUsage([{ ...miss, status: 'started', usage: undefined }])).toMatchObject({
      percent: null,
      known: 0,
      covered: 0,
    });
    expect(callUsage([turn(100, 5050)]).percent).toBeLessThan(98);
    const older = turn(80, 0);
    delete older.usage!.cacheUnknown;
    expect(callUsage([older]).percent).toBeNull();
  });
  it('matches the top-level token tooltip to the detailed cache coverage', () => {
    const miss = turn(10, 0);
    const hit = turn(2, 93);
    const missing = turn(75, 0, true);
    expect(usageTitle([])).toBe('未调用模型');
    expect(usageTitle([miss])).toBe('输入 15，输出 12，缓存读取 0，缓存写入 5');
    expect(usageTitle([missing])).toContain('未报告缓存');
    expect(usageTitle([hit, missing])).toContain('1/2 次有缓存数据');
    expect(usageTitle([hit, missing])).toContain('读取 93 / 输入 100 Token');
    expect(usageTitle([{ ...miss, status: 'started', usage: undefined }])).toBe('部分用量未知');
  });
  it('warms each profile separately and exports only numeric or boolean values even with synthetic sensitive fields', () => {
    const first = turn(90, 0),
      second = turn(0, 95),
      other = turn(90, 0, false, 'private-other');
    const calls = [first, other, second];
    expect(afterFirstPerModel(calls)).toEqual([second]);
    const h = {
      calls,
      reference: 'private data',
      gate: 'private gate',
      tools: [{ target: 'private', shared: true, ok: true }],
      checks: [{ output: 'private error' }],
    } as unknown as HostState;
    const run = {
      input: 'private goal',
      cwd: 'private folder',
      workflow: [{ title: 'private title', id: 'do not copy', dependsOn: ['private id'] }],
    } as OrchRun;
    const result = anonymousStats(run, h);
    expect(result.afterFirst.percent).toBe(95);
    expect(result.steps[0].modelCalls.map((c) => c.profile)).toEqual([1, 2, 1]);
    expect(result.shared).toBe(1);
    expect(JSON.stringify(result)).not.toMatch(/private|do not copy|2147483601/);
    function check(v: unknown): void {
      if (v !== null && typeof v === 'object') Object.values(v).forEach(check);
      else expect(v === null || typeof v === 'number' || typeof v === 'boolean').toBe(true);
    }
    check(result);
  });
});
