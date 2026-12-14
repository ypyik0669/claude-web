import { app, BrowserWindow, Menu, Tray, clipboard, Notification, dialog, shell, ipcMain, nativeImage, nativeTheme, powerSaveBlocker, protocol, screen, session, desktopCapturer, webContents } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { ServerHost } from './server-host';
import { KeepAwake } from './keep-awake';
import { autoUpdater } from 'electron-updater';
import { CHECK_EVERY_MS, FIRST_CHECK_MS, firstLine, isRequired, linuxPackage, macBundle, macPayload, macSelfUpdateBlocker, manualDownloadUrl, notesText, releaseFileUrl, releasePage, updateMode, type LinuxPackage, type MacBlocker, type ReleaseFile, type UpdateMode } from './update-policy';
import { MacSelfUpdate } from './mac-update';
import { execFileSync } from 'node:child_process';
import { captureGuest, drawGuest, hostedGuest } from './browser-capture';
import { guestCanSleep, watchGuestEdits } from './guest-sleep';
import { guestDebug, pageNavigated } from './guest-debug';
import { BROWSER_PARTITIONS, LOCAL_PARTITION, Downloads, browserPartition, cleanVp, clearBrowsingData, emulate, emulatedUa, endStuckPage, forgetGuest, guestKeyOf, importCookies, safeName } from './guest-tools';
import { geminiForget, geminiLogin, geminiRefresh } from './gemini-login';
import { cleanUserAgent } from './user-agent';
import { userAgentFor } from './sign-in-ua';
import os from 'node:os';
import { ZOOM_STEPS, cleanZoom, fitWindow, minWindow, nextZoom, scaleCaption, trafficLightY, zoomAsk, zoomLimit, type ZoomAsk } from './zoom';
import { getLocale, initLanguage, tr } from './i18n.js';
import { SCHEME, linkFromArgv, parseDeepLink, type DeepLink } from './deep-link';
import { menuItems } from './context-menu';
import { PendingPicks, SourceCache, displayMediaGrant, listSources, oneAtATime, type CapturePick } from './capture';
import { CrashGuard, allowNavigation, externalAllowed, sameOrigin, windowOpenAction } from './nav-guard';
import { FileGuard, guardSession } from './file-guard';
import { fromOurWindow, openablePath, type IpcAsker } from './ipc-guard';
import { clipboardReader, pastedFiles } from './clipboard-files';
import { LAST_PICK_FILE, dialogStart, readLastPick, saveLastPick } from './dialog-start';
import { CAFE_SCRIPT_URL, OPENING_SCHEME, fancyOpeningHtml, logoTarget, openingHold, openingHtml, openingLength, setOpeningNote } from './opening';
import { cafeScriptPath, chooseOpening, dataDir, groundOf, localDay, openingSettings, packFileUrl, packResponse, pickOpening, readMetaSettings, readWebEntry } from './opening-pack';

const isMac = process.platform === 'darwin';

/**
 * Apps launched from Finder / the Dock get launchd's minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin), so git, gh,
 * codex, gemini, ssh-agent helpers and a global npm are all "not found". Ask the user's login shell for its PATH
 * once, before the server is forked (the server and every session inherit it).
 */
function fixPosixPath() {
  if (process.platform === 'win32') return;
  const parts: string[] = [];
  try {
    const shellBin = process.env.SHELL || (isMac ? '/bin/zsh' : '/bin/bash');
    const out = execFileSync(shellBin, ['-ilc', 'printf "__CW_PATH__%s__CW_PATH__" "$PATH"'], { encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /__CW_PATH__(.*?)__CW_PATH__/s.exec(out);
    if (m) parts.push(...m[1].split(':'));
  } catch { /* shell missing or slow: fall back to the usual locations */ }
  const home = os.homedir();
  parts.push(...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin');
  process.env.PATH = [...new Set(parts.filter(Boolean))].join(':');
}
fixPosixPath();

// ---------- launch flags (read before `ready`): software rendering fallback ----------
const flagsFile = () => path.join(app.getPath('userData'), 'flags.json');
function readFlags(): { softwareRender?: boolean; gpuCrashes?: number; autoUpdate?: boolean; zoom?: number; /** 开场: the day the chosen opening last played (每天第一次) */ openingDay?: string } {
  try { return JSON.parse(fs.readFileSync(flagsFile(), 'utf8')); } catch { return {}; }
}
function writeFlags(f: Record<string, unknown>) {
  try { fs.writeFileSync(flagsFile(), JSON.stringify({ ...readFlags(), ...f })); } catch { /* ignore */ }
}
if (readFlags().softwareRender || process.argv.includes('--software-render')) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
}

const APP_NAME = 'Claude Web';
const wins = new Map<string, BrowserWindow>(); // winId -> window ("main" is the first one)
let tray: Tray | null = null;
let pendingCount = 0;
let quitting = false;
// bg: the shell ground (a new window's background before its page paints); overlay: what the caption buttons are painted
// on — transparent on Windows, so they float over the top-right card and its rounded corner (verified on Windows 11,
// Electron 44); Linux has not been verified and gets the card's own colour
/**
 * The caption buttons' area is as tall as the row under them, from the window's top edge: the 8px shell gap + a 52px
 * head row until the page says otherwise (a 40px bar with the workbench tools; no gap on Linux) — so the glyphs line up
 * with that row's own icons. The page keeps its right end clear (styles.css, 158px: 20px of air before −).
 */
const CAPTION_H = process.platform === 'linux' ? 52 : 60;
// the page reports the height in the window's pixels (its row × the zoom factor): 50% of a bar … 300% of a head row
const captionH = (h: unknown) => (typeof h === 'number' && Number.isFinite(h) ? Math.min(260, Math.max(20, Math.round(h))) : 0);
/** `height` 0: no page has reported yet — the default row at the current zoom (`captionNow`). */
let titleBar = { bg: '', fg: '', overlay: '', height: 0 };
const overlayDefault = (dark: boolean) => (process.platform === 'win32' ? '#00000000' : dark ? '#1b1a18' : '#fefdfc');
let gpuCrashes = 0;
/** What the renderer's update prompt and settings page show (web: features/update/model.ts). */
type UpdateState = { status: string; mode: UpdateMode; version?: string; percent?: number; error?: string; notes?: string; required?: boolean; url?: string; page?: string; why?: string };
const UPDATE_REPO = 'ypyik0669/claude-web'; // electron-builder.yml `publish`
/** The .app this Mac app runs from, and why it cannot replace it (null: it can; see mac-update.ts). */
const macApp = isMac ? macBundle(process.execPath) : null;
const macBlock: MacBlocker | null = isMac ? macSelfUpdateBlocker({ packaged: app.isPackaged, bundle: macApp, writable: canWrite(macApp) }) : null;
function canWrite(bundle: string | null): boolean {
  if (!bundle) return false;
  try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); fs.accessSync(bundle, fs.constants.W_OK); return true; } catch { return false; }
}
let updateState: UpdateState = { status: 'idle', mode: updateMode(process.platform, process.env, isMac && !macBlock) };
/** Linux: the AppImage or the deb this build runs from — the file its update prompt offers (update-policy.ts linuxPackage). */
const linuxPkg: LinuxPackage | undefined = process.platform === 'linux' ? linuxPackage(process.env, readText(path.join(process.resourcesPath, 'package-type'))) : undefined;
function readText(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}
let macUpdate: MacSelfUpdate | null = null;
const host = new ServerHost();
/** What a file:// page may load in the built-in browser (file-guard.ts): only the tab the app opened on it, nothing it asks for. */
const fileGuard = new FileGuard();
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

// ---------- single instance ----------
// every page this app loads (the built-in browser above all) says it is the Chrome it is built from: see user-agent.ts
// — except Google's sign-in, which only lets Electron's own user agent in (sign-in-ua.ts)
const HONEST_UA = app.userAgentFallback;
app.userAgentFallback = cleanUserAgent(app.userAgentFallback);
/** The user agent a built-in browser page loads `url` with: Google's sign-in its own, a tab drawn as a phone / tablet that one's (guest-tools.ts), else the cleaned one. */
const guestUa = (guestId: number, url: string) => userAgentFor(url, HONEST_UA, emulatedUa(guestId) ?? app.userAgentFallback);
/** The built-in browser's downloads (guest-tools.ts): into the Downloads folder, reported to the window of the page. */
const downloads = new Downloads(() => {
  // the system's Downloads folder; where Windows cannot say (a profile without the known folder), ~/Downloads
  try { return app.getPath('downloads'); } catch {
    const dir = path.join(os.homedir(), 'Downloads');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
}, (p) => fs.existsSync(p));

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => { showWindow(wins.get('main') ?? focusedWin()); const l = linkFromArgv(argv); if (l) takeLink(l); });
}

// ---------- 深链接 (deep-link.ts) ----------
// The page asks for the waiting link when it is ready (desktop:deepLink:take) and on every nudge after that — a link
// can arrive before the server is up or the page has loaded, and must not be lost or opened twice.
let pendingLink: DeepLink | null = null;
function takeLink(raw: string, nudge = true) {
  const link = parseDeepLink(raw, (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });
  if (!link) return;
  pendingLink = link;
  if (!nudge) return;
  const m = wins.get('main');
  if (m && !m.isDestroyed()) { showWindow(m); m.webContents.send('desktop:deepLink'); }
}
// only the installed app claims the scheme: a dev run (`electron desktop/dist/main.js`) would point the system's
// claude-web:// links at itself and take them from the installed one
if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME);
// macOS hands links over as an event (also the one that launched the app, before ready)
app.on('open-url', (e, url) => { e.preventDefault(); takeLink(url); });
// the link that started the app: kept until the page takes it (no window exists yet)
{ const l = linkFromArgv(process.argv); if (l) takeLink(l, false); }

