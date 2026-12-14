import { EventEmitter } from 'node:events';
import { modelsFor } from '../models/catalog.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { AgentKind, AttachmentRef, EffortLevel, ReportedModel, OpenSessionParams, PermissionMode, PermissionRequestEvent, PermissionResponse, RunnerState, SessionInfoSnapshot } from '../protocol.js';
import { agyEnvironment, agyOptions } from './agy-options.js';
import { JsonRpcProcess } from './jsonrpc.js';
import { acpMcpServers } from '../memory/launcher.js';
import { acpWebToolsGiven, isServerGatedAcpCall, webAcpMcpServers, type WebToolsGiven } from '../web/launcher.js';
import { MessageSynth, mapToolName } from './normalize.js';
import type { AgentTranscripts } from './transcript.js';
import type { AgentDriver } from './types.js';
import { tr } from '../i18n/index.js';

interface PendingPerm { event: PermissionRequestEvent; resolve: (r: any) => void; options: { optionId: string; kind: string }[] }

/**
 * Agent Client Protocol (Gemini CLI, Qwen Code, Kimi, Zed-style agents): JSON-RPC over stdio.
 * We are the "client": we start the agent, open a session, send prompts, stream `session/update`
 * notifications into SDK-shaped messages and answer `session/request_permission` / `fs/*` requests.
 */
export class AcpDriver extends EventEmitter implements AgentDriver {
  readonly id: string;
  sessionId: string;
  state: RunnerState = 'starting';
  cwd: string;
  info: SessionInfoSnapshot;
  lastActivity = Date.now();
  private rpc: JsonRpcProcess | null = null;
  private acpSessionId: string | null = null;
  private synth: MessageSynth;
  private history: unknown[] = [];
  private pending = new Map<string, PendingPerm>();
  private tools = new Map<string, { name: string; input: Record<string, unknown>; done: boolean }>();
  private turnActive = false;
  private queue: { text: string; images?: { mediaType: string; data: string }[] }[] = [];
  private closed = false;
  private caps: any = {};
  private model?: string;
  private options?: ReturnType<typeof agyOptions>;
  private initialModel?: string;
  setEffort?: (effort: EffortLevel) => Promise<void>;
  private permissionMode: PermissionMode;
  private autoApprove = false;
  /** What this conversation was given: our web server, and the ego tools with it — only once the agent took the list. */
  private webTools: WebToolsGiven = { web: false, ego: false };

  constructor(private kind: AgentKind, private launch: { command: string; args: string[]; env: Record<string, string>; model?: string; name: string; login?: string }, params: OpenSessionParams, private transcripts: AgentTranscripts, private resumeHistory: unknown[] | null, private onModels?: (models: ReportedModel[]) => Promise<void>) {
    super();
    this.cwd = params.cwd;
    this.sessionId = params.sessionId ?? randomUUID();
    this.id = this.sessionId;
    this.model = params.model || launch.model;
    this.permissionMode = params.permissionMode ?? 'default';
    if (kind === 'agy') {
      // Its own runtime decides what to ask. Even in Auto, an explicit question must reach the user.
      if (this.permissionMode === 'bypassPermissions' || this.permissionMode === 'dontAsk') this.permissionMode = 'default';
      this.setEffort = (effort) => this.applyEffort(effort);
    } else {
      this.autoApprove = this.permissionMode === 'bypassPermissions' || this.permissionMode === 'acceptEdits' || this.permissionMode === 'auto' || this.permissionMode === 'dontAsk';
    }
    this.synth = new MessageSynth(this.sessionId, this.model ?? '');
    this.info = { sessionId: this.sessionId, state: 'starting', cwd: this.cwd, model: this.model, permissionMode: this.permissionMode, agent: kind, agentName: launch.name, runtime: 'ccb', slashCommands: [], models: modelsFor(kind) };
    void this.start(params);
  }

  getHistory() { return this.history; }
  getPendingPermissions() { return [...this.pending.values()].map((p) => p.event); }

  private setState(s: RunnerState, error?: string) {
    this.state = s;
    this.info.state = s;
    if (error) this.info.error = error;
    this.emit('state', s, error);
  }
  private push(m: any) {
    this.lastActivity = Date.now();
    if (m.type !== 'stream_event') { this.history.push(m); if (this.history.length > 5000) this.history.splice(0, 1000); this.transcripts.append(this.sessionId, m); }
    this.emit('message', m);
  }
  private pushAll(ms: any[]) { for (const m of ms) this.push(m); }
  private record(m: any) { this.history.push(m); this.transcripts.append(this.sessionId, m); }

