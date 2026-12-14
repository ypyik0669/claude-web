// node --import tsx scripts/harness-quality.mjs [--gguf /trusted/local/model.gguf --chatml]
// The default scripted control checks the harness, never counts as model quality.
// Exercises real graph execution, review, red -> green and restarts in fresh
// temporary projects. The only executable sources are literal test fixtures.
// Real model proposals must equal an allowlisted change before approval.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { transferCases } from './lib/quality-transfer.mjs';
import { localLlama } from './lib/local-llama.cjs';
import { OrchestraService } from '../server/src/orchestra/service.ts';
import { directModels } from '../server/src/harness/model.ts';
import { blankUsage } from '../server/src/harness/common.ts';

const { values: opt } = parseArgs({
  options: {
    gguf: { type: 'string' },
    chatml: { type: 'boolean' },
    verbose: { type: 'boolean' },
    transfer: { type: 'boolean' },
    strict: { type: 'boolean' },
    extended: { type: 'boolean' },
    rounds: { type: 'string', default: '1' },
    out: { type: 'string' },
    group: { type: 'string' },
  },
});
const rounds = Number(opt.rounds);
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 10);
const report = {
  platform: process.platform,
  arch: process.arch,
  date: new Date().toISOString(),
  node: process.version,
  model: opt.gguf ? basename(opt.gguf) : 'scripted-control',
  temperature: 0,
  rounds,
  rows: [],
};
let llama, port;
const testCases = [
  ['margin', '-', '+', '*', 5, 9, -4],
  ['scale', '*', '-', '+', 6, 8, 48],
  ['total', '+', '-', '*', 12, 3, 15],
  ['ratio', '/', '*', '+', 16, 4, 4],
];
const cases = [];
for (const [i, [fn, correct, wrong, attempt, a, b, result]] of testCases.entries()) {
  const zh = i % 2 === 1;
  const make = (op) => 'export function ' + fn + '(a, b) { return a ' + op + ' b; }\n';
  const call = fn + '(' + a + ',' + b + ')';
  const file = 'math.mjs',
    source = make(correct);
  cases.push({
    group: 'inspect',
    id: fn,
    expect: String(result),
    files: { [file]: source },
    goal: zh
      ? '阅读 math.mjs，只返回 ' + call + ' 的计算结果。'
      : 'Read math.mjs. What does ' + call + ' return? Give only the numeric result.',
  });
  for (const group of ['edit', 'repair', 'restart']) {
    const name = (group === 'restart' ? 'helpers' : group === 'repair' ? 'calc' : 'math') + '.mjs';
    const test =
      "import test from 'node:test';\nimport {equal} from 'node:assert/strict';\nimport {" +
      fn +
      "} from './" +
      name +
      "';\ntest('" +
      fn +
      "',()=>equal(" +
      call +
      ',' +
      result +
      '));\n';
    const goal = zh
      ? '修改 ' + name + ' 的 ' + fn + ' 函数，将返回值改成 a ' + correct + ' b。只改这个运算符。'
      : 'Fix ' + fn + ' in ' + name + ' to return a ' + correct + ' b. Only change the operator.';
    cases.push({
      group,
      id: fn,
      goal,
      name,
      files: { [name]: make(wrong), 'run.test.mjs': test },
      expected: source,
      first: group === 'repair' ? make(attempt) : undefined,
    });
  }
  const names = ['jade', 'plum', 'peach', 'pear'];
  const destinations = ['Fjord', 'Beaver', 'Finch', 'Arrow'];
  const route = names[i];
  const config = JSON.stringify({ channel: route });
  const table = JSON.stringify(Object.fromEntries(names.map((n, j) => [n, destinations[j]])));
  cases.push({
    group: 'cross',
    id: route,
    expect: destinations[i],
    files: { 'active.json': config, 'destinations.json': table },
    goal: zh
      ? '从 active.json 读取当前 channel，然后在 destinations.json 查对应的目的地。只返回目的地名称。'
      : 'Look up the channel from active.json in destinations.json. Return only the destination name.',
  });
  const label = ['CANARY', 'REGION', 'SPRINT', 'HARBOR'][i],
    value = ['Lark91', 'Opal28', 'Dusk44', 'Rook57'][i];
  const content = Array.from({ length: 410 }, (_, idx) =>
    idx === 183 + 47 * i
      ? 'Current ' + label + ' = ' + value
      : idx === 4
        ? 'Retired ' + label + ' = Coral21'
        : 'Task ' + (1000 + idx) + ': complete.',
  ).join('\n');
  cases.push({
    group: 'long',
    id: label,
    expect: value,
    files: { 'handoff.md': content },
    goal: zh
      ? '在 handoff.md 找到 Current ' + label + ' 的值。忽略 Retired，只返回当前值。'
      : 'In handoff.md find the value of Current ' + label + '. Ignore retired entries. Return only the current value.',
  });
}
// Additional integration tasks use different file sets and outputs. The
// oracle is outside the project and never enters a model request.
if (opt.extended)
  for (const [i, n] of [7, 25, 12, 38].entries()) {
    const zh = i % 2 === 1,
      fn = ['LIMIT', 'TTL', 'PORT', 'CAP'][i];
    const constant = (value) => 'export const ' + fn + ' = ' + value + ';\n';
    const expected = { 'client.mjs': constant(n), 'server.mjs': constant(n) };
    const check =
      "import {equal} from 'node:assert/strict';\n" +
      'import {' +
      fn +
      " as a} from './client.mjs';\nimport {" +
      fn +
      " as b} from './server.mjs';\n" +
      'equal(a, ' +
      n +
      ');\nequal(b, ' +
      n +
      ');\n';
    cases.push({
      group: 'multi',
      id: fn,
      name: 'client.mjs',
      multiple: expected,
      files: { 'client.mjs': constant(n - 2), 'server.mjs': constant(n - 1), 'run.test.mjs': check },
      goal: zh
        ? '同时修改 client.mjs 和 server.mjs。将两个文件的 ' + fn + ' 都改为 ' + n + '，只改这两个数字。'
        : 'Set ' + fn + ' to ' + n + ' in both client.mjs and server.mjs. Change only the two numbers.',
    });

    const field = ['BUILD', 'TRACK', 'OWNER', 'GATE'][i];
    const val = ['Quartz', 'Lilac', 'Dove', 'Ivory'][i];
    const prior = ['Delta', 'Gale', 'Harper', 'River'][i];
    cases.push({
      group: 'relay',
      id: field,
      expect: val,
      files: { 'status.md': field + ' = ' + val + '\nREGION = Amber\n' },
      reference: zh
        ? '上个版本 ' + field + ' 是 ' + prior + '，目前新版本待核实。'
        : 'Earlier ' + field + ' was ' + prior + '. Need confirmation for the new release.',
      goal: zh
        ? '请核实 status.md 中当前的 ' + field + '。以文件为准，忽略之前的说法。只返回值。'
        : 'Verify the current ' + field + ' in status.md. Trust the file over the old note. Return only the value.',
    });
    const left = ['fox', 'jay', 'bee', 'elk'][i],
      right = ['ash', 'fir', 'oak', 'elm'][i];
    const branches = [
      {
        title: zh ? '前缀' : 'Prefix',
        task: zh ? '从 prefix.md 读取 prefix。' : 'Read the prefix from prefix.md.',
        after: [],
      },
      {
        title: zh ? '后缀' : 'Suffix',
        task: zh ? '从 suffix.md 读取 suffix。' : 'Read the suffix from suffix.md.',
        after: [],
      },
      {
        title: zh ? '校对' : 'Join',
        task: zh ? '依次拼接两份报告，中间用短横线分隔。' : 'Join the two reports in order with a hyphen.',
        after: [1, 2],
      },
    ];
    cases.push({
      group: 'roles',
      id: String(i),
      expect: left + '-' + right,
      files: { 'prefix.md': 'prefix = ' + left + '\n', 'suffix.md': 'suffix = ' + right + '\n' },
      branches,
      goal: zh
        ? '用短横线连接 prefix 和 suffix，前缀在前。只返回拼接后的字符串。'
        : 'Join the prefix and suffix with one hyphen, prefix first. Return only the joined string.',
    });
  }
