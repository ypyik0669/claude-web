import { useContext, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useRunTime } from '@/ui/useRunTime';
import { tr } from '@/i18n';
import { Icon, type IconName } from '@/ui/icons';
import { useScopedSessionId, useStore } from '@/store';
import type { ToolUseBlock } from '@/model/conversation';
import { basename, clsx, fmtTok } from '@/util';
import { openAgent, openBackground, stopTask, useBgSession } from '../background/state';
import { agentColor, clock } from '../background/model';
import { LiveCtx, RunStoryCtx, StepStartCtx, TurnTouchCtx, WaitingCtx } from '../chat/turn-context';
import { getToolDef } from '../chat/tools/registry';
import { shortVerb, stepState } from '../chat/step-view';
import { ToolCard } from '../chat/ToolCard';
import { branches, branchTitle, duration, rollup, type Activity, type Branch, type State } from './run';
import { fetchedPages, trace, type RunStory } from './trace';
import './swarm.css';

const states: Record<State, string> = {
  active: tr('运行中'), done: tr('完成'), failed: tr('失败'), pending: tr('排队中'),
  stopped: tr('已停止'), waiting: tr('等你确认'), unknown: tr('未收到结果'), launched: tr('已转入后台'),
};
const symbols: Partial<Record<State, IconName>> = {
  done: 'check', failed: 'close', waiting: 'shield', stopped: 'stop', launched: 'arrowRight', unknown: 'minus',
};

function StateMark({ state }: { state: State }) {
  const symbol = symbols[state];
  return <span className="sw-state" data-state={state} title={states[state]} aria-hidden="true">
    {symbol ? <Icon name={symbol} size={state === 'waiting' ? 12 : 10} /> : <i/>}
  </span>;
}

function Trace({ item }: { item: Activity }) {
  const t = item.tool;
  if (!t) return <span className="sw-action" title={item.text}><Icon name={item.name ? getToolDef(item.name).icon : 'bolt'} size={13}/><span>{item.text}</span></span>;
  const def = getToolDef(t.name);
  const { verb, arg } = def.label(t.input);
  const target = def.category === 'edit' || def.category === 'read' ? basename(arg) : arg;
  const state = stepState(t);
  return <span className="sw-action" title={[verb, arg].filter(Boolean).join(' ')}>
    <Icon name={def.icon} size={12} />
    <span>{[shortVerb(verb) || t.name, target].filter(Boolean).join(' ')}</span>
    {(state === 'done' || state === 'failed') && <small data-state={state}>{states[state]}</small>}
  </span>;
}

function statusText(stats: ReturnType<typeof rollup>) {
  if (stats.waiting) return tr('{n} 项待确认', { n: stats.waiting });
  if (stats.active) return tr('{n} 项运行中', { n: stats.active });
  if (stats.queued) return tr('{n} 项排队中', { n: stats.queued });
  if (stats.failed) return tr('{n} 项失败', { n: stats.failed });
  if (stats.done === stats.total) return tr('全部完成');
  if (stats.stopped) return tr('已停止');
  return stats.launched ? tr('已转入后台') : tr('未收到结果');
}

const tone = (b: Branch) => ({ '--branch': agentColor(b.color) } as CSSProperties);
export function SwarmHint({ tools, sessionId, reveal }: { tools: ToolUseBlock[]; sessionId:string; reveal: () => void }) {
  const bg = useBgSession(sessionId);
  const ongoing = bg?.tasks.filter(task => task.status === 'running' && tools.some(t => t.id === task.toolUseId)).length;
  return <button className="sw-hint" type="button" onClick={reveal} data-live={ongoing || undefined}>
    <Icon name="orchestra" size={13}/>
    {ongoing ? tr('{n} 项运行中', { n:ongoing }) : tools.length === 1 ? tr('查看分工') : tr('查看 {n} 项分工', { n:tools.length })}
  </button>;
}

type Pick = (b: Branch) => void;
interface ViewProps { rows: Branch[]; current?: string; pick: Pick; now: number; title: string; goal?:string; }
function elapsed(b: Branch, now: number) {
  const ms = duration(b, now);
  return ms == null ? '' : clock(ms);
}

