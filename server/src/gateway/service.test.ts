import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { MetaStore } from '../meta/store.js';
import { GatewayService } from './service.js';
import { AuditLog } from './audit.js';
import type { LedgerEntry, Provider } from '../protocol.js';

interface Hit { rawHeaders: string[]; headers: http.IncomingHttpHeaders; body: string; url: string }
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;

async function fake(): Promise<{ url: string; hits: Hit[]; handler: { fn: Handler }; close(): Promise<void> }> {
  const hits: Hit[] = [];
  const handler: { fn: Handler } = { fn: (_q, res) => res.writeHead(500).end() };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { hits.push({ rawHeaders: req.rawHeaders, headers: req.headers, body, url: req.url ?? '' }); handler.fn(req, res, body); });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(srv.address() as any).port}`, hits, handler, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(() => r()); }) };
}

const anthropicOk = (text = 'hello', usage = { input_tokens: 10, output_tokens: 2 }): Handler => (_q, res) => {
  res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_1' }).end(JSON.stringify({ id: 'msg_up', type: 'message', role: 'assistant', model: 'up-model', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage }));
};
const anthropicSse = (): Handler => (_q, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (o: any) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
  res.end([
    ev({ type: 'message_start', message: { id: 'msg_s', type: 'message', role: 'assistant', model: 'up', content: [], usage: { input_tokens: 7, output_tokens: 1, cache_read_input_tokens: 3 } } }),
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'streamed' } }),
    ev({ type: 'content_block_stop', index: 0 }),
    ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } }),
    ev({ type: 'message_stop' }),
  ].join(''));
};

let A: Awaited<ReturnType<typeof fake>>;
let B: Awaited<ReturnType<typeof fake>>;
let O: Awaited<ReturnType<typeof fake>>;
let gwSrv: http.Server;
let remoteSrv: http.Server;
let gw: GatewayService;
let meta: MetaStore;
let base: string;
let remoteBase: string;
let key: string;
const ledger: LedgerEntry[] = [];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-gw-'));

async function call(p: string, body: unknown, headers: Record<string, string> = {}, root = base) {
  const r = await fetch(`${root}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, headers: r.headers, text: await r.text() };
}

beforeAll(async () => {
  [A, B, O] = await Promise.all([fake(), fake(), fake()]);
  meta = new MetaStore(path.join(dir, 'meta.json'));
  // upsertProvider mints its own ids; pin them to a / b / o so the assertions stay readable
  const mk = async (id: string, type: Provider['type'], baseUrl: string) => { const p = await meta.upsertProvider({ name: `P-${id}`, type, baseUrl, apiKey: `sk-${id}` }); p.id = id; };
  await mk('a', 'anthropic', A.url);
  await mk('b', 'anthropic', B.url);
  await mk('o', 'openai', `${O.url}/v1`);
  gw = new GatewayService({ meta, member: (id) => meta.provider(id) ?? null, ledger: { record: (e) => ledger.push(e) }, firstByteMs: 400, nonStreamMs: 3000 });
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => { if (!gw.handle(req, res, new URL(req.url ?? '/', 'http://127.0.0.1'))) res.writeHead(418).end(); };
  gwSrv = http.createServer(handler);
  remoteSrv = http.createServer(handler);
  remoteSrv.on('connection', (s) => { (s as any).cwRemote = true; });
  await new Promise<void>((r) => gwSrv.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>((r) => remoteSrv.listen(0, '127.0.0.1', () => r()));
  gw.port = (gwSrv.address() as any).port;
  base = `http://127.0.0.1:${gw.port}/gateway`;
  remoteBase = `http://127.0.0.1:${(remoteSrv.address() as any).port}/gateway`;
  await gw.setEnabled(true);
  key = gw.revealKey();
  await gw.upsertGroup({ id: 'main', name: 'Main', strategy: 'failover', members: [{ providerId: 'a' }, { providerId: 'b' }] });
  await gw.upsertGroup({ id: 'mixed', name: 'Mixed', strategy: 'failover', members: [{ providerId: 'o', model: 'gpt-4.1' }] });
});
afterAll(async () => {
  for (const s of [gwSrv, remoteSrv]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
  await Promise.all([A.close(), B.close(), O.close()]);
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  A.hits.length = 0; B.hits.length = 0; O.hits.length = 0; ledger.length = 0;
  gw.reset('main'); gw.reset('mixed');
  A.handler.fn = anthropicOk('from A');
  B.handler.fn = anthropicOk('from B');
});

const msg = { model: 'claude-sonnet-4-5', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] };

describe('Responses-only providers in a group', () => {
  it('streams the final snapshot even on a lingering socket and reports incomplete tools as failures', async () => {
    const p = meta.provider('o')!;
    Object.assign(p, { responsesOnly: true, responsesStream: true });
    let expired = false;
    let output: any[] = [{ type: 'message', content: [{ type: 'output_text', text: 'visible' }] }];
    try {
      O.handler.fn = (_q, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ type: 'response.completed', response: { status: 'completed', output } }) + '\n\n');
        const timer = setTimeout(() => { expired = true; res.end(); }, 2000);
        res.once('close', () => clearTimeout(timer));
      };
      const ok = await call('/mixed/v1/messages', { ...msg, stream: true });
      expect(ok.text).toContain('visible');
      expect(ledger.at(-1)?.ok).toBe(true);
      output = [{ type: 'function_call', id: 'f', call_id: 'call_1', name: 'Write', arguments: '{' }];
      const failed = await call('/mixed/v1/chat/completions', { ...msg, stream: true });
      expect(failed.text).toContain('"error"');
      expect(failed.text).not.toContain('Write');
      expect(ledger.at(-1)?.ok).toBe(false);
      expect(expired).toBe(false);
      gw.reset('mixed');
      const blocked = await call('/mixed/v1/responses', { model: 'alias', input: 'test' });
      expect(blocked.status).toBeGreaterThanOrEqual(500);
      expect(blocked.text).not.toContain('Write');
    } finally {
      delete p.responsesOnly;
      delete p.responsesStream;
    }
  });
  it('translates non-streaming Messages, Chat and Responses over SSE, and rejects unfinished frames', async () => {
    const p = meta.provider('o')!;
    Object.assign(p, { responsesOnly: true, responsesStream: true });
    try {
      O.handler.fn = (_q, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const item = { id: 'm', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] };
        for (const e of [
          { type: 'response.output_item.done', output_index: 0, item },
          { type: 'response.completed', response: { id: 'r', status: 'completed', usage: { input_tokens: 21, output_tokens: 4 } } },
        ]) res.write('data: ' + JSON.stringify(e) + '\n\n');
        // The relay deliberately leaves the socket up after the terminal frame.
      };
      const a = await call('/mixed/v1/messages', msg);
      expect(JSON.parse(a.text).content[0].text).toBe('done');
      const c = await call('/mixed/v1/chat/completions', { ...msg, stream: false });
      expect(JSON.parse(c.text).choices[0].message.content).toBe('done');
      const r = await call('/mixed/v1/responses', { model: 'alias', input: 'hi', store: false });
      expect(r.headers.get('content-type')).toMatch(/application\/json/);
      expect(JSON.parse(r.text).output[0].content[0].text).toBe('done');
      expect(O.hits).toHaveLength(3);
      for (const h of O.hits) {
        expect(h.url).toBe('/v1/responses');
        expect(h.headers.accept).toBe('text/event-stream');
        expect(JSON.parse(h.body)).toMatchObject({ model: 'gpt-4.1', stream: true });
      }
      O.handler.fn = (_, res) => res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: [DONE]\n\n');
      const failed = await call('/mixed/v1/responses', { model: 'alias', input: 'again' });
      expect(failed.status).toBeGreaterThanOrEqual(500);
    } finally {
      delete p.responsesOnly;
      delete p.responsesStream;
    }
  });
});

describe('auth and reachability', () => {
  it('rejects missing / wrong keys, unknown groups, and the LAN listener', async () => {
    expect((await call('/main/v1/messages', msg, { 'x-api-key': 'nope' })).status).toBe(401);
    const bad = await call('/nope/v1/messages', msg);
    expect(bad.status).toBe(404);
    expect(JSON.parse(bad.text).type).toBe('error');
    expect((await call('/main/v1/messages', msg, {}, remoteBase)).status).toBe(404);
    expect(A.hits).toHaveLength(0);
  });
  it('Bearer works too; the endpoint helper reflects enable state', async () => {
    const r = await call('/main/v1/messages', msg, { 'x-api-key': '', authorization: `Bearer ${key}` });
    expect(r.status).toBe(200);
    expect(gw.endpoint('main')).toEqual({ baseUrl: `${base}/main`, key, leanTools: false });
    expect(gw.endpoint('missing')).toBeNull();
  });
});

