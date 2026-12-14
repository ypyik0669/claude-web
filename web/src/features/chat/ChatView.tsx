import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { parsePeerId, type PermissionRequestEvent } from '@shared';
import { desktop } from '@/desktop';
import { isAutoCompaction } from '@/model/conversation';
import type { AssistantItem, Attachment, Block, Item, ResultItem, TextBlock, ThinkingBlock, ToolUseBlock, UserItem } from '@/model/conversation';
import './thinking.css';
import './activity.css';
import { useRunTime } from '@/ui/useRunTime';
import { SwarmHint, SwarmRun } from '../swarm/SwarmRun';
import { story } from '../swarm/trace';
import { isDelegate } from '../swarm/run';
import { WorkflowLive } from '@/features/background/WorkflowLive';
import { useBgSession } from '@/features/background/state';
import { hasLive } from '@/features/background/model';
import { credentialHint, ERROR_HINT, ERROR_LABEL, noResponseHint } from '@/model/health';
import { fmtSize } from '@/model/attachments';
import type { FileChange } from '@/model/diffstat';
import { displayPath, fmtDuration, groupTurns, rowVersion, stepStarts, subagentSig, taskPlan, turnDone, turnDuration, turnMemo, turnStamp, turnSummaryParts, type Turn, type TurnMemo } from '@/model/turn';
import { TodoBody, planItems, planProgress } from './tools/AgentTool';
import { useScopedSessionLive, useScopedSessionId, useStore } from '@/store';
import { subscribeBlock, watchConversation } from '@/store/text-frames';
import { FramesSeenContext, usePaneCtx } from '@/store/paneContext';
import { activeGroup } from '@/model/layout';
import { clsx, fmtMs, fmtTok } from '@/util';
import { fmtCost } from '@/model/cost';
import { convStats } from '@/model/conv-stats';
import { contextPercent, speedText } from '@/features/composer/stats';
import { coldCache, usageParts } from '@/model/tokens';
import { AssistantActions, UserActions, UserEditor } from './MessageActions';
import { EDIT_MESSAGE_EVENT, useLongPressHint, useMessageLongPress } from './MessageSheet';
import { createPortal } from 'react-dom';
import { FindBar } from './FindBar';
import { QuestionIndex } from './QuestionIndex';
import { Markdown } from './Markdown';
import type { CodeRunContext } from './CodeBlock';
import { GroupHead, ToolCard, ToolHead, type ToggleBy } from './ToolCard';
import { ProcessGlyph } from '@/themes/ProcessGlyph';
import { runStatus } from './run-status';
import { ThinkingReader } from './ThinkingReader';
import { thinkingTitle } from './thinking-title';
import { getToolDef, isStandalone } from './tools/registry';
import { Icon } from '@/ui/icons';
import { WAITING_FOR_YOU } from '@/ui/terms';
import { activityPlan, activityRows, shellRead } from './activity';
import { useActivePack } from '@/themes/apply';
import { blockRemoteOpen } from '@/features/remote-guard';
import { openChangedFile } from '@/features/workbench/right-panel';
import { VerifyChip } from '@/features/browser/VerifyChip';
import { splitPending, waitingToolIds } from './permission-dock';
import { AskCard } from './AskCard';
import { ArrivalCtx, LiveCtx, RunStoryCtx, StepStartCtx, TurnTouchCtx, WaitingCtx } from './turn-context';
import { externalLive, readsFromOutside } from '@/store/external';
import { withExplanation } from '@errors';
import { Fold, onScreen, reducedMotion, useEntrance, useFold } from './Fold';
import { stepBusy, stepState } from './step-view';
import { COUNT_UP_MS, countAt, splitNumbers } from './count-up';
import { tr } from '@/i18n';
import { fileMenuProps } from '@/features/files/FileMenu';
import { normViewMode, type ViewMode } from './view-mode';
import { SelectionMenu } from './SelectionMenu';
import { TurnRecordings } from '@/features/browser/TurnRecordings';
import { interleave, turnStarts } from './interleave';

/** Something shown between a conversation's turns that isn't part of it (a 值班 Bot's cards). `at`: ms. */
export interface ChatExtra { at: number; key: string; node: ReactNode }

const useViewMode = (): ViewMode => useStore((s) => normViewMode(s.settings['ui.viewMode']));

const FindStepsCtx = createContext(false);
const EDIT_STEPS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const NO_PENDING: PermissionRequestEvent[] = [];
/** Change-card rows shown before 「还有 N 个文件」. */
const CARD_ROWS = 8;
/** A new step's entrance (chat.css `step-in`) and the user message's rise (`bubble-rise`), each with a margin: the class goes once it has played. */
const STEP_IN_MS = 380 + 60;
const BUBBLE_IN_MS = 420 + 60;

function stepLabel(tools: ToolUseBlock[]): string {
  const c: Record<string, number> = {};
  for (const t of tools) {
    const k = shellRead(t) ? 'read' : getToolDef(t.name).category;
    c[k] = (c[k] ?? 0) + 1;
  }
  const parts: string[] = [];
  if (c.read) parts.push(tr('读取 {n} 次', { n: c.read }));
  if (c.edit) parts.push(tr('编辑 {n} 次', { n: c.edit }));
  if (c.cmd) parts.push(tr('运行 {cmd} 条命令', { cmd: c.cmd }));
  if (c.web) parts.push(tr('搜索网页 {web} 次', { web: c.web }));
  if (c.skill) parts.push(tr('调用 {skill} 个 skill', { skill: c.skill }));
  if (c.mcp) parts.push(tr('MCP {mcp} 次', { mcp: c.mcp }));
  const other = (c.other ?? 0) + (c.plan ?? 0) + (c.agent ?? 0);
  if (other) parts.push(tr('{other} 步', { other }));
  return parts.join(' · ');
}

type Seg = { kind: 'swarm'; tools: ToolUseBlock[] } | { kind: 'text'; b: TextBlock; i: number } | { kind: 'thinking'; b: ThinkingBlock; i: number } | { kind: 'agent'; t: ToolUseBlock } | { kind: 'steps'; tools: ToolUseBlock[] };

function segment(blocks: Block[]): Seg[] {
  const out: Seg[] = [];
  blocks.forEach((b, i) => {
    if (!b) return; // not a block (a spread hole): skipped, not the page down
    if (b.type === 'text') { if (b.text.trim() || i === blocks.length - 1) out.push({ kind: 'text', b, i }); }
    else if (b.type === 'thinking') { if (b.redacted || b.thinking || i === blocks.length - 1) out.push({ kind: 'thinking', b, i }); }
    else if (isDelegate(b.name)) {
      const previous = out[out.length - 1];
      if (previous?.kind === 'swarm') previous.tools.push(b);
      else out.push({ kind: 'swarm', tools: [b] });
    }
    else if (isStandalone(b.name)) out.push({ kind: 'agent', t: b });
    else {
      const last = out[out.length - 1];
      if (last?.kind === 'steps') last.tools.push(b);
      else out.push({ kind: 'steps', tools: [b] });
    }
  });
  return out;
}

/**
 * Whether the change of what is open that is being rendered moves (its height animates): a pointer's click sets it,
 * and it is off again once that render is on screen — so a setting, the keyboard, a find-in-page hit open and shut
 * things at once (spec §4.5: what the keyboard triggers has no entrance).
 */
function useMoves(): { current: boolean } {
  const moves = useRef(false);
  useEffect(() => { moves.current = false; });
  return moves;
}

/**
 * One step: its row (`ToolHead`), and under it — when it is open — the call's detail, sliding open. A step that
 * arrives while the conversation runs in view fades up into place (`enter`); one that is there when the list is
 * drawn (history, a conversation switched back to, a merged row opened) does not.
 */
