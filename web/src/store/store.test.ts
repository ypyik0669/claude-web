// Store-level regressions. The store touches browser globals at import time, so they are stubbed first and the
// ws client is replaced by a scripted fake.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (req: any) => unknown;
const fake = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  listeners: new Set<(e: any) => void>(),
  sent: [] as any[],
}));

vi.mock('@/ws/client', () => ({
  authToken: () => null,
  ws: {
    onStatus: null as null | ((c: boolean) => void),
    connect() { /* no socket in tests */ },
    on(l: (e: any) => void) { fake.listeners.add(l); return () => fake.listeners.delete(l); },
    async request(req: any) {
      fake.sent.push(req);
      const h = fake.handlers.get(req.kind);
      if (!h) return null;
      return h(req);
    },
  },
}));

const mem = new Map<string, string>();
let useStore: typeof import('./index').useStore;
let onLayoutAction: typeof import('./index').onLayoutAction;
let ws: typeof import('@/ws/client').ws;

beforeAll(async () => {
  vi.stubGlobal('window', { matchMedia: undefined });
  vi.stubGlobal('document', { addEventListener() {}, hasFocus: () => true, documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} }, classList: { toggle() {}, add() {}, remove() {} } } });
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
  vi.stubGlobal('location', { search: '', protocol: 'http:', host: 'x' });
  ({ useStore, onLayoutAction } = await import('./index'));
  ({ ws } = await import('@/ws/client'));
  useStore.getState().init();
});

const emit = (e: any) => { for (const l of fake.listeners) l(e); };

beforeEach(async () => {
  fake.handlers.clear();
  fake.sent.length = 0;
  const { createConversation } = await import('@/model/conversation');
  useStore.setState({
    sessions: [{ sessionId: 's1', cwd: '/w', title: 't', lastModified: 0 } as any],
    open: { s1: { sessionId: 's1', cwd: '/w', conv: createConversation(), version: 0, state: 'idle', pending: [], loading: false, queue: [], draft: '', feedback: {} } },
    settings: {},
    toasts: [],
  });
});

it('announces automatic compaction once in the foreground, expires it and keeps the real records', async () => {
  const { lastAutoCompaction } = await import('@/model/conversation');
  const boundary = (uuid: string, trigger = 'auto') => emit({ kind: 'session.event', sessionId: 's1',
    message: { type: 'system', subtype: 'compact_boundary', uuid, compact_metadata: { trigger, pre_tokens: 245_000 } } });
  const previous = useStore.getState().activeId;
  vi.useFakeTimers();
  try {
    useStore.setState({ activeId: null });
    boundary('background');
    expect(useStore.getState().toasts).toHaveLength(0);
    useStore.setState({ activeId: 's1' });
    boundary('a');
    boundary('b');
    expect(useStore.getState().toasts.map(t => t.text)).toEqual(['上下文已自动压缩（245K tok）']);
    vi.advanceTimersByTime(3300);
    boundary('b');
    boundary('manual', 'manual');
    expect(useStore.getState().toasts).toHaveLength(0);
    const items = useStore.getState().open.s1.conv.items;
    expect(items.map(it => it.id)).toEqual(['background', 'a', 'b', 'manual']);
    expect(lastAutoCompaction(items)?.id).toBe('b');
  } finally {
    vi.useRealTimers();
    useStore.setState({ activeId: previous });
  }
});

