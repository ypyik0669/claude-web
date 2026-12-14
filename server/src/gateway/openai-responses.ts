// OpenAI Responses API (what Codex speaks) → IR on the way in, IR → Responses objects / events on the
// way out. The gateway only has the inbound side (an OpenAI member gets Responses requests passed through
// untouched); the outbound side (IR → request, response / stream → IR) is for the cache shim, which turns
// ccb's gpt-* chat/completions into /v1/responses (shim.ts).
// Shapes per platform.openai.com (responses, streaming events `response.*`).
import { newId, safeJson, effortOf, type IrEffort, type IrEvent, type IrMessage, type IrPart, type IrRequest, type IrResponse, type IrStop, type IrTool, type IrUsage, type StreamParser, type StreamRenderer } from './ir.js';
import { dataUrlImage, usageIn, wantsCompletionTokens } from './openai-chat.js';
import { sse } from './sse.js';
import { CACHE_KEY_MAX } from './cache.js';
import { incompleteResponse, ResponseCalls, responseTool } from './response-tools.js';
import { tr } from '../i18n/index.js';

function inputParts(c: unknown): IrPart[] {
  if (typeof c === 'string') return c ? [{ type: 'text', text: c }] : [];
  if (!Array.isArray(c)) return [];
  const out: IrPart[] = [];
  for (const p of c as any[]) {
    if ((p?.type === 'input_text' || p?.type === 'output_text' || p?.type === 'text') && p.text) out.push({ type: 'text', text: p.text });
    else if (p?.type === 'refusal' && p.refusal) out.push({ type: 'text', text: p.refusal });
    else if (p?.type === 'input_image' && p.image_url) out.push(dataUrlImage(p.image_url));
  }
  return out;
}

const outputText = (o: unknown): string | IrPart[] => typeof o === 'string' ? o : Array.isArray(o) ? inputParts(o) : o == null ? '' : JSON.stringify(o);

/** Freeform (`custom`) tools take one raw string; elsewhere they become a function with a single `input` field. */
const CUSTOM_SCHEMA = { type: 'object', properties: { input: { type: 'string', description: 'The raw tool input.' } }, required: ['input'] };

export function parseRequest(body: any): IrRequest {
  const system: string[] = [];
  if (typeof body.instructions === 'string' && body.instructions) system.push(body.instructions);
  const messages: IrMessage[] = [];
  const push = (role: 'user' | 'assistant', parts: IrPart[]) => { if (parts.length) messages.push({ role, parts }); };
  const items = typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : Array.isArray(body.input) ? body.input : [];
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const type = it.type ?? (it.role ? 'message' : '');
    if (type === 'message') {
      if (it.role === 'system' || it.role === 'developer') { const t = inputParts(it.content).map((p) => (p.type === 'text' ? p.text : '')).join('\n'); if (t) system.push(t); }
      else push(it.role === 'assistant' ? 'assistant' : 'user', inputParts(it.content));
    } else if (type === 'function_call') push('assistant', [{ type: 'tool_call', id: String(it.call_id ?? it.id), name: it.name, args: safeJson(it.arguments) }]);
    else if (type === 'custom_tool_call') push('assistant', [{ type: 'tool_call', id: String(it.call_id ?? it.id), name: it.name, args: { input: String(it.input ?? '') } }]);
    else if (type === 'function_call_output' || type === 'custom_tool_call_output') push('user', [{ type: 'tool_result', id: String(it.call_id), content: outputText(it.output) }]);
    // reasoning items (encrypted_content), web_search_call, local_shell_call…: provider-bound, dropped
  }
  const tools: IrTool[] = [];
  for (const t of Array.isArray(body.tools) ? body.tools : []) {
    if (t?.type === 'function' && t.name) tools.push({ name: t.name, description: t.description, schema: t.parameters ?? { type: 'object', properties: {} } });
    else if (t?.type === 'custom' && t.name) {
      const fmt = t.format?.definition ? `\n\nInput format (${t.format.syntax ?? 'grammar'}):\n${t.format.definition}` : '';
      tools.push({ name: t.name, description: `${t.description ?? ''}${fmt}`.trim() || undefined, schema: CUSTOM_SCHEMA, custom: true });
    }
  }
  const tc = body.tool_choice;
  return {
    model: String(body.model ?? ''),
    system: system.join('\n\n') || undefined,
    messages,
    tools: tools.length ? tools : undefined,
    toolChoice: tc === 'none' ? { type: 'none' } : tc === 'required' ? { type: 'any' } : tc?.type === 'function' && tc.name ? { type: 'tool', name: tc.name } : tc === 'auto' ? { type: 'auto' } : undefined,
    maxTokens: body.max_output_tokens ?? undefined,
    temperature: body.temperature ?? undefined,
    topP: body.top_p ?? undefined,
    stream: !!body.stream,
    effort: effortOf(body.reasoning?.effort),
  };
}

