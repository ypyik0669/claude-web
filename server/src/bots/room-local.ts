import { CLAUDE_PROVIDER_ID, type LedgerEntry, type Provider } from '../protocol.js';
import { providerModelId } from '../models/catalog.js';
import { isClaudeModel } from '../usage/pricing.js';
import { anthropicBase, authHeaders } from '../providers/endpoint.js';
import { openaiBase } from '../providers/service.js';
import { viaPrivacy } from '../privacy/route.js';
import { decodeLocalSpeech, type LocalSpeech } from './room-speech.js';

interface LocalSpeaker {
  model: string;
  ask(sessionId: string, prompt: LocalSpeech, signal: AbortSignal): Promise<string>;
}
export type LocalLookup = (providerId: string, model?: string) => LocalSpeaker | undefined;

function localEndpoint(profile: Provider) {
  if (profile.id === CLAUDE_PROVIDER_ID || !['anthropic', 'openai'].includes(profile.type) || profile.runtime === 'claude' || profile.responsesApi) return false;
  try {
    const u = new URL(profile.baseUrl);
    return (u.protocol === 'http:' || u.protocol === 'https:') && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname)
      && !u.username && !u.password && !u.search && !u.hash;
  } catch { return false; }
}

/** A plain local chat model can do a discussion turn without a CLI, filesystem, tools or an agent session.
 * The server supplies the configured profile. A member can never supply a URL or credentials in a message.
 * Only opt in for a named non-Claude model on loopback. No change to accounts, remote providers or gateways. */
export function localSpeaker(profile: Provider | undefined | null, requested: string | undefined,
  readKey: () => string | undefined, record: (row: LedgerEntry) => void, post: typeof fetch = fetch): LocalSpeaker | undefined {
  if (!profile || !localEndpoint(profile)) return;
  const model = providerModelId(profile, requested).trim();
  if (!model || isClaudeModel(model)) return;
  // Preserve OpenAI's default Responses path for gpt-* profiles.
  if (profile.type === 'openai' && /^gpt-/i.test(model) && profile.responsesApi !== false && !profile.noResponsesApi) return;
  // Resolve the key in the same synchronous snapshot as the endpoint. A profile edit between
  // enrolment and the network call must never send a new key to an older server.
  const key = readKey();
  const anthropic = profile.type === 'anthropic';
  const base = anthropic ? anthropicBase(profile.baseUrl) : openaiBase(profile.baseUrl);
  const endpoint = anthropic ? '/v1/messages' : '/chat/completions';
  return {
    model,
    async ask(sessionId, prompt, signal) {
      const t = Date.now();
      const user = { role: 'user', content: prompt.user };
      const body = { model, max_tokens: 2048, stream: false,
        ...(anthropic ? { system: prompt.system, messages: [user] }
          : { messages: [{ role: 'system', content: prompt.system }, user] }) };
      const row: LedgerEntry = { sessionId, providerId: profile.id, model, ts: t, durationMs: 0,
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, costUnknown: true, ok: false, turns: 1 };
      try {
        signal.throwIfAborted();
        if (!key) throw new Error('Missing local credential');
        const headers: Record<string, string> = { 'content-type': 'application/json', ...authHeaders(profile.authStyle, key, 'bearer') };
        if (anthropic) headers['anthropic-version'] = '2023-06-01';
        const res = await post(viaPrivacy(base) + endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error' });
        if (!res.ok || !res.body) { await res.body?.cancel(); throw new Error('Local chat request failed'); }
        const text = await readReply(res.body);
        let data;
        try { data = JSON.parse(text); } catch { throw new Error('Invalid local response'); }
        const u = data?.usage;
        row.cacheRead = count(anthropic ? u?.cache_read_input_tokens : u?.prompt_tokens_details?.cached_tokens);
        row.cacheWrite = count(u?.cache_creation_input_tokens);
        row.input = anthropic ? count(u?.input_tokens) : Math.max(0, count(u?.prompt_tokens) - row.cacheRead);
        row.output = count(anthropic ? u?.output_tokens : u?.completion_tokens);
        const raw = anthropic ? data?.content : data?.choices?.[0]?.message?.content;
        const answer = typeof raw === 'string' ? raw : Array.isArray(raw)
          ? raw.flatMap((part) => part?.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n') : '';
        const decoded = decodeLocalSpeech(answer, prompt.key);
        const choice = data?.choices?.[0];
        const stop = anthropic ? data?.stop_reason : choice?.finish_reason;
        if (data?.error || choice?.message?.refusal || (stop != null && !['stop', 'end_turn', 'stop_sequence'].includes(stop)) ||
            !decoded.trim() || data?.stop_reason === 'tool_use' || choice?.message?.tool_calls?.length || choice?.message?.function_call ||
            (Array.isArray(raw) && raw.some((p) => p?.type === 'tool_use'))) throw new Error('No text answer');
        signal.throwIfAborted();
        row.ok = true;
        return decoded;
      } finally {
        row.ts = Date.now();
        row.durationMs = row.apiMs = Math.max(0, row.ts - t);
        if (!row.ok) row.error = signal.aborted ? 'aborted' : 'local_chat';
        record(row);
      }
    },
  };
}

const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;

async function readReply(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) { await reader.cancel(); throw new Error('Oversize local reply'); }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}