describe('passthrough', () => {
  it('forwards body bytes and fingerprint headers unchanged, swaps only the credential', async () => {
    const raw = '{"model":"claude-sonnet-4-5",  "max_tokens":8,"messages":[{"role":"user","content":"hi"}],"system":[{"type":"text","text":"You are Claude Code"}]}';
    const r = await call('/main/v1/messages?beta=true', raw, { 'user-agent': 'claude-cli/2.1.300 (external, cli)', 'anthropic-beta': 'claude-code-20250219', 'x-app': 'cli' });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text).content[0].text).toBe('from A');
    expect(r.headers.get('request-id')).toBe('req_1');
    expect(decodeURIComponent(r.headers.get('x-cw-gateway-member')!)).toBe('P-a');
    const h = A.hits[0];
    expect(h.url).toBe('/v1/messages?beta=true');
    expect(h.body).toBe(raw);
    expect(h.headers['user-agent']).toBe('claude-cli/2.1.300 (external, cli)');
    expect(h.headers['anthropic-beta']).toBe('claude-code-20250219');
    expect(h.headers['anthropic-version']).toBe('2023-06-01');
    expect(h.headers['x-app']).toBe('cli');
    expect(h.headers['x-api-key']).toBe('sk-a');
    expect(JSON.stringify(h.rawHeaders)).not.toContain(key);
    expect(ledger[0]).toMatchObject({ kind: 'gateway', ok: true, providerId: 'a', input: 10, output: 2, gateway: { group: 'Main', inbound: 'anthropic', member: 'P-a', switches: 0, stream: false } });
  });
  it('prompt-cache work never touches the Anthropic passthrough (fingerprint path): same bytes, no added headers', async () => {
    const raw = '{"model":"claude-opus-4-5","max_tokens":8,"metadata":{"user_id":"user_x_account_y_session_z"},"system":[{"type":"text","text":"x-anthropic-billing-header: cc_version=2.1.300; cc_entrypoint=cli;"},{"type":"text","text":"You are Claude Code","cache_control":{"type":"ephemeral"}}],"messages":[{"role":"user","content":[{"type":"text","text":"hi","cache_control":{"type":"ephemeral"}}]}]}';
    // exact client headers (not fetch, which adds its own), in this order and casing
    const sent: [string, string][] = [['X-Api-Key', key], ['anthropic-version', '2023-06-01'], ['User-Agent', 'claude-cli/2.1.300 (external, cli)'], ['X-Claude-Code-Session-Id', 'sess-fp'], ['anthropic-beta', 'claude-code-20250219'], ['x-app', 'cli'], ['Content-Type', 'application/json']];
    const status = await new Promise<number>((resolve, reject) => {
      const q = http.request(`${base}/main/v1/messages`, { method: 'POST' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
      for (const [n, v] of sent) q.setHeader(n, v);
      q.setHeader('Content-Length', Buffer.byteLength(raw));
      q.on('error', reject);
      q.end(raw);
    });
    expect(status).toBe(200);
    const h = A.hits[0];
    expect(h.body).toBe(raw);
    for (const k of ['session_id', 'x-session-affinity', 'x-client-request-id', 'x-grok-conv-id']) expect(h.headers[k]).toBeUndefined();
    const up: [string, string][] = [];
    for (let i = 0; i < h.rawHeaders.length; i += 2) up.push([h.rawHeaders[i], h.rawHeaders[i + 1]]);
    expect(up.filter(([n]) => !/^(host|connection|content-length)$/i.test(n))).toEqual([['X-Api-Key', 'sk-a'], ...sent.slice(1)]);
  });
  it('streams SSE through and sniffs usage for the ledger', async () => {
    A.handler.fn = anthropicSse();
    const r = await call('/main/v1/messages', { ...msg, stream: true });
    expect(r.text).toContain('event: message_stop');
    expect(r.text).toContain('streamed');
    expect(ledger[0]).toMatchObject({ ok: true, input: 7, output: 4, cacheRead: 3, gateway: { stream: true } });
  });
  it('modelMap / member pin rewrite only the model field', async () => {
    await gw.upsertGroup({ id: 'main', members: [{ providerId: 'a', model: 'claude-opus-4-1' }, { providerId: 'b' }] });
    const raw = '{"model":"claude-sonnet-4-5","max_tokens":8,"messages":[{"role":"user","content":"hi"}]}';
    await call('/main/v1/messages', raw);
    expect(A.hits[0].body).toBe(raw.replace('claude-sonnet-4-5', 'claude-opus-4-1'));
    await gw.upsertGroup({ id: 'main', members: [{ providerId: 'a' }, { providerId: 'b' }] });
  });
});

describe('routing config', () => {
  it('a candidate weight survives saving (clamped, junk dropped)', async () => {
    const g = await gw.upsertGroup({ id: 'w', name: 'W', strategy: 'failover', members: [{ providerId: 'a' }, { providerId: 'b' }], routing: { candidates: [{ providerId: 'a', model: 'm1', weight: 3 }, { providerId: 'b', model: 'm2', weight: 99999 }, { providerId: 'b', model: 'm3', weight: 'x' }] } as any });
    const cs = (g.routing as any).candidates;
    expect(cs.map((c: any) => c.weight)).toEqual([3, 1000, undefined]);
    await gw.removeGroup('w');
  });
});

describe('failover', () => {
  it('500 → next member; the failed one cools down and is skipped next time', async () => {
    A.handler.fn = (_q, res) => res.writeHead(529, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}');
    const r = await call('/main/v1/messages', msg);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text).content[0].text).toBe('from B');
    expect(r.headers.get('x-cw-gateway-switches')).toBe('1');
    expect(ledger[0]).toMatchObject({ ok: true, providerId: 'b', gateway: { switches: 1 } });
    const st = gw.status().states.main;
    expect(st[0].health).toBe('cooling');
    expect(st[0].lastStatus).toBe(529);
    await call('/main/v1/messages', msg);
    expect(A.hits).toHaveLength(1); // skipped while cooling
    expect(B.hits).toHaveLength(2);
  });
  it('429 with retry-after cools the member until then', async () => {
    A.handler.fn = (_q, res) => res.writeHead(429, { 'retry-after': '120', 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}');
    const t = Date.now();
    await call('/main/v1/messages', msg);
    const s = gw.status().states.main[0];
    expect(s.health).toBe('cooling');
    expect(s.cooldownUntil! - t).toBeGreaterThanOrEqual(119_000);
    expect(s.cooldownUntil! - t).toBeLessThan(125_000);
  });
  it('401 disables the member until reset', async () => {
    A.handler.fn = (_q, res) => res.writeHead(401).end('{"error":{"message":"invalid x-api-key"}}');
    await call('/main/v1/messages', msg);
    expect(gw.status().states.main[0].health).toBe('disabled');
    gw.reset('main', 'a');
    expect(gw.status().states.main[0].health).not.toBe('disabled');
  });
  it('a 400 is the request\'s fault: returned as is, no switch', async () => {
    A.handler.fn = (_q, res) => res.writeHead(400, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"invalid_request_error","message":"bad"}}');
    const r = await call('/main/v1/messages', msg);
    expect(r.status).toBe(400);
    expect(JSON.parse(r.text).error.message).toBe('bad');
    expect(B.hits).toHaveLength(0);
  });
  it('first-byte timeout (headers then silence) switches', async () => {
    A.handler.fn = (_q, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); };
    B.handler.fn = anthropicSse();
    const r = await call('/main/v1/messages', { ...msg, stream: true });
    expect(r.text).toContain('streamed');
    expect(B.hits).toHaveLength(1);
  });
  it('once the stream has started, an upstream error is reported, never switched', async () => {
    A.handler.fn = (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm', usage: {} } })}\n\n`);
      setTimeout(() => res.socket?.destroy(), 30);
    };
    const r = await fetch(`${base}/main/v1/messages`, { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ ...msg, stream: true }) });
    const text = await r.text().catch(() => '(cut)');
    expect(r.status).toBe(200);
    expect(text === '(cut)' || text.includes('message_start')).toBe(true);
    expect(B.hits).toHaveLength(0);
  });
  it('all members cooling → 429 with retry-after', async () => {
    const rl: Handler = (_q, res) => res.writeHead(429, { 'retry-after': '60' }).end('{}');
    A.handler.fn = rl;
    B.handler.fn = rl;
    const first = await call('/main/v1/messages', msg);
    expect(first.status).toBe(429);
    const second = await call('/main/v1/messages', msg);
    expect(second.status).toBe(429);
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(50);
    expect(A.hits.length + B.hits.length).toBe(2);
  });
});