function StepRow({ t, version, open, moves, onToggle }: { t: ToolUseBlock; version: number; open: boolean; moves: boolean; onToggle: (by: ToggleBy) => void }) {
  const st = stepState(t, useContext(WaitingCtx));
  const arrival = useContext(ArrivalCtx);
  const enter = useEntrance(() => arrival.current && stepBusy(st) && !reducedMotion(), STEP_IN_MS);
  return (
    <div className={clsx('tl', st, open && 'open', enter && 'enter')} data-step={t.id}>
      <ToolHead t={t} open={open} onToggle={onToggle} />
      <Fold open={open} animate={moves}><ToolCard t={t} version={version} bare /></Fold>
      {!open && t.children.length > 0 && <button className="tl-sub" onClick={() => onToggle('pointer')}>{tr('子代理 {childrenCount} 条消息', { childrenCount: t.children.length })}</button>}
    </div>
  );
}

/** The turn owns the answer. This smaller fold belongs to a consecutive run of tools inside it.
 * Let the active branch follow progress until the user opens a detail or asks for the earlier steps. */
function Steps({ tools, version, tail }: { tools: ToolUseBlock[]; version: number; tail: boolean }) {
  const waiting = useContext(WaitingCtx);
  const touch = useContext(TurnTouchCtx);
  const live = useContext(LiveCtx);
  const finding = useContext(FindStepsCtx);
  const plan = useContext(PlanCtx);
  const inlineDiffs = useStore((s) => s.settings['ui.inlineDiffs'] === true);
  const verbose = useViewMode() === 'verbose';
  const [expanded, setExpanded] = useState<boolean>();
  const [history, setHistory] = useState(false);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [all, setAll] = useState(false);
  const moves = useMoves();
  const status = activityPlan(tools, waiting);
  const running = live && status.busy > 0;
  const hasDiff = inlineDiffs && tools.some(t => EDIT_STEPS.has(t.name) && t.status === 'done');
  // Keep the row open between two successive commands. It settles when a new segment
  // (text, thinking or a different agent) follows it. A held-open detail never moves.
  const follow = live && tail;
  const show = finding || (expanded ?? (verbose || hasDiff || follow || status.state !== 'done'));
  const compact = !finding && !verbose && !hasDiff && !history && !all;
  const isOpen = (t: ToolUseBlock) => all || (opened[t.id] ?? ((verbose && !(t.name === 'TodoWrite' && t === plan)) || (inlineDiffs && EDIT_STEPS.has(t.name) && t.status === 'done')));
  const change = (open: boolean, by: ToggleBy) => {
    moves.current = by === 'pointer';
    setExpanded(open);
    if (open) touch?.();
  };
  const toggle = (id: string, open: boolean, by: ToggleBy) => {
    moves.current = by === 'pointer';
    setAll(false);
    setOpened((o) => ({ ...o, [id]: !open }));
    if (!open) change(true, by);
  };
  const row = (t: ToolUseBlock) => {
    const open = isOpen(t);
    return <StepRow key={t.id} t={t} version={version} open={open} moves={moves.current} onToggle={(by) => toggle(t.id, open, by)} />;
  };
  if (tools.length === 1) return <div className={clsx('trail activity single', running && 'running')}>{row(tools[0])}</div>;

  const { state, active, failed } = status;
  const label = state === 'done' ? stepLabel(tools) : show ? tr('工具调用') : tr('{n} 次工具调用', { n: tools.length });
  const action = all ? tr('全部收起') : tr('全部展开');
  const badge = state === 'waiting' ? WAITING_FOR_YOU : failed ? tr('失败 {failed} 个', { failed })
    : state === 'stopped' ? tr('已停止') : running && active ? tr('{n} 项运行中', { n: active })
      : state === 'done' ? tr('已完成') : tr('等待');
  const glyph = state === 'waiting' ? 'shield' : failed ? 'alert' : state === 'stopped' ? 'stop' : state === 'done' ? 'check' : 'workflow';
  return (
    <div className={clsx('trail activity', running && 'running', show && 'expanded')} data-state={state}>
      <div className="activity-head">
        <button type="button" className="activity-toggle" aria-expanded={show}
          aria-label={state === 'done' ? label : [label, `${status.done}/${tools.length}`, badge].join(' · ')}
          onClick={e => {
            change(!show, e.detail === 0 ? 'key' : 'pointer');
            if (!show && state === 'done') setHistory(true);
          }}>
          <span className="activity-mark" aria-hidden><Icon name={glyph} size={15} /></span>
          <span className="activity-label" title={label}>{label}</span>
          {show && state !== 'done' && <span className="activity-count">{status.done}/{tools.length}</span>}
          {(show || state !== 'done') && <span className="activity-state">{badge}</span>}
          <Icon name="chevronRight" size={13} className="chev" />
        </button>
        {show && <button type="button" className="tl-all" aria-label={action} title={action} aria-pressed={all} onClick={e => {
          change(true, e.detail === 0 ? 'key' : 'pointer');
          setAll(!all);
          setOpened({});
        }}><Icon name="chevronUp" size={16} /><span>{action}</span></button>}
      </div>
      <Fold open={show} animate={moves.current || (expanded == null && !show && live && !finding)}>
        {() => <div className="tl-rows">
          {activityRows(tools, waiting, compact, opened).flatMap((g) => {
            if ('hidden' in g) return (
              <div key={g.key} className="tl prior"><button type="button" onClick={e => {
                // This button disappears on expansion. Keep keyboard focus in the same branch.
                if (!e.detail) e.currentTarget.closest('.activity')?.querySelector<HTMLButtonElement>('.activity-toggle')?.focus({ preventScroll: true });
                setHistory(true);
                change(true, e.detail === 0 ? 'key' : 'pointer');
              }}><Icon name="more" size={15} />
                <span>{g.first ? tr('查看前 {n} 步', { n: g.hidden }) : tr('展开 {n} 步', { n: g.hidden })}</span>
              </button></div>
            );
            // Opening a homogeneous block should go straight to its calls. Keep large runs
            // in mixed history nested. Find must see every individual filename.
            if (finding || compact || g.steps.length < 4 || g.steps.length === tools.length) return g.steps.map(row);
            const id = `g:${g.key}`;
            const open = all || (opened[id] ?? g.steps.some(isOpen));
            return (
              <div key={id} className={clsx('tl group done', open && 'open')} data-steps={g.steps.length}>
                <GroupHead steps={g.steps} open={open} onToggle={(by) => toggle(id, open, by)} />
                <Fold open={open} animate={moves.current}><div className="tl-rows">{g.steps.map(row)}</div></Fold>
              </div>
            );
          })}
        </div>}
      </Fold>
    </div>
  );
}

/**
 * A thinking block, folded to 「思考了 12 秒 ›」 (spec §5.3) — a row like a step's. 显示思考过程 (`ui.showThinking`:
 * true, or the older 'expanded') opens them; 'hidden' omits even a live block.
 */
function useBlockText(b: TextBlock | ThinkingBlock, streaming: boolean, expanded = true) {
  const shown = useContext(FramesSeenContext);
  const subscribe = useCallback((notify: () => void) => streaming ? subscribeBlock(b, notify) : () => {}, [b, streaming]);
  const read = () => b.type === 'text' ? b.text : b.thinking;
  // In a closed block only a new heading needs to wake the row. Bound the snapshot work per
  // delta. On a change the row reads the complete block (even for a paragraph over 1 KiB).
  const heading = () => streaming && b.type === 'thinking' && !b.redacted ? thinkingTitle(b.thinking.slice(-1024), true) : '';
  useSyncExternalStore(subscribe, !shown ? () => '' : expanded ? read : heading, read);
  return read();
}

function TextReply({ b, streaming, run }: { b: TextBlock; streaming: boolean; run?: CodeRunContext }) {
  const text = useBlockText(b, streaming);
  return <div className={clsx('msg-text', streaming && 'cursor')}><Markdown text={text} streaming={streaming} run={run} /></div>;
}

