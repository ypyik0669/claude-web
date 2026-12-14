import { afterEach, expect, it, vi } from 'vitest';
import { SecretService } from './service.js';

// execFile includes its arguments in diagnostics on failure. Simulate a locked keychain on any host.
vi.mock('node:child_process', () => ({
  execFile: (_cmd: string, args: string[], _opts: unknown, callback: (err: Error) => void) =>
    callback(new Error('failure: ' + args.join(' '))),
}));
afterEach(() => vi.restoreAllMocks());
it.each(['keychain', 'dpapi'])('does not log any representation of the secret on %s failure', async (scheme) => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const s = new SecretService();
  Reflect.set(s, 'scheme', scheme);
  const sample = 'SYNTHETIC-KEY-ONLY';
  const encrypted = await s.protect(sample, 'test');
  expect(await s.reveal(encrypted)).toBe(sample);
  expect(error).toHaveBeenCalledOnce();
  const log = JSON.stringify(error.mock.calls);
  expect(log).not.toContain(sample);
  expect(log).not.toContain(Buffer.from(sample).toString('base64'));
});