// 2026-10-19 user report: thinking on deepseek-v4.1-flash crawled on long after the relay had finished. Every delta
// was a store update and a render of the whole conversation — 10–33 ms each in a real window, so ~30–95 deltas/s
// against a model that streams one token per delta at 100+ tokens/s.
describe('streamed deltas', () => {
  const sev = (event: any) => ({ kind: 'session.event', sessionId: 's1', message: { type: 'stream_event', event, session_id: 's1', uuid: `u-${Math.random()}`, parent_tool_use_id: null } });
  const frames: ((now?: number) => void)[] = [];
  beforeEach(() => { frames.length = 0; vi.stubGlobal('requestAnimationFrame', (f: (now?: number) => void) => { frames.push(f); return frames.length; }); });

  it('go into the conversation at once but render once per frame; anything else renders at once and takes them along', () => {
    emit(sev({ type: 'message_start', message: { id: 'm1', model: 'deepseek-v4.1-flash' } }));
    emit(sev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }));
    frames.splice(0).forEach((f) => f());
    const v0 = useStore.getState().open.s1.version;
    for (let i = 0; i < 50; i++) emit(sev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'ab' } }));
    const o = useStore.getState().open.s1;
    expect((o.conv.items.at(-1) as any).blocks[0].thinking).toHaveLength(100);
    expect(o.version).toBe(v0); // not yet rendered
    expect(frames.length).toBe(1); // one frame asked for, not 50
    const s0 = useStore.getState().open.s1.streamed ?? 0;
    frames.splice(0).forEach((f) => f());
    expect(useStore.getState().open.s1.version).toBe(v0 + 1);
    // counted apart: earlier turns are drawn against `version - streamed`, which a frame of deltas leaves alone
    expect(useStore.getState().open.s1.streamed).toBe(s0 + 1);
    // a frame with nothing new does not render
    expect(frames.length).toBe(0);
    // more deltas, then something else before the frame: it renders at once, the frame later has nothing left to do
    emit(sev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'cd' } }));
    emit({ kind: 'session.state', sessionId: 's1', state: 'running' });
    const v1 = useStore.getState().open.s1.version;
    expect(v1).toBeGreaterThan(v0 + 1);
    frames.splice(0).forEach((f) => f());
    expect(useStore.getState().open.s1.version).toBe(v1);
  });

  it('coalesces 120 Hz paints without losing tokens or delaying state changes', () => {
    emit(sev({ type: 'message_start', message: { id: 'm1', model: 'deepseek-v4.1-flash' } }));
    emit(sev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
    const write = () => emit(sev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } }));
    const paint = (t: number) => frames.splice(0).forEach((f) => f(t));
    const current = () => useStore.getState().open.s1;
    const initial = current().version;
    write();
    paint(1000);
    expect(current().version).toBe(initial + 1);
    for (const t of [1008, 1016, 1025]) {
      write();
      paint(t);
      expect(frames).toHaveLength(1);
    }
    expect(current().version).toBe(initial + 1);
    expect((current().conv.items.at(-1) as any).blocks[0].text).toBe('xxxx');
    paint(1033);
    expect(current().version).toBe(initial + 2);
    expect(frames).toHaveLength(0);
    write();
    paint(1041);
    emit({ kind: 'session.state', sessionId: 's1', state: 'running' });
    expect(current().version).toBe(initial + 3);
    paint(1050);
    expect(frames).toHaveLength(0);
    expect(current().version).toBe(initial + 3);
  });

  it('keeps parallel text in memory and refreshes a visible second pane on its next frame', () => {
    const { activeId, layout } = useStore.getState();
    const current = () => useStore.getState().open.s1;
    const paint = (t: number) => {
      emit(sev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } }));
      frames.splice(0).forEach(f => f(t));
    };
    try {
      useStore.setState({ activeId: 'elsewhere' });
      emit(sev({ type: 'message_start', message: { id: 'm1', model: 'gpt' } }));
      emit(sev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
      paint(2000);
      const first = current().version;
      paint(2040);
      expect(current().version).toBe(first);
      const split = structuredClone(layout);
      const g = split.groups.find(item => item.id === split.activeGroupId)!;
      g.panes.extra = { ...g.panes[g.focusedPaneId], id: 'extra', activeTileId: 'two', tiles: [
        { id: 'two', kind: 'chat', sessionId: 's1', view: 'chat', wb: 'live' },
      ] };
      g.root = { type: 'split', id: 'pair', dir: 'row', ratio: 0.5, a: g.root, b: { type: 'leaf', paneId: 'extra' } };
      useStore.setState({ layout: split });
      paint(2080);
      expect(current().version).toBe(first + 1);
      expect((current().conv.items.at(-1) as any).blocks[0].text).toBe('xxx');
    } finally {
      useStore.setState({ activeId, layout });
    }
  });

  it('leaves a paint for typing while keeping text and stop events up to date', async () => {
    const { noteComposerInput } = await import('./index');
    const current = () => useStore.getState().open.s1;
    const delta = () => emit(sev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } }));
    const paint = (t: number) => frames.splice(0).forEach(f => f(t));
    emit(sev({ type: 'message_start', message: { id: 'm1', model: 'gpt' } }));
    emit(sev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
    delta(); paint(3000);
    const start = current().version;
    delta(); noteComposerInput(3030); paint(3033);
    expect(current().version).toBe(start);
    expect((current().conv.items.at(-1) as any).blocks[0].text).toBe('xx');
    noteComposerInput(3049); paint(3050);
    expect(current().version).toBe(start + 1);
    delta(); noteComposerInput(3080); paint(3083);
    emit({ kind: 'session.state', sessionId: 's1', state: 'idle' });
    expect(current().state).toBe('idle');
    expect((current().conv.items.at(-1) as any).blocks[0].text).toBe('xxx');
    paint(3100);
    expect(frames).toHaveLength(0);
  });

  it('a conversation that is not open ignores them (as before)', () => {
    emit({ kind: 'session.event', sessionId: 'nope', message: { type: 'stream_event', event: { type: 'message_start', message: { id: 'x' } }, session_id: 'nope', uuid: 'u', parent_tool_use_id: null } });
    frames.splice(0).forEach((f) => f());
    expect(useStore.getState().open.nope).toBeUndefined();
  });
});

// 2026-10-23 user report: a relay's log full of 「非流」 Claude calls at 1 t/s and 403s. Each turn end asked the engine for
// session.contextUsage, which it counts with the model's API part by part — where the relay has no count_tokens, as
// many non-streaming max_tokens:1 generations with no system prompt.
describe('turn end', () => {
  it('does not ask the engine for the context usage', () => {
    emit({ kind: 'session.event', sessionId: 's1', message: { type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's1', uuid: 'r1', duration_ms: 1, num_turns: 1, total_cost_usd: 0, usage: {} } });
    expect(fake.sent.map((r) => r.kind)).not.toContain('session.contextUsage');
  });
});

describe('send', () => {
  it('stamps turnStartedAt on the local echo (the SDK never echoes the user message)', async () => {
    await useStore.getState().send('s1', 'hi');
    const o = useStore.getState().open.s1;
    expect(o.state).toBe('running');
    expect(typeof o.conv.turnStartedAt).toBe('number');
    const t0 = o.conv.turnStartedAt!;
    // a steer mid-turn joins the running turn: the clock keeps counting from the first message
    await new Promise((r) => setTimeout(r, 5));
    await useStore.getState().send('s1', 'also this', undefined, true);
    expect(useStore.getState().open.s1.conv.turnStartedAt).toBe(t0);
  });
});