function Thinking({ b, streaming, run }: { b: ThinkingBlock; streaming: boolean; run?: CodeRunContext }) {
  const pref = useStore((s) => s.settings['ui.showThinking']);
  const view = useViewMode();
  const mode = pref === 'hidden' ? 'hidden' : view !== 'normal' || pref === true || pref === 'expanded' ? 'expanded' : 'collapsed';
  const touch = useContext(TurnTouchCtx);
  const [open, setOpen] = useState<boolean | null>(null);
  const moves = useMoves();
  const show = !b.redacted && (open ?? (mode === 'expanded'));
  const content = useBlockText(b, streaming && mode !== 'hidden' && !b.redacted, show);
  const text = b.redacted || mode === 'hidden' ? '' : content;
  if (mode === 'hidden') return null;
  if (!text && !streaming && !b.redacted) return null;
  const toggle = (by: ToggleBy) => { moves.current = by === 'pointer'; setOpen(!show); if (!show) touch?.(); };
  // summarized thinking (Claude) names itself: the row says what it is about, the time goes after it
  const title = b.redacted ? '' : thinkingTitle(text, streaming);
  const label = b.redacted ? tr('思考内容已隐藏（redacted）') : title || (streaming ? tr('思考中') : b.ms !== undefined ? tr('思考了 {fmtDuration}', { fmtDuration: fmtDuration(b.ms) }) : text.length > 1200 ? tr('深入思考了一会儿') : tr('思考了一下'));
  const after = title && !streaming && b.ms !== undefined ? fmtDuration(b.ms) : '';
  const size = text ? (text.length > 1000 ? tr('{textCount}K 字', { textCount: (text.length / 1000).toFixed(1) }) : tr('{textCount} 字', { textCount: text.length })) : '';
  return (
    <div className={clsx('trail thinking', streaming && 'running', show && 'th-open')}>
      <div className={clsx('tl', streaming ? 'active' : 'done', show && 'open')}>
        {b.redacted ? <span className="th-private"><Icon name="lock" size={13}/>{label}</span> :
          <button type="button" className="tl-head" onClick={e => toggle(e.detail === 0 ? 'key' : 'pointer')}
            aria-expanded={show} title={size ? tr('思考内容 {size}', { size }) : undefined}>
            <span className={clsx('sgw', streaming ? 'active' : 'done')} aria-hidden>
              {streaming ? <ThinkingMark /> : <Icon name="sparkle" size={15}/>}
            </span>
            <span className={clsx('lbl', streaming && 'shimmer')}>{streaming ? tr('思考中') : show && title ? tr('思考过程') : label}</span>
            {streaming && title && <span className="th-now" key={title}>{title}</span>}
            {streaming && b.startedAt != null ? <ThinkingClock start={b.startedAt}/> : after && <span className="th-time">{after}</span>}
            {show && size && <span className="th-size">{size}</span>}
            <Icon name="chevronRight" size={13} className="chev" />
          </button>}
        {!b.redacted && <Fold open={show} animate={moves.current}>
          <ThinkingReader text={text} streaming={streaming} run={run} />
        </Fold>}
      </div>
    </div>
  );
}

function ThinkingMark() {
  return useActivePack() ? <ProcessGlyph process="think" /> : <Icon name="sparkle" size={16} />;
}

function ThinkingClock({ start }: { start: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const now = useRunTime(ref, true);
  return <span className="th-time" aria-hidden ref={ref}>{fmtDuration(Math.max(0, now - start))}</span>;
}

const Assistant = memo(function Assistant({ it, version, run, tail }: { it: AssistantItem; version: number; run?: CodeRunContext; tail?: boolean }) {
  const segs = useMemo(() => segment(it.blocks), [it.blocks, version]);
  const detailed = useViewMode() === 'verbose';
  return (
    <div className="msg assistant" data-msg={it.id}>
      {segs.map((s, idx) => {
        if (s.kind === 'text') return <TextReply key={idx} b={s.b} streaming={it.streaming && idx === segs.length - 1} run={run} />;
        if (s.kind === 'thinking') return <Thinking key={idx} b={s.b} streaming={it.streaming && s.b.startedAt != null && idx === segs.length - 1} run={run} />;
        if (s.kind === 'swarm') {
          if (detailed || (s.tools.length === 1 && s.tools[0].name !== 'Workflow')) {
            return s.tools.map(t => <ToolCard key={t.id} t={t} version={version} />);
          }
          return <SwarmRun key={s.tools[0].id} tools={s.tools} version={version} />;
        }
        if (s.kind === 'agent') return <ToolCard key={s.t.id} t={s.t} version={version} />;
        // keyed by its first tool, not its position: a leading empty text/thinking segment drops out once more
        // blocks arrive, which would shift indices and remount the trail (losing which step was expanded)
        return <Steps key={`steps-${s.tools[0].id}`} tools={s.tools} version={version} tail={!!tail && idx === segs.length - 1} />;
      })}
      {it.error && <div style={{ color: 'var(--red)', fontSize: 13 }}>{it.error}</div>}
    </div>
  );
});

/** Merge runs of assistant items that carry only tool calls (the CLI emits one API message per tool call) so steps collapse into one row. */
function coalesce(items: Item[]): Item[] {
  const out: Item[] = [];
  const toolsOnly = (it: AssistantItem) => it.blocks.length > 0 && it.blocks.every((b) => b.type === 'tool_use' || (b.type === 'thinking' && !b.thinking && !b.redacted));
  // Copy a run once. Rebuilding its entire prefix for each additional tool makes long turns quadratic.
  let joined: AssistantItem | undefined;
  for (const it of items) {
    // Kept in the transcript and the context meter. Manual receipts and failures stay inline.
    if (isAutoCompaction(it)) continue;
    const prev = out[out.length - 1];
    if (it.kind === 'assistant' && prev?.kind === 'assistant' && !prev.streaming && !prev.error && !it.error &&
        toolsOnly(it) && (joined || prev.blocks.at(-1)?.type === 'tool_use' || toolsOnly(prev))) {
      if (!joined) out[out.length - 1] = joined = { ...prev, blocks: prev.blocks.slice() };
      for (const block of it.blocks) joined.blocks.push(block);
      joined.streaming = it.streaming;
      joined.usage = it.usage ?? joined.usage;
      continue;
    }
    joined = undefined;
    out.push(it);
  }
  return out;
}

function AttachmentChips({ atts }: { atts: NonNullable<UserItem['attachments']> }) {
  const sid = useScopedSessionId();
  return (
    <div className="att-chips">
      {atts.map((a, i) => a.kind === 'session' ? <SessionRefChip key={i} a={a} /> : (
        <span key={i} className="att-chip" title={a.path ?? a.name} onClick={() => { if (a.path && a.kind !== 'folder' && sid && !blockRemoteOpen(sid, a.path)) useStore.setState({ inspect: { sessionId: sid, file: { path: a.path } } }); }}>
          <span className="ic"><Icon name={a.kind === 'image' ? 'image' : a.kind === 'folder' ? 'folder' : a.kind === 'text' ? 'read' : 'attach'} size={12} /></span>
          {a.name}{a.size ? <span className="sz"> {fmtSize(a.size)}</span> : null}
        </span>
      ))}
    </div>
  );
}

/** Who is running a turn elsewhere, for the line under it. */
const AGENT_NAMES: Record<string, string> = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini', opencode: 'OpenCode' };

/** A referenced session. Red when it is gone from the library (deleted, or its source left) or failed to expand. */

export function SessionRefChip({ a, onRemove }: { a: Attachment; onRemove?: () => void }) {
  const exists = useStore((s) => !!a.sessionId && s.sessions.some((x) => x.sessionId === a.sessionId));
  const bad = !exists || !!a.error;
  const title = !exists ? tr('这个对话已不存在') : a.error ? a.error : tr('引用的对话：{name}（点击打开）', { name: a.name });
  const open = () => {
    if (!exists || !a.sessionId) return;
    const st = useStore.getState();
    st.open[a.sessionId] ? st.openInPane(a.sessionId, 'tab') : void st.loadHistory(a.sessionId, { mode: 'tab' });
  };
  return (
    <span className={clsx('att-chip ref', bad && 'bad')} title={title} onClick={open} role={exists ? 'button' : undefined}>
      <span className="ic"><Icon name="quote" size={12} /></span>
      {a.name}
      {onRemove && <button aria-label={tr('移除引用')} onClick={(e) => { e.stopPropagation(); onRemove(); }}><Icon name="close" size={10} /></button>}
    </span>
  );
}

/** 跨对话工具: a message Claude in another conversation sent here — which one, and a way back to it. */
function FromHead({ from }: { from: { sessionId: string; title: string } }) {
  const go = () => {
    const st = useStore.getState();
    if (st.open[from.sessionId]) st.setActive(from.sessionId);
    else void st.loadHistory(from.sessionId);
  };
  return (
    <button className="from-head" onClick={go} title={tr('打开那个对话')}>
      <Icon name="chat" size={12} /> {tr('来自「{title}」', { title: from.title || tr('另一个对话') })}
    </button>
  );
}

const UserRow = memo(function UserRow({ it, version }: { it: UserItem; version: number }) {
  const sessionId = useScopedSessionId();
  const [editing, setEditing] = useState(false);
  // whether it is open only: the whole session redrew every user message of the conversation for each frame of a stream
  const open = useStore((s) => !!(sessionId && s.open[sessionId]));
  const images = it.images.filter(Boolean);
  void version;
  // the message this window just sent rises into place (the store's `lastSent` is the one it echoed itself); one that
  // is there when the list is drawn, or that came from another window, does not
  const arrival = useContext(ArrivalCtx);
  const enter = useEntrance(() => arrival.current && !it.meta && !!sessionId && useStore.getState().open[sessionId]?.lastSent?.id === it.id && !reducedMotion(), BUBBLE_IN_MS);
  // 编辑 from a phone's message sheet (MessageSheet.tsx)
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<{ id: string }>).detail?.id === it.id) setEditing(true); };
    window.addEventListener(EDIT_MESSAGE_EVENT, on);
    return () => window.removeEventListener(EDIT_MESSAGE_EVENT, on);
  }, [it.id]);
  return (
    <div className={clsx('msg user', it.meta && 'meta', enter && 'enter')} data-item-id={it.id}>
      {editing && sessionId ? (
        <UserEditor it={it} sessionId={sessionId} onDone={() => setEditing(false)} />
      ) : (
        <div className="bubble">
          {it.from && <FromHead from={it.from} />}
          {it.text}
          {images.length > 0 && <div className="img-grid">{images.map((src, i) => <img key={i} src={src} alt="" onClick={() => open && useStore.getState().openViewer(images, i)} />)}</div>}
          {it.attachments?.length ? <AttachmentChips atts={it.attachments} /> : null}
        </div>
      )}
      {/* under the message, like the reply's (issue #1: floating above it, they could not be reached) */}
      {!it.meta && sessionId && !editing && <UserActions it={it} sessionId={sessionId} onEdit={() => setEditing(true)} />}
    </div>
  );
});

