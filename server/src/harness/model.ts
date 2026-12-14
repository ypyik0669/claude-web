import { ModelAvailability, ModelUnavailable, retryAfter } from './availability.js';
import { HostFault, OutputLimit, ReasoningOnly, blankUsage, digest } from './common.js';
import type { LedgerEntry, Provider } from '../protocol.js';
import { CLAUDE_PROVIDER_ID } from '../protocol.js';
import { isChatModel, providerModelId } from '../models/catalog.js';
import { readResponses } from '../providers/responses.js';
import { anthropicBase, authHeaders } from '../providers/endpoint.js';
import { openaiBase, geminiBase, OAUTH_TOKEN, type ProviderService } from '../providers/service.js';
import { viaPrivacy } from '../privacy/route.js';
import { claudePrice, trustsCliCost } from '../usage/pricing.js';
import * as messages from '../gateway/anthropic.js';
import * as gemini from '../gateway/gemini.js';
import * as chat from '../gateway/openai-chat.js';
import * as responses from '../gateway/openai-responses.js';
import { affinityHeaders, isParamRejection, mentionsCacheKey } from '../gateway/cache.js';
import { wantsResponses } from '../gateway/shim.js';
import { tr } from '../i18n/index.js';
import type { HostProfile, HostUsage } from './types.js';

export interface Request {
  runId: string;
  profile: HostProfile;
  /** Optional separate ledger id and room-scoped cache identity for tool-free discussions. */
  /** Position after stable JSON data. Only opt-in Anthropic-style profiles use this. */
  cacheAnchor?: number;
  ledgerId?: string;
  cacheScope?: string;
  discussion?: boolean;
  system: string;
  user: string;
  maxTokens: number;
  /** Only on the controller's single charged retry after running out of room for a visible answer. */
  recoverOutput?: boolean;
  signal: AbortSignal;
  schema?: object;
}
export interface Answer {
  text: string;
  usage: HostUsage;
}
export class UnsupportedRoutingHint extends HostFault {}
export interface ModelPort {
  /** Resolve the configured default/alias, without decrypting unselected providers. */
  resolve?(providerId: string, request?: string): HostProfile | undefined;
  options(): HostProfile[];
  /** Start a durable call only after provider admission, never while queued. */
  submit?(request: Request, reserve: () => Promise<void>): Promise<Answer>;
  ask(request: Request): Promise<Answer>;
}
const base = (p: Provider) =>
  p.type === 'anthropic'
    ? anthropicBase(p.baseUrl)
    : p.type === 'gemini'
      ? geminiBase(p.baseUrl || 'https://generativelanguage.googleapis.com')
      : openaiBase(p.baseUrl || (p.type === 'grok' ? 'https://api.x.ai' : ''));

/** The UI can select a pinned saved model, never a URL, arbitrary model or secret.
 * Do not treat an account login, CLI-only relay or gateway group as API permission. */
