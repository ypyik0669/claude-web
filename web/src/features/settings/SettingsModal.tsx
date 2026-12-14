import { imeComposing } from '@/ui/ime';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { backdropOn } from '@/features/home/letter-flow';
import { useStore } from '@/store';
import { clsx } from '@/util';
import { desktop } from '@/desktop';
import { ZoomControl } from './ZoomControl';
import { Overview, ProviderProfiles, Settings, SimpleList } from './config-parts';
import { CJK_FONTS, DENSITIES, FONT_SIZES, LANGUAGES } from './ui-settings';
import { ThemeSwatches } from './ThemePicker';
import { ThemeGallery } from './ThemeGallery';
import { ToolsSection } from './ToolsSection';
import { ProxySection } from './ProxySection';
import { AgentsSection } from './AgentsSection';
import { LibrarySection } from './LibrarySection';
import { HostsSection, RemoteSection } from './RemoteSection';
import { AnywhereMore } from './AnywhereMore';
import { PeersSection } from './PeersSection';
import { ImSection } from './ImSection';
import { SecretsSection } from './SecretsSection';
import { GatewaySection } from './GatewaySection';
import { UpdateSection, type UpdateState } from './UpdateSection';
import { DiagnosticsSection } from './DiagnosticsSection';
import { ModelsSection } from './ModelsSection';
import { AccountSection } from './AccountSection';
import { EnvEditor } from './EnvEditor';
import { ModelHubLink, PrivacyLink } from './HubLinks';
import { MemorySettings } from '@/features/memory/MemorySettings';
import { UsagePanel } from '@/features/panels/UsagePanel';
import { openExtensions } from '@/features/extensions/state';
import { openBots, openBotSettings, showRoomEditor } from '@/features/bots/state';
import { Icon } from '@/ui/icons';
import { ErrorBoundary } from '@/ui/ErrorBoundary';
import { MODE_LABEL } from '@/ui/terms';
import { pushBackLayer } from '@/ui/back-layer';
import type { PermissionMode } from '@shared';
import {
  BODY_INFO, SETTINGS_GROUPS, SETTINGS_SECTIONS, activeTab, awayTarget, entriesOn, findSection, moreHint, navStatus,
  resolveSettingsTarget, searchSettings, type AwayTarget, type BodyId, type EntryId, type EntryMeta, type SectionMeta,
  type SettingsAsk, type SettingsHit, type SettingsTarget,
} from './catalog';
import { NumberSelect, Row, Seg, Select, TextSetting, Toggle } from './controls';
import { coverApp } from './cover';
import { WebSettings } from '@/features/browser/WebSettings';
import { tr, trAs } from '@/i18n';
import { CustomCssSection } from './CustomCssSection';
import { OpeningKeep, OpeningPacks, OpeningPicker } from '@/features/opening/OpeningSettings';
import { VIEW_MODES, viewModeLabel } from '@/features/chat/view-mode';
import { LocalEnvEditor } from './LocalEnvEditor';
import { thinkingLanguageOptions } from './thinking-language';
import { BotsBudget, BotsDefaultProvider, BotsDesktopKeep, BotsDutyService, BotsUnleashAll } from './BotsSection';
// review X1: the GitLab hosts editor loads when its row is shown
const GitlabSection = lazy(() => import('./GitlabSection').then((m) => ({ default: m.GitlabSection })));

export { Row } from './controls';

/** Modes offered as the default for new sessions (dontAsk is a per-session choice, not a default). */
const DEFAULT_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];

/**
 * The control of every row in the settings map (catalog.ts) — 自动化 › Bot › 设置's rows too (BOT_ENTRIES, drawn by
 * bots/BotSettings.tsx with `EntryRow`); typed on EntryId, so a row without one does not compile.
 */
