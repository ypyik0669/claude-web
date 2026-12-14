// Run from the source root after npm run build:all. Uses only the built modules and Node.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
const load = (name) => import(pathToFileURL(resolve('server/dist', name + '.js')));
const { ResponsesReader, completedText, responsesTestBody } = await load('providers/responses');
const { gptPersistence } = await load('models/catalog');
const { codexReported } = await load('agents/reported-models');
const { PersistentTurn } = await load('runtime/persistent');
const { DisplayStream } = await load('ws/display-stream');
const { schedule } = await load('harness/kernel');
const { WASM, SOURCE } = await load('harness/kernel.generated');
const { lookupRows } = await load('harness/focus');
const passed = [];
const check = async (name, fn) => {
  await fn();
  passed.push(name);
};
const model = 'gpt-6.3-astra';
await check('responses-stream-only', () => {
  const probe = responsesTestBody(model);
  assert.equal(probe.stream, true);
  assert.equal(probe.store, false);
  const data = {
    type: 'response.completed',
    response: {
      status: 'completed',
      output: [
        { type: 'reasoning', summary: [] },
        { type: 'message', content: [{ type: 'output_text', text: '明天☕️' }] },
      ],
    },
  };
  const parser = new ResponsesReader();
  const text = ': keepalive\r\n\r\nevent: response.completed\r\ndata: ' + JSON.stringify(data) + '\r\n\r\n';
  for (const b of Buffer.from(text)) parser.feed(Uint8Array.of(b));
  assert.equal(completedText(parser.finish()), '明天☕️');
});
await check('reject-truncated-tools', () => {
  const parser = new ResponsesReader();
  parser.feed(
    Buffer.from(
      'event: response.output_item.added\ndata: {"output_index":0,"item":{"type":"function_call"}}\n\ndata: [DONE]\n\n',
    ),
  );
  assert.throws(() => parser.finish(), /unfinished/);
});
await check('parallel-tool-stream', async () => {
  const { ResponsesStreamParser } = await load('gateway/openai-responses');
  const parser = new ResponsesStreamParser();
  const push = (frame) => parser.feed({ data: JSON.stringify(frame) });
  const open = (id, output_index) => ({
    type: 'response.output_item.added',
    output_index,
    item: { type: 'function_call', id, call_id: 'call_' + id, name: 'score', arguments: '' },
  });
  const args = (item_id, delta) => ({ type: 'response.function_call_arguments.delta', item_id, delta });
  const end = { type: 'response.completed', response: { status: 'completed' } };
  for (const f of [open('a', 0), open('b', 1), args('a', '{"name":'), args('b', '{"name":"西"}'), args('a', '"东"}')]) {
    assert(!push(f).some((e) => e.t === 'tool' || e.t === 'args'));
  }
  assert.deepEqual(
    push(end).filter((e) => e.t === 'tool' || e.t === 'args'),
    [
      { t: 'tool', id: 'call_a', name: 'score' },
      { t: 'args', json: '{"name":"东"}' },
      { t: 'tool', id: 'call_b', name: 'score' },
      { t: 'args', json: '{"name":"西"}' },
    ],
  );
  assert(parser.terminalReceived);
  assert.deepEqual(parser.end(), []);
});
await check('reject-invalid-tool-snapshots', () => {
  const item = { type: 'function_call', call_id: 'c', name: 'score', arguments: '{}' };
  for (const output of [[item, item], [{ ...item, arguments: '{' }], [{ ...item, status: 'incomplete' }]]) {
    assert.throws(() => {
      const p = new ResponsesReader();
      p.feed(Buffer.from(JSON.stringify({ status: 'completed', output })));
      p.finish();
    });
  }
});
await check('lossless-tool-identifiers', async () => {
  const R = await load('gateway/openai-responses');
  const C = await load('gateway/openai-chat');
  const args = '{"tickets":[9007199254740993,-9223372036854775808,18446744073709551615],"n":2,"label":"9007199254740993"}';
  const item = { type: 'function_call', call_id: 'ct', name: 'FindTickets', arguments: args };
  const ir = R.parseResponse({ status: 'completed', output: [item] });
  const reply = C.renderResponse(ir, model).choices[0].message;
  assert.equal(reply.tool_calls[0].function.arguments, args);
  assert.equal(R.irEvents(ir).find(e => e.t === 'args')?.json, args);
  const next = R.renderRequest(C.parseRequest({ model, messages: [reply] }));
  assert.deepEqual(next.input, [item]);
  assert.throws(() => R.parseResponse({ output: [{ ...item, arguments: '90071992547409931234' }] }));
});
await check('hosted-local-routing', () => {
  const p = { type: 'openai', baseUrl: 'https://api.openai.com/v1' };
  assert.equal(gptPersistence(p, model), 'hosted');
  assert.equal(gptPersistence({ ...p, baseUrl: 'https://relay.invalid/v1' }, model), 'local');
  assert.equal(gptPersistence({ ...p, cacheShim: false }, model), 'local');
  assert.equal(gptPersistence(p, 'text-embedding-3-small'), undefined);
});
await check('codex-native-capabilities', () => {
  const [first, second] = codexReported([
    { model, supportedReasoningEfforts: ['max', 'ultra', 'persistent', 'unknown'] },
    { model: 'older', supportedReasoningEfforts: ['high'] },
  ]);
  assert.deepEqual(first.supportedEffortLevels, ['max', 'ultra', 'persistent']);
  assert.deepEqual(second.supportedEffortLevels, ['high']);
});
await check('stop-resume-and-interrupt', async () => {
  const turn = new PersistentTurn(() => 'local');
  const end = (msg = 'I will finish the tests.') =>
    turn.stop({ hook_event_name: 'Stop', last_assistant_message: msg, prompt_id: 'turn' }, null, {
      signal: new AbortController().signal,
    });
  turn.begin('turn');
  assert.equal((await end()).decision, 'block');
  assert.deepEqual(await end(), {});
  turn.progress();
  assert.deepEqual(await end('请先确认操作。'), {});
  turn.cancel();
  assert.deepEqual(await end(), {});
});
await check('rust-kernel', async () => {
  const code = await readFile(resolve('server/harness-kernel/lib.rs'), 'utf8');
  assert.equal(createHash('sha256').update(code.replaceAll('\r\n', '\n')).digest('hex'), SOURCE);
  const native = new WebAssembly.Module(Buffer.from(WASM, 'base64'));
  assert.deepEqual(WebAssembly.Module.imports(native), []);
});
await check('graph-join-and-failure', () => {
  const row = (id, dependsOn = [], state = 'pending') => ({ id, dependsOn, state, access: 'normal' });
  const rows = [row('joint', ['a', 'b']), row('a', ['start']), row('b', ['start']), row('start', [], 'done')];
  assert.deepEqual(
    schedule(rows, 2).rows.map((x) => x.action),
    ['hold', 'dispatch', 'dispatch', 'hold'],
  );
  rows[1].state = 'failed';
  rows[2].state = 'done';
  assert.equal(schedule(rows, 2).state, 'failed');
  assert.equal(schedule(rows, 2).rows[0].action, 'skip');
});
await check('recover-duplicate-evidence', () => {
  const table = Array.from({ length: 42 }, (_, i) => JSON.stringify({ id: 'srv-' + (100 + i), value: 'v' + i }));
  const evidence = lookupRows(['header', ...table, table[22]], '查找 srv-122 对应的值', 'services.txt', 3800);
  assert.equal(evidence.text.match(/"srv-122"/g).length, 2);
  assert(!evidence.text.includes('srv-137'));
});
await check('four-session-display', () => {
  const packets = [];
  const push = (p) => packets.push(p);
  const d = new DisplayStream(push, push);
  const ids = ['A', 'B', 'C', 'D'];
  const refs = Object.fromEntries(ids.map((id) => [id, '']));
  for (let n = 0; n < 300; n++)
    for (const sessionId of ids) {
      const text = sessionId + n + '✓';
      refs[sessionId] += text;
      const e = {
        kind: 'session.event',
        sessionId,
        message: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text },
          },
        },
      };
      if (!d.enqueue(e)) push(e);
    }
  d.barrier();
  const merged = Object.fromEntries(ids.map((id) => [id, '']));
  for (const p of packets)
    for (const e of p.type === 'display' ? p.events : [p]) merged[e.sessionId] += e.message.event.delta.text;
  assert.deepEqual(merged, refs);
  assert(packets.some((x) => x.type === 'display'));
  d.dispose();
});
console.log(JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version, passed }));
