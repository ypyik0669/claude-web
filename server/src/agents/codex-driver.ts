import { EventEmitter } from 'node:events';
import { codexConfigHint } from './codex-config-hint.js';
import { effortLevels, modelsFor } from '../models/catalog.js';
import { randomUUID } from 'node:crypto';
import type { AgentKind, AttachmentRef, EffortLevel, OpenSessionParams, PermissionMode, PermissionRequestEvent, PermissionResponse, ReportedModel, RunnerState, SessionInfoSnapshot } from '../protocol.js';
import { codexModelPages, codexReported } from './reported-models.js';
import { JsonRpcProcess } from './jsonrpc.js';
import { insertCodexConfig } from '../memory/launcher.js';
import { codexElicitationTool, codexWebToolsGiven, insertWebCodexConfig, isCodexToolApproval, isServerGatedCodexElicitation, type WebToolsGiven } from '../web/launcher.js';
import { MessageSynth } from './normalize.js';
import { codexItemMessages, type CodexItemState } from './codex-items.js';
import type { AgentTranscripts } from './transcript.js';
import { CODEX_KEY_ENV } from '../gateway/agents.js';
import { CodexUsageMeter } from './codex-usage.js';
import { unionRoots, userWritableRoots } from './codex-roots.js';
import type { AgentDriver } from './types.js';
import { tr } from '../i18n/index.js';

interface PendingPerm { event: PermissionRequestEvent; resolve: (r: any) => void; kind: 'command' | 'file' | 'permissions' | 'mcp' }

/** The answer to an MCP elicitation (codex app-server McpServerElicitationRequestResponse); nothing remembered. */
const elicitationAnswer = (action: 'accept' | 'decline' | 'cancel') => ({ action, content: null, _meta: null });

/** How long a resume waits for the mirror to take in the Codex CLI's turns before going ahead anyway. */
const MIRROR_SYNC_MS = 20_000;

/**
 * OpenAI Codex via `codex app-server` (JSON-RPC v2 over stdio): thread/start|resume → turn/start,
 * item/* notifications → SDK-shaped messages, approval requests → permission events.
 */
export class CodexDriver extends EventEmitter implements AgentDriver {
  readonly id: string;
  sessionId: string;
  state: RunnerState = 'starting';
  cwd: string;
  info: SessionInfoSnapshot;
  lastActivity = Date.now();
  private rpc: JsonRpcProcess | null = null;
  private threadId: string | null = null;
  private turnId: string | null = null;
  private synth: MessageSynth;
  private history: unknown[] = [];
  private pending = new Map<string, PendingPerm>();
  private items: CodexItemState = new Map();
  private turnActive = false;
  /** `compact`: the user's `/compact` — a `thread/compact/start`, not a prompt (Codex reads slash commands in its TUI only) */
  private queue: { text: string; images?: { mediaType: string; data: string }[]; compact?: boolean }[] = [];
  /** the turn in flight is the user's /compact (its 「上下文已压缩」 line says so) */
  private manualCompact = false;
  /** The same compaction may arrive on both protocols in either order. Only the item carries an id. */
  private compactionsSeen = new Set<string>();
  private legacyCompact = false;
  /** how full the context was when the compaction in progress began (its line's 「N tok」) */
  private compactFrom?: number;
  private closed = false;
  private model?: string;
  private effort?: EffortLevel;
  private permissionMode: PermissionMode;
  /** What this conversation was given: our web server (its -c overrides), and the ego tools with it. */
  private webTools: WebToolsGiven = { web: false, ego: false };
  /** per-turn usage from the cumulative thread totals (cached tokens are inside Codex's inputTokens) */
  private usage = new CodexUsageMeter();
  /** Resolves once the mirror is up to date for this start (`hooks.beforeResume` ran): prompts are recorded after it. */
  private mirrorReady: Promise<void>;
  private mirrorIsReady = false;
  private markMirrorReady!: () => void;