function Trail({ rows, current, pick, now, title, goal }: ViewProps) {
  return <div className="sw-trail">
    <div className="sw-origin"><i/><span title={goal}>{goal || title}</span></div>
    {rows.map(b => <button key={b.id} type="button" aria-expanded={current === b.id}
      aria-label={b.label + ' · ' + states[b.state]} className="sw-arm" data-state={b.state}
      title={b.label} style={tone(b)} onClick={() => pick(b)}>
      <span className="sw-elbow" aria-hidden/>
      <span className="sw-line">
        <StateMark state={b.state} />
        <strong>{b.label}</strong>
        {!['done', 'active'].includes(b.state) && <small>{states[b.state]}</small>}
        <time>{elapsed(b, now)}</time>
        <Icon name="chevronRight" size={13} className="sw-chevron"/>
      </span>
      {(!b.outcome || current === b.id) && b.activity.length > 0 && <span className="sw-activity">
        {b.activity.map((item, i) => <Trace key={item.tool?.id || item.text + i} item={item}/>)}
      </span>}
      {b.outcome && <span className="sw-outcome" title={b.outcome}>{b.outcome}</span>}
    </button>)}
  </div>;
}

function Waterfall({ rows, current, pick, now, title, goal }: ViewProps) {
  const { span, bars } = trace(rows, now);
  return <div className="sw-waterfall">
    <div className="sw-axis"><span title={goal}>{goal || title}</span>
      <div>{bars.size > 0 ? <><time>{clock(0)}</time>{span > 2000 && <time>{clock(span / 2)}</time>}<time>{clock(span)}</time></> : tr('时间记录不完整')}</div>
    </div>
    {rows.map(b => {
      const bar = bars.get(b.id);
      const length = elapsed(b, now);
      const label = [b.label, states[b.state], length].filter(Boolean).join(' · ');
      return <button type="button" key={b.id} className="sw-bar" style={tone(b)} data-state={b.state}
        title={label} aria-label={label} aria-expanded={current === b.id} onClick={() => pick(b)}>
        <span className="sw-line"><StateMark state={b.state}/><strong>{b.label}</strong></span>
        <span className="sw-meter">
          {bar ? <i style={{ left:bar.from * 100 + '%', width:bar.width * 100 + '%' }}/> :
            <small>{states[b.state]}</small>}
        </span>
        <time>{length || '—'}</time>
      </button>;
    })}
  </div>;
}

function Answer({ answer }: { answer: NonNullable<RunStory['answer']> }) {
  const label = answer.streaming ? tr('正在回答') : tr('查看回答');
  return <button type="button" className="sw-merge" onClick={e => {
    const card = e.currentTarget.closest('.sw-run');
    const turn = card?.closest('.turn');
    if (!turn || !card) return;
    const target = Array.from(turn.querySelectorAll<HTMLElement>('.msg-text')).find(p =>
      !p.closest('.sw-run') && (card.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (!target) return;
    target.scrollIntoView({ block:'center', behavior:'instant' });
    if (!target.hasAttribute('tabindex')) {
      target.tabIndex = -1;
      target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once:true });
    }
    target.focus({ preventScroll:true });
  }}>
    <Icon name="sparkle" size={15}/><b>{label}</b><span>{answer.text}</span><Icon name="arrowDown" size={12}/>
  </button>;
}

