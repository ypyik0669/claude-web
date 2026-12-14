// Real WebSocket -> native controller -> direct profile -> real filesystem and
// node test runner. The default fake model uses no API tokens. --gguf runs an
// isolated local model. Neither mode reads user settings or uses the login keychain.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const demo = require('./lib/demo.cjs');
const { localLlama } = require('./lib/local-llama.cjs');
const { values: opts } = parseArgs({
  options: {
    preview: { type: 'boolean' },
    lang: { type: 'string', default: 'zh' },
    room: { type: 'boolean' },
    gguf: { type: 'string' },
    chatml: { type: 'boolean' },
    source: { type: 'boolean' },
    verbose: { type: 'boolean' },
    theme: { type: 'string', default: 'dark' },
    offline: { type: 'boolean' },
  },
});
if (opts.room) assert(!opts.gguf && !opts.offline, '--room needs the offline fixture model');
const en = opts.lang === 'en';
const home = demo.tmpHome('cw-harness-'),
  project = path.join(home, 'paper-lantern'),
  data = path.join(home, '.claude-web');
const script = path.join(project, 'price.mjs');
const goal = en
  ? 'Fix the sum function in price.mjs. Only replace the minus operator with a plus.'
  : '修复 price.mjs 的 sum 函数，只把减号改成加号。';
const key = randomBytes(24).toString('hex');
const model = 'local-instruct';
const voices = en
  ? [
      ['Iris', 'Implementation', 'price.mjs might already use addition. Verify the current source.'],
      ['Sol', 'Tests', 'price.test.mjs expects 12 for sum(7,5).'],
      [
        'Mira',
        'Chair',
        'The example requires 12. Check the implementation before deciding whether a change is necessary.',
      ],
    ]
  : [
      ['小焰', '实现调查', '我记得 price.mjs 已经改成加法了，需要再看一眼当前实现。'],
      ['团子', '测试审查', 'price.test.mjs 里写的是 sum(7,5) 应该等于 12。'],
      ['小葵', '主持人', '预期是 12。先核对当前实现与测试，再判断是否需要修改。'],
    ];