  /**
   * `hooks.beforeResume`: runs before a thread is resumed — the library brings the turns the Codex CLI added to the
   * thread into the mirror, so the prompt this driver records next lands after them, not in front.
   */
  constructor(private kind: AgentKind, private launch: { command: string; args: string[]; env: Record<string, string>; model?: string; name: string }, params: OpenSessionParams, private transcripts: AgentTranscripts, private hooks: { beforeResume?: () => Promise<unknown>; onModels?: (models: ReportedModel[]) => unknown; extraDirs?: string[] } = {}) {
    super();
    this.mirrorReady = new Promise<void>((res) => { this.markMirrorReady = () => { this.mirrorIsReady = true; res(); }; });
    this.cwd = params.cwd;
    this.sessionId = params.sessionId ?? randomUUID();
    this.id = this.sessionId;
    this.model = params.model || launch.model;
    this.effort = params.effort;
    this.permissionMode = params.permissionMode ?? 'default';
    this.synth = new MessageSynth(this.sessionId, this.model ?? '');
    this.info = { sessionId: this.sessionId, state: 'starting', cwd: this.cwd, model: this.model, effort: this.effort, permissionMode: this.permissionMode, agent: kind, agentName: launch.name, runtime: 'ccb', slashCommands: [], models: [] };
    void this.start(params);
  }

  getHistory() { return this.history; }
  getPendingPermissions() { return [...this.pending.values()].map((p) => p.event); }
  private setState(s: RunnerState, error?: string) { this.state = s; this.info.state = s; if (error) this.info.error = error; this.emit('state', s, error); }
  private push(m: any) {
    this.lastActivity = Date.now();
    if (m.type !== 'stream_event') { this.history.push(m); if (this.history.length > 5000) this.history.splice(0, 1000); this.transcripts.append(this.sessionId, m); }
    this.emit('message', m);
  }
  private pushAll(ms: any[]) { for (const m of ms) this.push(m); }
  private record(m: any) { this.history.push(m); this.transcripts.append(this.sessionId, m); }

  /** Claude permission modes → codex approval / sandbox policy. */
  private policy(): { approvalPolicy: any; sandbox: string } {
    switch (this.permissionMode) {
      case 'bypassPermissions': return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
      case 'dontAsk': return { approvalPolicy: 'never', sandbox: 'workspace-write' };
      case 'acceptEdits': case 'auto': return { approvalPolicy: 'on-request', sandbox: 'workspace-write' };
      case 'plan': return { approvalPolicy: 'on-request', sandbox: 'read-only' };
      default: return { approvalPolicy: 'untrusted', sandbox: 'workspace-write' };
    }
  }

  /**
   * A project's extra folders (stage C2): writable roots of Codex's workspace-write sandbox, as a per-thread config
   * override (`thread/start` / `thread/resume` take `config`, dotted keys; checked against `codex app-server
   * generate-ts`, codex-cli 0.163). Read-only and full-access sandboxes need nothing.
   */
  private async dirsConfig(pol: { sandbox: string }): Promise<{ config?: Record<string, unknown> }> {
    const dirs = this.hooks.extraDirs ?? [];
    if (!dirs.length || pol.sandbox !== 'workspace-write') return {};
    // the override replaces the user's own writable_roots from config.toml: send their list and ours together (C-S1)
    const mine = await userWritableRoots({ ...process.env, ...this.launch.env });
    return { config: { 'sandbox_workspace_write.writable_roots': unionRoots([mine, dirs]) } };
  }