describe('stopAndRun', () => {
  it('keeps the other queued messages and sends at once when the interrupt already landed', async () => {
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, state: 'running', queue: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }] } } }));
    // the runner reports idle before the interrupt request resolves
    fake.handlers.set('session.interrupt', () => { emit({ kind: 'session.state', sessionId: 's1', state: 'idle' }); return null; });
    await useStore.getState().stopAndRun('s1', 'b');
    const o = useStore.getState().open.s1;
    expect(fake.sent.filter((r) => r.kind === 'session.send').map((r) => r.params.text)).toEqual(['B']);
    expect(o.queue.map((q) => q.text)).toEqual(['A', 'C']);
  });

  it('puts the chosen message first when the turn is still winding down', async () => {
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, state: 'running', queue: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }] } } }));
    await useStore.getState().stopAndRun('s1', 'b');
    expect(useStore.getState().open.s1.queue.map((q) => q.text)).toEqual(['B', 'A']);
    expect(fake.sent.some((r) => r.kind === 'session.send')).toBe(false);
  });
});

describe('respondPermission', () => {
  it('drops a card whose request was already answered elsewhere', async () => {
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, state: 'waiting', pending: [{ requestId: 'r1', sessionId: 's1', toolName: 'Bash', input: {} } as any] } } }));
    fake.handlers.set('permission.respond', () => { throw new Error('permission request not found (already answered?)'); });
    await useStore.getState().respondPermission('r1', { behavior: 'allow' });
    expect(useStore.getState().open.s1.pending).toEqual([]);
  });
});

// 2026-10-26 user report: the question card never showed — ChatView memoizes `ask` on the `pending` array, and a
// request pushed into the same array left the memo on its old (empty) result.
describe('permission.request', () => {
  it('replaces the pending array so memos on it see the new request', () => {
    const before = useStore.getState().open.s1.pending;
    emit({ kind: 'permission.request', request: { requestId: 'r1', sessionId: 's1', toolName: 'AskUserQuestion', input: { questions: [] } } });
    const after = useStore.getState().open.s1.pending;
    expect(after).not.toBe(before);
    expect(after.map((p) => p.requestId)).toEqual(['r1']);
  });
});

describe('setDraft', () => {
  it('does not create an entry for a session that is not open', () => {
    useStore.getState().setDraft('nope', 'x');
    expect(useStore.getState().open.nope).toBeUndefined();
  });
});

describe('composer inbox (页面标注 → a conversation\'s composer)', () => {
  const b = (id: string) => ({ id, name: `页面标注 · ${id} 处`, image: { mediaType: 'image/png', data: 'AA', url: 'data:image/png;base64,AA' }, text: 'note' });
  it('keeps what is handed to a conversation until its composer takes it, once', () => {
    const st = useStore.getState();
    st.addComposerAttachment('s1', b('1'));
    st.addComposerAttachment('s1', b('2'));
    st.addComposerAttachment('s2', b('3'));
    const inbox = useStore.getState().composerInbox.s1;
    // the same array while nothing changes for it (a stable selector result)
    useStore.setState({ toasts: [] });
    expect(useStore.getState().composerInbox.s1).toBe(inbox);
    expect(useStore.getState().takeComposerAttachments('s1').map((x) => x.id)).toEqual(['1', '2']);
    expect(useStore.getState().composerInbox.s1).toBeUndefined();
    expect(useStore.getState().takeComposerAttachments('s1')).toEqual([]);
    expect(useStore.getState().composerInbox.s2).toHaveLength(1);
  });
});

describe('reconnect', () => {
  it('re-syncs state from the runner and flushes the queue when the turn ended during the outage', async () => {
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, state: 'running', queue: [{ id: 'q', text: 'next' }] } } }));
    fake.handlers.set('sessions.list', () => [{ sessionId: 's1', cwd: '/w', title: 't', lastModified: 0, live: 'idle' }]);
    fake.handlers.set('session.info', () => ({ info: { sessionId: 's1', state: 'idle' }, pending: [] }));
    fake.handlers.set('transcript.load', () => []);
    fake.handlers.set('session.open', () => ({ sessionId: 's1', info: { sessionId: 's1', state: 'idle' }, history: [], pending: [] }));
    fake.handlers.set('settings.get', () => ({}));
    ws.onStatus!(true);
    await vi.waitFor(() => expect(fake.sent.some((r) => r.kind === 'session.send')).toBe(true));
    const o = useStore.getState().open.s1;
    expect(o.queue).toEqual([]);
    expect(fake.sent.find((r) => r.kind === 'session.send').params.text).toBe('next');
  });
});

