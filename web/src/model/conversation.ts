// Pure reducer: SDK messages (live or from transcript) -> renderable conversation tree.
// Kept framework-free so it can be unit tested against captured message streams (see __fixtures__).
import { classifyError, type ErrorKind } from './health';
import { tr } from '@/i18n';

export interface TextBlock { type: 'text'; text: string }
export interface ThinkingBlock {
  type: 'thinking';
  thinking: string;
  redacted?: boolean;
  /** how long the model thought (「思考了 12 秒」): stream start → stop, or in a transcript the line before → this line */
  ms?: number;
  /** client clock when the streamed block started (internal: turned into `ms` at its stop) */
  startedAt?: number;
}
export interface ToolResult {
  content: string;
  isError: boolean;
  raw?: unknown;
  /** SDK `tool_use_result`: the tool's full Output object (FileReadOutput, GrepOutput, BashOutput, ...). */
  structured?: unknown;
  /** data: URIs of image blocks inside the tool_result (Read of an image, MCP screenshots). */
  images?: string[];
  ts?: string;
}
export interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
  inputJson?: string; // partial json while streaming
  result?: ToolResult;
  children: Item[]; // subagent messages (parent_tool_use_id === id)
  progress?: { elapsed: number; summary?: string; lastTool?: string };
  status: 'streaming' | 'pending' | 'running' | 'done' | 'error';
  /** cut off when its request was stopped (the CLI's interrupt note came after it): not a failure — the row says
   *  已停止, the turn summary counts it as what it was */
  stopped?: boolean;
  startedAt?: number;
}
export type Block = TextBlock | ThinkingBlock | ToolUseBlock;

/** `session` = a reference to another library session (`sessionId`; `name` is its title when referenced). */
export interface Attachment { kind: 'image' | 'text' | 'file' | 'folder' | 'session'; name: string; size?: number; path?: string; sessionId?: string; error?: string }

export interface UserItem {
  kind: 'user';
  id: string; // transcript uuid (client-minted on send, so local echo == transcript id)
  ts?: string;
  text: string;
  images: string[];
  attachments?: Attachment[];
  /** 跨对话工具: sent by Claude in another conversation (server sessions-mcp `<cw-from>`) */
  from?: { sessionId: string; title: string };
  meta?: boolean;
  /** 值班 Bot: sent by the server, not typed (the kickoff, the 「已批准…继续」 after a thread approval). Still starts its
   *  turn (unlike `meta`), but it is no prompt: not shown, not edited, re-run or rewound to, does not spend a suggestion */
  hidden?: boolean;
  raw?: unknown;
}
export interface AssistantItem {
  kind: 'assistant';
  id: string; // API message id when known, else uuid
  uuid?: string; // last SDK wrapper uuid seen for this message (chain position, fork anchor)
  userMessageUuid?: string; // client uuid of the user message this turn answers (first frame only)
  ts?: string;
  model?: string;
  blocks: Block[];
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  streaming: boolean;
  parentToolUseId: string | null;
  error?: string;
  errorKind?: ErrorKind;
  aborted?: boolean;
}
export interface SystemItem { kind: 'system'; id: string; ts?: string; subtype: string; text: string; data?: unknown; level?: 'info' | 'warn' | 'error' }
export interface ResultItem {
  kind: 'result';
  id: string;
  ts?: string;
  subtype: string;
  durationMs: number;
  apiMs: number;
  firstTokenMs?: number;
  elapsedMs?: number;
  context?: ContextUsage;
  costUsd: number;
  /** no real price for this turn (non-Claude model, Codex, ACP): `costUsd` is 0, show 「费用未知」 */
  costUnknown?: boolean;
  numTurns: number;
  isError: boolean;
  text?: string;
  usage?: unknown;
  errorKind?: ErrorKind;
  terminalReason?: string;
  apiStatus?: number | null;
  userMessageUuid?: string;
  queuedTurnCount?: number;
  /** made from the transcript and the ledger for a turn that did not run in this window (server sessions/history.ts) */
  fromHistory?: boolean;
  /** …from the answers' usage alone: no price at all — the line leaves the cost out (totals count it as unknown) */
  costAbsent?: boolean;
  /** how long the conversation sat between the previous turn's end and this one's start (a cache that went cold) */
  idleBeforeMs?: number;
}
export type Item = UserItem | AssistantItem | SystemItem | ResultItem;

/** Codex keeps appending to the same assistant message across a compaction. A separate
 * divider after that message would stay below every future block for the rest of the turn. */
export function isAutoCompaction(it?: Item): it is SystemItem & { subtype: 'compact'; data: { trigger: 'auto' } } {
  return it?.kind === 'system' && it.subtype === 'compact' && (it.data as { trigger?: unknown } | undefined)?.trigger === 'auto';
}

export function lastAutoCompaction(items: readonly Item[]): SystemItem | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (isAutoCompaction(item)) return item;
  }
}

export interface TaskInfo {
  id: string;
  toolUseId?: string;
  description: string;
  type?: string;
  subagentType?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  startedAt: number;
  endedAt?: number;
  summary?: string;
  lastTool?: string;
  usage?: unknown;
  outputFile?: string;
  backgrounded?: boolean;
}

/**
 * Context usage in either spelling: the `/context` result line has `total_tokens` / `raw_max_tokens`, the SDK's
 * getContextUsage answer `totalTokens` / `rawMaxTokens` (the meter read only the first and showed 0 / 0 for it).
 */
export function contextUsageOf(u: any): ContextUsage {
  const total = u.totalTokens ?? u.total_tokens ?? 0;
  const max = u.rawMaxTokens ?? u.raw_max_tokens ?? u.maxTokens ?? 0;
  const over = u.overLimit ?? u.over_limit;
  return { percentage: u.percentage ?? Math.round((total / Math.max(1, max)) * 100), totalTokens: total, maxTokens: max, model: u.model, overLimit: over ? { tokensOver: over.tokensOver ?? over.tokens_over, kind: over.kind } : undefined };
}
export interface ContextUsage { percentage: number; totalTokens: number; maxTokens: number; model?: string; overLimit?: { tokensOver: number; kind: string }; /** read off the last answer's usage (a conversation not running here), not reported by the process */ estimated?: boolean }
export interface RateLimitState { status: 'allowed' | 'allowed_warning' | 'rejected'; resetsAt?: number; type?: string; utilization?: number; errorCode?: string; at: number }

