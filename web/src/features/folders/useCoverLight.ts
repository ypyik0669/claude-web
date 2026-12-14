import { useEffect, type RefObject } from 'react';

/** Drive the two sizes of glass with the same local pointer coordinates.
 * Avoid React updates or an idle animation loop for each sidebar project. */
export function useCoverLight(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let raf = 0;
    let pointer: PointerEvent | null = null;
    const write = () => {
      raf = 0;
      const r = pointer && el.getBoundingClientRect();
      const unit = (v: number) => Math.min(1, Math.max(-1, v * 2 - 1)).toFixed(3);
      el.style.setProperty('--gf-px', pointer && r?.width ? unit((pointer.clientX - r.left) / r.width) : '0');
      el.style.setProperty('--gf-py', pointer && r?.height ? unit((pointer.clientY - r.top) / r.height) : '0');
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || reduced.matches || document.documentElement.dataset.reduceMotion === '1') return;
      pointer = event;
      if (!raf) raf = requestAnimationFrame(write);
    };
    const leave = () => {
      if (!pointer) return;
      pointer = null;
      if (!raf) raf = requestAnimationFrame(write);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('pointercancel', leave);
    return () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('pointercancel', leave);
      cancelAnimationFrame(raf);
    };
  }, [root]);
}
