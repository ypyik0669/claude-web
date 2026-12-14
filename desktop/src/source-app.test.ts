// The Mac launcher for a run from a checkout (scripts/mac/source-app/launch.sh, inside "Claude Web (源码).app"): it
// opens the app at once when nothing `npm run build:all` is made from changed since its last build, builds first when
// something did, never builds under an open app, and asks for `npm install` only when the installed packages are not
// what package-lock.json says — a release's version bump changes that file too.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const LAUNCH = path.resolve(__dirname, '../../scripts/mac/source-app/launch.sh');
const CACHE = 'node_modules/.cache/claude-web-source-app';
const ELECTRON = 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron';
const SOURCES = ['package.json', 'package-lock.json', 'server/src/index.ts', 'server/tsconfig.json', 'web/src/main.tsx', 'web/index.html',
  'web/vite.config.ts', 'web/public/icon.png', 'desktop/src/main.ts', 'desktop/tsconfig.json'];
const OUTPUTS = ['server/dist/index.js', 'web/dist/index.html', 'desktop/dist/main.js'];
/** The app's own bundle (launch.sh brand): made on macOS only — elsewhere the app opens from Electron's. */
const MAC = process.platform === 'darwin';
const BRANDED = `${CACHE}/Claude Web.app`;
const ICON = path.resolve(__dirname, '../build/icon-mac.png');
const PLIST = (id = 'com.github.Electron', name = 'Electron') => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Electron</string><key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleName</key><string>${name}</string><key>CFBundleDisplayName</key><string>${name}</string><key>CFBundleIconFile</key><string>electron.icns</string>
<key>CFBundlePackageType</key><string>APPL</string></dict></plist>
`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(process.platform === 'win32')('Mac source launcher (launch.sh)', () => {
  let root = '';
  let repo = '';
  const logFile = () => path.join(root, 'dev.log');
  const run = (cmd: string, extra: Record<string, string> = {}) => execFileSync('/bin/bash', [LAUNCH, cmd], {
    encoding: 'utf8',
    // a stand-in npm comes first on PATH (launch.sh adds Homebrew's after the caller's)
    env: { ...process.env, CW_CHECKOUT: repo, CW_USER_DATA: path.join(root, 'userData'), CW_LOG: logFile(), PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, ...extra },
  }).trim();
  const write = (rel: string, text = 'x\n', mode?: number) => {
    const f = path.join(repo, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text, mode ? { mode } : undefined);
    return f;
  };
  const at = (rel: string, offsetS: number) => { const t = new Date(Date.now() + offsetS * 1000); fs.utimesSync(path.join(repo, rel), t, t); };
  const lock = (pkgs: Record<string, unknown>, version = '0.5.19') =>
    JSON.stringify({ name: 'claude-web', version, lockfileVersion: 3, packages: { '': { version }, server: { version }, 'node_modules/@claude-web/server': { link: true, resolved: 'server' }, ...pkgs } });
  /** As after a build an hour ago: every source older than the stamp. */
  const built = () => { for (const f of SOURCES) at(f, -3600); write(`${CACHE}/built`, ''); };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cw-launch-'));
    repo = path.join(root, 'repo');
    for (const f of SOURCES) write(f);
    for (const f of OUTPUTS) write(f);
    write('package-lock.json', lock({ 'node_modules/a': { version: '1.0.0' } }));
    // npm's own record of what is installed, written after the lock file
    write('node_modules/.package-lock.json', JSON.stringify({ name: 'claude-web', lockfileVersion: 3, packages: { 'node_modules/@claude-web/server': { link: true, resolved: 'server' }, 'node_modules/a': { version: '1.0.0' } } }));
    at('package-lock.json', -60);
    write('node_modules/electron/package.json', JSON.stringify({ name: 'electron', version: '44.1.1' }, null, 2));
    write('node_modules/electron/dist/version', '44.1.1');
    // the app: says where it was opened, by which path (its full one: Electron relaunches itself with it) and with what
    write(ELECTRON, '#!/bin/sh\necho "$PWD $0 $*" >> "$CW_TEST_OPENED"\n', 0o755);
    write('node_modules/electron/dist/Electron.app/Contents/Info.plist', PLIST());
    write('node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns', 'atom');
    fs.mkdirSync(path.join(repo, 'desktop/build'), { recursive: true });
    fs.copyFileSync(ICON, path.join(repo, 'desktop/build/icon-mac.png'));
    // npm run build:all: CW_TEST_EDIT edits a source while it runs, CW_TEST_SLEEP takes that long, CW_TEST_FAIL fails it
    fs.mkdirSync(path.join(root, 'bin'));
    fs.writeFileSync(path.join(root, 'bin', 'npm'), [
      '#!/bin/sh', 'echo "npm $*"',
      '[ -n "${CW_TEST_EDIT:-}" ] && { sleep 0.2; touch "$CW_TEST_EDIT"; }',
      '[ -n "${CW_TEST_SLEEP:-}" ] && sleep "$CW_TEST_SLEEP"',
      `[ -n "\${CW_TEST_FAIL:-}" ] && { echo "web/src/main.tsx(1,1): error TS2304: Cannot find name 'x'."; exit 2; }`,
      'exit 0', '',
    ].join('\n'), { mode: 0o755 });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('builds when it never built, then opens at once while nothing changed', () => {
    expect(run('status')).toBe('build');
    built();
    expect(run('status')).toBe('fresh');
  });

  it('builds again after an edit or a pull in any of the three parts', () => {
    for (const f of ['web/src/main.tsx', 'server/src/index.ts', 'desktop/src/main.ts', 'web/vite.config.ts', 'web/index.html', 'package.json', 'package-lock.json']) {
      built();
      expect(run('status')).toBe('fresh');
      at(f, 5);
      expect(run('status'), f).toBe('build');
    }
    built();
    write('server/src/new.ts');
    at('server/src/new.ts', 5);
    expect(run('status')).toBe('build');
  });

  it('does not build for a test, a snapshot, Finder\'s .DS_Store or what the build does not read', () => {
    built();
    for (const f of ['web/src/main.test.tsx', 'server/src/__snapshots__/a.test.ts.snap', 'web/src/.DS_Store', 'docs/notes/desktop.md', 'site/src/a.ts', 'desktop/build/icon.png']) {
      write(f);
      at(f, 5);
    }
    expect(run('status')).toBe('fresh');
  });

  it('builds when an output is gone', () => {
    built();
    fs.rmSync(path.join(repo, 'web/dist/index.html'));
    expect(run('status')).toBe('build');
  });

  it('asks for npm install only when the installed packages are not what the lock file says', () => {
    built();
    // a release bumps the workspaces' versions; another system's optional package is never installed here
    write('package-lock.json', lock({ 'node_modules/a': { version: '1.0.0' }, 'node_modules/@esbuild/linux-x64': { version: '0.28.2', optional: true } }, '0.5.20'));
    at('package-lock.json', 5);
    expect(run('status')).toBe('build');
    // a pull that changes a dependency, or adds one
    write('package-lock.json', lock({ 'node_modules/a': { version: '2.0.0' } }));
    at('package-lock.json', 6);
    expect(run('status')).toBe('deps');
    write('package-lock.json', lock({ 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '1.0.0' } }));
    at('package-lock.json', 7);
    expect(run('status')).toBe('deps');
    expect(run('deps-command')).toBe(`cd '${repo}' && npm install && node node_modules/electron/install.js`);
    // 照样打开: not asked again for this lock file
    run('ack');
    expect(run('status')).toBe('build');
    write('package-lock.json', lock({ 'node_modules/a': { version: '3.0.0' } }));
    at('package-lock.json', 8);
    expect(run('status')).toBe('deps');
    // after npm install its record is newer than the lock file
    at('node_modules/.package-lock.json', 9);
    expect(run('status')).toBe('build');
  });

  it('asks for npm install when Electron\'s binary is missing or not its package\'s version', () => {
    built();
    write('node_modules/electron/dist/version', '44.0.0');
    expect(run('status')).toBe('deps');
    write('node_modules/electron/dist/version', '44.1.1');
    expect(run('status')).toBe('fresh');
    fs.rmSync(path.join(repo, ELECTRON));
    expect(run('status')).toBe('deps');
  });

  it('never builds under an open app (vite empties web/dist): Launch Services only brings that one forward', async () => {
    // the open app holds Chromium's lock in its data folder, a link to "<host>-<pid>"; macOS and Linux name the
    // process after the path it was started by, here a link named Electron
    const userData = path.join(root, 'userData');
    const singleton = path.join(userData, 'SingletonLock');
    fs.mkdirSync(userData);
    const exe = path.join(root, 'Electron');
    fs.symlinkSync(process.execPath, exe);
    const app = spawn(exe, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
    try {
      await sleep(300);
      fs.symlinkSync(`host-${app.pid}`, singleton);
      expect(run('status')).toBe('running');
      const opened = path.join(root, 'opened');
      // `open -a` on the app's bundle: no second Electron (one more app in the Dock, which macOS can keep there)
      const opener = path.join(root, 'bin', 'fake-open');
      fs.writeFileSync(opener, '#!/bin/sh\necho "open $*" >> "$CW_TEST_OPENED"\n', { mode: 0o755 });
      run('open', { CW_TEST_OPENED: opened, CW_OPEN: opener });
      expect(fs.readFileSync(opened, 'utf8').trim()).toBe(`open -a ${repo}/node_modules/electron/dist/Electron.app --args ${repo}`);
      expect(fs.existsSync(logFile())).toBe(false);
    } finally {
      app.kill();
    }
    // the one that is open runs from the app's own bundle: that bundle is the one brought forward
    const own = path.join(root, 'own', 'Claude Web.app', 'Contents', 'MacOS', 'Electron');
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.symlinkSync(process.execPath, own);
    const app2 = spawn(own, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
    try {
      await sleep(300);
      if (process.platform === 'linux') {
        // procps comm is just "Electron". Give this one fixture process
        // macOS's full executable path, taken from its actual argv[0].
        fs.writeFileSync(path.join(root, 'bin', 'ps'), `#!/bin/bash
