import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { killTree } from '../agents/kill-tree.js';
import { findOnPath, nodeRuntime, resolveSpawn } from '../agents/resolve.js';
import { redact } from '../bots/policy/classify.js';
import { scrubForLog } from '../privacy/detect.js';
import { tr } from '../i18n/index.js';
import { HostFault, digest } from './common.js';
import type { CheckId, CheckResult } from './types.js';

import { presets, checkCommand } from './presets.js';
export { checks } from './presets.js';

export function checkEnvironment(source: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = {
    CI: '1',
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
    npm_config_update_notifier: 'false',
  };
  for (const [k, v] of Object.entries(source)) {
    if (!v) continue;
    if (/^path$/i.test(k))
      env.PATH = v
        .split(path.delimiter)
        .filter((dir) => path.isAbsolute(dir))
        .join(path.delimiter);
    else if (
      /^(HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|PROGRAMFILES|LANG|LC_ALL|TMP|TEMP|TMPDIR|TZ|CARGO_HOME|RUSTUP_HOME|GOPATH|GOROOT)$/i.test(
        k,
      )
    )
      env[k] = v;
  }
  return env;
}

function executable(id: CheckId) {
  if (!Object.hasOwn(presets, id)) throw new HostFault(tr('请选择支持的验证方式'));
  const [command, ...args] = presets[id];
  const file = findOnPath(command) ?? (id === 'pytest' ? findOnPath('python3') : null);
  if (!file && id === 'node') {
    const runtime = nodeRuntime();
    return { ...runtime, args: [...runtime.args, ...args] };
  }
  if (!file || !path.isAbsolute(file)) throw new HostFault(tr('找不到验证程序 {cmd}', { cmd: command }));
  const exec = resolveSpawn(file, args);
  if (exec.via === 'cmd') throw new HostFault(tr('验证程序必须能直接运行，请检查安装路径'));
  return exec;
}

export function noTests(id: CheckId, text: string) {
  if (id === 'typecheck') return false;
  if (id !== 'npm' && !text.trim()) return true;
  // An all-skipped suite may return success. Check for a real passing test
  // before treating "0 passed" in an auxiliary suite as a global failure.
  if (/(?:^|\n)\s*(?:ℹ|#)?\s*pass\s+[1-9]\d*\b|\b[1-9]\d*\s+(?:passed|passing)\b/im.test(text)) return false;
  if (
    /\b0\s+(?:passed|passing)\b|\bno tests? (?:ran|collected)\b|^\s*Tests:?\s+.*\d+\s+(?:skipped|pending|todo)\b/im.test(
      text,
    )
  )
    return true;
  if (/(?:^|\n)\s*(?:ℹ|#)?\s*(?:tests|pass)\s+0\s*(?:\n|$)|\bno tests (?:were )?(?:found|collected)\b/i.test(text))
    return true;
  if (id === 'go' && /\[no test files\]/.test(text) && !/^ok\s/m.test(text)) return true;
  return false;
}

/** Fingerprints ignore common test-run noise. Retain the unmodified stream
 * digest separately as provenance. */
export const failureKey = (r: CheckResult) =>
  digest(
    [
      r.id,
      r.exitCode,
      r.signal,
      r.timeout,
      r.output
        .replace(/\b(?:duration(?:_ms)?|elapsed|time)\s*[:=]?\s*[\d.]+/gi, '')
        .replace(/\b\d+(?:\.\d+)?\s*(?:ms|µs|seconds?|s)\b/gi, '')
        .replace(/(?:0x[a-f0-9]+|\bpid[ :=]+\d+|\d\d:\d\d:\d\d(?:\.\d+)?)/gi, '')
        .replace(/\s+/g, ' ')
        .trim(),
    ].join('|'),
  );

/** A local test runs project code. Call only after a user has approved the
 * exact patch and the selected command. Keep a small tail, not an unbounded log. */
export async function verify(
  cwd: string,
  id: CheckId,
  version: string,
  signal: AbortSignal,
  timeoutMs = 120_000,
): Promise<CheckResult> {
  signal.throwIfAborted();
  const spec = executable(id);
  const startedAt = Date.now();
  const controller = spawn(spec.command, spec.args, {
    windowsHide: true,
    shell: false,
    cwd,
    env: { ...checkEnvironment(process.env), ...spec.env },
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let timeout = false,
    stopping = false,
    failed = false;
  const hash = createHash('sha256');
  const chunks: Buffer[] = [];
  let length = 0;
  function onData(buf: Buffer) {
    hash.update(buf);
    const bytes = buf.subarray(Math.max(0, buf.length - 16384));
    chunks.push(bytes);
    length += bytes.length;
    while (chunks.length > 1 && length - chunks[0].length >= 16384) length -= chunks.shift()!.length;
  }
  controller.stdout.on('data', onData);
  controller.stderr.on('data', onData);
  const stop = () => {
    if (stopping) return;
    stopping = true;
    if (process.platform === 'win32' || !controller.pid) {
      void killTree(controller, 400);
      return;
    }
    try {
      process.kill(-controller.pid, 'SIGKILL');
    } catch {
      void killTree(controller, 400);
    }
  };
  const timer = setTimeout(() => {
    timeout = true;
    stop();
  }, timeoutMs);
  timer.unref();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    const [exitCode, reason] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
      controller.once('error', () => {
        failed = true;
      });
      controller.once('close', (code, sig) => resolve([code, sig]));
    });
    signal.throwIfAborted();
    if (failed) throw new HostFault(tr('无法启动验证程序，请检查项目和安装路径'));
    const tail = stripVTControlCharacters(Buffer.concat(chunks).toString('utf8')).replace(/\r\n/g, '\n');
    const output = redact(scrubForLog(tail)).replaceAll(cwd, '<project>').slice(-4096);
    const empty = exitCode === 0 && noTests(id, tail);
    return {
      id,
      command: checkCommand(id),
      startedAt,
      durationMs: Math.max(0, Date.now() - startedAt),
      exitCode,
      signal: reason ?? undefined,
      timeout,
      empty,
      output,
      outputHash: hash.digest('hex'),
      version,
      ok: exitCode === 0 && !timeout && !reason && !empty,
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
