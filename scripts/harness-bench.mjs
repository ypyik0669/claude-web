// npm run build -w server && node scripts/harness-bench.mjs [--out report.json]
// --baseline must be a trusted checkout with a compiled harness. Numbers are
// compared within one OS, runtime and filesystem. No model or agent is launched.
import { strict as assert } from 'node:assert';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile, mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

const { values: options } = parseArgs({
  options: {
    baseline: { type: 'string' },
    out: { type: 'string' },
    rounds: { type: 'string', default: '11' },
    compatibility: { type: 'boolean' },
    source: { type: 'boolean' },
  },
});
const count = Number(options.rounds);
assert(Number.isInteger(count) && count >= 3 && count <= 101);
const root = await mkdtemp(join(tmpdir(), 'cw-throughput-'));
const cwd = join(root, 'tree with spaces'),
  dir = join(root, 'runs');
const signal = new AbortController().signal;
const data = {
  date: new Date().toISOString(),
  platform: process.platform,
  arch: process.arch,
  compatibility: !!options.compatibility,
  node: process.version,
  iterations: count,
  unit: 'ms',
  results: {},
  workflows: [],
  checks: [],
};
const code = async (base) => {
  const get = (name) =>
    import(
      pathToFileURL(resolve(base, 'server', options.source ? 'src' : 'dist', name + (options.source ? '.ts' : '.js')))
        .href
    );
  const [{ Workspace, validPath }, { OrchestraService }, { schedule }, { blankUsage }] = await Promise.all([
    get('harness/workspace'),
    get('orchestra/service'),
    get('harness/kernel'),
    get('harness/common'),
  ]);
  return { Workspace, validPath, OrchestraService, schedule, blankUsage };
};
const median = (a, p = 0.5) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * p) - 1];
const fmt = (n) => Math.round(n * 1000) / 1000;
const record = async (label, f) => {
  const cpu = process.cpuUsage(),
    start = performance.now();
  await f();
  const ms = performance.now() - start;
  const used = process.cpuUsage(cpu);
  const r = (data.results[label] ??= { wall: [], cpu: [], rssMiB: [] });
  r.wall.push(fmt(ms));
  r.cpu.push(fmt((used.user + used.system) / 1000));
  r.rssMiB.push(fmt(process.memoryUsage.rss() / 1048576));
};

