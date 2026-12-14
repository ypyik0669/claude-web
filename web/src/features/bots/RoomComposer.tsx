import { useRef, useState } from 'react';
import type { BotRoom, BotRoomMode, BotRoomSend, BotStatus } from '@shared';
import { tr } from '@/i18n';
import { useStore } from '@/store';
import { Icon } from '@/ui/icons';
import { Segmented } from '@/ui/Segmented';
import { imeComposing } from '@/ui/ime';
import { BotAvatar } from './BotAvatar';
import { emptyMessage, mentionAt, roomLimit, speechPreview } from './room-view';
import { sendToRoom, stopRoom, useBots } from './state';

const modes = [
  { value: 'direct', label: tr('点名'), title: tr('只让选中的成员回复，没点名就请主持人回答') },
  { value: 'relay', label: tr('接力'), title: tr('成员可邀请同伴补充，主持人负责收尾') },
  { value: 'roundtable', label: tr('圆桌'), title: tr('选中的成员独立回答，再由主持人总结。未点名时全员参加') },
] as const;

export function changeDraft(id: string, patch: Partial<BotRoomSend>) {
  useBots.setState((s) => ({ roomDrafts: { ...s.roomDrafts, [id]: { ...emptyMessage, ...s.roomDrafts[id], ...patch } } }));
}