export function profiles(p: Provider): HostProfile[] {
  if (
    p.id === CLAUDE_PROVIDER_ID ||
    p.runtime === 'claude' ||
    !p.apiKey ||
    !['anthropic', 'gemini', 'openai', 'grok'].includes(p.type) ||
    OAUTH_TOKEN.test(p.apiKey)
  )
    return [];
  const endpoint = base(p);
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return [];
  }
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['[::1]', 'localhost', '127.0.0.1'].includes(u.hostname)))
  )
    return [];
  const ids = [p.defaultModel, ...Object.values(p.modelMap ?? {}), ...(p.models ?? [])].map((m) =>
    providerModelId(p, m).trim(),
  );
  return [...new Set(ids)]
    .filter((id) => id.length <= 200 && isChatModel(id) && !/[\x00-\x20\\?#]/.test(id))
    .map((model) => {
      const protocol: HostProfile['protocol'] =
        p.type === 'gemini'
          ? 'gemini'
          : p.type === 'anthropic'
            ? 'messages'
            : p.type === 'openai' && !p.noResponsesApi && (p.responsesOnly || (p.responsesApi ?? wantsResponses(model)))
              ? 'responses'
              : 'chat';
      const pin = digest(JSON.stringify([p.id, p.type, p.createdAt, p.authStyle, endpoint, model, protocol]));
      return { pin, origin: u.origin, providerId: p.id, name: p.name, protocol, model };
    });
}

function envelope(
  p: Provider,
  {
    profile: { protocol, model, pin, origin },
    system,
    user,
    maxTokens,
    recoverOutput,
    schema,
    runId,
    cacheScope,
    discussion,
    cacheAnchor,
  }: Request,
  omitKey: boolean,
) {
  const key = p.apiKey;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  // Explicit writes can cost more. Do not opt a relay into this protocol
  // merely because its model name resembles a supported one.
  const marker =
    ((protocol === 'chat' && p.cacheControlFormat === 'anthropic') || (protocol === 'messages' && p.cache1h)) &&
    cacheAnchor &&
    cacheAnchor >= 3800 &&
    cacheAnchor < user.length &&
    user[cacheAnchor] === ',';
  const content = {
    role: 'user',
    content: marker
      ? [
          {
            type: 'text',
            text: user.slice(0, cacheAnchor),
            cache_control: { type: 'ephemeral', ...(protocol === 'messages' && p.cache1h ? { ttl: '1h' } : {}) },
          },
          { type: 'text', text: user.slice(cacheAnchor) },
        ]
      : user,
  };
  if (protocol === 'gemini') {
    headers['x-goog-api-key'] = key;
    return {
      headers,
      path: '/models/' + encodeURIComponent(model.replace(/^models\//, '')) + ':generateContent',
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: {
          maxOutputTokens: maxTokens,
          ...(!discussion ? { responseMimeType: 'application/json' } : {}),
        },
      },
    };
  }
  Object.assign(headers, authHeaders(p.authStyle, key, protocol === 'messages' ? 'both' : 'bearer'));
  if (protocol === 'messages') {
    headers['anthropic-version'] = '2023-06-01';
    return {
      headers,
      path: '/v1/messages',
      body: { model, system, messages: [content], max_tokens: maxTokens, stream: false },
    };
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
  // This is an opaque routing hint, never an answer cache. Avoid real paths,
  // API keys or user text. Keep rooms, speakers, projects and model pins separate.
  const affinity = 'cw:' + digest(JSON.stringify([pin, cacheScope ?? runId])).slice(0, 40);
  if (!loopback) Object.assign(headers, affinityHeaders(affinity, p.type === 'grok' || /^grok-/i.test(model)));
  const cache = loopback || p.noPromptCacheKey || omitKey ? {} : { prompt_cache_key: affinity };
  if (protocol === 'responses')
    return {
      headers,
      path: '/responses',
      body: {
        model,
        ...cache,
        instructions: system,
        input: p.responsesStream ? [{ role: 'user', content: [{ type: 'input_text', text: user }] }] : user,
        max_output_tokens: maxTokens,
        store: false,
        stream: !!p.responsesStream,
      },
    };
  const constrained = schema && loopback;
  return {
    headers,
    path: '/chat/completions',
    body: {
      model,
      ...cache,
      ...(constrained
        ? { response_format: { type: 'json_schema', json_schema: { name: 'project_step', strict: false, schema } } }
        : {}),
      // GLM 5.3 otherwise uses max even after using the entire previous cap for reasoning.
      ...(recoverOutput && /(?:^|\/)glm-5\.3(?:-flash)?$/i.test(model) ? { reasoning_effort: 'low' } : {}),
      messages: [{ role: 'system', content: system }, content],
      [chat.wantsCompletionTokens(model) ? 'max_completion_tokens' : 'max_tokens']: maxTokens,
      stream: false,
    },
  };
}

const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) < 2 ** 32;
const badReply = () => tr('模型没有返回完整文本，本轮没有执行任何指令');

/** The gateway's text parsers keep reasoning out of the run. Check the underlying
 * protocol's positive terminal reason too, since an absent reason is ambiguous. */
function decode(p: Provider, profile: HostProfile, j: any): Answer {
  const { model, protocol } = profile;
  const reply = { messages, gemini, chat, responses }[protocol].parseResponse(j, model);
  const u = j?.usageMetadata ?? j?.usage;
  const rawIn = u?.promptTokenCount ?? u?.prompt_tokens ?? u?.input_tokens;
  const rawOut = u?.candidatesTokenCount ?? u?.completion_tokens ?? u?.output_tokens;
  const usage = blankUsage(!count(rawIn) || !count(rawOut));
  for (const field of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
    const n = reply.usage[field] ?? 0;
    if (count(n)) usage[field] = n;
    else usage.unknown = true;
  }
  const detail = u?.prompt_tokens_details ?? u?.input_tokens_details;
  const rawCache =
    detail?.cached_tokens ??
    u?.prompt_cache_hit_tokens ??
    u?.cached_tokens ??
    u?.cache_read_input_tokens ??
    u?.cachedContentTokenCount;
  usage.cacheUnknown = !count(rawCache) || rawCache !== usage.cacheRead;
  // Some chat APIs report a completion count excluding reasoning. Trust an
  // additive difference only when corroborated by both counters.
  const extra = u?.completion_tokens_details?.reasoning_tokens;
  if (
    protocol === 'chat' &&
    count(extra) &&
    extra > 0 &&
    count(rawIn) &&
    count(rawOut) &&
    u?.total_tokens === rawIn + rawOut + extra
  )
    usage.output = rawOut + extra;
  // Contradictory totals cannot be an above-100% hit. Keep known input,
  // flag the incomplete bill and block another budgeted request.
  if (protocol !== 'messages' && count(rawIn) && usage.cacheRead + usage.cacheWrite > rawIn) {
    usage.cacheRead = usage.cacheWrite = 0;
    usage.input = rawIn;
    usage.unknown = usage.cacheUnknown = true;
  }
  usage.costUnknown = usage.unknown || !trustsCliCost(p.type, model);
  if (!usage.costUnknown) usage.costUsd = claudePrice(model, usage);
  const first = j?.choices?.[0];
  const truncated =
    protocol === 'messages'
      ? j.stop_reason === 'max_tokens'
      : protocol === 'gemini'
        ? j.candidates?.[0]?.finishReason === 'MAX_TOKENS'
        : protocol === 'responses'
          ? j.status === 'incomplete' && j.incomplete_details?.reason === 'max_output_tokens'
          : first?.finish_reason === 'length';
  if (
    truncated &&
    !j?.error &&
    !first?.message?.refusal &&
    !first?.message?.function_call &&
    !first?.message?.tool_calls?.length &&
    !reply.parts.some((b) => b.type === 'tool_call') &&
    !(protocol === 'responses' && j.output?.some((m: any) => m?.content?.some((c: any) => c.type === 'refusal')))
  ) {
    throw new OutputLimit(tr('模型输出达到上限，已丢弃不完整的回复'), usage);
  }
  const completed =
    protocol === 'messages'
      ? ['end_turn', 'stop_sequence'].includes(j?.stop_reason)
      : protocol === 'gemini'
        ? j?.candidates?.[0]?.finishReason === 'STOP'
        : protocol === 'responses'
          ? j?.status === 'completed' && !j.output?.some((m: any) => m?.content?.some((c: any) => c.type === 'refusal'))
          : first?.finish_reason === 'stop' && !first?.message?.refusal && !first?.message?.function_call;
  const text = reply.parts
    .flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : []))
    .join('')
    .trim();
  // A few providers complete successfully but spend every output token on
  // reasoning. An empty string alone is insufficient. Do not replay refusals,
  // unrecognized content blocks, filtered replies, or any tool request.
  if (
    completed &&
    !text &&
    !j?.error &&
    !usage.unknown &&
    usage.output > 0 &&
    protocol === 'chat' &&
    extra === usage.output &&
    j.choices?.length === 1 &&
    first?.message &&
    (first.message.content == null || (typeof first.message.content === 'string' && !first.message.content.trim())) &&
    !first.message.tool_calls?.length &&
    !first.content_filter_results &&
    !j.prompt_filter_results &&
    !first.message.audio &&
    !first.message.blocked &&
    !first.message.safety_ratings &&
    !first.message.error
  ) {
    throw new ReasoningOnly(tr('模型已结束推理，但没有返回正文'), usage);
  }
  if (!completed || j?.error || !text || text.length > 80_000 || reply.parts.some((b) => b.type === 'tool_call')) {
    throw new HostFault(badReply(), usage);
  }
  return { text, usage };
}