function iconPath() {
  const p = app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.resolve(__dirname, '../build/icon.png');
  return fs.existsSync(p) ? p : undefined;
}

interface Bounds { x?: number; y?: number; width?: number; height?: number; maximized?: boolean }
interface WinState { v: 2; windows: Record<string, Bounds> }

function loadState(): WinState {
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (j && j.v === 2 && j.windows) return j;
    // v1: a single window's bounds
    return { v: 2, windows: { main: j ?? {} } };
  } catch {
    return { v: 2, windows: {} };
  }
}
function saveState() {
  const st: WinState = { v: 2, windows: {} };
  for (const [id, w] of wins) if (!w.isDestroyed()) st.windows[id] = { ...w.getBounds(), maximized: w.isMaximized() };
  try { fs.writeFileSync(stateFile(), JSON.stringify(st)); } catch { /* ignore */ }
}

/** The window to talk to: focused one, else main, else any. */
function focusedWin(): BrowserWindow | null {
  const f = BrowserWindow.getFocusedWindow();
  if (f && !f.isDestroyed()) return f;
  const m = wins.get('main');
  if (m && !m.isDestroyed()) return m;
  for (const w of wins.values()) if (!w.isDestroyed()) return w;
  return null;
}
function liveWins() { return [...wins.entries()].filter(([, w]) => !w.isDestroyed()); }

function showWindow(w: BrowserWindow | null = focusedWin()) {
  if (!w) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

function windowUrl(base: string, winId: string) {
  const u = new URL(base);
  u.searchParams.set('win', winId);
  return u.toString();
}

// ---------- 开场动画 (opening.ts: the pages; opening-pack.ts: which one, its pack's files) ----------
// the built-in packs travel with the app (electron-builder extraResources), the user's are in <data dir>/openings
const builtinOpenings = () => (app.isPackaged ? path.join(process.resourcesPath, 'openings') : path.resolve(__dirname, '../openings'));
const openingRoots = () => [builtinOpenings(), path.join(dataDir(), 'openings')];
// 网吧开门's script (three.js and the cafe scene) is part of the web app's build (web/vite.opening.config.ts)
const webDistDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'app.asar', 'web', 'dist') : path.resolve(__dirname, '../../web/dist'));
// the opening page (a data: URL) plays the pack's film from here: a scheme of our own, streamed, seekable (Range)
protocol.registerSchemesAsPrivileged([{ scheme: OPENING_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }]);

/**
 * This start's opening, decided once before the main window opens. `lengthMs`: until its wordmark waits (fancy).
 * `webHtml`: a web pack's page, handed to the opening page when it asks (`desktop:opening:pack`).
 */
interface Opening { page: 'fancy' | 'classic' | 'still'; html?: string; lengthMs: number; ground: string; dark: boolean; webHtml?: string | null }
let opening: Opening | null = null;
/** the server is up: a fancy opening waits for it at its last frame (`desktop:opening:wait`) */
let serverUp: () => void = () => {};
const serverUpP = new Promise<void>((r) => { serverUp = r; });
/** a fancy opening has played to its end (or was skipped) and handed over (`desktop:opening:done`) */
let openingDone: () => void = () => {};
const openingDoneP = new Promise<void>((r) => { openingDone = r; });
/** the opening's sound button: the app page writes it into the settings once it is in (`desktop:opening:prefs`) */
let openingPrefs: { sound?: boolean } = {};

/**
 * 设置 › 外观 › 开场和背景, read from meta.json (the server is not up yet): the chosen opening on every start or the
 * day's first (default: Claude Web 娘, each day's first start), else the classic one; a pack that is gone → 点火.
 */
function decideOpening(hidden: boolean): Opening {
  const settings = readMetaSettings();
  const o = openingSettings(settings);
  const today = localDay(new Date());
  const { ground, dark } = groundOf(settings['ui.theme'], nativeTheme.shouldUseDarkColors);
  const pick = pickOpening({ when: o.when, today, lastDay: readFlags().openingDay, hidden });
  if (pick.markDay) writeFlags({ openingDay: today });
  if (pick.show !== 'fancy') return { page: pick.show, lengthMs: 0, ground, dark };
  // a drawn scene, the cafe (its script built), a video / web pack — or 点火 when what was chosen cannot play
  const choice = chooseOpening(o.pack, { roots: openingRoots(), cafeScript: cafeScriptPath(webDistDir()) });
  const pack = 'pack' in choice ? choice.pack : null;
  const webHtml = pack?.kind === 'web' ? readWebEntry(pack) : null;
  const kind = pack?.kind === 'web' && !webHtml ? 'ignite' : choice.kind;
  const why = 'why' in choice && choice.why ? choice.why : pack?.kind === 'web' && !webHtml ? `pack ${pack.id}: its page is unreadable or over 8 MB` : '';
  const html = fancyOpeningHtml({
    kind, lang: getLocale() === 'zh' ? 'zh' : 'en', title: APP_NAME, full: o.full, sound: o.sound,
    reduced: settings['ui.reduceMotion'] === true, ground, dark,
    video: pack?.kind === 'video' ? { intro: packFileUrl(pack.id, pack.intro), logoAt: pack.logoAt, shortFrom: pack.shortFrom, maxSeconds: pack.maxSeconds } : undefined,
    // the page asks for it (desktop:opening:pack): a data: URL that carried it could pass Chromium's 2 MB URL limit
    web: kind === 'web' && pack?.kind === 'web' ? { html: null, maxSeconds: pack.maxSeconds } : undefined,
    cafe: kind === 'cafe' ? { src: CAFE_SCRIPT_URL, sign: tr('Claude 网吧'), room: tr('包间') } : undefined,
    text: { skip: tr('点一下跳过'), waiting: tr('正在启动…'), soundOn: tr('开声音'), soundOff: tr('关声音'), tap: tr('点一下播放') },
    target: logoTarget(process.platform),
  });
  mainLog(`[opening] ${kind}${pack ? ` ${pack.id}` : ''} ${o.full ? 'full' : 'short'}${why ? ` (${why})` : ''}`);
  const times = pack?.kind === 'video' ? pack : pack?.kind === 'web' ? { maxSeconds: pack.maxSeconds } : {};
  return { page: 'fancy', html, lengthMs: openingLength({ kind, full: o.full, ...times }), ground, dark, webHtml: kind === 'web' ? webHtml : null };
}

/**
 * What the main window shows while the server starts: a cold start is seconds (the packaged server, the first
 * scan of ~/.claude), and a window that only appears once the page has rendered reads as「打不开」— a second launch
 * from the Start menu in that time found no window to show either.
 */