export interface Conversation {
  items: Item[]; // top-level (parent_tool_use_id === null)
  toolIndex: Map<string, ToolUseBlock>; // tool_use id -> block (any depth)
  tasks: Map<string, TaskInfo>;
  streaming: Map<string, AssistantItem>; // parentToolUseId ('' for top) -> item receiving deltas
  lastResult?: ResultItem;
  // health signals (client clock)
  lastEventAt?: number;
  lastModelCallAt?: number;
  runningTool?: { id: string; name: string; since: number; elapsed?: number } | null;
  /** client clock at the start of the turn in flight — what the composer's run card counts up from */
  turnStartedAt?: number;
  compacting: boolean;
  contextUsage?: ContextUsage;
  rateLimit?: RateLimitState;
  /** uuids retracted by refusal fallback / supersedes — kept so a late duplicate is ignored */
  retracted: Set<string>;
  /** the last transcript timestamp applied (a thinking line's time is counted from it) */
  lastTs?: string;
  /** the last turn is still running in another program (Codex's own app / CLI): the read ended with `cw_elsewhere` */
  elsewhere?: { agent: string };
  /** the engine's guess at the next prompt (SDK `prompt_suggestion`, after a turn) — grey in the empty composer, Tab
   *  takes it; the next user message clears it. Not an item: it is not part of the conversation */
  suggestion?: string;
  /** a 值班 Bot's own conversation: the server's hidden blocks (<cw-bot-events>, kickoff, continue) are hidden — only here */
  botThread?: boolean;
}

/** The marker a read ends with when another program is in the middle of its last turn (server `codex-items.ts`). */
export const ELSEWHERE = 'cw_elsewhere';

export function createConversation(o?: { botThread?: boolean }): Conversation {
  return { items: [], toolIndex: new Map(), tasks: new Map(), streaming: new Map(), compacting: false, retracted: new Set(), ...(o?.botThread ? { botThread: true } : {}) };
}

const key = (p: string | null | undefined) => p ?? '';
let clock: () => number = () => Date.now();
/** Test hook: inject a fake clock. */
export function setConversationClock(fn: () => number) {
  clock = fn;
}

function containerFor(c: Conversation, parent: string | null | undefined): Item[] {
  if (!parent) return c.items;
  const t = c.toolIndex.get(parent);
  if (t) return t.children;
  // parent unknown yet (subagent transcript before its tool_use) — attach at top level
  return c.items;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b: any) => (b.type === 'text' ? b.text : '')).join('');
  return '';
}

function contentImages(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const b of content as any[]) {
    if (b?.type !== 'image') continue;
    const s = b.source ?? {};
    if (s.type === 'base64' && s.data) out.push(`data:${s.media_type ?? 'image/png'};base64,${s.data}`);
    else if (s.type === 'url' && s.url) out.push(s.url);
  }
  return out;
}

function isToolResultOnly(content: unknown): boolean {
  return Array.isArray(content) && content.length > 0 && content.every((b: any) => b?.type === 'tool_result');
}

/** A whole message the server sent for a 值班 Bot (`decodeAttachments` → hidden). */
function isBotHidden(c: Conversation, content: unknown): boolean {
  if (!c.botThread) return false;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n') : '';
  return text.includes('<cw-bot-') && !!decodeAttachments(text, { bot: true }).hidden;
}

/** A message the user wrote: not a meta line (a reminder, command output), not one the server sent for a bot. */
export function isPrompt(it: { kind: string; meta?: boolean; hidden?: boolean }): boolean {
  return it.kind === 'user' && !it.meta && !it.hidden;
}

function findItem(c: Conversation, parent: string | null | undefined, pred: (i: Item) => boolean): Item | undefined {
  const arr = containerFor(c, parent);
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i])) return arr[i];
  return undefined;
}

/** `system` subtypes `applySystem` turns into items, tasks or a flag something draws from (all others it ignores). */
const DRAWN_SYSTEM = new Set(['status', 'cw_notice', 'cw_context', 'compact_boundary', 'task_started', 'task_progress', 'task_updated', 'task_notification', 'background_tasks_changed', 'local_command_output', 'api_retry', 'model_refusal_fallback', 'model_refusal_no_fallback', 'informational', 'notification', 'permission_denied', ELSEWHERE]);

/**
 * A message the store renders with the next frame, like a streamed delta, instead of as a whole message: deltas, a
 * running tool's elapsed seconds (`tool_progress`, every second), and the system messages the reducer ignores — the
 * official binary sends `thinking_tokens` 5–11 times a second while it thinks (2026-11-17 profile), and each one, as
 * a whole message, moved the settled version: every earlier turn and every settled view was drawn again for nothing.
 */
export function isLightMessage(m: any): boolean {
  if (!m) return false;
  if (m.type === 'stream_event' || m.type === 'tool_progress') return true;
  return m.type === 'system' && typeof m.subtype === 'string' && !DRAWN_SYSTEM.has(m.subtype);
}

/** Mutates `c` in place; caller is responsible for triggering re-render (we bump a version). */
export function applyMessage(c: Conversation, m: any): void {
  if (m && m.type !== 'stream_event') c.lastEventAt = clock();
  else if (m?.type === 'stream_event') c.lastEventAt = clock();
  if (m?.type === 'system' && m.subtype === ELSEWHERE) {
    c.elsewhere = { agent: typeof m.agent === 'string' ? m.agent : '' };
    return;
  }
  // anything after it: this window has the conversation again
  if (c.elsewhere) c.elsewhere = undefined;
  dispatch(c, m);
  if (typeof m?.timestamp === 'string') c.lastTs = m.timestamp;
}

function dispatch(c: Conversation, m: any): void {
  switch (m.type) {
    case 'stream_event':
      return applyStream(c, m);
    case 'assistant':
      return applyAssistant(c, m);
    case 'user':
      return applyUser(c, m);
    case 'result':
      return applyResult(c, m);
    case 'system':
      return applySystem(c, m);
    case 'tool_progress': {
      const t = c.toolIndex.get(m.tool_use_id);
      if (t) {
        t.progress = { ...(t.progress ?? {}), elapsed: m.elapsed_time_seconds };
        if (t.status === 'pending') t.status = 'running';
      }
      if (!m.parent_tool_use_id) c.runningTool = { id: m.tool_use_id, name: m.tool_name, since: clock() - (m.elapsed_time_seconds ?? 0) * 1000, elapsed: m.elapsed_time_seconds };
      return;
    }
    case 'rate_limit_event': {
      const i = m.rate_limit_info ?? {};
      c.rateLimit = { status: i.status ?? 'allowed', resetsAt: i.resetsAt, type: i.rateLimitType, utilization: i.utilization, errorCode: i.errorCode, at: clock() };
      if (i.status === 'rejected') c.items.push({ kind: 'system', id: m.uuid ?? `rl-${clock()}`, subtype: 'rate_limit', level: 'warn', text: tr('额度已用尽（{labelLimit}）{v}', { labelLimit: labelLimit(i.rateLimitType), v: i.resetsAt ? ` · ${resetText(i.resetsAt)}` : '' }), data: i });
      return;
    }
    case 'prompt_suggestion':
      c.suggestion = typeof m.suggestion === 'string' && m.suggestion.trim() ? m.suggestion.trim() : undefined;
      return;
    case 'conversation_reset':
      c.suggestion = undefined;
      c.items = [];
      c.toolIndex.clear();
      c.streaming.clear();
      c.tasks.clear();
      c.items.push({ kind: 'system', id: m.uuid ?? `reset-${clock()}`, subtype: 'reset', text: tr('对话已重置（/clear）'), data: m.new_conversation_id });
      return;
    default:
      return;
  }
}