// Every path starts at the same hub. Only the connecting strip is stretched. Cards stay pixel-aligned
// at narrow widths and a longer run scrolls vertically without shrinking the text to fit.
function MapView({ rows, current, pick, now, title, goal }: ViewProps) {
  const height = rows.length * 72;
  return <div className="sw-map">
    <div className="sw-canvas" style={{ height }}>
      <div className="sw-root" title={goal || title}><Icon name="orchestra" size={16}/><b>{tr('主代理')}</b>{goal && <span>{goal}</span>}</div>
      <svg className="sw-wires" height={height} width="100%" viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden>
        {rows.map((b, i) => {
          const y = i * 72 + 36;
          const d = `M0 ${height / 2} C50 ${height / 2} 50 ${y} 100 ${y}`;
          return <g key={b.id} style={tone(b)}>
            <path d={d} vectorEffect="non-scaling-stroke"/>
            {b.state === 'active' && <path d={d} className="sw-pulse" vectorEffect="non-scaling-stroke"/>}
          </g>;
        })}
      </svg>
      <div className="sw-leaves">
        {rows.map(b => <button type="button" key={b.id} className="sw-leaf" onClick={() => pick(b)}
          aria-expanded={current === b.id} aria-label={b.label + ' · ' + states[b.state]} data-state={b.state} style={tone(b)} title={b.label}>
          <span className="sw-line"><StateMark state={b.state} /><strong>{b.label}</strong><time>{elapsed(b, now)}</time></span>
          <span className="sw-phase"><i/>{b.outcome || (b.state === 'active' && b.activity.at(-1)?.text) || [b.kind, states[b.state]].join(' · ')}</span>
        </button>)}
      </div>
    </div>
  </div>;
}

function Inspect({ b, version, sid, dismiss }: { b: Branch; version: number; sid?: string; dismiss: () => void }) {
  const { source, task, agent } = b;
  return <div className="sw-inspect">
    <div className="sw-inspect-head">
      <strong title={b.label}>{b.label}</strong>
      {sid && task && agent && <button className="btn sm ghost" onClick={() => {
        openBackground(sid, task.id);
        openAgent({ sessionId: sid, taskId: task.id, agentKey: agent.key });
      }}>{tr('查看子代理')}<Icon name="arrowRight" size={12}/></button>}
      {sid && task?.status === 'running' && <button className="btn sm ghost" onClick={() => stopTask(sid, task.id)}>
        <Icon name="stop" size={10}/>{task.kind === 'workflow' ? tr('停止工作流') : tr('停止任务')}
      </button>}
      <button className="icon-btn" aria-label={tr('收起详情')} onClick={dismiss}><Icon name="close" size={14}/></button>
    </div>
    <div className="sw-info">
      {[b.kind, agent?.model, states[b.state], b.calls != null ? tr('{n} 次工具调用', { n: b.calls }) : '', b.tokens != null ? tr('{n} Token', { n: fmtTok(b.tokens) }) : ''].filter(Boolean).join(' · ')}
    </div>
    {agent?.lastSummary && <p>{agent.lastSummary}</p>}
    {agent?.error && <p className="sw-error">{agent.error}</p>}
    {source.name === 'Workflow' && agent
      ? <details><summary>{tr('工作流调用与结果')}</summary><ToolCard t={source} version={version} bare /></details>
      : <ToolCard t={source} version={version} bare />}
  </div>;
}