const CONTROLS: Record<EntryId, (e: EntryMeta) => ReactNode> = {
  'ui.defaultMode': (e) => <Select k={e.id} def="default" label={e.label} options={DEFAULT_MODES.map((m) => ({ id: m, l: MODE_LABEL[m] }))} />,
  autoContinueOnReset: (e) => <Toggle k={e.id} label={e.label} />,
  'ui.showThinking': (e) => <Toggle k={e.id} label={e.label} />,
  'ui.viewMode': (e) => <Select k={e.id} def="normal" label={e.label} options={VIEW_MODES.map((id) => ({ id, l: viewModeLabel(id) }))} />,
  'ui.autoArchivePr': (e) => <Toggle k={e.id} label={e.label} />,
  'vcs.gitlabHosts': (e) => <Suspense fallback={null}><GitlabSection label={e.label} /></Suspense>,
  'vcs.resolveOnReply': (e) => <Toggle k={e.id} label={e.label} />,
  'ui.infoPanel': (e) => <Toggle k={e.id} label={e.label} def />,
  'ui.sidebarFolded': (e) => <Toggle k={e.id} label={e.label} def />,
  'ui.homeActivity': (e) => <Toggle k={e.id} label={e.label} def />,
  'ui.companions': (e) => <Seg k={e.id} def="auto" label={e.label} options={[{ id: 'auto', l: tr('自动') }, { id: 'off', l: tr('关闭') }, { id: 'solo', l: tr('只看 Web 娘') }, { id: 'team', l: tr('小队') }]} />,
  // default on; while unset an old 新对话页的动态背景 = 关 stays off.
  'ui.backdropMotion': (e) => <Toggle k={e.id} label={e.label} def read={backdropOn} />,
  'ui.backdropInChat': (e) => <Toggle k={e.id} label={e.label} def />,
  'ui.welcomeLayout': (e) => <Seg k={e.id} def="under" label={e.label} options={[{ id: 'under', l: tr('框下一行') }, { id: 'inbox', l: tr('框里') }]} />,
  'sessions.mcp': (e) => <Toggle k={e.id} label={e.label} def />,
  'ui.nodegraphHint': (e) => <Toggle k={e.id} label={e.label} def />,
  'claude.desktopSkills': (e) => <Toggle k={e.id} label={e.label} def />,
  'worktree.dir': (e) => <TextSetting k={e.id} label={e.label} placeholder=".claude/worktrees/" mono />,
  'worktree.prefix': (e) => <TextSetting k={e.id} label={e.label} placeholder="worktree-" mono />,
  'ui.promptSuggestions': (e) => <Toggle k={e.id} label={e.label} def />,
  'ui.diffMode': (e) => <Seg k={e.id} def="unified" label={e.label} options={[{ id: 'unified', l: tr('上下对照') }, { id: 'split', l: tr('左右并排') }]} />,
  'ui.inlineDiffs': (e) => <Toggle k={e.id} label={e.label} />,
  'ui.workbench': (e) => <Toggle k={e.id} label={e.label} />,
  'ui.autoSave': (e) => <Toggle k={e.id} def label={e.label} />,
  'ui.notifications': (e) => <Toggle k={e.id} def label={e.label} />,
  'ui.closeToTray': (e) => <Toggle k={e.id} def label={e.label} />,
  'ui.confirmExit': (e) => <Toggle k={e.id} def label={e.label} />,
  'sessions.memorySaver': (e) => <Toggle k={e.id} label={e.label} read={(s) => s[e.id] === true} />,
  'ui.softwareRender': (e) => <Toggle k={e.id} label={e.label} />,
  'orchestra.maxParallel': (e) => <NumberSelect k={e.id} def={3} label={e.label} options={[1, 2, 3, 4, 6, 8]} />,
  'ui.language': (e) => <Select k={e.id} def="auto" label={e.label} options={LANGUAGES} />,
  'ai.thinkingLanguage': (e) => <Select k={e.id} def="" label={e.label} options={thinkingLanguageOptions()} />,
  'ui.theme': (e) => <><ThemeGallery /><ThemeSwatches label={e.label} /></>,
  'ui.zoom': (e) => <ZoomControl label={e.label} />,
  'ui.fontSize': (e) => <NumberSelect k={e.id} def={14} label={e.label} options={FONT_SIZES} />,
  'ui.density': (e) => <Select k={e.id} def="comfortable" label={e.label} options={DENSITIES as any} />,
  'ui.cjkFont': (e) => <Select k={e.id} def="" label={e.label} options={CJK_FONTS} />,
  'ui.reduceMotion': (e) => <Toggle k={e.id} label={e.label} />,
  'ui.haptics': (e) => <Toggle k={e.id} def label={e.label} />,
  'ui.opening.pack': (e) => <OpeningPicker label={e.label} />,
  'ui.opening.when': (e) => <Seg k={e.id} def="daily" label={e.label} options={[{ id: 'always', l: tr('每次打开') }, { id: 'daily', l: tr('每天第一次') }, { id: 'never', l: tr('不放') }]} />,
  'ui.opening.length': (e) => <Seg k={e.id} def="full" label={e.label} options={[{ id: 'short', l: tr('简短') }, { id: 'full', l: tr('完整') }]} />,
  'ui.opening.sound': (e) => <Toggle k={e.id} label={e.label} />,
  'ui.opening.keep': (e) => <OpeningKeep label={e.label} />,
  'bots.concurrency': (e) => <NumberSelect k={e.id} def={2} label={e.label} options={[1, 2, 3, 4, 5, 6, 7, 8]} />,
  'bots.globalBudgetUsd': (e) => <BotsBudget label={e.label} />,
  'bots.defaultProvider': (e) => <BotsDefaultProvider label={e.label} />,
  'bots.defaultTier': (e) => <Seg k={e.id} def="balanced" label={e.label} options={[{ id: 'cheap', l: tr('省钱') }, { id: 'balanced', l: tr('均衡') }, { id: 'best', l: tr('最强') }]} />,
  'bots.duty.service': (e) => <BotsDutyService label={e.label} />,
  'bots.loginItem': (e) => <BotsDesktopKeep label={e.label} />,
  'bots.unleashAll': () => <BotsUnleashAll />,
};