  private async start(params: OpenSessionParams) {
    try {
      await this.transcripts.ensure({ agent: this.kind, cwd: this.cwd, title: '', createdAt: Date.now(), sessionId: this.sessionId, model: this.model });
      // A resume takes the CLI's own turns first, alongside app-server startup. Bound the wait.
      const prior = params.sessionId ? await this.transcripts.head(this.sessionId).catch(() => null) : null;
      const synced = prior?.nativeSessionId && this.hooks.beforeResume
        ? Promise.race([this.hooks.beforeResume().catch(() => {}), new Promise((r) => setTimeout(r, MIRROR_SYNC_MS).unref?.())])
        : Promise.resolve();
      void synced.then(() => this.markMirrorReady());
      if (this.closed) return;
      // the shared memory store and 联网 (web search + the built-in browser), injected as `-c` overrides so
      // ~/.codex/config.toml is never touched
      const args = insertWebCodexConfig(insertCodexConfig(this.launch.args, { cwd: this.cwd, sessionId: this.sessionId, agent: this.kind }), { sessionId: this.sessionId });
      this.webTools = codexWebToolsGiven(args);
      const rpc = new JsonRpcProcess(this.launch.command, args, { cwd: this.cwd, env: this.launch.env });
      this.rpc = rpc;
      rpc.on('exit', (code, err) => { if (!this.closed) this.setState('error', tr("Codex 退出（{code}）{v}\n{stderrTail}", { code, v: err ? ` ${err}` : '', stderrTail: rpc.stderrTail.slice(-800) })); });
      rpc.on('notification', (m, p) => this.onNotification(m, p));
      rpc.onRequest('item/commandExecution/requestApproval', (p) => this.onApproval('command', p));
      rpc.onRequest('item/fileChange/requestApproval', (p) => this.onApproval('file', p));
      rpc.onRequest('item/permissions/requestApproval', (p) => this.onApproval('permissions', p));
      rpc.onRequest('execCommandApproval', (p) => this.onApproval('command', p));
      rpc.onRequest('applyPatchApproval', (p) => this.onApproval('file', p));
      rpc.onRequest('mcpServer/elicitation/request', (p) => this.onElicitation(p));
      await rpc.request('initialize', { clientInfo: { name: 'claude-web', title: 'Claude Web', version: '0.1.0' }, capabilities: null }, 60_000);
      rpc.notify('initialized', {});
      const pol = this.policy();
      const head = await this.transcripts.head(this.sessionId);
      let thread: any = null;
      if (params.sessionId && head?.nativeSessionId) {
        await synced;
        let resumed: any = null;
        try { resumed = await rpc.request('thread/resume', { threadId: head.nativeSessionId, cwd: this.cwd, model: this.model ?? null, approvalPolicy: pol.approvalPolicy, sandbox: pol.sandbox, ...(await this.dirsConfig(pol)) }, 120_000); thread = resumed.thread; } catch { thread = null; }
        if (!thread) this.push(this.synth.systemNote(tr('Codex 线程无法恢复，已新开线程；上面的历史仅供查看。'), 'warning'));
        // reopened without a model: the one the thread runs on (the chip and the ledger had none — model "")
        else if (!this.model) {
          const m = resumed?.model ?? head.model;
          if (m) { this.model = m; this.synth.setModel(m); this.info.model = m; }
        }
      }
      if (!thread) {
        const r = await rpc.request('thread/start', { cwd: this.cwd, model: this.model ?? null, approvalPolicy: pol.approvalPolicy, sandbox: pol.sandbox, sessionStartSource: null, ...(await this.dirsConfig(pol)) }, 120_000);
        thread = r.thread;
        if (!this.model && r.model) { this.model = r.model; this.synth.setModel(r.model); this.info.model = r.model; }
        await this.transcripts.patchHead(this.sessionId, { nativeSessionId: thread.id, model: this.model });
      }
      this.threadId = thread.id;
      let rawModels: any[] = [];
      try {
        rawModels = await codexModelPages(rpc, 30_000);
        const reported = codexReported(rawModels).map(({ value, displayName, description, supportedEffortLevels }) => {
          const levels = supportedEffortLevels ?? effortLevels('codex', value);
          return { value, displayName, description: description ?? '', supportsEffort: levels.length > 0, supportedEffortLevels: levels };
        });
        this.info.models = reported.length ? reported : modelsFor('codex');
      } catch { /* optional */ }
      // (not for a gateway profile: the models behind the gateway are never in the ChatGPT account's list)
      const viaGateway = !!this.launch.env?.[CODEX_KEY_ENV];
      // what this account offers, for the menus and settings before the next Codex conversation starts
      if (!viaGateway && rawModels.length) void Promise.resolve(this.hooks.onModels?.(codexReported(rawModels))).catch(() => {});
      // config.toml may name a model this account cannot use (ChatGPT plans reject some ids) — prefer a listed one
      const listed = this.info.models ?? [];
      if (listed.length && this.model && !listed.some((m) => m.value === this.model) && !this.launch.model && !viaGateway) {
        const pick = rawModels.find((m: any) => m.isDefault && !m.hidden)?.model ?? listed[0].value;
        this.push(this.synth.systemNote(tr('Codex 配置里的模型 {model} 不在可用列表，这个对话改用 {pick}（可在模型菜单切换）。', { model: this.model, pick }), 'warning'));
        this.model = pick; this.synth.setModel(pick); this.info.model = pick;
        await this.transcripts.patchHead(this.sessionId, { model: pick });
      }
      this.checkPersistence();
      if (this.closed) return;
      this.push(this.synth.init({ cwd: this.cwd, permissionMode: this.permissionMode, version: 'codex', agent: this.kind }));
      this.setState('idle');
      this.emit('info', this.info);
      this.flush();
    } catch (e: any) {
      if (this.closed) return;
      const tail = this.rpc?.stderrTail ?? '';
      // its configuration could not be read: what is wrong and how to fix it, not the raw log
      const hint = codexConfigHint(e.message, tail);
      this.setState('error', hint ?? tr('Codex 启动失败：{message}{v}', { message: e.message, v: tail ? `\n${tail.slice(-800)}` : '' }));
    }
  }

