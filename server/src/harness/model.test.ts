import { expect, it, vi } from 'vitest';
import { type LedgerEntry, type Provider } from '../protocol.js';
import { tokenCount, OutputLimit, ReasoningOnly } from './common.js';
import { directModels, profiles } from './model.js';

const fixture = (overrides: Partial<Provider> = {}) =>
  ({
    id: 'sample',
    name: 'Local',
    type: 'openai',
    baseUrl: 'http://127.0.0.1:12124/v1',
    apiKey: 'local-secret',
    defaultModel: 'test',
    createdAt: 123,
    ...overrides,
  }) satisfies Provider;
function connect(p: Provider, data: unknown) {
  let profile = p;
  const post = vi.fn(async (_: string, init: RequestInit) => (data instanceof Response ? data : Response.json(data)));
  const rows: LedgerEntry[] = [];
  const client = directModels(
    { list: () => [profile], member: () => profile },
    (r) => rows.push(r),
    post as unknown as typeof fetch,
  );
  const option = client.options()[0];
  const ask = (signal = new AbortController().signal) =>
    client.ask({ runId: 'abc', profile: option, system: 's', user: 'u', maxTokens: 700, signal });
  return {
    ask,
    post,
    rows,
    option,
    client,
    set: (p: Provider) => {
      profile = p;
    },
  };
}
it('only enrols a specific configured model, not account logins or opportunistic redirects', () => {
  for (const overrides of [
    { type: 'claude-account' },
    { type: 'gateway' },
    { runtime: 'claude' },
    { apiKey: '' },
    { defaultModel: '' },
    { baseUrl: 'http://relay.example' },
    { baseUrl: 'https://key@host' },
    { baseUrl: 'https://host/?secret=1' },
    { baseUrl: 'file:///x' },
  ] satisfies Partial<Provider>[]) {
    expect(profiles(fixture(overrides))).toEqual([]);
  }
  expect(profiles(fixture({ models: ['test', 'b', 'b'] })).map((p) => p.model)).toEqual(['test', 'b']);
});
it('pins destination across edits and never exposes credentials in the options', async () => {
  const p = fixture(),
    c = connect(p, {});
  expect(JSON.stringify(c.option)).not.toContain(p.apiKey);
  c.set({ ...p, baseUrl: 'https://other.example/v1', apiKey: 'other' });
  await expect(c.ask()).rejects.toThrow();
  expect(c.post).not.toHaveBeenCalled();
});
const cases: [Partial<Provider>, string, unknown, number][] = [
  [
    {},
    '/v1/chat/completions',
    {
      choices: [{ message: { content: 'answer', reasoning_content: 'hidden' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 17, prompt_tokens_details: { cached_tokens: 9 }, completion_tokens: 5 },
    },
    22,
  ],
  [
    { type: 'anthropic', defaultModel: 'claude-sonnet' },
    '/v1/messages',
    {
      content: [
        { type: 'thinking', thinking: 'hidden' },
        { type: 'text', text: 'answer' },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 12, cache_read_input_tokens: 5, cache_creation_input_tokens: 3, output_tokens: 2 },
    },
    22,
  ],
  [
    { defaultModel: 'gpt-5' },
    '/v1/responses',
    {
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'answer' }] }],
      status: 'completed',
      usage: { input_tokens: 19, output_tokens: 3, input_tokens_details: { cached_tokens: 6 } },
    },
    22,
  ],
  [
    { type: 'gemini' },
    '/v1/models/test:generateContent',
    {
      candidates: [{ content: { parts: [{ text: 'answer' }] }, finishReason: 'STOP' }],
      usageMetadata: {
        promptTokenCount: 15,
        cachedContentTokenCount: 7,
        candidatesTokenCount: 5,
        thoughtsTokenCount: 2,
      },
    },
    22,
  ],
];
it.each(cases)('talks directly over %s and records each bill once', async (o, path, data, n) => {
  const c = connect(fixture(o), data);
  const answer = await c.ask();
  expect(answer.text).toBe('answer');
  expect(answer.usage.unknown).toBe(false);
  expect(tokenCount(answer.usage)).toBe(n);
  expect(answer.usage.costUnknown).toBe(o.type !== 'anthropic');
  const [url, init] = c.post.mock.calls[0];
  expect(url).toBe('http://127.0.0.1:12124' + path);
  expect(init.redirect).toBe('error');
  expect(JSON.stringify(init.headers)).toContain('local-secret');
  expect(init.body).not.toContain('local-secret');
  expect(c.rows).toHaveLength(1);
  expect(c.rows[0].ok).toBe(true);
});
it('uses the terminal Responses snapshot on stream-only profiles, including usage, and refuses a broken stream', async () => {
  const p = fixture({ defaultModel: 'gpt-6.3-astra', responsesStream: true, responsesOnly: true });
  const frame = { type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }], usage: { input_tokens: 20, output_tokens: 3, input_tokens_details: { cached_tokens: 15 } } } };
  const c = connect(p, new Response('data: ' + JSON.stringify(frame) + '\n\n'));
  const answer = await c.ask();
  expect(answer.text).toBe('完成');
  expect(answer.usage).toMatchObject({ input: 5, cacheRead: 15, output: 3 });
  expect(JSON.parse(String(c.post.mock.calls[0][1].body))).toMatchObject({ stream: true, input: [{ role: 'user' }] });
  const broken = connect(p, new Response('data: {"type":"response.output_text.delta","delta":"unsafe fragment"}\n\n'));
  await expect(broken.ask()).rejects.toThrow(/完整/);
  expect(broken.rows).toHaveLength(1);
  expect(broken.rows[0].ok).toBe(false);
});
it('lowers the GLM 5.3 reasoning level only for a charged recovery, retaining the original evidence', async () => {
  const payload = { choices: [{ finish_reason: 'stop', message: { content: 'done' } }], usage: { prompt_tokens: 10, completion_tokens: 3 } };
  for (const model of ['z-ai/glm-5.3-flash', 'glm-5.3', 'glm-4', 'stepfun-ai/step-5-preview']) {
    const c = connect(fixture({ defaultModel: model }), payload);
    await c.ask();
    await c.client.ask({ runId: 'abc', profile: c.option, system: 's', user: 'u', maxTokens: 4096, signal: new AbortController().signal, recoverOutput: true });
    const [first, retry] = c.post.mock.calls.map(([, request]) => JSON.parse(String(request.body)));
    expect(first.reasoning_effort).toBeUndefined();
    expect(retry.messages).toEqual(first.messages);
    expect(retry.reasoning_effort).toBe(model.includes('glm-5.3') ? 'low' : undefined);
    expect(c.rows).toHaveLength(2);
  }
});