// ---------------------------------------------------------------- outbound (cache shim)

export interface ResponsesRenderOpts {
  /** `prompt_cache_key` — with it new-api's default "codex cli trace" affinity pins the session to one channel */
  cacheKey?: string;
  /** `prompt_cache_retention` (OpenAI extended retention, e.g. '24h') */
  retention?: string;
  /** default false: stateless, the full history goes every time (like chat/completions) */
  store?: boolean;
  /**
   * `reasoning` {effort, summary} + `include: reasoning.encrypted_content`, the way Codex CLI asks (the gateway's
   * Codex accounts). Off for the cache shim: the public API refuses summaries for an unverified organization.
   */
  reasoning?: boolean;
}

/** o-series, gpt-5+ and the Codex models think; they take `reasoning` and reject sampling parameters */
export const isReasoningModel = (model: string) => wantsCompletionTokens(model) || /codex/i.test(model);
/** the service has already snapped the level to the model's own (catalog modelCaps); `max` is past Responses' top */
const RESPONSES_EFFORT: Record<IrEffort, string> = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' };

const imageItem = (p: Extract<IrPart, { type: 'image' }>) => ({ type: 'input_image', image_url: p.data ? `data:${p.mediaType};base64,${p.data}` : p.url });

/** IR → Responses request. Deterministic (same history → same bytes), so the prefix caches like it would on chat. */
export function renderRequest(r: IrRequest, opts: ResponsesRenderOpts = {}): any {
  const input: any[] = [];
  for (const m of r.messages) {
    if (m.role === 'assistant') {
      // the turn's reasoning goes back first (stateless: no item id to point at, the encrypted state is the item)
      for (const p of m.parts) if (p.type === 'reasoning') input.push({ type: 'reasoning', summary: p.summary ? [{ type: 'summary_text', text: p.summary }] : [], encrypted_content: p.encrypted });
      const text = m.parts.filter((p) => p.type === 'text').map((p) => (p as any).text).join('');
      if (text) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
      for (const p of m.parts) if (p.type === 'tool_call') input.push({ type: 'function_call', call_id: p.id, name: p.name, arguments: JSON.stringify(p.args) });
      continue;
    }
    // tool outputs first (they answer the previous turn's calls); a tool's images ride in a user message after them
    const toolImages: any[] = [];
    for (const p of m.parts) if (p.type === 'tool_result') {
      const parts = typeof p.content === 'string' ? [{ type: 'text', text: p.content } as IrPart] : p.content;
      const text = parts.filter((x) => x.type === 'text').map((x) => (x as any).text).join('\n');
      const imgs = parts.filter((x): x is Extract<IrPart, { type: 'image' }> => x.type === 'image');
      input.push({ type: 'function_call_output', call_id: p.id, output: `${p.isError ? '[error] ' : ''}${text || (imgs.length ? '[image]' : '')}` });
      if (imgs.length) toolImages.push({ type: 'input_text', text: `[tool result image for ${p.id}]` }, ...imgs.map(imageItem));
    }
    if (toolImages.length) input.push({ type: 'message', role: 'user', content: toolImages });
    const rest = m.parts.filter((p) => p.type === 'text' || p.type === 'image');
    if (rest.length) input.push({ type: 'message', role: 'user', content: rest.map((p) => (p.type === 'text' ? { type: 'input_text', text: p.text } : imageItem(p as Extract<IrPart, { type: 'image' }>))) });
  }
  const out: any = { model: r.model };
  if (r.system) out.instructions = r.system;
  out.input = input;
  if (r.tools?.length) {
    out.tools = r.tools.map((t) => ({ type: 'function', name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.schema, strict: false }));
    if (r.toolChoice) out.tool_choice = r.toolChoice.type === 'tool' ? { type: 'function', name: r.toolChoice.name } : r.toolChoice.type === 'any' ? 'required' : r.toolChoice.type;
    out.parallel_tool_calls = true;
  }
  if (r.maxTokens !== undefined) out.max_output_tokens = r.maxTokens;
  // reasoning models reject sampling parameters on Responses
  const reasons = isReasoningModel(r.model);
  if (!reasons) {
    if (r.temperature !== undefined) out.temperature = r.temperature;
    if (r.topP !== undefined) out.top_p = r.topP;
  }
  out.store = opts.store ?? false;
  if (reasons && opts.reasoning) {
    // what Codex CLI sends: the level, a readable summary, and the encrypted reasoning back so the next turn
    // continues from it (with store:false nothing is kept upstream)
    out.reasoning = { ...(r.effort ? { effort: RESPONSES_EFFORT[r.effort] } : {}), summary: 'auto' };
    if (!out.store) out.include = ['reasoning.encrypted_content'];
  }
  out.stream = r.stream;
  if (opts.cacheKey) out.prompt_cache_key = opts.cacheKey.slice(0, CACHE_KEY_MAX);
  if (opts.retention) out.prompt_cache_retention = opts.retention;
  return out;
}

