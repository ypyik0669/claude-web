import { fixtureSecrets } from '../scripts/lib/test-keychain.cjs';
import { defineConfig } from 'vitest/config';

/**
 * Tests that measure real time (the relay's pacing at 20 packets/s, floods that must be worked through within a
 * few seconds, link timings with upper bounds). Next to the full parallel run they get starved of CPU and fail with
 * nothing wrong, so they run as their own group after everything else (sequence.groupOrder).
 */
const REAL_TIME = [
  // The plugin suite waits up to five seconds for a real directory change notification (macOS FSEvents).
  'src/plugins/plugins.test.ts',
  'src/remote/anywhere/core/relay-link.test.ts',
  'src/remote/anywhere/core/signal.test.ts',
  'src/remote/anywhere/core/p2p.test.ts',
  // Native peers have a real 10s ICE deadline too, independent of Vitest's test timeout.
  'src/remote/anywhere/rtc.test.ts',
];

// Many suites spawn real processes (mock agents via cmd.exe / node shims, fake CLIs) and tear them
// down with `taskkill /t` in afterEach. Under a loaded full run on Windows that routinely blows past
// vitest's 5 s test / 10 s hook defaults, which showed up as flaky timeouts in opencode-source,
// acp-source and drivers — not as real failures.
export default defineConfig({
  test: {
    // the suites assert the Chinese texts (the interface's key language); a machine in English must not change them
    env: { CLAUDE_WEB_SYSTEM_LANG: 'zh-CN', CW_TEST_SECRETS: '1', ...fixtureSecrets() },
    // 2026-11-21: on a busy machine the source scans (packaging, grants) took 35–40 s next to the full run and the
    // 1400-path git test past its own 120 s — a different one each run, all passing alone
    testTimeout: 90_000,
    hookTimeout: 90_000,
    projects: [
      {
        extends: true,
        test: { name: 'server', include: ['src/**/*.test.ts'], exclude: ['**/node_modules/**', '**/.claude/**', '**/.superpowers/**', ...REAL_TIME], sequence: { groupOrder: 0 } },
      },
      {
        extends: true,
        test: { name: 'real-time', include: REAL_TIME, sequence: { groupOrder: 1 } },
      },
    ],
  },
});