  private async start(params: OpenSessionParams) {
    try {
      await this.transcripts.ensure({ agent: this.kind, cwd: this.cwd, title: '', createdAt: Date.now(), sessionId: this.sessionId, model: this.model });
      if (this.closed) return;
      const google = this.kind === 'agy';
      const env = google ? agyEnvironment(this.launch.env) : this.launch.env;
      const rpc = new JsonRpcProcess(this.launch.command, this.launch.args, { cwd: this.cwd, env });
      this.rpc = rpc;
      rpc.on('exit', (code, err) => { if (!this.closed && this.state !== 'error') { this.setState('error', tr("{name} 退出（{code}）{v}\n{stderrTail}", { name: this.launch.name, code, v: err ? ` ${err}` : '', stderrTail: google ? '' : rpc.stderrTail.slice(-800) })); } });
      rpc.on('notification', (method, p) => this.onNotification(method, p));
      rpc.onRequest('session/request_permission', (p) => this.onPermission(p));
      if (!google) {
        rpc.onRequest('fs/read_text_file', async (p) => ({ content: await fs.readFile(p.path, 'utf8') }));
        rpc.onRequest('fs/write_text_file', async (p) => { await fs.writeFile(p.path, p.content, 'utf8'); return null; });
      }
      const clientCapabilities = google ? {} : { fs: { readTextFile: true, writeTextFile: true }, terminal: false };
      const init = await rpc.request('initialize', { protocolVersion: 1, clientCapabilities, clientInfo: { name: 'claude-web', version: '0.1.0' } }, 60_000);
      if (this.closed) return;
      if (google && (init?.protocolVersion !== 1 || !/antigravity/i.test(init.agentInfo?.name))) throw new Error(tr('请检查 agy 命令是否指向官方 Antigravity CLI。'));
      this.caps = init?.agentCapabilities ?? {};
      const head = await this.transcripts.head(this.sessionId);
      let loaded = false;
      let session: any;
      // the shared memory store and 联网 (web search + the built-in browser), handed to the agent inline — we never
      // touch its own settings file
      const mcpServers = google ? [] : [...acpMcpServers({ cwd: this.cwd, sessionId: this.sessionId, agent: this.kind }), ...webAcpMcpServers({ sessionId: this.sessionId })];
      // Resume an existing session: the standard `session/load`, or the `session/resume` extension some agents
      // advertise instead of it (DeepSeek Harness: `sessionCapabilities.resume`, no `loadSession` at all).
      const canResume = !!this.caps?.sessionCapabilities?.resume;
      if (params.sessionId && head?.nativeSessionId && (canResume || this.caps.loadSession)) {
        const attempt = async (servers: any[]) => {
          session = await rpc.request(canResume ? 'session/resume' : 'session/load', { sessionId: head.nativeSessionId, cwd: this.cwd, mcpServers: servers }, 120_000);
        };
        try {
          try {
            await attempt(mcpServers);
            this.webTools = acpWebToolsGiven(mcpServers);
          } catch (e) {
            // an agent that chokes on our MCP servers must still be able to resume (DeepSeek Harness: resume with
            // the memory MCP answers an internal error, without it resumes fine)
            if (!mcpServers.length) throw e;
            await attempt([]);
            this.push(this.synth.systemNote(tr('{name} 不接受{map} MCP，本次续聊没有挂载它。', { name: this.launch.name, map: mcpServers.map((s) => (s.name === 'web' ? tr('联网') : tr('共享记忆'))).join(' / ') }), 'warning'));
          }
          this.acpSessionId = head.nativeSessionId;
          loaded = true;
        } catch (e) {
          if (google) throw e; // keep the original id on a login failure or a missing conversation
          // Other ACP drivers can still fall back to a fresh session.
        }
      }
      if (!loaded) {
        // an agent that chokes on our server must still get a session, so retry bare once
        const newSession = async () => {
          try {
            const r = await rpc.request('session/new', { cwd: this.cwd, mcpServers }, 120_000);
            this.webTools = acpWebToolsGiven(mcpServers);
            return r;
          } catch (e) {
            if (!mcpServers.length) throw e;
            const r = await rpc.request('session/new', { cwd: this.cwd, mcpServers: [] }, 120_000);
            this.push(this.synth.systemNote(tr('{name} 不接受{map} MCP，已改为不带它启动。', { name: this.launch.name, map: mcpServers.map((s) => (s.name === 'web' ? tr('联网') : tr('共享记忆'))).join(' / ') }), 'warning'));
            return r;
          }
        };
        let r: any;
        try { r = await newSession(); } catch (e: any) {
          if (google) throw e;
          // ACP: -32000 auth_required → try the agent's auth methods that need no interaction, else tell the user how to log in
          const methods: any[] = init?.authMethods ?? [];
          const silent = methods.find((m) => /api[-_ ]?key|env|vertex/i.test(`${m.id} ${m.name}`)) ?? null;
          if (silent && /auth|api key|login|credential|-32000/i.test(String(e.message))) {
            try { await rpc.request('authenticate', { methodId: silent.id }, 60_000); r = await newSession(); } catch { /* fall through to the hint */ }
          }
          if (!r) throw new Error(`${e.message}${this.launch.login ? tr("\n需要先登录：在终端里运行 `{login}`（设置 → Agents 与子代理 → 其它 Agent 有「登录」按钮）", { login: this.launch.login }) : ''}`);
        }
        session = r;
        this.acpSessionId = r.sessionId;
        await this.transcripts.patchHead(this.sessionId, { nativeSessionId: r.sessionId });
        if (params.sessionId && this.resumeHistory?.length) this.push(this.synth.systemNote(tr('{name} 不支持恢复上下文，已新开一个对话；上面的历史仅供查看。', { name: this.launch.name }), 'warning'));
      }
      if (this.closed) return;
      if (google) {
        if (!this.acpSessionId) throw new Error(tr('Antigravity 没有返回对话标识。'));
        const requested = params.model || this.launch.model;
        const mode = this.permissionMode;
        this.updateOptions(session);
        this.initialModel = this.options?.current;
        if (requested && requested !== 'default' && requested !== this.options?.current) await this.applyModel(requested);
        await this.applyMode(mode);
        if (params.effort) await this.applyEffort(params.effort);
        if (this.model) await this.transcripts.patchHead(this.sessionId, { model: this.model });
      } else if (this.model && this.caps?.sessionCapabilities?.setModel !== false) {
        try { await rpc.request('session/set_model', { sessionId: this.acpSessionId, modelId: this.model }, 30_000); } catch { /* not supported */ }
      }
      if (this.closed) return;
      this.push(this.synth.init({ cwd: this.cwd, permissionMode: this.permissionMode, version: this.launch.name, agent: this.kind }));
      this.setState('idle');
      this.emit('info', this.info);
      this.flush();
    } catch (e: any) {
      if (this.closed) return;
      if (this.kind === 'agy') {
        const message = e.code === -32000 ? tr('请先到设置 → Agents 与子代理 → Antigravity CLI 用 Google 登录，再重试。')
          : e.code === -32002 ? tr('Antigravity CLI 找不到原对话。已保留本机记录，请检查登录的账号。')
          : tr('{name} 启动失败：{message}{v}', { name: this.launch.name, message: e.message, v: '' });
        this.setState('error', message);
        void this.rpc?.kill();
        return;
      }
      this.setState('error', tr('{name} 启动失败：{message}{v}', { name: this.launch.name, message: e.message, v: this.rpc?.stderrTail ? `\n${this.rpc.stderrTail.slice(-800)}` : '' }));
    }
  }

