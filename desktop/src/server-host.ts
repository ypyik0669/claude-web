import { utilityProcess, app, type UtilityProcess } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

export interface ServerInfo { port: number; host: string; token: string; url: string }

/**
 * A warm start is a few seconds, but a cold one (the first read of thousands of module files, each scanned by the
 * antivirus) on a PC whose cores are all busy took 34 s and 41 s here and over 100 s in a test: a fixed 30 s limit
 * quit the app on a server that was about to come up, again on every launch until the load was gone.
 */
export const SLOW_START_MS = 20_000;
export const START_TIMEOUT_MS = 180_000;

/**
 * Runs server/dist/index.js in an Electron utility process (Node runtime, same ABI as the
 * shell so node-pty just works). Restarts it if it dies.
 * Events: 'ready' (ServerInfo), 'crash' (exit code), 'keepAwake' (boolean: the server wants the PC kept awake),
 * 'slow' (a start is taking longer than SLOW_START_MS).
 */
export class ServerHost extends EventEmitter {
  private proc: UtilityProcess | null = null;
  private stopping = false;
  info: ServerInfo | null = null;
  // CLAUDE_WEB_TOKEN lets a developer open the embedded server in a normal browser for debugging
  readonly token = process.env.CLAUDE_WEB_TOKEN || randomBytes(24).toString('base64url');
  private log = (s: string) => {
    try {
      fs.appendFileSync(path.join(app.getPath('userData'), 'server.log'), `[${new Date().toISOString()}] ${s}\n`);
    } catch {
      /* ignore */
    }
  };

  /** Resolve server entry + web dist both in dev (repo) and packaged (asar) layouts. */
  private paths() {
    const root = app.isPackaged ? path.join(process.resourcesPath, 'app.asar') : path.resolve(__dirname, '../..');
    return { entry: path.join(root, 'server', 'dist', 'index.js'), dist: path.join(root, 'web', 'dist') };
  }

  async start(): Promise<ServerInfo> {
    const { entry, dist } = this.paths();
    if (!fs.existsSync(entry)) throw new Error(`server build missing: ${entry} (run: npm run build -w server)`);
    return new Promise((resolve, reject) => {
      const proc = utilityProcess.fork(entry, [], {
        serviceName: 'claude-web-server',
        stdio: 'pipe',
        env: {
          ...process.env,
          // the app's server is never the duty one (server-lock.ts): it asks a running duty server to step aside
          CLAUDE_WEB_DUTY: '',
          CLAUDE_WEB_SYSTEM_LANG: app.getLocale(),
          CLAUDE_WEB_STANDALONE: '1',
          PORT: '0',
          CLAUDE_WEB_TOKEN: this.token,
          CLAUDE_WEB_DIST: dist,
          // the pinned sidecars travel with the installer (electron-builder extraResources)
          ...(app.isPackaged ? { CLAUDE_WEB_SIDECARS: path.join(process.resourcesPath, 'sidecars') } : {}),
          // CLIProxyAPI / Magpie come with the app too: first use starts them instead of downloading them
          ...(app.isPackaged ? { CLAUDE_WEB_ENGINES: path.join(process.resourcesPath, 'engines') } : {}),
          // the built-in plugin sources (plugins/ in the repo) travel with the app; the server scans them before
          // the user's own plugins directory (server/src/plugins/service.ts)
          ...(app.isPackaged ? { CLAUDE_WEB_PLUGINS: path.join(process.resourcesPath, 'plugins') } : {}),
          // the built-in opening packs (Claude Web 娘): the settings page lists them, the backdrop loops their film
          CLAUDE_WEB_OPENINGS: app.isPackaged ? path.join(process.resourcesPath, 'openings') : path.resolve(__dirname, '../openings'),
        },
      });
      this.proc = proc;
      proc.stdout?.on('data', (d) => this.log(String(d).trimEnd()));
      proc.stderr?.on('data', (d) => this.log('[err] ' + String(d).trimEnd()));
      let ready = false;
      let gaveUp = false;
      const slow = setTimeout(() => { this.log(`server not ready after ${SLOW_START_MS / 1000}s, still waiting`); this.emit('slow'); }, SLOW_START_MS);
      const giveUp = setTimeout(() => {
        gaveUp = true;
        this.log(`server not ready after ${START_TIMEOUT_MS / 1000}s, stopping it`);
        reject(new Error(`server did not become ready in ${START_TIMEOUT_MS / 1000}s; see ${path.join(app.getPath('userData'), 'server.log')}`));
        proc.kill();
      }, START_TIMEOUT_MS);
      proc.on('message', (m: any) => {
        // remote access on → keep the PC awake (keep-awake.ts); sent at the server's startup and on every change
        if (m?.type === 'keepAwake') this.emit('keepAwake', !!m.on);
        if (m?.type === 'ready' && !ready && !gaveUp) {
          ready = true;
          clearTimeout(slow);
          clearTimeout(giveUp);
          this.info = { port: m.port, host: m.host, token: this.token, url: `http://${m.host}:${m.port}/?token=${this.token}` };
          this.emit('ready', this.info);
          resolve(this.info);
        }
      });
      proc.on('exit', (code) => {
        this.log(`server exited with ${code}`);
        if (this.proc === proc) this.proc = null;
        clearTimeout(slow);
        clearTimeout(giveUp);
        if (!ready) reject(new Error(`server exited early (code ${code}); see ${path.join(app.getPath('userData'), 'server.log')}`));
        else if (!this.stopping) {
          this.emit('crash', code);
          // the restart giving up leaves no server to reach: drop the keep-awake blocker (not on every exit — the
          // 1.5 s gap would let an idle PC sleep right away)
          setTimeout(() => void this.start().catch((e) => { this.log(String(e)); this.emit('keepAwake', false); }), 1500);
        }
      });
    });
  }

  async stop() {
    this.stopping = true;
    const p = this.proc;
    if (!p) return;
    p.postMessage({ type: 'shutdown' });
    await new Promise<void>((r) => {
      const t = setTimeout(() => { p.kill(); r(); }, 4000);
      p.once('exit', () => { clearTimeout(t); r(); });
    });
  }
}
