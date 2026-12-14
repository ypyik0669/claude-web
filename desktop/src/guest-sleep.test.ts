import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { guestCanSleep, watchGuestEdits } from './guest-sleep';

function fixture() {
  const page = new EventTarget();
  const globals = { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page) };
  const mainFrame = {};
  const guest = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoadingMainFrame: () => false,
    isBeingCaptured: () => false,
    mainFrame, focusedFrame: mainFrame,
    executeJavaScriptInIsolatedWorld: vi.fn(async (_id: number, [{ code }]: { code: string }[]) => runInNewContext(code, globals)),
  });
  const contents = guest as unknown as WebContents;
  watchGuestEdits(contents);
  return { guest, page, maySleep: () => guestCanSleep(contents) };
}

describe('guest page edit indicator', () => {
  afterEach(() => { vi.useRealTimers(); });
  it.each(['input', 'change'])('remembers %s without reading the event payload', async (name) => {
    const { guest, page, maySleep } = fixture();
    expect(await maySleep()).toBe(false);
    guest.emit('dom-ready');
    expect(await maySleep()).toBe(true);
    const e = new Event(name);
    const read = vi.fn();
    Object.defineProperty(e, 'target', { get: read });
    page.dispatchEvent(e);
    guest.emit('dom-ready');
    expect(await maySleep()).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
  it('keeps typing in a subframe until full navigation, ignoring the key contents', async () => {
    const { guest, maySleep } = fixture();
    guest.emit('dom-ready');
    guest.focusedFrame = {};
    guest.emit('before-input-event', {}, { type: 'keyDown' });
    guest.emit('did-navigate-in-page');
    expect(await maySleep()).toBe(false);
    guest.emit('did-navigate');
    expect(await maySleep()).toBe(true);
  });
  it('skips captured pages and fails closed on errors, non-Booleans, changed frames and stalls', async () => {
    const { guest, maySleep } = fixture();
    guest.isBeingCaptured = () => true;
    expect(await maySleep()).toBe(false);
    expect(guest.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
    guest.isBeingCaptured = () => false;
    guest.executeJavaScriptInIsolatedWorld.mockRejectedValueOnce(Error('detached'));
    expect(await maySleep()).toBe(false);
    guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce('yes');
    expect(await maySleep()).toBe(false);
    guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(true);
    const pending = maySleep();
    guest.mainFrame = {};
    expect(await pending).toBe(false);
    vi.useFakeTimers();
    guest.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(new Promise(() => {}));
    const stalled = maySleep();
    await vi.advanceTimersByTimeAsync(1250);
    expect(await stalled).toBe(false);
  });
});