const stopOf = (status: string | undefined, incompleteReason: string | undefined, sawTool: boolean): IrStop =>
  status === 'incomplete' ? (incompleteReason === 'max_output_tokens' ? 'max_tokens' : 'end') : sawTool ? 'tool_use' : 'end';

const messageText = (it: any) => (it?.content ?? []).map((c: any) => (c?.type === 'output_text' ? c.text ?? '' : c?.type === 'refusal' ? c.refusal ?? '' : '')).join('');

const summaryText = (it: any): string => (Array.isArray(it?.summary) ? it.summary : []).map((s: any) => (typeof s?.text === 'string' ? s.text : '')).filter(Boolean).join('\n\n');

/** A whole Responses object → IR (non-stream answer). The (last) reasoning item becomes the thinking + signature. */
export function parseResponse(j: any): IrResponse {
  const parts: IrPart[] = [];
  const seen = new Set<string>();
  if (j?.error || (j?.status && !['completed', 'incomplete'].includes(j.status))) throw new Error(incompleteResponse());
  let thinking: string | undefined;
  let signature: string | undefined;
  for (const it of j?.output ?? []) {
    if (it?.type === 'reasoning') {
      const t = summaryText(it);
      if (t) thinking = thinking ? `${thinking}\n\n${t}` : t;
      if (typeof it.encrypted_content === 'string' && it.encrypted_content) signature = it.encrypted_content;
    } else if (it?.type === 'message') { const t = messageText(it); if (t) parts.push({ type: 'text', text: t }); }
    else if (it?.type === 'function_call') {
      if (j.status === 'incomplete') throw new Error(incompleteResponse());
      parts.push(responseTool(it, seen));
    }
  }
  return { id: j?.id ?? newId('resp_'), model: j?.model ?? '', parts, ...(thinking ? { thinking } : {}), ...(signature ? { signature } : {}), stop: stopOf(j?.status, j?.incomplete_details?.reason, parts.some((p) => p.type === 'tool_call')), usage: { input: 0, output: 0, ...usageIn(j?.usage) } };
}