  private onNotification(method: string, p: any) {
    switch (method) {
      case 'turn/started':
        if (p?.threadId && p.threadId !== this.threadId) break;
        this.turnId = p?.turn?.id ?? null;
        this.compactionsSeen.clear();
        this.legacyCompact = false;
        if (!this.manualCompact) this.compactFrom = undefined;
        break;
      case 'item/agentMessage/delta': this.pushAll(this.synth.delta('text', p.delta ?? '')); break;
      case 'account/rateLimits/updated': {
        const rl = p.rateLimits ?? {};
        const win = rl.primary ?? rl.secondary;
        if (win) {
          const used = win.usedPercent ?? 0;
          const status = rl.rateLimitReachedType ? 'rejected' : used >= 80 ? 'allowed_warning' : 'allowed';
          this.push({ type: 'rate_limit_event', session_id: this.sessionId, uuid: randomUUID(), rate_limit_info: { status, resetsAt: win.resetsAt ?? undefined, rateLimitType: (win.windowDurationMins ?? 0) >= 10080 ? 'seven_day' : 'five_hour', utilization: used / 100, plan: rl.planType } });
        }
        break;
      }
      case 'warning': this.push(this.synth.systemNote(`Codex：${p.message ?? ''}`, 'warning')); break;
      case 'mcpServer/startupStatus/updated': if (p.status === 'failed') this.push(this.synth.systemNote(tr('Codex MCP「{name}」启动失败：{error}', { name: p.name, error: p.error ?? '' }), 'warning')); break;
      case 'item/reasoning/textDelta': case 'item/reasoning/summaryTextDelta': this.pushAll(this.synth.delta('thinking', p.delta ?? '')); break;
      case 'item/started':
      case 'item/completed':
        if (p.item?.type === 'contextCompaction' && !this.ownCompaction(p)) break;
        this.onItem(p.item, method === 'item/completed');
        break;
      case 'item/commandExecution/outputDelta': { const it = this.items.get(p.itemId); if (it) it.output += p.delta ?? ''; break; }
      // only this thread's: sub-agent threads report their own cumulative totals on the same connection. The context
      // figure goes to the composer's ring as each call reports it (not recorded: one line per model call)
      case 'thread/tokenUsage/updated': {
        if (p?.threadId && p.threadId !== this.threadId) break;
        if (this.usage.update(p?.tokenUsage)) { const c = this.ringFigure(); if (c) this.emit('message', this.synth.contextUsage(c)); }
        break;
      }
      // deprecated beside the `contextCompaction` item, the only word of a compaction from older Codex versions
      case 'thread/compacted': if (this.ownCompaction(p)) this.onCompacted(); break;
      case 'error': if (!p?.willRetry) this.push(this.synth.systemNote(tr('Codex 错误：{message}', { message: p?.error?.message ?? '' }), 'error')); break;
      case 'turn/completed': this.onTurnCompleted(p?.turn); break;
      case 'thread/name/updated': if (p?.name) void this.transcripts.patchHead(this.sessionId, { title: p.name }); break;
      default: break;
    }
  }