describe('translation through the service', () => {
  it('anthropic in → openai member (mapped model), non-stream', async () => {
    O.handler.fn = (_q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'c1', object: 'chat.completion', model: 'gpt-4.1', choices: [{ index: 0, message: { role: 'assistant', content: 'translated' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 1 } }));
    const r = await call('/mixed/v1/messages', msg);
    expect(r.status).toBe(200);
    const j = JSON.parse(r.text);
    expect(j).toMatchObject({ type: 'message', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: 'translated' }], stop_reason: 'end_turn' });
    const up = JSON.parse(O.hits[0].body);
    expect(O.hits[0].url).toBe('/v1/chat/completions');
    expect(O.hits[0].headers.authorization).toBe('Bearer sk-o');
    expect(up.model).toBe('gpt-4.1');
    expect(ledger[0]).toMatchObject({ ok: true, model: 'gpt-4.1', input: 4, output: 1, gateway: { inbound: 'anthropic', outbound: 'openai' } });
  });
  it('2026-10-26: the thinking strength carries over (a Claude thinking budget → reasoning_effort); a member that refuses it gets the request again without, and is remembered', async () => {
    const ok = JSON.stringify({ id: 'c1', object: 'chat.completion', model: 'gpt-4.1', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 1 } });
    // a strict upstream: one 400 naming every extra field it got (the single retry has to drop both)
    O.handler.fn = (_q, res, body) => {
      const j = JSON.parse(body);
      const extra = ['reasoning_effort', 'prompt_cache_key'].filter((k) => k in j);
      if (extra.length) return res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `Unrecognized request arguments supplied: ${extra.join(', ')}` } }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(ok);
    };
    const thinking = { ...msg, max_tokens: 20000, thinking: { type: 'enabled', budget_tokens: 16384 } };
    const sess = { 'x-claude-code-session-id': 'sess-effort' };
    const r = await call('/mixed/v1/messages', thinking, sess);
    expect(r.status).toBe(200);
    expect(O.hits.map((h) => { const j = JSON.parse(h.body); return `${j.reasoning_effort ?? '-'}/${j.prompt_cache_key ?? '-'}`; })).toEqual(['high/sess-effort', '-/-']);
    expect(meta.provider('o')!.noPromptCacheKey).toBe(true);
    O.hits.length = 0;
    expect((await call('/mixed/v1/messages', thinking, sess)).status).toBe(200);
    expect(O.hits.map((h) => JSON.parse(h.body).reasoning_effort)).toEqual([undefined]);
    delete meta.provider('o')!.noPromptCacheKey;
  });
  it('unsupported direction → 400 naming it', async () => {
    // OpenAI Responses in, a Gemini member: no such direction
    if (!meta.provider('g')) { const p = await meta.upsertProvider({ name: 'P-g', type: 'gemini', baseUrl: B.url, apiKey: 'sk-g' }); p.id = 'g'; }
    await gw.upsertGroup({ id: 'gem', name: 'Gem', members: [{ providerId: 'g' }] });
    const r = await fetch(`${base}/gem/v1/responses`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'gemini-2.5-pro', input: 'x' }) });
    expect(r.status).toBe(400);
    expect((await r.json()).error.message).toContain('P-g');
  });
  it('count_tokens without an Anthropic member is estimated; /v1/models lists the group', async () => {
    const r = await call('/mixed/v1/messages/count_tokens', msg);
    expect(JSON.parse(r.text).input_tokens).toBeGreaterThan(0);
    const m = await fetch(`${base}/mixed/v1/models`, { headers: { authorization: `Bearer ${key}` } });
    expect((await m.json()).data.map((x: any) => x.id)).toContain('gpt-4.1');
  });
});

describe('session wiring', () => {
  it('providerEnv maps a gateway profile to each agent\'s own variables', async () => {
    const { providerEnv } = await import('../providers/service.js');
    const p: Provider = { id: 'gw', name: 'GW', type: 'gateway', gatewayGroupId: 'main', baseUrl: `${base}/main`, apiKey: key, createdAt: 0 };
    expect(providerEnv(p)).toMatchObject({ ANTHROPIC_BASE_URL: `${base}/main`, ANTHROPIC_AUTH_TOKEN: key, CLAUDE_WEB_PLAIN_UA: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' });
    expect(providerEnv(p, 'codex')).toEqual({ OPENAI_BASE_URL: `${base}/main/v1`, OPENAI_API_KEY: key, CW_GATEWAY_KEY: key });
    expect(providerEnv(p, 'acp')).toMatchObject({ GOOGLE_GEMINI_BASE_URL: `${base}/main`, GEMINI_API_KEY: key, OPENAI_BASE_URL: `${base}/main/v1` });
  });
  it('translated stream end to end: openai in → anthropic member', async () => {
    await gw.upsertGroup({ id: 'main', members: [{ providerId: 'a' }] });
    A.handler.fn = anthropicSse();
    const r = await fetch(`${base}/main/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'claude-x', stream: true, messages: [{ role: 'user', content: 'hi' }] }) });
    const text = await r.text();
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    expect(text).toContain('"content":"streamed"');
    expect(text.trim().endsWith('data: [DONE]')).toBe(true);
    expect(JSON.parse(A.hits[0].body)).toMatchObject({ model: 'claude-x', stream: true, max_tokens: 8192 });
    expect(ledger[0]).toMatchObject({ ok: true, input: 7, output: 4, gateway: { inbound: 'openai', outbound: 'anthropic', stream: true } });
    await gw.upsertGroup({ id: 'main', members: [{ providerId: 'a' }, { providerId: 'b' }] });
  });
});

describe('prompt caching on translated requests', () => {
  const chatReq = { model: 'claude-x', prompt_cache_key: 'codex-thread-1', messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'ls', parameters: { type: 'object' } } }] };
  const ccCount = (body: string) => body.match(/"cache_control"/g)?.length ?? 0;
  it('→ Anthropic member: 3 cache_control breakpoints + metadata.user_id = the client\'s cache key; group 1h option', async () => {
    await gw.upsertGroup({ id: 'main', members: [{ providerId: 'a' }] });
    const r = await fetch(`${base}/main/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(chatReq) });
    expect(r.status).toBe(200);
    const up = JSON.parse(A.hits[0].body);
    expect(ccCount(A.hits[0].body)).toBe(3);
    expect(up.metadata).toEqual({ user_id: 'codex-thread-1' });
    expect(up.system[0].cache_control).toEqual({ type: 'ephemeral' });
    await gw.upsertGroup({ id: 'main', cache1h: true });
    expect(gw.group('main')!.cache1h).toBe(true);
    await fetch(`${base}/main/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', session_id: 'from-header' }, body: JSON.stringify({ ...chatReq, prompt_cache_key: undefined }) });
    const up2 = JSON.parse(A.hits[1].body);
    expect(up2.system[0].cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    expect(up2.metadata).toEqual({ user_id: 'from-header' });
    await gw.upsertGroup({ id: 'main', cache1h: false, members: [{ providerId: 'a' }, { providerId: 'b' }] });
    expect(gw.group('main')!.cache1h).toBeUndefined();
  });
  it('→ OpenAI member: prompt_cache_key + affinity headers from the Claude Code session; a 400 about the key → retried without it and remembered', async () => {
    let rejectKey = true;
    O.handler.fn = (_q, res, body) => {
      if (rejectKey && JSON.parse(body).prompt_cache_key) { res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"Unrecognized request argument supplied: prompt_cache_key"}}'); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'c', object: 'chat.completion', model: 'gpt-4.1', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: 80 } }));
    };
    rejectKey = false;
    const ok = await call('/mixed/v1/messages', msg, { 'x-claude-code-session-id': 'sess-42' });
    expect(ok.status).toBe(200);
    expect(JSON.parse(O.hits[0].body).prompt_cache_key).toBe('sess-42');
    expect(O.hits[0].headers).toMatchObject({ session_id: 'sess-42', 'x-session-affinity': 'sess-42' });
    expect(O.hits[0].headers['x-client-request-id']).toBeUndefined();
    expect(ledger[0]).toMatchObject({ input: 20, cacheRead: 80, sessionId: 'sess-42' });
    rejectKey = true;
    O.hits.length = 0;
    const r = await call('/mixed/v1/messages', msg, { 'x-claude-code-session-id': 'sess-42' });
    expect(r.status).toBe(200);
    expect(O.hits).toHaveLength(2);
    expect(JSON.parse(O.hits[1].body).prompt_cache_key).toBeUndefined();
    expect(meta.provider('o')!.noPromptCacheKey).toBe(true);
    O.hits.length = 0;
    await call('/mixed/v1/messages', msg, { 'x-claude-code-session-id': 'sess-42' });
    expect(O.hits).toHaveLength(1); // not sent (and not retried) any more
    expect(JSON.parse(O.hits[0].body).prompt_cache_key).toBeUndefined();
    delete meta.provider('o')!.noPromptCacheKey;
  });
  it('→ OpenAI member: a forced tool call (自动判断) refused in thinking mode goes again with thinking off', async () => {
    O.handler.fn = (_q, res, body) => {
      const j = JSON.parse(body);
      if (j.tool_choice && typeof j.tool_choice === 'object' && j.thinking?.type !== 'disabled') { res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"Thinking mode does not support this tool_choice"}}'); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'c', object: 'chat.completion', model: 'gpt-4.1', choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'classify_result', arguments: '{"shouldBlock":false}' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
    };
    const classify = { ...msg, tools: [{ name: 'classify_result', description: 'classify', input_schema: { type: 'object', properties: { shouldBlock: { type: 'boolean' } } } }], tool_choice: { type: 'tool', name: 'classify_result' } };
    const r = await call('/mixed/v1/messages', classify);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text).content[0]).toMatchObject({ type: 'tool_use', name: 'classify_result', input: { shouldBlock: false } });
    expect(O.hits).toHaveLength(2);
    expect(JSON.parse(O.hits[0].body).thinking).toBeUndefined();
    expect(JSON.parse(O.hits[1].body)).toMatchObject({ thinking: { type: 'disabled' }, tool_choice: { type: 'function', function: { name: 'classify_result' } } });
    // a request that does not force a tool is never retried or changed
    O.hits.length = 0;
    O.handler.fn = (_q, res) => res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"Thinking mode does not support this tool_choice"}}');
    const plain = await call('/mixed/v1/messages', msg);
    expect(plain.status).toBe(400);
    expect(O.hits.every((h) => JSON.parse(h.body).thinking === undefined)).toBe(true);
  });
  it('a 400 that does not name prompt_cache_key: this request is retried without it, but nothing is remembered', async () => {
    O.handler.fn = (_q, res, body) => {
      if (JSON.parse(body).prompt_cache_key) { res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"transient validation hiccup"}}'); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'c', object: 'chat.completion', model: 'gpt-4.1', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    };
    const r = await call('/mixed/v1/messages', msg, { 'x-claude-code-session-id': 'sess-44' });
    expect(r.status).toBe(200);
    expect(O.hits).toHaveLength(2);
    expect(meta.provider('o')!.noPromptCacheKey).toBeUndefined();
  });
  it('a 400 that is not about the key is still returned as is after the one retry', async () => {
    O.handler.fn = (_q, res) => res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"context too long"}}');
    const r = await call('/mixed/v1/messages', msg, { 'x-claude-code-session-id': 'sess-43' });
    expect(r.status).toBe(400);
    expect(JSON.parse(r.text).error.message).toBe('context too long');
    expect(meta.provider('o')!.noPromptCacheKey).toBeUndefined();
  });
});

// ---- review regressions ----
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Raw http client that hangs up after `cutMs` from the first response byte (or from sending, when no response comes). */
function hangUp(p: string, body: unknown, cutMs: number, headers: Record<string, string> = {}) {
  const r = http.request(`${base}${p}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers } }, (res) => { res.once('data', () => setTimeout(() => r.destroy(), cutMs)); });
  r.on('error', () => { /* we hung up */ });
  r.end(JSON.stringify(body));
  return r;
}
const slowSse: Handler = (_q, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (o: any) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
  res.write(ev({ type: 'message_start', message: { id: 'm', model: 'up', usage: { input_tokens: 1 } } }));
  res.write(ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
  let i = 0;
  const t = setInterval(() => { if (res.destroyed) return clearInterval(t); res.write(ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `tok${i++}` } })); }, 30);
  res.on('close', () => clearInterval(t));
};