function splashUrl(dark: boolean, note = ''): string {
  const html = opening?.page === 'fancy' && opening.html
    ? opening.html
    : openingHtml({ dark: opening ? opening.dark : dark, lang: getLocale() === 'zh' ? 'zh' : 'en', title: APP_NAME, note, waiting: tr('正在启动…'), still: opening?.page === 'still' });
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/** What a window shows after its page crashed three times in a minute: no reload loop; the conversations run on in the server. */
function crashUrl(dark: boolean, appUrl: string): string {
  const [bg, fg, mut] = dark ? ['#12110f', '#c4c2be', '#868480'] : ['#f7f6f2', '#47433f', '#7f7b77'];
  const html = `<!doctype html><html lang="${getLocale() === 'zh' ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><title>${APP_NAME}</title><style>`
    + `html,body{height:100%;margin:0;background:${bg};color:${fg};font:14px "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",system-ui,sans-serif}`
    + `body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;-webkit-app-region:drag}`
    + `.s{color:${mut};max-width:420px;text-align:center;line-height:1.6}a{-webkit-app-region:no-drag;color:inherit;border:1px solid ${mut};border-radius:8px;padding:6px 14px;text-decoration:none}`
    + `</style></head><body><div>${tr('页面连续出错')}</div><div class="s">${tr('对话还在后台运行，不受影响。')}</div>`
    + `<a href="${appUrl.replace(/"/g, '&quot;')}">${tr('重新加载')}</a></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * `url` null: the window opens at once on the splash; the caller loads the app into it once the server is up.
 * `hidden`: not shown when ready (the startup windows of a --hidden launch — the login item; tray / a second launch shows them).
 */
function createWindow(url: string | null, winId = 'main', bounds?: Bounds, hidden = false): BrowserWindow {
  const st = bounds ?? loadState().windows[winId] ?? {};
  const dark = nativeTheme.shouldUseDarkColors;
  // 界面缩放: the page is drawn this many times as big; the smallest window grows with it (zoom.ts)
  const z = currentZoom();
  const min = minWindow(z);
  const win = new BrowserWindow({
    width: Math.max(st.width ?? 1400, min.width),
    height: Math.max(st.height ?? 900, min.height),
    x: st.x,
    y: st.y,
    minWidth: min.width,
    minHeight: min.height,
    title: APP_NAME,
    icon: iconPath(),
    backgroundColor: titleBar.bg || (dark ? '#12110f' : '#f7f6f2'),
    titleBarStyle: 'hidden',
    // macOS keeps its own traffic lights (left, see `html.mac` in styles.css; y centres them in the 52px top rows);
    // elsewhere the page draws its own compact buttons (ui/WindowControls.tsx): the native overlay's are 46px wide
    // and as tall as the whole head row, and their hover block can't be made smaller
    ...(isMac ? { trafficLightPosition: { x: 14, y: trafficLightY(z) } } : {}),
    show: false,
    // webviewTag powers the in-app browser tile; each <webview> declares its own partition and denies popups (and keeps
    // its own zoom: only our pages are zoomed)
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false, webviewTag: true, zoomFactor: z, additionalArguments: [`--cw-win=${winId}`] },
  });
  wins.set(winId, win);
  // the factor is kept per host by Chromium, and the splash has none: say it again once a page is in
  win.webContents.on('dom-ready', () => applyZoom(win));
  if (st.maximized) win.maximize();
  win.once('ready-to-show', () => { if (!hidden) win.show(); });
  win.on('resize', saveState);
  win.on('move', saveState);
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) {
    win.on(ev as 'maximize', () => { if (!win.isDestroyed()) win.webContents.send('desktop:maximized', win.isMaximized() || win.isFullScreen()); });
  }
  win.on('close', (e) => {
    if (quitting) return;
    const visible = liveWins().filter(([, w]) => w.isVisible());
    if (winId !== 'main' || visible.length > 1) {
      // secondary window (or main while others stay): really close; its groups are lost unless migrated first
      wins.delete(winId);
      saveState();
      return;
    }
    e.preventDefault();
    // last visible window: hide to the tray (default) or quit, per the user's setting
    void getSetting(win, 'ui.closeToTray', true).then((tray) => { if (tray) win.hide(); else void requestQuit(); });
  });
  win.on('closed', () => { if (wins.get(winId) === win) wins.delete(winId); });
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    // windowOpenAction: the app page with only a `#hash` added (a middle click on an in-page anchor) → deny, not a window
    const act = windowOpenAction(target, host.info?.url);
    if (act === 'app-window') {
      // window.open of the app page (browser-style "new window"): give it a real id and our preload
      const id = `w${Date.now().toString(36)}`;
      createWindow(windowUrl(target, id), id);
    } else if (act === 'external') void shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => {
    if (allowNavigation(target, host.info?.url)) return;
    e.preventDefault();
    // a page link that got past the page's own handler still opens outside; anything else (a file, a path on the
    // app's own address) is not a page to show here
    if (/^https?:/i.test(target) && !sameOrigin(target, host.info?.url)) void shell.openExternal(target);
  });
  const crashes = new CrashGuard();
  const recover = () => {
    const base = host.info?.url;
    if (!base || win.isDestroyed()) return;
    const next = crashes.hit();
    if (next === 'ignore') return; // stopped on the notice page: a renderer that dies on every start is not loaded again
    if (next === 'stop') { void win.loadURL(crashUrl(nativeTheme.shouldUseDarkColors, windowUrl(base, winId))); return; }
    const u = new URL(windowUrl(base, winId));
    u.searchParams.set('recovered', '1');
    void win.loadURL(u.toString());
  };
  // why it went goes into main.log (oom / crashed / killed…): the page reloading is all the user sees of it
  win.webContents.on('render-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') { mainLog(`renderer gone: ${d.reason} (exit ${d.exitCode})`); recover(); } });
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    // -3 = ABORTED (a navigation we cancelled ourselves); only the app page's own load counts
    if (isMainFrame && code !== -3 && sameOrigin(url, host.info?.url)) recover();
  });
  // the app page is in again after the stop (重新加载 on the notice page, or the server's restart reloaded it): recovery
  // starts over. Not on the reloads recovery makes itself — that would clear the count and let it loop
  win.webContents.on('did-finish-load', () => {
    if (crashes.stopped && allowNavigation(win.webContents.getURL(), host.info?.url)) crashes.reset();
  });
  // the built-in browser's pages: strip our preload off the guest page. A <webview> blocks window.open in the page
  // itself unless popups are allowed (its `allowpopups` attribute) — a link that opens a new window then does
  // nothing at all, and the handler below is never asked (found in the packaged app, 2026-10-10). So they are
  // allowed here for every guest, and the handler turns each one into a tab: no window is ever created.
  win.webContents.on('will-attach-webview', (_e, prefs, params) => {
    delete (prefs as { preload?: string }).preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    (prefs as { disablePopups?: boolean }).disablePopups = false;
    // the guest's profile gets the file: guard before its first request. A <webview> naming no profile would run in
    // the app's own session (and put the guard on it): every one of ours names one, so such a tag is not attached
    const partition = params.partition || (prefs as { partition?: string }).partition || '';
    if (!partition) { _e.preventDefault(); mainLog('a <webview> with no partition was not attached'); return; }
    guardSession(session.fromPartition(partition), fileGuard);
    // a tab that opens straight onto Google's sign-in starts loading before did-attach-webview below: it is born
    // with the user agent the sign-in takes (sign-in-ua.ts)
    if (params.src && userAgentFor(params.src, HONEST_UA, app.userAgentFallback) === HONEST_UA) params.useragent = HONEST_UA;
  });
  win.webContents.on('did-attach-webview', (_e, guest) => {
    if (guest.session !== session.defaultSession) guardSession(guest.session, fileGuard);
    downloads.watch(guest.session);
    watchGuestEdits(guest);
    const guestId = guest.id;
    guest.once('destroyed', () => { fileGuard.forget(guestId); forgetGuest(guestId); });
    // a new page (main frame, not an in-page hash / history change): the old one's console and requests go
    guest.on('did-navigate', () => pageNavigated(guestId));
    // Ctrl/Cmd+F and Ctrl/Cmd + = / - / 0 pressed in the page belong to the panel (find, this tab's zoom) — and not to
    // the menu's accelerators, which would zoom the app (guest-tools.ts guestKeyOf)
    guest.on('before-input-event', (e, input) => {
      const key = guestKeyOf(input, isMac);
      if (!key || win.isDestroyed()) return;
      e.preventDefault();
      win.webContents.send('desktop:guestKey', { id: guestId, key });
    });
    // a page's new window is a new tab of this window's built-in browser (features/browser/BrowserPanel.tsx)
    guest.setWindowOpenHandler(({ url: target, disposition }) => {
      if (/^https?:/.test(target) && !win.isDestroyed()) win.webContents.send('desktop:browserPopup', { id: guestId, url: target, background: disposition === 'background-tab' });
      return { action: 'deny' };
    });
    // Google's sign-in pages get Electron's own user agent, everything else the cleaned one (sign-in-ua.ts). Going
    // in, the request and the page's `navigator.userAgent` must both say it, and Electron applies a new one
    // differently by moment (measured, Electron 44):
    //  - a redirect: setUserAgent makes Electron restart the load itself, from where it began, with it (-3, which the
    //    tab does not show as a failure);
    //  - a page's own navigation (a link, a script): setUserAgent in will-navigate reloads the page that is there and
    //    drops the navigation, and in did-start-navigation leaves a -2 error card — so it is cancelled and loaded anew;
    //  - any other load (the address bar on a tab that has a page): setUserAgent only reaches the page's script, the
    //    request already went with the old one — so that load is restarted.
    // Coming out is never a restart (that would repeat the sign-in's last step, maybe a POST, without it): the
    // redirect back to the site keeps the honest one, and the next load anywhere else just goes back to the cleaned
    // one — its first request still with the honest one, which no site minds.
    guest.on('will-navigate', (e) => {
      if (userAgentFor(e.url, HONEST_UA, app.userAgentFallback) !== HONEST_UA || guest.getUserAgent() === HONEST_UA) return;
      e.preventDefault();
      guest.setUserAgent(HONEST_UA);
      void guest.loadURL(e.url).catch(() => { /* replaced, or the tab closed */ });
    });
    guest.on('did-start-navigation', (e) => {
      if (!e.isMainFrame || e.isSameDocument) return;
      const ua = guestUa(guestId, e.url);
      if (guest.getUserAgent() === ua) return;
      guest.setUserAgent(ua);
      if (ua === HONEST_UA) void guest.loadURL(e.url).catch(() => { /* replaced, or the tab closed */ });
    });
    guest.on('will-redirect', (e) => {
      if (e.isMainFrame && userAgentFor(e.url, HONEST_UA, app.userAgentFallback) === HONEST_UA && guest.getUserAgent() !== HONEST_UA) guest.setUserAgent(HONEST_UA);
    });
    attachContextMenu(guest, win);
  });
  attachContextMenu(win.webContents, win);
  win.on('focus', () => { pendingCount = 0; updateBadge(); });
  void win.loadURL(url ? windowUrl(url, winId) : splashUrl(dark));
  return win;
}

/**
 * The right-click menu (context-menu.ts decides what is in it) for one of our pages or a built-in browser page
 * (`wc`) shown in `win`. Our own menus preventDefault() the DOM event, and then this event never fires — see
 * context-menu.ts. The edit items call `wc` directly rather than menu roles: a role acts on whatever has focus,
 * which for a <webview> page is not always the page that was clicked.
 */
function attachContextMenu(wc: Electron.WebContents, win: BrowserWindow) {
  wc.on('context-menu', (_e, params) => {
    const items = menuItems(params);
    if (!items.length || win.isDestroyed()) return;
    const template = items.map((it): Electron.MenuItemConstructorOptions => {
      switch (it.type) {
        case 'separator': return { type: 'separator' };
        case 'edit': return { label: it.label, enabled: it.enabled, click: () => { if (!wc.isDestroyed()) wc[it.role](); } };
        case 'replace': return { label: it.label, click: () => wc.replaceMisspelling(it.word) };
        case 'addWord': return { label: it.label, click: () => wc.session.addWordToSpellCheckerDictionary(it.word) };
        case 'quote': return { label: it.label, click: () => { if (!win.isDestroyed()) win.webContents.send('desktop:quoteSelection', it.text); } };
        case 'copyLink': return { label: it.label, click: () => clipboard.writeText(it.url) };
        case 'copyImage': return { label: it.label, click: () => wc.copyImageAt(params.x, params.y) };
      }
    });
    Menu.buildFromTemplate(template).popup({ window: win });
  });
}