async function load() {
  await mkdir(cwd);
  const make = async (path) => {
    await mkdir(path, { recursive: true });
    await writeFile(join(path, '.gitignore'), 'omitted.ts\n');
    await writeFile(join(path, 'omitted.ts'), 'cwNeedle: ignored');
    await writeFile(join(path, '.env'), 'cwNeedle: private');
  };
  await make(cwd);
  const block = '// Measured the render cost of an independent row. Keep this data across restarts.\r\n'.repeat(52);
  for (let d = 0; d < 8; d++) {
    const folder = join(cwd, 'section-' + d);
    await make(folder);
    await Promise.all(
      Array.from({ length: 14 }, (_, i) =>
        writeFile(
          join(folder, 'unit-' + (10 + i) + '.ts'),
          block + 'export const ' + (i === 10 ? 'cwNeedle' : 'item_' + i) + ' = ' + d + ';\r\n',
        ),
      ),
    );
  }
  await writeFile(join(cwd, 'note.txt'), '部署的目录\r\n');
  await writeFile(join(cwd, 'value.mjs'), '\uFEFFexport const value = 12;\r\n');
  await writeFile(
    join(cwd, 'value.test.mjs'),
    "import {value} from './value.mjs'; import test from 'node:test';import {equal} from 'node:assert';test('value',()=>equal(value,19));",
  );
}
const reference = Array.from(
  { length: 8 },
  (_, d) => 'section-' + d + '/unit-20.ts:53 export const cwNeedle = ' + d + ';',
).join('\n');
async function scan(space, miss = false) {
  const { text, receipt } = await space.tool(
    'probe',
    { kind: 'search', query: miss ? 'NoSuchRecord' : 'cwNeedle' },
    signal,
  );
  assert(receipt.ok);
  assert.equal(text, miss ? '[no match in scanned files]' : reference);
}
function schedule(mod) {
  const rows = Array.from({ length: 64 }, (_, i) => ({
    id: 'n' + i,
    state: i < 32 ? 'done' : 'pending',
    dependsOn: i < 8 ? [] : ['n' + (i - 8)],
    access: 'normal',
  }));
  for (let i = 0; i < 1000; i++) {
    const batch = mod.schedule(rows, 3);
    assert.equal(batch.state, 'running');
    assert.equal(batch.rows[34].action, 'dispatch');
    assert.equal(batch.rows[35].action, 'hold');
    assert.equal(batch.rows[63].layer, 7);
  }
}
// Complete one node at a time. The reversed chain guards against assuming
// declaration order equals dependency order. Check the entire dispatch mask.
function changing(mod, width, reverse) {
  const ordered = Array.from({ length: 64 }, (_, i) => ({
    id: 'n' + i,
    state: 'pending',
    access: 'normal',
    dependsOn: i < width ? [] : ['n' + (i - width)],
  }));
  const rows = reverse ? [...ordered].reverse() : ordered;
  for (let cycle = 0; cycle < 1000; cycle++) {
    const completed = cycle % 65;
    if (!completed) for (const row of rows) row.state = 'pending';
    else ordered[completed - 1].state = 'done';
    const batch = mod.schedule(rows, 3, rows);
    assert.equal(batch.state, completed === 64 ? 'done' : 'running');
    let slots = 3;
    for (let j = 0; j < 64; j++) {
      const i = reverse ? 63 - j : j;
      const ready = i >= completed && i < completed + width;
      const dispatch = ready && slots > 0;
      if (dispatch) slots--;
      assert.equal(batch.rows[j].layer, Math.floor(i / width));
      assert.equal(batch.rows[j].action === 'dispatch', dispatch);
    }
  }
}
const cfg = {
  pin: 'main',
  origin: 'https://example.invalid',
  name: 'fixture',
  providerId: 'p',
  model: 'test',
  protocol: 'chat',
};
const askInput = {
  objective: 'Read value.mjs and report its value.',
  cwd,
  mode: 'inspect',
  profile: 'main',
  maxCalls: 12,
  maxRepairs: 1,
  tokenLimit: 0,
  minutes: 2,
};
async function workflows(mod) {
  let calls = 0,
    sessions = 0,
    maxActive = 0,
    active = 0;
  const agent = {
    dir,
    open() {
      sessions++;
      throw new Error('Unexpected CLI');
    },
    maxParallel: () => 3,
    models: {
      options: () => [cfg],
      async ask({ system, user }) {
        const body = JSON.parse(user);
        calls++;
        maxActive = Math.max(maxActive, ++active);
        await new Promise((r) => setImmediate(r));
        active--;
        let response;
        if (system.includes('Independently'))
          response = { accept: true, reason: 'Verified the current file and receipt.' };
        else if (body.mode === 'edit')
          response = {
            summary: 'Use the requested number.',
            edits: [{ path: 'value.mjs', find: '= 12;', replace: '= 19;' }],
          };
        else {
          assert(body.evidence.some((e) => e.result.includes('= 12;')));
          response = { answer: 'The value is 12 in value.mjs.' };
        }
        return { text: JSON.stringify(response), usage: mod.blankUsage() };
      },
    },
  };
  let service = new mod.OrchestraService(agent);
  await service.init();
  try {
    for (const parallel of [1, 4, 8]) {
      const before = calls,
        t = performance.now(),
        cpu = process.cpuUsage(),
        rss = process.memoryUsage.rss();
      const runs = await Promise.all(Array.from({ length: parallel }, () => service.host.start(askInput)));
      await Promise.all(runs.map((run) => service.host.settled(run.id)));
      const ms = performance.now() - t,
        used = process.cpuUsage(cpu);
      for (const r of runs) {
        assert.equal(r.state, 'done', r.error);
        assert.equal(r.host.answer, 'The value is 12 in value.mjs.');
        assert(Object.values(r.nodes).every((n) => n.sessionIds.length === 0));
        assert.equal(r.host.calls.length, 2);
      }
      assert.equal(calls - before, parallel * 2);
      assert.equal(sessions, 0);
      assert(maxActive <= 3);
      data.workflows.push({
        parallel,
        ms: fmt(ms),
        count: calls - before,
        cliSessions: sessions,
        cpu: fmt((used.user + used.system) / 1000),
        processRssMiB: fmt(process.memoryUsage.rss() / 1048576),
        rssChangeMiB: fmt((process.memoryUsage.rss() - rss) / 1048576),
      });
    }
    const run = await service.host.start({
      ...askInput,
      mode: 'edit',
      objective: 'Set value to 19 in value.mjs.',
      check: 'node',
    });
    await service.host.settled(run.id);
    assert.equal(run.state, 'waiting', run.error);
    const gate = run.host.gate;
    assert(gate);
    assert((await readFile(join(cwd, 'value.mjs'), 'utf8')).includes('= 12;'));
    await service.shutdown();
    const atGate = calls;
    service = new mod.OrchestraService(agent);
    await service.init();
    const restored = service.get(run.id);
    assert.equal(calls, atGate);
    assert.equal(restored.host.gate, gate);
    await service.decideHost({ runId: run.id, gate, decision: 'approve' });
    await service.host.settled(run.id);
    assert.equal(restored.state, 'done', JSON.stringify([restored.error, restored.host.checks]));
    assert.equal(restored.host.checks[0].exitCode, 0);
    assert.equal(await readFile(join(cwd, 'value.mjs'), 'utf8'), '\uFEFFexport const value = 19;\r\n');
    await assert.rejects(service.decideHost({ runId: run.id, gate, decision: 'approve' }));
    assert.equal(calls - atGate, 1);
    data.checks.push(
      '1/4/8 direct runs, zero CLI sessions',
      'approval restart, zero repeated calls',
      'BOM & CRLF',
      'real node --test',
      'stale decision refused',
    );
  } finally {
    await service.shutdown();
  }
}
try {
  const versions = {
    ...(options.baseline ? { baseline: await code(options.baseline) } : {}),
    current: await code('.'),
  };
  await load();
  const spaces = {};
  for (const [name, mod] of Object.entries(versions)) {
    for (const file of ['../../top', 'a\\b.ts', 'folder/AUX.txt', 'con', 'a.txt:stream', 'Lpt9.log', '.env', 'file.'])
      assert.equal(mod.validPath(file), false, file);
    const space = (spaces[name] = await mod.Workspace.bind(cwd));
    const note = await space.tool('n', { kind: 'read', path: 'note.txt' }, signal);
    assert.equal(note.text, '部署的目录\n');
    await scan(space);
    await scan(space, true);
    schedule(mod);
  }
  data.checks.push('portable filenames', 'Unicode', 'ignore rules', 'exact hits, order and line numbers');
  for (let i = 0; i < count; i++) {
    const orders = Object.keys(versions);
    if (i % 2) orders.reverse();
    for (const key of orders) {
      await record('hits.' + key, () => scan(spaces[key]));
      await record('miss.' + key, () => scan(spaces[key], true));
      await record('graph1000.' + key, () => schedule(versions[key]));
      await record('wave1000.' + key, () => changing(versions[key], 8, false));
      await record('chain1000.' + key, () => changing(versions[key], 1, true));
    }
  }
  data.checks.push('dynamic frontier and reverse order chain, 1000 transitions each');
  await workflows(versions.current);
  for (const [label, r] of Object.entries(data.results)) {
    const { wall, cpu } = r;
    const mid = (r.median = fmt(median(wall))),
      p95 = (r.p95 = fmt(median(wall, 0.95)));
    r.cpuMedian = fmt(median(cpu));
    console.log(label, mid + ' ms median', p95 + ' ms p95', r.cpuMedian + ' ms cpu');
  }
  console.log('PASS', data.platform, data.arch, data.node, data.checks.join(', '));
  if (options.out) await writeFile(options.out, JSON.stringify(data, null, 2) + '\n');
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
