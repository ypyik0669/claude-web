import { it, expect } from 'vitest';
import { ExecutionSlots, type Release } from './slots.js';

it('cycles owners, skips withdrawn tickets and never double-releases', async () => {
  const slots = new ExecutionSlots(() => 1);
  const seen: string[] = [];
  const leaves: Release[] = [];
  const put = (owner: string) => {
    const c = new AbortController();
    slots.enqueue(owner, c.signal, (leave) => {
      seen.push(owner);
      leaves.push(leave);
    });
    return c;
  };
  put('a');
  put('a');
  put('a');
  put('skip').abort();
  put('b');
  put('b');
  expect(slots.stats()).toEqual({ active: 1, queued: 4, limit: 1 });
  leaves[0]();
  leaves[0]();
  expect(seen).toEqual(['a', 'b']);
  for (let i = 1; i < 5; i++) leaves[i]();
  expect(seen).toEqual(['a', 'b', 'a', 'b', 'a']);
  expect(slots.stats().active).toBe(0);
});
it('releases on failure and rejects aborted waiters without running', async () => {
  const slots = new ExecutionSlots(() => 1);
  const c = new AbortController();
  const first = slots.run('a', new AbortController().signal, async () => {
    throw Error('no');
  });
  const second = slots.run('b', c.signal, async () => 42);
  c.abort();
  await expect(first).rejects.toThrow('no');
  await expect(second).rejects.toThrow();
  expect(slots.stats()).toMatchObject({ active: 0, queued: 0 });
});