// Assistant items are mutated in place. Recompute copy, quote and speech
// text on whole-message revisions, independently of later streamed deltas.
const ReplyActions = memo(function ReplyActions({ it, sessionId }: { it: AssistantItem; sessionId: string; revision: number }) {
  return <AssistantActions it={it} sessionId={sessionId} />;
});

/**
 * A turn's stats line (duration · steps · cost · tokens · cache hit rate): its own row after an unfolded turn, the
 * tooltip of a folded one.
 */
function performanceParts(r: ResultItem): { text: string; title?: string }[] {
  if (r.isError) return [];
  const speed = convStats([r])?.tokPerSec;
  const context = r.context;
  return [
    ...(speed != null ? [{ text: speedText(speed), title: tr('输出速度：输出的 token ÷ 模型生成用的时间') }] : []),
    ...(r.firstTokenMs != null ? [{ text: tr('首个 Token {t}', { t: fmtMs(r.firstTokenMs) }), title: tr('从接受消息到收到第一段流式输出，含排队时间') }] : []),
    ...(context && context.maxTokens > 0 ? [{ text: tr('上下文 {pct}%', { pct: contextPercent(context.percentage, context.totalTokens) }), title: `${fmtTok(context.totalTokens)} / ${fmtTok(context.maxTokens)}` }] : []),
  ];
}
function resultStats(r: ResultItem): { text: string; title?: string }[] {
  const cold = coldCache(r.usage, r.idleBeforeMs);
  return [
    r.elapsedMs != null
      ? { text: fmtMs(r.elapsedMs), title: tr('从接受消息到完成，含启动和排队时间') }
      : { text: r.firstTokenMs != null ? tr('执行用时 {t}', { t: fmtMs(r.durationMs) }) : fmtMs(r.durationMs) },
    { text: tr('{numTurns} 步', { numTurns: r.numTurns }) },
    // a turn of the record with no ledger row (it ran in a terminal, or before the ledger): no price to show
    ...(r.costAbsent ? [] : [{ text: fmtCost(r.costUsd, r.costUnknown), title: r.costUnknown ? tr('这个模型 / agent 没有可靠的价格（ccb 按 Claude 价表估的数不作数）') : undefined }]),
    ...performanceParts(r),
    ...usageParts(r.usage, fmtTok),
    ...(cold ? [cold] : []),
  ];
}

/**
 * Items in their plain order — a subagent's messages, the detail panel, and the inside of a turn. `actions`: which
 * replies get the copy / rate / share row — every one (default), only the last (a turn that has not folded: its
 * answer), or none (the folded steps: the answer below the fold has them, and a hidden row under every step in
 * between would leave gaps).
 */
export function ItemList({ items, version, settled, live, actions = 'all', run }: { items: Item[]; version: number; settled?: number; live?: boolean; actions?: 'all' | 'last' | 'none'; run?: CodeRunContext }) {
  const merged = useMemo(() => coalesce(items), [items, version]);
  // when each call was made (from the items as they are, before runs of them are merged): a finished step's time
  const previousStarts = useRef<Map<string, number>>(undefined);
  const starts = useMemo(() => (previousStarts.current = stepStarts(items, previousStarts.current)), [items, version]);
  const sessionId = useScopedSessionId();
  // which endpoint a "连不上" hint names: the conversation's provider (the running process's, else the recorded one),
  // none = the Claude account
  const providerName = useStore((s) => {
    if (!sessionId) return undefined;
    const info = s.open[sessionId]?.info;
    if (info) return info.providerName;
    const id = s.sessionMeta[sessionId]?.providerId;
    return id && id !== 'claude' ? s.providers.find((p) => p.id === id)?.name : undefined;
  });
  let lastReply = '';
  if (actions === 'last') for (const it of merged) if (it.kind === 'assistant' && it.blocks.some((b) => b.type === 'text' && b.text.trim())) lastReply = it.id;
  const withActions = (it: AssistantItem) => actions === 'all' || (actions === 'last' && it.id === lastReply);
  return (
    <StepStartCtx.Provider value={starts}>
      {merged.map((it) => {
        switch (it.kind) {
          case 'user':
            return <UserRow key={it.id} it={it} version={settled ?? version} />;
          case 'assistant':
            return (
              <div key={it.id} className="assistant-wrap" data-item-id={it.id}>
                <Assistant it={it} version={rowVersion(it, version, settled)} run={run} tail={!!live && it === merged.at(-1)} />
                {!it.streaming && withActions(it) && it.blocks.some((b) => b.type === 'text' && b.text.trim()) && sessionId && <ReplyActions it={it} sessionId={sessionId} revision={settled ?? version} />}
              </div>
            );
          case 'result':
            return (
              <div key={it.id} className={clsx('result-line', it.isError && 'err')} data-item-id={it.id}>
                {it.isError && <span title={it.text}>{it.errorKind ? ERROR_LABEL[it.errorKind] : tr('错误')}: {(it.text ?? '').slice(0, 200)}</span>}
                {resultStats(it).map((x, i) => <span key={i} title={x.title}>{x.text}</span>)}
              </div>
            );
          case 'system':
            return (
              <div key={it.id} className={clsx('sysline', it.subtype === 'command' && 'cmd', it.level === 'warn' && 'warn', it.level === 'error' && 'err', it.subtype === 'compact' && 'compact')} data-item-id={it.id} title={it.data && typeof it.data === 'object' && (it.data as any).kind ? ERROR_HINT[(it.data as any).kind as keyof typeof ERROR_HINT] : undefined}>
                {it.subtype === 'compact' && <span className="ic"><Icon name="refresh" size={12} /></span>}
                {it.text}
                {typeof (it.data as any)?.hint === 'string' && <div className="sys-hint">{(it.data as any).hint}</div>}
                {(it.data as any)?.hintKey === 'no_response' && <div className="sys-hint">{noResponseHint(providerName)}</div>}
                {(it.data as any)?.hintKey === 'credential' && <div className="sys-hint">{credentialHint(providerName)}</div>}
              </div>
            );
        }
      })}
    </StepStartCtx.Provider>
  );
}