function updateBadge() {
  const m = wins.get('main');
  if (process.platform === 'win32' && m && !m.isDestroyed()) {
    if (pendingCount > 0) {
      const img = badgeImage(pendingCount);
      m.setOverlayIcon(img, tr('{pendingCount} 个待处理', { pendingCount }));
    } else m.setOverlayIcon(null, '');
  }
  if (isMac) app.dock?.setBadge(pendingCount > 0 ? String(pendingCount) : '');
  tray?.setToolTip(pendingCount > 0 ? tr('{APP_NAME} · {pendingCount} 个待处理', { APP_NAME, pendingCount }) : APP_NAME);
}

function badgeImage(n: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="#eb7f3b"/><text x="16" y="22" font-size="18" font-family="Segoe UI,Arial" font-weight="700" fill="#fff" text-anchor="middle">${n > 9 ? '9+' : n}</text></svg>`;
  return nativeImage.createFromDataURL('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
}

function sendCommand(id: string) {
  const w = focusedWin();
  showWindow(w);
  w?.webContents.send('desktop:command', id);
}
function broadcast(channel: string, arg: unknown) {
  for (const [, w] of liveWins()) w.webContents.send(channel, arg);
}

// ---------- 界面缩放 (zoom.ts): one factor for every window, remembered in flags.json ----------
// Electron's own zoomIn / zoomOut roles would do the zooming, but they forget it at the next start, want Ctrl+Shift+=
// for "in", and leave the caption buttons, the traffic lights and the smallest window where they were.
let zoom = 1;
let zoomRead = false;
/** The work area of the screen a window is on (the primary screen without one). Only after `ready`. */
function workAreaOf(w?: BrowserWindow | null) {
  return (w && !w.isDestroyed() ? screen.getDisplayMatching(w.getBounds()) : screen.getPrimaryDisplay()).workArea;
}
/** The factor in use. Read once, when the first window is made: what the screen can take is only known after `ready`. */
function currentZoom(): number {
  if (!zoomRead) {
    zoomRead = true;
    zoom = cleanZoom(readFlags().zoom, zoomLimit(workAreaOf(null)));
  }
  return zoom;
}
/** The caption buttons' height: what the page reported, or the default row at this zoom until one has. */
const captionNow = () => titleBar.height || Math.round(CAPTION_H * currentZoom());
const zoomInfo = (w?: BrowserWindow | null) => ({ zoom: currentZoom(), max: zoomLimit(workAreaOf(w)), min: ZOOM_STEPS[0] as number, steps: [...ZOOM_STEPS] as number[] });
/** Everything of one window that follows the factor: the page, the smallest size (and the size, if now under it), the traffic lights. */
function applyZoom(w: BrowserWindow) {
  const z = currentZoom();
  try {
    if (Math.abs(w.webContents.getZoomFactor() - z) > 0.001) w.webContents.setZoomFactor(z);
    const min = minWindow(z);
    w.setMinimumSize(min.width, min.height);
    if (!w.isMaximized() && !w.isFullScreen()) {
      const to = fitWindow(w.getBounds(), min, workAreaOf(w));
      if (to) w.setBounds(to);
    }
    if (isMac) w.setWindowButtonPosition({ x: 14, y: trafficLightY(z) });
  } catch { /* a window on its way out */ }
}
/**
 * A request from the menu (its accelerators) or from a page (设置 → 外观, the command palette). Every window is told
 * the outcome, changed or not — the focused one says it (「界面缩放 125%」, or that this is as far as it goes).
 */
function setZoom(ask: ZoomAsk, from: BrowserWindow | null = focusedWin()) {
  const prev = currentZoom();
  const max = zoomLimit(workAreaOf(from));
  const next = nextZoom(prev, ask, max);
  const changed = next !== prev;
  if (changed) {
    zoom = next;
    writeFlags({ zoom });
    // until the pages report their rows again (they do, on the change): the same row, as big as it is now drawn
    if (titleBar.height) titleBar.height = captionH(scaleCaption(titleBar.height, prev, next));
    for (const [, w] of liveWins()) {
      applyZoom(w);
    }
    mainLog(`[zoom] ${Math.round(next * 100)}%`);
  }
  const info = { zoom, max, min: ZOOM_STEPS[0] as number, steps: [...ZOOM_STEPS] as number[] };
  broadcast('desktop:zoom', { ...info, changed, ask: typeof ask === 'number' ? 'set' : ask });
  return info;
}

// Accelerators mirror web/src/features/workbench/shortcuts.ts (desktop column); labels use the same user words as
// its `label`s and web/src/ui/terms.ts (对话 / 分屏 / 标签页 / 右侧面板 / 步骤视图 — never 会话 / 窗格 / 停靠 / 轨迹).
function buildMenu() {
  const cmd = (label: string, accelerator: string | undefined, id: string): Electron.MenuItemConstructorOptions => ({ label, accelerator, click: () => sendCommand(id) });
  const template: Electron.MenuItemConstructorOptions[] = [
    // macOS: the first menu is always the app menu (About / Hide / Quit); Quit goes through the exit guard
    ...(isMac ? [{
      label: APP_NAME,
      submenu: [
        { role: 'about' }, { type: 'separator' },
        { label: tr('设置…'), accelerator: 'Cmd+,', click: () => sendCommand('settings') },
        { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' },
        { label: tr('退出 {APP_NAME}', { APP_NAME }), accelerator: 'Cmd+Q', click: () => void requestQuit() },
      ],
    } as Electron.MenuItemConstructorOptions] : []),
    {
      label: tr('对话'),
      submenu: [
        cmd(tr('新对话'), 'CmdOrCtrl+N', 'new'),
        cmd(tr('命令面板'), 'CmdOrCtrl+K', 'palette'),
        cmd(tr('搜索对话'), 'CmdOrCtrl+P', 'palette'),
        cmd(tr('搜索文件'), 'CmdOrCtrl+Shift+F', 'files.search'),
        { type: 'separator' },
        cmd(tr('中断当前轮'), 'CmdOrCtrl+Shift+C', 'interrupt'),
        // ⇧⌘Q is macOS's own Log Out (the Apple menu takes it before any app): Control there
        cmd(tr('结束当前对话的进程'), isMac ? 'Ctrl+Shift+Q' : 'CmdOrCtrl+Shift+Q', 'close'),
        ...(isMac ? [] : [{ type: 'separator' }, { label: tr('退出'), accelerator: 'CmdOrCtrl+Q', click: () => void requestQuit() }] as Electron.MenuItemConstructorOptions[]),
      ],
    },
    {
      label: tr('工作台'),
      submenu: [
        cmd(tr('新分组'), 'CmdOrCtrl+T', 'group.new'),
        cmd(tr('关闭分组'), 'CmdOrCtrl+Shift+W', 'group.close'),
        cmd(tr('重命名分组'), 'F2', 'group.rename'),
        cmd(tr('下一个分组'), 'Ctrl+Tab', 'group.next'),
        cmd(tr('上一个分组'), 'Ctrl+Shift+Tab', 'group.prev'),
        // Ctrl+Alt (Ctrl 1–5 are the right panel's since redesign 2026-11); the page takes the key itself (App.tsx), shown only here
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ ...cmd(tr('跳到分组 {n}', { n }), `CmdOrCtrl+Alt+${n}`, `group.jump.${n - 1}`), registerAccelerator: false, visible: n <= 3 })),
        { type: 'separator' },
        cmd(tr('向右分屏'), 'CmdOrCtrl+D', 'pane.splitRight'),
        cmd(tr('向下分屏'), 'CmdOrCtrl+Shift+D', 'pane.splitDown'),
        cmd(tr('关闭标签页（最后一个则关掉这个分屏）'), 'CmdOrCtrl+W', 'tile.close'),
        cmd(tr('放大 / 还原分屏'), 'CmdOrCtrl+Shift+Enter', 'pane.zoom'),
        cmd(tr('下一个分屏'), 'CmdOrCtrl+Alt+Right', 'pane.next'),
        cmd(tr('上一个分屏'), 'CmdOrCtrl+Alt+Left', 'pane.prev'),
        ...[1, 2, 3, 4, 5, 6].map((n) => ({ ...cmd(tr('跳到分屏 {n}', { n }), `Alt+${n}`, `pane.jump.${n - 1}`), visible: n <= 2 })),
        { type: 'separator' },
        cmd(tr('新标签页'), 'CmdOrCtrl+Shift+T', 'tile.new'),
        cmd(tr('下一个标签页'), 'CmdOrCtrl+PageDown', 'tile.next'),
        cmd(tr('上一个标签页'), 'CmdOrCtrl+PageUp', 'tile.prev'),
        { type: 'separator' },
        cmd(tr('在新窗口打开当前分组'), 'CmdOrCtrl+Shift+N', 'window.new'),
      ],
    },
    {
      label: tr('视图'),
      submenu: [
        cmd(tr('侧栏'), 'CmdOrCtrl+B', 'sidebar'),
        cmd(tr('对话 / 步骤视图'), 'Alt+J', 'tab'),
        { type: 'separator' },
        cmd(tr('右侧面板'), 'CmdOrCtrl+J', 'dock.toggle'),
        cmd(tr('右侧面板收成图标栏'), 'CmdOrCtrl+Shift+J', 'dock.minimize'),
        cmd(tr('总览（Mission Control）'), 'CmdOrCtrl+Shift+M', 'panel.mission'),
        // the right panel's five, in the order of the conversation header's tools (redesign 2026-11): Ctrl 1–5
        cmd(tr('任务面板'), 'CmdOrCtrl+1', 'panel.tasks'),
        cmd(tr('终端面板'), 'CmdOrCtrl+2', 'panel.terminal'),
        cmd(tr('改动面板'), 'CmdOrCtrl+3', 'panel.files'),
        cmd(tr('浏览器面板'), 'CmdOrCtrl+4', 'panel.browser'),
        cmd(tr('文件面板'), 'CmdOrCtrl+5', 'panel.explorer'),
        cmd(tr('用量'), undefined, 'panel.usage'),
        ...(isMac ? [] : [cmd(tr('设置'), 'CmdOrCtrl+,', 'settings')]),
        { ...cmd(tr('终端'), 'CmdOrCtrl+`', 'panel.terminal'), visible: false },
        { type: 'separator' },
        cmd(tr('键盘快捷键'), 'F1', 'shortcuts'),
        { role: 'togglefullscreen' },
        { type: 'separator' },
        // 界面缩放 — ours, not the zoomIn / zoomOut roles (see setZoom). `=` is the key itself; `Plus` is it with Shift,
        // and the keypad has its own names
        { label: tr('放大界面'), accelerator: 'CmdOrCtrl+=', click: () => void setZoom('in') },
        { label: tr('缩小界面'), accelerator: 'CmdOrCtrl+-', click: () => void setZoom('out') },
        { label: tr('还原界面大小'), accelerator: 'CmdOrCtrl+0', click: () => void setZoom('reset') },
        ...([['CmdOrCtrl+Plus', 'in'], ['CmdOrCtrl+numadd', 'in'], ['CmdOrCtrl+numsub', 'out'], ['CmdOrCtrl+num0', 'reset']] as const)
          .map(([accelerator, ask]): Electron.MenuItemConstructorOptions => ({ label: tr('界面缩放（{accelerator}）', { accelerator }), accelerator, visible: false, click: () => void setZoom(ask) })),
        { type: 'separator' },
        { role: 'reload' }, { role: 'toggleDevTools' },
      ],
    },
    {
      // 前往 (the official app's Go menu): back / forward through the conversations looked at (web nav-history.ts).
      // Alt+←/→ is the page's own key on Windows / Linux (shown, not registered: it would fire twice); ⌘[ / ⌘] on macOS
      label: tr('前往'),
      submenu: [
        { label: tr('后退'), accelerator: isMac ? 'Cmd+[' : 'Alt+Left', registerAccelerator: isMac, click: () => sendCommand('nav.back') },
        { label: tr('前进'), accelerator: isMac ? 'Cmd+]' : 'Alt+Right', registerAccelerator: isMac, click: () => sendCommand('nav.forward') },
        { type: 'separator' },
        cmd(tr('搜索对话'), undefined, 'palette'),
        cmd(tr('设置'), undefined, 'settings'),
      ],
    },
    {
      label: tr('编辑'),
      submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }],
    },
    ...(isMac ? [{ label: tr('窗口'), role: 'windowMenu' } as Electron.MenuItemConstructorOptions] : []),
    {
      label: tr('帮助'),
      submenu: [
        { label: tr('打开数据目录'), click: () => void shell.openPath(app.getPath('userData')) },
        { label: tr('在浏览器中打开'), click: () => host.info && void shell.openExternal(host.info.url) },
        { label: tr('版本 {getVersion}', { getVersion: app.getVersion() }), enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * macOS: the menu bar wants a template image (black strokes on clear; the system tints it for a light or dark menu bar,
 * and picks @2x on a Retina screen) — the coloured app icon squeezed to 18 px was a black blob there.
 */
function macTrayImage(): Electron.NativeImage | null {
  const p = app.isPackaged ? path.join(process.resourcesPath, 'trayTemplate.png') : path.resolve(__dirname, '../build/trayTemplate.png');
  if (!fs.existsSync(p)) return null;
  const img = nativeImage.createFromPath(p);
  if (img.isEmpty()) return null;
  img.setTemplateImage(true);
  return img;
}

function buildTray() {
  const ip = iconPath();
  const img = (isMac && macTrayImage()) || (ip ? nativeImage.createFromPath(ip).resize({ width: isMac ? 18 : 16, height: isMac ? 18 : 16 }) : badgeImage(0));
  tray = new Tray(img);
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: tr('打开'), click: () => showWindow(wins.get('main') ?? focusedWin()) },
    { label: tr('新对话'), click: () => sendCommand('new') },
    { type: 'separator' },
    { label: tr('退出'), click: () => void requestQuit() },
  ]));
  // macOS opens the context menu on click by itself; a click handler there would fight it
  if (!isMac) tray.on('click', () => showWindow(wins.get('main') ?? focusedWin()));
}

