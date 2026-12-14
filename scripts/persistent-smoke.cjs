// Exercise Quick Connect and a full foreground turn against a loopback Responses-only relay.
// No real API key, network model, login, or real HOME. --codex also exercises an installed Codex CLI.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { parseArgs } = require('node:util');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const demo = require('./lib/demo.cjs');
const { values: opts } = parseArgs({ options: {
  preview: { type: 'boolean' }, codex: { type: 'boolean' }, source: { type: 'boolean' }, verbose: { type: 'boolean' },
  memory: { type: 'boolean' }, // wait for the actual idle sweep on four isolated conversations
  lang: { type: 'string', default: 'zh' }, ui: { type: 'boolean' }, out: { type: 'string' },
} });

const home = demo.tmpHome('cw-persistent-');
const project = path.join(home, 'paper-lantern');
const models = ['gpt-6.3-astra', 'gpt-6.1-sol', 'gpt-6-astra'];
const key = opts.preview ? 'local-fixture-only' : randomBytes(24).toString('hex');
const calls = [];
const pending = "I'll continue testing the remaining change.";
const blocked = 'I need your approval before I continue. Should I proceed?';
const marker = 'CW-iteration-check';
let serial = 0, srv, c;
let answer = () => 'OK';

function emit(res, id, model, text) {
  let n = 0;
  function event(type, data) {
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number: n++, ...data }) + '\n\n');
  }
  const base = { id: 'resp_' + id, model, created_at: Math.floor(Date.now()/1000), object: 'response' };
  const item = { id: 'msg_' + id, type: 'message', role: 'assistant' };
  const part = { type: 'output_text', text, annotations: [] };
  const output = { ...item, status: 'completed', content: [part] };
  const position = { item_id: item.id, output_index: 0, content_index: 0 };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  event('response.created', { response: { ...base, status: 'in_progress', output: [] } });
  event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
  event('response.content_part.added', { ...position, part: { ...part, text: '' } });
  event('response.output_text.delta', { ...position, delta: text });
  event('response.output_text.done', { ...position, text });
  event('response.content_part.done', { ...position, part });
  event('response.output_item.done', { output_index: 0, item: output });
  event('response.completed', { response: { ...base, output: [output], status: 'completed',
    usage: { input_tokens: 70, input_tokens_details: { cached_tokens: 16 }, output_tokens: 19, total_tokens: 89 } } });
  res.end();
}

const relay = http.createServer(async (req, res) => {
  const json = (code, data) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  const checkUi = opts.ui && req.headers.authorization === 'Bearer sk-fixture-only';
  const cancelled = opts.ui && req.headers.authorization === 'Bearer sk-delay-fixture';
  if (!checkUi && !cancelled && req.headers.authorization !== 'Bearer ' + key) return json(401, {});
  if (cancelled) {
    assert.equal(req.method, 'GET', 'after Cancel the wizard must not start the second probe');
    await demo.sleep(550);
  }
  if (req.url === '/v1/models') return json(200, { data: models.map(id => ({ id, object: 'model' })) });
  let body = '';
  for await (const chunk of req) body += chunk;
  const b = JSON.parse(body || '{}');
  const main = body.includes(marker);
  const record = { path: req.url, model: b.model, main, stream: b.stream, effort: b.reasoning?.effort,
    local: /仅本轮开启持续执行|Persistent mode is on/.test(body), sentinel: b.reasoning?.effort === 'disabled',
    clock: b.tools?.some(t => t.type === 'clock') || !!b.reasoning?.experimental };
  calls.push(record);
  if (opts.verbose) console.log(record);
  if (req.url !== '/v1/responses') return json(404, { error: { message: 'Responses only' } });
  if (!b.stream || record.clock || record.sentinel) return json(400, { error: { message: 'streaming required, clock and sentinel unsupported' } });
  const text = main ? answer(body) : 'OK';
  if (text == null) {
    res.on('close', () => { record.cancelled = true; });
    return; // hang until the user presses Stop
  }
  emit(res, ++serial, b.model, text);
});
relay.keepAliveTimeout = 300_000;