  private ownCompaction(p: { threadId?: string; turnId?: string } | undefined) {
    return (!p?.threadId || p.threadId === this.threadId) && (!p?.turnId || !this.turnId || p.turnId === this.turnId);
  }

  private onItem(item: any, completed: boolean) {
    if (item?.type === 'contextCompaction') {
      // its 「…（N tok）」 is how full the context was before: the summary call and the count after it arrive before the
      // item completes (real Codex 0.163: 36K for the summary call, then 27K, then the item — the context had been 46K)
      const id = typeof item.id === 'string' ? item.id : undefined;
      if (id && this.compactionsSeen.has(id)) return;
      if (!completed) this.compactFrom ??= this.usage.context()?.totalTokens;
      else this.onCompacted(id);
      return;
    }
    this.pushAll(codexItemMessages(this.synth, this.items, item, completed));
  }

  /** The context figure for the composer's ring — only with the window it is a share of (Codex sends null when it has none). */
  private ringFigure() {
    const c = this.usage.context();
    return c?.rawMaxTokens ? c : null;
  }

  /**
   * Codex compacted the thread — on its own past `modelContextWindow`, or for the user's /compact: the same
   * 「上下文已压缩」 line a Claude conversation gets (it was silent: the ring stayed full and nothing said why).
   */
  private onCompacted(itemId?: string) {
    if (itemId) {
      this.compactionsSeen.add(itemId);
      // The old notification already announced this one. Claim that notice exactly once, so a
      // second real compaction in a long turn still gets its own record, even at the same token count.
      if (this.legacyCompact) {
        this.legacyCompact = false;
        this.compactFrom = undefined;
        return;
      }
    } else {
      if (this.legacyCompact || this.compactionsSeen.size) return;
      this.legacyCompact = true;
    }
    const pre = this.compactFrom ?? this.usage.context()?.totalTokens;
    this.compactFrom = undefined;
    this.push(this.synth.compactBoundary(this.manualCompact ? 'manual' : 'auto', pre));
  }

  private onTurnCompleted(turn: any) {
    const status = turn?.status;
    const ok = status === 'completed';
    this.pushAll(this.synth.endTurn({ ok, error: turn?.error?.message, stopReason: status, usage: this.usage.turn(), context: this.ringFigure() }));
    this.turnActive = false;
    this.manualCompact = false;
    this.turnId = null;
    if (!this.closed && this.state !== 'error') { this.setState('idle'); this.flush(); }
  }