/** Read one renderer-side setting (meta.json `settings`) from a window; `def` when unavailable. */
async function getSetting<T>(w: BrowserWindow | null, key: string, def: T): Promise<T> {
  if (!w || w.isDestroyed()) return def;
  const v = await w.webContents.executeJavaScript(`window.__store?.getState().settings?.[${JSON.stringify(key)}]`, true).catch(() => undefined);
  return v === undefined || v === null ? def : (v as T);
}

/** Exit guard: counts running sessions, pending permissions and unsaved editors across every window. */
async function requestQuit() {
  const running = new Set<string>();
  let pending = 0, dirty = 0;
  for (const [, w] of liveWins()) {
    const r: { running: string[]; pending: number; dirty: number } = await w.webContents.executeJavaScript(`(() => { const s = window.__store?.getState(); if (!s) return { running: [], pending: 0, dirty: 0 }; const open = Object.values(s.open ?? {}); return { running: open.filter(o => o.state === "running" || o.state === "waiting").map(o => o.sessionId), pending: open.reduce((a, o) => a + (o.pending?.length ?? 0), 0), dirty: Object.keys(s.dirtyDocs ?? {}).length }; })()`, true).catch(() => ({ running: [], pending: 0, dirty: 0 }));
    for (const id of r.running) running.add(id);
    pending += r.pending;
    dirty += r.dirty;
  }
  const confirmExit = await getSetting(focusedWin(), 'ui.confirmExit', true);
  if (confirmExit && (running.size > 0 || pending > 0 || dirty > 0)) {
    const w = focusedWin();
    const parts = [running.size ? tr('{runningCount} 个对话在运行', { runningCount: running.size }) : '', pending ? tr('{pending} 个权限请求待处理', { pending }) : '', dirty ? tr('{dirty} 个文件未保存', { dirty }) : ''].filter(Boolean);
    const r = await dialog.showMessageBox(w ?? undefined as any, { type: 'question', buttons: [tr('退出'), dirty ? tr('取消（回去保存）') : tr('取消'), tr('最小化到托盘')], defaultId: 1, cancelId: 1, message: parts.join('，'), detail: tr('退出会结束对话的进程（记录保留在磁盘，发消息即可继续）；未保存的编辑会丢失。') });
    if (r.response === 1) return;
    if (r.response === 2) { for (const [, x] of liveWins()) x.hide(); return; }
  }
  quitting = true;
  app.quit();
}

// ---------- auto-update (electron-updater → GitHub Releases; see update-policy.ts) ----------
function mainLog(line: string) {
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'main.log'), `[${new Date().toISOString()}] ${line}\n`); } catch { /* ignore */ }
}
/** Merge into the state (a new version replaces what was known about the old one) and tell every window. */
function setUpdate(patch: Partial<UpdateState>) {
  const prev = updateState;
  const fresh = patch.version !== undefined && patch.version !== prev.version;
  updateState = fresh ? { status: prev.status, mode: prev.mode, why: prev.why, ...patch } : { ...prev, ...patch };
  if (patch.status !== 'downloading') delete updateState.percent;
  if (patch.status !== 'error') delete updateState.error;
  if (updateState.status !== prev.status || fresh) mainLog(`[update] ${updateState.status}${updateState.version ? ` ${updateState.version}` : ''}${updateState.error ? ` ${updateState.error}` : ''}`);
  broadcast('desktop:update', updateState);
}
/** A generic feed instead of GitHub (end-to-end checks: scripts/smoke-packaged.mjs serves one). */
const updateFeed = () => process.env.CW_UPDATE_FEED || undefined;
/** A Mac app's own download (mac-update.ts) of the version found last: what 安装并重启 after a failed start waits for. */
let macJob: { version: string; file: ReleaseFile; done: Promise<boolean>; running: boolean } | null = null;
/** The last swap failed for this version (App Management said no, say): it is a manual download from now on. */
let macFailed: { version: string; error: string } | null = null;
function macDownload(version: string, file: ReleaseFile): Promise<boolean> {
  // the same download while it runs; once it has failed, the next check (or 下载) starts over
  if (macJob?.version === version && macJob.running) return macJob.done;
  const url = releaseFileUrl(UPDATE_REPO, version, file.url, updateFeed());
  setUpdate({ status: 'downloading', percent: 0 });
  const job: NonNullable<typeof macJob> = { version, file, running: true, done: Promise.resolve(false) };
  job.done = macUpdate!.fetch(version, url, file, (percent) => { if (updateState.status === 'downloading') setUpdate({ status: 'downloading', percent }); }).then(
    () => { job.running = false; setUpdate({ status: 'downloaded', version }); return true; },
    (e) => { job.running = false; setUpdate({ status: 'error', error: firstLine(e) }); return false; },
  );
  macJob = job;
  return job.done;
}
const macWhy = (b: MacBlocker | null): string | undefined =>
  b === 'translocated' || b === 'not-bundle' ? tr('这份 Claude Web 是直接从 dmg 或「下载」文件夹里打开的，不能自己更新。把它拖进「应用程序」、从那里打开，以后就会自动更新。')
  : b === 'read-only' ? tr('这份 Claude Web 所在的文件夹（{dir}）没有写入权限，不能自己更新。', { dir: path.dirname(macApp ?? '') })
  : undefined;