if [[ "$*" == "-p ${app2.pid} -o comm=" && -r /proc/${app2.pid}/cmdline ]]; then
  IFS= read -r -d '' exe < /proc/${app2.pid}/cmdline && printf '%s\\n' "$exe"
else
  command -p ps "$@"
fi
`, { mode: 0o755 });
      }
      fs.rmSync(singleton);
      fs.symlinkSync(`host-${app2.pid}`, singleton);
      const opened = path.join(root, 'opened2');
      run('open', { CW_TEST_OPENED: opened, CW_OPEN: path.join(root, 'bin', 'fake-open') });
      expect(fs.readFileSync(opened, 'utf8').trim()).toBe(`open -a ${repo}/${BRANDED} --args ${repo}`);
    } finally {
      app2.kill();
    }
    await new Promise((r) => (app2.exitCode !== null || app2.signalCode !== null ? r(null) : app2.once('exit', r)));
    fs.rmSync(singleton);
    await new Promise((r) => (app.exitCode !== null || app.signalCode !== null ? r(null) : app.once('exit', r)));
    // after a crash the lock stays behind: a dead pid, or one the system has given to something else
    fs.symlinkSync(`host-${app2.pid}`, singleton);
    expect(run('status')).toBe('build');
    fs.rmSync(singleton);
    fs.symlinkSync(`host-${process.pid}`, singleton);
    expect(run('status')).toBe('build');
  });

  it('build: stamps the time it started, so an edit made while it runs builds again', () => {
    run('build');
    expect(run('progress')).toBe('ok');
    expect(fs.readFileSync(logFile(), 'utf8')).toMatch(/^=== .* build .*\nnpm run build:all\n$/);
    expect(run('status')).toBe('fresh');
    at('web/src/main.tsx', 5);
    run('build', { CW_TEST_EDIT: path.join(repo, 'desktop/src/main.ts') });
    expect(run('status')).toBe('build');
  });

  it('a failed build keeps the last stamp and shows what went wrong; the log before it is kept', () => {
    run('build');
    at('web/src/main.tsx', 5);
    expect(() => run('build', { CW_TEST_FAIL: '1' })).toThrow();
    expect(run('progress')).toBe('failed');
    expect(run('status')).toBe('build');
    expect(run('tail')).toContain('error TS2304');
    expect(fs.readFileSync(`${logFile()}.1`, 'utf8')).toContain('npm run build:all');
    expect(run('log')).toBe(logFile());
  });

  it('start builds in the background, once: a second open waits for the same build', async () => {
    run('start', { CW_TEST_SLEEP: '1' });
    expect(run('status')).toBe('building');
    expect(run('progress')).toMatch(/^building( |$)/);
    run('start');
    let p = '';
    for (let i = 0; i < 60 && (p = run('progress')).startsWith('building'); i++) await sleep(100);
    expect(p).toBe('ok');
    expect(fs.readFileSync(logFile(), 'utf8').match(/npm run build:all/g)).toHaveLength(1);
    expect(run('status')).toBe('fresh');
  });

  it('talks like the app: its own language setting first, the Mac\'s for auto', () => {
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    const lang = (meta?: string) => {
      if (meta === undefined) fs.rmSync(path.join(data, 'meta.json'), { force: true });
      else fs.writeFileSync(path.join(data, 'meta.json'), meta);
      return run('lang', { CLAUDE_WEB_DIR: data });
    };
    expect(lang(JSON.stringify({ settings: { 'ui.theme': 'dark', 'ui.language': 'zh' } }, null, 2))).toBe('zh');
    expect(lang(JSON.stringify({ settings: { 'ui.language': 'en' } }))).toBe('en');
    expect(['zh', 'en']).toContain(lang(JSON.stringify({ settings: { 'ui.language': 'auto' } })));
    expect(['zh', 'en']).toContain(lang());
  });

  it('hands over to the checkout\'s own launch.sh, so a pull changes the steps with no reinstall (and no new signature)', () => {
    write('scripts/mac/source-app/launch.sh', 'echo "checkout\'s copy: $1 in $CW_CHECKOUT (${CW_DELEGATED})"\n');
    expect(run('status')).toBe(`checkout's copy: status in ${repo} (1)`);
  });

  it.skipIf(process.getuid?.() === 0)('says where to allow the folder when macOS refused to let it read the checkout', () => {
    fs.chmodSync(path.join(repo, 'package.json'), 0);
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, 'meta.json'), JSON.stringify({ settings: { 'ui.language': 'zh' } }));
    let err = '';
    try { run('status', { CLAUDE_WEB_DIR: data }); } catch (e) { err = String((e as { stderr?: string }).stderr); }
    expect(err).toContain('隐私与安全性 → 文件和文件夹');
    fs.writeFileSync(path.join(data, 'meta.json'), JSON.stringify({ settings: { 'ui.language': 'en' } }));
    try { run('status', { CLAUDE_WEB_DIR: data }); } catch (e) { err = String((e as { stderr?: string }).stderr); }
    expect(err).toContain('Privacy & Security → Files and Folders');
  });

  it('open starts the app from the checkout, its output after the build\'s in the log', async () => {
    run('build');
    const opened = path.join(root, 'opened');
    run('open', { CW_TEST_OPENED: opened });
    for (let i = 0; i < 30 && !fs.existsSync(opened); i++) await sleep(100);
    // from the app's own bundle (named Claude Web, the app's icon) where it can be made
    expect(fs.readFileSync(opened, 'utf8').trim()).toBe(`${repo} ${repo}/${MAC ? `${BRANDED}/Contents/MacOS/Electron` : ELECTRON} .`);
    expect(fs.readFileSync(logFile(), 'utf8')).toMatch(/npm run build:all\n\n=== .* open .*\n/);
  });

  it.skipIf(!MAC)('the app\'s own bundle: Electron\'s copied under the name Claude Web with the app\'s icon, signed; made again only when Electron or the icon changes', () => {
    const plist = (k: string) => execFileSync('plutil', ['-extract', k, 'raw', path.join(repo, BRANDED, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
    write('package.json', JSON.stringify({ name: 'claude-web', version: '9.9.9', main: 'desktop/dist/main.js' }, null, 2));
    run('brand');
    expect(plist('CFBundleName')).toBe('Claude Web');
    expect(plist('CFBundleDisplayName')).toBe('Claude Web');
    expect(plist('CFBundleIdentifier')).toBe('com.claude-web.source');
    expect(plist('CFBundleExecutable')).toBe('Electron');
    const icns = fs.readFileSync(path.join(repo, BRANDED, 'Contents/Resources/electron.icns'));
    expect(icns.subarray(0, 4).toString('latin1')).toBe('icns'); // the app's icon, not the stand-in atom
    execFileSync('codesign', ['--verify', '--deep', '--strict', path.join(repo, BRANDED)]);
    // a direct open of the bundle (the Dock, Spotlight) loads Claude Web, not Electron's default page: a tiny app
    // inside loads the checkout's desktop main, under the name 'claude-web' so app.getPath('userData') is unchanged
    const appDir = path.join(repo, BRANDED, 'Contents/Resources/app');
    const stub = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
    expect(stub.name).toBe('claude-web'); // the data folder stays ~/Library/Application Support/claude-web
    expect(stub.version).toBe('9.9.9'); // from the checkout's package.json, so the About box is right
    expect(stub.main).toBe('main.js');
    expect(fs.readFileSync(path.join(appDir, 'main.js'), 'utf8')).toMatch(/desktop.*dist.*main\.js/);
    // Resources/app -> up seven is the checkout, so it requires <checkout>/desktop/dist/main.js
    expect(path.resolve(appDir, '..', '..', '..', '..', '..', '..', '..', 'desktop/dist/main.js')).toBe(path.join(repo, 'desktop/dist/main.js'));
    // Electron's own bundle is left as it was
    expect(fs.readFileSync(path.join(repo, 'node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns'), 'utf8')).toBe('atom');
    const ino = fs.statSync(path.join(repo, BRANDED)).ino;
    run('brand');
    expect(fs.statSync(path.join(repo, BRANDED)).ino).toBe(ino);
    write('node_modules/electron/dist/version', '44.2.0');
    write('node_modules/electron/package.json', JSON.stringify({ name: 'electron', version: '44.2.0' }, null, 2));
    run('brand');
    expect(fs.statSync(path.join(repo, BRANDED)).ino).not.toBe(ino);
    expect(fs.readdirSync(path.join(repo, CACHE)).filter((f) => f.startsWith('app-bundle.'))).toEqual([]);
  });

  it('when the bundle cannot be made the app opens from Electron\'s own, as before', async () => {
    fs.rmSync(path.join(repo, 'node_modules/electron/dist/Electron.app/Contents/Info.plist'));
    run('build');
    const opened = path.join(root, 'opened');
    run('open', { CW_TEST_OPENED: opened });
    for (let i = 0; i < 30 && !fs.existsSync(opened); i++) await sleep(100);
    expect(fs.readFileSync(opened, 'utf8').trim()).toBe(`${repo} ${repo}/${ELECTRON} .`);
    expect(fs.existsSync(path.join(repo, BRANDED))).toBe(false);
    expect(fs.readdirSync(path.join(repo, CACHE)).filter((f) => f.startsWith('app-bundle'))).toEqual([]);
  });
});
