import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotRoom, BotRoomMessage, BotStatus } from '@shared';
import { tr } from '@/i18n';
import { Icon } from '@/ui/icons';
import { useWidth } from '@/ui/node-graph/useColumnFit';
import { fmtMs, fmtUsd } from '@/util';
import { displayModelId } from '@/features/models/presentation';
import { setRoomGraph, useBots } from './state';
import { BotAvatar } from './BotAvatar';
import { estimateHint } from './model';
import { discussionRounds, roundCache, roundCost, roundTokens, speechMap, speechPreview } from './room-view';

const amount = (price?: { costUsd?: number; costEstimated?: boolean }) => price?.costUsd == null
  ? '' : (price.costEstimated ? '≈' : '') + fmtUsd(price.costUsd);
const tokenLabel = (n?: number) => n ? tr('{n} Token', { n: n.toLocaleString() }) : '';
const who = (m: BotRoomMessage) => m.name || tr('你');

export function RoomFlow({ room, members, jump }: { room: BotRoom; members: BotStatus[]; jump: (m: BotRoomMessage) => void }) {
  const frame = useRef<HTMLElement>(null);
  const size = useWidth(frame);
  const rounds = useMemo(() => discussionRounds(room.messages), [room.messages]);
  // Stay on a previous round as replies arrive. An unset selection follows new rounds.
  const past = useBots((s) => s.roomGraphs[room.id]?.round);
  const [highlight, setHighlight] = useState<string>();
  const [picked, setPicked] = useState<string>();
  const keepNavFocus = useRef(false);
  useLayoutEffect(() => {
    if (keepNavFocus.current) frame.current?.querySelector<HTMLButtonElement>('.team-pages button:enabled')?.focus({ preventScroll: true });
    keepNavFocus.current = false;
  }, [past]);
  if (!rounds.length) return null;
  const old = past && rounds.findIndex(([id]) => id === past);
  const pos = typeof old === 'number' && old >= 0 ? old : rounds.length - 1;
  const [id, lines] = rounds[pos];
  // Allow for the flow's padding and a non-overlay scrollbar on tall rounds.
  const { nodes, edges, w, h, width, height } = speechMap(lines, size ? size - 44 : undefined);
  const compact = width < 100;
  const navigate = (idx: number) => {
    // A previous/next button loses focus when it becomes disabled on the end round.
    keepNavFocus.current = (idx === 0 || idx === rounds.length - 1) && !!frame.current?.querySelector('.team-pages')?.contains(document.activeElement);
    setRoomGraph(room.id, true, idx === rounds.length - 1 ? undefined : rounds[idx]?.[0]);
    setHighlight(undefined); setPicked(undefined);
  };
  const active = room.active?.round === id ? room.active : undefined;
  const focus = highlight || picked;
  const item = lines.find((m) => m.id === focus);
  const stats = item?.usage;
  const cache = item ? roundCache([item]) : !active ? roundCache(lines) : undefined;
  const cacheLabel = cache && tr('缓存读取 {read} / 输入 {total} Token', { read: cache.read.toLocaleString(), total: cache.input.toLocaleString() });
  const cost = item ? stats : !active ? roundCost(lines) : undefined;
  const tokens = item ? stats?.tokens : !active ? roundTokens(lines) : undefined;
  const notice = lines.find((m) => m.kind === 'notice')?.text || (room.interrupted && pos === rounds.length - 1 ? tr('上一次讨论已中断') : '');
  const speakers = active?.speaking.map((id) => members.find((b) => b.id === id)?.name).filter(Boolean).join(' · ');
  const hint = item ? [who(item), stats?.model && displayModelId(stats.model), stats && fmtMs(stats.durationMs)].filter(Boolean).join(' · ')
    : active?.stopping ? tr('正在停止…') : speakers ? tr('{names} 正在思考…', { names: speakers })
      : active ? tr('本轮 {count} / {limit}', { count: active.count, limit: active.limit })
      : [notice, speechPreview(lines.find((m) => m.kind === 'user')?.text ?? '', 100)].filter(Boolean).join(' · ');
  return <section ref={frame} className="team-graph" aria-label={tr('协作路径')}>
    <div className="team-pages">
      <button type="button" className="icon-btn" disabled={!pos} aria-label={tr('上一轮')} title={tr('上一轮')} onClick={() => navigate(pos - 1)}><Icon name="chevronLeft" size={14} /></button>
      <span>{pos + 1} / {rounds.length}</span>
      <button type="button" className="icon-btn" disabled={pos >= rounds.length - 1} aria-label={tr('下一轮')} title={tr('下一轮')} onClick={() => navigate(pos + 1)}><Icon name="chevronRight" size={14} /></button>
      <span className="team-hint" title={hint} aria-live="polite">{hint}</span>
      {tokens != null && <span className="team-price" title={[tr('输入、输出和缓存合计'), cacheLabel].filter(Boolean).join('\n')}>
        {tokenLabel(tokens)}{cache && !compact && ' · ' + tr('缓存 {n}%', { n: (100 * cache.read / cache.input).toFixed(1) })}
      </span>}
      {cost?.costUsd != null && <span className="team-price" title={cost.costEstimated ? estimateHint() : undefined}>{amount(cost)}</span>}
    </div>
    <div className="team-flow" key={id}>
      <div className="team-canvas" data-small={compact || undefined} style={{ width: w, height: h }}>
        <svg width={w} height={h} aria-hidden="true" fill="none">
          {edges.map((edge) => <path key={edge.from + edge.to} d={edge.d} data-lit={!!focus && (edge.from === focus || edge.to === focus)} />)}
        </svg>
        {nodes.map(({ message: m, x, y }) => {
          const b = members.find((b) => b.id === m.from);
          const parents = lines.filter((n) => m.replyTo?.includes(n.id)).map(who);
          const type = m.repeatOf ? tr('重复发言') : m.kind === 'summary' ? tr('主持人总结') : m.kind === 'error' ? tr('未能回复') : '';
          const subtitle = type || (m.usage ? fmtMs(m.usage.durationMs) : '');
          const label = !compact ? who(m) : m.repeatOf ? tr('重复发言') : m.kind === 'summary' ? tr('总结') : m.kind === 'error' ? tr('出错') : who(m);
          const info = [who(m), type, parents.length && tr('回复 {names}', { names: parents.join(' · ') }), m.usage?.model && displayModelId(m.usage.model),
            m.usage && fmtMs(m.usage.durationMs), amount(m.usage), tokenLabel(m.usage?.tokens), speechPreview(m.text)].filter(Boolean).join('\n');
          return <button type="button" key={m.id} data-kind={m.kind} data-lit={focus === m.id} title={info} aria-label={info}
            style={{ left: x, top: y, width, height }}
            onPointerEnter={() => setHighlight(m.id)} onPointerLeave={() => setHighlight(undefined)}
            onFocus={() => setHighlight(m.id)} onBlur={() => setHighlight(undefined)} onClick={() => { setPicked(m.id); jump(m); }}>
            {m.kind === 'user' ? <Icon name="arrowUp" size={14} /> : <BotAvatar name={who(m)} avatar={b?.avatar} size={19} />}
            <span><b>{label}</b>{!compact && subtitle && <small>{subtitle}</small>}</span>
          </button>;
        })}
      </div>
    </div>
  </section>;
}