function setupUpdater() {
  const mode = updateState.mode;
  // macOS downloads and installs by itself (macDownload), not through electron-updater's Squirrel.Mac
  autoUpdater.autoDownload = mode === 'auto' && !isMac;
  // 稍后 on a downloaded update: the installer runs when the app quits (macOS: the will-quit handler)
  autoUpdater.autoInstallOnAppQuit = mode === 'auto' && !isMac;
  autoUpdater.allowPrerelease = false;
  if (isMac) {
    if (macBlock) { updateState.why = macWhy(macBlock); mainLog(`[update] this app cannot replace itself (${macBlock}${macApp ? `: ${macApp}` : ''}); new versions are a download`); }
    else if (!macUpdate) {
      macUpdate = new MacSelfUpdate(path.join(app.getPath('userData'), 'update'));
      const last = macUpdate.takeResult();
      if (last?.ok) mainLog(`[update] installed ${last.version}`);
      else if (last) mainLog(`[update] installing ${last.version} failed: ${last.error}`);
      macFailed = macUpdate.failed();
    }
  }
  (autoUpdater as any).logger = null;
  const feed = updateFeed();
  if (feed) {
    autoUpdater.setFeedURL({ provider: 'generic', url: feed });
    autoUpdater.forceDevUpdateConfig = true;
  } else if (process.env.PORTABLE_EXECUTABLE_FILE) {
    // the portable exe ships no app-update.yml; it only ever checks (manual mode never downloads)
    const [owner, repo] = UPDATE_REPO.split('/');
    autoUpdater.setFeedURL({ provider: 'github', owner, repo });
  }
  autoUpdater.on('checking-for-update', () => setUpdate({ status: 'checking' }));
  autoUpdater.on('update-available', (i) => {
    const notes = notesText(i.releaseNotes);
    const found: Partial<UpdateState> = {
      status: 'available',
      version: i.version,
      notes,
      required: isRequired(notes),
      page: releasePage(UPDATE_REPO, i.version),
      url: manualDownloadUrl({ repo: UPDATE_REPO, version: i.version, platform: process.platform, arch: process.arch, arm64Translated: app.runningUnderARM64Translation, linux: linuxPkg, feed }),
    };
    if (!macUpdate) { setUpdate(found); return; }
    const payload = macFailed?.version === i.version ? null : macPayload(i.files, process.arch, app.runningUnderARM64Translation);
    if (!payload) {
      // this version only: a later one tries to install itself again
      const why = macFailed?.version === i.version
        ? tr('上次自动安装 v{version} 没有成功（{error}）。如果 macOS 提示阻止了修改 App，到「系统设置 → 隐私与安全性 → App 管理」里允许 Claude Web；这一版请手动下载。', { version: i.version, error: macFailed.error })
        : tr('这一版没有给这台 Mac 的更新包，请手动下载。');
      mainLog(`[update] ${i.version}: ${macFailed?.version === i.version ? 'the last install failed' : 'nothing for this Mac in latest-mac.yml'}; offering the download`);
      setUpdate({ ...found, mode: 'manual', why });
      return;
    }
    setUpdate({ ...found, mode: 'auto', why: undefined });
    void macDownload(i.version, payload);
  });
  autoUpdater.on('update-not-available', () => setUpdate({ status: 'none' }));
  autoUpdater.on('download-progress', (p) => setUpdate({ status: 'downloading', percent: p.percent }));
  autoUpdater.on('update-downloaded', (i) => setUpdate({ status: 'downloaded', version: i.version }));
  // a failed download keeps what was found (the prompt's 手动下载 link still works)
  autoUpdater.on('error', (e) => setUpdate({ status: 'error', error: firstLine(e) }));
}
/** Look for a new version. `manual`: the button in settings (reports why it could not look). */
function checkForUpdate(manual = false) {
  if (!app.isPackaged && !updateFeed()) { if (manual) setUpdate({ status: 'error', error: tr('开发模式不检查更新') }); return; }
  if (updateState.status === 'checking' || updateState.status === 'downloading' || updateState.status === 'downloaded') return;
  autoUpdater.checkForUpdates().catch((e) => setUpdate({ status: 'error', error: firstLine(e) }));
}
/**
 * The server would not start: a newer version may already fix it (v0.2.7 shipped without a package and every install
 * died at start, before the usual check 15 s in — nobody could update out of it). Builds that install by themselves
 * only (the Windows installer, a Mac app that can replace itself): look, download, offer to install. True when the
 * installer is taking over.
 */
async function updateInsteadOfFailing(failure: string): Promise<boolean> {
  if ((!app.isPackaged && !updateFeed()) || updateState.mode !== 'auto' || readFlags().autoUpdate === false) return false;
  const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
  try {
    setupUpdater();
    const found = await within(autoUpdater.checkForUpdates(), 20_000);
    if (!found?.isUpdateAvailable) return false;
    const version = found.updateInfo.version;
    // macOS: update-available (emitted before checkForUpdates resolves) started macDownload, or made it a download link
    const downloaded: Promise<unknown> | null = macUpdate
      ? updateState.mode === 'auto' && macJob?.version === version ? macJob.done : null
      : found.downloadPromise ?? null;
    if (!downloaded || !(await within(downloaded, 10 * 60_000))) return false;
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: APP_NAME,
      message: tr('启动失败，新版本 {version} 已经下载好', { version }),
      detail: tr('新版本可能已经修好了这个问题。点「安装并重启」装上它。\n\n{failure}', { failure }),
      buttons: [tr('安装并重启'), tr('退出')],
      defaultId: 0,
      cancelId: 1,
    });
    // 退出 already saw the failure in this dialog: no second error box
    if (response !== 0) { app.quit(); return true; }
    mainLog(`[update] installing ${version} (the server would not start)`);
    return installAndRestart();
  } catch (e) {
    mainLog(`[update] could not update after a failed start: ${firstLine(e)}`);
    return false;
  }
}
/** Quit into the downloaded update and start the new version. */
function installAndRestart(): boolean {
  if (macUpdate) {
    if (!macApp || !macUpdate.install(macApp, true)) return false;
    quitting = true;
    app.quit();
    return true;
  }
  quitting = true;
  autoUpdater.quitAndInstall(true, true); // the installer runs silently, then starts the app
  return true;
}
/** Automatic checks: shortly after start, then every few hours — unless turned off in settings (flags.json). */
function scheduleUpdateChecks() {
  const tick = () => { if (readFlags().autoUpdate !== false) checkForUpdate(); };
  setTimeout(tick, Number(process.env.CW_UPDATE_FIRST_MS) || FIRST_CHECK_MS).unref?.();
  setInterval(tick, CHECK_EVERY_MS).unref?.();
}

