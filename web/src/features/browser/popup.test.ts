import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENT_PARTITION, LOCAL_PARTITION, SESSION_PARTITION, USER_PARTITION, agentCurrentOf, frontTab, guestReady,
  newTab, openPopup, setAgentCurrent, setGuest, setPartitionSource, setTakenOver, tabOf, useBrowser, type WebviewEl,
} from './state';

const url = 'https://example.com/popup';

describe('a web page opening another tab', () => {
  beforeEach(() => {
    useBrowser.setState({ tabs: [], active: null, takenOver: [] });
    setPartitionSource(() => USER_PARTITION);
  });
  afterEach(() => {
    for (const t of useBrowser.getState().tabs) setGuest(t.id, null);
    setAgentCurrent('a', undefined);
  });
  const source = (partition: string, agent?: string) => {
    const id = newTab({ partition, agent, url: 'https://example.com' });
    setGuest(id, { getWebContentsId: () => 12 } as WebviewEl);
    guestReady(id);
    return id;
  };
  it('keeps the Agent and its cookie profile without stealing the front or redirecting its next tool', () => {
    const parent = source(AGENT_PARTITION, 'a');
    setAgentCurrent('a', parent);
    const front = newTab({ url });
    const child = openPopup({ id: 12, url });
    expect(tabOf(child!)).toMatchObject({ partition: AGENT_PARTITION, agent: 'a', url });
    expect(useBrowser.getState().active).toBe(front);
    expect(agentCurrentOf('a')).toBe(parent);
    frontTab(parent);
    openPopup({ id: 12, url });
    expect(useBrowser.getState().active).toBe(parent);
    setTakenOver('a', true);
    const visible = openPopup({ id: 12, url });
    expect(useBrowser.getState().active).toBe(visible);
  });
  it.each([SESSION_PARTITION, LOCAL_PARTITION, USER_PARTITION])('a user popup keeps the original profile %s', (partition) => {
    const parent = source(partition);
    const background = openPopup({ id: 12, url, background: true });
    expect(useBrowser.getState().active).toBe(parent);
    expect(tabOf(background!)?.partition).toBe(partition);
    const child = openPopup({ id: 12, url });
    expect(useBrowser.getState().active).toBe(child);
    expect(tabOf(child!)?.partition).toBe(partition);
    expect(tabOf(child!)?.agent).toBeUndefined();
    openPopup({ id: 12, url });
    expect(useBrowser.getState().active).toBe(child);
  });
  it('drops non-web addresses and events from a detached or unrecognized opener', () => {
    const parent = source(AGENT_PARTITION, 'a');
    for (const target of ['file:///tmp/a', 'about:blank', 'data:text/plain,hi']) {
      expect(openPopup({ id: 12, url: target })).toBeUndefined();
    }
    expect(openPopup({ id: 99, url })).toBeUndefined();
    setGuest(parent, null);
    expect(openPopup({ id: 12, url })).toBeUndefined();
    expect(useBrowser.getState().tabs).toHaveLength(1);
  });
});