/**
 * 「改动了 N 个文件 +a −b [审阅]」 at the end of a turn that edited files (spec §5.3), one row per file (its folder in
 * grey, then its name and lines). A row opens 审阅 on this conversation's changes at that file; see `openChangedFile`
 * for a phone and a conversation on another machine. Counted like the header's +N −M (`fileChanges`).
 */
function ChangesCard({ rows, sessionId, cwd }: { rows: FileChange[]; sessionId: string; cwd: string }) {
  const pane = usePaneCtx();
  const at = pane ? { paneId: pane.paneId, tileId: pane.tileId } : undefined;
  let added = 0, removed = 0;
  for (const r of rows) { added += r.added; removed += r.removed; }
  const open = (path?: string) => openChangedFile(sessionId, path, at);
  return (
    <div className="fcard" data-files={rows.length}>
      <div className="fcard-h">
        <Icon name="diff" size={14} />
        <span className="t">{tr('改动了 {rowsCount} 个文件', { rowsCount: rows.length })}</span>
        <span className="n"><span className="add">+{added}</span> <span className="del">−{removed}</span></span>
        <button className="btn sm primary" onClick={() => open()} title={tr('在右侧审阅这个对话改过的文件')}>{tr('审阅')}</button>
      </div>
      {rows.slice(0, CARD_ROWS).map((r) => {
        const p = displayPath(r.path, cwd);
        return (
          <button key={r.path} className="fcard-f" onClick={() => open(r.path)} {...fileMenuProps(r.path, sessionId)} title={tr("{path}\n点击审阅这个文件的改动", { path: r.path })} data-path={r.path}>
            <span className="p"><span className="d">{p.dir}</span><span className="f">{p.name}</span></span>
            <span className="n"><span className="add">+{r.added}</span> <span className="del">−{r.removed}</span></span>
          </button>
        );
      })}
      {rows.length > CARD_ROWS && <button className="fcard-f more" onClick={() => open()}>{tr('还有 {rowsCount} 个文件…', { rowsCount: rows.length - CARD_ROWS })}</button>}
    </div>
  );
}

/** Whether a turn is folded, per conversation and turn — kept when the tile switches conversations and back. */
const foldMemory = new Map<string, boolean>();

/**
 * A folded turn's line. At rest it is the summary's own text, part by part. `play` (the turn just ended in view):
 * its numbers count up from 0 once, 520 ms — each in a box as wide as the number it ends on, so nothing shifts.
 */
