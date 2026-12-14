import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_IDLE_MS, AWAKE_MAX, GRACE_MS, SWEEP_MS, WAKE_MS, holdTab, installTabSleep, justWoken, pauseSleepWhile, sleepers, sweepTabs, touchTab, wakeTab } from './tab-sleep';
import { closeTab, frontTab, newTab, patchTab, setGuest, setPartitionSource, tabOf, useBrowser, USER_PARTITION, type BrowserTab, type WebviewEl } from './state';

const MIN = 60_000;
const tab = (id: string, o: Partial<BrowserTab> = {}): BrowserTab =>
  ({ id, src: `https://${id}.example/`, url: `https://${id}.example/`, title: id, loading: false, back: false, fwd: false, partition: USER_PARTITION, ...o });

describe('which tabs go to sleep (pure)', () => {
  const now = 100 * MIN;
  const view = (tabs: BrowserTab[], used: Record<string, number>, o: { front?: string; keep?: (t: BrowserTab) => boolean } = {}) =>
    sleepers({ tabs, front: o.front, now, usedAt: (id) => now - (used[id] ?? 0), keep: o.keep ?? (() => false) });

  it("an Agent's tab behind the front one sleeps once its tools have left it alone for five minutes", () => {
    const tabs = [tab('front'), tab('a1', { agent: 's1' }), tab('a2', { agent: 's1' })];
    expect(view(tabs, { a1: AGENT_IDLE_MS, a2: AGENT_IDLE_MS - 1 }, { front: 'front' })).toEqual(['a1']);
  });

  it('the tab in front never sleeps, nor one without a page, nor one already asleep', () => {
    const tabs = [tab('a1', { agent: 's1' }), tab('new', { src: '', url: '', agent: 's1' }), tab('z', { agent: 's1', asleep: true })];
    expect(view(tabs, { a1: 60 * MIN, new: 60 * MIN, z: 60 * MIN }, { front: 'a1' })).toEqual([]);
  });

  it("the user's own tabs stay awake while they are few, however long they wait", () => {
    const tabs = [tab('front'), ...Array.from({ length: AWAKE_MAX }, (_, i) => tab(`u${i}`))];
    expect(view(tabs, Object.fromEntries(tabs.map((t) => [t.id, 600 * MIN])), { front: 'front' })).toEqual([]);
  });

  it('beyond AWAKE_MAX pages behind the front one, the least recently used sleep — Agent tab or not', () => {
    const tabs = [tab('front'), ...Array.from({ length: AWAKE_MAX + 2 }, (_, i) => tab(`u${i}`))];
    // u0 used last, u6 longest ago
    const used = Object.fromEntries(tabs.map((t, i) => [t.id, GRACE_MS + i * 1000]));
    expect(view(tabs, used, { front: 'front' }).sort()).toEqual([`u${AWAKE_MAX}`, `u${AWAKE_MAX + 1}`]);
  });

  it('…but not one used within the last minute: subagents side by side each keep the tab they work in', () => {
    const tabs = [tab('front'), ...Array.from({ length: AWAKE_MAX + 3 }, (_, i) => tab(`a${i}`, { agent: 's1' }))];
    const used = Object.fromEntries(tabs.map((t, i) => [t.id, i * 1000])); // all within GRACE_MS
    expect(view(tabs, used, { front: 'front' })).toEqual([]);
  });

  it('a tab something lives in is kept (asked only of the tabs that would sleep)', () => {
    const tabs = [tab('front'), tab('a1', { agent: 's1' }), tab('a2', { agent: 's1' }), tab('fresh', { agent: 's1' })];
    const asked: string[] = [];
    const keep = (t: BrowserTab) => { asked.push(t.id); return t.id === 'a2'; };
    expect(view(tabs, { a1: 10 * MIN, a2: 10 * MIN, fresh: 0 }, { front: 'front', keep })).toEqual(['a1']);
    expect(asked.sort()).toEqual(['a1', 'a2']);
  });
});

