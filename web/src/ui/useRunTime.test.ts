import { afterEach, expect, it, vi } from 'vitest';
import { watchSeconds } from './useRunTime';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('shares one interval for visible timers, pauses in the background and releases the last subscriber', () => {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden:false });
  const removed = vi.spyOn(doc, 'removeEventListener');
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', globalThis);
  const a = vi.fn(), b = vi.fn();
  const leaveA = watchSeconds(a);
  const leaveB = watchSeconds(b);
  try {
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(2000);
    expect(a).toHaveBeenCalledTimes(3);
    expect(b).toHaveBeenCalledTimes(3);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(20_000);
    leaveA();
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(a).toHaveBeenCalledTimes(3);
    expect(b).toHaveBeenCalledTimes(4);
    expect(b).toHaveBeenLastCalledWith(Date.now());
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    leaveA();
    leaveB();
  }
  expect(vi.getTimerCount()).toBe(0);
  expect(removed).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
});