function SumLine({ parts, play }: { parts: { text: string; err?: boolean }[]; play: boolean }) {
  const [p, setP] = useState(play ? 0 : 1);
  useEffect(() => {
    if (!play) return;
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const v = Math.min(1, Math.max(0, (now - t0) / COUNT_UP_MS));
      setP(v);
      if (v < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    // frames can stall (the window went to the back): the numbers still end on the real ones
    const end = setTimeout(() => setP(1), COUNT_UP_MS + 120);
    return () => { cancelAnimationFrame(raf); clearTimeout(end); };
  }, [play]);
  return (
    <span className="lbl">
      {parts.map((part, i) => (
        <span key={i} className={clsx(part.err && 'err')}>
          {i > 0 && ' · '}
          {p < 1 ? splitNumbers(part.text).map((x, j) => ('text' in x ? x.text : <span key={j} className="num" style={{ minWidth: `${x.s.length}ch` }}>{countAt(x, p)}</span>)) : part.text}
        </span>
      ))}
    </span>
  );
}

/**
 * One turn (spec §5.3). While it runs, everything shows in order, as before. Once it is done and it called tools,
 * the work folds into one line — 「› 已处理 1 分 42 秒 · 读了 4 个文件 · 改了 2 个 · 运行 2 条命令」 — that opens to the
 * same steps; below it the answer, the 「改动了 N 个文件」 card and the message actions; errors stay visible. It
 * folds by itself when it finishes, unless the user opened something in it (or opened it) — then it stays open.
 * The fold is `hidden`, not unmounted: an expanded step keeps its state, Ctrl+F opens a fold with a hit in it, and an
 * export un-hides it.
 *
 * How it moves (UI refresh §6). A turn that ends while it is on screen: the steps fold away (a grid row 1fr → 0fr,
 * 340 ms) and the line fades in with its numbers counting up — once, for a turn that was seen running; a turn drawn
 * already finished (history, a conversation switched back to, a background tab) just shows the result. A pointer's
 * click on the line folds and unfolds with the same motion; the keyboard and a find-in-page hit do it at once.
 * `hidden` is set the moment the turn is folded (it is what FindBar, the export and ui-smoke read); while the steps
 * are still sliding shut the class `moving` keeps them in the page.
 */
type TurnProps = { turn: Turn; settled?: number; last: boolean; live: boolean; version: number; sessionId: string; cwd: string };
/**
 * Redrawn when its version moves — an earlier turn gets the one streamed deltas leave alone (TurnList) — not for every
 * new Turn object: groupTurns makes them anew each time, over the same items (mutated in place by the reducer).
 * Drawing every earlier turn for each frame of a stream was most of a frame's 15–30 ms (2026-10-19 profile).
 */
export const sameTurn = (a: TurnProps, b: TurnProps) =>
  a.turn.id === b.turn.id && a.last === b.last && a.live === b.live && a.settled === b.settled && a.version === b.version && a.sessionId === b.sessionId && a.cwd === b.cwd;

const TurnView = memo(function TurnView({ turn, last, live, version, settled, sessionId, cwd }: TurnProps) {
  const done = turnDone(turn, { last, live });
  // Only the main conversation supplies a run target. History has no runner.info yet,
  // and reusing that ambient value in ItemList leaked the button into nested tools.
  const run = useMemo(() => {
    const local = desktop || (typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname));
    return local && cwd && !parsePeerId(sessionId) ? { sessionId, cwd } : undefined;
  }, [sessionId, cwd]);
  // a finished earlier turn is worked out once per set of items (and per loaded subagent); the last turn and one not
  // done yet (a tool still finishing behind a steer message) are redone on every event
  const memo = useRef<TurnMemo>(undefined);
  memo.current = turnMemo(memo.current, turn, done, turnStamp({ last, done, version }));
  const { parts, summary, changes } = memo.current;
  const fold = done && parts.work;
  // 后台: a workflow this turn started may still run after the turn ended — its agents stay in sight when the turn folds
  const dispatch = useMemo(() => story(parts, turn.user), [parts, turn.user]);
  const workflows = dispatch?.tools.filter(t => t.name === 'Workflow') ?? [];
  const view = useViewMode();
  const key = `${sessionId}|${turn.id}`;
  const [choice, setChoice] = useState<boolean | undefined>(() => foldMemory.get(key));
  const moves = useMoves();
  const setOpen = (v: boolean, move = false) => { moves.current = move; foldMemory.set(key, v); setChoice(v); };
  const touch = useCallback(() => { if (!foldMemory.has(key)) { foldMemory.set(key, true); setChoice(true); } }, [key]);
  // 显示思考 / 详细: a finished turn starts open — its steps stay one-line rows in 显示思考, open in 详细
  const open = fold ? choice ?? (view !== 'normal') : true;
  const body = useRef<HTMLDivElement>(null);
  // The first time this turn is seen folded. Drawn folded from the start: nothing plays. Folded later, in view: the
  // end of a turn the user watched — `ended` for a moment (the line's fade and count-up), and the fold below moves.
  // Only once: a turn that unfolds and folds again later (the conversation resumed for a moment) does not replay it.
  const [seenFolded, setSeenFolded] = useState(fold);
  const [ended, setEnded] = useState(false);
  let endsNow = false;
  if (fold && !seenFolded) {
    setSeenFolded(true);
    endsNow = !reducedMotion() && onScreen(body.current);
    if (endsNow) setEnded(true);
  }
  useEffect(() => {
    if (!ended) return;
    const t = setTimeout(() => setEnded(false), COUNT_UP_MS + 400);
    return () => clearTimeout(t);
  }, [ended]);
  const { phase } = useFold(open, endsNow || moves.current, body);
  useEffect(() => {
    // Ctrl+F landed on a hit inside the fold (FindBar dispatches this on the hidden container)
    const el = body.current;
    if (!el) return;
    const on = () => setOpen(true);
    el.addEventListener('cw:open-fold', on);
    return () => el.removeEventListener('cw:open-fold', on);
  }, [key]);
  const finals = parts.final;
  // 录下 Claude 的操作: recordings that started between this turn's message and its end (a minute's slack)
  const recStart = turn.user?.ts ? Date.parse(turn.user.ts) : NaN;
  const lastFinal = finals[finals.length - 1];
  const answerActions = !!lastFinal && !lastFinal.streaming && lastFinal.blocks.some((b) => b.type === 'text' && b.text.trim());
  return (
    <div className={clsx('turn', fold && 'folded', fold && open && 'open')} data-turn={turn.id}>
      {/* a 值班 Bot's kickoff / resume is the server's, not something the user said: no bubble (it still starts the turn) */}
      {turn.user && !turn.user.hidden && <UserRow it={turn.user} version={settled ?? version} />}
      {fold && summary && (
        <div className={clsx('turn-sum-row', ended && 'just')} data-item-id={parts.process[0]?.id}>
          {/* a click made by the keyboard (detail 0) folds at once */}
          <button className="turn-sum" aria-expanded={open} onClick={(e) => setOpen(!open, e.detail > 0)} title={tr('{v}这一轮的步骤{v2}', { v: open ? tr('收起') : tr('展开'), v2: turn.result ? `\n${resultStats(turn.result).map((x) => x.text).join(' · ')}` : '' })}>
            <Icon name="chevronRight" size={13} className="chev" />
            <SumLine parts={turnSummaryParts(summary)} play={ended} />
          </button>
          {!open && dispatch && (dispatch.tools.length > 1 || workflows.length > 0) &&
            <SwarmHint tools={dispatch.tools} sessionId={sessionId} reveal={() => {
              setOpen(true);
              requestAnimationFrame(() => body.current?.querySelector<HTMLElement>('.sw-fold')?.focus());
            }}/>}
        </div>
      )}
      <TurnTouchCtx.Provider value={touch}>
        <div className={clsx('turn-body', phase === 'pre' && 'pre', (phase === 'pre' || phase === 'opening' || phase === 'closing') && 'moving')} data-fold-body="" hidden={!open} ref={body}>
          <div className="turn-body-in">
            <RunStoryCtx.Provider value={dispatch}>
              <ItemList items={fold ? parts.process : turn.body} version={version} settled={settled} live={live && last && !turn.result} actions={fold ? 'none' : 'last'} run={run} />
            </RunStoryCtx.Provider>
          </div>
        </div>
      </TurnTouchCtx.Provider>
      {fold && (finals.length > 0 || changes.length > 0) && (
        <div className="turn-answer">
          {finals.map((a) => (
            <div key={a.id} className="assistant-wrap" data-item-id={a.id}>
              <Assistant it={a} version={version} run={run} />
              {a !== lastFinal && !a.streaming && a.blocks.some((b) => b.type === 'text' && b.text.trim()) && <AssistantActions it={a} sessionId={sessionId} />}
            </div>
          ))}
          {changes.length > 0 && <ChangesCard rows={changes} sessionId={sessionId} cwd={cwd} />}
          {changes.length > 0 && <VerifyChip sessionId={sessionId} turnId={turn.id} />}
          {answerActions && <AssistantActions it={lastFinal} sessionId={sessionId} />}
        </div>
      )}
      {fold && !open && turn.result && !turn.result.isError && !!turn.result.usage && (
        <div className="cw-turn-metrics">
          {[...performanceParts(turn.result), ...usageParts(turn.result.usage, fmtTok)].map((x, i) => <span key={i} title={x.title}>{x.text}</span>)}
        </div>
      )}
      {fold && !open && workflows.map(({ id }) => <WorkflowLive key={id} toolUseId={id} onlyRunning />)}
      {fold && parts.tail.length > 0 && <ItemList items={parts.tail} version={version} run={run} />}
      <TurnRecordings sessionId={sessionId} start={recStart} end={last ? Infinity : recStart + (turnDuration(turn) ?? 0) + 60_000} />
    </div>
  );
}, sameTurn);

/** One number per `items` array: a reloaded conversation (new objects, same ids) is drawn again. */
const itemsEpochs = new WeakMap<object, number>();
let nextEpoch = 1;
const itemsEpoch = (items: object): number => { let n = itemsEpochs.get(items); if (n === undefined) { n = nextEpoch++; itemsEpochs.set(items, n); } return n; };

/**
 * The version an earlier turn is drawn for. One that is over, with no background work of the conversation that could
 * still write into it, cannot change: it keeps its number (the conversation's items array, and what its Agent steps
 * hold — `loadSubagent` fills them in place) instead of following every whole message of the turn in progress. Every
 * tool call's result redrew the whole conversation before (2026-11-17 profile: ~24 turns, 148 replies, 820 icons per
 * commit, 7–12 commits a second while a task ran — the window's main thread at 94–99.9 %, typing 26 s behind).
 */
function earlierVersion(t: Turn, items: Item[], settled: number, live: boolean, bg: boolean): number {
  if (bg || !turnDone(t, { last: false, live })) return settled;
  return -(itemsEpoch(items) * 1_000_003 + subagentSig(t) + 1);
}

/**
 * The conversation as turns (top level only — a subagent's messages and the detail panel use `ItemList`). `settled`:
 * the version without the frames of streamed deltas — those only write into the last turn (a background subagent's
 * deltas into an earlier one show with its next whole message).
 */
