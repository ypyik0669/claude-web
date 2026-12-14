import { useEffect, useRef, useSyncExternalStore, type PointerEvent } from 'react';
import { tr } from '@/i18n';
import { imeComposing } from './ime';

interface Props {
  panel: 'sidebar' | 'dock';
  width: number;
  min: number;
  max: number;
  reset: number;
  change: (width: number) => void;
  /** The grid may have clamped the stored width since the last window resize. */
  limit?: (viewport: number) => number;
}

const trackWidth = (notify: () => void) => {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
};
const staticWidth = () => () => {};

export function ColumnResize({ panel, width, min, max, reset, change, limit }: Props) {
  const drag = useRef<{ id: number; x: number; start: number; moved: boolean } | null>(null);
  const sidebar = panel === 'sidebar';
  const sign = sidebar ? 1 : -1;
  const ceiling = useSyncExternalStore(limit ? trackWidth : staticWidth, () => limit?.(window.innerWidth) ?? max);
  const current = Math.min(ceiling, width);
  const apply = (next: number) => {
    const value = Math.round(Math.max(min, Math.min(ceiling, next)));
    if (value !== current) change(value);
  };
  const finish = () => {
    if (!drag.current) return;
    drag.current = null;
    document.documentElement.removeAttribute('data-column-resize');
  };
  useEffect(() => {
    window.addEventListener('blur', finish);
    return () => { window.removeEventListener('blur', finish); finish(); };
  }, []);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || (!d.moved && e.clientX === d.x)) return;
    d.moved = true;
    apply(d.start + sign * (e.clientX - d.x));
  };
  return (
    <div className={sidebar ? 'resizer right' : 'resizer'} role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={sidebar ? tr('调整侧栏宽度') : tr('调整右侧面板宽度')}
      aria-valuemin={min} aria-valuemax={ceiling} aria-valuenow={current}
      title={tr('拖动或按左右键调整，双击或按回车复位')}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, start: current, moved: false };
        // Embedded browsers are separate renderer processes and can swallow the rest of a drag.
        document.documentElement.setAttribute('data-column-resize', '');
      }}
      onPointerMove={move}
      onPointerUp={(e) => { if (e.pointerId === drag.current?.id) { move(e); finish(); } }}
      onPointerCancel={finish} onLostPointerCapture={finish}
      onDoubleClick={() => change(reset)}
      onKeyDown={(e) => {
        if (imeComposing(e.nativeEvent) || e.altKey || e.ctrlKey || e.metaKey) return;
        const step = e.shiftKey ? 48 : 16;
        let next: number;
        switch (e.key) {
          case 'ArrowLeft': next = current - sign * step; break;
          case 'ArrowRight': next = current + sign * step; break;
          case 'Home': next = min; break;
          case 'End': next = ceiling; break;
          case 'Enter': next = reset; break;
          default: return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Enter') change(reset);
        else apply(next);
      }} />
  );
}
