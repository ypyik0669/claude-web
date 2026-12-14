import { expect, it } from 'vitest';
import { FirstTokenClock } from './first-token.js';
const chunk = (text: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { text } } });
const result = { type: 'result' };
it('measures the first real top-level delta per accepted send, including queue delay', () => {
  let now = 10;
  const c = new FirstTokenClock(() => now);
  c.sent({ uuid: 'a' });
  now = 20;
  c.sent({ uuid: 'b' });
  c.sent({ priority: 'now' });
  c.observe(chunk(''));
  c.observe({ ...chunk('ignore'), parent_tool_use_id: 'child' });
  now = 34;
  c.observe(chunk('a'));
  now = 40;
  c.observe(chunk('b'));
  expect(c.observe({ ...result, user_message_uuid: 'a', duration_ms: 4 })).toMatchObject({
    duration_ms: 4, cw_first_token_ms: 24, cw_elapsed_ms: 30,
  });
  now = 77;
  c.observe(chunk('c'));
  expect(c.observe(result).cw_first_token_ms).toBe(57);
  expect(c.observe(result)).toBe(result);
});
it('omits ambiguous, failed, synthetic and non-streaming measurements', () => {
  const c = new FirstTokenClock();
  c.sent({});
  expect(c.observe(result)).toBe(result);
  for (const m of [{ ...result, is_error: true }, { ...result, cw_history: true }, { ...result, user_message_uuid: 'other' }]) {
    c.sent({ uuid: 'x' });
    c.observe(chunk('anything'));
    expect(c.observe(m)).toBe(m);
  }
});