describe('session library', () => {
  it('library.changed refetches the session list once, without a limit', async () => {
    fake.handlers.set('sessions.list', () => []);
    emit({ kind: 'library.changed' });
    await new Promise((r) => setTimeout(r, 0));
    const reqs = fake.sent.filter((r) => r.kind === 'sessions.list');
    expect(reqs.length).toBe(1);
    expect(reqs[0].limit).toBeUndefined();
  });

  it('imported sessions load through library.read and page older history with loadOlder', async () => {
    useStore.setState({ sessions: [{ sessionId: 'codex-abc', cwd: '/w', title: 'c', lastModified: 0, agent: 'codex' } as any], open: {} });
    const user = (uuid: string, text: string) => ({ type: 'user', uuid, message: { role: 'user', content: text } });
    fake.handlers.set('library.read', (req) => (req.cursor === 'c1' ? { messages: [user('u1', 'old')], next: undefined } : { messages: [user('u2', 'new')], next: 'c1' }));
    await useStore.getState().loadHistory('codex-abc', { focus: false });
    expect(fake.sent.some((r) => r.kind === 'transcript.load')).toBe(false);
    expect(useStore.getState().open['codex-abc'].historyCursor).toBe('c1');
    expect(await useStore.getState().loadOlder('codex-abc')).toBe(false);
    expect(useStore.getState().open['codex-abc'].conv.items.map((i) => i.id)).toEqual(['u1', 'u2']);
    fake.sent.length = 0;
    // no `next` → nothing more to fetch, and no request goes out
    expect(await useStore.getState().loadOlder('codex-abc')).toBe(false);
    expect(fake.sent.filter((r) => r.kind === 'library.read').length).toBe(0);
  });

  it('loadOlder returns true while there is more', async () => {
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, historyCursor: 'p1' } } }));
    fake.handlers.set('library.read', () => ({ messages: [], next: 'p2' }));
    expect(await useStore.getState().loadOlder('s1')).toBe(true);
    expect(fake.sent.find((r) => r.kind === 'library.read')).toMatchObject({ sessionId: 's1', cursor: 'p1' });
  });

  it('two concurrent loadOlder calls send one request and share its result', async () => {
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, historyCursor: 'p1' } } }));
    let release!: (v: unknown) => void;
    fake.handlers.set('library.read', () => new Promise((r) => { release = r; }));
    const a = useStore.getState().loadOlder('s1');
    const b = useStore.getState().loadOlder('s1');
    release({ messages: [], next: 'p2' });
    expect(await a).toBe(true);
    expect(await b).toBe(true);
    expect(fake.sent.filter((r) => r.kind === 'library.read').length).toBe(1);
  });

  it('a history reload while loadOlder is in flight discards the stale page', async () => {
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, historyCursor: 'p1' } } }));
    let release!: (v: unknown) => void;
    fake.handlers.set('library.read', () => new Promise((r) => { release = r; }));
    const p = useStore.getState().loadOlder('s1');
    // loadHistory replaced the conversation and minted a new cursor meanwhile
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, historyCursor: 'fresh' } } }));
    release({ messages: [{ type: 'user', uuid: 'old', message: { role: 'user', content: 'stale' } }], next: 'p0' });
    await p;
    const o = useStore.getState().open.s1;
    expect(o.conv.items.length).toBe(0);
    expect(o.historyCursor).toBe('fresh');
  });

  it('loadOlder rejects on failure and a later call can retry', async () => {
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, historyCursor: 'p1' } } }));
    fake.handlers.set('library.read', () => Promise.reject(new Error('boom')));
    await expect(useStore.getState().loadOlder('s1')).rejects.toThrow('boom');
    fake.handlers.set('library.read', () => ({ messages: [], next: undefined }));
    expect(await useStore.getState().loadOlder('s1')).toBe(false);
    expect(fake.sent.filter((r) => r.kind === 'library.read').length).toBe(2);
  });

  it('library.changed and library.discovered refresh the library sources', async () => {
    fake.handlers.set('sessions.list', () => []);
    fake.handlers.set('library.sources', () => [{ kind: 'codex', name: 'Codex', installed: true, detected: true, joined: false, dismissed: false, enabled: false }]);
    emit({ kind: 'library.discovered', kinds: ['codex'] });
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.sent.filter((r) => r.kind === 'library.sources').length).toBe(1);
    expect(useStore.getState().librarySources.map((x) => x.kind)).toEqual(['codex']);
    emit({ kind: 'library.changed' });
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.sent.filter((r) => r.kind === 'library.sources').length).toBe(2);
  });

  it('an open session that vanishes on library.changed is marked deleted — unless its source was just left', async () => {
    useStore.setState({ deletedSessions: {}, sessions: [{ sessionId: 's1', cwd: '/w', title: 't', lastModified: 0 } as any, { sessionId: 'codex-z', cwd: '/w', title: 'z', lastModified: 0, agent: 'codex' } as any] });
    useStore.setState((s) => ({ open: { ...s.open, 'codex-z': { ...s.open.s1, sessionId: 'codex-z' } } }));
    fake.handlers.set('sessions.list', () => []);
    fake.handlers.set('library.sources', () => [
      { kind: 'claude', name: 'Claude Code', installed: true, detected: true, joined: true, dismissed: false, enabled: true },
      { kind: 'codex', name: 'Codex', installed: true, detected: true, joined: false, dismissed: false, enabled: false },
    ]);
    emit({ kind: 'library.changed' });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(useStore.getState().deletedSessions).toEqual({ s1: true });
  });

  it('no deleted mark when the source reported a listing error', async () => {
    useStore.setState({ deletedSessions: {}, sessions: [{ sessionId: 's1', cwd: '/w', title: 't', lastModified: 0 } as any] });
    fake.handlers.set('sessions.list', () => []);
    fake.handlers.set('library.sources', () => [{ kind: 'claude', name: 'Claude Code', installed: true, detected: true, joined: true, dismissed: false, enabled: true, error: 'EACCES' }]);
    emit({ kind: 'library.changed' });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(useStore.getState().deletedSessions).toEqual({});
  });

  it('the deleted mark clears when the session is listed again', async () => {
    useStore.setState({ deletedSessions: { s1: true, gone: true } });
    fake.handlers.set('sessions.list', () => [{ sessionId: 's1', cwd: '/w', title: 't', lastModified: 0 }]);
    await useStore.getState().refreshSessions();
    expect(useStore.getState().deletedSessions).toEqual({ gone: true });
  });

  it('a failed history load keeps the reason in loadError (the chat shows it with a retry)', async () => {
    useStore.setState({ sessions: [{ sessionId: 'codex-e', cwd: '/w', title: 'c', lastModified: 0, agent: 'codex' } as any], open: {} });
    fake.handlers.set('library.read', () => Promise.reject(new Error('thread not found')));
    await useStore.getState().loadHistory('codex-e', { focus: false });
    expect(useStore.getState().open['codex-e'].loadError).toBe('thread not found');
    fake.handlers.set('library.read', () => ({ messages: [], next: undefined }));
    await useStore.getState().loadHistory('codex-e', { focus: false });
    expect(useStore.getState().open['codex-e'].loadError).toBeUndefined();
  });

  it('libraryOp sends library.<op> with the payload; sources and filter live on the store', async () => {
    fake.handlers.set('library.rename', () => ({ ok: true }));
    await useStore.getState().libraryOp('rename', { sessionId: 's1', title: 'x' });
    expect(fake.sent.find((r) => r.kind === 'library.rename')).toMatchObject({ sessionId: 's1', title: 'x' });
    fake.handlers.set('library.sources', () => [{ kind: 'codex', name: 'Codex', installed: true, detected: true, joined: false, dismissed: false, enabled: false }]);
    await useStore.getState().loadLibrarySources();
    expect(useStore.getState().librarySources.map((x) => x.kind)).toEqual(['codex']);
    expect(useStore.getState().sourceFilter).toBe('all');
    useStore.getState().setSourceFilter('codex');
    expect(useStore.getState().sourceFilter).toBe('codex');
  });
});