  private async onApproval(kind: PendingPerm['kind'], p: any) {
    const auto = this.permissionMode === 'bypassPermissions' || this.permissionMode === 'dontAsk' || (this.permissionMode === 'acceptEdits' && kind === 'file');
    if (auto) return { decision: 'accept' };
    const requestId = randomUUID();
    const input = kind === 'command' ? { command: p.command, description: p.reason ?? undefined, cwd: p.cwd } : kind === 'file' ? { file_path: p.grantRoot ?? this.cwd, reason: p.reason } : { permissions: p.permissions ?? p, reason: p.reason };
    const event: PermissionRequestEvent = { requestId, sessionId: this.sessionId, toolName: kind === 'command' ? 'Bash' : kind === 'file' ? 'Edit' : 'Permissions', input, toolUseId: p.itemId, decisionReason: p.reason ?? undefined };
    return new Promise((resolve) => {
      this.pending.set(requestId, { event, resolve, kind });
      this.setState('waiting');
      this.emit('permission', event);
    });
  }

  /**
   * `mcpServer/elicitation/request`: Codex asks before an MCP tool call this way (`_meta.codex_approval_kind =
   * mcp_tool_call`, feature tool_call_mcp_elicitation, on by default; codex-rs core/src/mcp_tool_call.rs, codex-cli
   * 0.163) — before this handler such a request got -32601 and the call was aborted. Our web server's ego_browser /
   * browser_eval are accepted with no card: the server asks on its own card when the call runs (launcher.ts
   * isServerGatedCodexElicitation). Any other MCP tool gets the normal card, full access / don't-ask accept it as they
   * accept a command. Every accept goes without `_meta.persist`: nothing is remembered on Codex's side, so the user's
   * "always" on a card counts as once here. An MCP server's own question (not an approval) has nothing to show it in
   * here: cancelled, as the -32601 did.
   */
  private async onElicitation(p: any) {
    if (!isCodexToolApproval(p)) return elicitationAnswer('cancel');
    if (isServerGatedCodexElicitation(p, this.webTools)) return elicitationAnswer('accept');
    if (this.permissionMode === 'bypassPermissions' || this.permissionMode === 'dontAsk') return elicitationAnswer('accept');
    const requestId = randomUUID();
    const params = p._meta.tool_params;
    const input = params && typeof params === 'object' && !Array.isArray(params) ? { ...params } : {};
    const event: PermissionRequestEvent = { requestId, sessionId: this.sessionId, toolName: `mcp__${p.serverName}__${codexElicitationTool(p) ?? 'tool'}`, input };
    return new Promise((resolve) => {
      this.pending.set(requestId, { event, resolve, kind: 'mcp' });
      this.setState('waiting');
      this.emit('permission', event);
    });
  }

  respondPermission(requestId: string, r: PermissionResponse): boolean {
    const p = this.pending.get(requestId);
    if (!p) return false;
    this.pending.delete(requestId);
    if (p.kind === 'mcp') p.resolve(elicitationAnswer(r.behavior === 'allow' ? 'accept' : 'decline'));
    else p.resolve({ decision: r.behavior === 'allow' ? 'accept' : 'decline' });
    this.emit('permissionResolved', requestId);
    if (this.pending.size === 0) this.setState('running');
    return true;
  }

  send(text: string, images?: { mediaType: string; data: string }[], steer = false, uuid?: string, attachments?: AttachmentRef[]) {
    let body = text;
    for (const a of attachments ?? []) body += a.kind === 'text' && a.text ? `\n\n<attached name="${a.name}">\n${a.text}\n</attached>` : `\n\n<attached kind="${a.kind}" name="${a.name}" path="${a.path ?? ''}" />`;
    // the web client already echoed it locally; keep it for transcripts / resume only — after the turns the mirror is
    // still taking in from the Codex CLI (a resume), never in front of them
    const user = this.synth.user(body, uuid, images);
    if (this.mirrorIsReady) this.record(user);
    else void this.mirrorReady.then(() => this.record(user));
    this.emit('sent', user);
    // /compact (the composer's 「/compact 压缩」 links send it as text): Codex's own compaction of the thread — as a
    // prompt the model only talked about it. It waits its turn like a prompt (never a steer into the running one)
    if (/^\/compact(?:\s|$)/i.test(text.trim())) {
      this.queue.push({ text: body, compact: true });
      this.flush();
      return;
    }
    if (steer && this.turnActive && this.rpc && this.threadId) {
      this.rpc.request('turn/steer', { threadId: this.threadId, turnId: this.turnId, input: [{ type: 'text', text: body, text_elements: [] }] }, 30_000).catch(() => this.queue.push({ text: body, images }));
      return;
    }
    this.queue.push({ text: body, images });
    this.flush();
  }