export function SwarmRun({ tools, version }: { tools: ToolUseBlock[]; version: number }) {
  const sessionId = useScopedSessionId() ?? undefined;
  const bg = useBgSession(sessionId);
  const live = useContext(LiveCtx);
  const waiting = useContext(WaitingCtx);
  const starts = useContext(StepStartCtx);
  const touch = useContext(TurnTouchCtx);
  const graph = tools.some(t => t.name === 'Workflow');
  const [mode, setMode] = useState<'map' | 'trace' | 'timeline'>(graph ? 'map' : 'timeline');
  const story = useContext(RunStoryCtx);
  const own = story?.tools.includes(tools[0]);
  const sources = useMemo(() => fetchedPages(tools), [tools, version]);
  const [expanded, expand] = useState(true);
  const [current, select] = useState<string>();
  const [all, setAll] = useState(false);
  const host = useRef<HTMLElement>(null);
  const bodyId = useId();
  const rows = useMemo(() => branches(tools, bg, live, waiting, starts), [tools, bg, live, waiting, starts, version]);
  const now = useRunTime(host, expanded && rows.some(b => b.state === 'active' || b.state === 'waiting'));
  const counts = rollup(rows, now);
  const picked = rows.find(r => r.id === current);
  const title = tools.length === 1 ? branchTitle(tools[0]) : tr('拆分为 {n} 项任务', { n: rows.length });
  const state = counts.waiting ? 'waiting' : counts.active ? 'active' : counts.failed ? 'failed' :
    counts.done === counts.total ? 'done' : 'pending';
  const pick = (b: Branch) => { touch?.(); select(current === b.id ? undefined : b.id); };
  const preview = 6;
  const visible = all ? rows : rows.slice(0, preview);
  const firstTask = rows.find(b => b.task?.status === 'running')?.task;
  const props = { rows: visible, now, current, pick, title, goal:own ? story?.goal : undefined };
  const answer = own && story?.answer?.after === tools.at(-1)?.id && counts.done === counts.total && visible.length === rows.length ? story?.answer : undefined;
  return <section className={clsx('sw-run', expanded && 'sw-open')} ref={host} data-mode={mode} data-state={state}>
    <div className="sw-head">
      <button className="sw-fold" type="button" aria-expanded={expanded} aria-controls={bodyId}
        onClick={() => { if (!expanded) touch?.(); expand(!expanded); }}>
        <span className="sw-avatar"><Icon name={graph ? 'workflow' : 'agent'} size={17}/></span>
        <span className="sw-heading">
          <strong>{graph ? title : rows.length > 1 ? tr('多代理协作') : tr('子代理任务')}</strong>
          <small>{tr('Swarm')} · {tr('{n} 个分支', { n: counts.total })}</small>
        </span>
        <Icon name="chevronDown" size={13} className="sw-caret"/>
      </button>
      <span className="sw-badge" data-state={state}><i/>{statusText(counts)}</span>
      {expanded && <div className="sw-switch">
        {([['timeline','tasks',tr('时间线')], ['trace','usage',tr('耗时对比')], ['map','orchestra',tr('分工图')]] as const).map(([key, icon, text]) =>
          <button type="button" key={key} data-view={key} aria-pressed={mode === key} title={text} aria-label={text} onClick={() => { setMode(key); touch?.(); }}>
            <Icon name={icon} size={14}/>
          </button>)}
      </div>}
    </div>
    {expanded && <div className="sw-body" id={bodyId}>
      <div className="sw-box">
        {mode === 'map' ? <MapView {...props}/> : mode === 'trace' ? <Waterfall {...props}/> : <Trail {...props}/>}
        {rows.length > preview && <button className="sw-more" onClick={() => { setAll(!all); if (all) select(undefined); touch?.(); }}>
          {all ? tr('收起') : tr('再显示 {n} 个分支', { n: rows.length - preview })}
        </button>}
        {answer && <Answer answer={answer}/>}
        {picked && <Inspect key={picked.id} b={picked} sid={sessionId} version={version} dismiss={() => select(undefined)}/>}
      </div>
      <div className="sw-foot">
        {counts.ms != null && <span><Icon name="tasks" size={12}/><time>{clock(counts.ms)}</time></span>}
        <span>{tr('{done}/{n} 完成', { done: counts.done, n: counts.total })}</span>
        {sources > 0 && <span><Icon name="web" size={12}/>{tr('读取 {n} 个网页', { n:sources })}</span>}
        {counts.calls != null && <span>{tr('{n} 次工具调用', { n: counts.calls })}</span>}
        {counts.tokens != null && <span>{tr('{n} Token', { n: fmtTok(counts.tokens) })}</span>}
        {sessionId && firstTask && <button type="button" onClick={() => openBackground(sessionId, firstTask.id)}>{tr('在运行中里看')}<Icon name="arrowRight" size={12}/></button>}
        {sessionId && live && !firstTask && !!(counts.active || counts.waiting) &&
          <button type="button" title={tr('中断这一轮 (Esc)')} onClick={() => void useStore.getState().interrupt(sessionId)}>
            <Icon name="stop" size={10}/>{tr('停止本轮')}
          </button>}
      </div>
    </div>}
  </section>;
}