describe('review regressions', () => {
  beforeEach(async () => { await gw.upsertGroup({ id: 'main', members: [{ providerId: 'a' }, { providerId: 'b' }] }); });

  it('translated stream: a client hanging up ends the request (ledger 499, not ok) instead of hanging', async () => {
    await gw.upsertGroup({ id: 'main', members: [{ providerId: 'a' }] });
    A.handler.fn = slowSse;
    hangUp('/main/v1/chat/completions', { model: 'x', stream: true, messages: [{ role: 'user', content: 'hi' }] }, 100);
    for (let i = 0; i < 40 && !ledger.length; i++) await sleep(50);
    expect(ledger[0]).toMatchObject({ ok: false, gateway: { upstreamStatus: 499 } });
    expect(gw.status().states.main[0].health).toBe('ok');
  });
  it('passthrough stream: same', async () => {
    A.handler.fn = slowSse;
    hangUp('/main/v1/messages', { ...msg, stream: true }, 100, { 'x-api-key': key });
    for (let i = 0; i < 40 && !ledger.length; i++) await sleep(50);
    expect(ledger[0]).toMatchObject({ ok: false, gateway: { upstreamStatus: 499 } });
  });
  it('translated non-stream: a client hanging up mid-answer does not cool the member', async () => {
    await gw.upsertGroup({ id: 'main', members: [{ providerId: 'a' }] });
    A.handler.fn = (_q, res) => {
      const full = JSON.stringify({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write(full.slice(0, 10));
      setTimeout(() => { if (!res.destroyed) res.end(full.slice(10)); }, 400);
    };
    const r = http.request(`${base}/main/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' } });
    r.on('error', () => {});
    r.end(JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }] }));
    setTimeout(() => r.destroy(), 150);
    await sleep(700);
    const st = gw.status().states.main[0];
    expect(st.health).not.toBe('cooling');
    expect(ledger[0]).toMatchObject({ ok: false, gateway: { upstreamStatus: 499 } });
  });
  it('non-streaming requests are not held to the streaming first-byte timeout', async () => {
    A.handler.fn = (q, res, body) => setTimeout(() => anthropicOk('slow but fine')(q, res, body), 800); // > firstByteMs (400)
    const r = await call('/main/v1/messages', msg);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text).content[0].text).toBe('slow but fine');
    expect(B.hits).toHaveLength(0);
  });
  it('a stale x-api-key next to a good Bearer is accepted; a foreign token gets a hint', async () => {
    expect((await call('/main/v1/messages', msg, { 'x-api-key': 'stale', authorization: `Bearer ${key}` })).status).toBe(200);
    const bad = await call('/main/v1/messages', msg, { 'x-api-key': '', authorization: 'Bearer sk-ant-oat01-xyz' });
    expect(bad.status).toBe(401);
    expect(JSON.parse(bad.text).error.message).toContain('登录方式');
  });
  it('an error passed back as is keeps retry-after / request-id / rate-limit headers', async () => {
    A.handler.fn = (_q, res) => res.writeHead(400, { 'content-type': 'application/json', 'request-id': 'req_9', 'anthropic-ratelimit-tokens-remaining': '5' }).end('{"type":"error","error":{"type":"invalid_request_error","message":"bad"}}');
    const r = await call('/main/v1/messages', msg);
    expect(r.status).toBe(400);
    expect(r.headers.get('request-id')).toBe('req_9');
    expect(r.headers.get('anthropic-ratelimit-tokens-remaining')).toBe('5');
    B.handler.fn = (_q, res) => res.writeHead(429, { 'retry-after': '77' }).end('{}');
    A.handler.fn = B.handler.fn;
    const all = await call('/main/v1/messages', msg);
    expect(all.status).toBe(429);
    expect(all.headers.get('retry-after')).toBe('77');
  });
  it('count_tokens failures leave member state alone (and fall back to an estimate)', async () => {
    A.handler.fn = (_q, res) => res.writeHead(401).end('{"error":{"message":"nope"}}');
    B.handler.fn = (_q, res) => res.writeHead(529).end('{}');
    const r = await call('/main/v1/messages/count_tokens', msg);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text).input_tokens).toBeGreaterThan(0);
    expect(gw.status().states.main.map((s) => s.health)).toEqual(['unknown', 'unknown']);
    expect(ledger).toHaveLength(0);
  });
  it('a group behind an official-client-only relay makes gateway profiles default to the official binary', async () => {
    expect(gw.endpoint('main')?.runtime).toBeUndefined();
    meta.provider('a')!.runtime = 'claude';
    expect(gw.endpoint('main')?.runtime).toBe('claude');
    delete meta.provider('a')!.runtime;
  });
});

describe('subagent split (/gateway/~s/…): the subagents on the picked model, the rest passed on as the engine sent it', () => {
  const OAUTH = 'sk-ant-oat01-ENGINELOGIN';
  const post = (url: string, body: string, headers: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  const anth = { 'anthropic-version': '2023-06-01', 'user-agent': 'claude-cli/2.1.300 (external, cli)' };

  it('an Anthropic-format provider main: its requests go on byte for byte with the engine’s own key; the alias goes to the picked provider with that one’s key', async () => {
    const ep = gw.splitEndpoint({ base: A.url }, { kind: 'provider', providerId: 'o' }, 'deepseek-chat')!;
    expect(ep).toMatch(/\/gateway\/~s\/[0-9a-f]{32}\/k\/cwx-[0-9a-f]{64}$/);
    expect(gw.splitEndpoint({ base: A.url }, { kind: 'provider', providerId: 'o' }, 'deepseek-chat')).toBe(ep);
    O.handler.fn = (_q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'c1', object: 'chat.completion', model: 'deepseek-chat', choices: [{ index: 0, message: { role: 'assistant', content: 'from O' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 1 } }));
    const raw = '{"model":"claude-sonnet-4-5",  "max_tokens":8,"messages":[{"role":"user","content":"hi"}]}';
    const r1 = await post(`${ep}/v1/messages?beta=true`, raw, { ...anth, authorization: 'Bearer sk-a' });
    expect(r1.status).toBe(200);
    expect(JSON.parse(await r1.text()).content[0].text).toBe('from A');
    expect(A.hits[0]).toMatchObject({ body: raw, url: '/v1/messages?beta=true' });
    expect(A.hits[0].headers.authorization).toBe('Bearer sk-a');
    expect(A.hits[0].headers['user-agent']).toBe('claude-cli/2.1.300 (external, cli)');
    const r2 = await post(`${ep}/v1/messages`, JSON.stringify({ ...msg, model: 'cw-sub/deepseek-chat' }), { ...anth, authorization: 'Bearer sk-a' });
    expect(r2.status).toBe(200);
    const j2 = JSON.parse(await r2.text());
    expect(j2.content[0].text).toBe('from O');
    expect(j2.model).toBe('deepseek-chat');
    expect(O.hits[0].url).toBe('/v1/chat/completions');
    expect(JSON.parse(O.hits[0].body).model).toBe('deepseek-chat');
    expect(O.hits[0].headers.authorization).toBe('Bearer sk-o');
    expect(A.hits).toHaveLength(1);
    // a 429 from the main provider comes back as it came; the next request still goes there
    A.handler.fn = (_q, res) => res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '30' }).end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }));
    const r3 = await post(`${ep}/v1/messages`, raw, anth);
    expect(r3.status).toBe(429);
    expect(r3.headers.get('retry-after')).toBe('30');
    A.handler.fn = anthropicOk('again');
    expect((await post(`${ep}/v1/messages`, raw, anth)).status).toBe(200);
    // another key, an unknown split, the LAN listener
    expect((await post(`${ep.replace(/cwx-[0-9a-f]+$/, 'cwx-nope')}/v1/messages`, raw, anth)).status).toBe(401);
    expect((await post(`${base}/~s/${'0'.repeat(32)}/k/cwx-x/v1/messages`, raw, anth)).status).toBe(404);
    expect((await post(`${ep.replace(base, remoteBase)}/v1/messages`, raw, anth)).status).toBe(404);
  });

  it('both providers serve a model of the same name: the main conversation still goes to its own; thinking.display is taken off for another maker', async () => {
    const ep = gw.splitEndpoint({ base: A.url }, { kind: 'provider', providerId: 'b' }, 'claude-opus-5-5')!;
    const at = (model: string) => post(`${ep}/v1/messages`, JSON.stringify({ ...msg, model }), anth);
    expect(JSON.parse(await (await at('claude-opus-5-5')).text()).content[0].text).toBe('from A');
    expect(JSON.parse(await (await at('cw-sub/claude-opus-5-5')).text()).content[0].text).toBe('from B');
    expect(JSON.parse(B.hits[0].body).model).toBe('claude-opus-5-5');
    const ds = gw.splitEndpoint({ base: A.url }, { kind: 'provider', providerId: 'b' }, 'deepseek-chat')!;
    await post(`${ds}/v1/messages`, JSON.stringify({ ...msg, model: 'cw-sub/deepseek-chat', thinking: { type: 'adaptive', display: 'summarized' } }), anth);
    expect(JSON.parse(B.hits[1].body)).toMatchObject({ model: 'deepseek-chat', thinking: { type: 'adaptive' } });
    expect(JSON.parse(B.hits[1].body).thinking.display).toBeUndefined();
  });

  it('a gateway group as the subagent target: the alias goes through the group (its members, failover); main requests pass on', async () => {
    await gw.upsertGroup({ id: 'pool', name: 'Pool', strategy: 'failover', members: [{ providerId: 'a' }, { providerId: 'b' }] });
    const ep = gw.splitEndpoint({ base: B.url }, { kind: 'gateway', groupId: 'pool' }, 'deepseek-chat')!;
    expect(JSON.parse(await (await post(`${ep}/v1/messages`, JSON.stringify({ ...msg, model: 'claude-sonnet-4-5' }), anth)).text()).content[0].text).toBe('from B');
    const r = await post(`${ep}/v1/messages`, JSON.stringify({ ...msg, model: 'cw-sub/deepseek-chat' }), anth);
    expect(JSON.parse(await r.text()).content[0].text).toBe('from A');
    expect(JSON.parse(A.hits[0].body).model).toBe('deepseek-chat');
    // the first member down: the group fails over to the next one
    A.handler.fn = (_q, res) => res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'down' } }));
    const r2 = await post(`${ep}/v1/messages`, JSON.stringify({ ...msg, model: 'cw-sub/deepseek-chat' }), anth);
    expect(JSON.parse(await r2.text()).content[0].text).toBe('from B');
    expect(JSON.parse(B.hits.at(-1)!.body).model).toBe('deepseek-chat');
    // a group that is gone
    const gone = gw.splitEndpoint({ base: B.url }, { kind: 'gateway', groupId: 'nope' }, 'deepseek-chat')!;
    expect((await post(`${gone}/v1/messages`, JSON.stringify({ ...msg, model: 'cw-sub/deepseek-chat' }), anth)).status).toBe(404);
  });

  it('an account main: its requests go to Anthropic with the engine’s login; a provider subagent never sees that login', async () => {
    gw.anthropicBase = B.url;
    try {
      const ep = gw.splitEndpoint({ base: B.url }, { kind: 'provider', providerId: 'a' }, 'claude-haiku-4-5')!;
      const login = { ...anth, authorization: `Bearer ${OAUTH}`, 'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20' };
      expect(JSON.parse(await (await post(`${ep}/v1/messages?beta=true`, JSON.stringify(msg), login)).text()).content[0].text).toBe('from B');
      expect(B.hits[0].headers.authorization).toBe(`Bearer ${OAUTH}`);
      expect(JSON.parse(await (await post(`${ep}/v1/messages?beta=true`, JSON.stringify({ ...msg, model: 'cw-sub/claude-haiku-4-5' }), login)).text()).content[0].text).toBe('from A');
      expect(A.hits[0].headers.authorization).toBe('Bearer sk-a');
      expect(JSON.stringify(A.hits[0].rawHeaders)).not.toContain(OAUTH);
      expect(String(A.hits[0].headers['anthropic-beta'] ?? '')).not.toContain('oauth');
    } finally { gw.anthropicBase = undefined; }
  });

  it('another account as the subagent target: its own token, to Anthropic; the main provider keeps its key', async () => {
    gw.anthropicBase = B.url;
    try {
      const ep = gw.splitEndpoint({ base: A.url }, { kind: 'account', token: 'sk-ant-oat01-OTHER' }, 'claude-opus-5-5')!;
      await post(`${ep}/v1/messages`, JSON.stringify({ ...msg, model: 'cw-sub/claude-opus-5-5' }), { ...anth, authorization: 'Bearer sk-a', 'anthropic-beta': 'claude-code-20250219' });
      expect(B.hits[0].headers.authorization).toBe('Bearer sk-ant-oat01-OTHER');
      expect(B.hits[0].headers['x-api-key']).toBeUndefined();
      expect(String(B.hits[0].headers['anthropic-beta'])).toContain('oauth-2025-04-20');
      expect(JSON.parse(B.hits[0].body).model).toBe('claude-opus-5-5');
      expect(A.hits).toHaveLength(0);
    } finally { gw.anthropicBase = undefined; }
  });

  it('this machine’s login as the subagent target under a provider: the engine keeps the login, main requests get the provider key instead', async () => {
    gw.anthropicBase = B.url;
    try {
      const ep = gw.splitEndpoint({ base: A.url, rekey: 'sk-a' }, { kind: 'account' }, 'claude-opus-5-5')!;
      const login = { ...anth, authorization: `Bearer ${OAUTH}`, 'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14' };
      await post(`${ep}/v1/messages`, JSON.stringify(msg), login);
      expect(A.hits[0].headers.authorization).toBe('Bearer sk-a');
      expect(A.hits[0].headers['anthropic-beta']).toBe('claude-code-20250219,interleaved-thinking-2025-05-14');
      expect(JSON.stringify(A.hits[0].rawHeaders)).not.toContain(OAUTH);
      await post(`${ep}/v1/messages`, JSON.stringify({ ...msg, model: 'cw-sub/claude-opus-5-5' }), login);
      expect(B.hits[0].headers.authorization).toBe(`Bearer ${OAUTH}`);
      expect(String(B.hits[0].headers['anthropic-beta'])).toContain('oauth-2025-04-20');
      expect(JSON.parse(B.hits[0].body).model).toBe('claude-opus-5-5');
    } finally { gw.anthropicBase = undefined; }
  });

  it('an account main through the user’s own relay (its base URL has a path): main requests go there with the relay key the engine sent; the subagents’ provider never sees it', async () => {
    const ep = gw.splitEndpoint({ base: `${A.url}/relay/api/` }, { kind: 'provider', providerId: 'o' }, 'deepseek-v4.1')!;
    O.handler.fn = (_q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'c1', object: 'chat.completion', model: 'deepseek-v4.1', choices: [{ index: 0, message: { role: 'assistant', content: 'from O' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 1 } }));
    const raw = '{"model":"claude-opus-5-5", "max_tokens":8,"messages":[{"role":"user","content":"hi"}]}';
    for (const cred of [{ authorization: 'Bearer user-relay-token' }, { 'x-api-key': 'user-relay-token' }]) {
      A.hits.length = 0;
      O.hits.length = 0;
      const r1 = await post(`${ep}/v1/messages?beta=true`, raw, { ...anth, ...cred });
      expect(JSON.parse(await r1.text()).content[0].text).toBe('from A');
      expect(A.hits[0]).toMatchObject({ body: raw, url: '/relay/api/v1/messages?beta=true' });
      const [name, value] = Object.entries(cred)[0];
      expect(A.hits[0].headers[name]).toBe(value);
      const r2 = await post(`${ep}/v1/messages?beta=true`, JSON.stringify({ ...msg, model: 'cw-sub/deepseek-v4.1' }), { ...anth, ...cred });
      expect(JSON.parse(await r2.text()).content[0].text).toBe('from O');
      expect(JSON.parse(O.hits[0].body).model).toBe('deepseek-v4.1');
      expect(O.hits[0].headers.authorization).toBe('Bearer sk-o');
      expect(JSON.stringify(O.hits[0].rawHeaders)).not.toContain('user-relay-token');
      expect(A.hits).toHaveLength(1);
    }
  });

  it('an OpenAI-format main (the cache shim’s base): chat completions pass through; the hex alias goes to an Anthropic provider, translated', async () => {
    const ep = gw.splitEndpoint({ base: `${O.url}/v1` }, { kind: 'provider', providerId: 'a' }, 'claude-haiku-4-5')!;
    O.handler.fn = (_q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'c1', object: 'chat.completion', model: 'gpt-x', choices: [{ index: 0, message: { role: 'assistant', content: 'from O' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 1 } }));
    const chat = (model: string) => post(`${ep}/chat/completions`, JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }), { authorization: 'Bearer shim-key' });
    const r1 = await chat('gpt-x');
    expect(JSON.parse(await r1.text()).choices[0].message.content).toBe('from O');
    expect(O.hits[0].url).toBe('/v1/chat/completions');
    expect(O.hits[0].headers.authorization).toBe('Bearer shim-key');
    const { subAlias } = await import('../models/subagent.js');
    const r2 = await chat(subAlias('claude-haiku-4-5', 'other'));
    expect(r2.status).toBe(200);
    expect(JSON.parse(await r2.text()).choices[0].message.content).toBe('from A');
    expect(A.hits[0].url).toBe('/v1/messages');
    expect(A.hits[0].headers.authorization).toBe('Bearer sk-a');
    expect(JSON.parse(A.hits[0].body).model).toBe('claude-haiku-4-5');
    expect(O.hits).toHaveLength(1);
  });

  it('a Gemini main: the model is in the path; main requests pass through, the alias goes to the picked provider', async () => {
    const ep = gw.splitEndpoint({ base: `${B.url}/v1beta` }, { kind: 'provider', providerId: 'o' }, 'deepseek-chat')!;
    B.handler.fn = (_q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'from G' }] }, finishReason: 'STOP' }] }));
    O.handler.fn = (_q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'c1', object: 'chat.completion', model: 'deepseek-chat', choices: [{ index: 0, message: { role: 'assistant', content: 'from O' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 1 } }));
    const body = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] });
    const r1 = await post(`${ep}/models/gemini-2.5-pro:generateContent`, body, { 'x-goog-api-key': 'g-key' });
    expect(JSON.parse(await r1.text()).candidates[0].content.parts[0].text).toBe('from G');
    expect(B.hits[0].url).toBe('/v1beta/models/gemini-2.5-pro:generateContent');
    expect(B.hits[0].headers['x-goog-api-key']).toBe('g-key');
    const { subAlias } = await import('../models/subagent.js');
    const r2 = await post(`${ep}/models/${subAlias('deepseek-chat', 'other')}:generateContent`, body, { 'x-goog-api-key': 'g-key' });
    expect(r2.status).toBe(200);
    expect(JSON.parse(await r2.text()).candidates[0].content.parts[0].text).toBe('from O');
    expect(JSON.parse(O.hits[0].body).model).toBe('deepseek-chat');
    expect(O.hits[0].headers.authorization).toBe('Bearer sk-o');
    expect(JSON.stringify(O.hits[0].rawHeaders)).not.toContain('g-key');
    expect(B.hits).toHaveLength(1);
  });

  it('works with the gateway switched off (it is not a gateway group)', async () => {
    await gw.setEnabled(false);
    try {
      const ep = gw.splitEndpoint({ base: A.url }, { kind: 'provider', providerId: 'b' }, 'claude-haiku-4-5')!;
      const r = await post(`${ep}/v1/messages`, JSON.stringify({ ...msg, model: 'cw-sub/claude-haiku-4-5' }), anth);
      expect(r.status).toBe(200);
      expect(JSON.parse(await r.text()).content[0].text).toBe('from B');
    } finally {
      await gw.setEnabled(true);
    }
  });
});

describe('account members', () => {
  it('routes an account member through translation with oauth headers and the Claude Code prefix', async () => {
    const seen: any[] = [];
    const up = await fake();
    up.handler.fn = (q, res, body) => {
      seen.push({ headers: q.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5',
        content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
      }));
    };
    const g2 = new GatewayService({
      meta, member: () => null,
      resolveMember: async () => [{ id: 'acct_1', name: 'Account', type: 'anthropic', baseUrl: up.url, apiKey: 'at-1', createdAt: 0, auth: 'oauth', forceTranslate: true }],
      firstByteMs: 400, nonStreamMs: 3000,
    });
    const s = http.createServer((q, r) => { if (!g2.handle(q, r, new URL(q.url ?? '/', 'http://x'))) r.writeHead(418).end(); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    g2.port = (s.address() as any).port;
    await g2.setEnabled(true);
    await g2.upsertGroup({ id: 'acct', name: 'Acct', strategy: 'failover', members: [{ accountId: 'acct_1' }] });
    try {
      const r = await call('/gateway/acct/v1/messages', { model: 'claude-sonnet-4-6', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] }, { 'x-api-key': g2.revealKey() }, `http://127.0.0.1:${g2.port}`);
      expect(r.status).toBe(200);
      expect(seen[0].headers.authorization).toBe('Bearer at-1');
      expect(seen[0].headers['x-api-key']).toBeUndefined();
      expect(seen[0].headers['anthropic-beta']).toContain('oauth-2025-04-20');
      expect(JSON.parse(seen[0].body).system[0].text).toContain('You are Claude Code');
      // the member state is keyed by the account, not by an empty provider id
      expect(g2.status().states.acct[0]).toMatchObject({ key: 'a:acct_1', providerId: 'acct_1', health: 'ok' });
    } finally {
      s.closeAllConnections();
      s.close();
      await up.close();
    }
  });
});

describe('provider login members', () => {
  it('routes a Codex account to its /responses path with the Responses protocol and vendor headers', async () => {
    const up = await fake();
    const seen: Hit[] = [];
    up.handler.fn = (q, res, body) => {
      seen.push({ rawHeaders: q.rawHeaders, headers: q.headers, body, url: q.url ?? '' });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'resp_1', object: 'response', status: 'completed', model: 'gpt-5.1-codex',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'codex-ok' }] }],
        usage: { input_tokens: 2, output_tokens: 1 },
      }));
    };
    const g2 = new GatewayService({
      meta, member: () => null,
      resolveMember: async () => [{
        id: 'acct_codex', name: 'Codex', type: 'openai', protocol: 'responses', baseUrl: up.url,
        apiKey: 'codex-token', createdAt: 0, chatPath: '/responses', headers: { originator: 'codex_cli_rs' }, account: true,
      }],
      firstByteMs: 400, nonStreamMs: 3000,
    });
    const s = http.createServer((q, r) => { if (!g2.handle(q, r, new URL(q.url ?? '/', 'http://x'))) r.writeHead(418).end(); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    g2.port = (s.address() as any).port;
    await g2.setEnabled(true);
    await g2.upsertGroup({ id: 'acct', name: 'Acct', strategy: 'failover', members: [{ accountId: 'acct_codex' }] });
    try {
      const r = await call('/gateway/acct/v1/chat/completions', {
        model: 'gpt-5.1-codex', messages: [{ role: 'user', content: 'hi' }], max_tokens: 8,
      }, { 'x-api-key': g2.revealKey() }, `http://127.0.0.1:${g2.port}`);
      expect(r.status).toBe(200);
      expect(JSON.parse(r.text).choices[0].message.content).toBe('codex-ok');
      expect(seen[0].url).toBe('/responses');
      expect(seen[0].headers.authorization).toBe('Bearer codex-token');
      expect(seen[0].headers.originator).toBe('codex_cli_rs');
      const body = JSON.parse(seen[0].body);
      expect(body).toMatchObject({ model: 'gpt-5.1-codex', max_output_tokens: 8, store: false });
      expect(body.input).toHaveLength(1);
      expect(body.messages).toBeUndefined(); // it must not be a chat-completions body
    } finally {
      s.closeAllConnections();
      s.close();
      await up.close();
    }
  });

  it('routes a Copilot account to /chat/completions and keeps its vendor headers', async () => {
    const up = await fake();
    const seen: Hit[] = [];
    up.handler.fn = (q, res, body) => {
      seen.push({ rawHeaders: q.rawHeaders, headers: q.headers, body, url: q.url ?? '' });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'chatcmpl-1', object: 'chat.completion', model: 'gpt-4o',
        choices: [{ index: 0, message: { role: 'assistant', content: 'copilot-ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
    };
    const g2 = new GatewayService({
      meta, member: () => null,
      resolveMember: async () => [{
        id: 'acct_cop', name: 'Copilot', type: 'openai', protocol: 'openai', baseUrl: up.url,
        apiKey: 'cop-token', createdAt: 0, chatPath: '/chat/completions', headers: { 'editor-version': 'Neovim/0.6.1' }, account: true,
      }],
      firstByteMs: 400, nonStreamMs: 3000,
    });
    const s = http.createServer((q, r) => { if (!g2.handle(q, r, new URL(q.url ?? '/', 'http://x'))) r.writeHead(418).end(); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    g2.port = (s.address() as any).port;
    await g2.setEnabled(true);
    await g2.upsertGroup({ id: 'acct', name: 'Acct', strategy: 'failover', members: [{ accountId: 'acct_cop' }] });
    try {
      const r = await call('/gateway/acct/v1/chat/completions', {
        model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }], max_tokens: 8,
      }, { 'x-api-key': g2.revealKey() }, `http://127.0.0.1:${g2.port}`);
      expect(r.status).toBe(200);
      expect(seen[0].url).toBe('/chat/completions');
      expect(seen[0].headers.authorization).toBe('Bearer cop-token');
      expect(seen[0].headers['editor-version']).toBe('Neovim/0.6.1');
    } finally {
      s.closeAllConnections();
      s.close();
      await up.close();
    }
  });
});

describe('root routes and key groups', () => {
  it('serves /v1 directly and resolves group/model', async () => {
    A.handler.fn = anthropicOk('root');
    const root = await call('/v1/messages', { model: 'main/claude-haiku-4-5', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] }, {}, `http://127.0.0.1:${gw.port}`);
    expect(root.status).toBe(200);
    expect(JSON.parse(root.text).content[0].text).toBe('root');
    // two route groups and no prefix: the client must say which
    const ambiguous = await call('/v1/messages', { model: 'claude-haiku-4-5', max_tokens: 8, messages: [] }, {}, `http://127.0.0.1:${gw.port}`);
    expect(ambiguous.status).toBe(400);
  });

  it('enforces a key group allowlist on explicit group paths', async () => {
    A.handler.fn = anthropicOk('root');
    const kg = await gw.keys.upsertGroup({ id: 'restricted', name: 'R', routeGroupIds: ['mixed'] });
    const { plaintext } = await gw.keys.create(kg.id, 'restricted');
    const denied = await call('/main/v1/messages', { model: 'x', max_tokens: 1, messages: [] }, { 'x-api-key': plaintext }, `http://127.0.0.1:${gw.port}`);
    expect(denied.status).toBe(403);
  });

  it('rate-limits a key', async () => {
    const kg = await gw.keys.upsertGroup({ id: 'slow', name: 'Slow', routeGroupIds: ['main'], rateLimit: { rpm: 1 } });
    const { plaintext } = await gw.keys.create(kg.id, 'slow');
    A.handler.fn = anthropicOk('x');
    const one = await call('/main/v1/messages', { model: 'm', max_tokens: 1, messages: [] }, { 'x-api-key': plaintext }, `http://127.0.0.1:${gw.port}`);
    expect(one.status).toBe(200);
    const two = await call('/main/v1/messages', { model: 'm', max_tokens: 1, messages: [] }, { 'x-api-key': plaintext }, `http://127.0.0.1:${gw.port}`);
    expect(two.status).toBe(429);
    expect(two.headers.get('retry-after')).toBeTruthy();
  });

  it('rejects a model outside the key group allowlist', async () => {
    const kg = await gw.keys.upsertGroup({ id: 'only-sonnet', name: 'S', routeGroupIds: ['main'], modelAllowlist: ['claude-sonnet-*'] });
    const { plaintext } = await gw.keys.create(kg.id, 'sonnet');
    A.handler.fn = anthropicOk('x');
    const denied = await call('/main/v1/messages', { model: 'claude-opus-4-7', max_tokens: 1, messages: [] }, { 'x-api-key': plaintext }, `http://127.0.0.1:${gw.port}`);
    expect(denied.status).toBe(403);
    const ok = await call('/main/v1/messages', { model: 'claude-sonnet-4-6', max_tokens: 1, messages: [] }, { 'x-api-key': plaintext }, `http://127.0.0.1:${gw.port}`);
    expect(ok.status).toBe(200);
  });
});