/**
 * Responses SSE → IR. Show text immediately, tolerate a final snapshot in
 * lieu of deltas, and release parallel tool calls atomically at completion.
 */
export class ResponsesStreamParser implements StreamParser {
  private started = false;
  private done = false;
  private calls = new ResponseCalls();
  private text = new Map<string, number>();
  private signatures = new Set<string>();
  /** reasoning items whose summary already streamed (their `done` must not repeat it) */
  private summarized = new Set<string>();
  private lastSummary = '';

  get terminalReceived() { return this.done; }

  feed(e: { event?: string; data: string }): IrEvent[] {
    if (this.done) return [];
    try { return this.read(e); }
    catch {
      this.done = true;
      return [{ t: 'error', message: incompleteResponse() }];
    }
  }

  private read(e: { event?: string; data: string }): IrEvent[] {
    if (e.data.trim() === '[DONE]') return this.end();
    if (!e.data.trim()) return [];
    const j = JSON.parse(e.data);
    const out: IrEvent[] = [];
    const start = (resp?: any) => { if (!this.started) { this.started = true; out.push({ t: 'start', id: resp?.id ?? newId('resp_'), model: resp?.model ?? '' }); } };
    // Relays can omit item_id or output_index. Remember both when provided,
    // and supplement partial text without retaining another copy of the body.
    const text = (value: string, id: unknown, index: unknown, snapshot: boolean) => {
      if (!value) return;
      const keys = [];
      if (id != null) keys.push('id:' + id);
      if (index != null) keys.push('index:' + index);
      if (!keys.length) keys.push('index:0');
      const n = Math.max(...keys.map(k => this.text.get(k) ?? 0));
      const extra = snapshot ? value.slice(n) : value;
      for (const key of keys) this.text.set(key, n + extra.length);
      if (extra) { start(); out.push({ t: 'text', text: extra }); }
    };
    const whole = (it: any, index: unknown) => {
      if (it?.type === 'message') text(messageText(it), it.id, index, true);
      else if (it?.type === 'reasoning') {
        const key = it.id ?? 'index:' + index;
        const summary = summaryText(it);
        if (!this.summarized.has(key) && summary) {
          start(); this.summarized.add(key); out.push({ t: 'thinking', text: summary });
        }
        if (!this.signatures.has(key) && typeof it.encrypted_content === 'string' && it.encrypted_content) {
          start(); this.signatures.add(key); out.push({ t: 'signature', sig: it.encrypted_content });
        }
      }
    };
    const type = j?.type ?? e.event;
    this.calls.observe(type, j);
    switch (type) {
      case 'response.created': case 'response.in_progress': start(j.response); break;
      case 'response.output_text.delta': case 'response.refusal.delta': {
        text(j.delta, j.item_id, j.output_index, false);
        break;
      }
      case 'response.reasoning_summary_text.delta': {
        if (!j.delta) break;
        start();
        // summary parts of one item: a blank line between them
        const key = `${j.item_id}:${j.summary_index ?? 0}`;
        if (this.lastSummary && this.lastSummary !== key && this.lastSummary.startsWith(`${j.item_id}:`)) out.push({ t: 'thinking', text: '\n\n' });
        this.lastSummary = key;
        this.summarized.add(j.item_id ?? 'index:' + j.output_index);
        out.push({ t: 'thinking', text: j.delta });
        break;
      }
      case 'response.output_item.done': whole(j.item, j.output_index); break;
      case 'response.completed': case 'response.incomplete': {
        const r = j.response;
        const status = type === 'response.incomplete' ? 'incomplete' : 'completed';
        if (!r || r.error || (r.status && r.status !== status)) throw new Error(incompleteResponse());
        const calls = this.calls.finish(r);
        if (status === 'incomplete' && calls.length) throw new Error(incompleteResponse());
        start(r);
        r.output?.forEach(whole);
        for (const c of calls) out.push({ t: 'tool', id: c.id, name: c.name }, { t: 'args', json: c.json });
        if (r.usage) out.push({ t: 'usage', usage: usageIn(r.usage) });
        this.done = true;
        out.push({ t: 'end', stop: stopOf(status, r.incomplete_details?.reason, calls.length > 0) });
        break;
      }
      case 'response.cancelled': case 'response.failed':
        this.done = true;
        out.push({ t: 'error', message: j.response?.error?.message ?? incompleteResponse() });
        break;
      case 'error':
        this.done = true;
        out.push({ t: 'error', message: j.message ?? j.error?.message ?? 'upstream error' });
        break;
    }
    return out;
  }