// ---------- IPC ----------
/** The asker is the top frame of one of the app's own windows — never a <webview> guest (ipc-guard.ts). */
const ours = (e: IpcAsker): boolean => fromOurWindow(e, (sender) => liveWins().some(([, w]) => w.webContents === sender));
ipcMain.on('desktop:appMenu', (e, at: { x: number; y: number }) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  const m = Menu.getApplicationMenu();
  if (w && m) m.popup({ window: w, x: Math.round(at?.x ?? 0), y: Math.round(at?.y ?? 0) });
});
// 录屏 (spec E3): our own picker lists sources, the page chooses one, the next getDisplayMedia of that window gets it
const picks = new PendingPicks();
// window → the sources it was shown (a pick must be one of them; getDisplayMedia is answered from here, fix E-I4)
const listed = new SourceCache<Electron.DesktopCapturerSource>();
const listedWatch = new Set<number>();
const enumerate = oneAtATime(); // one desktopCapturer enumeration at a time
ipcMain.handle('desktop:capture:sources', async (e) => {
  if (!ours(e)) return [];
  const id = e.sender.id;
  if (!listedWatch.has(id)) { listedWatch.add(id); e.sender.once('destroyed', () => { listed.drop(id); listedWatch.delete(id); }); }
  return enumerate(() => listSources(desktopCapturer, BrowserWindow, (shown) => listed.set(id, shown)));
});
ipcMain.handle('desktop:capture:choose', (e, p: CapturePick) => {
  if (!ours(e) || !p || typeof p !== 'object') return false;
  if (p.kind === 'source') {
    if (typeof p.id !== 'string' || !listed.has(e.sender.id, p.id)) return false;
    picks.set(e.sender.id, { kind: 'source', id: p.id });
    return true;
  }
  if (p.kind === 'guest') {
    // only a built-in browser tab of this very window
    const g = typeof p.webContentsId === 'number' ? webContents.fromId(p.webContentsId) : undefined;
    if (!g || g.hostWebContents !== e.sender) return false;
    picks.set(e.sender.id, { kind: 'guest', webContentsId: p.webContentsId });
    return true;
  }
  return false;
});
// 粘贴文件 / 文件夹 (clipboard-files.ts): what the pasted paths are (folder or file, size) — the page's own list from
// webUtils.getPathForFile, or, when it was handed no file, the system clipboard's
ipcMain.handle('desktop:clipboard:files', (e, paths: unknown) => (ours(e) ? pastedFiles(paths, clipboardReader(clipboard), process.platform) : []));
/** A page's wishes for the open dialog (a title, which files): only short plain strings get through. */
function dialogOpts(o: unknown): { title?: string; filters?: Electron.FileFilter[] } {
  const x = (o && typeof o === 'object' ? o : {}) as { title?: unknown; filters?: unknown };
  const title = typeof x.title === 'string' && x.title.length <= 200 ? x.title : undefined;
  const filters = Array.isArray(x.filters)
    ? x.filters.slice(0, 4).filter((f): f is Electron.FileFilter => !!f && typeof f.name === 'string' && f.name.length <= 80 && Array.isArray(f.extensions) && f.extensions.length <= 12 && f.extensions.every((e: unknown) => typeof e === 'string' && /^[a-z0-9]{1,8}$/i.test(e)))
      .map((f) => ({ name: f.name, extensions: [...f.extensions] }))
    : undefined;
  return { ...(title ? { title } : {}), ...(filters?.length ? { filters } : {}) };
}
ipcMain.handle('desktop:pickFile', async (e, o?: unknown) => {
  if (!ours(e)) return null;
  const w = BrowserWindow.fromWebContents(e.sender) ?? focusedWin();
  const r = await dialog.showOpenDialog(w!, { properties: ['openFile'], ...dialogOpts(o) });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('desktop:pickDir', async (e, o?: unknown) => {
  if (!ours(e)) return null;
  const w = BrowserWindow.fromWebContents(e.sender) ?? focusedWin();
  // where it opens (dialog-start.ts): the page's start — checked, a gone one → the nearest folder above it — else the
  // system's own place, unless the last pick here is gone (Windows would first say 「Location is not available」)
  const lastFile = path.join(app.getPath('userData'), LAST_PICK_FILE);
  const start = o && typeof o === 'object' ? (o as { start?: unknown }).start : undefined;
  const at = await dialogStart({ start, last: await readLastPick(lastFile), home: app.getPath('home') });
  const r = await dialog.showOpenDialog(w!, { properties: ['openDirectory', 'createDirectory'], title: tr('选择工作目录'), ...dialogOpts(o), ...(at ? { defaultPath: at } : {}) });
  const picked = r.canceled ? undefined : r.filePaths[0];
  if (!picked) return null;
  void saveLastPick(lastFile, picked);
  return picked;
});
// 开场动画: only the opening page itself (the main window's data: page) says these
const fromOpening = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => {
  const m = wins.get('main');
  return !!m && !m.isDestroyed() && e.sender === m.webContents && (!e.senderFrame || e.senderFrame === e.sender.mainFrame) && e.sender.getURL().startsWith('data:');
};
ipcMain.handle('desktop:opening:wait', (e) => (fromOpening(e) ? serverUpP : null));
ipcMain.on('desktop:opening:done', (e) => { if (fromOpening(e)) openingDone(); });
ipcMain.on('desktop:opening:sound', (e, on: unknown) => { if (fromOpening(e)) openingPrefs.sound = on === true; });
// a web pack's page: the opening page puts it in its sandboxed frame (opening.ts `startWeb`)
ipcMain.handle('desktop:opening:pack', (e) => (fromOpening(e) ? opening?.webHtml ?? null : null));
/** the app page, once in: what was changed during the opening (taken once) */
ipcMain.handle('desktop:opening:prefs', (e) => {
  if (!ours(e)) return null;
  const p = openingPrefs;
  openingPrefs = {};
  return p;
});
ipcMain.handle('desktop:deepLink:take', (e) => {
  if (BrowserWindow.fromWebContents(e.sender) !== wins.get('main')) return null;
  const l = pendingLink;
  pendingLink = null;
  return l;
});
// a local path only: a network path (\hostshare) would make Windows connect and hand over the user's NTLM credentials
ipcMain.handle('desktop:openPath', (e, p: unknown) => {
  if (!ours(e) || !openablePath(p)) { mainLog(`openPath refused: ${String(p).slice(0, 200)}`); return tr('打不开这个路径'); }
  return shell.openPath(p);
});
// only a web page / mail / phone number reaches the OS (nav-guard.ts externalAllowed); anything else is logged, not opened
ipcMain.handle('desktop:openExternal', async (_e, url: string) => {
  if (externalAllowed(url)) return shell.openExternal(url);
  mainLog(`openExternal refused: ${String(url).slice(0, 200)}`);
});
ipcMain.on('desktop:notify', (e, { title, body, sessionId }: { title: string; body: string; sessionId?: string }) => {
  const src = BrowserWindow.fromWebContents(e.sender);
  if (src?.isFocused()) return;
  pendingCount++;
  updateBadge();
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: iconPath(), silent: false });
  n.on('click', () => {
    showWindow(src && !src.isDestroyed() ? src : focusedWin());
    if (sessionId) broadcast('desktop:focusSession', sessionId); // each window checks whether it holds the session
  });
  n.show();
  src?.flashFrame(true);
});
ipcMain.on('desktop:badge', (_e, n: number) => { pendingCount = n; updateBadge(); });
ipcMain.on('desktop:titlebar', (_e, { bg, fg, overlay, height }: { bg: string; fg: string; overlay?: string; height?: number }) => {
  titleBar = { bg, fg, overlay: overlay || bg, height: captionH(height) };
});
ipcMain.on('desktop:win', (e, act: unknown) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w || w.isDestroyed()) return;
  if (act === 'min') w.minimize();
  else if (act === 'max') { if (w.isFullScreen()) w.setFullScreen(false); else if (w.isMaximized()) w.unmaximize(); else w.maximize(); }
  else if (act === 'close') w.close();
});
ipcMain.on('desktop:win:maximized', (e) => { const w = BrowserWindow.fromWebContents(e.sender); e.returnValue = !!w && (w.isMaximized() || w.isFullScreen()); });
ipcMain.handle('desktop:zoom:get', (e) => zoomInfo(BrowserWindow.fromWebContents(e.sender)));
ipcMain.handle('desktop:zoom:set', (e, v: unknown) => {
  const from = BrowserWindow.fromWebContents(e.sender);
  const ask = zoomAsk(v);
  return ask === null ? zoomInfo(from) : setZoom(ask, from);
});
// a picture of a page of the built-in browser, for an Agent's browser_screenshot (browser-capture.ts)
ipcMain.handle('desktop:browser:canSleep', (e, id: unknown) => ours(e) && guestCanSleep(hostedGuest(e.sender, id)));
ipcMain.handle('desktop:browser:capture', (e, id: unknown) => captureGuest(e.sender, id));
// the app is about to open a page on this machine in its built-in browser (a page Claude wrote: auto-open.ts); only
// our own windows can say so (a guest page has no preload)
ipcMain.handle('desktop:browser:allowFile', (e, url: unknown) => ours(e) && fileGuard.allowOnce(url));
// the browser panel's tools (guest-tools.ts). Only for a page the asking window hosts.
// 视口: draw a tab's page as a phone / tablet / desktop, or as the panel again (null)
ipcMain.handle('desktop:browser:emulate', async (e, id: unknown, vp: unknown) => {
  const guest = hostedGuest(e.sender, id);
  const clean = cleanVp(vp);
  if (!guest || clean === undefined) return false;
  await emulate(guest, clean, { base: app.userAgentFallback, uaFor: guestUa });
  return true;
});
// Claude's browser_console / browser_network / browser_snapshot: the page's DevTools protocol (guest-debug.ts)
ipcMain.handle('desktop:browser:debug', async (e, id: unknown, q: unknown) => {
  const guest = hostedGuest(e.sender, id);
  if (!guest) return { error: tr('这个页面不在这个窗口里') };
  return guestDebug(guest, q);
});
// a page stuck in a script (browser_eval `while (1) {}`) answers nothing, not even a reload: its renderer is ended and
// the page loaded again (host.ts, after the op's limit)
ipcMain.handle('desktop:browser:recover', (e, id: unknown) => {
  const guest = hostedGuest(e.sender, id);
  if (!guest) return false;
  // reloaded once its renderer is gone; never a page in the app window's own process (guest-tools.ts)
  const ok = endStuckPage(guest, e.sender.getOSProcessId());
  if (!ok) mainLog('browser recover refused: the page is gone or shares the app window\'s process');
  return ok;
});
// 保存截图: the page as it is drawn, full size, as a PNG where the user says. The path saved, null when the user
// cancelled, false when nothing could be drawn or written.
ipcMain.handle('desktop:browser:saveShot', async (e, id: unknown, name: unknown) => {
  const w = ours(e) ? BrowserWindow.fromWebContents(e.sender) : null;
  const img = w ? await drawGuest(e.sender, id) : null;
  if (!w || !img) return false;
  const file = safeName(typeof name === 'string' && name ? name : 'screenshot.png').replace(/(\.png)?$/i, '.png');
  const r = await dialog.showSaveDialog(w, { title: tr('保存截图'), defaultPath: path.join(app.getPath('downloads'), file), filters: [{ name: 'PNG', extensions: ['png'] }] });
  if (r.canceled || !r.filePath) return null;
  try { await fs.promises.writeFile(r.filePath, img.toPNG()); return r.filePath; } catch (err) { mainLog(`saveShot: ${(err as Error).message}`); return false; }
});
// 打开本地 HTML 文件…: the file the user picks (the page then asks allowFile for it like any other file it opens)
ipcMain.handle('desktop:browser:pickHtml', async (e) => {
  const w = ours(e) ? BrowserWindow.fromWebContents(e.sender) : null;
  if (!w) return null;
  const r = await dialog.showOpenDialog(w, { title: tr('打开本地 HTML 文件'), properties: ['openFile'], filters: [{ name: 'HTML', extensions: ['html', 'htm'] }] });
  return r.canceled ? null : r.filePaths[0] ?? null;
});
// 导入 Cookie… / 清除浏览数据 (guest-tools.ts): only our own windows, only the built-in browser's profiles. The cookies
// come parsed from the panel (the user's file is read there); their values are never logged.
ipcMain.handle('desktop:browser:importCookies', async (e, partition: unknown, cookies: unknown) => {
  const p = browserPartition(partition);
  if (!ours(e) || !p) return false;
  const ses = session.fromPartition(p);
  guardSession(ses, fileGuard);
  return importCookies(ses, cookies);
});
ipcMain.handle('desktop:browser:clearData', async (e, partition: unknown) => {
  const p = browserPartition(partition);
  if (!ours(e) || !p) return false;
  try { await clearBrowsingData(session.fromPartition(p)); return true; } catch (err) { mainLog(`clearData: ${(err as Error).message}`); return false; }
});
// the downloads bar's 打开 / 在文件夹中显示: only a file a download of the built-in browser saved
ipcMain.handle('desktop:download:open', async (e, p: unknown) => {
  // a program or script that came down is never run from here (only shown in its folder): guest-tools.ts isRisky
  if (!ours(e) || !downloads.openable(p)) return false;
  return (await shell.openPath(p as string)) === '';
});
ipcMain.handle('desktop:download:show', (e, p: unknown) => {
  if (!ours(e) || !downloads.owns(p)) return false;
  shell.showItemInFolder(p as string);
  return true;
});
// 网关 → 添加 Gemini 账号: sign in to Google in this computer's Chrome and hand back its cookies (gemini-login.ts)
ipcMain.handle('desktop:gemini:login', (_e, partition: unknown, proxyServer: unknown) =>
  geminiLogin(partition, typeof proxyServer === 'string' ? proxyServer : undefined));