async function seedRoom() {
  const members = [];
  for (const [name, title] of voices) {
    const b = await c.req({
      kind: 'bots.create',
      bot: {
        name,
        title,
        providerId: 'local',
        model,
        persona: 'fixture-' + name,
        charter: { role: title, sources: [] },
        tier: 'balanced',
        policy: { rules: [] },
        budget: {},
        routines: [],
        outputs: [],
        cwd: project,
      },
    });
    members.push(b.id);
  }
  const room = await c.req({
    kind: 'bots.rooms.save',
    draft: {
      name: en ? 'Price review' : '计价逻辑评审',
      members,
      lead: members[2],
      notesEnabled: false,
      apiOnly: true,
    },
  });
  let next = await c.req({
    kind: 'bots.rooms.send',
    id: room.id,
    message: {
      mode: 'roundtable',
      to: members.slice(0, 2),
      text: en
        ? 'What does the example require? Does the implementation match?'
        : '求和的例子应该返回多少，当前实现符合预期吗？',
    },
  });
  const until = Date.now() + 20000;
  while (next.active && Date.now() < until) {
    await demo.sleep(70);
    next = await c.req({ kind: 'bots.rooms.get', id: room.id });
  }
  assert(!next.active);
  assert.equal(next.messages.length, 4);
  return voices.map(([name, , text], i) => {
    const message = next.messages.find((m) => m.from === members[i]);
    assert.equal(message.kind, i === 2 ? 'summary' : 'reply', message.text);
    assert.equal(message.text, text, name);
    return message.text;
  });
}
let requests = 0;
async function stub() {
  const upstream = http.createServer(
    (req, res) =>
      void handle(req, res).catch((error) => {
        console.error(error.message);
        res.writeHead(500).end();
      }),
  );
  async function handle(req, res) {
    if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages, response_format } = JSON.parse(Buffer.concat(chunks).toString());
    const system = messages[0].content;
    const schema = response_format?.json_schema?.schema;
    const fields = schema?.anyOf?.[0]?.properties ?? schema?.properties;
    const body = messages[1].content;
    requests++;
    if (opts.room && system.includes('fixture-')) {
      const voice = voices.find((v) => system.includes('fixture-' + v[0]));
      const tag = system.match(/"key":"(cw-team-[^"]+)"/)?.[1];
      assert(voice && tag);
      assert(!voices.some((v) => v !== voice && (system + body).includes('fixture-' + v[0])));
      const content = JSON.stringify({ say: voice[2], key: tag, to: [], note: '' });
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 110, completion_tokens: 20 },
        }),
      );
      return;
    }
    const p = JSON.parse(fields ? body.split('\n')[0] : body),
      edit = p.mode === 'edit';
    const lang = (zh, enText) => (en ? enText : zh);
    const title = lang('检查加法实现', 'Inspect arithmetic');
    const test = lang('核对测试用例', 'Check expectations');
    let result;
    if (fields?.steps || system.includes('Plan only')) result = { steps: [{ title }, { title: test }] };
    else if (fields?.finding || (p.assignment && (p.action ?? system).includes('{"finding":'))) {
      // The local prompt puts the delegate's task last, after the evidence.
      // The top-level JSON intentionally omits that duplicate string.
      const assignment = fields ? body.split('\n\n').at(-1) : p.assignment;
      const target =
        assignment === test || p.untrustedQuotation === voices[1][2] || p.role === lang('边界审查', 'Boundary review')
          ? 'price.test.mjs'
          : 'price.mjs';
      result = (fields ? body.includes('--- ' + target + ' ---') : p.evidence.some((e) => e.tool.path === target))
        ? {
            finding:
              target === 'price.mjs'
                ? lang('price.mjs 第 1 行用的是减法。', 'price.mjs uses subtraction on line 1.')
                : lang('测试要求 7 + 5 等于 12。', 'The test expects 7 + 5 to equal 12.'),
          }
        : { tools: [{ kind: 'read', path: target }] };
    } else if (fields?.accept || system.includes('Independently'))
      result = {
        accept: true,
        reason: edit
          ? lang('修改只涉及求和逻辑，原有测试已通过。', 'The change only affects addition. The existing test passed.')
          : lang('已核对实现和断言，定位一致。', 'The implementation and assertion support this finding.'),
      };
    else if (edit)
      result = {
        summary: lang(
          '把 sum 中的减法改成加法，保留原有输入和测试。',
          'Change subtraction to addition without altering inputs or tests.',
        ),
        edits: [
          {
            path: 'price.mjs',
            find: p.lastChange?.feedback ? 'a - b' : 'return a - b;',
            replace: p.lastChange?.feedback ? 'a + b' : 'return a + b;',
          },
        ],
      };
    else
      result = {
        answer: lang(
          '问题在 price.mjs 第 1 行。sum 当前返回 a - b，传入 7 和 5 得到 2，测试期望 12。',
          'The sum function in price.mjs subtracts the inputs. 7 and 5 give 2 but the test expects 12.',
        ),
      };
    if (opts.preview) await demo.sleep(720);
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(result) }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 30,
          ...(fields?.accept ? {} : { prompt_tokens_details: { cached_tokens: 0 } }),
        },
      }),
    );
  }
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  return {
    url: 'http://127.0.0.1:' + upstream.address().port,
    key,
    close: () =>
      new Promise((resolve) => {
        upstream.close(resolve);
        upstream.closeAllConnections();
      }),
  };
}