const muted = { color: 'var(--ink-3)', fontSize: 12 } as const;
/** Every page part (catalog.ts BodyId); the components keep their own requests and state. */
const BODIES: Record<BodyId, (reveal?: string) => ReactNode> = {
  account: () => <AccountSection />,
  engine: () => <Overview part="engine" />,
  usage: () => <UsagePanel />,
  models: () => <ModelsSection />,
  providers: () => <ProviderProfiles />,
  proxy: () => <ProxySection />,
  gateway: () => <GatewaySection />,
  agents: (reveal) => <AgentsSection reveal={reveal} />,
  subagents: () => <SimpleList kind="config.agents" empty={tr('还没有子代理。~/.claude/agents 里的 .md 文件和插件带的子代理会出现在这里。')} render={(a) => <div className="grow"><div>{a.name} <span style={muted}>{a.source}{a.model ? ` · ${a.model}` : ''}</span></div><div className="sub">{a.description}</div></div>} />,
  memory: () => <MemorySettings />,
  remote: () => <RemoteSection />,
  anywhere: () => <AnywhereMore />,
  peers: () => <PeersSection />,
  hosts: () => <HostsSection />,
  im: () => <ImSection />,
  web: () => <WebSettings />,
  library: () => <LibrarySection />,
  secrets: () => <SecretsSection />,
  privacy: () => <PrivacyLink />,
  hooks: () => <SimpleList kind="config.hooks" empty={tr('还没有 Hooks。settings.json 或插件里配置的会出现在这里。')} render={(h) => <div className="grow"><div>{h.event} <span style={muted}>{h.matcher ? `matcher: ${h.matcher}` : ''} · {h.source}</span></div><div className="sub">{(h.hooks ?? []).map((x: any) => x.command ?? x.type).join(' ; ')}</div></div>} />,
  localEnv: () => <LocalEnvEditor />,
  env: () => <EnvEditor bare />,
  tools: () => <ToolsSection />,
  diagnostics: () => <DiagnosticsSection />,
  update: () => <UpdateSection />,
  raw: () => <Settings />,
  customCss: () => <CustomCssSection />,
  openings: () => <OpeningPacks />,
};

/** Go to what left the settings (自定义's tabs, 自动化 › Bot › 设置) — the settings dialog closes first. */
export function goAway(t: AwayTarget): void {
  useStore.setState({ settingsOpen: null });
  if (t.to === 'extensions') openExtensions(t.tab, { json: t.json });
  else if (t.to === 'new-room') { if (openBots()) showRoomEditor(); }
  else openBotSettings(t.reveal);
}