it('only identifies a clean stop fully accounted for by reasoning as retryable', async () => {
  const usage = {
    prompt_tokens: 200,
    completion_tokens: 23,
    completion_tokens_details: { reasoning_tokens: 23 },
    total_tokens: 223,
  };
  for (const item of [
    { message: { content: null }, finish_reason: 'stop' },
    { message: { content: '', reasoning_content: 'private' }, finish_reason: 'stop' },
  ]) {
    const c = connect(fixture(), { choices: [item], usage });
    await expect(c.ask()).rejects.toBeInstanceOf(ReasoningOnly);
    expect(c.rows[0]).toMatchObject({ ok: false, input: 200, output: 23 });
    expect(JSON.stringify(c.rows)).not.toContain('private');
    for (const change of [
      { finish_reason: 'content_filter' },
      { content_filter_results: { filtered: true } },
      { message: { refusal: 'no' } },
      { message: { content: [{ type: 'refusal', message: 'no' }] } },
      { message: { tool_calls: [{}] } },
      { message: { function_call: {} } },
    ]) {
      const d = connect(fixture(), { choices: [{ ...item, ...change }], usage });
      await expect(d.ask()).rejects.not.toBeInstanceOf(ReasoningOnly);
    }
    await expect(
      connect(fixture(), { choices: [item], usage: { ...usage, completion_tokens: 24 } }).ask(),
    ).rejects.not.toBeInstanceOf(ReasoningOnly);
  }
});
it('does not accept a partial, intercepted, tool-calling, malformed, or oversized answer', async () => {
  for (const data of [
    { choices: [{ message: { content: 'answer' } }] },
    { choices: [{ message: { content: 'answer' }, finish_reason: 'length' }] },
    {
      choices: [{ message: { content: 'answer', tool_calls: [{ function: { name: 'do' } }] }, finish_reason: 'stop' }],
    },
    { choices: [{ message: { content: 'answer', refusal: 'no' }, finish_reason: 'stop' }] },
    new Response('local-secret', { status: 502 }),
    new Response('{'),
    new Response('x'.repeat(2 * 1024 * 1024 + 1)),
  ]) {
    const c = connect(fixture(), data);
    await expect(c.ask()).rejects.toThrow();
    expect(c.rows[0].ok).toBe(false);
    expect(JSON.stringify(c.rows)).not.toContain('local-secret');
    expect(c.post).toHaveBeenCalledTimes(1);
  }
});
it('distinguishes a reported output limit from a refusal and does not recover partial edits', async () => {
  for (const refusal of [false, true]) {
    const c = connect(fixture(), {
      usage: { prompt_tokens: 55, completion_tokens: 700 },
      choices: [{ message: { content: '{"edits":[', refusal: refusal ? 'refused' : null }, finish_reason: 'length' }],
    });
    const error = await c.ask().catch((e) => e);
    expect(error instanceof OutputLimit).toBe(!refusal);
    expect(error.message).not.toContain('edits');
    expect(error.usage).toMatchObject({ input: 55, output: 700 });
    expect(c.post).toHaveBeenCalledTimes(1);
  }
});
it('keeps unknown bills unknown and suppresses aborted submissions', async () => {
  const c = connect(fixture(), { choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }] });
  expect((await c.ask()).usage.unknown).toBe(true);
  await expect(c.ask(AbortSignal.abort())).rejects.toThrow();
  expect(c.rows).toHaveLength(1);
});