function TurnList({ items, version, settled, live, waiting, sessionId, cwd, ask, scope, extras, hasOlder }: { items: Item[]; version: number; settled: number; live: boolean; waiting: boolean; sessionId: string; cwd: string; ask?: PermissionRequestEvent; scope: string; extras?: ChatExtra[]; hasOlder: boolean }) {
  const turns = useMemo(() => groupTurns(items), [items, version]);
  // things that aren't the conversation's own (a 值班 Bot's cards), ahead of the turn that came after them
  const slots = useMemo(() => {
    if (!extras?.length) return null;
    const placed = interleave(turnStarts(turns), extras, hasOlder);
    return new Map(placed.map((g) => [g.before, g.items]));
  }, [turns, extras, hasOlder]);
  const extraAt = (i: number) => slots?.get(i)?.map((x) => <div key={`x|${x.key}`} className="chat-extra" data-extra={x.key}>{x.node}</div>);
  const view = useViewMode();
  const bg = hasLive(useBgSession(sessionId));
  const going = live || bg;
  const found = taskPlan(turns);
  const plan = planShown(found, going) ? found : null;
  return (
    <PlanCtx.Provider value={plan}>
      {/* keyed by the conversation too: a fork has its parent's message ids, and a turn's view (what it saw of its
          end, whether the user opened it) belongs to one conversation */}
      {/* one flat keyed list (not an array per turn): a turn keeps its element when an older page is prepended */}
      {turns.flatMap((t, i) => {
        const last = i === turns.length - 1;
        const tv = <TurnView key={`${sessionId}|${t.id}|${view}`} turn={t} last={last} live={live} settled={last ? settled : undefined} version={last ? version : earlierVersion(t, items, settled, live, bg)} sessionId={sessionId} cwd={cwd} />;
        const x = extraAt(i);
        return x ? [...x, tv] : [tv];
      })}
      {extraAt(turns.length)}
      {/* the question card at the end of the turn, above the plan (stage C1) */}
      {ask && <AskCard key={ask.requestId} p={ask} sessionId={sessionId} scope={scope} />}
      {plan && <PlanDock t={plan} going={going} waiting={waiting} />}
    </PlanCtx.Provider>
  );
}

/** The plan the dock shows: its TodoWrite step does not open its list in the steps as well (2026-10-19: twice). */
export const PlanCtx = createContext<ToolUseBlock | null>(null);

/**
 * The plan of the task in progress at the foot of the conversation, as the official desktop app has it: the list as it
 * stands now (ticks, the arc on the step in progress), under everything the turn wrote. It stays while the agent or
 * its background subagents still work, and while steps are left — gone once the task is through (2026-10-19 user: the
 * plan going away is how I know the task finished). `waiting`: a question / permission waits for the user — the step
 * in progress does not turn meanwhile.
 */
export function planShown(t: ToolUseBlock | null, going: boolean): boolean {
  if (!t) return false;
  const todos = planItems(t);
  return todos.length > 0 && (going || planProgress(todos).done < todos.length);
}

function PlanDock({ t, going, waiting }: { t: ToolUseBlock; going: boolean; waiting: boolean }) {
  const { done, total, attrs } = planProgress(planItems(t));
  // left with steps not done and nothing running (stopped, or the model never ticked the last one): it holds still
  return (
    <div className="plan-dock" data-id="plan-dock" data-waiting={waiting || undefined} data-idle={!going || undefined} title={waiting ? tr('等你回答后继续') : undefined} {...(attrs as any)} aria-label={tr('计划 {done}/{total}', { done, total })}>
      <TodoBody t={t} count={false} />
    </div>
  );
}

/**
 * `extras`: shown between the turns by time (a 值班 Bot's thread puts its cards there); without it the view is the
 * plain conversation. Embedded under a made-up pane (`bot:<id>`, not in the layout) Ctrl+F opens no find bar: the
 * layout check below finds no such pane — a page that is mounted but hidden can't steal the key that way.
 */