  private rememberModel(model: string) {
    this.model = this.info.model = model;
    this.synth.setModel(model);
  }

  private updateOptions(reply: Parameters<typeof agyOptions>[0]) {
    const previous = this.options;
    const options = this.options = agyOptions(reply);
    const active = options.current;
    if (active) this.rememberModel(active);
    const levels = [...options.effort.values.keys()];
    this.info.effort = options.effort.current ?? null;
    this.info.models = options.models.map((m) => ({
      ...m, description: m.description ?? '', supportsEffort: m.value === active && levels.length > 0,
      supportedEffortLevels: m.value === active ? levels : [],
    }));
    if (options.permissions.current) this.info.permissionMode = this.permissionMode = options.permissions.current;
    const modes = [...options.permissions.values.keys()];
    this.info.permissionModes = modes.length ? modes : ['default'];
    // The client repeats its whole menu when only the mode or thinking level changed.
    if (options.models.length && JSON.stringify(previous?.models) !== JSON.stringify(options.models)) {
      void this.onModels?.(options.models).catch(() => {});
    }
  }

  private async applyConfig(configId: string, value: string) {
    const result = await this.rpc!.request('session/set_config_option', { sessionId: this.acpSessionId, configId, value }, 30_000);
    if (Array.isArray(result?.configOptions)) this.updateOptions(result);
  }

