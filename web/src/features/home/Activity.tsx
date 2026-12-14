import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ActivitySnapshot, UpstreamStatus } from '@shared';
import { useStore } from '@/store';
import { ws } from '@/ws/client';
import { dateLocale, tr } from '@/i18n';
import { Icon } from '@/ui/icons';
import { Viewer } from '@/ui/Viewer';
import { Select } from '@/ui/Select';
import { Segmented } from '@/ui/Segmented';
import { fmtTok } from '@/util';
import { displayModelId } from '@/features/models/presentation';
import { resetIn } from '@/features/sidebar/UsageRing';
import { activitySummary, heatCells, projectLabels, projectSessions, timelineStep, type Metric, type Period, type Summary } from './activity-model';

const count = (n: number) => n.toLocaleString(dateLocale());
const tokens = (n: number) => n >= 1e9 ? `${+(n / 1e9).toFixed(2)}B` : fmtTok(n);
const dayText = (day: number) => new Date(day * 86400000).toLocaleDateString(dateLocale(), { month: 'short', day: 'numeric', timeZone: 'UTC' });
const percent = (ratio: number | null) => ratio === null ? '—' : `${+(100 * ratio).toFixed(1)}%`;
const modelName = (model?: string) => model ? displayModelId(model) : tr('未标注模型');
let pending: Promise<ActivitySnapshot> | undefined;
function snapshot() {
  return pending ??= ws.request<ActivitySnapshot>({ kind: 'ledger.activity' }).finally(() => { pending = undefined; });
}

function Timeline({ summary, today, period }: { summary: Summary; today: number; period: Period }) {
  const [metric, setMetric] = useState<Metric>('tokens');
  const [selected, setSelected] = useState<number>();
  const cells = useMemo(() => heatCells(today, period, summary.days, metric), [today, period, summary, metric]);
  const locale = dateLocale();
  const ticks = useMemo(() => {
    if (!period) return [];
    const fmt = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
    return cells.map((c, i) => period === 7 || i === period - 1 || (i % 7 === 0 && i < period - 3)
      ? fmt.format(new Date(c.day * 86400000)) : '');
  }, [cells, locale, period]);
  const cell = cells.find((c) => c.day === selected);
  const label = metric === 'turns' ? tr('完成轮数') : tr('Token 用量');
  const amount = (n: number) => metric === 'turns' ? tr('{n} 轮', { n: count(n) }) : tr('{n} 个 Token', { n: count(n) });
  const choose = (el: EventTarget) => {
    const day = (el as HTMLElement).dataset.day;
    if (day) setSelected(Number(day));
  };
  return (
    <div className="ha-history" onPointerLeave={() => setSelected(undefined)}>
      <div className="ha-caption">
        <button type="button" className="ha-metric" onClick={() => setMetric(metric === 'turns' ? 'tokens' : 'turns')} title={tr('切换 Token 用量和完成轮数')}>
          {label}<Icon name="refresh" size={11} />
        </button>
        <span>{cell ? `${dayText(cell.day)} · ${amount(cell.value)}` : `${dayText(cells[0].day)} – ${dayText(today)}`}</span>
      </div>
      <div className={period ? 'ha-bars' : 'ha-heat'} tabIndex={0} role="group" aria-label={period ? tr('每日活动，按左右方向键查看') : tr('每日活动，按上下键切换日期，左右键切换周')}
        onPointerOver={(e) => choose(e.target)} onClick={(e) => choose(e.target)}
        onKeyDown={(e) => {
          const next = timelineStep(e.key, period, cell?.day, cells[0].day, today);
          if (next === undefined) return;
          e.preventDefault();
          setSelected(next);
        }} onBlur={() => setSelected(undefined)}>
        {cells.map((c, i) => <span key={c.day} aria-hidden data-day={c.future ? undefined : c.day} data-heat={c.level} data-chosen={c.day === selected || undefined}
          data-today={c.day === today || undefined} data-future={c.future || undefined}>
          {!!period && <i style={{ height: `${c.height}%` }} />}
          {ticks[i] && <small>{ticks[i]}</small>}
        </span>)}
      </div>
      <span className="ha-sr" aria-live="polite">{cell && `${dayText(cell.day)} · ${amount(cell.value)}`}</span>
    </div>
  );
}