function labelLimit(t?: string) {
  return t === 'five_hour' ? tr('5 小时窗口') : t === 'seven_day' ? tr('7 天窗口') : t === 'seven_day_opus' ? tr('7 天 Opus') : t === 'seven_day_sonnet' ? tr('7 天 Sonnet') : t === 'overage' ? tr('超额') : t ?? '';
}
function resetText(resetsAt: number) {
  const ms = resetsAt * (resetsAt < 1e12 ? 1000 : 1) - clock();
  if (ms <= 0) return tr('即将重置');
  const m = Math.round(ms / 60_000);
  return m < 60 ? tr('{m} 分钟后重置', { m }) : tr('{m} 小时 {m2} 分后重置', { m: Math.floor(m / 60), m2: m % 60 });
}

/**
 * The block each stream index of an item feeds. A streamed block is appended to its item where it starts, never put
 * AT its stream index: the indices skip blocks this view does not draw (server_tool_use / advisor_tool_result /
 * web_search_tool_result…), a relay may start counting at 1, and an agent's synthesised turn (ACP / Codex,
 * server/src/agents/normalize.ts) counts only its text / thinking blocks while each tool call comes as a whole
 * `assistant` frame of the same message — an index past the end left a hole in `blocks`, which `for…of` reads as
 * undefined (2026-11-17, ccb 2.8.4-cw.7: the whole conversation page fell over in turnPlan). Deltas and stops find
 * their block by its index here, not by a position, so the array can change under them.
 */
const streamed = new WeakMap<AssistantItem, Map<number, Block>>();
const blockAt = (item: AssistantItem, index: number): Block | undefined => streamed.get(item)?.get(index);

/** Only a delta appending to the current last block can take the local
 * render path. An earlier block can change grouping, and a tool input can
 * affect the plan, title or progress elsewhere. */
export function textTarget(c: Conversation, m: any): TextBlock | ThinkingBlock | null {
  if (m?.type !== 'stream_event' || m.event?.type !== 'content_block_delta') return null;
  const cur = c.streaming.get(key(m.parent_tool_use_id));
  if (!cur?.streaming) return null;
  const b = blockAt(cur, m.event.index);
  if (!b || cur.blocks.at(-1) !== b) return null;
  if (b.type === 'text' && m.event.delta?.type === 'text_delta') return b;
  if (b.type === 'thinking' && m.event.delta?.type === 'thinking_delta') return b;
  return null;
}

function applyStream(c: Conversation, m: any) {
  const ev = m.event;
  if (!ev || typeof ev !== 'object') return;
  const k = key(m.parent_tool_use_id);
  let cur = c.streaming.get(k);
  if (ev.type === 'message_start') {
    // a previous message on this lane that never got message_stop (stream dropped mid-way and the CLI retried)
    // will never finish now — without this it keeps its streaming cursor / "思考中" row for good
    if (cur) cur.streaming = false;
    cur = { kind: 'assistant', id: ev.message?.id ?? m.uuid, uuid: m.uuid, ts: new Date(clock()).toISOString(), model: ev.message?.model, blocks: [], streaming: true, parentToolUseId: m.parent_tool_use_id ?? null };
    if (m.user_message_uuid) cur.userMessageUuid = m.user_message_uuid;
    c.streaming.set(k, cur);
    containerFor(c, m.parent_tool_use_id).push(cur);
    if (!m.parent_tool_use_id) { c.lastModelCallAt = clock(); c.runningTool = null; }
    return;
  }
  if (!cur) return;
  if (m.user_message_uuid && !cur.userMessageUuid) cur.userMessageUuid = m.user_message_uuid;
  if (ev.type === 'content_block_start') {
    const b = ev.content_block ?? {};
    let block: Block | undefined;
    if (b.type === 'text') block = { type: 'text', text: b.text ?? '' };
    else if (b.type === 'thinking') block = { type: 'thinking', thinking: b.thinking ?? '', startedAt: clock() };
    else if (b.type === 'redacted_thinking') block = { type: 'thinking', thinking: '', redacted: true, startedAt: clock() };
    else if (b.type === 'tool_use') {
      const tb: ToolUseBlock = { type: 'tool_use', id: b.id, name: b.name, input: b.input ?? {}, inputJson: '', children: [], status: 'streaming', startedAt: clock() };
      c.toolIndex.set(b.id, tb);
      block = tb;
    }
    let map = streamed.get(cur);
    if (!map) streamed.set(cur, (map = new Map()));
    if (!block) { map.delete(ev.index); return; } // not drawn here: its deltas and stop find nothing
    cur.blocks.push(block);
    map.set(ev.index, block);
  } else if (ev.type === 'content_block_delta') {
    const b = blockAt(cur, ev.index);
    const d = ev.delta;
    if (!b || !d) return;
    if (d.type === 'text_delta' && b.type === 'text') b.text += d.text;
    else if (d.type === 'thinking_delta' && b.type === 'thinking') b.thinking += d.thinking;
    else if (d.type === 'input_json_delta' && b.type === 'tool_use') {
      b.inputJson = (b.inputJson ?? '') + d.partial_json;
      try {
        b.input = JSON.parse(b.inputJson);
      } catch {
        /* partial */
      }
    }
  } else if (ev.type === 'content_block_stop') {
    const b = blockAt(cur, ev.index);
    if (b?.type === 'thinking' && b.startedAt !== undefined) {
      b.ms = Math.max(0, clock() - b.startedAt);
      delete b.startedAt;
    }
    if (b?.type === 'tool_use') {
      if (b.inputJson) {
        try {
          b.input = JSON.parse(b.inputJson);
        } catch {
          /* keep */
        }
      }
      b.status = 'pending';
      if (!m.parent_tool_use_id) c.runningTool = { id: b.id, name: b.name, since: clock() };
    }
  } else if (ev.type === 'message_delta') {
    // only the fields it carries: Anthropic's message_delta usage is often just output_tokens (the ring reads the rest)
    if (ev.usage) cur.usage = cur.usage ? { ...cur.usage, ...presentUsage(ev.usage) } : toUsage(ev.usage);
  } else if (ev.type === 'message_stop') {
    cur.streaming = false;
    c.streaming.delete(k);
  }
}

function toUsage(u: any) {
  return { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 };
}