async function waitFor(fn, message) {
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    const result = fn();
    if (result) return result;
    await demo.sleep(40);
  }
  throw new Error('timeout: ' + message);
}
async function exercise(providerId, agent) {
  const { sessionId } = await c.req({ kind: 'session.open', params: {
    agent, providerId, model: models[0], cwd: project, permissionMode: 'default', effort: 'persistent',
  } });
  const events = (from = 0) => c.events.slice(from).filter(e => e.sessionId === sessionId);
  await waitFor(() => {
    const failed = events().find(e => e.kind === 'session.state' && e.state === 'error');
    if (failed) throw new Error(failed.error ?? 'startup failed');
    return events().some(e => e.kind === 'session.state' && e.state === 'idle');
  }, 'startup');
  const { info } = await c.req({ kind: 'session.info', sessionId });
  assert.equal(info.effort, 'persistent', agent + ' unexpectedly left Persistent');
  assert.equal(info.providerId, providerId);
  async function turn(replies) {
    let count = 0;
    answer = () => replies[count++] ?? 'Unexpected continuation';
    const before = calls.length, from = c.events.length;
    await c.req({ kind: 'session.send', params: { sessionId, text: marker + ' ' + from } });
    const result = await waitFor(() => events(from).find(e => e.kind === 'session.event' && e.message.type === 'result'), 'turn');
    assert.equal(result.message.is_error, false, result.message.result);
    const hits = calls.slice(before).filter(e => e.main);
    assert.ok(hits.every(h => h.path === '/v1/responses' && h.model === models[0] && h.stream && !h.clock && !h.sentinel));
    assert.equal(hits.length, replies.length, 'wrong number of foreground calls: ' + JSON.stringify(hits));
    const messages = events(from).filter(e => e.message?.type === 'assistant').flatMap(e => e.message.message.content.map(p => p.text));
    assert.ok(messages.includes(replies.at(-1)), JSON.stringify(messages));
    return hits;
  }
  if (agent === 'claude') {
    const first = await turn([pending, 'OK']);
    assert.ok(first.every(h => h.local));
    await turn([pending, pending]);
    await turn([blocked]);
    await turn(['OK']);
  } else {
    const hits = await turn(['OK']);
    assert.ok(hits.every(h => !h.local));
  }
  await c.req({ kind: 'session.setEffort', sessionId, effort: 'high' });
  const ordinary = await turn([pending]);
  if (agent === 'codex') assert.equal(ordinary[0].effort, 'high');
  await c.req({ kind: 'session.setEffort', sessionId, effort: 'persistent' });
  const from = c.events.length, first = calls.length;
  const attempts = () => calls.slice(first).filter(r => r.main);
  // Interrupt Claude during a follow-up, and Codex during its native turn.
  const expected = agent === 'claude' ? 2 : 1;
  answer = () => attempts().length < expected ? pending : null;
  await c.req({ kind: 'session.send', params: { sessionId, text: marker + ' stop ' + from } });
  await waitFor(() => attempts().length >= expected, 'hanging foreground request');
  await c.req({ kind: 'session.interrupt', sessionId });
  await waitFor(() => events(from).some(e => e.kind === 'session.event' && e.message.type === 'result'), 'interrupted turn');
  await waitFor(() => attempts()[expected - 1]?.cancelled, 'upstream disconnect');
  assert.equal(attempts().length, expected, 'Stop did not prevent a retry');
  await c.req({ kind: 'session.close', sessionId });
  console.log(agent + ': Persistent, Stop boundary and fixed effort passed');
}

async function main() {
  fs.mkdirSync(project);
  fs.mkdirSync(path.join(home, '.codex'));
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  srv = await demo.startServer(home, { lang: opts.lang, fromSource: opts.source, settings: {
    'ui.promptSuggestions': false, onboarded: true, 'ui.movedNoticeSeen': true, 'ui.hint.longPress': true, 'network.proxy': 'off',
  }, env: {
    CFFIXED_USER_HOME: home, CODEX_HOME: path.join(home, '.codex'), NO_PROXY: '127.0.0.1,localhost',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0',
  } });
  c = demo.client(srv.port, srv.token);
  await c.ready;
  if (process.platform === 'darwin') assert.equal((await c.req({ kind: 'secrets.status' })).scheme, 'plain', 'Test credentials must stay off the OS keychain');
  await c.req({ kind: 'workspaces.add', path: project });
  const provider = { name: 'Jarvis AI', type: 'openai', apiKey: key, defaultModel: models[0],
    baseUrl: 'http://127.0.0.1:' + relay.address().port + '/v1' };
  const probe = await c.req({ kind: 'providers.probe', provider });
  assert.ok(probe.ok && probe.chat?.status === 404 && probe.responses?.ok && probe.responsesOnly && probe.responsesStream, probe.error);
  const saved = await c.req({ kind: 'providers.upsert', provider: { ...provider, models: probe.models,
    cacheShim: true, responsesApi: true, responsesOnly: probe.responsesOnly, responsesStream: probe.responsesStream } });
  const again = await c.req({ kind: 'providers.probe', id: saved.id });
  assert.ok(again.ok && !again.chat && again.responsesOnly && again.responsesStream);
  assert.equal(calls.filter(r => r.path === '/v1/chat/completions').length, 1);
  console.log('Responses-only: discovered, saved and re-tested');
  if (opts.memory) {
    return require('./lib/memory-fixture.cjs')({
      c, pid: srv.server.pid, project, marker, model: models[0], providerId: saved.id, waitFor,
      reply: fn => { answer = fn; },
    });
  }
  if (opts.preview || opts.ui) {
    await c.req({ kind: 'settings.set', key: 'defaultProviderId', value: saved.id });
  }
  if (opts.ui) {
    const env = { ...process.env, HOME: home, USERPROFILE: home, STUDIO_URL: srv.url, STUDIO_RELAY: provider.baseUrl,
      STUDIO_OUT: opts.out ? path.resolve(opts.out) : '', STUDIO_EFFORT: opts.codex ? 'codex' : 'gpt' };
    delete env.ELECTRON_RUN_AS_NODE;
    const app = spawn(require('electron'), [require.resolve('./studio-smoke.cjs'), ...require('./lib/test-keychain.cjs').testElectronFlags],
      { env, stdio: 'inherit', windowsHide: true });
    const timeout = setTimeout(() => app.kill(), 75_000);
    try { assert.equal((await once(app, 'exit'))[0], 0); }
    finally { clearTimeout(timeout); }
  }
  if (opts.preview) {
    console.log(provider.baseUrl);
    console.log(srv.url);
    await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]);
    return;
  }
  await exercise(saved.id, 'claude');
  if (opts.codex) await exercise(saved.id, 'codex');
}
main().catch(e => {
  console.error(e);
  if (opts.verbose) console.error(srv?.log().slice(-1500));
  process.exitCode = 1;
}).finally(async () => {
  c?.ws.close();
  await demo.stopServer(srv?.server);
  relay.close();
  relay.closeAllConnections();
  // Child processes can finish writing their last history files as the server exits.
  await fs.promises.rm(home, { force: true, recursive: true, maxRetries: 6, retryDelay: 100 });
});
