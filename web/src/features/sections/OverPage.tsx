import { useEffect, useRef } from 'react';
import { useStore } from '@/store';
import { clsx } from '@/util';
import { Icon, type IconName } from '@/ui/icons';
import { anchoredMenuOpen } from '@/ui/menus';
import { SidebarReveal } from '@/features/workbench/pane-edge';
import { tr } from '@/i18n';
import { pageFrame } from './frame';

/** Something else has the keyboard's Esc: a dialog, a menu, the palette, the settings page, the shortcut sheet. */
const escTaken = () => {
  const st = useStore.getState();
  return !!st.settingsOpen || st.paletteOpen || st.shortcutsOpen || anchoredMenuOpen() || !!document.querySelector('.modal-bg, .menu, .cmdk');
};

/** Back from the page: the keyboard goes to the conversation's composer in front (not left on <body>). */
function focusComposer() {
  requestAnimationFrame(() => {
    const a = document.activeElement;
    // something else took it (a new conversation, the other page, a row of the section's sidebar…)
    if (a && a !== document.body && !a.closest('.over-page')) return;
    // the focused pane's, else a 值班 Bot's conversation on the page in front, else any pane's — one that is on
    // screen (a page that is only hidden keeps its composer mounted)
    const shown = (sel: string) => [...document.querySelectorAll<HTMLTextAreaElement>(sel)].find((x) => x.getClientRects().length > 0);
    const t = shown('.pane.focused .composer textarea') ?? shown('.bot-thread .composer textarea') ?? shown('.pane .composer textarea');
    t?.focus({ preventScroll: true });
  });
}

export interface OverTab { id: string; label: string; icon: IconName; count?: React.ReactNode; title?: string }

/**
 * A page laid over the main area — 自动化, 自定义, Artifacts… (spec 2026-10-10-ui-structure §2.2). Mounted once it has
 * been opened and only hidden after that; while it is open it has the keyboard (the panes under it are inert) and
 * closing gives the keyboard back to the composer. It closes with Esc, its ×, a conversation or 新对话 picked in the
 * sidebar — whenever the main area is sent somewhere (automation/state.ts `installAutomation`).
 *
 * `name` prefixes the class names the page had before the pages shared this shell (`auto-page`, `auto-head`…):
 * tests and scripts find the pages by them; the style sheet uses the shared `over-*` ones.
 *
 * `tabs`: the page's own parts; drawn when the caller says so (`showTabs`). The sidebar never shows a page's parts any
 * more (redesign 2026-11 stage 1: it stays the conversation list), so most pages always do.
 *
 * A page of a family (sections/frame.ts — 自动化's three pages) gets the family's heading and tab row instead of its
 * own heading; its own title (when it is not its label) and line go under the tabs, and its own column, if it has one,
 * stands at its left on a desktop (there its own tabs are not drawn: the column lists the same).
 */
export function OverPage(p: {
  name: string;
  label: string;
  open: boolean;
  onClose(): void;
  title: string;
  desc?: string;
  tab: string;
  tabs: OverTab[];
  showTabs: boolean;
  onTab(id: string): void;
  actions?: React.ReactNode;
  narrow?: boolean;
  /** Esc: put away something inside the page first (a drawer, a detail view); true = handled, the page stays */
  onEscape?(): boolean;
  /** false: no head row on a desktop (the page's columns carry their own heads — the Bot page); a phone keeps it */
  head?: boolean;
  /** a family page's own control at the end of the family's tab row (运行中's 列表 / 网吧) */
  tabsEnd?: React.ReactNode;
  children: React.ReactNode;
}) {
  const mobile = useStore((s) => s.mobile);
  const root = useRef<HTMLDivElement>(null);
  // the page takes the keyboard when it opens; closing gives it back to the composer (review 7 M1)
  const wasOpen = useRef(p.open);
  useEffect(() => {
    if (p.open) {
      // A deep link may already have placed the cursor in a new form inside this page.
      if (!root.current?.contains(document.activeElement)) root.current?.focus({ preventScroll: true });
    } else if (wasOpen.current) focusComposer();
    wasOpen.current = p.open;
  }, [p.open]);
  // Esc also when the focus fell to <body> (a click on empty space, a closed menu) or sits in the section's sidebar
  // — unless something else owns it
  const close = useRef(p.onClose);
  close.current = p.onClose;
  const inner = useRef(p.onEscape);
  inner.current = p.onEscape;
  useEffect(() => {
    if (!p.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const a = document.activeElement;
      // on <body>, or on one of the section's own rows in the sidebar (they are this page's tabs: not in a field)
      if (a && a !== document.body && !a.closest('.sect-side')) return;
      if (a?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (escTaken()) return;
      if (inner.current?.()) return;
      close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [p.open]);
  const n = p.name;
  const frame = pageFrame(n);
  // a family page's own column (a desktop): it lists what the page's own tabs would, so those are not drawn
  const Side = !mobile ? frame?.Side : undefined;
  const showTabs = p.showTabs && !Side;
  const title = frame ? frame.title : p.title;
  // under a family's tabs: the page's own title (a conversation's name on 运行中) and its line
  const sub = frame && p.head !== false ? [p.title !== p.label ? p.title : '', p.desc].filter(Boolean).join(' · ') : '';
  return (
    <div
      className={clsx('over-page', `${n}-page`, mobile && 'phone', frame && 'in-family', Side && 'with-side')}
      hidden={!p.open}
      ref={root}
      tabIndex={-1}
      role="region"
      aria-label={p.label}
      data-tab={p.tab}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        const t = e.target as HTMLElement;
        if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
        // a dialog / menu inside the page has the key: it closes itself, not the page under it
        if (t.closest('.modal-bg, .menu, [role="dialog"]') || escTaken()) return;
        e.preventDefault();
        if (p.onEscape?.()) return;
        p.onClose();
      }}
    >
      {(p.head !== false || mobile || frame) && <div className={clsx('over-head', `${n}-head`, p.narrow && 'narrow')}>
        <SidebarReveal />
        {/* the title and the actions span the content's width (新建 lines up with the list's right edge, review 7 M13) */}
        <div className={clsx('over-head-in', `${n}-head-in`)}>
          <div className="over-title">
            <h2>{title}</h2>
            {frame ? frame.desc && <span className="over-sub">{frame.desc}</span> : p.desc && !showTabs && <span className="over-sub">{p.desc}</span>}
          </div>
          <span className="grow" />
          {p.actions}
        </div>
        <button className="icon-btn over-close" title={tr('关闭 (Esc)')} aria-label={tr('关闭{label}', { label: frame ? frame.title : p.label })} onClick={p.onClose}><Icon name="close" size={16} /></button>
      </div>}
      {frame && <div className="fam-line"><frame.Tabs />{p.tabsEnd}</div>}
      {sub && <div className={clsx('over-desc fam-sub', `${n}-desc`)} title={sub}>{sub}</div>}
      {showTabs && (
        <div className={clsx('utabs over-tabs', `${n}-tabs`)} role="tablist" aria-label={p.label}>
          {p.tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={p.tab === t.id} className={clsx('ht', p.tab === t.id && 'on')} data-id={t.id} title={t.title} onClick={() => p.onTab(t.id)}>
              <Icon name={t.icon} size={14} />{t.label}{t.count}
            </button>
          ))}
        </div>
      )}
      {!frame && showTabs && p.desc && <div className={clsx('over-desc', `${n}-desc`)}>{p.desc}</div>}
      {Side ? (
        <div className="over-cols">
          <div className="over-side"><Side /></div>
          <div className="over-main">{p.children}</div>
        </div>
      ) : p.children}
    </div>
  );
}