/** Is the key event aimed at something you type into? ('/' focuses the search only when it is not.) */
function typing(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/**
 * The settings (Ctrl+,, the account menu's 设置, the account row's ⚙): a dialog over the page you were on (界面改版
 * 2026-11 阶段 2, spec #pages 「设置弹窗」) — the four groups' fourteen pages on the left with a line between groups,
 * the page on the right, × or Esc and you are back where you were. On a phone it is a page pushed in: the list of
 * pages, a tap pushes a page, ‹ at the top-left goes back. `settingsOpen` = {section, tab, query, reveal}; old ids
 * still land (catalog.ts LEGACY_SECTIONS), and the ids of what left the settings open its new place instead
 * (AWAY_SECTIONS: 自定义, 自动化 › Bot › 设置). The app underneath stays mounted.
 */
export function SettingsModal() {
  const open = useStore((s) => s.settingsOpen);
  const away = open ? awayTarget(open) : undefined;
  useLayoutEffect(() => { if (away) goAway(away); }, [open]);
  if (!open || away) return null;
  return <SettingsDialog open={open} />;
}

function SettingsDialog({ open }: { open: SettingsAsk }) {
  const mobile = useStore((s) => s.mobile);
  const [target, setTarget] = useState<SettingsTarget>(() => resolveSettingsTarget(open));
  const [q, setQ] = useState(open.query ?? '');
  const [moreOpen, setMoreOpen] = useState(!!target.more);
  // phones (≤ 600px): the list of pages and a page take turns; opened on a given page = the page
  const [phonePage, setPhonePage] = useState(!!(open.section || open.reveal));
  const inp = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const close = () => useStore.setState({ settingsOpen: null });
  // desktop: the search box; phones: the dialog itself (focusing an input would pop the keyboard up)
  const focusStart = () => {
    if (useStore.getState().mobile || open.reveal === 'agent.pi' || open.reveal === 'agent.agy') root.current?.focus({ preventScroll: true });
    else inp.current?.focus();
  };

  const go = (t: SettingsTarget) => {
    setTarget(t);
    setMoreOpen(!!t.more);
    setPhonePage(true);
  };
  // the app underneath stays mounted but must not keep the keyboard: typing would land in the covered composer, Esc
  // would interrupt its turn. Inert while open, focus here, and back to where it was on close (cover.ts).
  useLayoutEffect(() => {
    const prev = document.activeElement;
    const el = layer.current;
    if (!el) return;
    const undo = coverApp(el, prev);
    focusStart();
    return undo;
  }, []);
  // phones: the system's back closes the page first (back to the list), then the settings (ui/back-layer.ts)
  useEffect(() => pushBackLayer(close), []);
  useEffect(() => (phonePage ? pushBackLayer(() => setPhonePage(false)) : undefined), [phonePage]);
  // a new openSettings() while open (a link in a section, the model menu's 管理模型…) moves to that page; one without
  // a section / row (Ctrl+, again) keeps the page and only starts over at the search box
  const seen = useRef(open);
  useEffect(() => {
    if (seen.current === open) return;
    seen.current = open;
    setQ(open.query ?? '');
    if (open.section || open.reveal) go(resolveSettingsTarget(open));
    focusStart();
  }, [open]);
  // the phone drawer is a layer of its own above the page: closed on open, and kept closed while open (Ctrl+B)
  useEffect(() => {
    const shut = (st: { mobile: boolean; sidebarOpen: boolean }) => { if (st.mobile && st.sidebarOpen) useStore.setState({ sidebarOpen: false }); };
    shut(useStore.getState());
    return useStore.subscribe(shut);
  }, []);
  // Esc: a typed search is cleared first, then the dialog closes. Inside the dialog that is the root's onKeyDown
  // (after the page's own controls had their say); with the focus nowhere (<body>: after a dialog closed, a toast was
  // clicked, the focused row went away) the window catches it here, before the global Esc that would close it
  const esc = useRef(() => {});
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target !== document.body && e.target !== document.documentElement)) return;
      e.stopPropagation();
      esc.current();
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, []);
  // after a move: scroll to the revealed row / part, or to the top — in the commit that shows the new page, before it is
  // painted. It used to wait a frame (requestAnimationFrame): anything that scrolled the page in between — a wheel turn
  // right after the click, ui-smoke's scrollIntoView of 「更多选项」 — was undone a moment later (polish P5: 通用's
  // 更多选项, below the fold, jumped back down between measuring and clicking)
  useLayoutEffect(() => {
    // the nav keeps the current page in view (a short window)
    root.current?.querySelector('.sp-si.on')?.scrollIntoView({ block: 'nearest' });
    const box = scroller.current;
    if (!box) return;
    const find = () => (target.reveal ? box.querySelector(`[data-entry="${CSS.escape(target.reveal)}"]`) : target.body ? box.querySelector(`[data-body="${CSS.escape(target.body)}"]`) : null);
    const el = find();
    if (!el) { box.scrollTop = 0; return; }
    el.scrollIntoView({ block: 'center' });
    if (target.reveal && !useStore.getState().mobile) {
      // A search result disappears on activation. Move the keyboard to the revealed switch
      // or disclosure, without activating a setting just because the result was opened.
      const selector = target.reveal === 'agent.pi' || target.reveal === 'agent.agy' ? '.agent-show' : 'button[role=switch]:enabled';
      el.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
    }
    // a part that shares its page (stage 2: 对话库 under 共享记忆, IM under 手机与远程) sits under parts that are still
    // loading and grow after this: keep it in view while they settle — for two seconds, or until the user scrolls
    const inner = box.firstElementChild;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => find()?.scrollIntoView({ block: 'center' }));
    ro.observe(inner);
    const quit = () => ro.disconnect();
    const t = setTimeout(quit, 2000);
    const opts = { once: true, passive: true } as const;
    for (const ev of ['wheel', 'touchstart', 'pointerdown'] as const) box.addEventListener(ev, quit, opts);
    return () => {
      clearTimeout(t);
      quit();
      for (const ev of ['wheel', 'touchstart', 'pointerdown'] as const) box.removeEventListener(ev, quit);
    };
  }, [target]);
  // '/' → search (like the mock's hint), unless typing somewhere
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e.target)) { e.preventDefault(); inp.current?.focus(); inp.current?.select(); } };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const status = useNavStatus();
  const sec = findSection(target.section) ?? SETTINGS_SECTIONS[0];
  const searching = !!q.trim();
  esc.current = () => {
    if (!searching) { close(); return; }
    setQ('');
    if (!mobile) inp.current?.focus();
  };
  const hits = searching ? searchSettings(q) : [];
  const pick = (t: SettingsTarget) => { setQ(''); go(t); };

  // Navigate the result links only. A result can contain real switches, text inputs and destructive actions.
  const onDialogKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || imeComposing(e.nativeEvent)) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      esc.current();
      return;
    }
    // Holding Return through the focus change must not also click the newly focused switch.
    if (e.key === 'Enter' && e.repeat && (e.target as HTMLElement).closest('.sp-hits button, .sp-row-wrap.reveal button[role=switch], .agent-show')) {
      e.preventDefault();
      return;
    }
    if (!searching || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.repeat && e.key === 'Enter') return;
    const box = inp.current;
    const fromBox = e.target === box;
    const enter = e.key === 'Enter';
    if (!box || (!enter && e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const links = Array.from(scroller.current?.querySelectorAll<HTMLButtonElement>('.sp-hits > button.sp-jump, .sp-hit > button.sp-crumb') ?? []);
    const i = links.indexOf(e.target as HTMLButtonElement);
    if (!links.length || (!fromBox && i < 0)) return;
    e.preventDefault();
    e.stopPropagation();
    if (enter) { links[fromBox ? 0 : i].click(); return; }
    const next = e.key === 'ArrowDown' ? i + 1 : fromBox ? links.length - 1 : i - 1;
    const dest = links[next] ?? box;
    dest.focus({ preventScroll: true });
    dest.scrollIntoView({ block: 'nearest' });
  };

  const navItem = (s: SectionMeta) => (
    <button key={s.id} className={clsx('sp-si', s.id === sec.id && !searching && 'on')} data-section={s.id} aria-current={s.id === sec.id && !searching ? 'page' : undefined} onClick={() => pick({ section: s.id })}>
      <Icon name={s.ic} size={15} /><span className="t">{s.l}</span>{status[s.id] && <span className="r">{status[s.id]}</span>}<Icon name="chevronRight" size={15} className="sp-si-go" />
    </button>
  );

  return (
    <div ref={layer} className={clsx('sp-layer', mobile && 'phone')}>
      <div className="sp-scrim" aria-hidden />
      <div
        ref={root}
        tabIndex={-1}
        className={clsx('modal settings sp', phonePage && 'phone-page', searching && 'searching')}
        role="dialog"
        aria-modal="true"
        aria-label={tr('设置')}
        data-section={sec.id}
        data-tab={activeTab(sec, target.tab)?.id}
        onKeyDown={onDialogKey}
      >
        <nav className="sp-nav">
          {/* phones: the list's own bar — × closes the settings */}
          <div className="sp-bar">
            <button className="sp-bar-btn" data-act="close" onClick={close} aria-label={tr('关闭设置')}><Icon name="close" size={20} /></button>
            <span className="sp-bar-title">{tr('设置')}</span>
            <span className="sp-bar-btn ghost" />
          </div>
          <label className="sp-search">
            <Icon name="search" size={14} />
            <input ref={inp} placeholder={tr('搜索设置')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tr('搜索设置')} />
            {!q && !mobile && <span className="kbd">/</span>}
          </label>
          <div className="sp-groups">
            {SETTINGS_GROUPS.map((g) => (
              <div key={g.id} className="sp-g" data-group={g.id}>
                <div className="sp-gh">{g.l}</div>
                <div className="sp-gl">{SETTINGS_SECTIONS.filter((s) => s.group === g.id).map(navItem)}</div>
              </div>
            ))}
          </div>
          <VersionLine onOpen={() => pick({ section: 'diagnostics', body: 'update' })} />
        </nav>

        <main className="sp-main">
          {/* phones: a page's bar — ‹ back to the list, its name */}
          <div className="sp-bar">
            <button className="sp-bar-btn" data-act="back" onClick={() => setPhonePage(false)} aria-label={tr('全部设置')}><Icon name="chevronLeft" size={22} /></button>
            <span className="sp-bar-title">{searching ? tr('搜索设置') : sec.l}</span>
            <button className="sp-bar-btn" data-act="close" onClick={close} aria-label={tr('关闭设置')}><Icon name="close" size={20} /></button>
          </div>
          <button className="icon-btn sp-x" data-act="close" onClick={close} title={tr('关闭 (Esc)')} aria-label={tr('关闭设置')}><Icon name="close" size={18} /></button>
          <div className="sp-scroll" ref={scroller}>
            <div className="sp-inner">
              {searching ? (
                <SearchResults q={q} hits={hits} pick={pick} />
              ) : (
                <Page key={sec.id} sec={sec} tab={target.tab} reveal={target.reveal} moreOpen={moreOpen} setMoreOpen={setMoreOpen} setTab={(tab) => go({ section: sec.id, tab })} />
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

/** Nav row statuses: login (the server's shared `config.auth`). Nothing that spawns MCP servers. */
function useNavStatus() {
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    useStore.getState().checkAuth().then((a) => live && setLoggedIn(typeof a?.loggedIn === 'boolean' ? a.loggedIn : null)).catch(() => {});
    return () => { live = false; };
  }, []);
  return navStatus({ loggedIn });
}

/** Bottom-left: the app version and whether it is current (desktop); click → 高级 › 诊断与更新. */
function VersionLine({ onOpen }: { onOpen: () => void }) {
  const [st, setSt] = useState<UpdateState | null>(null);
  useEffect(() => {
    if (!desktop?.onUpdate) return;
    const off = desktop.onUpdate((s: UpdateState) => setSt(s));
    void desktop.updateState?.().then((s) => s && setSt(s));
    return off;
  }, []);
  const note = st?.status === 'none' ? tr('已是最新') : st?.status === 'available' ? tr('有新版本 {version}', { version: st.version ?? '' }) : st?.status === 'downloaded' ? tr('重启即可更新') : st?.status === 'downloading' ? tr('下载更新中') : '';
  return (
    <button className="sp-ver" onClick={onOpen} title={trAs('更新', 'Updates')}>
      <span className={clsx('dot', st?.status === 'none' && 'ok', (st?.status === 'available' || st?.status === 'downloaded') && 'new')} />
      {desktop ? `Claude Web ${desktop.version}` : tr('Claude Web · 网页版')}{note && ` · ${note}`}
    </button>
  );
}

/** A tap anywhere on a row whose control is one switch flips it (phones: spec #phone 「整行都能点」). */
function rowTap(e: MouseEvent<HTMLDivElement>) {
  if (!useStore.getState().mobile) return;
  const t = e.target as HTMLElement;
  if (t.closest('button, a, input, textarea, select, label, [role="switch"], [role="button"], [role="combobox"]')) return;
  const ctl = e.currentTarget.querySelector(':scope > .sp-row > .ctl');
  const sw = ctl?.querySelectorAll('[role="switch"]');
  if (sw?.length === 1 && ctl!.children.length === 1) (sw[0] as HTMLButtonElement).click();
}

/**
 * One row: name + one sentence + the control on the right (the sentence without keyboard words on a phone). Shared
 * with 自动化 › Bot › 设置 (bots/BotSettings.tsx): `area` names the place in its error card.
 */
export function EntryRow({ e, area, reveal }: { e: EntryMeta; area: string; reveal?: string }) {
  const mobile = useStore((s) => s.mobile);
  return (
    <div className={clsx('sp-row-wrap', e.wide && 'wide', reveal === e.id && 'reveal')} data-entry={e.id} onClick={rowTap}>
      <ErrorBoundary area={tr('{area} · {label}', { area, label: e.label })} compact>
        <Row label={e.label} hint={mobile ? e.touchHint ?? e.hint : e.hint} tag={e.tag}>{CONTROLS[e.id](e)}</Row>
      </ErrorBoundary>
    </div>
  );
}
const areaOf = (sec: SectionMeta) => tr('设置 · {l}', { l: sec.l });

/** 更多选项: the page's low-frequency rows and parts. Mounted on first open (their requests wait until then), kept after. */
function More({ open, onToggle, hint, children }: { open: boolean; onToggle: () => void; hint: string; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true); // in this render, so a reveal / scroll right after opening finds the rows
  return (
    <div className={clsx('sp-more', open && 'open')}>
      <button className="sp-more-h" aria-expanded={open} onClick={onToggle}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />{tr('更多选项')}{hint && !open && <span className="faint">· {hint}</span>}
      </button>
      {mounted && <div className="sp-more-body" hidden={!open}>{children}</div>}
    </div>
  );
}

function Page({ sec, tab, reveal, moreOpen, setMoreOpen, setTab }: { sec: SectionMeta; tab?: string; reveal?: string; moreOpen: boolean; setMoreOpen: (v: boolean) => void; setTab: (id: string) => void }) {
  const t = activeTab(sec, tab);
  const entries = entriesOn(sec, t?.id);
  const main = entries.filter((e) => !e.more);
  const moreEntries = entries.filter((e) => e.more);
  const bodies = t ? t.bodies : sec.bodies ?? [];
  const moreBodies = t ? t.more ?? [] : sec.more ?? [];
  const parts = bodies.length + moreBodies.length;
  const blocks: { h?: string; rows: EntryMeta[] }[] = [];
  for (const e of main) {
    const last = blocks[blocks.length - 1];
    if (last && last.h === e.block) last.rows.push(e);
    else blocks.push({ h: e.block, rows: [e] });
  }
  const body = (b: BodyId) => (
    <div key={b} className="sp-body" data-body={b}>
      <ErrorBoundary area={parts === 1 && !t ? tr('设置 · {l}', { l: sec.l }) : tr('设置 · {l} · {l2}', { l: sec.l, l2: BODY_INFO[b].l })} resetKeys={[sec.id, t?.id]}>{BODIES[b](reveal)}</ErrorBoundary>
    </div>
  );
  return (
    <>
      <h1 className="sp-title">{sec.l}</h1>
      <div className="sp-lead">{sec.desc}</div>
      {/* 设置 › 模型 (spec #pages 「设置弹窗」 note 1): the big board of sources, accounts, routing and usage opens
          full-page from here */}
      {sec.id === 'model' && <ModelHubLink />}
      {sec.tabs && (
        <div className="sp-tabs" role="tablist">
          {sec.tabs.map((x) => <button key={x.id} role="tab" aria-selected={x.id === t?.id} data-tab={x.id} className={clsx(x.id === t?.id && 'on')} onClick={() => setTab(x.id)}>{x.l}</button>)}
        </div>
      )}
      {blocks.map((b, i) => (
        <div key={b.h ?? i}>
          {b.h && <div className="sp-blk-h">{b.h}</div>}
          <div className="sp-card">{b.rows.map((e) => <EntryRow key={e.id} e={e} area={areaOf(sec)} reveal={reveal} />)}</div>
        </div>
      ))}
      <div key={t?.id ?? 'page'} className="sp-bodies">{bodies.map(body)}</div>
      {(moreEntries.length > 0 || moreBodies.length > 0) && (
        <More key={`more-${t?.id ?? ''}`} open={moreOpen} onToggle={() => setMoreOpen(!moreOpen)} hint={moreHint(sec, t?.id)}>
          {moreEntries.length > 0 && <div className="sp-card">{moreEntries.map((e) => <EntryRow key={e.id} e={e} area={areaOf(sec)} reveal={reveal} />)}</div>}
          {moreBodies.map(body)}
        </More>
      )}
    </>
  );
}

function SearchResults({ q, hits, pick }: { q: string; hits: SettingsHit[]; pick: (t: SettingsTarget) => void }) {
  return (
    <>
      <h1 className="sp-title q">{tr('搜索「{q}」', { q: q.trim() })}</h1>
      <div className="sp-lead">{hits.length ? tr('{hitsCount} 条结果', { hitsCount: hits.length }) : tr('没有匹配的设置。试试别的说法，或者换成英文 / 旧名称。')}</div>
      <div className="sp-hits">
        {hits.map((h) => {
          switch (h.kind) {
            case 'entry':
              return (
                <div key={`e:${h.entry.id}`} className="sp-hit">
                  <button className="sp-crumb" title={tr('打开这一页')} onClick={() => pick({ section: h.section.id, tab: h.entry.tab, reveal: h.entry.id, more: h.entry.more })}>{h.crumb}</button>
                  <div className="sp-card"><EntryRow e={h.entry} area={areaOf(h.section)} /></div>
                </div>
              );
            case 'away-entry':
              return (
                <div key={`a:${h.entry.id}`} className="sp-hit" data-away={h.target.to}>
                  <button className="sp-crumb" title={tr('打开这一页')} onClick={() => goAway(h.target)}>{h.crumb}</button>
                  <div className="sp-card"><EntryRow e={h.entry} area={h.crumb} /></div>
                </div>
              );
            case 'away':
              return (
                <button key={`x:${h.id}`} className="sp-jump" data-target={`away:${h.id}`} onClick={() => goAway(h.target)}>
                  <Icon name={h.ic} size={15} />
                  <span className="t">{h.title}</span>
                  <span className="sp-crumb">{h.crumb}</span>
                  <Icon name="external" size={14} />
                </button>
              );
            default:
              return (
                <button
                  key={`p:${h.section.id}:${h.tab?.id ?? ''}:${h.body ?? ''}:${h.reveal ?? ''}`}
                  className="sp-jump"
                  data-target={h.reveal ?? `${h.section.id}${h.tab ? `/${h.tab.id}` : ''}${h.body ? `#${h.body}` : ''}`}
                  onClick={() => pick({ section: h.section.id, tab: h.tab?.id, body: h.body, reveal: h.reveal, more: h.more })}
                >
                  <Icon name={h.section.ic} size={15} />
                  <span className="t">{h.title}</span>
                  <span className="sp-crumb">{h.crumb}</span>
                  <Icon name="chevronRight" size={14} />
                </button>
              );
          }
        })}
      </div>
    </>
  );
}
