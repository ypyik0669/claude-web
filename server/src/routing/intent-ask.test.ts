import { expect, it } from 'vitest';
import { askProvider } from './intent-ask.js';
import type { Provider } from '../protocol.js';

it('a Responses-only routing judge uses the registered origin and completed text, and fails closed on incomplete output', async () => {
  const p: Provider = { id: 'local-judge', name: 'judge', baseUrl: 'https://example.test/v1', apiKey: 'mock', createdAt: 0, type: 'openai', responsesOnly: true };
  const signal = new AbortController().signal;
  let complete = true;
  const post = (async (url: string, init: RequestInit) => {
    expect(url).toBe('https://example.test/v1/responses');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBe(signal);
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'gpt-example', store: false, stream: true, input: [{ role: 'user', content: [{ text: 'decide' }] }] });
    const event = { type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '2' }] }] } };
    return new Response(complete ? 'data: ' + JSON.stringify(event) + '\n\n' : 'data: [DONE]\n\n');
  }) as typeof fetch;
  expect(await askProvider(p, 'gpt-example', 'decide', signal, post)).toBe('2');
  complete = false;
  await expect(askProvider(p, 'gpt-example', 'decide', signal, post)).rejects.toThrow();
});