function presentUsage(u: any): Partial<ReturnType<typeof toUsage>> {
  const out: Partial<ReturnType<typeof toUsage>> = {};
  if (typeof u.input_tokens === 'number') out.input = u.input_tokens;
  if (typeof u.output_tokens === 'number') out.output = u.output_tokens;
  if (typeof u.cache_read_input_tokens === 'number') out.cacheRead = u.cache_read_input_tokens;
  if (typeof u.cache_creation_input_tokens === 'number') out.cacheWrite = u.cache_creation_input_tokens;
  return out;
}

function evict(c: Conversation, uuids: string[] | undefined) {
  if (!uuids?.length) return;
  const set = new Set(uuids);
  for (const u of uuids) c.retracted.add(u);
  const prune = (arr: Item[]) => {
    for (let i = arr.length - 1; i >= 0; i--) {
      const it = arr[i];
      const id = it.kind === 'assistant' ? it.uuid ?? it.id : it.id;
      if (set.has(id)) {
        if (it.kind === 'assistant') for (const b of it.blocks) if (b?.type === 'tool_use') c.toolIndex.delete(b.id);
        arr.splice(i, 1);
        continue;
      }
      if (it.kind === 'assistant') for (const b of it.blocks) if (b?.type === 'tool_use') prune(b.children);
    }
  };
  prune(c.items);
}

/** A transcript's thinking line: from the line before it (the user's message, the last tool result) to this one. */
function thinkingMs(prev: string | undefined, at: unknown): number | undefined {
  if (!prev || typeof at !== 'string') return undefined;
  const a = Date.parse(prev), b = Date.parse(at);
  return Number.isNaN(a) || Number.isNaN(b) || b < a ? undefined : b - a;
}

function applyAssistant(c: Conversation, m: any) {
  if (m.uuid && c.retracted.has(m.uuid)) return;
  evict(c, m.supersedes);
  const msg = m.message ?? {};
  const parent = m.parent_tool_use_id ?? null;
  const k = key(parent);
  const content: any[] = Array.isArray(msg.content) ? msg.content.filter((b: unknown) => !!b && typeof b === 'object') : typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : [];
  // Resuming a conversation (a provider switch respawns the CLI) the CLI may nudge itself with a meta "Continue from
  // where you left off." and answer it with a synthetic "No response requested." — bookkeeping, not a reply. Other
  // synthetic messages (API errors) stay visible.
  if (msg.model === '<synthetic>' && content.length && content.every((b) => b?.type === 'text' && String(b.text).trim() === 'No response requested.')) return;
  // Find the item this belongs to: streaming item, or an earlier final item with the same API id.
  let item = c.streaming.get(k);
  if (item && msg.id && item.id !== msg.id) item = undefined;
  if (!item && msg.id) item = findItem(c, parent, (i) => i.kind === 'assistant' && i.id === msg.id) as AssistantItem | undefined;
  if (!item) {
    item = { kind: 'assistant', id: msg.id ?? m.uuid, ts: m.timestamp ?? new Date(clock()).toISOString(), model: msg.model, blocks: [], streaming: false, parentToolUseId: parent };
    containerFor(c, parent).push(item);
    if (!parent) c.lastModelCallAt = clock();
  }
  if (m.uuid) item.uuid = m.uuid;
  if (m.user_message_uuid) item.userMessageUuid = m.user_message_uuid;
  if (m.aborted) item.aborted = true;
  item.model = msg.model ?? item.model;
  if (msg.usage) item.usage = toUsage(msg.usage);
  if (m.error) {
    item.error = typeof m.error === 'string' ? m.error : JSON.stringify(m.error);
    item.errorKind = classifyError({ error: typeof m.error === 'string' ? m.error : undefined, text: contentText(msg.content) });
  }
  if (m.context_usage) c.contextUsage = toContextUsage(m.context_usage);
  // Merge blocks: the CLI emits one assistant message per content block (same message id) — append blocks we do not have.
  for (const b of content) {
    if (b.type === 'tool_use') {
      const existing = c.toolIndex.get(b.id);
      if (existing) {
        existing.input = b.input ?? existing.input;
        existing.inputJson = undefined;
        if (existing.status === 'streaming') existing.status = 'pending';
        if (!item.blocks.includes(existing)) item.blocks.push(existing);
        continue;
      }
      const tb: ToolUseBlock = { type: 'tool_use', id: b.id, name: b.name, input: b.input ?? {}, children: [], status: 'pending', startedAt: clock() };
      c.toolIndex.set(b.id, tb);
      item.blocks.push(tb);
      if (!parent && !c.runningTool) c.runningTool = { id: b.id, name: b.name, since: clock() };
    } else if (b.type === 'text') {
      const last = item.blocks[item.blocks.length - 1];
      // a streamed text block will already exist with identical text
      if (last?.type === 'text' && (last.text === b.text || item.streaming)) last.text = b.text;
      else if (!item.blocks.some((x) => x.type === 'text' && x.text === b.text) && !restates(item, 'text', b.text)) item.blocks.push({ type: 'text', text: b.text });
    } else if (b.type === 'thinking' || b.type === 'redacted_thinking') {
      const redacted = b.type === 'redacted_thinking';
      const t = redacted ? '' : b.thinking ?? '';
      if (!item.blocks.some((x) => x.type === 'thinking' && x.thinking === t && !!x.redacted === redacted) && !(t && restates(item, 'thinking', t))) {
        const last = item.blocks[item.blocks.length - 1];
        if (last?.type === 'thinking' && item.streaming) { last.thinking = t; last.redacted = redacted || undefined; }
        else {
          const ms = thinkingMs(c.lastTs, m.timestamp);
          item.blocks.push({ type: 'thinking', thinking: t, redacted: redacted || undefined, ...(ms !== undefined ? { ms } : {}) });
        }
      }
    }
  }
  // nothing here leaves a hole any more (streamed blocks are appended, see `streamed`); kept as the last line of defence
  item.blocks = item.blocks.filter(Boolean);
  if (!content.some((b) => b.type === 'tool_use') || msg.stop_reason) {
    // keep streaming flag until message_stop arrives; final assistant message w/o stream implies done
    if (!c.streaming.has(k)) item.streaming = false;
  }
}

/**
 * An agent's synthesised turn closes with one frame that restates all of its text (and thinking) run together; the
 * pieces were streamed already, on both sides of its tool calls. Not a new block when it is exactly those pieces.
 */
function restates(item: AssistantItem, kind: 'text' | 'thinking', whole: string): boolean {
  const parts = item.blocks.flatMap((x) => (x.type === 'text' && kind === 'text' ? [x.text] : x.type === 'thinking' && kind === 'thinking' ? [x.thinking] : []));
  return parts.length > 1 && parts.join('') === whole;
}

function toContextUsage(u: any): ContextUsage {
  return contextUsageOf(u);
}

