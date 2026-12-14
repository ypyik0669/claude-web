import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { BotDraft, BotRoom, BotStatus, FsDirs } from '@shared';
import { useStore } from '@/store';
import { ws } from '@/ws/client';
import { tr } from '@/i18n';
import { displayModelId } from '@/features/models/presentation';
import { dlg } from '@/ui/dialog';
import { Icon } from '@/ui/icons';
import { Switch } from '@/ui/Switch';
import { imeComposing } from '@/ui/ime';
import { BotAvatar } from './BotAvatar';
import { BotIdentity, VOICES } from './Persona';
import { cancelRoomEditor, removeRoom, saveRoom, useBots } from './state';

const helpers = [
  { name: tr('小禾'), title: tr('研究员'), role: tr('提出新解法，标清信息来源、假设和需要验证的部分。') },
  { name: tr('阿砾'), title: tr('审阅人'), role: tr('检查方案有没有遗漏的成本和边界条件，提出一个可执行的改进。') },
];

/** Create real contacts without opening a private thread or initiating any model call. */
async function recruit(index: number, cwd: string) {
  const { name, title, role } = helpers[index];
  const bot: BotDraft['bot'] = {
    name, title, persona: VOICES[index].text, charter: { role, sources: [] }, tier: 'balanced', cwd,
    policy: { rules: [], signOff: true }, budget: { dailyUsd: 2 }, routines: [], outputs: [{ kind: 'inbox' }],
  };
  return ws.request<BotStatus>({ kind: 'bots.create', bot });
}

