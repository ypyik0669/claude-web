// The built-in browser's tabs that nobody is using give their page back (2026-12-06). Every tab with an address used
// to be a live <webview> for as long as it stayed open (a renderer process, plus one for each cross-site frame in its
// page) and nothing ever ended one: a research run of 148 subagents in one conversation left 87 Agent tabs open and
// the window at 105 renderer processes, about 3 GB, with the Mac deep in swap.
//
// A tab put to sleep keeps its place in the row, its address and its title; it has no page. The page is made again,
// at the address the tab was at, when the tab comes to the front or a tool needs it (guest.ts `need()`, host.ts
// `onScreen()`). A reload loses the scroll position and history. Before automatic discard the desktop shell checks
// for edits (guest-sleep.ts). Taking the <webview> out of the document ends its processes; hiding it does not
// (measured on the app's Electron).
import { guestElOf, patchTab, tabOf, useBrowser, type BrowserTab } from './state';
import { loadable } from './url';

/** An Agent's tab that is not in front sleeps after this long without one of the Agent's tools working in it. */
export const AGENT_IDLE_MS = 5 * 60_000;
/** Pages kept behind the one in front, at most: the least recently used beyond them sleep (the user's tabs too)… */
export const AWAKE_MAX = 5;
/** …but not one used within this long: subagents working side by side each keep the tab they are in. */
export const GRACE_MS = 60_000;
/** How often the tabs are looked at (also soon after a tab opens, closes or comes to the front). */
export const SWEEP_MS = 30_000;
/** How long the page made again for a woken tab is waited for (guest.ts `need()`): it loads from the network first. */
export const WAKE_MS = 15_000;

export interface SleepView {
  tabs: readonly BrowserTab[];
  /** the tab the browser shows (never put to sleep) */
  front: string | undefined;
  now: number;
  /** when the tab was last in front or worked in by a tool */
  usedAt: (id: string) => number;
  /** something lives in the page right now (a tool running, sound, DevTools, 标注's marks, a recording) */
  keep: (t: BrowserTab) => boolean;
}

/** Which tabs go to sleep now. Pure: `keep` is asked only of the tabs that would. */
export function sleepers(v: SleepView): string[] {
  const idle = (t: BrowserTab) => v.now - v.usedAt(t.id);
  const awake = v.tabs.filter((t) => t.src && !t.asleep && t.id !== v.front).sort((a, b) => idle(a) - idle(b));
  const out: string[] = [];
  awake.forEach((t, i) => {
    const due = (!!t.agent && idle(t) >= AGENT_IDLE_MS) || (i >= AWAKE_MAX && idle(t) >= GRACE_MS);
    if (due && !v.keep(t)) out.push(t.id);
  });
  return out;
}

const usedAt = new Map<string, number>();
const holds = new Map<string, number>();
const pauses = new Set<() => boolean>();
const wokenAt = new Map<string, number>();

/** The tab was used (in front, or by a tool): its idle time starts again. */
export function touchTab(id: string | null | undefined): void {
  if (id) usedAt.set(id, Date.now());
}