describe('putting tabs to sleep and waking them (the store)', () => {
  let off: () => void = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    useBrowser.setState({ tabs: [], active: null, takenOver: [] });
    setPartitionSource(() => USER_PARTITION);
    off = installTabSleep();
  });
  afterEach(() => { off(); vi.useRealTimers(); });

  const agentTabAt = (url: string) => { const id = newTab({ url, agent: 's1', front: false }); return id; };

  it("an Agent's background tab sleeps on the next sweep after five idle minutes, keeping where it was", () => {
    newTab({ url: 'https://user.example/' });
    const a = agentTabAt('https://first.example/');
    patchTab(a, { url: 'https://first.example/pricing', title: 'Pricing', back: true });
    vi.advanceTimersByTime(AGENT_IDLE_MS - SWEEP_MS);
    expect(tabOf(a)!.asleep).toBeFalsy();
    vi.advanceTimersByTime(SWEEP_MS);
    // the page it shows is the one its next page is made at; the row keeps the title
    expect(tabOf(a)).toMatchObject({ asleep: true, src: 'https://first.example/pricing', title: 'Pricing', back: false, loading: false });
  });

  it('coming to the front wakes it, within that same update (before the panel draws again)', () => {
    newTab({ url: 'https://user.example/' });
    const a = agentTabAt('https://first.example/');
    vi.advanceTimersByTime(AGENT_IDLE_MS + SWEEP_MS);
    expect(tabOf(a)!.asleep).toBe(true);
    frontTab(a);
    expect(tabOf(a)).toMatchObject({ asleep: false, loading: true });
  });

  it('closing the front tab brings the next one forward awake', () => {
    const u = newTab({ url: 'https://user.example/' });
    const a = agentTabAt('https://first.example/');
    vi.advanceTimersByTime(AGENT_IDLE_MS + SWEEP_MS);
    expect(tabOf(a)!.asleep).toBe(true);
    closeTab(u);
    expect(useBrowser.getState().active).toBe(a);
    expect(tabOf(a)!.asleep).toBe(false);
  });

  it('a tool working in the tab keeps it awake; idle time counts from its last use', () => {
    newTab({ url: 'https://user.example/' });
    const a = agentTabAt('https://first.example/');
    vi.advanceTimersByTime(4 * MIN);
    touchTab(a);
    vi.advanceTimersByTime(4 * MIN);
    expect(tabOf(a)!.asleep).toBeFalsy();
    vi.advanceTimersByTime(AGENT_IDLE_MS);
    expect(tabOf(a)!.asleep).toBe(true);
  });

  it('a busy tab (an operation running) and a held one (标注) are not put to sleep', () => {
    newTab({ url: 'https://user.example/' });
    const busy = agentTabAt('https://busy.example/');
    const held = agentTabAt('https://held.example/');
    patchTab(busy, { busy: true });
    const release = holdTab(held);
    vi.advanceTimersByTime(AGENT_IDLE_MS + SWEEP_MS);
    expect(tabOf(busy)!.asleep).toBeFalsy();
    expect(tabOf(held)!.asleep).toBeFalsy();
    release();
    release(); // a second release changes nothing
    vi.advanceTimersByTime(SWEEP_MS);
    expect(tabOf(held)!.asleep).toBe(true);
  });

  it('nothing sleeps while a pause says so (a recording runs)', () => {
    newTab({ url: 'https://user.example/' });
    const a = agentTabAt('https://first.example/');
    let recording = true;
    const off = pauseSleepWhile(() => recording);
    vi.advanceTimersByTime(AGENT_IDLE_MS + SWEEP_MS);
    expect(tabOf(a)!.asleep).toBeFalsy();
    recording = false;
    vi.advanceTimersByTime(SWEEP_MS);
    expect(tabOf(a)!.asleep).toBe(true);
    off();
  });

  it("many tabs opened at once: beyond AWAKE_MAX, the oldest sleep a minute later, the user's included", () => {
    newTab({ url: 'https://front.example/' });
    const ids = Array.from({ length: AWAKE_MAX + 3 }, (_, i) => newTab({ url: `https://u${i}.example/`, front: false }));
    vi.advanceTimersByTime(2000);
    expect(ids.filter((id) => tabOf(id)!.asleep)).toEqual([]);
    vi.advanceTimersByTime(GRACE_MS + SWEEP_MS);
    // all opened in the same moment: which three sleep is the sort's — three of them, the rest awake
    expect(ids.filter((id) => tabOf(id)!.asleep)).toHaveLength(3);
  });

  it('asks only about due tabs and never unloads changed pages or a page the shell could not check', async () => {
    newTab({ url: 'https://front.example/' });
    const ids = [1, 2, 3].map((n) => {
      const id = agentTabAt('https://page.example/' + n);
      setGuest(id, { getWebContentsId: () => n } as WebviewEl);
      return id;
    });
    const probe = vi.fn(async (n: number) => { if (n === 3) throw Error('detached'); return n === 2; });
    try {
      expect(await sweepTabs(Date.now(), probe)).toEqual([]);
      expect(probe).not.toHaveBeenCalled();
      expect(await sweepTabs(Date.now() + AGENT_IDLE_MS, probe)).toEqual([ids[1]]);
      expect(probe).toHaveBeenCalledTimes(3);
      expect(ids.map((id) => !!tabOf(id)?.asleep)).toEqual([false, true, false]);
    } finally { ids.forEach((id) => setGuest(id, null)); }
  });

  it.each(['activated', 'edited url', 'held', 'replaced', 'capturing'])('rechecks a tab %s while the answer was in flight', async (what) => {
    newTab({ url: 'https://front.example/' });
    const id = agentTabAt('https://page.example/');
    setGuest(id, { getWebContentsId: () => 1 } as WebviewEl);
    let release: (() => void) | undefined;
    try {
      const sweeping = sweepTabs(Date.now() + AGENT_IDLE_MS, async () => true);
      if (what === 'activated') frontTab(id);
      if (what === 'edited url') patchTab(id, { url: 'https://page.example/other' });
      if (what === 'held') release = holdTab(id);
      if (what === 'replaced') setGuest(id, { getWebContentsId: () => 2 } as WebviewEl);
      if (what === 'capturing') release = pauseSleepWhile(() => true);
      expect(await sweeping).toEqual([]);
      expect(tabOf(id)?.asleep).toBeFalsy();
    } finally { release?.(); setGuest(id, null); }
  });

  it('wakeTab says whether there was anything to wake; a page address the tab cannot load is not kept', async () => {
    newTab({ url: 'https://user.example/' });
    const a = agentTabAt('https://first.example/');
    expect(wakeTab(a)).toBe(false);
    patchTab(a, { url: 'blob:https://first.example/123' });
    expect(await sweepTabs(Date.now() + AGENT_IDLE_MS)).toEqual([a]);
    expect(tabOf(a)!.src).toBe('https://first.example/');
    expect(justWoken(a)).toBe(false);
    expect(wakeTab(a)).toBe(true);
    expect(tabOf(a)!.asleep).toBe(false);
    // what needs the page next waits as for a page loading from scratch (guest.ts need())
    expect(justWoken(a)).toBe(true);
    vi.advanceTimersByTime(WAKE_MS);
    expect(justWoken(a)).toBe(false);
  });
});