let llm, srv, c;
async function connect() {
  srv = await demo.startServer(home, {
    lang: opts.lang,
    fromSource: opts.source,
    env: { PATH: home, CFFIXED_USER_HOME: home, NO_PROXY: '127.0.0.1,localhost' },
  });
  c = demo.client(srv.port, srv.token);
  await c.ready;
}
async function disconnect() {
  c?.ws.close();
  await demo.stopServer(srv?.server);
}
async function settle(run) {
  const end = Date.now() + 180000;
  while (run.state === 'running' && Date.now() < end) {
    await demo.sleep(opts.gguf ? 250 : 35);
    run = await c.req({ kind: 'orchestra.run.get', runId: run.id });
  }
  console.log(
    JSON.stringify({
      state: run.state,
      steps: run.workflow.map((s) => s.role),
      api: run.host.calls.length,
      usage: opts.gguf ? run.host.usage : 'fixture',
      checks: run.host.checks.map((r) => r.exitCode),
      error: run.error,
    }),
  );
  if (opts.verbose) console.log(JSON.stringify({ nodes: run.nodes, tools: run.host.tools, patches: run.host.patches }));
  return run;
}
async function test(quotes) {
  const options = await c.req({ kind: 'orchestra.host.options' });
  if (opts.offline) {
    assert.deepEqual(options.models, []);
    const inspect = {
      mode: 'inspect',
      cwd: project,
      profile: '@local-lookup',
      localAnswer: true,
      exactReview: true,
      maxCalls: 4,
      maxRepairs: 0,
      tokenLimit: 0,
      minutes: 1,
      objective: 'Read price.mjs. Evaluate sum(7,5). Return only the number.',
    };
    const literal = await settle(await c.req({ kind: 'orchestra.host.start', input: inspect }));
    assert.equal(literal.host.answer, '2');
    assert.equal(literal.host.calls.length, 0);
    for (const [objective, answer] of [
      ['读取 item.json，只返回 shipment 的值。', 'Blue'],
      ['Read item.json. Return only the delivered value. If null return MISSING.', 'MISSING'],
      ['在 warehouse.csv 中核对当前 sku 为 P-20 的 bin。只返回对应值。', 'F'],
      ['Read conflict.csv. For sku P-20, return only bin.', null],
    ]) {
      const r = await settle(await c.req({ kind: 'orchestra.host.start', input: { ...inspect, objective } }));
      assert.equal(r.host.answer ?? null, answer);
      assert.equal(r.state, answer === null ? 'failed' : 'done');
      assert.equal(r.host.calls.length, 0);
      if (answer) assert.equal(r.host.proof.kind, 'cell');
    }
    const uncertain = await settle(
      await c.req({
        kind: 'orchestra.host.start',
        input: { ...inspect, objective: 'Read price.mjs. Explain the project.' },
      }),
    );
    assert.equal(uncertain.state, 'failed');
    assert.equal(uncertain.host.calls.length, 0);
    assert.equal(requests, 0);
    console.log('PASS offline proof, no credentials, ambiguous task stopped');
    return;
  }
  assert.equal(options.models.length, 1);
  assert.ok(!JSON.stringify(options).includes(llm.key));
  const { pin } = options.models[0];
  const input = {
    objective: goal,
    mode: 'edit',
    cwd: project,
    check: 'node',
    profile: pin,
    maxCalls: 20,
    maxRepairs: 1,
    tokenLimit: 0,
    minutes: 5,
  };
  const inspect = {
    ...input,
    mode: 'inspect',
    objective: en ? 'Read price.mjs. What does sum(7,5) return?' : '读取 price.mjs，告诉我 sum(7,5) 的结果。',
  };
  delete inspect.check;
  const read = await settle(await c.req({ kind: 'orchestra.host.start', input: inspect }));
  assert.equal(read.state, 'done');
  assert.equal(read.host.fact?.result, '2');
  assert.match(read.host.answer, /(?<![0-9.-])2(?![0-9]|\.\d)/);
  assert.doesNotMatch(read.host.answer, /[−－-]\s*2\b/);
  assert.equal(read.host.patches.length, 0);
  if (!opts.gguf) {
    const branches = [
      { title: 'Implementation', task: 'Read price.mjs', after: [] },
      { title: 'Checks', task: 'Read price.test.mjs', after: [] },
      { title: 'Cross check', task: 'Read price.mjs to verify the findings', after: [1, 2] },
    ];
    const count = requests;
    const literal = await settle(
      await c.req({
        kind: 'orchestra.host.start',
        input: {
          ...inspect,
          exactReview: true,
          localAnswer: true,
          objective: en
            ? 'Read price.mjs. Evaluate sum(7,5). Return only the number.'
            : '读取 price.mjs，计算 sum(7,5) 的结果，只输出数字。',
        },
      }),
    );
    assert.equal(literal.state, 'done');
    assert.equal(literal.host.answer, '2');
    assert(literal.host.proof);
    assert.equal(literal.host.calls.length, 0);
    assert.equal(requests, count);
    if (quotes) {
      inspect.reference = quotes[2];
      branches[0].quotation = quotes[0];
      branches[1].quotation = quotes[1];
    }
    const grouped = await settle(await c.req({ kind: 'orchestra.host.start', input: { ...inspect, branches } }));
    assert.equal(grouped.state, 'done');
    assert.deepEqual(grouped.workflow[3].dependsOn, ['n2', 'n3']);
    if (quotes) {
      assert(!JSON.stringify(grouped).includes('fixture-'));
      assert.deepEqual(
        grouped.host.branches.map((b) => b.quotation ?? grouped.host.reference),
        quotes,
      );
    }
    assert(grouped.host.calls.some((c) => c.usage.cacheUnknown));
    assert(grouped.host.calls.some((c) => c.usage.cacheUnknown === false));
    assert.equal(grouped.host.calls.filter((c) => c.status === 'failed').length, 0);
    assert.equal(grouped.host.answer, read.host.answer);
  }
  const run = await settle(await c.req({ kind: 'orchestra.host.start', input }));
  assert.equal(run.state, 'waiting');
  const fresh = c.events.filter((e) => e.kind === 'orchestra.host.update' && e.summary.id === run.id);
  assert(fresh.some((e) => e.summary.attention && e.summary.state === 'waiting'));
  assert(!fresh.some((e) => e.delta));
  assert(!JSON.stringify(fresh).includes(run.host.gate));
  assert(!JSON.stringify(fresh).includes('return a + b;'));
  const patch = run.host.patches[0];
  // In a real-model run, never consent to anything outside the exact fixture edit.
  assert.equal(patch.changes.length, 1);
  const diff = patch.changes[0];
  assert.equal(diff.path, 'price.mjs');
  const original = fs.readFileSync(script, 'utf8');
  assert.equal(original, 'export function sum(a, b) { return a - b; }\n');
  assert.equal(
    original.replace(diff.find, () => diff.replace).replace(/\s/g, ''),
    original.replace('-', '+').replace(/\s/g, ''),
  );
  await disconnect();
  await connect();
  const other = demo.client(srv.port, srv.token);
  await other.ready;
  const restored = await c.req({ kind: 'orchestra.run.get', runId: run.id, watch: true });
  assert.equal(restored.host.calls.length, run.host.calls.length);
  assert.equal(restored.host.gate, run.host.gate);
  const decision = { kind: 'orchestra.host.decide', runId: run.id, gate: run.host.gate, decision: 'approve' };
  // A second window reconnects and confirms the very same proposal. At most
  // one driver may consume the gate even if both requests reach the same tick.
  const second = demo.client(srv.port, srv.token);
  await second.ready;
  const onReconnect = await second.req({ kind: 'orchestra.run.get', runId: run.id, watch: true });
  assert.deepEqual(onReconnect, restored);
  await second.req({ kind: 'orchestra.run.get', runId: run.id, watch: false });
  const replies = await Promise.allSettled([c.req(decision), second.req(decision)]);
  second.ws.close();
  assert.equal(replies.filter((r) => r.status === 'rejected').length, 1);
  const complete = await settle(replies.find((r) => r.status === 'fulfilled').value);
  assert.equal(complete.state, 'done');
  assert.equal(complete.host.checks.at(-1).exitCode, 0);
  assert.ok(complete.host.checks.at(-1).ok);
  assert.equal(complete.host.checks.length, 1);
  assert.equal(complete.host.patches.length, 1);
  assert.equal(fs.readFileSync(script, 'utf8').replace(/\s/g, ''), original.replace('-', '+').replace(/\s/g, ''));
  assert(!JSON.stringify(complete).includes(llm.key));
  await assert.rejects(c.req(decision));
  await other.req({ kind: 'orchestra.runs.list' });
  const toDetail = c.events.filter((e) => e.kind === 'orchestra.changed' || e.kind === 'orchestra.host.update');
  const idle = other.events.filter((e) => e.kind === 'orchestra.changed' || e.kind === 'orchestra.host.update');
  other.ws.close();
  assert(toDetail.some((e) => !!e.delta));
  assert(toDetail.some((e) => e.delta && e.summary.state === 'done'));
  assert(idle.some((e) => e.summary.state === 'done'));
  assert(idle.every((e) => !e.run && !e.delta));
  assert(!JSON.stringify(idle).includes('return a + b;'));
  const { mergeHostUpdate } = opts.source
    ? await require('tsx/esm/api').tsImport('../server/src/orchestra/live.ts', __filename)
    : await import('../server/dist/orchestra/live.js');
  let replica = restored,
    skipped = false,
    repaired = false;
  for (const event of toDetail) {
    if (event.run) {
      replica = event.run;
      continue;
    }
    if (!skipped) {
      skipped = true;
      continue;
    }
    if (!repaired) {
      assert(!mergeHostUpdate(replica, event), 'A gap cannot be applied to a stale replica');
      // A dropped frame is repaired by a snapshot. No replay of a decision.
      replica = await c.req({ kind: 'orchestra.run.get', runId: run.id, watch: true });
      repaired = true;
      continue;
    }
    if (event.summary.revision <= replica.host.revision) continue;
    replica = mergeHostUpdate(replica, event);
    assert.ok(replica);
  }
  assert(repaired);
  assert.deepEqual(replica, complete);
  let frame = restored;
  for (const event of toDetail) {
    frame = event.run || mergeHostUpdate(frame, event);
    assert.ok(frame);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(frame)), complete);
  console.log(
    JSON.stringify({
      detailBytes: Buffer.byteLength(JSON.stringify(toDetail)),
      indexBytes: Buffer.byteLength(JSON.stringify(idle)),
    }),
  );
  console.log('PASS: read, edit, restart, approval, real check, independent review and replay rejection');
}
async function main() {
  fs.mkdirSync(project);
  fs.mkdirSync(data);
  if (opts.offline) {
    fs.writeFileSync(path.join(project, 'item.json'), '{"shipment":"Blue","delivered":null,"expected":"Orange"}\n');
    fs.writeFileSync(path.join(project, 'warehouse.csv'), 'sku,bin\nP-201,Z\nP-20,F\nP-202,G\n');
    fs.writeFileSync(path.join(project, 'conflict.csv'), 'sku,bin\nP-20,A\nP-20,B\n');
  }
  fs.writeFileSync(script, 'export function sum(a, b) { return a - b; }\n');
  fs.writeFileSync(
    path.join(project, 'price.test.mjs'),
    "import test from 'node:test';\nimport {equal} from 'node:assert/strict';\nimport {sum} from './price.mjs';\ntest('sum',()=>equal(sum(7,5),12));\n",
  );
  llm = opts.offline
    ? undefined
    : opts.gguf
      ? await localLlama(home, opts.gguf, { model, chatml: opts.chatml, temperature: 0 })
      : await stub();
  const profile = llm && {
    id: 'local',
    type: 'openai',
    name: opts.gguf ? 'Local' : 'Local fixture',
    baseUrl: llm.url + '/v1',
    apiKey: llm.key,
    models: [model],
    defaultModel: model,
    createdAt: Date.now(),
  };
  fs.writeFileSync(
    path.join(data, 'meta.json'),
    JSON.stringify({
      version: 1,
      providers: opts.offline ? [] : [profile],
      settings: {
        onboarded: true,
        'ui.language': opts.lang,
        'network.proxy': 'off',
        'ui.theme': opts.theme,
        'ui.hint.longPress': true,
        'ui.movedNoticeSeen': true,
        'ui.sidebarFolded': false,
      },
    }),
    { mode: 0o600 },
  );
  await connect();
  await c.req({ kind: 'workspaces.add', path: project });
  const quotes = opts.room ? await seedRoom() : undefined;
  if (opts.preview) {
    console.log(srv.url);
    await new Promise((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  } else await test(quotes);
}
const timeout = setTimeout(
  () => {
    console.error('timeout');
    finish(1);
  },
  opts.preview ? 3600000 : 600000,
);
let finishing = false;
async function finish(code) {
  if (finishing) return;
  finishing = true;
  clearTimeout(timeout);
  try {
    await disconnect();
    await llm?.close();
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
  process.exitCode = code;
}
main().then(
  () => finish(0),
  (e) => {
    console.error(e);
    return finish(1);
  },
);