  end(): IrEvent[] {
    if (this.done) return [];
    this.done = true;
    return [{ t: 'error', message: tr('上游流意外结束') }];
  }
}

/** A whole answer as the event sequence a stream would have produced (upstream answered JSON to a stream request). */
export function irEvents(r: IrResponse): IrEvent[] {
  const out: IrEvent[] = [{ t: 'start', id: r.id, model: r.model }];
  if (r.thinking) out.push({ t: 'thinking', text: r.thinking });
  if (r.signature) out.push({ t: 'signature', sig: r.signature });
  for (const p of r.parts) {
    if (p.type === 'text') out.push({ t: 'text', text: p.text });
    else if (p.type === 'tool_call') out.push({ t: 'tool', id: p.id, name: p.name }, { t: 'args', json: JSON.stringify(p.args) });
  }
  out.push({ t: 'usage', usage: r.usage }, { t: 'end', stop: r.stop });
  return out;
}

const usageOut = (u: IrUsage) => {
  const input = u.input + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
  return { input_tokens: input, input_tokens_details: { cached_tokens: u.cacheRead ?? 0, ...(u.cacheWrite ? { cache_write_tokens: u.cacheWrite } : {}) }, output_tokens: u.output, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: input + u.output };
};

function toolItem(p: Extract<IrPart, { type: 'tool_call' }>, custom: Set<string>, status = 'completed') {
  return custom.has(p.name)
    ? { type: 'custom_tool_call', id: newId('ctc_'), call_id: p.id, name: p.name, input: String((p.args as any).input ?? ''), status }
    : { type: 'function_call', id: newId('fc_'), call_id: p.id, name: p.name, arguments: JSON.stringify(p.args), status };
}
const messageItem = (text: string, id = newId('msg_'), status = 'completed') => ({ type: 'message', id, status, role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] });

function responseObject(id: string, model: string, status: string, output: unknown[], usage: IrUsage | null, extra: Record<string, unknown> = {}) {
  return { id, object: 'response', created_at: Math.floor(Date.now() / 1000), status, error: null, incomplete_details: null, model, output, parallel_tool_calls: true, tool_choice: 'auto', tools: [], usage: usage ? usageOut(usage) : null, ...extra };
}

export function renderResponse(r: IrResponse, model: string, customTools: Set<string>): any {
  const output = r.parts.map((p) => (p.type === 'text' ? messageItem(p.text) : p.type === 'tool_call' ? toolItem(p, customTools) : null)).filter(Boolean);
  const incomplete = r.stop === 'max_tokens';
  return responseObject(newId('resp_'), model, incomplete ? 'incomplete' : 'completed', output, r.usage, incomplete ? { incomplete_details: { reason: 'max_output_tokens' } } : {});
}

/** IR → Responses streaming events (`event: response.x` + `data: {type, sequence_number, …}`). */
export class ResponsesStreamRenderer implements StreamRenderer {
  private id = newId('resp_');
  private seq = 0;
  private started = false;
  private output: any[] = [];
  private cur: { kind: 'text'; item: any; text: string } | { kind: 'tool'; item: any; args: string; custom: boolean } | null = null;
  private usage: IrUsage = { input: 0, output: 0 };
  private finished = false;
  constructor(private model: string, private customTools: Set<string>) {}