describe('workbench chrome (redesign phase 1)', () => {
  let SIMPLIFIED_NOTICE = '';
  beforeAll(async () => { ({ SIMPLIFIED_NOTICE } = await import('@/ui/terms')); });
  const meta = (settings: Record<string, unknown>) => {
    fake.handlers.set('workspaces.list', () => []);
    fake.handlers.set('sessions.meta', () => ({}));
    fake.handlers.set('schedules.list', () => []);
    fake.handlers.set('settings.get', () => ({ ...settings }));
  };

  it('keeps the latest user toggle when an old metadata refresh races with it, then accepts outside changes', async () => {
    const compact = 'ui.taskBeacon.compact';
    meta({ 'ui.workbench': true });
    let finish!: (settings: object) => void;
    fake.handlers.set('settings.get', () => new Promise<object>(r => { finish = r; }));
    const st = useStore.getState();
    const stale = st.loadMeta();
    await st.setSetting(compact, true);
    finish({ 'ui.workbench': true, [compact]: false, other: 'keep me' });
    await stale;
    expect(useStore.getState().settings).toMatchObject({ [compact]: true, other: 'keep me' });

    let saved!: () => void;
    fake.handlers.set('settings.set', () => new Promise<void>(r => { saved = r; }));
    const write = st.setSetting(compact, false);
    meta({ 'ui.workbench': true, [compact]: true });
    await st.loadMeta();
    expect(useStore.getState().settings[compact]).toBe(false);
    saved();
    await write;
    await st.loadMeta();
    expect(useStore.getState().settings[compact]).toBe(true);
  });

  it('ignores stale metadata and provider responses that finish after the newer refresh', async () => {
    const st = useStore.getState();
    let finishMeta!: (s: object) => void;
    let finishProviders!: (p: unknown[]) => void;
    meta({});
    fake.handlers.set('settings.get', () => new Promise<object>(r => { finishMeta = r; }));
    fake.handlers.set('providers.list', () => new Promise<unknown[]>(r => { finishProviders = r; }));
    const stale = Promise.all([st.loadMeta(), st.loadProviders()]);
    meta({ 'ui.workbench': true, defaultProviderId: 'new' });
    fake.handlers.set('providers.list', () => [{ id: 'new' }]);
    await Promise.all([st.loadMeta(), st.loadProviders()]);
    finishMeta({ 'ui.workbench': true, defaultProviderId: 'old' });
    finishProviders([]);
    await stale;
    expect(useStore.getState().settings.defaultProviderId).toBe('new');
    expect(useStore.getState().providers.map(p => p.id)).toEqual(['new']);
    useStore.setState({ providers: [] });
  });

  it('first load decides ui.workbench once (a fresh window without a saved layout: off)', async () => {
    meta({});
    await useStore.getState().loadMeta();
    expect(useStore.getState().settings['ui.workbench']).toBe(false);
    expect(fake.sent.filter((r) => r.kind === 'settings.set' && r.key === 'ui.workbench').map((r) => r.value)).toEqual([false]);
    fake.sent.length = 0;
    meta({ 'ui.workbench': true });
    await useStore.getState().loadMeta();
    expect(useStore.getState().settings['ui.workbench']).toBe(true);
    expect(fake.sent.some((r) => r.kind === 'settings.set')).toBe(false);
    expect(useStore.getState().toasts).toEqual([]); // a fresh install gets no 「界面已简化」 notice
  });

  it('an old user landing on the quiet UI gets the notice once, and the flag is stored in meta.json', async () => {
    meta({ onboarded: true });
    await useStore.getState().loadMeta();
    expect(useStore.getState().settings['ui.workbench']).toBe(false);
    expect(useStore.getState().toasts.map((t) => t.text)).toEqual([SIMPLIFIED_NOTICE]);
    expect(fake.sent.filter((r) => r.kind === 'settings.set').map((r) => [r.key, r.value])).toEqual([['ui.workbench', false], ['ui.simplifiedNotice', true]]);
    useStore.setState({ toasts: [] });
    fake.sent.length = 0;
    meta({ onboarded: true, 'ui.workbench': false, 'ui.simplifiedNotice': true });
    await useStore.getState().loadMeta();
    expect(useStore.getState().toasts).toEqual([]);
    expect(fake.sent.some((r) => r.kind === 'settings.set')).toBe(false);
  });

  it('a second tab shows up as a tab (the strip appears on its own); the old single-window forcing is gone', () => {
    useStore.setState({ settings: { 'ui.singleWindow': true } });
    const pane = () => { const l = useStore.getState().layout; const g = l.groups.find((x) => x.id === l.activeGroupId)!; return g.panes[g.focusedPaneId]; };
    useStore.getState().openInPane('s1', 'replace');
    expect(pane().tiles.map((t) => (t.kind === 'chat' ? t.sessionId : t.id))).toEqual(['s1']);
    useStore.getState().openTile({ id: 'doc-x', kind: 'doc', path: '/w/a.ts' }, 'tab');
    expect(pane().tiles.map((t) => (t.kind === 'chat' ? t.sessionId : t.id))).toEqual(['s1', 'doc-x']);
    useStore.getState().dispatchLayout({ t: 'tile.close', paneId: pane().id, tileId: 'doc-x' });
    expect(pane().tiles).toHaveLength(1);
  });

  it('setActive (sidebar / palette / notification) with a document in front opens the conversation next to it', () => {
    const pane = () => { const l = useStore.getState().layout; const g = l.groups.find((x) => x.id === l.activeGroupId)!; return g.panes[g.focusedPaneId]; };
    const ids = () => pane().tiles.map((t) => (t.kind === 'chat' ? `chat:${t.sessionId}` : t.id));
    useStore.getState().openInPane('s1', 'replace');
    useStore.getState().openTile({ id: 'doc-y', kind: 'doc', path: '/w/b.ts' }, 'tab');
    useStore.getState().setDocDirty('doc-y', true);
    useStore.getState().setActive('s2');
    expect(ids()).toEqual(['chat:s1', 'doc-y', 'chat:s2']);
    expect(useStore.getState().dirtyDocs['doc-y']).toBe(true);
    useStore.getState().setDocDirty('doc-y', false);
    useStore.getState().dispatchLayout({ t: 'tile.close', paneId: pane().id, tileId: 'doc-y' });
    useStore.getState().dispatchLayout({ t: 'tile.close', paneId: pane().id, tileId: pane().tiles[1].id });
  });

  it('on a phone the right panel is the bottom drawer (phase 7): the same toggle, the same dock — one terminal; putting it away leaves the desktop layout alone (review 7 M4)', () => {
    useStore.setState({ mobile: true, toasts: [], sheetAt: 0 });
    useStore.getState().togglePanel('terminal');
    expect(useStore.getState().layout.dock).toMatchObject({ open: true, active: 'terminal' });
    expect(useStore.getState().sheetAt).toBeGreaterThan(0);
    expect(useStore.getState().toasts).toHaveLength(0);
    const shown = JSON.stringify(useStore.getState().layout.dock);
    useStore.getState().togglePanel('terminal'); // up → down: only the drawer goes, the tab (and its process) stays
    expect(useStore.getState().sheetAt).toBe(0);
    expect(JSON.stringify(useStore.getState().layout.dock)).toBe(shown);
    useStore.getState().togglePanel('terminal'); // and back up
    expect(useStore.getState().sheetAt).toBeGreaterThan(0);
    // a panel minimised on the desktop stays minimised there: the phone shows it whole without writing that down
    useStore.setState({ mobile: false });
    useStore.getState().dispatchLayout({ t: 'dock.set', patch: { minimized: true } });
    useStore.setState({ mobile: true, sheetAt: 0 });
    useStore.getState().togglePanel('files');
    expect(useStore.getState().layout.dock).toMatchObject({ active: 'files', minimized: true });
    expect(useStore.getState().sheetAt).toBeGreaterThan(0);
    // back on a desktop width: still the one terminal tab
    useStore.setState({ mobile: false, sheetAt: 0 });
    useStore.getState().dispatchLayout({ t: 'dock.set', patch: { minimized: false } });
    useStore.getState().togglePanel('terminal');
    expect(useStore.getState().layout.dock.tabs.filter((t) => t === 'terminal')).toHaveLength(1);
    useStore.getState().togglePanel('terminal');
    expect(useStore.getState().layout.dock).toMatchObject({ open: false, active: 'terminal' });
    expect(useStore.getState().layout.dock.tabs).toContain('terminal');
  });

  it('layout actions are announced before they apply — also a no-op one (onLayoutAction)', () => {
    const seen: string[] = [];
    const off = onLayoutAction((a) => seen.push(a.t));
    const l = useStore.getState().layout;
    useStore.getState().dispatchLayout({ t: 'group.activate', id: l.activeGroupId }); // already active: no change
    expect(useStore.getState().layout).toBe(l);
    off();
    useStore.getState().dispatchLayout({ t: 'group.activate', id: l.activeGroupId });
    expect(seen).toEqual(['group.activate']);
  });
});

