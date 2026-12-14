import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { roomChanges, type BotRoom, type BotRoomMessage, type BotStatus } from '@shared';
import { tr, dateLocale } from '@/i18n';
import { useStore } from '@/store';
import { Icon } from '@/ui/icons';
import { ActionSheet } from '@/ui/ActionSheet';
import { useMenuClaim } from '@/ui/menus';
import { dlg } from '@/ui/dialog';
import { copyText } from '@/ui/clipboard';
import { Markdown } from '@/features/chat/Markdown';
import { Popover } from '@/features/composer/Popover';
import { BotAvatar } from './BotAvatar';
import { changeDraft, RoomComposer } from './RoomComposer';
import { RoomEditor } from './RoomEditor';
import { discussionRounds, reviewDraft, speechPreview } from './room-view';
import { reviewRound } from './room-handoff';
import { startHostTask } from '../orchestra/state';
import { RoomFlow } from './RoomFlow';
import { useRoomReading } from './useRoomReading';
import { closeBots, quoteForBot, saveRoom, setPhoneScreen, setRoomGraph, showRoomEditor, useBots } from './state';

const modeLabel = (m: BotRoomMessage) => m.mode === 'roundtable' ? tr('圆桌') : m.mode === 'direct' ? tr('点名') : tr('接力');
const time = (t: number) => new Date(t).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
const title = (m: BotRoomMessage) => m.name || tr('你');
const copy = async (text: string) => {
  try { await copyText(text); useStore.getState().toast(tr('已复制'), true); }
  catch { useStore.getState().toast(tr('没能复制')); }
};

async function remember(roomId: string, m: BotRoomMessage) {
  const room = useBots.getState().room;
  if (!room || room.id !== roomId) return;
  if (room.active) { useStore.getState().toast(tr('讨论结束后可以编辑')); return; }
  const { name, members, lead, revision, brief } = room;
  const next = await dlg.prompt(tr('记入共同目标'), [brief, m.text].filter(Boolean).join('\n\n'), {
    multiline: true, okLabel: tr('保存'),
    message: tr('保留需要长期记住的决定，最多 2000 字。下次讨论时所有成员都会看到。'),
  });
  if (next == null || next.trim() === (brief ?? '')) return;
  if (next.trim().length > 2000) { useStore.getState().toast(tr('共同目标最多 2000 字，请精简后重试')); return; }
  try {
    await saveRoom({ name, members, lead, brief: next.trim() }, roomId, revision);
    useStore.getState().toast(tr('已更新共同目标'), true);
  } catch (e) { useStore.getState().toast((e as Error).message); }
}

/** Only user-entered before/after pairs. Never attribute calculated values to a model or alter a quotation. */
function Changes({ text, warningsOnly, roomId, source }: { text: string; warningsOnly?: boolean; roomId: string; source: string }) {
  const values = useMemo(() => roomChanges(text), [text]);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (!values.length) return null;
  const signed = (n: number) => (n > 0 ? '+' : '') + String(n);
  const rows = values.map(({ label, before, after, unit, difference, relativePercent: percent, target }) => {
    const absolute = unit === '%' ? tr('{n} 个百分点', { n: signed(difference) }) : signed(difference) + ' ' + unit;
    const relative = percent == null ? tr('起始值为零，无法计算相对变化') : tr('相对变化 {n}%', { n: signed(percent) });
    const suffix = unit === '%' ? '%' : ' ' + unit;
    const gap = Math.abs(target?.difference ?? 0);
    const amount = unit === '%' ? tr('{n} 个百分点', { n: String(gap) }) : gap + suffix;
    const result = !target ? '' : target.met ? tr('已达标') : !gap ? tr('未达标')
      : target.difference > 0 ? tr('超出上限 {amount}', { amount }) : tr('低于下限 {amount}', { amount });
    const check = target ? [tr('要求 {bound}', { bound: target.sign + ' ' + target.value + suffix }), result].join(' · ') : '';
    return { pair: [label, before + suffix, '→', after + suffix].filter(Boolean).join(' '), detail: [absolute, relative].join(' · '),
      check, issue: target && !target.met ? result : '' };
  });
  const issues = rows.filter((r) => r.issue);
  const warning = issues.length > 1 ? tr('{n} 项未达标', { n: issues.length }) : issues[0]?.issue;
  if (warningsOnly && !warning) return null;
  const review = () => {
    const state = useBots.getState();
    if (state.room?.id !== roomId || !state.room.messages.some((m) => m.id === source)) { setOpen(false); return; }
    const data = issues.map((r) => r.pair + ' · ' + r.check).join('\n');
    const next = reviewDraft(state.roomDrafts[roomId], source, tr('请按原始数据复核结论。哪些指标没有达标，下一步怎么验证？') + '\n' + data);
    if (!next) { useStore.getState().toast(tr('加上原有草稿后超过了 12000 字，请缩短引用')); return; }
    changeDraft(roomId, next);
    setOpen(false);
    requestAnimationFrame(() => {
      if (useBots.getState().room?.id !== roomId) return;
      const input = document.querySelector<HTMLTextAreaElement>('.team-input textarea');
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(next.text.length, next.text.length);
    });
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) anchor.current?.focus({ preventScroll: true });
  };
  return <>
    <button type="button" ref={anchor} aria-expanded={open} aria-haspopup="dialog" title={tr('按原始数值换算')} data-warn={!!warning || undefined} onClick={() => setOpen(!open)}>
      {warning ? tr('{warning} · 换算', { warning }) : tr('换算')}
    </button>
    {open && <Popover anchor={anchor} role="dialog" align="right" label={tr('按原始数值换算')} className="team-calc" onClose={close}>
      <div className="cm-h">{tr('按原始数值换算')}</div>
      {rows.map(({ pair, detail, check, issue }, i) => <div className="team-calc-row" key={i}>
        <b>{pair}</b><span>{detail}</span>{check && <span data-warn={!!issue || undefined}>{check}</span>}
      </div>)}
      {warning && <button type="button" className="cm-it" data-mi data-act="review-checks" onClick={review}>
        <Icon name="quote" size={14} /><span className="cm-l">{tr('把未达标项放进追问草稿')}</span>
      </button>}
      <button type="button" className="cm-it" data-mi onClick={() => {
        void copy(rows.map((r) => [r.pair, r.detail, r.check].filter(Boolean).join('\n')).join('\n\n'));
        close(true);
      }}><Icon name="copy" size={14} /><span className="cm-l">{tr('复制换算结果')}</span></button>
    </Popover>}
  </>;
}

