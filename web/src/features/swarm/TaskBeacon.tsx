import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useRunTime } from '@/ui/useRunTime';
import { useStore } from '@/store';
import { AGENT_ICONS, Icon } from '@/ui/icons';
import { tr } from '@/i18n';
import { openBackground, useBackground } from '../background/state';
import { useOrch } from '../orchestra/state';
import { openFromSidebar } from '../sidebar/rows';
import { Popover } from '../composer/Popover';
import { clock } from '../background/model';
import { endedBeacons, indexSessions, liveBeacons, percentage, remember, type Beacon, type Runner } from './beacon';
import './beacon.css';

const compactKey = 'ui.taskBeacon.compact';
const yKey = 'ui.taskBeacon.position';
const quietKey = 'ui.taskBeacon.quiet';

function save(key: string, value: unknown) {
  const st = useStore.getState();
  void st.setSetting(key, value).catch(e => st.toast(e.message));
}

function useSignals() {
  const sessions = useStore(s => s.sessions);
  const index = useMemo(() => indexSessions(sessions), [sessions]);
  const meta = useStore(s => s.sessionMeta);
  const background = useBackground(s => s.sessions);
  const runs = useOrch(s => s.runs);
  // Streamed text never changes the signature. Get fresh rows only for a runner transition or result.
  const signature = useStore(s => Object.values(s.open).map(o =>
    [o.sessionId, o.state, o.pending.length, o.conv.lastResult?.id, o.conv.turnStartedAt].join(':')).join('\n'));
  const open = useMemo(() => {
    const out: Record<string, Runner> = Object.create(null);
    for (const o of Object.values(useStore.getState().open)) {
      const r = o.conv.lastResult;
      out[o.sessionId] = { state: o.state, pending: o.pending.length, since:o.conv.turnStartedAt,
        failure: r?.isError && !r.fromHistory && r.errorKind !== 'aborted' && !/interrupt|cancel|abort/i.test(r.terminalReason || r.subtype) ? r.id : undefined,
        result: r && !r.isError && !r.fromHistory && r.subtype === 'success' ? r.id : undefined };
    }
    return out;
  }, [signature]);
  return useMemo(() => ({ ...index, meta, background, runs, open }), [index, meta, background, runs, open]);
}

function useBeacons() {
  const signals = useSignals();
  const live = useMemo(() => liveBeacons(signals), [signals]);
  const previous = useRef<Beacon[]>([]);
  const [recent, setRecent] = useState<(Beacon & { expires:number })[]>([]);
  useEffect(() => {
    const ended = endedBeacons(previous.current, live, signals);
    previous.current = remember(previous.current, live);
    const expires = Date.now() + 12_000;
    setRecent(old => {
      if (!old.length && !ended.length) return old;
      const keep = old.filter(r => {
        if (live.some(l => l.key === r.key) || ended.some(e => e.key === r.key)) return false;
        if (r.kind === 'orch') return true;
        const session = signals.sessions.get(r.id);
        return !session?.archived && !session?.peer?.offline && !signals.meta[r.id]?.botId;
      });
      if (!ended.length && keep.length === old.length) return old;
      return [...ended.map(e => ({ ...e, expires })), ...keep].slice(0, 3);
    });
  }, [live, signals]);
  useEffect(() => {
    if (!recent.length) return;
    const timeout = window.setTimeout(() => setRecent(old => old.filter(r => r.expires > Date.now())),
      Math.max(0, Math.min(...recent.map(r => r.expires)) - Date.now()) + 10);
    return () => clearTimeout(timeout);
  }, [recent]);
  return [...live, ...recent.filter(r => !live.some(l => l.key === r.key))];
}

function Ring({ row }: { row: Beacon }) {
  const { state, progress, agent, kind } = row;
  const percent = progress && 100 * progress.done / progress.total;
  const name = state === 'waiting' ? 'bell' : state === 'done' ? 'check' : state === 'failed' ? 'alert' :
    kind === 'orch' ? 'workflow' : kind === 'bg' ? 'agent' : AGENT_ICONS[agent || 'claude'] || 'agent';
  return <span className="tb-ring" aria-hidden="true" data-state={state} data-rolling={state === 'running' && !progress || undefined}>
    <svg viewBox="0 0 32 32" fill="none" strokeWidth="2.4">
      <circle cx="16" cy="16" r="13.5" opacity=".22" />
        <circle cx="16" cy="16" r="13.5" pathLength="100" strokeLinecap="round"
          strokeDasharray={percent != null ? `${percent} 100` : state === 'running' ? '31 69' : undefined} />
    </svg>
    <Icon name={name} size={14} />
  </span>;
}

