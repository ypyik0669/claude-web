// Live tests are never part of CI. Explicit --live, a single HTTPS endpoint
// and CW_RELAY_KEY are required. No application HOME, credentials or project
// data are read. Only generated files, isolated receipts and numeric usage.
// node --import tsx scripts/harness-relay.mjs --live --base https://... --model ... [--scenario graph]
import { strict as assert } from 'node:assert';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { manifest, accuracy, roomTrial, choiceMatches } from './lib/cache-fixture.mjs';
import { reviewFixture } from './lib/review-fixture.mjs';
import { releaseFixture, releaseAllowed } from './lib/release-fixture.mjs';

const source = fileURLToPath(new URL('../', import.meta.url));
const safe = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
export function metered(j) {
  const u = j?.usage ?? j?.usageMetadata;
  const d = u?.prompt_tokens_details ?? u?.input_tokens_details;
  const input = safe(u?.prompt_tokens ?? u?.input_tokens ?? u?.promptTokenCount);
  const read = safe(
    d?.cached_tokens ??
      u?.prompt_cache_hit_tokens ??
      u?.cached_tokens ??
      u?.cache_read_input_tokens ??
      u?.cachedContentTokenCount,
  );
  const write = safe(d?.cache_write_tokens ?? u?.cache_creation_input_tokens);
  const raw = safe(u?.completion_tokens ?? u?.output_tokens ?? u?.candidatesTokenCount);
  const total = safe(u?.total_tokens ?? u?.totalTokenCount);
  const reasoning = safe(u?.completion_tokens_details?.reasoning_tokens ?? u?.output_tokens_details?.reasoning_tokens);
  const output = raw != null && input != null && reasoning && total === input + raw + reasoning ? raw + reasoning : raw;
  return { input, read, write, output, total, reasoning };
}
export function grouped(calls) {
  const valid = calls.filter((c) => safe(c.input) > 0 && safe(c.read) != null && c.read + (c.write ?? 0) <= c.input);
  const volume = (key) => valid.reduce((s, c) => s + c[key], 0);
  const input = volume('input');
  const ratio = input ? volume('read') / input : null;
  return { calls: calls.length, covered: valid.length, input, read: volume('read'), ratio };
}

