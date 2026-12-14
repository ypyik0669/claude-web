// Deterministic local ACP v1 fixture. No network requests or token files.
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';

if (process.argv.includes('--version')) { console.log('1.5.30-test'); process.exit(0); }
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
const log = (data) => { if (process.env.AGY_TEST_LOG) appendFileSync(process.env.AGY_TEST_LOG, JSON.stringify(data) + '\n'); };
const scenario = process.env.AGY_TEST_CASE;
const sessionId = 'test-native-id';
let model = 'ga', mode = 'default', thought = 'Medium', prompt;
function settings() {
  const option = (id, currentValue, values) => ({ type: 'select', id, currentValue, options: values.map((value) => ({ value, name: value })) });
  return { configOptions: [
    { id: 'model', type: 'select', currentValue: model, options: [{ group: 'Google', name: 'Gemini', options: [
      { value: 'ga', name: 'Gemini A' }, { value: 'gb', name: 'Gemini B' }, { value: 'gc', name: 'Gemini C' },
    ] }] },
    option('mode', mode, ['default', 'accept-edits', 'plan', 'auto']),
    option('thought_level', thought, model === 'ga' ? ['None', 'Low', 'Medium', 'High', 'Extra', 'Max'] : ['Medium', 'High']),
  ] };
}
function finish(id, text) {
  send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
  send({ id, result: { stopReason: 'end_turn' } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params: p, result } = JSON.parse(line);
  if (id === 'approval') {
    log(result.outcome);
    finish(prompt, result.outcome.optionId || 'cancelled');
    continue;
  }
  log({ method, ...(method !== 'session/prompt' ? p : {}) });
  const fail = (code, message) => send({ id, error: { code, message } });
  if (method === 'initialize') {
    if (['AGY_ADC_AUTH', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'CLAUDE_WEB_TOKEN'].some((k) => k in process.env)) {
      fail(-32603, 'unexpected auth environment');
      continue;
    }
    send({ id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: 'fixture' },
      authMethods: [{ id: 'oauth-personal' }, { id: 'gemini-api-key' }],
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
  } else if (method === 'session/new' || method === 'session/resume') {
    if (scenario === 'login') { console.error('do not forward stderr'); fail(-32000, 'Authentication required'); }
    else if (scenario === 'gone') fail(-32002, 'Session not found');
    else if (scenario === 'legacy') send({ id, result: { sessionId, models: { currentModelId: 'ga', availableModels: [{ modelId: 'ga' }, { modelId: 'gb' }] } } });
    else send({ id, result: { sessionId, ...settings() } });
  } else if (method === 'session/set_config_option') {
    if (p.configId === 'model' && p.value === 'gc') { fail(-32602, 'model unavailable'); continue; }
    if (p.configId === 'model') { model = p.value; thought = 'Medium'; }
    if (p.configId === 'mode') mode = p.value;
    if (p.configId === 'thought_level') thought = p.value;
    send({ id, result: settings() });
  } else if (method === 'session/set_model') send({ id, result: {} });
  else if (method === 'session/prompt') {
    const text = p.prompt[0].text;
    if (!text.startsWith('permission:')) { finish(id, '模拟回答 · Test response (' + model + ')'); continue; }
    prompt = id;
    const kinds = text.includes('one-way') ? ['allow_once'] : ['allow_always', 'allow_once', 'reject_once'];
    send({ method: 'session/request_permission', id: 'approval', params: { sessionId,
      toolCall: { toolCallId: 'test-1', kind: 'execute', title: 'Echo', rawInput: { command: 'echo fixture' } },
      options: kinds.map((kind) => ({ kind, optionId: kind })) } });
  } else fail(-32601, 'unexpected method');
}
