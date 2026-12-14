import { describe, expect, it } from 'vitest';
import { completedText, readResponses, ResponsesReader } from './responses.js';

const message = { type: 'message', content: [{ type: 'output_text', text: '验证 OK' }] };
const done = (response: object) => ({ type: 'response.completed', response });
const frame = (event: object) => 'data: ' + JSON.stringify(event) + '\r\n\r\n';
const enc = new TextEncoder();
const snapshot = { status: 'completed', output: [message], usage: { input_tokens: 3 } };
const part = { type: 'response.output_item.done', output_index: 0, item: message };
const added = { type: 'response.output_item.added', output_index: 1 };
const delta = { type: 'response.function_call_arguments.delta', output_index: 1, delta: '{}' };

describe('ResponsesReader', () => {
  it('handles split UTF-8, keepalives, CRLF, optional event name and a terminal frame without newline', () => {
    const raw = '\ufeff: ping\r\n\r\nevent: response.completed\r\ndata: ' + JSON.stringify({ response: snapshot });
    const reader = new ResponsesReader();
    for (const b of enc.encode(raw)) reader.feed(Uint8Array.of(b));
    expect(reader.streaming).toBe(true);
    expect(reader.finish()).toEqual(snapshot);
    const json = new ResponsesReader();
    for (const b of enc.encode('  \n  ' + JSON.stringify(snapshot))) json.feed(Uint8Array.of(b));
    expect(json.streaming).toBe(false);
    expect(completedText(json.finish())).toBe('验证 OK');
  });
  it('terminates even when the upstream leaves the connection open; snapshots win over earlier items', async () => {
    let cancelled = false;
    const src = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(frame({ ...part, item: { ...message, content: [] } }) + frame(done(snapshot))));
      },
      cancel() { cancelled = true; },
    });
    expect(await readResponses(src)).toEqual({ streaming: true, data: snapshot });
    expect(cancelled).toBe(true);
  });
  it('allows a missing output only when all items have closed, in order and without a gap', () => {
    const r = new ResponsesReader();
    r.feed(enc.encode([added, { ...part, output_index: 1 }, part, done({})].map(frame).join('')));
    expect(r.finish().output).toEqual([message, message]);
    for (const items of [
      [delta], [part, added, done({})], [part, delta, done({})], [part, { type: 'response.failed' }], [part],
      [{ ...part, output_index: 7 }, done({})], [done({ status: 'failed', output: [message] })],
      [part, { type: 'response.incomplete', response: {} }], [{ type: 'error' }], [done({})],
    ]) {
      expect(() => {
        const p = new ResponsesReader();
        p.feed(enc.encode(items.map(frame).join('') + 'data: [DONE]\n\n'));
        p.finish();
      }).toThrow();
    }
    expect(() => new ResponsesReader(4).feed(enc.encode('测试'))).toThrow('responses_size');
  });
  it('rejects broken tool batches before returning JSON, including a missing parallel call in the final snapshot', () => {
    const call = { type: 'function_call', id: 'i', call_id: 'c', name: 'Read', arguments: '{"key":"工作"}' };
    const output = [message, call];
    const start = { ...added, item: { ...call, status: 'in_progress', arguments: '' } };
    const close = { ...part, output_index: 1, item: call };
    const read = (raw: string) => {
      const r = new ResponsesReader();
      r.feed(enc.encode(raw));
      return r.finish();
    };
    expect(read([part, start, close, done({})].map(frame).join('')).output).toEqual(output);
    expect(() => read([part, start, close, done(snapshot)].map(frame).join(''))).toThrow();
    for (const item of [{ ...call, arguments: '{' }, { ...call, status: 'incomplete' }, { ...call, arguments: '[]' }]) {
      const data = { status: 'completed', output: [message, item] };
      expect(() => read(frame(done(data)))).toThrow();
      expect(() => read(JSON.stringify(data))).toThrow();
    }
    expect(() => read(JSON.stringify({ status: 'incomplete', output }))).toThrow();
    expect(() => read(frame(done({ output: [call, call] })))).toThrow();
  });
  it('only accepts completed output text for probes, not refusal, tool, reasoning or incomplete text', () => {
    for (const item of [
      { type: 'reasoning', content: message.content }, { type: 'function_call' }, { ...message, status: 'incomplete' },
      { type: 'message', content: [{ type: 'refusal', text: 'not a reply' }] },
    ]) expect(completedText({ output: [item] })).toBe('');
    expect(completedText({ ...snapshot, status: 'incomplete' })).toBe('');
  });
});