  private async applyModel(id: string) {
    const model = !id || id === 'default' ? this.initialModel : id;
    const options = this.options;
    if (!model || !options || !options.models.some((m) => m.value === model)) throw new Error(tr('当前账号没有这个模型，请从 Antigravity 列表中重新选择。'));
    if (options.current === model) return;
    if (options.modelConfig) await this.applyConfig('model', model);
    else await this.rpc!.request('session/set_model', { sessionId: this.acpSessionId, modelId: model }, 30_000);
    if (options !== this.options && this.options?.current !== model) throw new Error(tr('Antigravity 没有切换到所选模型，请重试。'));
    options.current = model;
    this.rememberModel(model);
  }

  private async applyMode(mode: PermissionMode) {
    const options = this.options;
    if (options && (options.permissions.current ?? 'default') === mode) return;
    const value = options?.permissions.values.get(mode);
    if (!options || !value) throw new Error(tr('当前 Antigravity 环境不支持这种权限，请选择「每步询问」。'));
    if (options.modeConfig) await this.applyConfig('mode', value);
    else await this.rpc!.request('session/set_mode', { sessionId: this.acpSessionId, modeId: value }, 30_000);
    if (options !== this.options && this.options?.permissions.current !== mode) throw new Error(tr('Antigravity 未确认权限变更。'));
    options.permissions.current = this.permissionMode = this.info.permissionMode = mode;
  }

  private async applyEffort(level: EffortLevel) {
    const options = this.options;
    const value = options?.effort.values.get(level);
    if (!options || !value) throw new Error(tr('当前模型不支持这个 Effort 档位，请重新选择。'));
    if (options.effort.current === level) return;
    await this.applyConfig('thought_level', value);
    if (options !== this.options && this.options?.effort.current !== level) throw new Error(tr('Antigravity 未确认 Effort 变更。'));
    options.effort.current = this.info.effort = level;
    this.emit('info', this.info);
  }