it('only sends explicit markers to opted-in endpoints, preserving both JSON parts verbatim', async () => {
  for (const o of [
    {},
    { cacheControlFormat: 'anthropic' },
    { type: 'anthropic', cache1h: true },
  ] satisfies Partial<Provider>[]) {
    const c = connect(fixture({ ...https, ...o }), o.type === 'anthropic' ? cases[1][2] : success());
    const stable = '{"evidence":"' + 'abc'.repeat(1800) + '"';
    const user = stable + ',"task":"review"}';
    await c.client.ask({
      runId: 'one',
      profile: c.option,
      system: 'step',
      user,
      cacheAnchor: stable.length,
      maxTokens: 100,
      signal: AbortSignal.timeout(2500),
    });
    const body = JSON.parse(String(c.post.mock.calls[0][1].body));
    const content = body.messages.at(-1).content;
    if (o.cache1h || o.cacheControlFormat) {
      expect(content.map((x: any) => x.text).join('')).toBe(user);
      expect(content[0].cache_control).toEqual(o.cache1h ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' });
      expect(content[1].cache_control).toBeUndefined();
    } else expect(content).toEqual(user);
  }
});

it('honors provider cooldown before spending another call or decrypting a queued credential', async () => {
  const c = connect(fixture(https), success());
  c.post.mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '120' } }));
  const reserve = vi.fn(async () => {});
  await expect(c.ask()).rejects.toMatchObject({ transient: false, waitMs: 120000 });
  await expect(
    c.client.submit!(
      { runId: 'next', profile: c.option, system: 's', user: 'q', maxTokens: 100, signal: AbortSignal.timeout(500) },
      reserve,
    ),
  ).rejects.toThrow();
  expect(reserve).not.toHaveBeenCalled();
  expect(c.post).toHaveBeenCalledTimes(1);
  expect(c.rows).toHaveLength(1);
});

