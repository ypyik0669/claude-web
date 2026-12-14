// From the repo: node --import tsx scripts/context-bench.mjs [--baseline <trusted checkout>]
// [--gguf path --chatml --quality 3] [--out report.json]. Uses only synthetic data.
// The result reports input text tokens, excluding the chat template, and separately
// counts real generations. It makes no claims about models without a tokenizer.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { platform, arch, tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { localLlama } from './lib/local-llama.cjs';

const { values: opts } = parseArgs({
  options: {
    baseline: { type: 'string' },
    gguf: { type: 'string' },
    chatml: { type: 'boolean' },
    quality: { type: 'string', default: '0' },
    verbose: { type: 'boolean' },
    out: { type: 'string' },
  },
});
const repeats = Number(opts.quality);
assert(Number.isInteger(repeats) && repeats >= 0 && repeats <= 12 && (!repeats || opts.gguf));
const code = async (root) => {
  const get = (p) => import(pathToFileURL(resolve(root, 'server/src/' + p + '.ts')).href);
  return {
    ...(await get('bots/room-model')),
    ...(await get('bots/room-speech')),
    ...(await get('orchestra/dag')),
    ...(await get('bots/pipeline')),
  };
};
const versions = { ...(opts.baseline ? { before: await code(opts.baseline) } : {}), current: await code('.') };
const dir = await mkdtemp(join(tmpdir(), 'cw-context-'));
let llama;
const report = {
  date: new Date().toISOString(),
  platform: platform() + '-' + arch(),
  node: process.version,
  units: opts.gguf ? 'tokens' : 'UTF-16 units',
  rows: [],
  quality: [],
  ready: [],
};
const count = async (text) => (llama ? llama.tokens(text) : text.length);
const people = ['Aya', 'Kim', 'Sam'].map((name, i) => ({
  id: String(i),
  name,
  title: ['Lead', 'Developer', 'Reviewer'][i],
  persona: 'Friendly and concise',
  charter: { role: 'Use the recorded facts.', sources: [] },
}));
const tag = 'cw-team-13a9a4ea91ec87a7';
const roles = ['direct', 'independent', 'summary'];
const material = [
  'The migration affects only the preview environment. The report notes the first render and the input delay. ',
  'The designer is checking spacing in the compact layout. A second run should use the same dataset and width. ',
  'The storage test uses a new profile. The next run includes the reset step and a full restart. ',
  'The reviewer requested a second look before release. Waiting for a maintenance window on the mobile build. ',
  'The update should keep the existing shortcuts. Screens below the breakpoint use the single-column layout. ',
  'There is no new release candidate. The next step is to capture one trace with the default configuration. ',
];
function history(type, question, seed) {
  const lines = [];
  const add = (kind, text, name, round = 'r' + lines.length) =>
    lines.push({ id: 'm' + lines.length, round, kind, name, text, at: lines.length });
  const data = seed?.fact ?? 'The previous sample retained 312 MiB after idle. We must reject over 420 MiB.';
  if (type === 'long' || type === 'mixed') add('user', data);
  const n = { short: 2, long: 66, mixed: 40, near: 24 }[type];
  for (let i = 0; i < n; i++) {
    const kind = ['user', 'reply', 'summary'][i % 3];
    const text =
      type === 'short'
        ? material[i]
        : Array.from({ length: 5 + (i % 3) }, (_, j) => material[(j + i) % material.length]).join('');
    add(kind, 'Step ' + i + '. ' + text, kind === 'user' ? undefined : people[i % 3].name);
    if (type === 'mixed' && i === 19)
      add('user', 'Please keep existing shortcuts, respect reduced motion and never delete previous samples.');
  }
  if (type === 'near' || type === 'short') add('user', data);
  if (seed?.revision) add('user', seed.revision);
  add('user', question, undefined, 'live');
  return lines;
}
function speech(mod, lines, role) {
  const current = lines.at(-1);
  const data =
    role === 'summary'
      ? [
          ...lines,
          ...people.map((member, i) => ({
            id: 'r' + i,
            round: 'live',
            at: 100 + i,
            kind: 'reply',
            text: material[i],
            name: member.name,
          })),
        ]
      : lines;
  const transcript = mod.publicTranscript(data, 'live', role === 'independent');
  const params = {
    bot: people[role === 'summary' ? 0 : 2],
    room: { name: 'Design QA', members: people.map((b) => b.id), lead: '0' },
    members: people,
    transcript,
    question: current.text,
    tag,
    summary: role === 'summary',
    canInvite: false,
    referrers: [],
    roundtable: role !== 'direct',
  };
  const local = mod.localSpeech(params);
  return {
    full: mod.roomPrompt(params),
    local: local.system + '\n' + local.user,
    system: local.system,
    user: local.user,
  };
}