async function readJson(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader(),
    decoder = new TextDecoder();
  let size = 0,
    text = '';
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        throw new HostFault(badReply());
      }
      text += decoder.decode(part.value, { stream: true });
    }
    try {
      return JSON.parse(text + decoder.decode());
    } catch {
      throw new HostFault(badReply());
    }
  } finally {
    reader.releaseLock();
  }
}

/** Only inspect a bounded error to learn a rejected optional parameter.
 * Provider diagnostics must never appear in a task, a log or an exception. */
async function rejectedCacheHint(res: Response) {
  if (!res.body) return false;
  const reader = res.body.getReader();
  try {
    const decoder = new TextDecoder();
    let text = '',
      remaining = 8192;
    while (remaining > 0) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.byteLength;
      if (mentionsCacheKey(text)) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function directModels(
  providers: Pick<ProviderService, 'list' | 'member'>,
  record: (entry: LedgerEntry) => void,
  post: typeof fetch = fetch,
): ModelPort {
  const withoutCacheKey = new Set<string>();
  const lanes = new ModelAvailability();
  const submit = (request: Request, reserve?: () => Promise<void>) =>
    lanes.run(request.profile.providerId, request.runId, request.signal, async () => {
      await reserve?.();
      request.signal.throwIfAborted();
      return send(request);
    });
  return {
    options: () => providers.list().flatMap(profiles),
    resolve(id, model) {
      const provider = providers.list().find((p) => p.id === id);
      if (!provider) return;
      const requested = providerModelId(provider, model).trim();
      return profiles(provider).find((p) => p.model === requested);
    },
    submit,
    ask: (request) => submit(request),
  };
  async function send(request: Request): Promise<Answer> {
    const { profile, runId, signal } = request;
    signal.throwIfAborted();
    const p = providers.member(profile.providerId);
    if (
      !p ||
      !profiles(p).some(
        (x) =>
          x.pin === profile.pin &&
          x.model === profile.model &&
          x.protocol === profile.protocol &&
          x.origin === profile.origin,
      )
    ) {
      throw new HostFault(tr('所选模型不可用或配置已更改，请重新选择模型'));
    }
    const { headers, path, body } = envelope(p, request, withoutCacheKey.has(profile.pin));
    const started = Date.now();
    let ok = false,
      usage = blankUsage(true);
    // A reasoning-only provider can spend minutes before returning the first
    // byte even on a short delegation. Do not retry or duplicate that request.
    const slow = /(?:^|\/)step-5-preview$/i.test(profile.model) || (request.recoverOutput && request.maxTokens > 4096);
    const deadline = AbortSignal.timeout(slow ? 300_000 : 180_000);
    try {
      const res = await post(viaPrivacy(base(p)) + path, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, deadline]),
        redirect: 'error',
      });
      if (!res.ok || !res.body) {
        if (
          'prompt_cache_key' in body &&
          body.prompt_cache_key &&
          isParamRejection(res.status) &&
          (await rejectedCacheHint(res))
        ) {
          if (withoutCacheKey.size >= 128) withoutCacheKey.delete(withoutCacheKey.values().next().value!);
          withoutCacheKey.add(profile.pin);
          // Controller owns and meters the retry. Never hide a request
          // behind this adapter or bypass a limit on unknown usage.
          throw new UnsupportedRoutingHint(tr('模型不支持缓存路由参数，后续请求将省略此参数'), undefined, true);
        }
        await res.body?.cancel().catch(() => {});
        const message = tr('模型请求失败（HTTP {code}）', { code: res.status });
        if ([408, 429, 502, 503, 504].includes(res.status)) {
          const wait = retryAfter(res.headers.get('retry-after'));
          throw new ModelUnavailable(
            message,
            (res.status === 429 || res.status === 503) && (wait == null || wait <= 30_000),
            wait,
          );
        }
        throw new HostFault(message);
      }
      let answer: Answer;
      try {
        const data = profile.protocol === 'responses' ? (await readResponses(res.body)).data : await readJson(res.body);
        answer = decode(p, profile, data);
      } catch (e) {
        throw e instanceof HostFault ? e : new HostFault(badReply());
      }
      usage = answer.usage;
      if (signal.aborted) throw new HostFault(badReply(), usage);
      ok = true;
      return answer;
    } catch (e) {
      if (e instanceof HostFault) {
        if (e.usage) usage = e.usage;
        throw e;
      }
      signal.throwIfAborted();
      // A timed-out POST might already be billable. Do not replay it
      // automatically. The user can continue from the saved graph.
      throw new ModelUnavailable(deadline.aborted ? tr('模型请求超时') : tr('无法连接到所选模型'));
    } finally {
      const { unknown, cacheUnknown, ...bill } = usage;
      const ts = Date.now(),
        durationMs = Math.max(0, ts - started);
      record({
        sessionId: request.ledgerId ?? 'host-' + runId,
        providerId: p.id,
        model: profile.model,
        ts,
        durationMs,
        apiMs: durationMs,
        ok,
        ...bill,
        turns: 1,
        ...(!ok ? { error: signal.aborted ? 'aborted' : 'host_request' } : {}),
      });
    }
  }
}
