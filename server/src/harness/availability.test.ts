import { expect, it, vi } from 'vitest';
import { ModelAvailability, ModelUnavailable, retryAfter } from './availability.js';

it('parses seconds and server dates conservatively, with a bounded fail-closed wait', () => {
  const now = Date.parse('2026-03-15T16:20:30Z');
  expect(retryAfter(' 23 ')).toBe(23000);
  expect(retryAfter(new Date(now + 32000).toUTCString(), now)).toBe(32000);
  expect(retryAfter('99999999999999999999')).toBe(2 ** 31);
  for (const value of [null, '', '-1', 'later', '1.5', '0,2']) expect(retryAfter(value)).toBeUndefined();
});
it('admits another provider and cancels a queued speaker without starting its request', async () => {
  const pool = new ModelAvailability();
  const signal = new AbortController().signal;
  const cancel = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const active = Promise.all(['first', 'second'].map((id) => pool.run('a', id, signal, () => gate)));
  const queued = vi.fn(async () => 1);
  const blocked = pool.run('a', 'third', cancel.signal, queued);
  expect(await pool.run('b', 'other', signal, async () => 2)).toBe(2);
  cancel.abort();
  await expect(blocked).rejects.toThrow();
  expect(queued).not.toHaveBeenCalled();
  release();
  await active;
});
it('does not hold a timer for a long outage or move a call to another provider', async () => {
  const pool = new ModelAvailability(),
    signal = new AbortController().signal;
  const work = vi.fn(async () => {
    throw new ModelUnavailable('throttled', false, 90000);
  });
  await expect(pool.run('a', 'a', signal, work)).rejects.toThrow('throttled');
  await expect(pool.run('a', 'b', signal, work)).rejects.toBeInstanceOf(ModelUnavailable);
  expect(work).toHaveBeenCalledTimes(1);
  expect(await pool.run('b', 'b', signal, async () => true)).toBe(true);
});
