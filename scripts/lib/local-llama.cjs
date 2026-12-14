// Optional local-only quality and tokenizer checks. This helper never discovers
// credentials or starts a shell, downloads a model or uses an existing endpoint.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');

async function localLlama(
  home,
  modelFile,
  { chatml = false, parallel = 2, model = 'local-instruct', seed = 49, temperature = 0.1 } = {},
) {
  const file = path.resolve(modelFile);
  if (!fs.statSync(file).isFile() || !file.endsWith('.gguf')) throw new Error('Expected a local GGUF file');
  const key = randomBytes(20).toString('hex'),
    credentials = path.join(home, '.local-model-key');
  fs.writeFileSync(credentials, key + '\n', { mode: 0o600, flag: 'wx' });
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  probe.close();
  await once(probe, 'close');
  const url = 'http://127.0.0.1:' + port;
  const env = {
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    CFFIXED_USER_HOME: home,
    PATH: process.env.PATH,
    LANG: 'en_US.UTF-8',
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const child = spawn(
    'llama-server',
    [
      '-m',
      file,
      '--alias',
      model,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--api-key-file',
      credentials,
      '--offline',
      '--no-webui',
      '--no-slots',
      '--no-warmup',
      '-c',
      String(8192 * parallel),
      '-np',
      String(parallel),
      '-t',
      '3',
      '--temp',
      String(temperature),
      '--seed',
      String(seed),
      '--cache-ram',
      '128',
      ...(chatml ? ['--chat-template', 'chatml', '--no-jinja'] : []),
    ],
    { cwd: home, env, stdio: 'ignore', windowsHide: true },
  );
  async function close() {
    if (child.pid && child.exitCode === null && !child.signalCode) {
      const done = once(child, 'exit');
      child.kill();
      const timeout = setTimeout(() => child.kill('SIGKILL'), 4000);
      try {
        await done;
      } finally {
        clearTimeout(timeout);
      }
    }
    fs.rmSync(credentials, { force: true });
  }
  try {
    await once(child, 'spawn');
    for (let i = 0; ; i++) {
      if (i >= 400 || child.exitCode !== null || child.signalCode) throw new Error('llama-server unavailable');
      if (
        await fetch(url + '/health', { redirect: 'error', signal: AbortSignal.timeout(1000) })
          .then(async (r) => {
            await r.body?.cancel();
            return r.ok;
          })
          .catch(() => false)
      )
        break;
      await delay(150);
    }
    const query = async (route, payload) => {
      const r = await fetch(url + route, {
        method: 'POST',
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(120_000),
        redirect: 'error',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      });
      if (!r.ok) throw new Error('Local model HTTP ' + r.status);
      return r.json();
    };
    const tokens = async (content) => (await query('/tokenize', { content, add_special: false })).tokens.length;
    return { url, key, model, close, query, tokens, child };
  } catch (e) {
    await close();
    throw e;
  }
}
module.exports = { localLlama };
