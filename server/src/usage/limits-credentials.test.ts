import { expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { readCredentials } from './limits.js';

vi.mock('../sessions/service.js', () => ({ claudeDir: 'fixture' }));
vi.mock('../net/proxy.js', () => ({ proxy: {} }));
vi.mock('node:fs/promises', () => ({
  default: { readFile: vi.fn().mockRejectedValue(new Error('fixture has no OAuth file')) },
}));
vi.mock('node:child_process', () => ({
  execFile: vi.fn(() => { throw new Error('unexpected request for OS credentials'); }),
}));

it('does not fall through to the macOS login keychain when a test profile has no OAuth file', async () => {
  await expect(readCredentials()).rejects.toThrow('fixture has no OAuth file');
  expect(execFile).not.toHaveBeenCalled();
});
