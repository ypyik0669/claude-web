import { tr } from '@/i18n';
import { Icon } from '@/ui/icons';
import { speechPreview } from './room-view';
import { BotAvatar } from './BotAvatar';
import { openRoom, showRoomEditor, useBots } from './state';

export function RoomList({ query }: { query: string }) {
  const rooms = useBots((s) => s.rooms);
  const active = useBots((s) => s.view === 'room' || s.view === 'edit-room' ? s.roomId : undefined);
  const bots = useBots((s) => s.bots);
  const q = query.trim().toLowerCase();
  const visible = rooms.filter((r) => !q || r.name.toLowerCase().includes(q) || bots.some((b) => r.members.includes(b.id) && b.name.toLowerCase().includes(q)));
  return <section className="br-group br-rooms" data-group="rooms">
    <button type="button" className="br-make" onClick={() => showRoomEditor()} data-act="new-room"><Icon name="workflow" size={16} />{tr('新建群聊')}<Icon name="plus" size={14} /></button>
    {visible.map((r) => (
      <button type="button" className="br-room" key={r.id} data-room={r.id} aria-pressed={r.id === active} onClick={() => void openRoom(r.id)}>
        <span className="br-faces" aria-hidden>{r.members.slice(0, 3).map((id) => {
          const b = bots.find((m) => m.id === id);
          return <BotAvatar key={id} name={b?.name ?? id} avatar={b?.avatar} size={22} state={r.active?.speaking.includes(id) ? 'working' : 'idle'} />;
        })}</span>
        <span className="br-main">
          <span className="br-line"><span className="br-name">{r.name}</span><span className="br-title">{tr('{n} 位', { n: r.members.length })}</span></span>
          <span className="br-line sub"><span className="br-last">{r.active ? tr('正在讨论…') : r.interrupted ? tr('讨论已中断') : speechPreview(r.last ?? '') || r.brief || tr('开始新话题')}</span></span>
        </span>
      </button>
    ))}
  </section>;
}
