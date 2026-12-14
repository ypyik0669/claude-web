import { afterEach, expect, it, vi } from 'vitest';
import { piStatus } from './pi-auth.js';
import { resolveSpawn } from './resolve.js';

vi.mock('./resolve.js', () => ({
  findOnPath: () => 'pi',
  resolveSpawn: vi.fn((_command: string, args: string[]) => ({
    command: process.execPath,
    args: ['-e', `
      if (process.env.CLAUDE_WEB_TOKEN || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.PI_OFFLINE !== "1") process.exit(3);
      const record = {provider:"google-ai-ultra", status:"ready", authType:"oauth", secret:"never return this"};
      console.log(JSON.stringify({...record,...JSON.parse(process.env.PI_TEST_OVERRIDES || '{}')}));
    `, '--', ...args],
    env: { GOOGLE_API_KEY: 'unwanted' },
  })),
}));
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it('checks presence without invoking Pi until the user asks for a local, no-refresh check', async () => {
  vi.stubEnv('GEMINI_API_KEY', 'unwanted');
  vi.stubEnv('CLAUDE_WEB_TOKEN', 'unwanted');
  expect(await piStatus()).toBe('installed');
  expect(resolveSpawn).not.toHaveBeenCalled();
  expect(await piStatus(true)).toBe('ready');
  expect(resolveSpawn).toHaveBeenCalledExactlyOnceWith('pi', ['auth', 'check', '--provider', 'google-ai-ultra', '--json', '--no-refresh', '--no-approve']);
});
it.each([
  [{ authType: 'api_key' }, 'unknown'],
  [{ provider: 'other' }, 'unknown'],
  [{ status: 'invalid' }, 'expired'],
  [{ status: 'missing', reason: 'credentials_not_configured' }, 'missing'],
] as const)('distinguishes unavailable credentials %j', async (overrides, status) => {
  vi.stubEnv('PI_TEST_OVERRIDES', JSON.stringify(overrides));
  expect(await piStatus(true)).toBe(status);
});