export function RoomEditor({ room }: { room?: BotRoom }) {
  const bots = useBots((s) => s.bots);
  const hasRoom = useBots((s) => !!s.room);
  const mobile = useStore((s) => s.mobile);
  const nameField = useRef<HTMLInputElement>(null);
  const available = bots.filter((b) => !b.hidden);
  // Keep the room's ordering (the P1, P2… handles in the conversation) even when the roster changes order.
  const [members, setMembers] = useState(() => room
    ? room.members.filter((id) => available.some((b) => b.id === id))
    : available.filter((b) => b.manager || available.length <= 3).map((b) => b.id));
  const [lead, setLead] = useState(() => room && members.includes(room.lead) ? room.lead
    : available.find((b) => b.manager && members.includes(b.id))?.id ?? members[0]);
  const [revision] = useState(room?.revision);
  const [name, setName] = useState(room?.name ?? '');
  const [brief, setBrief] = useState(room?.brief ?? '');
  // Freeze the note roster with the form revision. A stale form cannot clear a new note.
  const [owners] = useState(room?.noteOwners ?? []);
  const [apiOnly, setApiOnly] = useState(!!room?.apiOnly);
  const [notesEnabled, setNotesEnabled] = useState(room?.notesEnabled !== false);
  const [forget, setForget] = useState<string[]>([]);
  const clearing = owners.filter((id) => !notesEnabled || !members.includes(id) || forget.includes(id));
  const noteName = (id: string) => bots.find((b) => b.id === id)?.name ?? tr('已离开');
  const [identity, setIdentity] = useState<string>();
  const identityBot = available.find((b) => b.id === identity);
  const scroll = useRef<HTMLDivElement>(null);
  const back = useRef<{ button: HTMLButtonElement; top: number } | null>(null);
  useLayoutEffect(() => {
    const panel = scroll.current;
    if (!panel) return;
    if (identityBot) {
      panel.scrollTop = 0;
      panel.querySelector<HTMLElement>('.team-identity')?.focus({ preventScroll: true });
    } else if (back.current) {
      panel.scrollTop = back.current.top;
      back.current.button.focus({ preventScroll: true });
      back.current = null;
    }
  }, [identityBot?.id]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const cwd = useStore((s) => s.activeId ? s.open[s.activeId]?.cwd : undefined);
  const toggle = (id: string) => {
    const after = members.includes(id) ? members.filter((x) => x !== id) : [...members, id];
    setMembers(after);
    if (!after.includes(lead)) setLead(after[0]);
  };
  const adding = helpers.filter((p) => !available.some((b) => b.name === p.name));
  const canAdd = adding.length > 0 && available.length < 3 && !room;
  const prepare = async () => {
    setWorking(true); setError('');
    try {
      const folder = cwd || (await ws.request<FsDirs>({ kind: 'fs.dirs' })).home;
      if (!folder) throw new Error(tr('请先选择工作目录'));
      for (const h of adding) {
        const b = await recruit(helpers.indexOf(h), folder);
        setMembers((cur) => [...cur, b.id]);
        setLead((cur) => cur || b.id);
      }
      if (!name.trim()) setName(tr('方案讨论组'));
      if (!mobile && document.activeElement === document.body) nameField.current?.focus({ preventScroll: true });
    } catch (e) { setError((e as Error).message); }
    finally { setWorking(false); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (working || !name.trim() || members.length < 2 || !lead) return;
    setWorking(true); setError('');
    try {
      if (clearing.length && !await dlg.confirm(tr('清除 {names} 在本群的笔记？', { names: clearing.map(noteName).join(' · ') }), {
        message: tr('清除后无法恢复。共同目标、公开发言、私聊和其他群的笔记会保留。'), okLabel: tr('清除并保存'), danger: true, focusCancel: true,
      })) return;
      await saveRoom({ name: name.trim(), members, lead, brief, notesEnabled, apiOnly }, room?.id, revision, forget);
    }
    catch (e) { setError((e as Error).message); }
    finally { setWorking(false); }
  };
  const remove = async () => {
    if (!room || working || !await dlg.confirm(tr('删除群聊「{name}」？', { name: room.name }), {
      message: tr('本机的群聊记录和群内笔记会被删除。成员和各自的私聊会保留。'), okLabel: tr('删除'), danger: true, focusCancel: true,
    })) return;
    await removeRoom(room.id);
  };
  const goBack = identityBot ? () => setIdentity(undefined) : cancelRoomEditor;
  const backLabel = identityBot ? tr('返回群聊设置') : hasRoom ? tr('返回群聊') : tr('返回名册');
  return <>
    {mobile && <div className="bots-ph-bar">
      <button type="button" className="btn sm ghost" data-act="back-room-editor" disabled={working} onClick={goBack}>
        <Icon name="chevronLeft" size={14} />{backLabel}
      </button>
    </div>}
    <div className="team-edit-scroll" ref={scroll}>
      {identityBot && <div className="team-editor team-member-editor">
        <h3><BotAvatar name={identityBot.name} avatar={identityBot.avatar} size={36} />
          <span>{tr('编辑{name}的性格和模型', { name: identityBot.name })}</span>
        </h3>
        <BotIdentity key={identityBot.id} bot={identityBot} onClose={goBack} onWorking={setWorking} />
      </div>}
      <form hidden={!!identityBot} className="team-editor" onSubmit={submit} onKeyDown={(e) => { if (imeComposing(e.nativeEvent)) e.stopPropagation(); }}>
        <h3><Icon name="workflow" size={19} />{room ? tr('编辑群聊') : tr('新建群聊')}</h3>
        <label className="team-field"><span>{tr('群聊名称')}</span>
          <input ref={nameField} autoFocus={!mobile && !room} required maxLength={60} className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('例如，产品评审组')} />
        </label>
        <label className="team-field"><span>{tr('共同目标（可选）')}</span>
          <textarea className="field" maxLength={2000} rows={3} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={tr('写下每位成员都应该知道的背景、约束或交付标准')} />
        </label>
        <div className="team-label"><span>{tr('选择 2 至 5 位成员')}</span><span>{tr('已选 {n} / 5 位', { n: members.length })}</span></div>
        {available.map((b) => {
          const on = members.includes(b.id);
          const editLabel = tr('编辑{name}的性格和模型', { name: b.name });
          const voice = VOICES.find((v) => v.text === b.persona)?.label;
          const role = [b.title || b.charter.role || (b.persona ? tr('自定义性格') : tr('Bot')), voice, b.model && displayModelId(b.model)].filter(Boolean).join(' · ');
          return <div key={b.id} className="team-option" data-selected={on || undefined}>
            <button type="button" aria-pressed={on} disabled={working || (!on && members.length >= 5)} onClick={() => toggle(b.id)}>
              <Icon name={on ? 'checkCircle' : 'circle'} size={15} /><BotAvatar name={b.name} avatar={b.avatar} size={30} />
              <span><b>{b.name}</b><small title={role}>{b.paused ? tr('已暂停') : role}</small></span>
            </button>
            {on && <button type="button" className="team-lead" aria-pressed={lead === b.id} disabled={working}
              title={tr('主持人负责接话和总结')} onClick={() => setLead(b.id)}>{lead === b.id && <Icon name="star" size={12} />}{lead === b.id ? tr('主持人') : tr('设为主持人')}</button>}
            <button type="button" className="icon-btn team-identity-btn" disabled={working}
              aria-label={editLabel} title={editLabel} onClick={(e) => {
                back.current = { button: e.currentTarget, top: scroll.current?.scrollTop ?? 0 };
                setIdentity(b.id);
              }}>
              <Icon name="edit" size={15} />
            </button>
          </div>;
        })}
        {canAdd && <div className="team-helper">
          <button type="button" className="btn sm" data-act="team-starter" disabled={working} onClick={() => void prepare()}><Icon name="plus" size={14} />
            {tr('新建并加入 {names}', { names: adding.map((p) => tr('{title} {name}', p)).join(' · ') })}</button>
          <small>{tr('每位新 Bot 每日预算 2 美元。创建时不调用模型，不开启定时任务。取消建群后仍保留在名册中。')}</small>
        </div>}
        <div className="team-notes team-notes-body">
          <label>
            <span>{tr('直连成员的 API 模型')}</span>
            <Switch on={apiOnly} onChange={setApiOnly} label={tr('直连成员的 API 模型')} disabled={working} />
          </label>
          <p>{apiOnly ? tr('群聊内容和每位成员自己的笔记会发给各自的模型。成员需要已配置的 API 模型，连接失败时不会切换账号。')
            : tr('开启后省去启动命令行的开销。仅用于讨论，不调用工具，也不读取项目文件。')}</p>
        </div>
        <details className="team-notes">
          <summary><Icon name="chevronRight" size={13} /><span>{tr('群内笔记')}</span>
            <small>{clearing.length ? tr('保存时清除 {n} 份', { n: clearing.length })
              : !notesEnabled ? tr('已关闭') : owners.length ? tr('{n} 位成员有笔记', { n: owners.length }) : tr('已开启')}</small>
          </summary>
          <div className="team-notes-body">
            <label>
              <span>{tr('允许成员在本群保留笔记')}</span>
              <Switch on={notesEnabled} onChange={setNotesEnabled} label={tr('允许成员在本群保留笔记')} disabled={working} />
            </label>
            <p>{tr('每人可留一份笔记，下次只有本人会收到。关闭后不再保存笔记，成员仍能看到近期群聊和共同目标。')}</p>
            {owners.map((id) => {
              const clear = clearing.includes(id);
              const name = noteName(id);
              return <div className="team-note" key={id}>
                <span>{name}</span>
                {!notesEnabled || !members.includes(id)
                  ? <small>{tr('保存时清除')}</small>
                  : <button type="button" className="btn sm ghost" disabled={working} data-act="forget-note" aria-pressed={clear}
                    aria-label={clear ? tr('保留 {name} 的群内笔记', { name }) : tr('清除 {name} 的群内笔记', { name })}
                    onClick={() => setForget(clear ? forget.filter((key) => key !== id) : [...forget, id])}>
                    {clear ? tr('撤销清除') : tr('清除笔记')}
                  </button>}
              </div>;
            })}
          </div>
        </details>
        <div className="team-privacy"><Icon name="lock" size={14} /><span>
          {tr('成员使用各自的模型。新成员能看到最近的群聊内容，私聊和个人记忆不会自动带入。群里只讨论，需要执行时可把发言引用到私聊。')}
          {' '}{tr('本机保留最近 400 条群消息。')}</span></div>
        {error && <div className="team-error" role="alert">{error}</div>}
        <div className="team-edit-actions">
          {room && <button type="button" className="btn ghost sm team-remove" disabled={working} onClick={() => void remove()}><Icon name="trash" size={14} />{tr('删除群聊')}</button>}
          <span className="grow" />
          <button type="button" className="btn ghost" disabled={working} onClick={cancelRoomEditor}>{tr('取消')}</button>
          <button className="btn primary" type="submit" disabled={working || !name.trim() || members.length < 2 || !lead}>{room ? tr('保存') : tr('创建群聊')}</button>
        </div>
      </form>
    </div>
  </>;
}
