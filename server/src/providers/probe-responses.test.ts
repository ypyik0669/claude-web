import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MetaStore } from '../meta/store.js';
import { ProviderService } from './service.js';

// A fake OpenAI-compatible relay: models + chat always work; /v1/responses behaves per `mode`.
let srv: http.Server;
let base = '';
let mode: 'ok' | 'missing' | 'model' | 'down' | 'only' | 'broken' | 'failed' | 'chat-model' = 'ok';
let beforeReply: (() => void) | undefined;
const hits: string[] = [];
beforeAll(async () => {
  srv = http.createServer((q, s) => {
    let body = '';
    q.on('data', (c) => { body += c; });
    q.on('end', () => {
      hits.push(`${q.method} ${q.url}`);
      beforeReply?.();
      if (mode === 'chat-model' && q.url?.endsWith('/chat/completions')) return void s.writeHead(404).end('{"error":{"message":"no such model"}}');
      if (q.method === 'GET') { s.writeHead(200, { 'content-type': 'application/json' }).end('{"object":"list","data":[{"id":"gpt-5.6"},{"id":"deepseek-v4"}]}'); return; }
      if (mode === 'only' || mode === 'broken' || mode === 'failed') {
        if (q.url?.endsWith('/chat/completions')) return void s.writeHead(404).end('{"error":{"message":"Only /responses is available"}}');
        if (JSON.parse(body).stream !== true) return void s.writeHead(400).end('{"error":{"message":"stream is required"}}');
        s.writeHead(200, { 'content-type': 'text/event-stream' });
        s.write(': checking\r\n\r\ndata: {"type":"response.output_text.delta","delta":"partial"}\n\n');
        if (mode === 'broken') return void s.end('data: [DONE]\n\n');
        if (mode === 'failed') return void s.end('data: {"type":"response.failed","response":{"error":{"message":"private"}}}\n\n');
        return void s.end('event: response.completed\r\ndata: {"response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}}\r\n\r\n');
      }
      if (q.url?.endsWith('/chat/completions')) { s.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"c","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}'); return; }
      const j = JSON.parse(body || '{}');
      if (mode === 'missing') { s.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"message":"Invalid URL (POST /v1/responses)"}}'); return; }
      if (mode === 'model') { s.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"message":"no such model","code":"model_not_found"}}'); return; }
      if (mode === 'down') { s.writeHead(503, { 'content-type': 'application/json' }).end('{"error":{"message":"busy"}}'); return; }
      s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'r', object: 'response', status: 'completed', model: j.model, output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
});
afterAll(() => { srv.close(); srv.closeAllConnections?.(); });

const dirs: string[] = [];
afterEach(async () => { hits.length = 0; mode = 'ok'; for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true }); });
async function service() {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-probe-'));
  dirs.push(d);
  const meta = new MetaStore(path.join(d, 'meta.json'));
  await meta.load();
  return { meta, svc: new ProviderService(meta) };
}

describe('probe of an openai profile whose default model is gpt-*: /v1/responses too', () => {
  it('does not mark all models Responses-only on a model-specific 404', async () => {
    const { meta, svc } = await service();
    const p = await meta.upsertProvider({ name: 'relay', type: 'openai', baseUrl: base + '/v1', apiKey: 'sk-x', defaultModel: 'gpt-5.6' });
    mode = 'chat-model';
    expect(await svc.probe(p.id)).toMatchObject({ ok: true, responsesOnly: false, responses: { ok: true }, chat: { status: 404 } });
    expect(meta.provider(p.id)?.responsesOnly).toBeUndefined();
  });
  it('only a probe of the unchanged saved endpoint can rewrite the model list and protocol', async () => {
    const { meta, svc } = await service();
    const p = await meta.upsertProvider({ name: 'relay', type: 'openai', baseUrl: base + '/v1', apiKey: 'sk-x', defaultModel: 'gpt-5.6', models: ['previous'] });
    mode = 'only';
    expect(await svc.probe(p.id, { apiKey: 'new-key' })).toMatchObject({ ok: true, responsesOnly: true });
    expect(p.models).toEqual(['previous']);
    expect(p.responsesOnly).toBeUndefined();
    beforeReply = () => { p.baseUrl = base + '/changed'; };
    try {
      expect(await svc.probe(p.id)).toMatchObject({ ok: true, responsesOnly: true });
      expect(p.models).toEqual(['previous']);
      expect(p.responsesStream).toBeUndefined();
      expect(p.responsesOnly).toBeUndefined();
    } finally { beforeReply = undefined; }
  });
  it('reports the Responses check next to the chat check, and a working endpoint clears a stale noResponsesApi', async () => {
    const { meta, svc } = await service();
    const p = await meta.upsertProvider({ name: 'relay', type: 'openai', baseUrl: `${base}/v1`, apiKey: 'sk-x', defaultModel: 'gpt-5.6', noResponsesApi: true });
    const r = await svc.probe(p.id);
    expect(r.ok).toBe(true);
    expect(r.chat).toMatchObject({ ok: true });
    expect(r.responses).toMatchObject({ ok: true, model: 'gpt-5.6' });
    expect(hits).toContain('POST /v1/responses');
    expect(meta.provider(p.id)!.noResponsesApi).toBeUndefined();
  });
  it('auto-connect accepts a streaming Responses-only relay and the next test skips Chat', async () => {
    const { svc, meta } = await service();
    const p = await meta.upsertProvider({ name: 'relay', type: 'openai', baseUrl: base + '/v1', apiKey: 'sk-x', defaultModel: 'gpt-6.3-astra' });
    mode = 'only';
    expect(await svc.probe(undefined, p)).toMatchObject({ ok: true, responsesOnly: true, responsesStream: true, chat: { ok: false, status: 404 } });
    expect(await svc.probe(p.id)).toMatchObject({ ok: true, responses: { ok: true, streaming: true } });
    expect(meta.provider(p.id)).toMatchObject({ responsesOnly: true, responsesStream: true });
    hits.length = 0;
    expect((await svc.probe(p.id)).ok).toBe(true);
    expect(hits).toEqual(['GET /v1/models', 'POST /v1/responses']);
  });
  it('explicit Responses supports a custom model name and never tries Chat', async () => {
    const { svc } = await service();
    mode = 'only';
    expect(await svc.probe(undefined, { type: 'openai', baseUrl: base + '/v1', apiKey: 'local', defaultModel: 'custom', responsesOnly: true })).toMatchObject({ ok: true, responsesOnly: true });
    expect(hits).toEqual(['GET /v1/models', 'POST /v1/responses']);
  });
  it.each(['broken', 'failed'] as const)('never accepts partial SSE or leaks error text (%s)', async (failure) => {
    const { svc } = await service();
    mode = failure;
    const result = await svc.probe(undefined, { type: 'openai', baseUrl: base + '/v1', apiKey: 'local', defaultModel: 'gpt-6.3-astra' });
    expect(result).toMatchObject({ ok: false, responses: { ok: false, status: 200 } });
    expect(result.error).not.toMatch(/private|partial|404/);
  });
  it('no /v1/responses (404 Invalid URL) → reported and remembered; the profile still passes (chat works)', async () => {
    const { meta, svc } = await service();
    const p = await meta.upsertProvider({ name: 'relay', type: 'openai', baseUrl: `${base}/v1`, apiKey: 'sk-x', defaultModel: 'gpt-5.6' });
    mode = 'missing';
    const r = await svc.probe(p.id);
    expect(r.ok).toBe(true);
    expect(r.responses).toMatchObject({ ok: false, status: 404 });
    expect(meta.provider(p.id)!.noResponsesApi).toBe(true);
  });
  it('a model error or an outage on /v1/responses is reported but not remembered', async () => {
    const { meta, svc } = await service();
    const p = await meta.upsertProvider({ name: 'relay', type: 'openai', baseUrl: `${base}/v1`, apiKey: 'sk-x', defaultModel: 'gpt-5.6' });
    for (const m of ['model', 'down'] as const) {
      mode = m;
      const r = await svc.probe(p.id);
      expect(r.responses).toMatchObject({ ok: false });
      expect(meta.provider(p.id)!.noResponsesApi).toBeUndefined();
    }
  });
  it('non-gpt default model, or the shim / Responses switch off: no Responses request', async () => {
    const { meta, svc } = await service();
    const a = await meta.upsertProvider({ name: 'ds', type: 'openai', baseUrl: `${base}/v1`, apiKey: 'sk-x', defaultModel: 'deepseek-v4' });
    expect((await svc.probe(a.id)).responses).toBeUndefined();
    const b = await meta.upsertProvider({ name: 'gpt-off', type: 'openai', baseUrl: `${base}/v1`, apiKey: 'sk-x', defaultModel: 'gpt-5.6', responsesApi: false });
    expect((await svc.probe(b.id)).responses).toBeUndefined();
    expect(hits).not.toContain('POST /v1/responses');
  });
});
