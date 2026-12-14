import { describe, it, expect, vi } from 'vitest';
import { applyMessage, createConversation, textTarget } from '@/model/conversation';
import { subscribeBlock, watchConversation, drawFrame } from './text-frames';

describe('local text frames', () => {
  it('notifies each mounted copy, still catches counters up and honors the last unsubscribe', () => {
    const c = createConversation(),
      b = { type: 'text' as const, text: 'a' };
    const a = vi.fn(),
      d = vi.fn();
    const stop = subscribeBlock(b, a),
      other = subscribeBlock(b, d);
    expect(drawFrame(c, null, 100)).toBe(true);
    expect(drawFrame(c, b, 133)).toBe(false);
    expect([a.mock.calls.length, d.mock.calls.length]).toEqual([1, 1]);
    stop();
    expect(drawFrame(c, b, 166)).toBe(false);
    expect([a.mock.calls.length, d.mock.calls.length]).toEqual([1, 2]);
    expect(drawFrame(c, b, 360)).toBe(true);
    other();
    expect(drawFrame(c, b, 393)).toBe(true);
  });
  it('only suppresses an unobserved frame if all existing views are hidden', () => {
    const c = createConversation(),
      b = { type: 'thinking' as const, thinking: 'a' };
    const shown = watchConversation(c, true),
      hidden = watchConversation(c, false);
    expect(drawFrame(c, null, 100)).toBe(true);
    expect(drawFrame(c, b, 133)).toBe(true);
    shown();
    expect(drawFrame(c, b, 166)).toBe(false);
    hidden();
    expect(drawFrame(c, b, 199)).toBe(true);
  });
  it('limits updates from unmounted parallel runs until seen, preserving counters and boundaries', () => {
    const c = createConversation(), b = { type: 'text' as const, text: '1' };
    expect(drawFrame(c, b, 2, true)).toBe(true);
    expect(drawFrame(c, b, 42, true)).toBe(false);
    expect(drawFrame(c, b, 241, true)).toBe(false);
    expect(drawFrame(c, b, 242, true)).toBe(true);
    expect(drawFrame(c, null, 260, true)).toBe(true);
    expect(drawFrame(c, b, 300, false)).toBe(true);
    const visible = watchConversation(c, true);
    expect(drawFrame(c, b, 342, true)).toBe(true);
    visible();
    expect(drawFrame(c, b, 382, true)).toBe(false);
  });
  it('keeps tool input and structural changes on the full path and retains every character', () => {
    const c = createConversation();
    const send = (event: any) => {
      const msg = { type: 'stream_event', parent_tool_use_id: null, event };
      applyMessage(c, msg);
      return textTarget(c, msg);
    };
    send({ type: 'message_start', message: { id: 'm' } });
    const delta = { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '一🐈' } };
    expect(send({ type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } })).toBeNull();
    const b = send(delta);
    for (let i = 0; i < 1199; i++) expect(send(delta)).toBe(b);
    expect(b).toEqual({ type: 'text', text: '一🐈'.repeat(1200) });
    send({ type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'abc', name: 'Read' } });
    expect(send(delta)).toBeNull();
    expect(
      send({ type: 'content_block_delta', index: 3, delta: { type: 'input_json_delta', partial_json: '{"ab":true}' } }),
    ).toBeNull();
    expect(c.toolIndex.get('abc')?.input).toEqual({ ab: true });
    expect(send({ type: 'message_stop' })).toBeNull();
    expect(send(delta)).toBeNull();
  });
});