describe('LAN listener', () => {
  it('exposes only the data plane and requires allowLan', async () => {
    const kg = await gw.keys.upsertGroup({ id: 'lan', name: 'LAN', routeGroupIds: ['main'], allowLan: true, ipAllowlist: ['127.0.0.0/8'] });
    const { plaintext } = await gw.keys.create(kg.id, 'lan');
    await gw.setLan({ enabled: true, bind: '127.0.0.1', port: 0 });
    const lan = `http://127.0.0.1:${gw.lanStatus().port}`;
    A.handler.fn = anthropicOk('lan');
    try {
      const ok = await call('/v1/messages', { model: 'm', max_tokens: 1, messages: [] }, { 'x-api-key': plaintext }, lan);
      expect(ok.status).toBe(200);
      const admin = await fetch(`${lan}/gateway/main/v1/messages`, { method: 'POST', headers: { 'x-api-key': plaintext }, body: '{}' });
      expect(admin.status).toBe(404);
      // the default key group does not allow LAN
      const denied = await call('/v1/messages', { model: 'm', max_tokens: 1, messages: [] }, { 'x-api-key': key }, lan);
      expect(denied.status).toBe(403);
      const health = await fetch(`${lan}/healthz`);
      expect(health.status).toBe(200);
    } finally {
      await gw.stopLan();
    }
  });

  it('confirms 0.0.0.0 and rejects a public bind address', async () => {
    await expect(gw.setLan({ bind: '0.0.0.0' })).rejects.toThrow();
    await expect(gw.setLan({ bind: '8.8.8.8' })).rejects.toThrow();
    await gw.setLan({ bind: '0.0.0.0', confirmAny: true, enabled: false });
  });
});