/** Keep a tab's page while something of the app lives in it (标注's numbered boxes). Returns the release. */
export function holdTab(id: string): () => void {
  holds.set(id, (holds.get(id) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (holds.get(id) ?? 1) - 1;
    if (n > 0) holds.set(id, n); else holds.delete(id);
  };
}

/** While `fn()` says so, no tab is put to sleep (a recording of the screen runs: record-actions.ts). Returns the release. */
export function pauseSleepWhile(fn: () => boolean): () => void {
  pauses.add(fn);
  return () => { pauses.delete(fn); };
}

/** The tab gives its page back; its address is kept as the one its next page is made with. */
export function sleepTab(id: string): void {
  const t = tabOf(id);
  if (!t?.src || t.asleep) return;
  patchTab(id, { asleep: true, src: loadable(t.url) ? t.url : t.src, loading: false, progress: undefined, back: false, fwd: false });
}

/** A sleeping tab gets its page back (in the background unless something brings it to the front). True: it was asleep. */
export function wakeTab(id: string): boolean {
  if (!tabOf(id)?.asleep) return false;
  touchTab(id);
  wokenAt.set(id, Date.now());
  patchTab(id, { asleep: false, loading: true, error: undefined });
  return true;
}

/** Woken within WAKE_MS (by whoever): its page may still be on its way. */
export const justWoken = (id: string): boolean => Date.now() - (wokenAt.get(id) ?? -Infinity) < WAKE_MS;

const frontOf = (s: { tabs: readonly BrowserTab[]; active: string | null }): string | undefined =>
  (s.active && s.tabs.some((t) => t.id === s.active) ? s.active : s.tabs[0]?.id); // what BrowserPanel shows

function keep(t: BrowserTab): boolean {
  if (t.busy || holds.has(t.id) || [...pauses].some((f) => f())) return true;
  const el = guestElOf(t.id);
  try { return !!(el?.isCurrentlyAudible?.() || el?.isDevToolsOpened?.()); } catch { return false; }
}

type CanSleep = (webContentsId: number) => Promise<boolean>;

function dueAt(now: number) {
  const s = useBrowser.getState();
  return sleepers({ tabs: s.tabs, front: frontOf(s), now, usedAt: (id) => usedAt.get(id) ?? now, keep });
}

/** Consult only guests that were due. If focus, recording, a tool or navigation intervened while
 *  awaiting the shell's answer, leave that page alone. The normal path with nothing due makes no IPC. */
export async function sweepTabs(now = Date.now(), canSleep?: CanSleep): Promise<string[]> {
  const due = dueAt(now);
  if (!due.length) return [];
  let ready = due;
  if (canSleep) {
    const checked = await Promise.all(due.map(async (id) => {
      const tab = tabOf(id);
      const el = guestElOf(id);
      const used = usedAt.get(id);
      if (!el) return { id, tab, el, used };
      try {
        if (await canSleep(el.getWebContentsId())) return { id, tab, el, used };
      } catch { /* detached or no longer responding */ }
    }));
    const stillDue = new Set(dueAt(now));
    ready = [];
    for (const item of checked) {
      if (!item) continue;
      const { id, tab, el, used } = item;
      if (stillDue.has(id) && tab === tabOf(id) && el === guestElOf(id) && used === usedAt.get(id)) ready.push(id);
    }
  }
  for (const id of ready) sleepTab(id);
  return ready;
}

/** Installed once by App in a window that has the <webview> tag. */
export function installTabSleep(canSleep?: CanSleep): () => void {
  const sweep = () => { void sweepTabs(Date.now(), canSleep); };
  const now = Date.now();
  for (const t of useBrowser.getState().tabs) if (!usedAt.has(t.id)) usedAt.set(t.id, now);
  let queued: ReturnType<typeof setTimeout> | undefined;
  const soon = () => { queued ??= setTimeout(() => { queued = undefined; sweep(); }, 1000); };
  const off = useBrowser.subscribe((s, p) => {
    if (s.tabs !== p.tabs) {
      // a new tab starts its idle time when it opens
      for (const t of s.tabs) if (!usedAt.has(t.id)) usedAt.set(t.id, Date.now());
      if (s.tabs.length !== p.tabs.length) {
        for (const id of [...usedAt.keys()]) if (!s.tabs.some((t) => t.id === id)) { usedAt.delete(id); wokenAt.delete(id); }
        soon();
      }
    }
    const f = frontOf(s);
    const was = frontOf(p);
    if (f !== was) {
      touchTab(was);
      touchTab(f);
      // the tab in front always has its page: one that was asleep is woken here, before the panel draws it
      if (f) wakeTab(f);
      soon();
    }
  });
  const timer = setInterval(sweep, SWEEP_MS);
  return () => { off(); clearInterval(timer); clearTimeout(queued); queued = undefined; };
}