  private onNotification(method: string, p: any) {
    if (method !== 'session/update' || !p?.update) return;
    const u = p.update;
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': if (u.content?.type === 'text') this.pushAll(this.synth.delta('text', u.content.text)); break;
      case 'agent_thought_chunk': if (u.content?.type === 'text') this.pushAll(this.synth.delta('thinking', u.content.text)); break;
      case 'tool_call': {
        const name = mapToolName(u.kind, u.title, u);
        const input = this.toolInput(name, u);
        this.tools.set(u.toolCallId, { name, input, done: false });
        this.pushAll(this.synth.toolUse(u.toolCallId, name, input));
        if (u.status === 'completed' || u.status === 'failed') this.finishTool(u.toolCallId, u);
        else if (u.status === 'in_progress') this.push(this.synth.toolProgress(u.toolCallId, name));
        break;
      }
      case 'tool_call_update': {
        const t = this.tools.get(u.toolCallId);
        if (!t) { const name = mapToolName(u.kind, u.title, u); this.tools.set(u.toolCallId, { name, input: this.toolInput(name, u), done: false }); this.pushAll(this.synth.toolUse(u.toolCallId, name, this.toolInput(name, u))); }
        if (u.status === 'completed' || u.status === 'failed') this.finishTool(u.toolCallId, u);
        else if (u.status === 'in_progress') this.push(this.synth.toolProgress(u.toolCallId, this.tools.get(u.toolCallId)!.name));
        break;
      }
      case 'plan': {
        const todos = (u.entries ?? []).map((e: any) => ({ content: e.content, status: e.status === 'completed' ? 'completed' : e.status === 'in_progress' ? 'in_progress' : 'pending', activeForm: e.content }));
        const id = `plan_${Date.now().toString(36)}`;
        this.pushAll(this.synth.toolUse(id, 'TodoWrite', { todos }));
        this.push(this.synth.toolResult(id, 'Todos updated', false, { oldTodos: [], newTodos: todos }));
        break;
      }
      case 'available_commands_update':
        this.info.slashCommands = (u.availableCommands ?? []).map((c: any) => ({ name: c.name, description: c.description ?? '', argumentHint: c.input?.hint ?? '' }));
        this.emit('info', this.info);
        break;
      case 'config_option_update':
        if (this.kind === 'agy' && this.acpSessionId) { this.updateOptions(u); this.emit('info', this.info); }
        break;
      case 'current_mode_update':
        if (this.kind === 'agy' && this.options) {
          const hit = [...this.options.permissions.values].find(([, id]) => id === u.currentModeId);
          if (hit) {
            this.options.permissions.current = this.permissionMode = this.info.permissionMode = hit[0];
            this.emit('info', this.info);
          }
        }
        break;
      default:
        break;
    }
  }

  private toolInput(name: string, u: any): Record<string, unknown> {
    const loc = u.locations?.[0];
    const raw = u.rawInput ?? {};
    if (name === 'Read') return { file_path: loc?.path ?? raw.path ?? raw.file_path ?? u.title };
    if (name === 'Edit' || name === 'Write') return { file_path: loc?.path ?? raw.path ?? raw.file_path ?? u.title, ...(raw.content ? { content: raw.content } : {}) };
    if (name === 'Bash') return { command: raw.command ?? raw.cmd ?? u.title, description: u.title };
    if (name === 'Grep' || name === 'Glob') return { pattern: raw.pattern ?? raw.query ?? u.title, path: loc?.path ?? raw.path };
    if (name === 'WebFetch') return { url: raw.url ?? u.title };
    return { ...raw, title: u.title };
  }

  private finishTool(id: string, u: any) {
    const t = this.tools.get(id);
    if (!t || t.done) return;
    t.done = true;
    const texts: string[] = [];
    const images: string[] = [];
    let structured: any;
    for (const c of u.content ?? []) {
      if (c.type === 'content' && c.content?.type === 'text') texts.push(c.content.text);
      else if (c.type === 'content' && c.content?.type === 'image') images.push(`data:${c.content.mimeType};base64,${c.content.data}`);
      else if (c.type === 'diff') { texts.push(`--- ${c.path}\n+++ ${c.path}`); structured = { filePath: c.path, oldString: c.oldText ?? '', newString: c.newText ?? '' }; }
      else if (c.type === 'terminal') texts.push(`[terminal ${c.terminalId}]`);
    }
    if (t.name === 'Bash' && !structured) structured = { stdout: texts.join('\n'), stderr: '', interrupted: false };
    this.push(this.synth.toolResult(id, texts.join('\n') || (u.status === 'failed' ? 'failed' : 'done'), u.status === 'failed', structured, images));
  }

  private async onPermission(p: any) {
    const tc = p.toolCall ?? {};
    const known = tc.toolCallId ? this.tools.get(tc.toolCallId) : undefined;
    const name = known?.name ?? mapToolName(tc.kind, tc.title, tc);
    const input = known ? { ...known.input, ...(tc.rawInput ?? {}) } : this.toolInput(name, tc);
    const options: { optionId: string; kind: string }[] = p.options ?? [];
    // "allow once", else "allow always" — never a reject picked for the user: an agent offering no allow gets its card
    const allow = options.find((o) => o.kind === 'allow_once') ?? options.find((o) => o.kind === 'allow_always');
    // a tool this server asks about itself (ego_browser, browser_eval: spec 14.1): its card comes from the server when
    // the call runs, so the agent's own prompt is answered with no card ("always" too: the server asks each time anyway).
    // Only for a tool of ours this conversation was given and an exact match (the prompt's title, kind absent or other,
    // a string script and only the tool's own keys: launcher.ts isServerGatedAcpCall): a title is built from the call,
    // so a looser match would let a shell command or a file edit that mentions the tool through with no card at all.
    // Full access answers the same way. Not matched → the agent's normal card below.
    if (allow && (this.autoApprove || isServerGatedAcpCall(tc, this.webTools))) return { outcome: { outcome: 'selected', optionId: allow.optionId } };
    const requestId = randomUUID();
    const event: PermissionRequestEvent = { requestId, sessionId: this.sessionId, toolName: name, input, toolUseId: tc.toolCallId, acp: { allowOnce: !!options.find((o) => o.kind === 'allow_once')?.optionId } };
    return new Promise((resolve) => {
      this.pending.set(requestId, { event, resolve, options });
      this.setState('waiting');
      this.emit('permission', event);
    });
  }

  respondPermission(requestId: string, r: PermissionResponse): boolean {
    const p = this.pending.get(requestId);
    if (!p) return false;
    this.pending.delete(requestId);
    // Never turn denial into consent, or inherit a permanent grant from how the agent ordered its choices.
    const action = r.behavior === 'allow' ? 'allow' : 'reject';
    const optionId = p.options.find((o) => o.kind === `${action}_once`)?.optionId;
    p.resolve(optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } });
    this.emit('permissionResolved', requestId);
    if (this.pending.size === 0) this.setState('running');
    return true;
  }

  send(text: string, images?: { mediaType: string; data: string }[], _steer = false, uuid?: string, attachments?: AttachmentRef[]) {
    let body = text;
    for (const a of attachments ?? []) body += a.kind === 'text' && a.text ? `\n\n<attached name="${a.name}">\n${a.text}\n</attached>` : `\n\n<attached kind="${a.kind}" name="${a.name}" path="${a.path ?? ''}" />`;
    const user = this.synth.user(body, uuid, images);
    this.record(user); // the web client already echoed it locally; keep it for transcripts / resume only
    this.emit('sent', user);
    this.queue.push({ text: body, images });
    this.flush();
  }

  private flush() {
    if (this.turnActive || this.state === 'starting' || this.state === 'error' || !this.rpc || !this.acpSessionId) return;
    const next = this.queue.shift();
    if (!next) return;
    this.turnActive = true;
    this.setState('running');
    this.synth.beginTurn();
    const prompt: any[] = [{ type: 'text', text: next.text }];
    for (const im of next.images ?? []) prompt.push({ type: 'image', mimeType: im.mediaType, data: im.data });
    this.rpc.request('session/prompt', { sessionId: this.acpSessionId, prompt }, 0).then((r) => {
      this.pushAll(this.synth.endTurn({ ok: r?.stopReason === 'end_turn' || r?.stopReason === 'stop_sequence', stopReason: r?.stopReason }));
    }, (e) => {
      this.pushAll(this.synth.endTurn({ ok: false, error: e.message }));
    }).finally(() => {
      this.turnActive = false;
      if (!this.closed && this.state !== 'error') { this.setState('idle'); this.flush(); }
    });
  }

  async interrupt() {
    this.queue = [];
    for (const [id, p] of this.pending) { p.resolve({ outcome: { outcome: 'cancelled' } }); this.pending.delete(id); this.emit('permissionResolved', id); }
    if (this.rpc && this.acpSessionId && this.turnActive) this.rpc.notify('session/cancel', { sessionId: this.acpSessionId });
  }
  async setPermissionMode(mode: PermissionMode) {
    if (this.kind === 'agy') {
      await this.applyMode(mode);
      this.emit('info', this.info);
      return;
    }
    this.permissionMode = mode;
    this.autoApprove = mode === 'bypassPermissions' || mode === 'acceptEdits' || mode === 'auto' || mode === 'dontAsk';
    this.info.permissionMode = mode;
    this.emit('info', this.info);
  }
  async setModel(model: string) {
    if (this.kind === 'agy') {
      await this.applyModel(model);
      await this.transcripts.patchHead(this.sessionId, { model: this.model });
      this.emit('info', this.info);
      return;
    }
    this.model = model;
    this.synth.setModel(model);
    this.info.model = model;
    if (this.rpc && this.acpSessionId) await this.rpc.request('session/set_model', { sessionId: this.acpSessionId, modelId: model }, 30_000).catch((e) => { throw new Error(tr('该 agent 不支持切换模型：{message}', { message: e.message })); });
    this.emit('info', this.info);
  }
  async close() {
    this.closed = true;
    await this.interrupt();
    await this.rpc?.kill();
    this.setState('closed');
  }
}