describe('claude-account provider members', () => {
  it('is sent as an Anthropic login, never passed through', async () => {
    const seen: any[] = [];
    const up = await fake();
    up.handler.fn = (_q, res, body) => {
      seen.push(body);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5',
        content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
      }));
    };
    const acct = await meta.upsertProvider({ name: 'Login', type: 'claude-account', apiKey: 'sk-ant-oat01-login', baseUrl: up.url });
    const g3 = new GatewayService({ meta, member: (id) => meta.provider(id) ?? null, firstByteMs: 400, nonStreamMs: 3000 });
    const s = http.createServer((q, r) => { if (!g3.handle(q, r, new URL(q.url ?? '/', 'http://x'))) r.writeHead(418).end(); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    g3.port = (s.address() as any).port;
    await g3.setEnabled(true);
    await g3.upsertGroup({ id: 'login', name: 'Login', strategy: 'failover', members: [{ providerId: acct.id }] });
    try {
      const r = await call('/gateway/login/v1/messages', { model: 'claude-sonnet-4-6', max_tokens: 4, messages: [{ role: 'user', content: 'hi' }] }, { 'x-api-key': g3.revealKey() }, `http://127.0.0.1:${g3.port}`);
      expect(r.status, r.text).toBe(200);
      expect(JSON.parse(seen[0]).system[0].text).toContain('You are Claude Code');
      expect(g3.status().states.login[0]).toMatchObject({ key: `p:${acct.id}`, health: 'ok' });
    } finally {
      s.closeAllConnections();
      s.close();
      await up.close();
    }
  });
});