function graph(mod, n, overlap) {
  const nodes = {};
  const refs = [];
  const required = [];
  for (let i = 0; i < n; i++) {
    const title = 'worker_' + i;
    const middle = 'Failure in path_' + i + '.ts, expected ' + (i + 21) + 'ms.';
    const output =
      Array.from({ length: 70 }, (_, k) =>
        k === 32 ? middle : (overlap ? '' : title + ' ') + 'Phase ' + k + ' ' + material[(k + i) % material.length],
      ).join('\n') +
      '\nConclusion ' +
      i +
      ': DO NOT SHIP';
    required.push(middle, 'Conclusion ' + i + ': DO NOT SHIP');
    nodes[title] = { output, sessionIds: ['sample-' + i] };
    refs.push('Branch ' + i + '\n{{nodes.' + title + '.output}}');
  }
  const text = mod.renderPrompt(
    'Check failures in these branches. Keep all timing constraints.\n' + refs.join('\n'),
    { nodes, input: '' },
    () => {},
  );
  return { text, recall: required.filter((f) => text.includes(f)).length, checks: required.length };
}
async function latency(mod) {
  const driver = new EventEmitter();
  driver.state = 'starting';
  const t = performance.now();
  const ready = mod.waitStarted(driver);
  const fired = new Promise((resolve) =>
    setTimeout(() => {
      driver.state = 'idle';
      driver.emit('state', 'idle');
      resolve(performance.now());
    }, 15),
  );
  await ready;
  const now = performance.now();
  return { ms: +(now - t).toFixed(2), afterReadyMs: +Math.max(0, now - (await fired)).toFixed(2) };
}
const qa = [
  { topic: 'Raven', value: 'SV-3945', en: true },
  { topic: '云杉', value: 'TE-5217' },
  { topic: 'Quarry', value: 'MK-1593', en: true },
  { topic: '海风', value: 'BV-3641' },
];
async function probe() {
  for (let j = 0; j < repeats; j++)
    for (const [i, { topic, value, en }] of qa.entries())
      for (const type of ['near', 'long', 'revision']) {
        const question = en
          ? 'What is the approved build ID for ' + topic + '? Return only the ID, or UNKNOWN if missing.'
          : '请查找' + topic + '项目已批准的构建编号，只返回编号。没记录请写 UNKNOWN。';
        const record = (id) =>
          en ? 'The approved build ID for ' + topic + ' is ' + id + '.' : topic + '项目已批准的构建编号为 ' + id + '。';
        const lines = history(type === 'near' ? type : 'long', question, {
          fact: record(type === 'revision' ? 'OL-3247' : value),
          revision: type === 'revision' ? (en ? 'Correction. ' : '更正。') + record(value) : undefined,
        });
        const orders = Object.entries(versions);
        if ((i + j) % 2) orders.reverse();
        for (const [version, mod] of orders) {
          const { system, user } = speech(mod, lines, 'direct');
          const start = performance.now();
          const r = await llama.query('/v1/chat/completions', {
            model: llama.model,
            temperature: 0,
            seed: 17 + j,
            max_tokens: 160,
            stream: false,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          });
          const text = r.choices[0].message.content;
          const say = mod.parseSpeech(mod.decodeLocalSpeech(text, tag), tag, people, '2').text;
          const ids = say.match(/[A-Z]{2}-\d{4}/g) ?? [];
          const ok = ids.length === 1 && ids[0] === value && r.choices[0].finish_reason === 'stop';
          const row = {
            version,
            iteration: j,
            topic,
            type,
            ok,
            available: user.includes(value),
            input: r.usage.prompt_tokens,
            output: r.usage.completion_tokens,
            ms: Math.round(performance.now() - start),
          };
          report.quality.push(row);
          if (opts.verbose) console.log(JSON.stringify({ ...row, say }));
        }
      }
}
try {
  if (opts.gguf) llama = await localLlama(dir, opts.gguf, { parallel: 1, chatml: opts.chatml, temperature: 0 });
  for (const [version, mod] of Object.entries(versions)) {
    for (const type of ['short', 'near', 'long', 'mixed'])
      for (const role of roles) {
        const question = 'Check the idle 420 MiB memory constraint. What else should be verified?';
        const sample = speech(mod, history(type, question), role);
        for (const key of ['local', 'full']) {
          const body = sample[key];
          assert(body.includes(question));
          const ok = body.includes('312 MiB') && body.includes('420 MiB');
          report.rows.push({ version, type, role, route: key, units: await count(body), ok });
        }
      }
    for (const branches of [2, 4, 6])
      for (const overlap of [false, true]) {
        const r = graph(mod, branches, overlap);
        report.rows.push({
          version,
          type: 'join',
          role: branches,
          route: overlap ? 'mixed' : 'distinct',
          units: await count(r.text),
          ok: r.recall === r.checks,
          recall: r.recall,
          checks: r.checks,
        });
      }
    const readiness = await Promise.all(Array.from({ length: 8 }, () => latency(mod)));
    report.ready.push({ version, readiness });
  }
  if (repeats) await probe();
  if (opts.out) await writeFile(opts.out, JSON.stringify(report, null, 2) + '\n');
  else console.log(JSON.stringify(report));
  for (const version of Object.keys(versions)) {
    const groups = {};
    for (const r of report.rows.filter((r) => r.version === version)) {
      const key = r.type === 'join' ? 'join' : r.route + (r.type === 'short' ? ' short' : ' long');
      const g = (groups[key] ??= { units: 0, pass: 0, n: 0 });
      g.units += r.units;
      g.pass += Number(r.ok);
      g.n++;
    }
    const qa = report.quality.filter((r) => r.version === version);
    console.log(
      JSON.stringify({ version, groups, quality: [qa.filter((r) => r.ok).length, qa.length], units: report.units }),
    );
  }
} finally {
  try {
    await llama?.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