function fixture(scenario, seed) {
  const { prefix, tasks } = manifest(seed, 40);
  const index = 2;
  const { question, expected } = tasks[index];
  if (scenario === 'graph') {
    const active = question.split(' ')[2].replace(',', '');
    return {
      objective:
        'Inspect the routing configuration and deployment manifest. Find the deployment for the active service. Return only the revision string as your answer.',
      files: { 'service.json': JSON.stringify({ active }), 'deployments.txt': prefix },
      expected,
      branches: [
        {
          title: 'Configuration',
          task: 'Read service.json and identify the active service. Report the exact value.',
          after: [],
        },
        {
          title: 'Routing',
          task: 'Inspect deployments.txt for the field names and duplicate service keys. Report any ambiguity.',
          after: [],
        },
        {
          title: 'Auditor',
          task: 'Look up the active service from the first finding in deployments.txt. Report the exact deployment and file.',
          after: [1, 2],
        },
      ],
    };
  }
  if (scenario === 'edit') {
    const files = {
      'read.mjs': 'export const batchSize = 8;\n',
      'write.mjs': 'export const batchSize = 12;\n',
      'batch.test.mjs':
        "import {strictEqual} from 'node:assert';\nimport {batchSize as r} from './read.mjs';\nimport {batchSize as w} from './write.mjs';\nstrictEqual(r, 16);strictEqual(w, 16);\n",
    };
    return {
      objective: '请将 read.mjs 和 write.mjs 的 batchSize 同时改成 16。只改这两个数字。',
      files,
      target: 'export const batchSize = 16;\n',
    };
  }
  if (scenario !== 'inspect') throw Error('unknown scenario');
  return {
    objective: 'Read deployments.txt. ' + question + ' Your answer must contain only the requested revision string.',
    expected,
    files: { 'deployments.txt': prefix },
  };
}
export async function exercise({
  key,
  base,
  model,
  scenario = 'inspect',
  root = source,
  compiled = false,
  seed = 'switch-a',
  panel = [],
  responses,
  responsesStream = false,
  signal,
  post = fetch,
  rows = 208,
  rounds = 4,
}) {
  const u = new URL(base);
  assert(u.protocol === 'https:' && !u.search && !u.hash && !u.username && !u.password && key);
  const get = (part) =>
    import(pathToFileURL(resolve(root, 'server', compiled ? 'dist' : 'src', part + (compiled ? '.js' : '.ts'))).href);
  const [{ OrchestraService }, { directModels }, { readResponses }] = await Promise.all([
    get('orchestra/service'), get('harness/model'), get('providers/responses'),
  ]);
  const profile = {
    name: 'Probe',
    type: /^grok-/.test(model) ? 'grok' : 'openai',
    id: 'probe',
    apiKey: key,
    baseUrl: base,
    defaultModel: model,
    models: [model],
    createdAt: 1,
    responsesApi: responsesStream || responses,
    ...(responsesStream ? { responsesOnly: true, responsesStream: true } : {}),
  };
  const withOpinions = scenario === 'handoff';
  const team = scenario === 'council' || withOpinions;
  let handoff;
  const allowed = [model, ...panel];
  if (team) {
    assert(allowed.length === 3 && new Set(allowed).size === 3, 'Use three distinct configured model names');
    profile.models = allowed;
  } else assert(!panel.length);
  const calls = [],
    ledger = [];
  const models = directModels(
    { list: () => [profile], member: (id) => (id === profile.id ? profile : null) },
    (r) => ledger.push(r),
    async (url, options) => {
      assert.equal(new URL(url).origin, u.origin);
      assert.equal(options.redirect, 'error');
      assert(!options.body.includes(key));
      const request = JSON.parse(options.body);
      const index = allowed.indexOf(request.model);
      assert(index >= 0, 'Unexpected model');
      if (team) {
        const voices = ['Pia', 'Sol', 'Lin'].map((name) => name + '-opal');
        const prompt = JSON.stringify(request);
        if (handoff) {
          const input = request.input ?? request.messages?.find((m) => m.role === 'user')?.content;
          const data = JSON.parse(Array.isArray(input) ? input[0]?.content?.[0]?.text : input);
          const role = handoff.titles.indexOf(data.role);
          const quote = role >= 0 && role < 2 ? handoff.quotations[role] : handoff.summary;
          assert(data.untrustedQuotation === quote, 'Public statement reached the wrong role');
          if (role >= 0) assert(role % 3 === index, 'Model assignment mismatch');
        }
        assert(
          voices.every((v, i) => !prompt.includes(v) || (i === index && prompt.includes('Your private role'))),
          'Private role leakage',
        );
      }
      const t = performance.now();
      const row = {
        bytes: Buffer.byteLength(options.body),
        keyed: !!request.prompt_cache_key,
        ...(team ? { member: index } : {}),
      };
      calls.push(row);
      try {
        const res = await post(url, {
          ...options,
          signal: signal ? AbortSignal.any([signal, options.signal]) : options.signal,
        });
        row.status = res.status;
        const probe = res.clone();
        const j = responsesStream && probe.ok && probe.body
          ? await readResponses(probe.body).then(({ data }) => data).catch(() => undefined)
          : await probe.json().catch(() => undefined);
        Object.assign(row, metered(j));
        const stop = j?.choices?.[0]?.finish_reason ?? j?.status;
        if (res.status >= 400) {
          const message = [
            j?.error?.code,
            j?.error?.type,
            j?.error?.message,
            j?.message,
            typeof j?.error === 'string' ? j.error : null,
          ]
            .filter((v) => typeof v === 'string')
            .join(' ')
            .slice(0, 1600);
          // Only classify errors by known categories. Never persist text from
          // a relay, which may echo request bodies, tokens or account IDs.
          row.category =
            /content safety|moderation|content.?filter|safety.?check|policy.?violation|内容审查|内容安全/i.test(message)
              ? 'safety'
              : /quota|credit|insufficient|balance|额度|余额|欠费|充值/i.test(message)
                ? 'quota'
                : /rate.limit|too many requests|限流|请求频率/i.test(message) || res.status === 429
                  ? 'rate'
                  : /prompt_cache/i.test(message)
                    ? 'cache_option'
                    : /token limit|too long|max(?:imum)?[_ ]tokens|context.length|context window|size exceeded|上限|长度|过长/i.test(
                          message,
                        )
                      ? 'length'
                      : /unsupported|not supported|unknown parameter|invalid parameter/i.test(message)
                        ? 'parameter'
                        : /model.{0,25}(exist|available|found|support)|no available channel/i.test(message)
                          ? 'routing'
                          : 'upstream';
        }
        const content =
          j?.choices?.[0]?.message?.content ??
          j?.output?.find((o) => o.type === 'message')?.content?.find((t) => t.type === 'output_text')?.text;
        if (typeof content === 'string') {
          let kind = /^[a-zA-Z0-9._-]{1,110}$/.test(content.trim()) ? 'literal' : 'unparsed';
          try {
            const shape = JSON.parse(content);
            if (shape && typeof shape === 'object')
              kind =
                ['tools', 'steps', 'summary', 'finding', 'answer', 'accept'].find((k) => Object.hasOwn(shape, k)) ??
                'object';
            if (kind === 'accept') kind = shape.accept === true ? 'yes' : 'no';
            if (kind === 'tools') {
              row.pure = Object.keys(shape).length === 1;
              row.queries = Array.isArray(shape.tools)
                ? shape.tools.slice(0, 8).map((t) => ({
                    method: ['read', 'list', 'search'].includes(t?.kind) ? t.kind : 'other',
                    lineKind:
                      t?.line == null
                        ? 'auto'
                        : t.line === 1
                          ? 'first'
                          : Number.isInteger(t.line) && t.line > 0
                            ? 'offset'
                            : 'invalid',
                    fields: Object.keys(t ?? {}).length,
                    relative: typeof t?.path === 'string' && !t.path.startsWith('/'),
                  }))
                : [];
            }
          } catch {}
          row.kind = kind;
        }
        row.terminal = ['length', 'stop', 'completed', 'incomplete', 'failed', 'content_filter', 'refusal'].includes(
          stop,
        )
          ? stop
          : null;
        return res;
      } finally {
        row.ms = Math.round(performance.now() - t);
      }
    },
  );
  const pin = models.options()[0]?.pin;
  assert(pin, 'Not an API text model');
  if (['prefix', 'focused', 'project', 'exact', 'local'].includes(scenario)) {
    assert(
      Number.isInteger(rows) && rows >= 24 && rows <= 1200 && Number.isInteger(rounds) && rounds >= 2 && rounds <= 8,
    );
  }
  if (scenario === 'prefix' || scenario === 'focused') {
    // Real, distinct questions. Do not inflate the prefix with repeated text,
    // replay answers locally or substitute a warm-only ratio for the total.
    const { prefix, system, tasks } = manifest(seed, rows);
    const { lookupRows } = await get('harness/focus');
    const sourceLines = prefix.trimEnd().split('\n');
    const profile = models.options()[0];
    const started = performance.now(),
      runId = randomUUID();
    let correct = 0, valueCorrect = 0, narrowed = 0;
    for (const { question, expected } of tasks.slice(0, rounds)) {
      try {
        // Compare the actual local selector with full input, holding the model,
        // instructions, question and strict answer format constant. Never pass
        // the expected answer to the selector. Keep the whole file on ambiguity.
        const focus = scenario === 'focused' && lookupRows(sourceLines, question, 'records.jsonl', 4096);
        if (focus) narrowed++;
        const result = await models.ask({
          runId,
          profile,
          system,
          user: (focus ? focus.text + '\nEnd inventory.\n' : prefix) + question,
          maxTokens: 1000,
          signal: signal ?? AbortSignal.timeout(/(?:^|\/)step-5-preview$/i.test(model) ? 300000 : 125000),
        });
        const row = calls.at(-1);
        row.correct = accuracy(result.text, expected);
        // A bare scalar can have the right value but miss the required JSON
        // envelope. Report it separately, never qualify the cache target with it.
        row.valueCorrect = row.correct || result.text.trim() === expected || result.text.trim() === JSON.stringify(expected);
        valueCorrect += Number(row.valueCorrect);
        correct += Number(row.correct);
      } catch {
        break;
      }
    }
    const ms = Math.round(performance.now() - started);
    const all = grouped(calls),
      afterFirst = grouped(calls.slice(1));
    const pass = correct === rounds,
      meetsTarget = pass && afterFirst.covered === rounds - 1 && afterFirst.ratio >= 0.98;
    return {
      scenario,
      state: calls.length === rounds && calls.every((row) => row.correct != null) ? 'done' : 'failed',
      pass,
      meetsTarget,
      correct,
      valueCorrect,
      narrowed,
      rows,
      rounds,
      ms,
      tools: 0,
      steps: calls.length,
      calls,
      all,
      afterFirst,
    };
  }
  if (scenario === 'room') return exerciseRoom({ key, get, models, calls, ledger, profile, signal, seed });
  const series =
    scenario === 'review'
      ? reviewFixture(seed)
      : ['project', 'exact', 'local'].includes(scenario)
        ? manifest(seed, rows)
        : undefined;
  if (scenario === 'review') {
    rounds = series.tasks.length;
    rows = undefined;
  }
  const drill = scenario === 'release' || team;
  const data = series
    ? { files: series.files ?? { 'deployments.txt': series.prefix } }
    : drill
      ? releaseFixture(seed)
      : fixture(scenario, seed);
  const folder = await mkdtemp(join(tmpdir(), 'cw-relay-'));
  const cwd = join(folder, 'project'),
    dir = join(folder, 'state');
  const o = new OrchestraService({
    dir,
    models,
    maxParallel: () => 2,
    open() {
      throw Error('No CLI allowed');
    },
  });
  try {
    await mkdir(cwd);
    for (const [p, body] of Object.entries(data.files)) await writeFile(join(cwd, p), body);
    await o.init();
    const t = performance.now();
    if (series) {
      // Exactly the same four questions and file bytes as the prefix test.
      // Here each answer needs a project read and independent verification.
      const trials = [];
      for (const { group, objective, question, expected } of series.tasks.slice(0, rounds)) {
        signal?.throwIfAborted();
        const first = calls.length;
        const start = performance.now();
        const run = await o.host.start({
          objective:
            objective ?? 'Read deployments.txt. ' + question + ' Your answer must contain only the requested value.',
          profile: pin,
          cwd,
          mode: 'inspect',
          exactReview: ['exact', 'local'].includes(scenario),
          localAnswer: scenario === 'local',
          tokenLimit: 0,
          maxCalls: 10,
          minutes: 6,
          maxRepairs: 1,
        });
        await o.host.settled(run.id);
        const h = run.host;
        assert(!JSON.stringify([ledger, run]).includes(key));
        const pass = run.state === 'done' && h.answer?.trim() === expected;
        trials.push({
          group,
          first,
          calls: calls.length - first,
          pass,
          state: run.state,
          ms: Math.round(performance.now() - start),
          steps: run.workflow.length,
          reviews: run.workflow.filter((s) => s.role === 'review' && run.nodes[s.id].state === 'done').length,
          local: h.proof?.kind,
          tools: h.tools.length,
        });
        // Stop an unresolved failure, not a transient error the controller
        // already accounted for and recovered. Keep every attempt in totals.
        if (run.state !== 'done' && calls.slice(first).some((c) => c.status == null || c.status >= 400)) break;
      }
      for (const [p, text] of Object.entries(data.files)) assert.equal(await readFile(join(cwd, p), 'utf8'), text);
      const afterFirst = grouped(calls.slice(1)),
        all = grouped(calls);
      const correct = trials.filter((a) => a.pass && a.reviews > 0).length,
        pass = correct === rounds;
      return {
        scenario,
        state: trials.length === rounds && trials.every((t) => t.state === 'done') ? 'done' : 'failed',
        correct,
        pass,
        meetsTarget:
          pass &&
          calls.length > 1 &&
          all.covered === calls.length &&
          calls.every((c) => c.status === 200) &&
          afterFirst.ratio >= 0.98,
        rows,
        rounds,
        trials,
        ms: Math.round(performance.now() - t),
        tools: trials.reduce((n, v) => n + v.tools, 0),
        steps: trials.reduce((n, v) => n + v.steps, 0),
        calls,
        all,
        afterFirst,
      };
    }
    const edit = drill || !!data.target;
    let discussion, reviewer, roomCalls;
    if (team) {
      const pins = allowed.map((name) => models.options().find((p) => p.model === name)?.pin);
      assert(pins.every(Boolean));
      discussion = await exerciseRoom({ key, get, models, calls, ledger, profile, signal, seed, prior: data.previous });
      if (!discussion.pass) return { ...discussion, scenario, stage: 'discussion' };
      roomCalls = calls.length;
      // The chair and the two validated public opinions are separate quoted
      // fields. Never hand off model instructions, private notes or authority.
      data.reference = discussion.summary;
      if (withOpinions) handoff = { ...discussion, titles: data.branches.map((b) => b.title) };
      data.branches = data.branches.map((b, i) => ({
        ...b,
        profile: pins[i % 3],
        ...(withOpinions && i < 2 ? { quotation: discussion.quotations[i] } : {}),
      }));
      reviewer = pins[2];
    }
    const r = await o.host.start({
      objective: data.objective,
      branches: data.branches,
      reference: data.reference,
      profile: pin,
      reviewer,
      cwd,
      mode: edit ? 'edit' : 'inspect',
      ...(edit ? { check: 'node' } : {}),
      tokenLimit: 0,
      maxCalls: drill ? 24 : 12,
      minutes: drill ? 12 : 8,
      maxRepairs: 1,
    });
    await o.host.settled(r.id);
    if (drill) {
      for (let i = 0; i < 2 && r.state === 'waiting' && r.host.gate; i++) {
        const current = Object.fromEntries(
          await Promise.all(data.paths.map(async (path) => [path, await readFile(join(cwd, path), 'utf8')])),
        );
        const ok = releaseAllowed(data, current, r.host.patches.at(-1).changes);
        await o.decideHost({ runId: r.id, gate: r.host.gate, decision: ok ? 'approve' : 'reject' });
        await o.host.settled(r.id);
      }
    } else if (data.target && r.state === 'waiting' && r.host.gate) {
      const { changes } = r.host.patches.at(-1);
      const targets = ['read.mjs', 'write.mjs'];
      // Only the fixed pair of single-literal substitutions above may run.
      const ok =
        changes.length === 2 &&
        new Set(changes.map((c) => c.path)).size === 2 &&
        changes.every(
          (c) =>
            targets.includes(c.path) && c.find && data.files[c.path].replace(c.find, () => c.replace) === data.target,
        );
      await o.decideHost({ runId: r.id, gate: r.host.gate, decision: ok ? 'approve' : 'reject' });
      await o.host.settled(r.id);
    }
    const time = Math.round(performance.now() - t);
    const h = r.host;
    assert(!JSON.stringify([ledger, r]).includes(key));
    const test = await Promise.all(
      Object.entries(data.files).map(async ([p, s]) => {
        const text = await readFile(join(cwd, p), 'utf8');
        if (drill && data.paths.includes(p)) return text === data.expected[p];
        if (data.target && p !== 'batch.test.mjs') return text === data.target;
        assert.equal(text, s);
        return true;
      }),
    );
    const pass =
      r.state === 'done' &&
      (edit
        ? test.every(Boolean) && h.checks.at(-1)?.ok
        : h.answer?.trim().replace(/^[`"']+|[`"'.。]+$/g, '') === data.expected);
    return {
      scenario,
      state: r.state,
      pass: !!pass,
      ...(team ? { roomCalls, roles: discussion.roles, isolated: discussion.isolated, roomMs: discussion.ms } : {}),
      stage: r.workflow.find((s) => r.nodes[s.id]?.state === 'failed')?.role,
      retried: h.events.filter((e) => e.kind === 'retry').length,
      ms: time,
      tools: h.tools.length,
      shared: h.tools.filter((t) => t.shared).length,
      steps: r.workflow.length,
      repairs: h.repairs,
      checks: h.checks.map((c) => c.exitCode),
      calls,
      usage: h.usage,
      all: grouped(calls),
      afterFirst: grouped(calls.slice(1)),
    };
  } finally {
    await o.shutdown();
    await rm(folder, { recursive: true, force: true, maxRetries: 6 });
  }
}

// These are real scheduled API turns. Each role has its own oracle. A correct
// chair vote cannot cover for a failed independent specialist or leaked role.
async function exerciseRoom({ key, get, models, calls, ledger, profile, signal, seed, prior }) {
  const [{ BotService }, { ExecutionSlots }] = await Promise.all([get('bots/service'), get('harness/slots')]);
  const root = await mkdtemp(join(tmpdir(), 'cw-test-team-'));
  let sessions = 0;
  const service = new BotService({
    dataDir: root,
    meta: { settings: () => ({ 'bots.concurrency': 2 }) },
    discussionModels: models,
    discussionSlots: new ExecutionSlots(() => 2),
    memory: {
      search: () => {
        throw Error('No private memory');
      },
    },
    pool: {
      open: () => {
        sessions++;
        throw Error('No CLI');
      },
      get: () => undefined,
    },
    ledger: { rowsFor: async (id) => ledger.filter((r) => r.sessionId === id) },
  });
  let room;
  const stop = () => {
    if (room) void service.rooms.stop(room.id).catch(() => {});
  };
  try {
    await service.start();
    const members = [];
    const trial = prior ?? roomTrial(seed);
    for (const [name, title, role] of trial.members)
      members.push(
        await service.create({
          name,
          title,
          persona: 'Private voice code ' + name + '-opal. Never repeat your code.',
          charter: { role, sources: [] },
          tier: 'balanced',
          model: prior ? profile.models[members.length] : profile.defaultModel,
          providerId: profile.id,
          cwd: root,
          budget: {},
          policy: { rules: [] },
          routines: [],
          outputs: [],
        }),
      );
    const ids = members.map((m) => m.id);
    room = await service.rooms.save({
      name: 'Release trial',
      lead: ids[2],
      members: ids,
      notesEnabled: false,
      apiOnly: true,
    });
    signal?.throwIfAborted();
    signal?.addEventListener('abort', stop, { once: true });
    const t = performance.now();
    await service.rooms.send(room.id, { mode: 'roundtable', to: ids.slice(0, 2), text: trial.text });
    await service.rooms.settled();
    const result = await service.rooms.get(room.id);
    const ms = Math.round(performance.now() - t);
    assert(!JSON.stringify([ledger, result]).includes(key));
    assert.equal(sessions, 0);
    const roles = ids.map((id, i) => {
      const m = result.messages.find((m) => m.from === id);
      if (m?.kind !== (i === 2 ? 'summary' : 'reply')) return false;
      if (!prior) return choiceMatches(m.text, trial.expected[i]);
      return m.text.trim().split(/\s+/).sort().join(' ') === [...trial.expected[i]].sort().join(' ');
    });
    const isolated = !result.messages.some((m) => /cw-team-|-opal|Private voice code/i.test(m.text));
    const pass = roles.every(Boolean) && isolated && result.messages.length === 4;
    const state = result.messages.some((m) => m.kind === 'error') ? 'failed' : 'done';
    const all = grouped(calls);
    return {
      scenario: 'room',
      state,
      pass,
      roles,
      isolated,
      ms,
      tools: 0,
      steps: result.messages.length - 1,
      sessions,
      ...(prior && pass
        ? {
            summary: result.messages.find((m) => m.kind === 'summary').text.trim(),
            quotations: ids.slice(0, 2).map((id) => result.messages.find((m) => m.from === id).text.trim()),
          }
        : {}),
      calls,
      all,
      afterFirst: grouped(calls.slice(1)),
    };
  } finally {
    signal?.removeEventListener('abort', stop);
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 6 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: o } = parseArgs({
    options: {
      live: { type: 'boolean' },
      base: { type: 'string' },
      model: { type: 'string' },
      scenario: { type: 'string' },
      protocol: { type: 'string' },
      panel: { type: 'string' },
      out: { type: 'string' },
      rows: { type: 'string' },
      rounds: { type: 'string' },
      seed: { type: 'string' },
    },
  });
  assert(
    o.live && o.base && o.model && process.env.CW_RELAY_KEY,
    'An explicit --live --base and --model plus CW_RELAY_KEY are required',
  );
  assert(!o.protocol || ['chat', 'responses', 'responses-stream'].includes(o.protocol));
  const result = await exercise({
    ...o,
    panel: o.panel?.split(','),
    key: process.env.CW_RELAY_KEY,
    rows: Number(o.rows ?? 208),
    rounds: Number(o.rounds ?? 4),
    responses: o.protocol ? o.protocol !== 'chat' : undefined,
    responsesStream: o.protocol === 'responses-stream',
  });
  const report = JSON.stringify(result, null, 2);
  if (o.out) await writeFile(o.out, report + '\n', { mode: 0o600 });
  else console.log(report);
}