const success = (extras: Record<string, unknown> = {}) => ({
  choices: [{ message: { content: 'yes' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 3, ...extras },
});
const https = { baseUrl: 'https://api.example/v1' };
it('scopes opaque sticky routing by independent runs or speakers, leaves local endpoints alone', async () => {
  const c = connect(fixture(https), success());
  const send = (runId: string, cacheScope?: string) =>
    c.client.ask({
      runId,
      profile: c.option,
      system: 's',
      user: 'q',
      ledgerId: 'room-turn',
      cacheScope,
      maxTokens: 48,
      signal: AbortSignal.timeout(500),
    });
  await send('secret1');
  await send('secret1');
  await send('secret2');
  await send('secret1', 'room/one');
  await send('secret2', 'room/one');
  await send('secret2', 'room/two');
  const keys = c.post.mock.calls.map(([, r]) => {
    const key = JSON.parse(String(r.body)).prompt_cache_key;
    expect(key).toMatch(/^cw:[0-9a-f]{40}$/);
    expect(r.headers).toMatchObject({ session_id: key, 'x-session-affinity': key });
    return key;
  });
  expect(keys[0]).toBe(keys[1]);
  expect(keys[3]).toBe(keys[4]);
  expect(new Set(keys).size).toBe(4);
  expect(c.rows.every((r) => r.sessionId === 'room-turn')).toBe(true);
  for (const p of [fixture(), fixture({ ...https, noPromptCacheKey: true })]) {
    const local = connect(p, success());
    await local.ask();
    expect(local.post.mock.calls[0][1].body).not.toContain('prompt_cache_key');
  }
});
it('distinguishes missing counters from a cache miss, never counts reasoning twice', async () => {
  for (const [details, expected] of [
    [{}, true],
    [{ prompt_tokens_details: { cached_tokens: 0 } }, false],
    [{ cached_tokens: 1 }, false],
    [{ prompt_cache_hit_tokens: 0 }, false],
  ] as const) {
    const { usage } = await connect(fixture(https), success(details)).ask();
    expect(!!usage.cacheUnknown).toBe(expected);
    expect(tokenCount(usage)).toBe(13);
  }
  for (const [total_tokens, n] of [
    [15, 15],
    [13, 13],
  ]) {
    const { usage } = await connect(
      fixture(),
      success({ total_tokens, completion_tokens_details: { reasoning_tokens: 2 } }),
    ).ask();
    expect(tokenCount(usage)).toBe(n);
  }
  for (const cached_tokens of [11, 1000000]) {
    const { usage } = await connect(fixture(), success({ prompt_tokens_details: { cached_tokens } })).ask();
    expect(usage).toMatchObject({ input: 10, unknown: true, cacheUnknown: true, cacheRead: 0 });
  }
});
it('learns a split unsupported-parameter response without replay, and never confuses auth failure with rejection', async () => {
  for (const [status, transient] of [
    [422, true],
    [401, false],
  ] as const) {
    const c = connect(fixture(https), success());
    c.post.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(r) {
            for (const part of ['sensitive failure prompt_ca', 'che_key']) r.enqueue(new TextEncoder().encode(part));
            r.close();
          },
        }),
        { status },
      ),
    );
    const err = await c.ask().catch((e) => e);
    expect(err.transient).toBe(transient);
    expect(String(err)).not.toContain('sensitive');
    expect(c.post).toHaveBeenCalledTimes(1);
    await c.ask();
    expect(String(c.post.mock.calls[1][1].body).includes('prompt_cache_key')).toBe(!transient);
    expect(c.rows.map((r) => r.ok)).toEqual([false, true]);
  }
});