export function RoomComposer({ room, members, onSend }: { room: BotRoom; members: BotStatus[]; onSend: () => void }) {
  const draft = useBots((s) => s.roomDrafts[room.id] ?? emptyMessage);
  const mobile = useStore((s) => s.mobile);
  const [sending, setSending] = useState(false);
  const [caret, setCaret] = useState(-1);
  const [index, setIndex] = useState(0);
  const [err, setErr] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  const { text, mode, to } = draft;
  const active = room.active;
  const patch = (p: Partial<BotRoomSend>) => { changeDraft(room.id, p); setErr(''); };
  // The segmented control restores its own focus on arrow navigation. A mouse choice
  // returns to the text, so a person can start writing without another click.
  const selectMode = (mode: BotRoomMode) => {
    patch({ mode });
    if (!mobile) ta.current?.focus({ preventScroll: true });
  };
  const mention = mentionAt(text, caret);
  const choices = mention ? members.filter((m) => !to.includes(m.id) && m.name.toLowerCase().includes(mention.query)) : [];
  const match = choices[index] ?? choices[0];
  const quote = draft.replyTo ? room.messages.find((m) => m.id === draft.replyTo) : undefined;
  const stale = to.some((id) => !room.members.includes(id));
  const missing = members.length !== room.members.length;
  // Never silently fall back to a different recipient or the whole room after a membership change.
  const invalid = missing || stale || (draft.replyTo !== undefined && !quote);
  const tag = (id: string) => {
    const selected = to.includes(id);
    const rest = mention && !selected ? text.slice(0, mention.index) + text.slice(caret) : text;
    patch({ to: selected ? to.filter((m) => m !== id) : [...to, id], text: rest });
    setCaret(-1);
    const pos = mention?.index ?? ta.current?.selectionStart ?? rest.length;
    requestAnimationFrame(() => { ta.current?.focus(); ta.current?.setSelectionRange(pos, pos); });
  };
  const send = async () => {
    if (active || sending || invalid || !text.trim()) return;
    setSending(true); setErr(''); setCaret(-1); onSend();
    try { await sendToRoom(room.id, draft); }
    catch (e) { setErr((e as Error).message); }
    finally { setSending(false); if (!mobile) ta.current?.focus(); }
  };
  const planned = roomLimit(mode, to.length, members.length);
  const chair = members.find((m) => m.id === room.lead);
  const hint = to.length ? tr('向点名的成员提问…') : mode === 'roundtable' ? tr('向全体成员提问，输入 @ 选择部分成员') : tr('向{name}提问，输入 @ 邀请其他成员', { name: chair?.name ?? tr('主持人') });
  const names = (ids: string[]) => ids.map((id) => members.find((m) => m.id === id)?.name).filter(Boolean).join(' · ');
  const progress = !active ? '' : active.stopping ? tr('正在停止…') : [
    active.speaking.length ? tr('{names} 正在思考…', { names: names(active.speaking) }) : '',
    active.waiting.length ? tr('{names} 正在排队', { names: names(active.waiting) }) : '',
  ].filter(Boolean).join(' · ') || tr('正在整理讨论…');
  return <div className="team-compose">
    {active && <div className="team-progress" role="status">
      <span title={progress}>{progress}</span>
      <small>{tr('本轮 {count} / {limit}', { count: active.count, limit: active.limit })}</small>
    </div>}
    <div className="team-invite" aria-label={tr('点名成员')} role="group">
      {members.map((m) => <button type="button" key={m.id} aria-pressed={to.includes(m.id)} title={m.title || m.name} onClick={() => tag(m.id)}>
        <BotAvatar name={m.name} avatar={m.avatar} size={18} state={active?.speaking.includes(m.id) ? 'working' : 'idle'} />
        <span>{m.name}</span>{to.includes(m.id) ? <Icon name="close" size={11} /> : m.id === room.lead ? <Icon name="star" size={10} /> : null}
      </button>)}
    </div>
    {missing && <div className="team-error" role="alert">{tr('有成员已退出，请先编辑群聊成员')}</div>}
    {stale && <div className="team-error" role="alert">{tr('点名的成员已离开群聊')}
      <button type="button" className="btn ghost sm" onClick={() => patch({ to: to.filter((id) => room.members.includes(id)) })}>{tr('移除失效的点名')}</button></div>}
    {err && <div className="team-error" role="alert">{err}</div>}
    <div className="team-input">
      {choices.length > 0 && <div className="team-mentions" role="listbox" id="room-mention" aria-label={tr('点名成员')}>
        {choices.map((b, i) => <button type="button" id={'room-choice-' + i} role="option" aria-selected={match === b} key={b.id}
          onMouseDown={(e) => e.preventDefault()} onClick={() => tag(b.id)}><BotAvatar name={b.name} avatar={b.avatar} size={22} />{b.name}<small>{b.title}</small></button>)}
      </div>}
      {draft.replyTo && <div className="team-quote">
        <Icon name="quote" size={13} />
        {quote ? <span>{quote.name || tr('你')} · {speechPreview(quote.text, 220)}</span> : <span className="team-error">{tr('原发言已不在这次群聊记录中，请取消引用')}</span>}
        <button type="button" className="icon-btn" aria-label={tr('取消引用')} title={tr('取消引用')} onClick={() => { patch({ replyTo: undefined }); ta.current?.focus(); }}><Icon name="close" size={14} /></button>
      </div>}
      <textarea ref={ta} autoFocus={!mobile} placeholder={hint} rows={2} value={text} maxLength={12000} aria-label={tr('发到群聊')}
        aria-controls={match ? 'room-mention' : undefined} aria-activedescendant={match ? 'room-choice-' + choices.indexOf(match) : undefined}
        onChange={(e) => { patch({ text: e.target.value }); setCaret(e.target.selectionStart); setIndex(0); }}
        onClick={(e) => { setCaret(e.currentTarget.selectionStart); setIndex(0); }}
        onBlur={() => setCaret(-1)}
        onKeyDown={(e) => {
          if (imeComposing(e.nativeEvent)) return;
          if (match && ['ArrowUp', 'ArrowDown', 'Tab', 'Escape', 'Enter'].includes(e.key)) {
            e.stopPropagation(); e.preventDefault();
            if (e.key === 'Escape') setCaret(-1);
            else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setIndex((choices.indexOf(match) + (e.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length);
            else tag(match.id);
          } else if (e.key === 'Enter' && !e.shiftKey && (!mobile || e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); }
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') setCaret(-1);
        }}
      />
      <div className="team-bar">
        <Segmented<BotRoomMode> arrows label={tr('讨论方式')} options={[...modes]} value={mode} onChange={selectMode} />
        <span className="grow" />
        <small title={modes.find((m) => m.value === mode)?.title}>{tr('最多 {n} 次回复', { n: planned })}</small>
        {active
          ? <button type="button" className="team-submit stop" data-act="stop-room" title={tr('停止本轮')} aria-label={tr('停止本轮')} disabled={active.stopping} onClick={() => {
            if (!mobile) ta.current?.focus({ preventScroll: true });
            void stopRoom(room.id);
          }}><Icon name="stop" size={15} /></button>
          : <button type="button" className="team-submit" data-act="send-room" aria-label={tr('发到群聊')} title={tr('发到群聊')} disabled={sending || !text.trim() || invalid} onClick={() => void send()}><Icon name="arrowUp" size={18} /></button>}
      </div>
    </div>
    <div className="team-help">{modes.find((m) => m.value === mode)?.title}</div>
  </div>;
}