const Message = memo(function Message({ m, members, roomId, question, quoteOf, jump }: {
  m: BotRoomMessage; question?: string; members: BotStatus[]; roomId: string; quoteOf?: BotRoomMessage;
  jump: (m: BotRoomMessage, source?: BotRoomMessage) => void;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const [assign, setAssign] = useState(false);
  const [busy, setBusy] = useState(false);
  if (m.kind === 'notice') return <div data-msg={m.id} className="team-notice">{m.text}</div>;
  const mine = m.kind === 'user';
  const failed = m.kind === 'error';
  const current=assign&&m.kind==='summary'?useBots.getState().room:undefined;
  const team=current?.id===roomId&&current.active?.round!==m.round?reviewRound(current.messages,m):undefined;
  const b = members.find((x) => x.id === m.from);
  const quote = async (member: BotStatus) => {
    setBusy(true);
    try { await quoteForBot(member.id, roomId, m.id, tr('来自群聊中 {name} 的发言', { name: title(m) }) + '\n' + m.text); }
    finally { setBusy(false); setAssign(false); }
  };
  return <article data-msg={m.id} className="team-message" data-kind={m.kind}>
    {!mine && <BotAvatar name={title(m)} avatar={b?.avatar} size={32} state={failed ? 'error' : 'idle'} />}
    <div className="team-content">
      <div className="team-by">
        <b>{title(m)}</b>
        {m.repeatOf ? <span>{tr('主持人重复了原话，未形成新总结')}</span> : mine ? <span>{modeLabel(m)}</span> : m.kind === 'summary' ? <strong>{tr('主持人总结')}</strong> : b?.title ? <span>{b.title}</span> : null}
        <time dateTime={new Date(m.at).toISOString()} title={new Date(m.at).toLocaleString(dateLocale())}>{time(m.at)}</time>
      </div>
      {quoteOf && <button type="button" className="team-quote" title={speechPreview(quoteOf.text, 800)}
        aria-label={tr('查看 {name} 的原话', { name: title(quoteOf) }) + ' · ' + speechPreview(quoteOf.text)}
        onClick={() => jump(quoteOf, m)}><Icon name="quote" size={13} /><span>{title(quoteOf)} · {speechPreview(quoteOf.text)}</span></button>}
      {m.repeatOf && quoteOf ? null : mine || failed ? <div className={mine ? 'team-question' : 'team-error'}>{m.text}</div> : <div className="msg-text"><Markdown text={m.text} /></div>}
      <div className="team-row-actions">
        {!!m.to?.length && <div className="team-link"><Icon name="arrowRight" size={13} />{m.to.map((id) => <span key={id}>@{members.find((b) => b.id === id)?.name ?? tr('已离开')}</span>)}</div>}
        {mine && <Changes text={m.text} roomId={roomId} source={m.id} />}
        {!failed && <button type="button" title={b ? tr('点名追问') : tr('引用')} aria-label={b ? tr('追问 {name}', { name: b.name }) : tr('引用')} onClick={() => {
          changeDraft(roomId, { replyTo: m.id, ...(b ? { mode: 'direct', to: [b.id] } : {}) });
          document.querySelector<HTMLTextAreaElement>('.team-input textarea')?.focus();
        }}>{b ? tr('追问') : tr('引用')}</button>}
        {!failed && <button type="button" ref={opener} aria-expanded={assign} aria-haspopup="menu" title={tr('引用到私聊，确认后再发送')}
          aria-label={tr('将 {name} 的发言交给 Bot', { name: title(m) })} onClick={() => setAssign(!assign)}><Icon name="quote" size={12} />{tr('交给 Bot')}</button>}
        {m.kind === 'summary' && <button type="button" title={tr('记入共同目标')} aria-label={tr('记入共同目标')} onClick={() => void remember(roomId, m)}><Icon name="pin" size={13} /></button>}
        <button type="button" title={tr('复制')} aria-label={tr('复制')} onClick={() => void copy(m.text)}><Icon name="copy" size={13} /></button>
        {question && <Changes text={question} roomId={roomId} source={m.id} warningsOnly />}
      </div>
      {assign && <Popover anchor={opener} label={tr('交给 Bot')} className="team-assign" onClose={(refocus) => {
        setAssign(false);
        if (refocus) opener.current?.focus({ preventScroll: true });
      }}>
        <div className="cm-h">{tr('引用到私聊，确认后再发送')}</div>
        {members.map((member) => <button type="button" role="menuitem" data-mi className="cm-it" key={member.id} disabled={busy} onClick={() => void quote(member)}>
          <BotAvatar name={member.name} avatar={member.avatar} size={22} />
          <span className="cm-tx">
            <span className="cm-l">{member.name}</span>
            {member.title && <span className="cm-d">{member.title}</span>}
          </span>
        </button>)}
        <button type="button" role="menuitem" data-mi className="cm-it" disabled={busy} onClick={()=>{
          setAssign(false);
          startHostTask('',tr('根据项目中的证据核对引用的发言。列出可证实的结论、分歧和待验证项。'),m.text);
        }}>
          <Icon name="orchestra" size={18}/>
          <span className="cm-tx"><span className="cm-l">{tr('转为自主任务')}</span>
            <span className="cm-d">{tr('先预览引用，再选择项目与模型')}</span>
          </span>
        </button>
        {team&&<button type="button" role="menuitem" data-mi className="cm-it" disabled={busy} onClick={()=>{
          setAssign(false);
          startHostTask('',tr('根据项目现状独立核对各方发言和主持人总结，列出分歧、证据及下一步。'),m.text,team);
        }}>
          <Icon name="branch" size={18}/>
          <span className="cm-tx"><span className="cm-l">{tr('按本轮分工核对')}</span>
            <span className="cm-d">{tr('预览 {n} 份公开发言，分别核对后汇总',{n:team.length-1})}</span>
          </span>
        </button>}
      </Popover>}
    </div>
  </article>;
});

function PathSheet({ close, children }: { close: () => void; children: React.ReactNode }) {
  useMenuClaim(close);
  return <ActionSheet onClose={close} closeLabel={tr('收起')}><div className="team-path-sheet" role="dialog" aria-label={tr('协作路径')}>{children}</div></ActionSheet>;
}

function Discussion({ room }: { room: BotRoom }) {
  const bots = useBots((s) => s.bots);
  const members = useMemo(() => room.members.flatMap((id) => bots.find((b) => b.id === id && !b.hidden) ?? []), [bots, room.members]);
  const mobile = useStore((s) => s.mobile);
  const visible = useBots((s) => s.open && (!mobile || s.phoneScreen === 'thread'));
  const map = useBots((s) => !!s.roomGraphs[room.id]);
  const [short, setShort] = useState(false);
  const [sheet, setSheet] = useState(false);
  const inline = map && !short && !sheet;
  const frame = useRef<HTMLDivElement>(null);
  // Budget real space above the input (including a quote, keyboard or error), not the
  // nominal screen size. Only an explicit tap can open a sheet while a person is writing.
  useLayoutEffect(() => {
    const el = frame.current;
    if (!visible) setSheet(false);
    if (!mobile || !visible || !el) { setShort(false); return; }
    const head = el.querySelector<HTMLElement>('.team-head');
    const composer = el.querySelector<HTMLElement>('.team-compose');
    if (!head || !composer) return;
    // Keep space for an author, four lines of text and touch actions below a 3-way path.
    const size = () => setShort(el.clientHeight - head.offsetHeight - composer.offsetHeight < 420);
    size();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(size);
    for (const node of [el, head, composer]) observer.observe(node);
    return () => observer.disconnect();
  }, [mobile, visible]);
  const { scroll, log, last, limit, byId, jump, latest, origin, away, onScroll, back, earlier } = useRoomReading(room, visible, inline);
  const returnLabel = origin ? tr('返回引用处') : tr('回到最新消息');
  const groups = discussionRounds(room.messages.slice(-limit));
  return <div className="team-view" ref={frame}>
    <div className="team-head">
      {mobile && <button type="button" className="icon-btn" aria-label={tr('返回名册')} onClick={() => setPhoneScreen('roster')}><Icon name="chevronLeft" size={18} /></button>}
      <div className="team-header"><h3>{room.name}</h3>
        <small>{tr('{n} 位成员', { n: members.length })}{room.brief && ' · ' + room.brief}</small>
      </div>
      {(away || origin) && <button type="button" className="btn sm ghost team-return" title={returnLabel} aria-label={returnLabel} onClick={back}>
        <Icon name={origin ? 'chevronLeft' : 'chevronDown'} size={15} /><span>{returnLabel}</span>
      </button>}
      {last && <button className="btn sm ghost team-map" title={tr('协作路径')} aria-label={tr('协作路径')} aria-expanded={inline || sheet} aria-haspopup={short ? 'dialog' : undefined} onClick={() => short ? setSheet(true) : setRoomGraph(room.id, !map)}><Icon name="workflow" size={15} /><span>{tr('协作路径')}</span></button>}
      <button type="button" className="icon-btn" aria-label={tr('编辑群聊')} title={room.active ? tr('讨论结束后可以编辑') : tr('编辑群聊')} disabled={!!room.active} onClick={() => showRoomEditor(true)}><Icon name="settings" size={16} /></button>
      {mobile && <button type="button" className="icon-btn" aria-label={tr('关闭群聊视图')} onClick={closeBots}><Icon name="close" size={16} /></button>}
    </div>
    {inline && <RoomFlow room={room} members={members} jump={jump} />}
    {sheet && visible && <PathSheet close={() => setSheet(false)}>
      <RoomFlow room={room} members={members} jump={(m) => { setSheet(false); jump(m); }} />
    </PathSheet>}
    <div className="team-scroll" ref={scroll} onScroll={onScroll} tabIndex={-1}
      onKeyDown={(e) => {
        if (origin && e.key === 'Escape' && !e.defaultPrevented && (e.target as HTMLElement).matches('[data-msg]')) {
          e.stopPropagation(); e.preventDefault(); back();
        }
      }}>
      <div ref={log} className="team-log" role="log" aria-label={tr('群聊记录')}>
        {!last && <div className="team-start">
          <div className="team-welcome-faces">{members.map((b) => <BotAvatar name={b.name} avatar={b.avatar} size={48} key={b.id} />)}</div>
          <h2>{tr('让大家一起想想')}</h2>
          <p>{room.brief || tr('点名请一位成员回答，接力分工，或者开一场圆桌讨论。')}</p>
          <button className="btn ghost sm" onClick={() => {
            const text = useBots.getState().roomDrafts[room.id]?.text;
            changeDraft(room.id, { mode: 'roundtable', text: text?.trim() ? text : tr('请分别从收益、风险和实现成本看这个方案，最后给出一个最小可行版本。') });
            scroll.current?.parentElement?.querySelector('textarea')?.focus();
          }}><Icon name="sparkle" size={14} />{tr('试试圆桌评审')}</button>
        </div>}
        {room.messages.length > limit && <button type="button" className="team-more" onClick={earlier}>{tr('查看更早的消息')}</button>}
        {groups.map(([id, lines]) => {
          // Direct questions and a relay without a handoff end in a regular reply.
          // Keep the user's numeric check visible next to the last answer in either case.
          const answer = room.active?.round === id ? undefined : lines.filter((m) => m.kind === 'reply' || m.kind === 'summary').at(-1);
          return <section className="team-round" key={id}>
            {lines.map((m) => {
              const ref = m.repeatOf ?? (m.kind === 'user' ? m.replyTo?.[0] : undefined);
              return <Message key={m.id} m={m} members={members} roomId={room.id} jump={jump}
                question={m === answer && lines[0].kind === 'user' ? lines[0].text : undefined} quoteOf={ref ? byId.get(ref) : undefined} />;
            })}
          </section>;
        })}
        {room.interrupted && <div className="team-notice">{tr('上一次讨论已中断')}</div>}
      </div>
    </div>
    <RoomComposer room={room} members={members} onSend={latest} />
  </div>;
}

export function RoomArea() {
  const room = useBots((s) => s.room);
  const view = useBots((s) => s.view);
  if (view === 'new-room') return <RoomEditor key="new" />;
  if (!room) return <div className="team-notice">{tr('正在打开群聊…')}</div>;
  return view === 'edit-room' ? <RoomEditor key={room.id} room={room} /> : <Discussion key={room.id} room={room} />;
}