ipcMain.handle('desktop:gemini:forget', (_e, partition: unknown) => geminiForget(partition));
ipcMain.handle('desktop:gemini:refresh', (_e, partition: unknown) => geminiRefresh(partition));
ipcMain.handle('desktop:loginItem:get', () => app.getLoginItemSettings().openAtLogin);
ipcMain.handle('desktop:loginItem:set', (_e, on: boolean) => app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] }));
ipcMain.handle('desktop:window:new', () => {
  if (!host.info) throw new Error('server not ready');
  const id = `w${Date.now().toString(36)}`;
  const src = focusedWin();
  const b = src ? src.getBounds() : undefined;
  createWindow(host.info.url, id, b ? { x: b.x + 40, y: b.y + 40, width: b.width, height: b.height } : undefined);
  return id;
});
ipcMain.handle('desktop:window:focus', (_e, id: string) => { const w = wins.get(id); if (w && !w.isDestroyed()) showWindow(w); });
ipcMain.handle('desktop:window:list', () => liveWins().map(([id]) => id));
ipcMain.handle('desktop:update:state', () => updateState);
ipcMain.handle('desktop:update:check', () => checkForUpdate(true));
ipcMain.handle('desktop:update:download', () => {
  if (updateState.mode !== 'auto') { if (updateState.url) void shell.openExternal(updateState.url); return; }
  if (macUpdate) { if (macJob) void macDownload(macJob.version, macJob.file); return; }
  autoUpdater.downloadUpdate().catch((e) => setUpdate({ status: 'error', error: firstLine(e) }));
});
/** 立即重启更新: the new version is installed and started (only once it is downloaded). */
ipcMain.handle('desktop:update:install', () => {
  if (updateState.mode !== 'auto' || updateState.status !== 'downloaded') return false;
  saveState();
  mainLog(`[update] installing ${updateState.version}`);
  return installAndRestart();
});
ipcMain.handle('desktop:flags:set', (_e, f: Record<string, unknown>) => { writeFlags(f); });
ipcMain.handle('desktop:flags:get', () => readFlags());
ipcMain.handle('desktop:relaunch', () => { quitting = true; app.relaunch(); app.exit(0); });
ipcMain.handle('desktop:quit', () => void requestQuit());

// ---------- lifecycle ----------
if (process.platform === 'win32') app.setAppUserModelId('com.claude-web.desktop');
process.env.CLAUDE_WEB_VERSION = app.getVersion();

// 不让电脑睡眠 while remote access is on (keep-awake.ts). The server reports before it says 'ready' — at its startup,
// again after every restart, and on every change — so this listens before host.start().
const keepAwake = new KeepAwake(powerSaveBlocker);
host.on('keepAwake', (on: boolean) => { mainLog(`[keep-awake] ${on ? 'on' : 'off'}`); keepAwake.set(on); });

if (gotLock) app.whenReady().then(async () => {
  initLanguage(app.getLocale()); // before any window, menu or dialog is worded
  // a run from the checkout (`electron .`, scripts/mac/source-app) is Electron's own .app: its Dock icon is Electron's
  if (isMac && !app.isPackaged) { const ic = path.resolve(__dirname, '../build/icon-mac.png'); if (fs.existsSync(ic)) app.dock?.setIcon(ic); }
  // the built-in browser's profiles (web features/browser/state.ts) are guarded before any page; any other profile a
  // <webview> names gets it as it attaches (createWindow)
  for (const p of [...BROWSER_PARTITIONS, LOCAL_PARTITION]) guardSession(session.fromPartition(p), fileGuard);
  // 录屏: a getDisplayMedia gets the source its window picked in our picker a moment ago, or nothing
  // (fix E-I4 / E-I5): only the window's top frame, and the source from what our picker listed — no second enumeration
  session.defaultSession.setDisplayMediaRequestHandler((req, cb) => {
    try {
      const wc = req.frame ? webContents.fromFrame(req.frame) : undefined;
      cb(displayMediaGrant({
        senderId: wc?.id, fromMainFrame: !!wc && req.frame === wc.mainFrame, picks, sources: listed,
        guestFrame: (id) => { const g = webContents.fromId(id); return g && !g.isDestroyed() ? g.mainFrame : undefined; },
      }) as Electron.Streams);
    } catch { cb({}); }
  });
  // the opening page plays its pack's film from cw-opening:// (opening-pack.ts: pack files only, ranges for seeking),
  // and 网吧开门 loads the cafe's script from there
  protocol.handle(OPENING_SCHEME, (req) => packResponse(req, openingRoots(), cafeScriptPath(webDistDir())));
  // the window first (on the splash), then the server: see splashUrl
  const hidden = process.argv.includes('--hidden');
  try {
    opening = decideOpening(hidden);
  } catch (e: any) {
    // the opening never keeps the app from starting: the classic one then
    mainLog(`[opening] failed, the classic one instead: ${e?.stack ?? e}`);
    opening = { page: 'classic', lengthMs: 0, ...groundOf(undefined, nativeTheme.shouldUseDarkColors) };
  }
  const fancy = opening.page === 'fancy';
  // a new window starts on the app's own ground (the page reports its real one once in)
  if (!titleBar.bg) titleBar.bg = opening.ground;
  const main = createWindow(null, 'main', undefined, hidden);
  // the opening starts when its page is in, not when the window was made
  let openedAt = Date.now();
  main.webContents.once('dom-ready', () => { openedAt = Date.now(); });
  // only the line under the opening changes: reloading the page would play the animation again
  const slowSplash = () => {
    if (!main.isDestroyed()) void main.webContents.executeJavaScript(setOpeningNote(tr('电脑比较忙，启动得比平时慢，请稍等…'))).catch(() => {});
  };
  host.once('slow', slowSplash);
  try {
    const info = await host.start().finally(() => host.off('slow', slowSplash));
    serverUp();
    if (fancy) {
      // the opening hands over by itself once played (or skipped), its logo flown into the corner. A page that never
      // says so (it broke) is not waited for past its own length — and the flight always gets its moment
      const deadline = Math.max(openedAt + opening.lengthMs + 8000, Date.now() + 3000);
      await Promise.race([openingDoneP, new Promise((r) => setTimeout(r, deadline - Date.now()))]);
    } else {
      // a server up before the opening has played (a warm start): let it finish, it is under two seconds
      const hold = hidden || opening.page === 'still' ? 0 : openingHold(openedAt);
      if (hold) await new Promise((r) => setTimeout(r, hold));
    }
    buildMenu();
    buildTray();
    setupUpdater();
    scheduleUpdateChecks();
    const st = loadState();
    if (main.isDestroyed()) createWindow(info.url, 'main', undefined, hidden);
    else {
      // after a fancy opening the app fades in where the logo landed (web main.tsx: `opening`)
      const u = new URL(windowUrl(info.url, 'main'));
      if (fancy) u.searchParams.set('opening', '1');
      void main.loadURL(u.toString());
    }
    for (const id of Object.keys(st.windows)) if (id !== 'main') createWindow(info.url, id, undefined, hidden);
    host.on('crash', (code) => new Notification({ title: APP_NAME, body: tr('后台服务退出（{code}），正在重启…', { code }) }).show());
    host.on('ready', (i) => { if (i.url !== info.url) for (const [id, w] of liveWins()) void w.loadURL(windowUrl(i.url, id)); });
  } catch (e: any) {
    const msg = tr('启动失败：{stack}', { stack: e?.stack ?? e?.message ?? e });
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'main.log'), `[${new Date().toISOString()}] ${msg}\n`); } catch { /* ignore */ }
    if (await updateInsteadOfFailing(msg)) return;
    dialog.showErrorBox(APP_NAME, msg);
    app.quit();
  }
});
process.on('uncaughtException', (e) => {
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'main.log'), `[${new Date().toISOString()}] uncaught: ${e.stack ?? e}\n`); } catch { /* ignore */ }
});
app.on('window-all-closed', () => { /* stay in tray */ });
// macOS: clicking the Dock icon brings the (hidden) main window back
app.on('activate', () => { if (host.info) showWindow(wins.get('main') ?? focusedWin()); });
// GPU process died twice → switch to software rendering and relaunch (the usual fix for driver black screens)
app.on('child-process-gone', (_e, d) => {
  if (d.type !== 'GPU' || d.reason === 'clean-exit') return;
  if (++gpuCrashes >= 2 && !readFlags().softwareRender) {
    writeFlags({ softwareRender: true, gpuCrashes });
    quitting = true;
    app.relaunch();
    app.exit(0);
  }
});
app.on('before-quit', () => { quitting = true; saveState(); });
app.on('will-quit', (e) => {
  keepAwake.set(false);
  // 稍后 on a downloaded update (macOS; Windows: autoInstallOnAppQuit): it is swapped in once the app is gone. Only once:
  // install() hands the staged app over, and 立即重启更新 has already handed it over with a relaunch.
  if (macUpdate && macApp && updateState.status === 'downloaded' && macUpdate.install(macApp, false)) mainLog(`[update] installing ${updateState.version} on quit`);
  if (host.info) {
    e.preventDefault();
    host.info = null;
    void host.stop().finally(() => app.quit());
  }
});
