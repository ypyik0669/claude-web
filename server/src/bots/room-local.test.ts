import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bot, LedgerEntry, Provider } from '../protocol.js';
import { setPrivacyRoute } from '../privacy/route.js';
import { ledgerCost } from './pipeline.js';
import { localSpeaker } from './room-local.js';
import { parseSpeech } from './room-model.js';
import { getLocale, setLocale } from '../i18n/index.js';
import { decodeLocalSpeech, localSpeech } from './room-speech.js';

const profile: Provider = {
  id: 'home', type: 'openai', name: 'Local', baseUrl: 'http://127.0.0.1:9123/', apiKey: 'enc:never-use',
  createdAt: 0, defaultModel: 'tiny-2.5', modelMap: { sonnet: 'medium-4' },
};
const key = 'cw-team-aabb';
const prompt = { key, system: 'private role', user: 'shared data' };
const bots = [{ id: 'a', name: 'North' }, { id: 'b', name: 'East' }] as Bot[];
const envelope = JSON.stringify({ key, say: 'North：Ship behind a flag.', to: ['P2', 'P3', 'P1'], note: 'private-only' });
const turn = (text: string) => parseSpeech(text, key, bots, 'a');

describe('discussion transport for a locally configured chat model', () => {
  afterEach(() => setPrivacyRoute(null));

  it('answers in the language of each question without changing the UI locale', () => {
    const render = (question: string, summary = false) => localSpeech({
      bot: { ...bots[0], charter: { role: 'review', sources: [] } }, members: bots, room: { name: 'QA', lead: 'a', members: ['a', 'b'] },
      question, referrers: [], canInvite: false, summary, roundtable: true, tag: key,
      transcript: [{ author: 'user', current: true, human: true, text: question, summary: false }],
    });
    const lang = getLocale();
    try {
      setLocale('en');
      const zh = render('延迟从 16 ms 到 20 ms，目标不超过 17 ms。');
      expect(zh.system).toContain('独立回答当前问题');
      const closing = render('采用哪个方案？', true);
      expect(closing.user).toContain('用户原话 "采用哪个方案？"');
      expect(closing.user).toMatch(/最终决定.*下一步。$/);
      expect(zh.user).toContain('要求 ≤ 17ms 未达标');
      expect(zh.user).toContain('未达标项 20ms > 17ms');
      const review = render('验收。帧率从32fps升到47fps，要求至少48fps。内存从410MiB升到480MiB，目标不超过480MiB。');
      expect(review.system).toContain('先寻找反例');
      expect(review.user.split('未达标项 ')[1]).toMatch(/^47fps < 48fps。/);
      expect(review.user.split('未达标项 ')[1]).not.toContain('480MiB');
      expect(render('时长从45秒降到30秒，要求低于30秒。').user).toContain('未达标项 30秒 ≥ 30秒');
      expect(render('时长从45秒降到30秒，要求至多30秒。').user).not.toContain('未达标项');
      expect(render('帧率从32fps到48fps，要求高于48fps。').user).toContain('未达标项 48fps ≤ 48fps');
      expect(getLocale()).toBe('en');
      setLocale('zh');
      const en = render('Latency from 16 ms to 20 ms, target at most 17 ms.');
      expect(en.system).toContain('independent answer');
      expect(en.user).toContain('Target ≤ 17ms NOT met');
      expect(en.user).not.toMatch(/[㐀-鿿]/);
      expect(getLocale()).toBe('zh');
    } finally { setLocale(lang); }
  });

  it('resolves only named non-Claude loopback models, without opening unrelated keys', () => {
    const secret = vi.fn(() => 'local-only');
    const lookup = (p: Partial<Provider>, model?: string) => localSpeaker({ ...profile, ...p }, model, secret, vi.fn());
    for (const baseUrl of [
      'file:///tmp', 'https://user:pass@localhost', 'http://localhost:8101?api=key', 'https://127.0.0.1:81#id',
      'https://localhost.example.org', 'https://example.com:412', 'http://10.0.0.1/', 'http://[::2]', 'not a URL',
    ]) expect(lookup({ baseUrl })).toBeUndefined();
    for (const type of ['claude-account', 'gateway', 'grok', 'gemini'] as const) expect(lookup({ type })).toBeUndefined();
    for (const defaultModel of ['claude-3', 'haiku', 'opus', '', 'gpt-6', 'default']) expect(lookup({ defaultModel })).toBeUndefined();
    expect(lookup({ id: 'claude' })).toBeUndefined();
    expect(lookup({ runtime: 'claude' })).toBeUndefined();
    expect(lookup({ responsesApi: true })).toBeUndefined();
    expect(secret).not.toHaveBeenCalled();
    expect(lookup({ baseUrl: 'http://[::1]:8440' }, 'sonnet[1m]')?.model).toBe('medium-4');
    expect(lookup({ baseUrl: 'https://localhost' })?.model).toBe('tiny-2.5');
  });

  it('uses only the selected loopback profile, the privacy route and a single non-streaming chat request', async () => {
    const record: LedgerEntry[] = [];
    const privacy = vi.fn(() => 'http://localhost:8877/private');
    setPrivacyRoute(privacy);
    const post = vi.fn<typeof fetch>(async () => Response.json({
      choices: [{ message: { content: envelope } }],
      usage: { prompt_tokens: 135, prompt_tokens_details: { cached_tokens: 30 }, completion_tokens: 25 },
    }));
    const speaker = localSpeaker(profile, undefined, () => 'temp', (row) => record.push(row), post)!;
    const signal = new AbortController().signal;
    const result = turn(await speaker.ask('session', prompt, signal));
    expect(result).toEqual({ text: 'Ship behind a flag.', to: ['b'], note: 'private-only' });
    expect(post).toHaveBeenCalledOnce();
    expect(privacy).toHaveBeenCalledWith('http://127.0.0.1:9123/v1');
    const [target, options] = post.mock.calls[0];
    expect(target).toBe('http://localhost:8877/private/chat/completions');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', signal, headers: { authorization: 'Bearer temp' } });
    expect(JSON.parse(String(options?.body))).toEqual({
      model: 'tiny-2.5', max_tokens: 2048, stream: false,
      messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }],
    });
    expect(record).toHaveLength(1);
    expect(record[0]).toMatchObject({ sessionId: 'session', providerId: 'home', input: 105, output: 25, cacheRead: 30, ok: true, costUnknown: true });
    expect(ledgerCost(record).estimated).toBe(true);
    expect(JSON.stringify(record)).not.toMatch(/private|temp|shared|cw-team/);
  });

  it('preserves the Anthropic base, auth style, text blocks and separate cache usage', async () => {
    const record = vi.fn();
    const post = vi.fn<typeof fetch>(async () => Response.json({
      content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: envelope }],
      usage: { input_tokens: 7, cache_creation_input_tokens: 8, cache_read_input_tokens: 9, output_tokens: 10 },
    }));
    const speaker = localSpeaker({ ...profile, baseUrl: 'http://localhost:81/v1/messages', type: 'anthropic', authStyle: 'x-api-key' },
      'sonnet', () => 'secret', record, post)!;
    expect(turn(await speaker.ask('id', prompt, new AbortController().signal)).text).toBe('Ship behind a flag.');
    const [target, options] = post.mock.calls[0];
    expect(target).toBe('http://localhost:81/v1/messages');
    expect(options?.headers).toEqual({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'secret' });
    expect(JSON.parse(String(options?.body))).toEqual({ model: 'medium-4', max_tokens: 2048, stream: false, system: prompt.system, messages: [{ role: 'user', content: prompt.user }] });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ ok: true, input: 7, output: 10, cacheRead: 9, cacheWrite: 8 }));
  });

  it('refuses credentials missing after selection, aborted sends, tool calls, bad JSON, oversize and redirect responses without retry', async () => {
    const post = vi.fn<typeof fetch>();
    const records: LedgerEntry[] = [];
    const speaker = (token?: string) => localSpeaker(profile, undefined, () => token, (row) => records.push(row), post)!;
    const signal = new AbortController().signal;
    await expect(speaker().ask('1', prompt, signal)).rejects.toThrow();
    await expect(speaker('test').ask('2', prompt, AbortSignal.abort())).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
    expect(records[1]).toMatchObject({ ok: false, error: 'aborted' });
    for (const res of [
      Response.json({ choices: [{ message: { content: envelope, tool_calls: [{}] } }] }),
      Response.json({ choices: [{ message: { content: envelope, function_call: {} } }] }),
      new Response('private-provider-error', { status: 403 }),
      Response.redirect('https://example.org/'),
      new Response('private-provider-error'),
      new Response('x'.repeat(2 * 1024 * 1024 + 1)),
    ]) {
      post.mockResolvedValueOnce(res);
      await expect(speaker('test').ask('bad', prompt, signal)).rejects.toThrow();
    }
    expect(post).toHaveBeenCalledTimes(6);
    expect(records).toHaveLength(8);
    expect(records.every((r) => !r.ok)).toBe(true);
    expect(JSON.stringify(records)).not.toMatch(/test|private-provider-error|example\.org|cw-team/);
  });

  it('keeps private fields out of prose and honours only the complete current envelope', () => {
    const read = (raw: string) => turn(decodeLocalSpeech(raw, key));
    expect(read('```json\n' + envelope + '\n```').to).toEqual(['b']);
    expect(read(envelope.replace(key, 'cw-team-cc'))).toEqual({ text: 'Ship behind a flag.', to: [], note: undefined });
    expect(read('East, can you check? @East')).toEqual({ text: 'East, can you check? @East', to: [], note: undefined });
    for (const raw of [
      envelope.slice(0, -1), 'lead\n' + envelope, '[ ' + envelope + ' ]', envelope + envelope, 'cw-team-ab\n' + envelope,
      JSON.stringify({ say: envelope, key }), 'a'.repeat(50000), '"note":"private"',
    ]) expect(read(raw)).toEqual({ text: '', to: [], note: undefined });
    expect(turn('Text\n<cw-team-123>older</cw-team-123>\n<cw-team-aabb>{"to":["P2"]}</cw-team-aabb>')).toEqual({ text: 'Text', to: [], note: undefined });
  });
});