  private ev(type: string, body: Record<string, unknown>) { return sse({ type, sequence_number: this.seq++, ...body }, type); }
  private start(): string {
    if (this.started) return '';
    this.started = true;
    const r = responseObject(this.id, this.model, 'in_progress', [], null);
    return this.ev('response.created', { response: r }) + this.ev('response.in_progress', { response: r });
  }
  private close(): string {
    const c = this.cur;
    if (!c) return '';
    this.cur = null;
    const output_index = this.output.length;
    let s = '';
    if (c.kind === 'text') {
      const part = { type: 'output_text', text: c.text, annotations: [] };
      const item = { ...c.item, status: 'completed', content: [part] };
      s += this.ev('response.output_text.done', { item_id: item.id, output_index, content_index: 0, text: c.text });
      s += this.ev('response.content_part.done', { item_id: item.id, output_index, content_index: 0, part });
      s += this.ev('response.output_item.done', { output_index, item });
      this.output.push(item);
    } else if (c.custom) {
      const item = { ...c.item, status: 'completed', input: String((safeJson(c.args) as any).input ?? '') };
      s += this.ev('response.output_item.done', { output_index, item });
      this.output.push(item);
    } else {
      const item = { ...c.item, status: 'completed', arguments: c.args || '{}' };
      s += this.ev('response.function_call_arguments.done', { item_id: item.id, output_index, arguments: item.arguments });
      s += this.ev('response.output_item.done', { output_index, item });
      this.output.push(item);
    }
    return s;
  }
  push(e: IrEvent): string {
    if (this.finished) return '';
    switch (e.t) {
      case 'start': return this.start();
      case 'usage': Object.assign(this.usage, e.usage); return '';
      case 'text': {
        let s = this.start();
        if (this.cur?.kind !== 'text') {
          s += this.close();
          const item = { type: 'message', id: newId('msg_'), status: 'in_progress', role: 'assistant', content: [] };
          this.cur = { kind: 'text', item, text: '' };
          const output_index = this.output.length;
          s += this.ev('response.output_item.added', { output_index, item });
          s += this.ev('response.content_part.added', { item_id: item.id, output_index, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
        }
        if (e.text) {
          this.cur.text += e.text;
          s += this.ev('response.output_text.delta', { item_id: this.cur.item.id, output_index: this.output.length, content_index: 0, delta: e.text });
        }
        return s;
      }
      case 'tool': {
        let s = this.start() + this.close();
        const custom = this.customTools.has(e.name);
        const item = custom ? { type: 'custom_tool_call', id: newId('ctc_'), call_id: e.id, name: e.name, input: '', status: 'in_progress' } : { type: 'function_call', id: newId('fc_'), call_id: e.id, name: e.name, arguments: '', status: 'in_progress' };
        this.cur = { kind: 'tool', item, args: '', custom };
        s += this.ev('response.output_item.added', { output_index: this.output.length, item });
        return s;
      }
      case 'args': {
        if (this.cur?.kind !== 'tool' || !e.json) return '';
        this.cur.args += e.json;
        // a custom tool's input is the `input` field of the JSON — only known once complete
        return this.cur.custom ? '' : this.ev('response.function_call_arguments.delta', { item_id: this.cur.item.id, output_index: this.output.length, delta: e.json });
      }
      case 'end': {
        this.finished = true;
        const s = this.start() + this.close();
        const incomplete = e.stop === 'max_tokens';
        const r = responseObject(this.id, this.model, incomplete ? 'incomplete' : 'completed', this.output, this.usage, incomplete ? { incomplete_details: { reason: 'max_output_tokens' } } : {});
        return s + this.ev(incomplete ? 'response.incomplete' : 'response.completed', { response: r });
      }
      case 'error': {
        this.finished = true;
        const r = responseObject(this.id, this.model, 'failed', this.output, this.usage, { error: { code: 'server_error', message: e.message } });
        return this.start() + this.ev('response.failed', { response: r });
      }
    }
    return '';
  }
  end(): string {
    return this.finished ? '' : this.push({ t: 'error', message: tr('上游流意外结束') });
  }
}