describe('新对话默认权限 (ui.defaultMode) for new conversations opened anywhere (review 3 #6)', () => {
  const opened = () => fake.sent.filter((r) => r.kind === 'session.open').map((r) => r.params);
  beforeEach(() => {
    fake.handlers.set('session.open', (req: any) => ({ sessionId: req.params.sessionId ?? 'n1', info: { sessionId: req.params.sessionId ?? 'n1', state: 'idle', cwd: req.params.cwd }, history: [], pending: [] }));
    fake.handlers.set('sessions.list', () => []);
  });
  it('a new conversation without a mode gets the setting; an explicit mode and a resume keep theirs', async () => {
    useStore.setState({ settings: { 'ui.defaultMode': 'plan' } });
    await useStore.getState().openSession({ cwd: '/w' }, 'none'); // sidebar 新建 / Git view / board
    await useStore.getState().openSession({ cwd: '/w', worktree: 'wt' }, 'none'); // 新建 worktree 会话
    await useStore.getState().openSession({ cwd: '/w', permissionMode: 'acceptEdits' }, 'none'); // the welcome chip
    await useStore.getState().openSession({ sessionId: 's1', cwd: '/w' }, 'none'); // resume
    expect(opened().map((p: any) => p.permissionMode)).toEqual(['plan', 'plan', 'acceptEdits', undefined]);
  });
  // 2026-10-26 (desktop QA): 每步询问 is a choice, never 「unset」 — with 完全放开 as the default it must stay 每步询问
  // when opened and when a send reopens it after its process went away
  it.each([['default', 'bypassPermissions'], ['default', 'plan'], ['acceptEdits', 'default'], ['plan', 'bypassPermissions']] as const)('explicit %s over a %s default: opened and resumed in it', async (mode, def) => {
    fake.handlers.set('session.open', (req: any) => ({ sessionId: req.params.sessionId ?? 'n1', info: { sessionId: req.params.sessionId ?? 'n1', state: 'idle', cwd: req.params.cwd, permissionMode: req.params.permissionMode }, history: [], pending: [] }));
    fake.handlers.set('session.send', () => null);
    useStore.setState({ settings: { 'ui.defaultMode': def } });
    const sid = await useStore.getState().openSession({ cwd: '/w', permissionMode: mode }, 'none');
    useStore.setState((s) => ({ open: { ...s.open, [sid]: { ...s.open[sid], state: 'closed' } } }));
    await useStore.getState().send(sid, 'again');
    expect(opened().map((p: any) => [p.sessionId, p.permissionMode])).toEqual([[undefined, mode], [sid, mode]]);
  });
  // 2026-11-01 (real test of the Bot page): the background transcript load of a resumed conversation placed it in a
  // pane anyway — the window switched to the chat section and the Bot page was hidden right after it opened
  it("a resume opened with 'none' stays out of the workbench, its history loaded too", async () => {
    fake.handlers.set('transcript.load', () => []);
    const before = JSON.stringify(useStore.getState().layout);
    await useStore.getState().openSession({ sessionId: 'th1', cwd: '/w' }, 'none');
    await new Promise((r) => setTimeout(r, 20));
    expect(JSON.stringify(useStore.getState().layout)).toBe(before);
    expect(useStore.getState().open.th1).toBeDefined();
    expect(fake.sent.some((r) => r.kind === 'transcript.load' && r.sessionId === 'th1')).toBe(true);
  });
  it('no setting (or a bogus one): nothing is added', async () => {
    useStore.setState({ settings: { 'ui.defaultMode': 'yolo' } });
    await useStore.getState().openSession({ cwd: '/w' }, 'none');
    useStore.setState({ settings: {} });
    await useStore.getState().openSession({ cwd: '/w' }, 'none');
    expect(opened().map((p: any) => p.permissionMode)).toEqual([undefined, undefined]);
  });
});