/** `<attached kind="file" name="a.txt" path="C:\x\a.txt" size="123">` markers appended by the composer; decoded for display. */
// a self-closing marker ends at its `/>`: before 2026-11-17 its optional body reached to the NEXT marker's
// `</attached>` (a folder reference, then a long paste / a PDF's text), and every chip in between disappeared
export const ATTACH_RE = /\n*<attached\s+kind="(image|text|file|folder)"\s+name="([^"]*)"(?:\s+path="([^"]*)")?(?:\s+size="(\d+)")?\s*(?:\/>|>(?:(?:(?!<attached\s)[\s\S])*?<\/attached>)?)/g;

/**
 * Session references: the composer appends `<session-ref id="…" title="…" />`; the server expands it
 * before the agent sees it into `<referenced-session id="…" title="…">briefing</referenced-session>`
 * (or a self-closing one carrying `error="…"`), which is what a reloaded transcript contains. Both
 * decode to the same chip. Attribute values are HTML-attribute-escaped (&quot; &amp; &lt; &gt;).
 */
export const SESSION_REF_RE = /\n*<(session-ref|referenced-session)\s+([^>]*?)\s*(?:\/>|>[\s\S]*?<\/referenced-session>)/g;

export function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function unescapeAttr(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function attrOf(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m ? unescapeAttr(m[1]) : undefined;
}

export function sessionRefMarker(id: string, title: string): string {
  return `<session-ref id="${escapeAttr(id)}" title="${escapeAttr(title)}" />`;
}

// a whole message from another conversation (server sessions-mcp/format.ts `fromMarker`)
const FROM_RE = /^<cw-from ([^>]*)>\n([\s\S]*)\n<\/cw-from>$/;
// 值班 Bot (server bots/thread.ts): what happened since the user's last message, ahead of what they typed — for the model
const BOT_EVENTS_RE = /^<cw-bot-events>([\s\S]*?)<\/cw-bot-events>\n*/;
// …and whole messages the server sends on the bot's behalf: the kickoff, the 「已批准…继续」 after a thread approval
const BOT_HIDDEN_RE = /^<(cw-bot-kickoff|cw-bot-continue)>[\s\S]*<\/\1>$/;

/**
 * What a local command printed, without the CLI's wrapper: switching the model mid-conversation leaves
 * `<local-command-stdout>Set model to glm-5.3-flash</local-command-stdout>` in the transcript, and the meta line showed
 * the tags as they are (2026-11-21, found testing the packaged build). Anything else comes back unchanged.
 */
export function localCommandText(text: string): string {
  const m = /^\s*<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>\s*$/.exec(text);
  return m ? m[2].trim() : text;
}

/**
 * `bot`: the text is from a 值班 Bot's own conversation — only there are the server's <cw-bot-…> blocks taken out (the
 * server strips them from anything else it is sent, server bots/tags.ts; anywhere else they are shown as they are).
 */
export function decodeAttachments(text: string, o?: { bot?: boolean }): { text: string; attachments: Attachment[]; from?: { sessionId: string; title: string }; botEvents?: string; hidden?: true } {
  const attachments: Attachment[] = [];
  let from: { sessionId: string; title: string } | undefined;
  let botEvents: string | undefined;
  const ev = o?.bot ? BOT_EVENTS_RE.exec(text) : null;
  if (ev) {
    botEvents = ev[1].trim();
    text = text.slice(ev[0].length);
  }
  if (o?.bot && BOT_HIDDEN_RE.test(text.trim())) return { text: '', attachments, ...(botEvents !== undefined ? { botEvents } : {}), hidden: true };
  const fm = FROM_RE.exec(text.trim());
  if (fm) {
    from = { sessionId: attrOf(fm[1], 'session') ?? '', title: attrOf(fm[1], 'title') ?? '' };
    text = fm[2];
  }
  let clean = text.replace(ATTACH_RE, (_m, kind, name, path, size) => {
    attachments.push({ kind, name, path: path || undefined, size: size ? Number(size) : undefined });
    return '';
  });
  if (clean.includes('<session-ref ') || clean.includes('<referenced-session ')) {
    clean = clean.replace(SESSION_REF_RE, (_m, _tag, attrs: string) => {
      const sessionId = attrOf(attrs, 'id') ?? '';
      attachments.push({ kind: 'session', name: attrOf(attrs, 'title') || sessionId, sessionId, error: attrOf(attrs, 'error') });
      return '';
    });
  }
  return { text: clean.replace(/\n{3,}$/, '\n\n').trimEnd(), attachments, ...(from ? { from } : {}), ...(botEvents !== undefined ? { botEvents } : {}) };
}

function applyUser(c: Conversation, m: any) {
  if (m.uuid && c.retracted.has(m.uuid)) return;
  // someone said something (here or in another window): the guess at it is spent. A tool result is not someone.
  // Nor is the server speaking for a bot (its kickoff, its 「已批准…继续」).
  if (!m.parent_tool_use_id && !m.isMeta && !isToolResultOnly(m.message?.content) && !isBotHidden(c, m.message?.content)) c.suggestion = undefined;
  // the server's copy of a message sent from wherever (hub `cw_echo`): the window that sent it already shows it under
  // the same uuid (store `send`); every other window — the phone's, the computer's — shows it now instead of only the
  // answer. A steer joins the turn already running: it does not restart its clock.
  if (m.cw_echo) {
    if (m.uuid && c.items.some((i) => i.id === m.uuid)) return;
    if (m.priority === 'now' && c.turnStartedAt) {
      const at = c.turnStartedAt;
      applyUser(c, { ...m, cw_echo: undefined });
      c.turnStartedAt = at;
      return;
    }
  }
  const msg = m.message ?? {};
  const parent = m.parent_tool_use_id ?? null;
  const content: any[] = Array.isArray(msg.content) ? msg.content : typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : [];
  const results = content.filter((b) => b.type === 'tool_result');
  if (results.length) {
    for (const r of results) {
      const t = c.toolIndex.get(r.tool_use_id);
      if (!t) continue;
      const structured = m.tool_use_result;
      const images = contentImages(r.content);
      // Read of an image: the structured output carries the base64 too
      if (!images.length && structured && typeof structured === 'object' && (structured as any).type === 'image' && (structured as any).file?.base64) {
        const f = (structured as any).file;
        images.push(`data:${f.type ?? 'image/png'};base64,${f.base64}`);
      }
      t.result = { content: contentText(r.content), isError: !!r.is_error, raw: r.content, structured, images: images.length ? images : undefined, ts: m.timestamp };
      t.status = r.is_error ? 'error' : 'done';
      if (c.runningTool?.id === r.tool_use_id) c.runningTool = null;
    }
    if (results.length === content.length) return;
  }
  const rawText = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const images = contentImages(content);
  if (!rawText && !images.length) return;
  // the CLI's own note when a request is stopped (official 2.1.283: "[Request interrupted by user for tool use]" on the
  // stream when the turn is stopped mid tool call; "[Request interrupted by user]" in a workflow agent's transcript
  // when its script fails and aborts it): not words the user typed, and not always the user's doing — a line, like
  // the turn's 已中断 (an agent's drawer has no result line to say it)
  if (!images.length && /^\[Request interrupted by user/.test(rawText.trim())) {
    const list = containerFor(c, parent);
    // "… for tool use": it cut calls off — the last step's that did not finish (their result is the CLI's refusal
    // text, an error). Without it the stop came while the model answered: an earlier failure stays a failure
    const last = /for tool use/.test(rawText) ? [...list].reverse().find((i) => i.kind === 'assistant' || (i.kind === 'user' && !i.meta)) : undefined;
    if (last?.kind === 'assistant') {
      for (const b of last.blocks) {
        if (b?.type !== 'tool_use' || (b.status === 'done' && !b.result?.isError)) continue;
        b.stopped = true;
        b.status = 'error';
        if (c.runningTool?.id === b.id) c.runningTool = null;
      }
    }
    list.push({ kind: 'system', id: m.uuid ?? `int-${clock()}`, ts: m.timestamp, subtype: 'interrupted', text: tr('已中断') });
    return;
  }
  // `is_meta`: the SDK's history reader (getSessionMessages) marks what the CLI wrote as meta — and the compaction
  // summary, and lines shown only in the transcript — this way, never with `isMeta`: a reopened conversation showed
  // them as the user's own messages (server/src/sessions/history.ts's startsTurn reads it too)
  const isMeta = m.isMeta || m.is_meta || m.isSynthetic || /^<(command-name|local-command|system-reminder|task-notification)/.test(rawText.trim());
  const decoded = decodeAttachments(rawText, { bot: c.botThread });
  const { attachments, from } = decoded;
  const text = isMeta ? localCommandText(decoded.text) : decoded.text;
  const hidden = decoded.hidden || (isMeta && !text.trim() && !images.length && !attachments.length) || undefined;
  containerFor(c, parent).push({ kind: 'user', id: m.uuid ?? String(Math.random()), ts: m.timestamp, text, images, attachments: attachments.length ? attachments : undefined, ...(from ? { from } : {}), meta: isMeta, ...(hidden ? { hidden } : {}), raw: m });
  if (!parent && !isMeta) c.turnStartedAt = clock();
}

/** A result's `errors` as words for the user: the CLI also puts its own bookkeeping there (official 2.1.283 on a
 *  stopped turn: "[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"), which is not one. */
export function shownErrors(errors: unknown): string | undefined {
  const list = (Array.isArray(errors) ? errors : []).filter((e): e is string => typeof e === 'string' && !!e.trim() && !e.startsWith('[ede_diagnostic]'));
  return list.length ? list.join('; ') : undefined;
}

/** When the turn a result ends started: its prompt's time (history, a send of this window), else the turn clock. */
function turnBeganAt(c: Conversation): number | undefined {
  for (let i = c.items.length - 1; i >= 0; i--) {
    const it = c.items[i];
    if (it.kind === 'result') break;
    if (it.kind !== 'user' || it.meta) continue;
    const t = it.ts ? Date.parse(it.ts) : NaN;
    return Number.isNaN(t) ? c.turnStartedAt : t;
  }
  return c.turnStartedAt;
}

function applyResult(c: Conversation, m: any) {
  // an agent's turn may end with no answer of its own to carry it (a turn of tool calls, a /compact): the result does
  if (m.context_usage) c.contextUsage = toContextUsage(m.context_usage);
  const errText = m.is_error ? m.result ?? shownErrors(m.errors) : undefined;
  const prevEnd = c.lastResult?.ts ? Date.parse(c.lastResult.ts) : NaN;
  const start = turnBeganAt(c);
  const idle = start !== undefined && !Number.isNaN(prevEnd) ? start - prevEnd : NaN;
  const r: ResultItem = {
    kind: 'result',
    id: m.uuid,
    ts: typeof m.timestamp === 'string' ? m.timestamp : new Date(clock()).toISOString(),
    subtype: m.subtype,
    durationMs: m.duration_ms,
    apiMs: m.duration_api_ms,
    ...(m.context_usage ? { context: toContextUsage(m.context_usage) } : {}),
    ...(Number.isFinite(m.cw_first_token_ms) && m.cw_first_token_ms >= 0 ? { firstTokenMs: m.cw_first_token_ms } : {}),
    ...(Number.isFinite(m.cw_elapsed_ms) && m.cw_elapsed_ms >= 0 ? { elapsedMs: m.cw_elapsed_ms } : {}),
    costUsd: m.total_cost_usd,
    ...(m.cost_unknown ? { costUnknown: true } : {}),
    numTurns: m.num_turns,
    isError: !!m.is_error,
    text: errText,
    usage: m.usage,
    terminalReason: m.terminal_reason,
    apiStatus: m.api_error_status,
    userMessageUuid: m.user_message_uuid,
    queuedTurnCount: m.queued_turn_count,
    ...(m.cw_history ? { fromHistory: true } : {}),
    ...(m.cw_cost_absent ? { costAbsent: true } : {}),
    ...(idle > 0 ? { idleBeforeMs: idle } : {}),
  };
  if (r.isError || (m.terminal_reason && !['completed', 'max_turns', 'tool_deferred', 'background_requested'].includes(m.terminal_reason))) {
    r.errorKind = classifyError({ status: m.api_error_status, terminalReason: m.terminal_reason, text: errText ?? m.result, rateLimitStatus: c.rateLimit?.status, rateLimitErrorCode: c.rateLimit?.errorCode });
  }
  c.items.push(r);
  c.lastResult = r;
  // any tool still pending at end of turn is finished
  for (const t of c.toolIndex.values()) if (t.status === 'pending' || t.status === 'running' || t.status === 'streaming') t.status = 'done';
  for (const s of c.streaming.values()) s.streaming = false;
  c.streaming.clear();
  c.runningTool = null;
  c.turnStartedAt = undefined;
  c.compacting = false;
}

function applySystem(c: Conversation, m: any) {
  switch (m.subtype) {
    case 'init':
      return;
    case 'status': {
      if (m.status === 'compacting') c.compacting = true;
      else if (c.compacting && m.status !== 'compacting') c.compacting = false;
      if (m.compact_result === 'failed') c.items.push({ kind: 'system', id: m.uuid ?? `cf-${clock()}`, subtype: 'compact_failed', level: 'error', text: tr('上下文压缩失败{v}', { v: m.compact_error ? `：${m.compact_error}` : '' }) });
      return;
    }
    case 'cw_context': {
      // how full an agent's context is, as each model call reports it (Codex: the last call against its window) — the
      // composer's ring draws it; no item. Drawn (DRAWN_SYSTEM): the settled view moves, once per call
      if (m.context_usage) c.contextUsage = toContextUsage(m.context_usage);
      return;
    }
    case 'cw_notice': {
      // a line from Claude Web itself (server session-runner `notice`): what it is doing for this conversation
      if (typeof m.text === 'string' && m.text) c.items.push({ kind: 'system', id: m.uuid ?? `cwn-${clock()}`, subtype: 'notice', level: 'info', text: m.text });
      return;
    }
    case 'compact_boundary': {
      c.compacting = false;
      if (m.uuid && c.items.some(it => it.kind === 'system' && it.subtype === 'compact' && it.id === m.uuid)) return;
      const meta = m.compact_metadata ?? {};
      const pre = Number.isFinite(meta.pre_tokens) && meta.pre_tokens > 0 ? meta.pre_tokens : 0;
      const post = meta.post_tokens;
      const pct = pre && typeof post === 'number' && post >= 0 && post <= pre ? Math.round(((pre - post) / pre) * 100) : undefined;
      const head = meta.trigger === 'auto' ? tr('上下文已自动压缩') : tr('上下文已压缩');
      const tokens = pre >= 1000 ? `${Math.round(pre / 1000)}K` : pre;
      const text = pct !== undefined ? tr('{head} · 释放 {pct}%', { head, pct })
        : pre ? tr('{head}（{tokens} tok）', { head, tokens }) : head;
      c.items.push({ kind: 'system', id: m.uuid, subtype: 'compact', text, data: meta });
      return;
    }
    case 'task_started': {
      c.tasks.set(m.task_id, { id: m.task_id, toolUseId: m.tool_use_id, description: m.description, type: m.task_type, subagentType: m.subagent_type, status: 'running', startedAt: clock(), backgrounded: m.is_backgrounded });
      const t = m.tool_use_id && c.toolIndex.get(m.tool_use_id);
      if (t) t.status = 'running';
      return;
    }
    case 'task_progress': {
      const t = c.tasks.get(m.task_id);
      if (t) {
        t.summary = m.summary ?? t.summary;
        t.lastTool = m.last_tool_name ?? t.lastTool;
        t.usage = m.usage ?? t.usage;
      }
      const tb = m.tool_use_id && c.toolIndex.get(m.tool_use_id);
      if (tb) tb.progress = { ...(tb.progress ?? { elapsed: 0 }), summary: m.summary, lastTool: m.last_tool_name };
      return;
    }
    case 'task_updated': {
      const t = c.tasks.get(m.task_id);
      if (t && m.patch) Object.assign(t, { description: m.patch.description ?? t.description, backgrounded: m.patch.is_backgrounded ?? t.backgrounded });
      return;
    }
    case 'task_notification': {
      const t: TaskInfo = c.tasks.get(m.task_id) ?? { id: m.task_id, toolUseId: m.tool_use_id, description: m.summary, status: 'completed', startedAt: clock() };
      t.status = m.status;
      t.endedAt = clock();
      t.summary = m.summary;
      t.outputFile = m.output_file;
      t.usage = m.usage ?? t.usage;
      c.tasks.set(m.task_id, t);
      return;
    }
    case 'background_tasks_changed': {
      for (const bt of m.tasks ?? []) {
        const t = c.tasks.get(bt.task_id ?? bt.id);
        if (t) t.status = bt.status ?? t.status;
        else c.tasks.set(bt.task_id ?? bt.id, { id: bt.task_id ?? bt.id, description: bt.description ?? '', status: bt.status ?? 'running', startedAt: clock(), backgrounded: true, type: bt.type });
      }
      return;
    }
    case 'local_command_output':
      c.items.push({ kind: 'system', id: m.uuid, subtype: 'command', text: m.content ?? m.output ?? '' });
      return;
    case 'api_retry': {
      const kind = classifyError({ error: m.error, status: m.error_status });
      // a rejected key does not get better by retrying (the CLI tries ten times over minutes), and no response at all
      // shows only `unknown`: say what to check at once, under the first such line. Worded at display time for what
      // the conversation talks to — its provider or the Claude account (health `credentialHint` / `noResponseHint`);
      // the reducer does not know it. A first-byte timeout says how long it waited.
      const noReply = m.error_status == null && !m.no_response && (!m.error || m.error === 'unknown');
      const first = (m.attempt ?? 1) <= 1;
      const hint = first && kind === 'credential' ? { hintKey: 'credential' } : first && noReply ? { hintKey: 'no_response' } : {};
      const why = m.no_response ? tr('{waited_ms} 秒没有收到回应', { waited_ms: Math.round((m.no_response.waited_ms ?? 0) / 1000) }) : noReply ? tr('连不上服务器') : `${m.error ?? ''}${m.error_status ? ` HTTP ${m.error_status}` : ''}`;
      c.items.push({ kind: 'system', id: m.uuid, subtype: 'retry', level: 'warn', text: tr('API 重试 {attempt}/{max_retries}（{why}）{v}', { attempt: m.attempt ?? '', max_retries: m.max_retries ?? '', why, v: m.retry_delay_ms ? tr(' · {retry_delay_ms}s 后', { retry_delay_ms: Math.round(m.retry_delay_ms / 1000) }) : '' }), data: { kind, error: m.error, status: m.error_status, delayMs: m.retry_delay_ms, ...hint } });
      return;
    }
    case 'model_refusal_fallback':
      evict(c, m.retracted_message_uuids);
      c.items.push({ kind: 'system', id: m.uuid, subtype: 'refusal', level: 'warn', text: tr('模型拒答，已用 {fallback_model} 重试{v}', { fallback_model: m.fallback_model ?? tr('备用模型'), v: m.api_refusal_category ? `（${m.api_refusal_category}）` : '' }), data: m });
      return;
    case 'model_refusal_no_fallback':
      c.items.push({ kind: 'system', id: m.uuid, subtype: 'refusal', level: 'error', text: tr('模型拒答{v}{v2}', { v: m.api_refusal_category ? `（${m.api_refusal_category}）` : '', v2: m.api_refusal_explanation ? `：${m.api_refusal_explanation}` : '' }), data: m });
      return;
    case 'informational':
    case 'notification':
      c.items.push({ kind: 'system', id: m.uuid, subtype: m.subtype, text: m.message ?? m.content ?? JSON.stringify(m) });
      return;
    case 'permission_denied':
      c.items.push({ kind: 'system', id: m.uuid, subtype: 'denied', level: 'warn', text: tr('权限拒绝: {tool_name} {reason}', { tool_name: m.tool_name ?? '', reason: m.reason ?? '' }) });
      return;
    default:
      return;
  }
}

/**
 * Historical transcript messages have the same shape (type/message/parent_tool_use_id).
 *
 * `live` = a runner is still mid-turn on this session (you clicked a running session in the sidebar).
 * Then the trailing tool really is running and must keep saying so — sweeping it to `done` is how a
 * running command ends up wearing a green check.
 */
export function applyTranscript(c: Conversation, msgs: any[], opts?: { live?: boolean }) {
  for (const m of msgs) applyMessage(c, m);
  // a turn another program is still in: as if it ran here (its steps keep their spinners, it does not fold)
  if (opts?.live || c.elsewhere) {
    // the replay stamped turnStartedAt with the replay clock; the transcript knows better
    let turn = 0;
    for (let i = c.items.length - 1; i >= 0; i--) {
      const it = c.items[i];
      if (it.kind !== 'user' || it.meta) continue;
      const t = it.ts ? Date.parse(it.ts) : NaN;
      if (!Number.isNaN(t)) c.turnStartedAt = t;
      turn = i;
      break;
    }
    // Transcripts carry no `result` lines, so nothing swept the earlier turns: a tool whose result never got
    // written (process killed mid-command) would stay "pending" forever and, being first, grab runningTool —
    // the run card would then name a command from hours ago. Only the turn in flight can still be running.
    for (const { tool } of walkTools(c.items.slice(0, turn))) if (tool.status !== 'done' && tool.status !== 'error') tool.status = 'done';
    c.runningTool = null;
    for (const it of c.items.slice(turn)) {
      if (it.kind !== 'assistant') continue;
      for (const b of it.blocks) {
        if (b?.type !== 'tool_use' || (b.status !== 'pending' && b.status !== 'running' && b.status !== 'streaming')) continue;
        const since = it.ts ? Date.parse(it.ts) : NaN;
        c.runningTool = { id: b.id, name: b.name, since: Number.isNaN(since) ? clock() : since };
      }
    }
    return;
  }
  for (const t of c.toolIndex.values()) if (t.status !== 'done' && t.status !== 'error') t.status = 'done';
  c.runningTool = null;
  c.turnStartedAt = undefined;
  c.compacting = false;
}

/**
 * Older history arrived (library paging): replay `msgs` into a fresh conversation, then hang the current items
 * after it. Same rules as a single replay: an API message split across the page boundary (same `message.id`)
 * becomes one item, items both pages carry are kept once, retracted uuids stay retracted. Live state of `c`
 * (running tool, turn clock, streaming) belongs to the newest page and is left alone.
 */
export function prependTranscript(c: Conversation, msgs: any[]): void {
  const older = createConversation({ botThread: c.botThread });
  for (const u of c.retracted) older.retracted.add(u);
  applyTranscript(older, msgs);
  const byId = new Map<string, Item>();
  for (const it of older.items) byId.set(it.id, it);
  const items = [...older.items];
  for (const it of c.items) {
    const prev = byId.get(it.id);
    if (!prev) { items.push(it); continue; }
    if (prev.kind !== 'assistant' || it.kind !== 'assistant') continue; // duplicate: the older copy stands
    // one API message cut in two: older blocks first, then the newer ones it does not have yet
    for (const b of it.blocks) {
      if (!b) continue;
      if (b.type === 'tool_use') {
        // the newer copy carries the result (and is what toolIndex keeps)
        const at = prev.blocks.findIndex((x) => x.type === 'tool_use' && x.id === b.id);
        if (at >= 0) prev.blocks[at] = b;
        else prev.blocks.push(b);
      }
      else if (b.type === 'text') { if (!prev.blocks.some((x) => x.type === 'text' && x.text === b.text)) prev.blocks.push(b); }
      else if (!prev.blocks.some((x) => x.type === 'thinking' && x.thinking === b.thinking && !!x.redacted === !!b.redacted)) prev.blocks.push(b);
    }
    if (it.uuid) prev.uuid = it.uuid;
    if (it.usage) prev.usage = it.usage;
    prev.model = it.model ?? prev.model;
    prev.streaming = it.streaming;
    if (it.error) { prev.error = it.error; prev.errorKind = it.errorKind; }
    if (it.aborted) prev.aborted = true;
    for (const [k, v] of c.streaming) if (v === it) {
      c.streaming.set(k, prev);
      // its blocks still streaming are the newer copy's (pushed into `prev` above): their deltas follow them there
      const map = streamed.get(it);
      if (map) streamed.set(prev, map);
    }
  }
  c.items = items;
  // newer entries win: a tool_use that appears in both pages is the newer page's block (it carries the result)
  for (const [k, v] of older.toolIndex) if (!c.toolIndex.has(k)) c.toolIndex.set(k, v);
  for (const [k, v] of older.tasks) if (!c.tasks.has(k)) c.tasks.set(k, v);
  for (const u of older.retracted) c.retracted.add(u);
}

export function* walkTools(items: Item[]): Generator<{ tool: ToolUseBlock; depth: number; item: AssistantItem }> {
  const rec = function* (arr: Item[], depth: number): Generator<{ tool: ToolUseBlock; depth: number; item: AssistantItem }> {
    for (const it of arr) {
      if (it.kind !== 'assistant') continue;
      for (const b of it.blocks) {
        if (b?.type !== 'tool_use') continue;
        yield { tool: b, depth, item: it };
        yield* rec(b.children, depth + 1);
      }
    }
  };
  yield* rec(items, 0);
}

/**
 * Transcript uuid that precedes `itemId` in the main chain — the anchor for forkSession({upToMessageId}) when
 * editing / re-running that user message. Returns null for the first message (= start a fresh session).
 */
export function findChainUuidBefore(c: Conversation, itemId: string): string | null | undefined {
  const idx = c.items.findIndex((i) => i.id === itemId);
  if (idx < 0) return undefined;
  for (let i = idx - 1; i >= 0; i--) {
    const it = c.items[i];
    if (it.kind === 'user') return it.id;
    if (it.kind === 'assistant' && it.uuid) return it.uuid;
  }
  return null;
}

/** The user item that started the turn containing `item` (walks back to the nearest non-meta user message). */
export function turnStart(c: Conversation, itemId: string): UserItem | undefined {
  const idx = c.items.findIndex((i) => i.id === itemId);
  for (let i = idx; i >= 0; i--) {
    const it = c.items[i];
    if (it.kind === 'user' && !it.meta) return it;
  }
  return undefined;
}

/** Items of one turn: from the given user item up to (excluding) the next non-meta user item. */
export function turnItems(c: Conversation, userItemId: string): Item[] {
  const idx = c.items.findIndex((i) => i.id === userItemId);
  if (idx < 0) return [];
  const out: Item[] = [c.items[idx]];
  for (let i = idx + 1; i < c.items.length; i++) {
    const it = c.items[i];
    if (it.kind === 'user' && !it.meta) break;
    out.push(it);
  }
  return out;
}