function describe(row: Beacon) {
  const state = row.state === 'waiting' ? tr('等你确认') : row.state === 'done' ? tr('刚刚完成') : row.state === 'failed' ? tr('任务失败') :
    row.kind === 'bg' ? tr('后台运行中') : row.kind === 'orch' ? tr('编排中') : tr('运行中');
  if (row.progress) return tr('{state} · 已完成 {done}/{total}', { state, ...row.progress });
  if (row.taskIds?.length && row.state === 'running') return tr('后台运行中 · {n} 个任务', { n: row.taskIds.length });
  return state;
}

const position = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? Math.min(88, Math.max(12, v)) : 34;

function Elapsed({ since }: { since:number }) {
  const ref = useRef<HTMLTimeElement>(null);
  const now = useRunTime(ref, since > 0);
  return <time ref={ref}>{since > 0 && since <= now ? clock(now - since) : ''}</time>;
}

function TaskCopy({ row }: { row: Beacon }) {
  return <span className="tb-copy" data-state={row.state}>
    <strong>{row.title}</strong>
    <small>{describe(row)}{row.since != null && <Elapsed since={row.since}/>}</small>
    {row.detail && row.title !== row.detail && <span>{row.detail}</span>}
  </span>;
}

/** The rail lives in the middle column, so opening a dock or resizing a sidebar never covers its tools. */
function Rail({ rows }: { rows: Beacon[] }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const [panel, show] = useState<'tasks' | 'options'>();
  const [hot, point] = useState<number>();
  const [small, limit] = useState(false);
  const [dragging, moving] = useState(false);
  const compact = useStore(s => s.settings[compactKey] === true);
  const quiet = useStore(s => s.settings[quietKey] === true);
  const y = useStore(s => position(s.settings[yKey]));
  const mobile = useStore(s => s.mobile);
  const drag = useRef<{ id:number; start:number; base:number; height:number; at?:number; released?:boolean } | null>(null);
  const close = (focus: boolean) => {
    show(undefined);
    point(undefined);
    if (focus) (panel === 'options' ? gear : anchor).current?.focus({ preventScroll:true });
  };
  const label = tr('任务动态');
  const options = tr('任务条设置');
  const hint = describe(rows[0]) + ' · ' + rows[0].title;
  const open = (r: Beacon) => {
    close(false);
    if (r.kind === 'orch') useOrch.getState().ask('open', r.id);
    else if (r.kind === 'bg' && r.state === 'running') openBackground(r.id, r.taskIds?.[0]);
    else openFromSidebar(r.id, 'replace');
  };
  useEffect(() => {
    const host = dock.current?.parentElement;
    if (mobile || !host) return;
    const ro = new ResizeObserver(([entry]) => limit(entry.contentRect.width < 570 || entry.contentRect.height < 470));
    ro.observe(host);
    return () => ro.disconnect();
  }, [mobile]);
  const max = compact || mobile || small ? 1 : 3;
  const items = rows.slice(0, max);
  const hover = hot != null && !dragging && !panel && !mobile ? items[hot] : undefined;
  const alert = rows.find(r => r.state === 'waiting' || r.state === 'failed') ?? rows.find(r => r.state === 'done');
  const toggle = () => { save(compactKey, !compact); close(true); };
  const applyY = (value:number) => dock.current?.style.setProperty('--tb-y', value + '%');
  const cancel = () => { applyY(y); drag.current = null; moving(false); };
  const preview = (el:EventTarget) => {
    if (mobile || panel || dragging || !(el instanceof Element)) return;
    const item = el.closest<HTMLElement>('.tb-unit');
    point(item ? Number(item.dataset.ring) : 0);
  };
  return <div className="tb-dock" ref={dock} data-moving={dragging || undefined} data-panel={panel}
    data-mini={max === 1 || undefined} data-count={items.length} style={{ '--tb-y':y + '%' } as CSSProperties}>
    <button type="button" className="tb-rail" ref={anchor} data-compact={compact || undefined}
      aria-label={tr('任务动态，{n} 项', { n: rows.length })} aria-description={mobile ? hint : hint + ' · ' + tr('点击查看任务，上下拖动调整位置')}
      aria-haspopup="dialog" aria-expanded={panel === 'tasks'}
      onKeyDown={e => {
        if (e.key === 'Escape') { point(undefined); cancel(); }
        if (mobile || !e.altKey || !['ArrowUp','ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        save(yKey, position(y + (e.key === 'ArrowDown' ? 5 : -5)));
      }}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) point(0); }} onBlur={() => point(undefined)}
      onPointerEnter={e => { if (e.pointerType !== 'touch') preview(e.target); }}
      onPointerLeave={() => point(undefined)}
      onPointerDown={e => {
        if (mobile || e.button !== 0 || !e.isPrimary || panel) return;
        e.preventDefault();
        e.stopPropagation();
        drag.current = { id:e.pointerId, start:e.clientY, base:y, height:dock.current?.parentElement?.clientHeight || 1 };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId)) {
          if (e.pointerType !== 'touch') preview(e.target);
          return;
        }
        if (d.at == null && Math.abs(e.clientY - d.start) < 5) return;
        if (d.at == null) { moving(true); point(undefined); }
        d.at = position(d.base + (e.clientY - d.start) / d.height * 100);
        applyY(d.at);
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={e => {
        const d = drag.current;
        if (d?.id === e.pointerId && !d.released) cancel();
      }}
      onPointerUp={e => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        d.released = true;
        if (d.at != null) { save(yKey, d.at); moving(false); }
      }}
      onClick={e => {
        if (!e.detail || drag.current?.at == null) show(panel === 'tasks' ? undefined : 'tasks');
        drag.current = null;
      }}>
      {items.map((row, i) => {
        const p = percentage(row.progress);
        return <span key={row.key} className="tb-unit" data-ring={i}>
          <Ring row={row} />
          {p != null && !mobile && !compact && <small>{p}%</small>}
        </span>;
      })}
      {rows.length > max && <span className="tb-extra">+{rows.length - max}</span>}
    </button>
    {!mobile && <button className="tb-options" type="button" ref={gear} aria-haspopup="dialog"
      aria-label={options} title={options} aria-expanded={panel === 'options'}
      onClick={() => show(panel === 'options' ? undefined : 'options')}><Icon name="settings" size={13}/></button>}
    {hover && <div className="tb-peek" aria-hidden="true"><TaskCopy row={hover}/>
      <span><Icon name="grip" size={12}/>{tr('点击查看任务，上下拖动调整位置')}</span>
    </div>}
    {!mobile && !quiet && alert && <div key={alert.key + alert.state} className="tb-signal" role="status"
      data-hide={!!hover || panel || dragging || undefined} data-state={alert.state}>
      <Icon name={alert.state === 'done' ? 'checkCircle' : alert.state === 'failed' ? 'alert' : 'bell'} size={14}/>
      {describe(alert)}
    </div>}
    {panel && <Popover anchor={panel === 'options' ? gear : anchor} className="tb-menu" label={panel === 'options' ? options : label} role="dialog" prefer="down" align="right" onClose={close}>
      {panel === 'tasks' ? <>
        <header><strong>{label}</strong><span>{rows.length}</span></header>
        {rows.map(row => <button key={row.key} type="button" data-mi className="cm-it" onClick={() => open(row)}>
          <Ring row={row} /><TaskCopy row={row}/>
          <Icon name="chevronRight" size={13} />
        </button>)}
        {!mobile && <div className="cm-sep"/>}
      </> : <header><strong>{options}</strong></header>}
      {!mobile && <button type="button" className="cm-it one" data-mi onClick={toggle}>
        <Icon name={compact ? 'chevronLeft' : 'chevronRight'} size={13} />
        {compact ? tr('展开任务条') : tr('收起为单个圆环')}
      </button>}
      {panel === 'options' && <>
        <button type="button" className="cm-it one" data-mi onClick={() => { save(quietKey,!quiet); close(true); }}>
          <Icon name="bell" size={13}/>{quiet ? tr('显示状态提示') : tr('仅显示圆环')}
        </button>
        <button type="button" className="cm-it one" data-mi onClick={() => { save(yKey,34); close(true); }}>
          <Icon name="refresh" size={13}/>{tr('恢复任务条位置')}
        </button>
      </>}
    </Popover>}
  </div>;
}

export function TaskBeacon({ covered }: { covered: boolean }) {
  const ready = useStore(s => s.connected && !(s.mobile && (s.sidebarOpen || s.sheetAt)));
  return ready ? <ConnectedBeacon covered={covered} /> : null;
}

function ConnectedBeacon({ covered }: { covered: boolean }) {
  const rows = useBeacons();
  return !covered && rows.length ? <Rail rows={rows} /> : null;
}
