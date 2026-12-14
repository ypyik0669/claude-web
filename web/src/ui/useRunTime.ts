import { useEffect, useState, type RefObject } from 'react';

// All visible elapsed times share one clock. There is no interval with an idle
// rail, a hidden tab, or the last live card scrolled out of view.
type Listener = (time:number) => void;
const listeners = new Set<Listener>();
let timer:number | undefined;

function tick() {
  const now = Date.now();
  for (const update of listeners) update(now);
}

function sync() {
  if (document.hidden || !listeners.size) {
    window.clearInterval(timer);
    timer = undefined;
  } else if (timer === undefined) {
    tick();
    timer = window.setInterval(tick, 1000);
  }
}

export function watchSeconds(update: Listener) {
  listeners.add(update);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', sync);
    sync();
  } else if (!document.hidden) update(Date.now());
  return () => {
    if (!listeners.delete(update) || listeners.size) return;
    document.removeEventListener('visibilitychange', sync);
    sync();
  };
}

export function useRunTime(container: RefObject<HTMLElement | null>, running:boolean) {
  const [time, update] = useState(Date.now);
  useEffect(() => {
    const el = container.current;
    if (!running || !el) return;
    let stop: (() => void) | undefined;
    const io = new IntersectionObserver(entries => {
      if (entries[entries.length - 1].isIntersecting) stop ??= watchSeconds(update);
      else { stop?.(); stop = undefined; }
    });
    io.observe(el);
    return () => { io.disconnect(); stop?.(); };
  }, [container, running]);
  return time;
}