describe('every fork starts as the conversation would go on (re-review M-1 / m-4)', () => {
  const opened = () => fake.sent.filter((r) => r.kind === 'session.open').map((r) => r.params);
  beforeEach(() => {
    fake.handlers.set('session.open', (req: any) => ({ sessionId: 'f1', info: { sessionId: 'f1', state: 'idle', cwd: req.params.cwd }, history: [], pending: [] }));
    fake.handlers.set('sessions.list', () => []);
  });
  it('a message\'s 分叉 (forkAt) on a conversation not running carries its chips\' picks, the provider explicitly', async () => {
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, state: 'history', resume: { providerId: 'p2', model: 'm2', permissionMode: 'plan' } } } }));
    await useStore.getState().forkAt('s1', 'u1');
    expect(opened()).toEqual([expect.objectContaining({ sessionId: 's1', resumeAt: 'u1', providerId: 'p2', model: 'm2', permissionMode: 'plan' })]);
  });
  it('a running conversation\'s fork carries its live model / mode / effort and provider; on the account over an older record, the account', async () => {
    const { forkCarry } = await import('./index');
    useStore.setState((s) => ({ open: { ...s.open, s1: { ...s.open.s1, state: 'idle', info: { sessionId: 's1', state: 'idle', cwd: '/w', model: 'm1', permissionMode: 'acceptEdits', effort: 'low', providerId: 'p1' } as any } } }));
    expect(forkCarry('s1')).toEqual({ model: 'm1', permissionMode: 'acceptEdits', effort: 'low', providerId: 'p1' });
    useStore.setState((s) => ({ sessionMeta: { s1: { providerId: 'p9' } }, open: { ...s.open, s1: { ...s.open.s1, info: { sessionId: 's1', state: 'idle', cwd: '/w', model: 'm1' } as any } } }));
    expect(forkCarry('s1')).toEqual({ model: 'm1', providerId: 'claude' });
    // not open in this window: nothing — the server takes the original's record
    expect(forkCarry('elsewhere')).toEqual({});
    useStore.setState({ sessionMeta: {} });
  });
});