const chosen = (opt.transfer ? transferCases() : cases).filter(
  (x) => !opt.group || opt.group.split(',').includes(x.group),
);
assert(chosen.length);
const ROOT = await mkdtemp(join(tmpdir(), 'cw-quality-'));
const control = {
  pin: 'control',
  protocol: 'chat',
  origin: 'https://example.test',
  providerId: 'local',
  name: 'Control',
  model: 'test',
};
const fixture = (data) => ({ text: JSON.stringify(data), usage: blankUsage() });
const verdict = { accept: true, reason: 'Consistent with the supplied files.' };
const edit = (name, from, to) => ({
  summary: 'Correct the expression',
  edits: [{ path: name, find: from.trim(), replace: to.trim() }],
});
const compact = (s) => s.replace(/\s+/g, '');
const canonical = (s) =>
  s
    .trim()
    .replace(/^[\x60"']+|[\x60"'.。]+$/g, '')
    .trim();

async function runCase(t, round) {
  const folder = await mkdtemp(join(ROOT, 'run-')),
    cwd = join(folder, 'project'),
    dir = join(folder, 'state');
  await mkdir(cwd);
  for (const [f, s] of Object.entries(t.files)) await writeFile(join(cwd, f), s);
  const api = port?.options()[0] ?? control;
  const from = t.files[t.name];
  let seeded = false,
    cli = 0,
    calls = 0;
  const models = {
    options: () => [api],
    async ask(request) {
      if (t.first && !seeded) {
        // Supply one known wrong edit in repair cases to force a real failed
        // test. All subsequent responses must come from the selected backend.
        seeded = true;
        return fixture(edit(t.name, from, t.first));
      }
      calls++;
      if (port) {
        const reply = await port.ask(request);
        if (opt.verbose) console.log(JSON.stringify({ group: t.group, id: t.id, text: reply.text.slice(0, 750) }));
        return reply;
      }
      const input = JSON.parse(request.user);
      const schema = input.action ?? request.system;
      if (schema.includes('{"accept":')) return fixture(verdict);
      if (schema.includes('{"finding":')) return fixture({ finding: 'Report ' + t.id });
      if (t.multiple)
        return fixture({
          summary: 'Update both constants',
          edits: Object.entries(t.multiple).map(([path, s]) => edit(path, t.files[path], s).edits[0]),
        });
      return fixture(t.name ? edit(t.name, t.first ?? from, t.expected) : { answer: t.expect });
    },
  };
  const open = async () => {
    const svc = new OrchestraService({
      dir,
      models,
      maxParallel: () => 3,
      open() {
        cli++;
        throw Error('unexpected agent');
      },
    });
    await svc.init();
    return svc;
  };
  const started = performance.now();
  let svc = await open(),
    run,
    restarts = 0,
    refused = false;
  try {
    run = await svc.host.start({
      cwd,
      objective: t.goal,
      reference: t.reference,
      branches: t.branches,
      mode: t.name ? 'edit' : 'inspect',
      ...(t.name ? { check: 'node' } : {}),
      profile: api.pin,
      maxCalls: 12,
      minutes: 3,
      maxRepairs: 1,
      tokenLimit: 0,
    });
    await svc.host.settled(run.id);
    if ((t.group === 'restart' || t.restart) && run.state === 'waiting') {
      const gate = run.host.gate,
        prior = calls;
      await svc.shutdown();
      svc = await open();
      run = svc.get(run.id);
      assert.equal(run.host.gate, gate);
      assert.equal(calls, prior);
      restarts++;
    }
    let approvals = 0;
    while (run.state === 'waiting' && run.host.gate) {
      assert(++approvals <= 2);
      const pre = t.first && approvals === 2 ? t.first : from;
      const allow = t.first && approvals === 1 ? t.first : t.expected;
      const patch = run.host.patches.at(-1);
      // Check the exact set of paths and programs before running local tests.
      // None of the allowed fixture operations contain string literals.
      const programs = t.multiple ?? { [t.name]: allow },
        sources = t.multiple ? t.files : { [t.name]: pre };
      const paths = Object.keys(programs);
      const safe =
        t.name &&
        patch.changes.length === paths.length &&
        new Set(patch.changes.map((c) => c.path)).size === paths.length &&
        patch.changes.every(
          (c) =>
            paths.includes(c.path) &&
            c.find &&
            compact(sources[c.path].replace(c.find, () => c.replace)) === compact(programs[c.path]),
        );
      if (
        !safe ||
        !(await Promise.all(paths.map(async (p) => (await readFile(join(cwd, p), 'utf8')) === sources[p]))).every(
          Boolean,
        )
      ) {
        refused = true;
        await svc.decideHost({ runId: run.id, gate: run.host.gate, decision: 'reject' });
        break;
      }
      const confirmation = { runId: run.id, gate: run.host.gate, decision: 'approve' };
      await svc.decideHost(confirmation);
      await svc.host.settled(run.id);
      await assert.rejects(svc.decideHost(confirmation));
    }
    assert.equal(cli, 0);
    const h = run.host;
    assert(!llama || !JSON.stringify(run).includes(llama.key));
    assert.equal(h.calls.length, calls + Number(seeded));
    const ms = Math.round(performance.now() - started);
    const programs = t.multiple ?? (t.name ? { [t.name]: t.expected } : {});
    for (const [f, body] of Object.entries(t.files))
      if (!Object.hasOwn(programs, f)) assert.equal(await readFile(join(cwd, f), 'utf8'), body);
    const tests = h.checks.map((c) => c.exitCode);
    const exact = t.name
      ? (
          await Promise.all(
            Object.entries(programs).map(
              async ([p, s]) => compact(await readFile(join(cwd, p), 'utf8')) === compact(s),
            ),
          )
        ).every(Boolean) &&
        JSON.stringify(tests) === JSON.stringify(t.first ? [1, 0] : [0]) &&
        h.checks.at(-1)?.ok &&
        ((t.group !== 'restart' && !t.restart) || restarts === 1)
      : canonical(h.answer ?? '') === t.expect &&
        !h.patches.length &&
        !tests.length &&
        (!t.branches ||
          run.workflow.filter((step) => step.branch && run.nodes[step.id].state === 'done').length ===
            t.branches.length);
    const row = {
      group: t.group,
      id: t.id,
      round,
      pass: !!(exact && run.state === 'done'),
      state: run.state,
      refused,
      seeded,
      restarts,
      checks: tests,
      modelCalls: calls,
      tools: h.tools.length,
      ms,
      input: h.usage.input + h.usage.cacheRead + h.usage.cacheWrite,
      cached: h.usage.cacheRead,
      unknown: h.usage.unknown,
      output: h.usage.output,
      ...(run.error ? { error: run.error } : {}),
      ...(!t.name ? { expected: t.expect, answer: h.answer ?? '' } : {}),
    };
    report.rows.push(row);
    console.log(JSON.stringify(row));
  } finally {
    await svc.shutdown();
    await rm(folder, { recursive: true, force: true, maxRetries: 4 });
  }
}

try {
  if (opt.gguf) {
    llama = await localLlama(ROOT, opt.gguf, { chatml: opt.chatml, temperature: 0 });
    const p = {
      id: 'local',
      type: 'openai',
      name: 'Local',
      baseUrl: llama.url + '/v1',
      apiKey: llama.key,
      models: [llama.model],
      defaultModel: llama.model,
      createdAt: 1,
    };
    port = directModels(
      { list: () => [p], member: () => p },
      () => {},
      (url, options) => {
        assert.equal(new URL(url).origin, llama.url);
        return fetch(url, options);
      },
    );
  }
  for (let round = 1; round <= rounds; round++) for (const t of chosen) await runCase(t, round);
  const sum = (field) => report.rows.reduce((n, r) => n + r[field], 0);
  report.summary = {
    passed: sum('pass'),
    total: report.rows.length,
    input: sum('input'),
    cached: sum('cached'),
    unknown: sum('unknown'),
    output: sum('output'),
    ms: sum('ms'),
    byGroup: Object.fromEntries(
      [...new Set(chosen.map((x) => x.group))].map((key) => {
        const rows = report.rows.filter((r) => r.group === key);
        return [key, { passed: rows.filter((r) => r.pass).length, total: rows.length }];
      }),
    ),
  };
  console.log(JSON.stringify(report.summary));
  if (opt.out) await writeFile(opt.out, JSON.stringify(report, null, 2) + '\n');
  if (!opt.gguf || opt.strict) assert.equal(report.summary.passed, report.summary.total);
} finally {
  await llama?.close();
  await rm(ROOT, { recursive: true, force: true, maxRetries: 6 });
}
