import os from 'node:os';
import path from 'node:path';

// On macOS changing HOME does not change the login keychain. The test runners opt out
// explicitly. A stray environment variable must never weaken storage in a normal profile.
export function isolatedSecrets(env: NodeJS.ProcessEnv = process.env, tmp = os.tmpdir()): boolean {
  if (env.CW_TEST_SECRETS !== '1') return false;
  if (env.VITEST === 'true' && env.VITEST_WORKER_ID) return true;
  const home = env.HOME;
  if (home && env.USERPROFILE === home && env.PORT === '0' &&
      env.CLAUDE_WEB_DIR && path.resolve(env.CLAUDE_WEB_DIR) === path.resolve(home, '.claude-web')) {
    const relative = path.relative(tmp, home).split(path.sep);
    // Either a fresh mkdtemp directory or the 'home' subdirectory of an e2e phase.
    if (/^cw-[\w.-]+-[a-zA-Z0-9]{6}$/.test(relative[0]) &&
        (relative.length === 1 || (relative.length === 2 && relative[1] === 'home'))) return true;
  }
  throw new Error('CW_TEST_SECRETS requires a disposable test HOME');
}
