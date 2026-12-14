import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotRoom, BotRoomMessage } from '@shared';
import { setRoomGraph, useBots } from './state';

/** Keep the reading position through live replies, pagination, a mobile keyboard and the path panel.
 * A focused link, a keyboard-selected message or an open action owns the position until the reader moves. */
export function useRoomReading(room: BotRoom, visible: boolean, inline: boolean) {
  const [limit, setLimit] = useState(50);
  const scroll = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const prevHeight = useRef(0);
  const last = room.messages.at(-1);
  const byId = useMemo(() => new Map(room.messages.map((m) => [m.id, m])), [room.messages]);
  const [target, setTarget] = useState<string>();
  const [from, setFrom] = useState<string>();
  const [away, setAway] = useState(false);
  const origin = from && byId.get(from);

  const sync = useCallback((manual = false) => {
    const el = scroll.current;
    if (!el?.clientHeight) return;
    if (!manual) {
      const open = el.querySelector<HTMLElement>('.team-row-actions [aria-expanded="true"]');
      const focus = document.activeElement;
      const reading = open ?? (focus instanceof HTMLElement && el.contains(focus) &&
        focus.matches('[data-msg], button:focus-visible') ? focus : null);
      if (reading) {
        const box = reading.getBoundingClientRect(), area = el.getBoundingClientRect();
        if (box.bottom <= area.top || box.top >= area.bottom) reading.scrollIntoView({ block: 'nearest' });
      } else if (following.current) el.scrollTop = el.scrollHeight;
    }
    const near = el.scrollHeight - el.clientHeight - el.scrollTop < 72;
    following.current = near;
    setAway(!near);
  }, []);

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || !log.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => sync());
    observer.observe(el);
    observer.observe(log.current);
    return () => observer.disconnect();
  }, [sync]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || !visible) return;
    if (prevHeight.current) { el.scrollTop += el.scrollHeight - prevHeight.current; prevHeight.current = 0; sync(true); }
    else if (!target) sync();
  }, [last?.id, room.active?.round, inline, limit, visible, sync, target]);
  useLayoutEffect(() => {
    if (!target) return;
    const area = scroll.current;
    const el = area?.querySelector<HTMLElement>(`[data-msg="${CSS.escape(target)}"]`);
    if (el && area) {
      el.scrollIntoView({ block: el.offsetHeight + 56 > area.clientHeight ? 'start' : 'center' });
      el.tabIndex = -1;
      el.focus({ preventScroll: true });
      sync(true);
    }
    setTarget(undefined);
  }, [target, sync]);
  const jump = useCallback((m: BotRoomMessage, source?: BotRoomMessage) => {
    const index = room.messages.findIndex((line) => line.id === m.id);
    if (index === -1) return;
    following.current = false;
    setFrom(source?.id);
    setLimit((n) => Math.max(n, room.messages.length - index + 5));
    setTarget(m.id);
    if (useBots.getState().roomGraphs[room.id]) {
      const past = m.round === room.messages.at(-1)?.round ? undefined : m.round;
      if (useBots.getState().roomGraphs[room.id]?.round !== past) setRoomGraph(room.id, true, past);
    }
  }, [room.id, room.messages]);
  const anchor = useBots((s) => s.roomAnchor);
  useLayoutEffect(() => {
    if (!visible || anchor?.id !== room.id) return;
    const origin = byId.get(anchor.messageId);
    if (origin) jump(origin);
    useBots.setState({ roomAnchor: undefined });
  }, [visible, anchor, room.id, byId, jump]);
  const latest = () => {
    following.current = true;
    setFrom(undefined);
    setAway(false);
    if (useBots.getState().roomGraphs[room.id]?.round) setRoomGraph(room.id, true);
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  const back = () => {
    if (origin) jump(origin);
    else {
      latest();
      scroll.current?.focus({ preventScroll: true });
    }
  };
  const earlier = () => {
    prevHeight.current = scroll.current?.scrollHeight ?? 0;
    setLimit((n) => n + 50);
  };
  return { scroll, log, byId, limit, last, away, origin, back, earlier, onScroll: () => sync(true), jump, latest };
}
