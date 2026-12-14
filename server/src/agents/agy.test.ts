import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpDriver } from './acp-driver.js';
import { AgentTranscripts } from './transcript.js';
import { AgentRegistry } from './types.js';
import { providerTypesFor } from '../models/catalog.js';
import type { OpenSessionParams } from '../protocol.js';

let cwd: string, transcript: AgentTranscripts;
let d: AcpDriver;
const calls = async () => (await fs.readFile(path.join(cwd, 'calls'), 'utf8')).trim().split('\n').map((s) => JSON.parse(s));
const onModels = vi.fn(async () => {});
const mock = fileURLToPath(new URL('./__mocks__/agy.mjs', import.meta.url));
beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-agy-'));
  vi.stubEnv('CLAUDE_WEB_DIR', cwd);
  for (const k of ['AGY_ADC_AUTH', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'CLAUDE_WEB_TOKEN']) vi.stubEnv(k, 'unwanted');
  transcript = new AgentTranscripts();
  onModels.mockClear();
});
afterEach(async () => {
  if (d) { await d.close(); await transcript.drain(d.sessionId); }
  vi.unstubAllEnvs();
  await fs.rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function open(params: Partial<OpenSessionParams> = {}, scenario = '') {
  const launch = { command: process.execPath, args: [mock], name: 'Antigravity CLI',
    env: { AGY_TEST_LOG: path.join(cwd, 'calls'), AGY_TEST_CASE: scenario, GOOGLE_API_KEY: 'must not pass' } };
  d = new AcpDriver('agy', launch, { cwd, ...params }, transcript, null, onModels);
  return (await once(d, 'state'))[0];
}

it('only starts the official client using its own sign-in and account model list', async () => {
  const reg = new AgentRegistry({ settings: () => ({ agents: { agy: { command: 'other', args: ['-p'], providerId: 'external', env: { GOOGLE_API_KEY: 'no' } } } }) } as any);
  expect(reg.launch('agy')).toMatchObject({ command: 'agy', args: ['acp', '--disable-telemetry'], env: {}, def: { login: 'agy acp --login', models: [] } });
  expect(providerTypesFor('agy')).toEqual([]);
  expect(reg.defs().some((a) => String(a.kind) === 'pi')).toBe(false);
  expect(await open({ model: 'gb', permissionMode: 'plan', effort: 'high' })).toBe('idle');
  expect(await calls()).toMatchObject([
    { method: 'initialize', protocolVersion: 1, clientCapabilities: {} },
    { method: 'session/new', mcpServers: [] },
    { configId: 'model', value: 'gb' }, { configId: 'mode', value: 'plan' }, { configId: 'thought_level', value: 'High' },
  ]);
  expect(d.info).toMatchObject({ model: 'gb', permissionMode: 'plan', effort: 'high', permissionModes: ['default', 'acceptEdits', 'plan', 'auto'] });
  expect(d.info.models?.[1].supportedEffortLevels).toEqual(['medium', 'high']);
  expect(onModels).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ value: 'gb', displayName: 'Gemini B' })]));
  await expect(d.setEffort!('xhigh')).rejects.toThrow();
  await expect(d.setModel('gc')).rejects.toThrow('model unavailable');
  expect(d.info.model).toBe('gb');
  await d.setModel('');
  expect(d.info.model).toBe('ga');
  await d.setEffort!('xhigh');
  expect(d.info.effort).toBe('xhigh');
  await d.setPermissionMode('acceptEdits');
  expect((await calls()).at(-1)).toMatchObject({ configId: 'mode', value: 'accept-edits' });
  await expect(d.setPermissionMode('bypassPermissions')).rejects.toThrow();
  expect(d.info.permissionMode).toBe('acceptEdits');
  expect(onModels).toHaveBeenCalledTimes(1);
  const sessionId = d.sessionId;
  await d.close();
  await transcript.drain(sessionId);
  expect(await open({ sessionId })).toBe('idle');
  expect((await calls()).at(-1)).toMatchObject({ method: 'session/resume', sessionId: 'test-native-id', mcpServers: [] });
});

it('requires login, without sending a prompt, authenticating silently, leaking stderr, or starting another session', async () => {
  expect(await open({}, 'login')).toBe('error');
  expect(d.info.error).toMatch(/登录|sign in/i);
  expect(d.info.error).not.toContain('stderr');
  expect((await calls()).map((c) => c.method)).toEqual(['initialize', 'session/new']);
});

it('refuses a stale model and preserves the original thread when the CLI cannot resume it', async () => {
  expect(await open({ model: 'other' })).toBe('error');
  const sessionId = d.sessionId;
  await d.close();
  expect(await open({ sessionId }, 'gone')).toBe('error');
  expect((await calls()).map((c) => c.method)).toEqual(['initialize', 'session/new', 'initialize', 'session/resume']);
  expect((await transcript.head(sessionId))?.nativeSessionId).toBe('test-native-id');
});

it('accepts legacy ACP model lists without inventing a thinking setting', async () => {
  expect(await open({ model: 'gb' }, 'legacy')).toBe('idle');
  expect(d.info.model).toBe('gb');
  expect((await calls()).at(-1)).toMatchObject({ method: 'session/set_model', modelId: 'gb' });
  expect(d.info.models?.[1].supportedEffortLevels).toEqual([]);
});

it.each([
  ['auto', 'normal', 'allow', 'allow_once'],
  ['acceptEdits', 'normal', 'deny', 'reject_once'],
  ['default', 'one-way', 'deny', 'cancelled'],
  ['bypassPermissions', 'normal', 'deny', 'reject_once'],
] as const)('respects explicit approval in %s and never turns a denial into a grant', async (mode, kind, action, expected) => {
  expect(await open({ permissionMode: mode })).toBe('idle');
  const permission = once(d, 'permission');
  d.send('permission:' + kind);
  const [ev] = await permission;
  expect(d.state).toBe('waiting');
  expect(d.respondPermission(ev.requestId, action === 'allow' ? { behavior: action } : { behavior: action, message: 'No' })).toBe(true);
  await once(d, 'state');
  expect(d.state).toBe('idle');
  const last = (await calls()).at(-1);
  expect(last.optionId ?? last.outcome).toBe(expected);
});