function Overview({ info, today, period }: { info: Summary; today: number; period: Period }) {
  const most = info.models.find((m) => m.name);
  const stats = [
    [tr('对话数'), count(info.sessions)], [tr('完成轮数'), count(info.turns)],
    [tr('Token 总量'), tokens(info.tokens), tr('输入 {input} · 输出 {output}，包含缓存', { input: count(info.input), output: count(info.output) })],
    [tr('活跃天数'), count(info.days.size)], [tr('缓存命中率'), percent(info.hit), tr('读取缓存的 Token 占全部输入的比例')],
    [tr('常用模型'), most ? modelName(most.name) : '—', most?.name],
  ];
  return (
    <>
      <dl className="ha-figures">{stats.map(([k, v, tip]) => <div key={k} title={tip || v}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <Timeline key={period} summary={info} today={today} period={period} />
    </>
  );
}

function Models({ info }: { info: Summary }) {
  return (
    <div className="ha-scroll ha-models">
      <div className="ha-line ha-labels"><span>{tr('模型')}</span><span>{tr('轮数')}</span><span>{tr('Token')}</span><span>{tr('缓存命中')}</span></div>
      {info.models.map((m) => <div className="ha-line" key={m.name}>
        <div><strong title={m.name}>{modelName(m.name)}</strong><span className="ha-linebar"><i style={{ width: percent(m.turns / info.turns) }} /></span></div>
        <span>{count(m.turns)}</span><span title={count(m.tokens)}>{tokens(m.tokens)}</span><span>{percent(m.input ? m.read / m.input : null)}</span>
      </div>)}
    </div>
  );
}

// Only display existing snapshots. Do not ask a provider, start a sidecar or trigger a key/credential probe.
function Quotas() {
  const limits = useStore((s) => s.limits);
  const [accounts, set] = useState<UpstreamStatus['accounts']>();
  useEffect(() => {
    let live = true;
    void ws.request<UpstreamStatus>({ kind: 'upstreams.status' }).then((s) => { if (live) set(s.accounts); }, () => { if (live) set([]); });
    return () => { live = false; };
  }, []);
  const rows = (limits?.ok ? limits.windows : []).map((w) => ({ source: 'Claude', label: w.label, pct: w.percent as number | undefined, reset: w.resetsAt }));
  for (const a of accounts ?? []) for (const w of a.quota?.windows ?? []) {
    rows.push({ source: a.name, label: w.label, pct: w.usedPct ?? (w.limit && w.used !== undefined ? w.used / w.limit * 100 : undefined), reset: w.resetAt && Number.isFinite(new Date(w.resetAt).getTime()) ? new Date(w.resetAt).toISOString() : null });
  }
  if (!rows.length) return <div className="ha-blank" role="status">{accounts ? <>
    <Icon name="gauge" size={22} />
    <strong>{tr('暂无配额数据')}</strong>
    <span>{tr('其他订阅和 API Key 的剩余额度请到服务方查看。')}</span>
  </> : tr('正在读取本机记录…')}</div>;
  return <div className="ha-scroll ha-limits">
    {rows.map(({ source, label, pct, reset }, i) => <div key={i}>
      <div className="ha-caption"><strong>{source} · {label}</strong><span>{pct == null ? tr('额度未知') : tr('已用 {pct}', { pct: percent(pct / 100) })}</span></div>
      {pct != null && <span className="ha-linebar"><i data-hot={pct >= 90 || undefined} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /></span>}
      {reset && <small title={new Date(reset).toLocaleString(dateLocale())}>{Date.parse(reset) > Date.now() ? resetIn(reset) : tr('等待更新')}</small>}
    </div>)}
  </div>;
}

export function Activity({ visible, mobile, compact }: { visible: boolean; mobile: boolean; compact: boolean }) {
  const enabled = useStore((s) => s.settings['ui.homeActivity'] !== false);
  const ready = useStore((s) => s.connected && s.metaLoaded && s.sessionsListed);
  const projects = useStore((s) => s.workspaces);
  const sessions = useStore((s) => s.sessions);
  const meta = useStore((s) => s.sessionMeta);
  const [data, setData] = useState<ActivitySnapshot>();
  const [error, setError] = useState(false);
  const [forced, force] = useState(false);
  const [reload, retry] = useState(0);
  const [tab, setTab] = useState<'overview' | 'models' | 'quota'>('overview');
  const [project, setProject] = useState('');
  const [period, setPeriod] = useState<Period>(0);
  const [overlay, showOverlay] = useState(false);
  const expanded = overlay || (!compact && (forced || (!mobile && enabled)));
  useEffect(() => { if (!visible || !ready) showOverlay(false); }, [visible, ready]);
  useEffect(() => { force(false); }, [mobile]);
  useEffect(() => { if (!enabled) force(false); }, [enabled]);
  useEffect(() => {
    if (!ready || !visible || !expanded) return;
    let live = true;
    const load = () => {
      if (document.hidden) return;
      setError(false);
      void snapshot().then((next) => { if (live) setData(next); }, () => { if (live) setError(true); });
    };
    load();
    document.addEventListener('visibilitychange', load);
    return () => { live = false; document.removeEventListener('visibilitychange', load); };
  }, [ready, visible, expanded, reload]);
  const projectOptions = useMemo(() => [{ value: '', label: tr('全部项目') }, ...projectLabels(projects)], [projects]);
  const picked = projects.find((w) => w.id === project);
  const ids = useMemo(() => picked ? projectSessions(picked, sessions, meta) : undefined, [picked, sessions, meta]);
  const info = useMemo(() => data && activitySummary(data, period, ids), [data, period, ids]);
  const open = expanded && (forced || !!data?.rows.length || error);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  useLayoutEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    toggleButton.current?.focus({ preventScroll: true });
  }, [open]);
  const toggle = () => {
    toggled.current = true;
    force(!open);
    if (!mobile && enabled === open) void useStore.getState().setSetting('ui.homeActivity', !open);
  };
  if (!ready) return null;
  const trigger = <button ref={toggleButton} className="ha-open" type="button" data-id="activity-open"
    aria-expanded={overlay} aria-haspopup={compact || overlay ? 'dialog' : undefined}
    onClick={compact ? () => showOverlay(true) : toggle}><Icon name="usage" size={14} />{tr('查看用量')}</button>;
  if (!open && !overlay) return trigger;
  const board = (
    <section className="ha-board" aria-label={tr('首页用量概览')} data-id="home-activity">
      <div className="ha-row">
        <Segmented className="ha-tabs" arrows label={tr('用量视图')} options={[{ value: 'overview', label: tr('概览') }, { value: 'models', label: tr('模型') }, { value: 'quota', label: tr('配额') }]} value={tab} onChange={setTab} />
        {tab !== 'quota' && <div className="ha-filters">
          <Select className="ha-select" value={picked?.id ?? ''} options={projectOptions} title={picked?.path} onValueChange={(s) => setProject(String(s))} label={tr('按项目筛选')} />
          <Segmented className="ha-period" arrows label={tr('时间范围')} options={[{ value: '0', label: tr('全部') }, { value: '30', label: tr('30 天') }, { value: '7', label: tr('7 天') }]} value={String(period)} onChange={(s) => setPeriod(Number(s) as Period)} />
        </div>}
        {!overlay && <button ref={toggleButton} className="icon-btn ha-collapse" type="button" aria-expanded title={tr('收起用量概览')} aria-label={tr('收起用量概览')} onClick={toggle}><Icon name="chevronUp" size={15} /></button>}
      </div>
      {tab === 'quota' ? <Quotas /> : error ? <div className="ha-blank">{tr('读取用量失败')}<button className="btn sm" onClick={() => retry((n) => n + 1)}>{tr('重试')}</button></div> :
        !info || !data ? <div className="ha-blank">{tr('正在读取本机记录…')}</div> :
        !info.turns ? <div className="ha-blank">{tr('这里还没有已完成的对话轮次。')}</div> :
        tab === 'models' ? <Models info={info} /> : <Overview info={info} period={period} today={data.today} />}
      <div className="ha-foot">
        <button className="ha-link" onClick={() => { showOverlay(false); useStore.getState().openSettings({ section: 'usage' }); }}><Icon name="monitor" size={13} />{tab === 'quota' ? tr('查看本机用量') : tr('本机记录 · 仅含已完成的轮次')}<Icon name="arrowRight" size={12} /></button>
        {tab === 'overview' && !period && !!info?.turns && <span className="ha-key">{tr('少')}{[0, 1, 2, 3, 4].map((n) => <i key={n} data-heat={n} />)}{tr('多')}</span>}
      </div>
    </section>
  );
  if (!overlay) return board;
  return <>{trigger}
    <Viewer label={tr('首页用量概览')} className="ha-overlay" returnFocus={toggleButton.current} onClose={() => showOverlay(false)}>
      <div className="ha-stage" onClick={(e) => { if (e.target === e.currentTarget) showOverlay(false); }}>{board}</div>
    </Viewer>
  </>;
}