export function ChatView({ extras, questionSlot }: { extras?: ChatExtra[]; questionSlot?: HTMLElement | null } = {}) {
  const active = useScopedSessionLive();
  const shown = useContext(FramesSeenContext);
  useEffect(() => active && watchConversation(active.conv, shown), [active?.conv, shown]);
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // A user-opened step is a reading position, even if it was opened at the
  // bottom. Growing the fold must not move its heading out of the viewport.
  const reading = useRef<HTMLElement | null>(null);
  const version = active?.version ?? 0;
  const settled = version - (active?.streamed ?? 0);
  const [find, setFind] = useState(false);
  const [hasQuery, setHasQuery] = useState(false);
  const [atBottom, showBottom] = useState(true);
  const bottom = useRef(true);
  // A growing stream may resize the container on every frame. Schedule a
  // React update only if the jump control actually changes visibility.
  const setAtBottom = useCallback((value: boolean) => {
    if (value === bottom.current) return;
    bottom.current = value;
    showBottom(value);
  }, []);
  const [older, setOlder] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const sidRef = useRef(active?.sessionId);
  // the tile switched sessions: an older-page request or its error belongs to the previous one
  useEffect(() => { sidRef.current = active?.sessionId; setOlder({ busy: false }); }, [active?.sessionId]);
  const pane = usePaneCtx();
  const pending = active?.pending ?? NO_PENDING;
  const ask = useMemo(() => splitPending(pending).ask, [pending]);
  // the composer's pane + tile, as its `dockScope`: the composer's empty Enter moves the focus into the card
  const askScope = pane ? `${pane.paneId}|${pane.tileId}` : 'none';
  // the same Set while its ids are the same: a new one each version redrew every step of every turn (context consumers
  // are not stopped by TurnView's memo)
  const waitingRef = useRef<Set<string>>(undefined);
  const waiting = useMemo(() => {
    const next = waitingToolIds(pending, active?.conv.items ?? []);
    const prev = waitingRef.current;
    if (prev && prev.size === next.size && [...next].every((id) => prev.has(id))) return prev;
    return (waitingRef.current = next);
  }, [pending, version]);
  // the change cards' paths read relative to the conversation's folder — the list's when the open conversation has
  // none yet (like the header)
  const listCwd = useStore((s) => (active && !active.cwd ? s.sessions.find((x) => x.sessionId === active.sessionId)?.cwd : undefined));
  // a turn a CLI / Codex is writing from outside counts as running too (its last tool keeps its spinner)
  // …and so does one that Codex's own app / CLI says it is still in the middle of (user report: half a turn looked done)
  const elsewhere = !!active && readsFromOutside(active) ? active.conv.elsewhere : undefined;
  const live = !!active && (active.state === 'running' || active.state === 'waiting' || externalLive(active) || !!elsewhere);
  // What arrives live (ArrivalCtx): this render shows an event of a conversation that runs — its version moved while
  // the list is the same array as at the last commit (history loading, a reload and another conversation are new
  // arrays) with the same first item (an older page prepended is not an arrival). True for this render only.
  const items = active?.conv.items;
  const drawn = useRef<{ items: Item[]; first: Item | undefined; length: number; version: number } | null>(null);
  const arrival = useRef(false);
  arrival.current = live && !!items && !!drawn.current && drawn.current.items === items && (drawn.current.first === undefined || drawn.current.first === items[0]) && drawn.current.version !== version;
  useLayoutEffect(() => {
    const last = drawn.current;
    // The fold protects the current turn. A new user message re-enables
    // following only if the reader has not scrolled up or loaded history.
    if (reading.current && stick.current && arrival.current && last && items) {
      for (let i = last.length; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'user' && !item.meta) { reading.current = null; break; }
      }
    }
    drawn.current = items ? { items, first: items[0], length: items.length, version } : null;
    arrival.current = false;
  });

  // Read scrollHeight only after a layout actually changed. A collapsed
  // thinking block can accept thousands of tokens without growing by a
  // single pixel. The observer also catches late images, font loads and
  // resizes. A reader scrolling up, prepending history or using the jump
  // menu is never pulled back down.
  useEffect(() => {
    const box = ref.current;
    const content = box?.querySelector('.chat-inner');
    if (!box || !content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!stick.current || !box.clientHeight) return;
      const head = reading.current;
      if (head?.isConnected && head.getAttribute('aria-expanded') === 'true') {
        setAtBottom(box.scrollHeight - box.scrollTop - box.clientHeight < 80);
        return;
      }
      reading.current = null;
      box.scrollTop = box.scrollHeight;
      setAtBottom(true);
    });
    observer.observe(content);
    observer.observe(box);
    return () => observer.disconnect();
  }, [active?.sessionId]);
  useEffect(() => {
    if (typeof ResizeObserver !== 'undefined' || !stick.current) return;
    const frame = requestAnimationFrame(() => {
      const box = ref.current;
      if (box && stick.current && reading.current?.getAttribute('aria-expanded') !== 'true') box.scrollTop = box.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [version]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !e.shiftKey && !e.altKey)) return;
      // every pane (and every background tab in a pane) keeps its ChatView mounted: only the one the user is
      // looking at — the focused pane's active tile — may open its find bar
      if (pane) {
        const g = activeGroup(useStore.getState().layout);
        const p = g.panes[pane.paneId];
        if (g.focusedPaneId !== pane.paneId || !p || (p.activeTileId ?? p.tiles[0]?.id) !== pane.tileId) return;
      }
      e.preventDefault();
      setFind(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pane?.paneId, pane?.tileId]);

  // a phone (problem 7): no icons under every message — a long press opens their sheet; a hint the first time
  const phone = useStore((s) => s.mobile);
  useMessageLongPress(ref, active?.sessionId, phone);
  useLongPressHint(phone && !!items?.some((x) => x.kind === 'assistant' || (x.kind === 'user' && !(x as UserItem).meta)));

  if (!active) return null;
  const onScroll = () => {
    const el = ref.current!;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    stick.current = gap < 80;
    if (gap < 2) reading.current = null;
    setAtBottom(stick.current);
  };
  const sid = active.sessionId;
  /** prepend the next older page and keep the message the user was looking at in place */
  const loadOlder = async () => {
    if (older.busy || active.loading) return;
    const el = ref.current;
    const h0 = el?.scrollHeight ?? 0, t0 = el?.scrollTop ?? 0;
    stick.current = false;
    setOlder({ busy: true });
    try {
      await useStore.getState().loadOlder(sid);
      if (sidRef.current !== sid) return;
      setOlder({ busy: false });
      requestAnimationFrame(() => { if (el) el.scrollTop = t0 + (el.scrollHeight - h0); });
    } catch (e) {
      if (sidRef.current !== sid) return;
      setOlder({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  };

  const jumpToQuestion = (id: string) => {
    // Keep the scroll and focus local to this tile even if the same conversation is open in two panes.
    stick.current = false;
    setFind(false);
    requestAnimationFrame(() => {
      const scroll = ref.current;
      const row = scroll?.querySelector<HTMLElement>(`.msg.user[data-item-id="${CSS.escape(id)}"]`);
      if (!row || !scroll || sidRef.current !== sid || !scroll.clientHeight) return;
      scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16;
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
    });
  };

  return (
    <div className="chat" ref={ref} onScroll={onScroll} data-state={active.state}
      onClickCapture={e => {
        if (!(e.target instanceof Element)) return;
        const head = e.target.closest<HTMLElement>('button.tl-head, button.turn-sum, button.activity-toggle, .activity .tool-head[role=button]');
        if (e.target.closest('.tl.prior, .tl-all')) reading.current = e.target.closest('.activity')?.querySelector('.activity-toggle') ?? null;
        if (head?.getAttribute('aria-expanded') === 'false') reading.current = head;
      }}>
      {questionSlot && createPortal(
        <QuestionIndex items={active.conv.items} settled={settled} hasOlder={!!active.historyCursor && !active.loading}
          older={older} loadOlder={loadOlder} jump={jumpToQuestion} />,
        questionSlot,
      )}
      <FindBar open={find} onClose={() => setFind(false)} root={() => ref.current} onHasQuery={setHasQuery} />
      <SelectionMenu root={ref} sessionId={active.sessionId} />
      {!atBottom && <button className="jump-bottom" title={tr('回到底部')} onClick={() => { const el = ref.current!; reading.current = null; el.scrollTop = el.scrollHeight; stick.current = true; setAtBottom(true); }} aria-label={tr('回到底部')}><Icon name="chevronDown" size={16} /></button>}
      <div className="chat-inner" data-session-id={active.sessionId}>
        {active.loading && <div className="sysline"><ProcessGlyph process="read" /> {tr('加载历史…')}</div>}
        {active.loadError && !active.loading && (
          <div className="load-err" role="alert">
            <Icon name="alert" size={14} />
            <span className="why">{tr('加载历史失败：{loadError}', { loadError: active.loadError })}</span>
            <button className="btn sm" onClick={() => void useStore.getState().loadHistory(sid, { focus: false })}><Icon name="refresh" size={12} /> {tr('重试')}</button>
          </div>
        )}
        {active.historyCursor && !active.loading && (
          <div className="older-row">
            {older.error ? (
              <span className="load-err inline" role="alert"><span className="why">{tr('加载更早的记录失败：{error}', { error: older.error })}</span><button className="btn sm" onClick={loadOlder}><Icon name="refresh" size={12} /> {tr('重试')}</button></span>
            ) : (
              <button className="btn sm ghost" disabled={older.busy} onClick={loadOlder}>{older.busy ? <span className="spinner" /> : <Icon name="chevronDown" size={12} className="flip" />} {tr('加载更早的记录')}</button>
            )}
          </div>
        )}
        <WaitingCtx.Provider value={waiting}>
          <LiveCtx.Provider value={live}>
            <ArrivalCtx.Provider value={arrival}>
              <FindStepsCtx.Provider value={find && hasQuery}>
                <TurnList items={active.conv.items} version={version} settled={settled} live={live} waiting={active.state === 'waiting' || pending.length > 0} sessionId={sid} cwd={active.cwd || listCwd || ''} ask={ask} scope={askScope} extras={extras} hasOlder={!!active.historyCursor} />
              </FindStepsCtx.Provider>
            </ArrivalCtx.Provider>
          </LiveCtx.Provider>
        </WaitingCtx.Provider>
        {active.error && (
          <div className="sysline" role="alert" style={{ color: 'var(--red)', whiteSpace: 'pre-line', userSelect: 'text' }}>
            {withExplanation(active.error)}
            {active.info?.agent === 'agy' && !parsePeerId(sid) && (
              <div className="sys-hint">
                <button type="button" className="btn sm" data-act="agy-setup" onClick={() => useStore.getState().openSettings({ section: 'agents', reveal: 'agent.agy' })}>{tr('登录与设置')}</button>
              </div>
            )}
          </div>
        )}
        {active.state === 'running' && !active.conv.streaming.size && (
          <div className="working">
            <ProcessGlyph process={runStatus(active.conv, active.state, () => null).process} size="stage" /> {tr('处理中')}
          </div>
        )}
        {(elsewhere || (readsFromOutside(active) && externalLive(active))) && (
          <div className="working elsewhere" data-elsewhere={elsewhere?.agent ?? ''}>
            <ProcessGlyph process="think" /> {elsewhere ? tr('这一轮还在 {v} 里进行，做完会自动显示在这里', { v: AGENT_NAMES[elsewhere.agent] ?? tr('别的应用') }) : tr('这个对话正在别处更新（终端或其它应用），这里会跟着显示')}
          </div>
        )}
        {active.state === 'starting' && (
          <div className="working">
            <ProcessGlyph process="start" size="stage" /> {tr('正在启动 Claude Code…')}
          </div>
        )}
      </div>
    </div>
  );
}
