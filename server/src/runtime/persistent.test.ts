import { describe, expect, it } from 'vitest';
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { PersistentTurn } from './persistent.js';

function setup(mode: 'hosted' | 'local' = 'local') {
  let now = 1, enabled = true;
  const turn = new PersistentTurn(() => enabled ? mode : undefined, () => now);
  const ctl = new AbortController();
  const previous: HookCallback = async () => ({});
  const hooks = turn.attach({ Stop: [{ hooks: [previous] }] })!;
  expect(hooks.Stop?.[0].hooks[0]).toBe(previous);
  const call = (cb: HookCallback, event: string, extra = {}) => cb({
    hook_event_name: event, prompt_id: 'one', last_assistant_message: 'I’ll check the test suite next.', ...extra,
  } as Parameters<HookCallback>[0], undefined, { signal: ctl.signal });
  return {
    turn, disable: () => { enabled = false; }, abort: () => ctl.abort(), advance: () => { now += 86_400_000; },
    stop: (extra = {}) => call(hooks.Stop!.at(-1)!.hooks[0], 'Stop', extra),
    submit: (extra = {}) => call(hooks.UserPromptSubmit!.at(-1)!.hooks[0], 'UserPromptSubmit', extra),
  };
}
describe('Persistent foreground turn', () => {
  it('rechecks a concrete promise once, never loops on a repeated claim or a finished answer', async () => {
    const { turn, stop, submit } = setup();
    expect(await stop()).toEqual({});
    expect(await submit()).toEqual({});
    turn.begin();
    expect(await submit()).toMatchObject({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit' } });
    expect(await stop({ last_assistant_message: 'Finished.' })).toEqual({});
    expect(await stop({ last_assistant_message: 'I will wait.' })).toEqual({});
    expect(await stop({ last_assistant_message: '我接下来会运行测试。' })).toMatchObject({ decision: 'block' });
    expect(await stop()).toEqual({});
    turn.progress();
    expect(await stop({ last_assistant_message: 'All tests passed.' })).toEqual({});
  });
  it('requires more progress for each additional check, is bounded, and resets on a fresh prompt', async () => {
    const { turn, stop } = setup();
    turn.begin('one');
    turn.progress();
    expect(await stop({ last_assistant_message: '' })).toMatchObject({ decision: 'block' });
    for (let i = 0; i < 2; i++) {
      expect(await stop({ stop_hook_active: true })).toEqual({});
      turn.progress();
      expect(await stop({ stop_hook_active: true })).toMatchObject({ decision: 'block' });
    }
    turn.progress();
    expect(await stop()).toEqual({});
    turn.begin();
    expect(await stop()).toMatchObject({ decision: 'block' });
  });
  it('leaves delegated, blocked, scheduled, waiting and unrelated turns alone', async () => {
    const { turn, stop, submit } = setup();
    turn.begin('one');
    turn.progress();
    expect(await submit({ agent_id: 'worker' })).toEqual({});
    for (const input of [
      { prompt_id: 'another' }, { agent_id: 'worker' }, { background_tasks: [{}] }, { session_crons: [{}] },
      { stop_hook_active: true }, { last_assistant_message: 'Please confirm the deployment.' },
      { last_assistant_message: '请先确认是否允许我继续操作。' }, { last_assistant_message: '是否同意？' },
      { last_assistant_message: '等待你授权。' }, { last_assistant_message: 'I will test it. Permission denied.' },
    ]) expect(await stop(input)).toEqual({});
  });
  it('never reopens a stopped, disabled, expired or aborted turn', async () => {
    for (const event of ['cancel', 'disable', 'expire', 'abort']) {
      const { turn, advance, disable, abort, submit, stop } = setup();
      turn.begin();
      if (event === 'cancel') turn.cancel();
      if (event === 'abort') abort();
      if (event === 'expire') advance();
      if (event === 'disable') disable();
      turn.progress();
      expect(await stop()).toEqual({});
      expect(await submit()).toEqual({});
    }
  });
  it('hosted calls have no local retries, and the clock stops before suggestions or a different turn', async () => {
    const { turn, stop, submit, advance } = setup('hosted');
    expect(turn.hosted).toBe(false);
    turn.begin('one');
    expect(turn.hosted).toBe(true);
    expect(await submit()).toEqual({});
    expect(await stop({ agent_id: 'worker' })).toEqual({});
    expect(turn.hosted).toBe(true);
    expect(await stop()).toEqual({});
    expect(turn.hosted).toBe(false);
    turn.begin();
    advance();
    expect(turn.hosted).toBe(false);
  });
});
