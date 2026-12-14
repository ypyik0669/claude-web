import type { WebContents } from 'electron';

// A disposable Boolean in the top document. An isolated world has its own globals, and exposes no
// app bridge to the guest. Never read a field's value, a key's contents, or even the input's name.
// Keep edits across in-page navigation. A new document gets a fresh, empty world.
const WORLD = 1033;
const WATCH = `(() => {
  if (typeof globalThis.cwEdited === 'boolean') return;
  globalThis.cwEdited = false;
  const edited = () => {
    globalThis.cwEdited = true;
    removeEventListener('input', edited, true);
    removeEventListener('change', edited, true);
  };
  addEventListener('input', edited, true);
  addEventListener('change', edited, true);
})()`;
const CLEAN = 'globalThis.cwEdited === false';

const nestedInput = new WeakSet<WebContents>();

export function watchGuestEdits(guest: WebContents): void {
  guest.on('did-navigate', () => nestedInput.delete(guest));
  // An iframe's events do not bubble to the top document. Stay conservative when typing inside it.
  guest.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && guest.focusedFrame && guest.focusedFrame !== guest.mainFrame) nestedInput.add(guest);
  });
  guest.on('dom-ready', () => {
    if (guest.isDestroyed()) return;
    void guest.executeJavaScriptInIsolatedWorld(WORLD, [{ code: WATCH }]).catch(() => {}); // navigated again
  });
}

/** Asked only of tabs already due to be discarded. No answer, a new page or a stalled page is not consent. */
export async function guestCanSleep(guest?: WebContents): Promise<boolean> {
  if (!guest || guest.isDestroyed()) return false;
  if (guest.isCrashed()) return true;
  const busy = () => guest.isDestroyed() || guest.isLoadingMainFrame() || guest.isBeingCaptured() || nestedInput.has(guest);
  if (busy()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const initial = guest.mainFrame;
    const expired = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 1200); });
    const clean = await Promise.race([guest.executeJavaScriptInIsolatedWorld(WORLD, [{ code: CLEAN }]), expired]);
    return clean === true && !busy() && guest.mainFrame === initial;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
