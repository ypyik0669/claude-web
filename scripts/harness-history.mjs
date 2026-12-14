// node --expose-gc scripts/harness-history.mjs [--baseline /path/to/prior/tree]
// Isolate retained JS heap from V8's allocator (not peak RSS). Only local
// fixture records. No client is connected and no model or session may run.
import { strict as assert } from 'node:assert';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { setImmediate as next } from 'node:timers/promises';

const { values: opt } = parseArgs({
  options: {
    baseline: { type: 'string' },
    source: { type: 'boolean' },
    compatibility: { type: 'boolean' },
    rounds: { type: 'string', default: '7' },
    count: { type: 'string', default: '400' },
    out: { type: 'string' },
  },
});
assert(global.gc, 'Run node with --expose-gc');
const rounds = Number(opt.rounds),
  count = Number(opt.count);
assert(Number.isInteger(rounds) && rounds >= 3 && rounds <= 25);
assert(Number.isInteger(count) && count >= 20 && count <= 1200);
const dir = await mkdtemp(join(tmpdir(), 'cw-history-'));
const id = (n) => n.toString(16).padStart(24, '0');
const load = async (base) =>
  (
    await import(
      pathToFileURL(
        resolve(base, 'server', opt.source ? 'src' : 'dist', 'orchestra', 'service.' + (opt.source ? 'ts' : 'js')),
      ).href
    )
  ).OrchestraService;
const fmt = (n) => Math.round(n * 1000) / 1000;
const median = (rows) => [...rows].sort((a, b) => a - b)[Math.ceil(rows.length / 2) - 1];
const report = {
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  date: new Date().toISOString(),
  compatibility: !!opt.compatibility,
  count,
  rounds,
  recordBytes: 0,
  results: {},
};
function fixture(i) {
  const nodes = {},
    workflow = [];
  for (let k = 1; k <= 18; k++) {
    const step = 'n' + k;
    workflow.push({
      kind: 'host',
      id: step,
      role: k === 1 ? 'plan' : k === 18 ? 'deliver' : 'probe',
      dependsOn: k === 1 ? [] : ['n' + (k - 1)],
      title: 'Step ' + k,
    });
    nodes[step] = {
      state: 'done',
      sessionIds: [],
      output: k === 18 ? 'Handoff ' + i : 'File receipt ' + i + ' ' + k + ' ' + 'line with details '.repeat(95),
    };
  }
  return {
    id: id(i),
    workflowId: 'host',
    name: 'Run ' + i,
    cwd: dir,
    state: 'done',
    startedAt: i,
    finishedAt: i + 5,
    input: 'A synthetic handoff',
    workflow,
    nodes,
    host: {
      version: 1,
      mode: 'inspect',
      rootId: 'fixture',
      revision: 21,
      limits: { maxCalls: 34, minutes: 4, maxRepairs: 1, tokenLimit: 0 },
      profile: {
        pin: 'test',
        model: 'test',
        name: 'Test',
        protocol: 'chat',
        providerId: 'test',
        origin: 'https://example.test',
      },
      tools: [],
      patches: [],
      checks: [],
      calls: [],
      repairs: 0,
      elapsedMs: 5,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, unknown: false, costUsd: 0, costUnknown: true },
      events: Array.from({ length: 37 }, (_, k) => ({
        seq: k + 1,
        at: k,
        kind: 'result',
        message: 'Completed independent step ' + k,
      })),
      answer: 'Handoff ' + i,
    },
  };
}
async function collect() {
  await next();
  global.gc();
  await next();
  global.gc();
  return process.memoryUsage().heapUsed;
}
const measure = async (Service) => {
  const before = await collect();
  const cpu = process.cpuUsage(),
    t = performance.now();
  const o = new Service({
    dir,
    maxParallel: () => 2,
    open() {
      throw Error('CLI launch');
    },
  });
  await o.init();
  const rows = o.list();
  const ms = performance.now() - t,
    used = process.cpuUsage(cpu);
  assert.equal(rows.length, count);
  assert(rows.every((r, i) => r.id === id(count - 1 - i) && r.state === 'done' && r.done === 18 && r.total === 18));
  assert(!JSON.stringify(rows).includes('File receipt'));
  const held = await collect();
  const lookup = performance.now();
  for (const i of [0, 19, Math.floor(count / 2), count - 1]) {
    const run = await o.snapshot(id(i));
    assert.deepEqual(run, fixture(i));
  }
  const four = performance.now() - lookup;
  await o.shutdown();
  return {
    listMs: fmt(ms),
    cpuMs: fmt((used.user + used.system) / 1000),
    retainedHeapMiB: fmt((held - before) / 1048576),
    fourDetailsMs: fmt(four),
  };
};

try {
  const tests = [...(opt.baseline ? [['before', await load(opt.baseline)]] : []), ['current', await load('.')]];
  for (let i = 0; i < count; i++) {
    const body = JSON.stringify(fixture(i));
    await writeFile(join(dir, id(i) + '.json'), body);
    report.recordBytes += Buffer.byteLength(body);
  }
  for (const [key, svc] of tests) report.results[key] = { initial: await measure(svc), runs: [] };
  for (let i = 0; i < rounds; i++)
    for (const [key, svc] of i % 2 ? [...tests].reverse() : tests) {
      report.results[key].runs.push(await measure(svc));
    }
  for (const [k, r] of Object.entries(report.results)) {
    r.median = Object.fromEntries(Object.keys(r.runs[0]).map((n) => [n, median(r.runs.map((x) => x[n]))]));
    console.log(k, JSON.stringify(r.median));
  }
  if (opt.out) await writeFile(opt.out, JSON.stringify(report, null, 2) + '\n');
  assert.equal(await readFile(join(dir, id(0) + '.json'), 'utf8'), JSON.stringify(fixture(0)));
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 6 });
}
