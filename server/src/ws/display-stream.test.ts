import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import type { ServerEvent } from '../protocol.js';
import { DisplayStream } from './display-stream.js';

const chunk = (
  text: string,
  sessionId = 's',
  parent: string | null = null,
  index = 0,
  field = 'text',
  timestamp = 't',
) => ({
  kind: 'session.event' as const,
  sessionId,
  message: {
    type: 'stream_event',
    parent_tool_use_id: parent,
    timestamp,
    event: { type: 'content_block_delta', index, delta: { type: field + '_delta', [field]: text } },
  },
});
function setup() {
  const events: ServerEvent[] = [];
  const d = new DisplayStream((e) => events.push(e));
  const send = (e: ServerEvent) => {
    if (!d.enqueue(e)) events.push(e);
  };
  return { events, d, send };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('sends the first character immediately, then one frame, without mutating SDK or relay events', () => {
  const { send, events } = setup();
  const src = chunk('🏻');
  send(chunk('👍'));
  send(src);
  send(chunk('好'));
  send(chunk('！', 's', null, 0, 'text', 'last'));
  expect(events).toEqual([chunk('👍')]);
  vi.advanceTimersByTime(31);
  expect(events).toEqual([chunk('👍'), chunk('🏻好！', 's', null, 0, 'text', 'last')]);
  expect(src).toEqual(chunk('🏻'));
  vi.advanceTimersByTime(200);
  send(chunk('慢'));
  expect(events.at(-1)).toEqual(chunk('慢'));
  expect(vi.getTimerCount()).toBe(0);
});

it('never crosses sessions, block indices, parent ids or a thinking boundary', () => {
  const { send, events } = setup();
  send(chunk('a'));
  send(chunk('b', 'two'));
  for (let i = 0; i < 1000; i++) {
    send(chunk('1'));
    send(chunk('2', 'two'));
  }
  vi.advanceTimersByTime(31);
  const more = [chunk('c', 's', 'u'), chunk('d', 's', 'u', 1), chunk('e', 's', 'u', 1, 'thinking'), chunk('f')];
  more.forEach(send);
  expect(events).toEqual([
    chunk('a'),
    chunk('b', 'two'),
    chunk('1'.repeat(1000)),
    chunk('2'.repeat(1000), 'two'),
    ...more,
  ]);
});

it('flushes before a permission prompt, tool input, reply or stop, without a deferred tail', () => {
  const { send, events, d } = setup();
  const stop: ServerEvent = { kind: 'session.state', sessionId: 's', state: 'idle' };
  const other: ServerEvent = { kind: 'notice', text: 'prompt' };
  const tool = chunk('{"a":', 's', null, 0, 'input_json');
  const frames = [chunk('a'), chunk('b'), other, chunk('c'), chunk('d'), tool, tool, chunk('e'), chunk('f'), stop];
  frames.forEach(send);
  expect(events).toEqual(frames);
  send(chunk('before'));
  send(chunk('reply'));
  d.barrier();
  expect(events.at(-1)).toEqual(chunk('reply'));
  expect(vi.getTimerCount()).toBe(0);
});

it('sends the independent streams due in a frame in one packet only on opt-in', () => {
  const packets: unknown[] = [];
  const out = (p: unknown) => packets.push(p);
  const d = new DisplayStream(out, out);
  const send = (e: ServerEvent) => { if (!d.enqueue(e)) out(e); };
  const starts = ['a', 'b', 'c', 'd'].map(id => chunk('first', id));
  starts.forEach(send);
  expect(packets).toEqual(starts);
  for (let i = 0; i < 200; i++) for (const { sessionId } of starts) send(chunk(sessionId, sessionId));
  vi.advanceTimersByTime(31);
  expect(packets).toEqual([...starts, {
    type: 'display', events: starts.map(({ sessionId }) => chunk(sessionId.repeat(200), sessionId)),
  }]);
  send(chunk('after lull', 'a'));
  expect(packets.at(-1)).toEqual(chunk('after lull', 'a'));
  send(chunk('a', 'a'));
  send(chunk('b', 'a'));
  d.barrier();
  expect(packets.at(-1)).toEqual(chunk('ab', 'a'));
});

it('flushes siblings before a tool boundary and forwards the first character of a quiet stream immediately', () => {
  const packets: unknown[] = [];
  const out = (p: unknown) => packets.push(p);
  const d = new DisplayStream(out, out);
  const send = (e: ServerEvent) => { if (!d.enqueue(e)) out(e); };
  send(chunk('a'));
  send(chunk('b', 'two'));
  vi.advanceTimersByTime(20);
  send(chunk('c'));
  send(chunk('d', 'two'));
  const tool = chunk('arg', 'two', null, 1, 'input_json');
  send(tool);
  expect(packets.slice(2)).toEqual([{ type: 'display', events: [chunk('c'), chunk('d', 'two')] }, tool]);
  send(chunk('first', 'two'));
  expect(packets.at(-1)).toEqual(chunk('first', 'two'));
  vi.advanceTimersByTime(20);
  send(chunk('e', 'two'));
  vi.advanceTimersByTime(12);
  send(chunk('quiet'));
  expect(packets.slice(-2)).toEqual([chunk('e', 'two'), chunk('quiet')]);
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds bursts and drops timers on close', () => {
  const { send, events, d } = setup();
  const msg = chunk('x'.repeat(100_000));
  send(msg);
  send(msg);
  send(msg);
  send(chunk('late'));
  expect(events).toEqual([msg, msg, msg]);
  d.dispose();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(999);
  expect(events).toHaveLength(3);
});