describe('an open session remembers the worktree it was started in (re-review 3 Important 1)', () => {
  beforeEach(() => {
    const id = (p: any) => p.sessionId ?? (p.worktree ? 'wt1' : 'n2');
    fake.handlers.set('session.open', (req: any) => ({ sessionId: id(req.params), info: { sessionId: id(req.params), state: 'starting', cwd: req.params.cwd }, history: [], pending: [] }));
    fake.handlers.set('sessions.list', () => []);
  });
  it('openSession({worktree}) keeps the root as cwd and records the worktree; reopening without it keeps it', async () => {
    await useStore.getState().openSession({ cwd: '/repo', worktree: 'task-1' }, 'none');
    expect(useStore.getState().open.wt1).toMatchObject({ cwd: '/repo', worktree: 'task-1' });
    await useStore.getState().openSession({ sessionId: 'wt1', cwd: '/repo' }, 'none');
    expect(useStore.getState().open.wt1.worktree).toBe('task-1');
    await useStore.getState().openSession({ cwd: '/repo' }, 'none'); // an ordinary one: no worktree at all
    expect('worktree' in useStore.getState().open.n2).toBe(false);
  });
});

describe('isLastPrompt (重跑 the last one asks again in place; an earlier one forks)', () => {
  it('shares one reverse scan across toolbars and invalidates on a new open session snapshot', async () => {
    const { latestPrompt } = await import('./index');
    const o = useStore.getState().open.s1;
    let reads = 0;
    const items = o.conv.items;
    items.push({ kind: 'user', get id() { reads++; return 'u1'; } } as any, { kind: 'user', id: 'h', hidden: true } as any);
    for (let i = 0; i < 80; i++) expect(latestPrompt(o)).toBe('u1');
    expect(reads).toBe(1);
    items.push({ kind: 'user', id: 'u2' } as any);
    expect(latestPrompt({ ...o, version: o.version + 1 })).toBe('u2');
    items.length = 0;
    expect(latestPrompt({ ...o, version: o.version + 2 })).toBeNull();
    expect(latestPrompt(undefined)).toBeNull();
  });
  it('no message typed after it; meta lines (a /model output) do not count', async () => {
    const { isLastPrompt } = await import('./index');
    const items = [{ kind: 'user', id: 'u1' }, { kind: 'assistant', id: 'a1' }, { kind: 'user', id: 'u2' }, { kind: 'result', id: 'r' }, { kind: 'user', id: 'm', meta: true }];
    expect(isLastPrompt(items, 'u2')).toBe(true);
    expect(isLastPrompt(items, 'u1')).toBe(false);
    expect(isLastPrompt(items, 'nope')).toBe(false);
  });
  it('a bot conversation\'s hidden kickoff / 已批准 is never the prompt, and does not make the one before it older', async () => {
    const { isLastPrompt } = await import('./index');
    const items = [{ kind: 'user', id: 'k', hidden: true }, { kind: 'assistant', id: 'a0' }, { kind: 'user', id: 'u1' }, { kind: 'assistant', id: 'a1' }, { kind: 'user', id: 'c', hidden: true }, { kind: 'assistant', id: 'a2' }];
    expect(isLastPrompt(items, 'u1')).toBe(true);
    expect(isLastPrompt(items, 'c')).toBe(false);
    expect(isLastPrompt(items, 'k')).toBe(false);
  });
});

// 2026-10-26 QA: the permission chip of a conversation that is not running shows the server's answer to
// session.resumeMode — what the next send will really run in — not this window's copy of the record and default
describe('loadResumeMode', () => {
  it('keeps what the server would resume the conversation in; an older server (no answer) leaves the window\'s copy', async () => {
    useStore.setState({ resumeModes: {} });
    fake.handlers.set('session.resumeMode', (req) => ({ permissionMode: req.sessionId === 's1' ? 'bypassPermissions' : undefined }));
    await useStore.getState().loadResumeMode('s1');
    expect(fake.sent.find((r) => r.kind === 'session.resumeMode')).toEqual({ kind: 'session.resumeMode', sessionId: 's1' });
    expect(useStore.getState().resumeModes.s1).toBe('bypassPermissions');
    fake.handlers.set('session.resumeMode', () => ({ permissionMode: 'default' }));
    await useStore.getState().loadResumeMode('s1');
    expect(useStore.getState().resumeModes.s1).toBe('default');
    fake.handlers.set('session.resumeMode', () => { throw new Error('unknown request'); });
    await useStore.getState().loadResumeMode('s1');
    expect(useStore.getState().resumeModes.s1).toBeUndefined();
    await useStore.getState().loadResumeMode('s2');
    expect(useStore.getState().resumeModes.s2).toBeUndefined();
  });
});

describe('loadResumeMode: replies out of order', () => {
  it('an older reply that comes back after a newer one is dropped', async () => {
    useStore.setState({ resumeModes: {} });
    const gates: ((v: unknown) => void)[] = [];
    fake.handlers.set('session.resumeMode', () => new Promise((res) => gates.push(res)));
    const first = useStore.getState().loadResumeMode('s1');
    const second = useStore.getState().loadResumeMode('s1');
    gates[1]({ permissionMode: 'bypassPermissions' });
    await second;
    gates[0]({ permissionMode: 'default' });
    await first;
    expect(useStore.getState().resumeModes.s1).toBe('bypassPermissions');
  });
  // another machine's meta.changed does not reach this window, its sessions.changed does: the chips already asked
  // about ask again, so a mode recorded over there shows here
  it('sessions.changed asks again for every conversation already asked about', async () => {
    useStore.setState({ resumeModes: { s1: 'default' } });
    fake.handlers.set('session.resumeMode', () => ({ permissionMode: 'bypassPermissions' }));
    fake.sent.length = 0;
    for (const l of fake.listeners) l({ kind: 'sessions.changed' });
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.sent.filter((r) => r.kind === 'session.resumeMode').map((r) => r.sessionId)).toEqual(['s1']);
    expect(useStore.getState().resumeModes.s1).toBe('bypassPermissions');
  });
});
