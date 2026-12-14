import { execFile } from 'node:child_process';
import os from 'node:os';
import { findOnPath, resolveSpawn } from './resolve.js';

const PROVIDER = 'google-ai-ultra';

export async function piStatus(check = false) {
  const command = findOnPath('pi');
  if (!command) return findOnPath('npm') ? 'absent' : 'no-npm';
  return check ? piLoginStatus(command) : 'installed';
}

// Keep Pi's local settings and the launcher's PATH, never supply a server token or an alternate API credential.
function piEnv(extra: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra, PI_OFFLINE: '1' };
  for (const k of Object.keys(env)) {
    if (/^(?:CLAUDE_WEB_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_AUTH_TOKEN|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_GENAI_USE_VERTEXAI|(?:GOOGLE(?:_AI_ULTRA|_GEMINI)?|GEMINI|ANTHROPIC|OPENAI)_API_KEY)$/i.test(k)) delete env[k];
  }
  return env;
}

/** A local OAuth record only. Even an expired record can be “ready” without refresh. Never read Pi's tokens. */
export async function piLoginStatus(command: string): Promise<'ready' | 'missing' | 'expired' | 'unknown'> {
  const r = resolveSpawn(command, ['auth', 'check', '--provider', PROVIDER, '--json', '--no-refresh', '--no-approve']);
  return new Promise((resolve) => {
    execFile(r.command, r.args, { windowsHide: true, windowsVerbatimArguments: r.via === 'cmd', cwd: os.homedir(),
      timeout: 15000, maxBuffer: 64 * 1024, env: piEnv(r.env) }, (err, out) => {
      try {
        const result = JSON.parse(out);
        if (result.provider === PROVIDER) {
          if (!err && result.status === 'ready' && result.authType === 'oauth') return resolve('ready');
          if (result.reason === 'credentials_not_configured') return resolve('missing');
          if (result.status === 'invalid') return resolve('expired');
        }
      } catch { /* incompatible CLI */ }
      resolve('unknown');
    });
  });
}