describe('account members on the other inbound protocols', () => {
  const accountService = async () => {
    const up = await fake();
    up.handler.fn = (q, res, body) => {
      const j = JSON.parse(body || '{}');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'm', type: 'message', role: 'assistant', model: j.model ?? 'claude-haiku-4-5',
        content: [{ type: 'text', text: 'from account' }], stop_reason: 'end_turn', usage: { input_tokens: 2, output_tokens: 3 },
      }));
    };
    const g = new GatewayService({
      meta, member: () => null,
      resolveMember: async () => [{ id: 'acct_x', name: 'Account', type: 'anthropic', baseUrl: up.url, apiKey: 'at-x', createdAt: 0, auth: 'oauth', forceTranslate: true, account: true }],
      firstByteMs: 400, nonStreamMs: 3000,
    });
    const s = http.createServer((q, r) => { if (!g.handle(q, r, new URL(q.url ?? '/', 'http://x'))) r.writeHead(418).end(); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    g.port = (s.address() as any).port;
    await g.setEnabled(true);
    await g.upsertGroup({ id: 'acct2', name: 'Acct', strategy: 'failover', members: [{ accountId: 'acct_x' }] });
    return { g, up, s };
  };

  it('translates a Responses inbound into an account request and back', async () => {
    const { g, up, s } = await accountService();
    try {
      const r = await call('/gateway/acct2/v1/responses', { model: 'claude-sonnet-4-6', input: 'hi' }, { 'x-api-key': g.revealKey() }, `http://127.0.0.1:${g.port}`);
      expect(r.status).toBe(200);
      const j = JSON.parse(r.text);
      expect(j.object).toBe('response');
      expect(j.output?.[0]?.content?.[0]?.text).toBe('from account');
    } finally { s.closeAllConnections(); s.close(); await up.close(); }
  });

  it('translates a Gemini inbound into an account request and back', async () => {
    const { g, up, s } = await accountService();
    try {
      const r = await call('/gateway/acct2/v1beta/models/claude-sonnet-4-6:generateContent', { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }, { 'x-api-key': g.revealKey() }, `http://127.0.0.1:${g.port}`);
      expect(r.status).toBe(200);
      expect(JSON.parse(r.text).candidates?.[0]?.content?.parts?.[0]?.text).toBe('from account');
    } finally { s.closeAllConnections(); s.close(); await up.close(); }
  });

  it('estimates count_tokens locally for an account target, never as a generation', async () => {
    const { g, up, s } = await accountService();
    const before = up.hits.length;
    try {
      const r = await call('/gateway/acct2/v1/messages/count_tokens', { model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hello' }] }, { 'x-api-key': g.revealKey() }, `http://127.0.0.1:${g.port}`);
      expect(r.status).toBe(200);
      expect(JSON.parse(r.text).input_tokens).toBeGreaterThan(0);
      expect(r.headers.get('x-cw-estimated')).toBe('1');
      expect(up.hits.length).toBe(before);
    } finally { s.closeAllConnections(); s.close(); await up.close(); }
  });

  it('enforces the key group daily token budget', async () => {
    const { g, up, s } = await accountService();
    try {
      const kg = await g.keys.upsertGroup({ id: 'budget', name: 'B', routeGroupIds: ['acct2'], rateLimit: { dailyTokens: 1 } });
      const { plaintext } = await g.keys.create(kg.id, 'budget');
      const first = await call('/gateway/acct2/v1/messages', { model: 'claude-sonnet-4-6', max_tokens: 2, messages: [] }, { 'x-api-key': plaintext }, `http://127.0.0.1:${g.port}`);
      expect(first.status).toBe(200);
      const second = await call('/gateway/acct2/v1/messages', { model: 'claude-sonnet-4-6', max_tokens: 2, messages: [] }, { 'x-api-key': plaintext }, `http://127.0.0.1:${g.port}`);
      expect(second.status).toBe(429);
      expect(second.headers.get('retry-after')).toBeTruthy();
    } finally { s.closeAllConnections(); s.close(); await up.close(); }
  });

  it('filters /v1/models by the key group allowlist', async () => {
    const { g, up, s } = await accountService();
    try {
      const kg = await g.keys.upsertGroup({ id: 'one', name: 'One', routeGroupIds: ['acct2'], modelAllowlist: ['only-this'] });
      const { plaintext } = await g.keys.create(kg.id, 'one');
      const r = await fetch(`http://127.0.0.1:${g.port}/v1/models`, { headers: { 'x-api-key': plaintext } });
      expect(r.status).toBe(200);
      const j: any = await r.json();
      expect(j.data.map((x: any) => x.id)).toEqual(['only-this']);
    } finally { s.closeAllConnections(); s.close(); await up.close(); }
  });
});

describe('audit of refused requests', () => {
  it('writes a line for a 401 with no key, and never the body', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-audit-gw-'));
    const m = new MetaStore(path.join(dir, 'meta.json'));
    await m.load();
    const audit = new AuditLog(path.join(dir, 'logs'), () => ({ enabled: true, maxBytes: 1_000_000, keepFiles: 3 }));
    const g = new GatewayService({ meta: m, member: () => null, audit, firstByteMs: 400, nonStreamMs: 3000 });
    const s = http.createServer((q, r) => { if (!g.handle(q, r, new URL(q.url ?? '/', 'http://x'))) r.writeHead(418).end(); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    g.port = (s.address() as any).port;
    await g.setEnabled(true);
    await g.upsertGroup({ id: 'main', name: 'Main', strategy: 'failover', members: [] });
    try {
      const r = await fetch(`http://127.0.0.1:${g.port}/main/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'SECRET PROMPT' }] }) });
      expect(r.status).toBe(401);
      const lines = await audit.list({});
      expect(lines.some((l) => l.status === 401 && l.keyId === '')).toBe(true);
      expect(JSON.stringify(lines)).not.toContain('SECRET PROMPT');
    } finally {
      s.closeAllConnections();
      s.close();
      await g.stop();
    }
  });
});

describe('compatibility layer and reasoning signatures', () => {
  it('answers a CORS preflight before auth, echoing only a listed origin', async () => {
    const r = await fetch(`${base}/main/v1/messages`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(A.hits).toHaveLength(0);
  });

  it('the model list carries both SDKs\' fields', async () => {
    const r = await fetch(`${base}/mixed/v1/models`, { headers: { 'x-api-key': key } });
    const j = await r.json() as any;
    expect(j).toMatchObject({ object: 'list', has_more: false, first_id: 'gpt-4.1' });
    expect(j.data[0]).toMatchObject({ id: 'gpt-4.1', object: 'model', type: 'model', display_name: 'gpt-4.1' });
  });

  it('a pass-through history with another provider\'s thinking reaches Claude without it', async () => {
    const body = {
      model: 'claude-sonnet-4-5', max_tokens: 8,
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [{ type: 'thinking', thinking: 'from gemini', signature: '' }, { type: 'text', text: 'hello' }] },
        { role: 'user', content: 'again' },
      ],
    };
    const r = await call('/main/v1/messages', body);
    expect(r.status).toBe(200);
    const sent = JSON.parse(A.hits[0].body);
    expect(sent.messages[1].content).toEqual([{ type: 'text', text: 'hello' }]);
  });

  it('a history with nothing to clean passes byte for byte', async () => {
    const raw = '{"model":"claude-sonnet-4-5", "max_tokens":8,"messages":[{"role":"user","content":"thinking about it"}]}';
    await call('/main/v1/messages', raw);
    expect(A.hits[0].body).toBe(raw);
  });
});