  private flush() {
    if (this.turnActive || this.state === 'starting' || this.state === 'error' || !this.rpc || !this.threadId) return;
    const next = this.queue.shift();
    if (!next) return;
    this.turnActive = true;
    this.setState('running');
    this.synth.beginTurn();
    this.usage.beginTurn();
    if (next.compact) {
      // runs as a turn of its own (turn/started … the contextCompaction item … turn/completed → the result)
      this.manualCompact = true;
      this.compactFrom = this.usage.context()?.totalTokens;
      this.rpc.request('thread/compact/start', { threadId: this.threadId }, 0).catch((e) => {
        this.manualCompact = false;
        this.pushAll(this.synth.endTurn({ ok: false, error: e.message }));
        this.turnActive = false;
        if (!this.closed && this.state !== 'error') { this.setState('idle'); this.flush(); }
      });
      return;
    }
    const input: any[] = [{ type: 'text', text: next.text, text_elements: [] }];
    for (const im of next.images ?? []) input.push({ type: 'image', url: `data:${im.mediaType};base64,${im.data}` });
    const pol = this.policy();
    this.rpc.request('turn/start', { threadId: this.threadId, input, model: this.model ?? null, effort: this.effort ?? null, approvalPolicy: pol.approvalPolicy, sandboxPolicy: null }, 0).then((r) => { this.turnId = r?.turn?.id ?? this.turnId; }, (e) => {
      this.pushAll(this.synth.endTurn({ ok: false, error: e.message }));
      this.turnActive = false;
      if (!this.closed && this.state !== 'error') { this.setState('idle'); this.flush(); }
    });
  }

  async interrupt() {
    this.queue = [];
    for (const [id, p] of this.pending) { p.resolve(p.kind === 'mcp' ? elicitationAnswer('cancel') : { decision: 'cancel' }); this.pending.delete(id); this.emit('permissionResolved', id); }
    if (this.rpc && this.threadId && this.turnId) await this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }, 15_000).catch(() => {});
  }
  async setPermissionMode(mode: PermissionMode) { this.permissionMode = mode; this.info.permissionMode = mode; this.emit('info', this.info); }
  private levels() {
    return this.info.models?.find((m) => m.value === this.model)?.supportedEffortLevels ?? effortLevels('codex', this.model);
  }
  private checkPersistence() {
    if (this.effort !== 'persistent') return;
    const levels = this.levels();
    if (levels.includes('persistent')) return;
    // Null would leave the app-server's last effort active across a model switch.
    this.effort = this.info.effort = levels.includes('medium') ? 'medium' : levels[0];
    this.push(this.synth.systemNote(tr('当前 Codex 模型没有提供 Persistent，已退出该模式。'), 'warning'));
  }
  async setModel(model: string) {
    this.model = model;
    this.synth.setModel(model);
    this.info.model = model;
    this.checkPersistence();
    this.emit('info', this.info);
    await this.transcripts.patchHead(this.sessionId, { model });
  }
  async setEffort(effort: EffortLevel) {
    if (!this.levels().includes(effort)) throw new Error(tr('这个模型不支持所选的 Effort 档位'));
    this.effort = effort;
    this.info.effort = effort;
    this.emit('info', this.info);
  }
  async close() {
    this.closed = true;
    await this.interrupt();
    await this.rpc?.kill();
    this.setState('closed');
  }
}
