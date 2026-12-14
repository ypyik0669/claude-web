import { describe, expect, it } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import { isolatedSecrets } from './test-home.js';
import { SecretService } from './service.js';

describe('test secrets never access the login keychain', () => {
  const tmp = os.tmpdir();
  const env = (home: string) => ({
    HOME: home, USERPROFILE: home, CLAUDE_WEB_DIR: path.join(home, '.claude-web'),
    PORT: '0', CW_TEST_SECRETS: '1',
  });
  it('requires explicit opt-in and a disposable home', () => {
    const home = path.join(tmp, 'cw-demo-abC123');
    expect(isolatedSecrets({})).toBe(false);
    expect(isolatedSecrets({ ...env(home), CW_TEST_SECRETS: undefined })).toBe(false);
    expect(isolatedSecrets(env(home))).toBe(true);
    expect(isolatedSecrets(env(path.join(tmp, 'cw-phase25-XyZ123', 'home')))).toBe(true);
    expect(isolatedSecrets(env(path.join(tmp, 'cw-e2e-b37-XyZ123')))).toBe(true);
    for (const bad of [
      env(path.join(tmp, 'profile')),
      env(path.join(tmp, '..', 'cw-smoke-xyz123')),
      { ...env(home), CLAUDE_WEB_DIR: path.join(tmp, 'real') },
      { ...env(home), PORT: '5000' },
      { ...env(home), USERPROFILE: tmp },
      { VITEST: 'true', CW_TEST_SECRETS: '1' },
    ]) expect(() => isolatedSecrets(bad)).toThrow('disposable test HOME');
  });
  it('round trips a fixture across service restarts and rejects OS-backed references', async () => {
    expect(isolatedSecrets()).toBe(true);
    const before = new SecretService();
    expect(before.scheme).toBe('plain');
    const stored = await before.protect('synthetic', 'test');
    expect(stored).toMatch(/^enc:plain:/);
    const after = new SecretService();
    expect(await after.reveal(stored)).toBe('synthetic');
    for (const scheme of ['keychain', 'dpapi']) {
      await expect(after.reveal('enc:' + scheme + ':fixture')).rejects.toThrow('CW_TEST_SECRETS');
    }
  });
});
