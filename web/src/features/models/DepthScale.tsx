import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { EffortLevel } from '@shared';
import { tr } from '@/i18n';
import { EFFORT_LABEL, EFFORT_DESC, ULTRACODE, TERMS } from '@/ui/terms';
import { Icon } from '@/ui/icons';
import { EFFORT_MENU_ID } from '@/features/composer/ids';
import { imeComposing } from '@/ui/ime';
import { splitChipLabel } from './presentation';
import './depth.css';

export interface Ladder {
  levels: EffortLevel[];
  persistence?: 'codex' | 'local' | 'hosted';
  value?: EffortLevel | null;
  defaultLevel?: EffortLevel;
  restoreLevel?: EffortLevel;
  disabled?: boolean;
  onChange: (level: EffortLevel) => void;
}
type Swarm = { on: boolean; onChange: (on: boolean) => void; disabled?: boolean };
const heat = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4, ultra: 5, persistent: 6 };

export function DepthMark({ level, swarm }: { level?: EffortLevel; swarm: boolean }) {
  if (swarm) return <SwarmMark />;
  if (level === 'persistent') return <InfinityMark />;
  return <span aria-hidden className="heat-mark" data-heat={level ? heat[level] : undefined}>
    {[1, 2, 3, 4].map(i => <i key={i} data-hot={level && i <= [1,2,3,3,4,4][heat[level]] || undefined} />)}
  </span>;
}
function SwarmMark() {
  return <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
    <circle cx="12" cy="5" r="2.6"/><circle cx="5" cy="18.5" r="2.6"/><circle cx="19" cy="18.5" r="2.6"/>
    <path d="M12 7.7V12M5 15.8V14q0-2 2-2h10q2 0 2 2v1.8"/>
  </svg>;
}
function InfinityMark() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden>
    <path d="M12 12C10.4 9.8 8.8 6.6 6.1 6.6A5.1 5.4 0 0 0 6.1 17.4C11.1 17.4 12.9 6.6 17.9 6.6A5.1 5.4 0 0 1 17.9 17.4C15.2 17.4 13.6 14.2 12 12Z" />
  </svg>;
}

// The range is a gesture, not a stream of model changes. Preview the nearest notch until
// release, and never carry a pending gesture across a provider change or a cancelled touch.
export function DepthScale({ ladder, swarm, model, small, phone, onPick }: {
  ladder?: Ladder; swarm?: Swarm; model?: string; small?: boolean; phone?: boolean;
  onPick?: () => void;
}) {
  const levels = (ladder?.levels ?? []).filter((l): l is EffortLevel => l !== 'persistent');
  const supportsPersistent = levels.length > 0 && ladder?.levels.includes('persistent');
  const selected = ladder?.value ?? (ladder?.defaultLevel === 'persistent' ? undefined : ladder?.defaultLevel);
  const chosen = levels.findIndex(l => l === selected);
  const [position, preview] = useState<number>();
  const at = position == null ? undefined : Math.round(position * (levels.length - 1));
  const dragging = useRef<number | undefined>(undefined);
  const hint = useId();
  const modelName = model ? splitChipLabel(model, true).title : undefined;
  const thumb = useRef<HTMLElement>(null);
  const scale = useRef<HTMLInputElement>(null);
  const reset = levels.findIndex(l => l === ladder?.defaultLevel);
  const multi = !!swarm?.on && at === undefined;
  const persistent = !!supportsPersistent && selected === 'persistent' && !multi && at === undefined;
  const index = Math.min(levels.length - 1, at ?? (multi || persistent ? levels.length - 1 : Math.max(0, chosen)));
  const current = levels[index];
  const lit = chosen >= 0 || at !== undefined || multi || persistent;
  const level = current && lit ? EFFORT_LABEL[current] : tr('默认');
  const value = multi ? ULTRACODE.label : persistent ? EFFORT_LABEL.persistent : level;
  const fraction = position ?? (levels.length < 2 ? .5 : index / (levels.length - 1));
  const full = multi || (!persistent && lit && levels.length > 1 && index === levels.length - 1);
  const disabled = ladder?.disabled;
  // Track the pointer continuously between notches. With the native input alone, the
  // thumb sticks at each stop even during a slow drag. The value stays discrete.
  const seek = (e: PointerEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const diameter = el.offsetWidth ? (thumb.current?.offsetWidth ?? 0) * r.width / el.offsetWidth : 0;
    const next = Math.min(1, Math.max(0, (e.clientX - r.left - diameter / 2) / Math.max(1, r.width - diameter)));
    preview(next);
    return Math.round(next * (levels.length - 1));
  };
  const abort = () => { dragging.current = undefined; preview(undefined); };
  useEffect(abort, [model, levels.join(','), disabled, swarm?.on, chosen]);
  useEffect(() => {
    if (at === undefined) return;
    const cancel = () => {
      const pointer = dragging.current;
      if (pointer != null && scale.current?.hasPointerCapture(pointer)) scale.current.releasePointerCapture(pointer);
      abort();
    };
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [at !== undefined]);
  const apply = (i: number, close = false) => {
    abort();
    if (disabled || !levels[i]) return;
    if (close) onPick?.();
    if (swarm?.on || i !== chosen) ladder?.onChange(levels[i]);
  };
  const toggle = () => {
    if (!swarm || swarm.disabled) return;
    abort();
    swarm.onChange(!swarm.on);
  };
  const togglePersistent = () => {
    if (disabled) return;
    abort();
    const last = ladder?.restoreLevel;
    const fixed = last && levels.includes(last) ? last : levels[Math.max(0, reset)];
    if (!persistent || fixed) ladder?.onChange(persistent ? fixed : 'persistent');
  };
  const source = ladder?.persistence === 'local' ? tr('本机') : ladder?.persistence === 'hosted' ? tr('Responses') : tr('Codex');
  const persistentHint = ladder?.persistence === 'local' ? tr('本机按进度最多追加 3 次检查。可随时停止。') : EFFORT_DESC.persistent;
  const inline = levels.length > 1;
  return <div className="depth-scale" data-drag={at !== undefined || undefined} data-swarm={multi || undefined}
    data-persistent={persistent || undefined} data-inline={swarm && inline || undefined}
    data-heat={multi ? 'swarm' : persistent ? 'persistent' : current && lit ? heat[current] : undefined}
    data-mini={small || undefined} data-max={full || undefined} data-off={disabled || undefined}
    style={{ '--fraction': fraction, '--steps': levels.length } as CSSProperties}>
    {!small && <div className="depth-readout">
      <DepthMark level={persistent ? 'persistent' : lit ? current : undefined} swarm={multi} />
      <div className="depth-caption">
        <div className="depth-label">
          <strong key={value}>{value}</strong>
          {current && !multi && !persistent && reset === index && <span>{tr('默认')}</span>}
        </div>
        <small title={model}>{modelName || TERMS.effort}</small>
      </div>
      {reset >= 0 && <button className="depth-reset" data-mi type="button" disabled={disabled || (!swarm?.on && reset === chosen)}
        title={tr('重置 {control}', { control: TERMS.effort })} aria-label={tr('重置 {control}', { control: TERMS.effort })} onClick={() => { apply(reset); scale.current?.focus(); }}><Icon name="refresh" size={15} /></button>}
    </div>}
    <div className="depth-rail">
    {levels.length > 0 && <div className="depth-steps" role="group" aria-label={TERMS.effort} data-id={small ? undefined : EFFORT_MENU_ID.effort}>
      {levels.length > 1 && <div className="depth-line">
        <div className="depth-track">
          <div aria-hidden className="depth-dots"><i /></div>
          {!small && full && !multi && <div aria-hidden className="depth-sparks">
            {Array.from({ length: 42 }, (_, i) => <i key={i} style={{
              left: (4 + (i * 37) % 91) + '%', '--rise': ((i % 2 ? 1 : -1) * (12 + (i * 17) % 23)) + 'px',
              '--shift': (i * 19 % 23) - 12 + 'px', '--delay': (i * 41) % 440 + 'ms',
            } as CSSProperties} />)}
          </div>}
          <i ref={thumb} aria-hidden className="depth-thumb" />
          <input ref={scale} type="range" data-mi={small ? undefined : true} min={0} max={levels.length - 1} step={1} value={index}
            disabled={disabled} aria-label={TERMS.effort} aria-valuetext={value} aria-describedby={small ? undefined : hint}
            title={tr('拖动调整 {control}，双击恢复默认值', { control: TERMS.effort })}
            onPointerDown={e => {
              if (!e.isPrimary || e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.focus({ preventScroll: true });
              dragging.current = e.pointerId;
              e.currentTarget.setPointerCapture(e.pointerId);
              seek(e);
            }}
            onPointerMove={e => { if (dragging.current === e.pointerId) seek(e); }}
            onChange={e => { if (dragging.current == null) apply(e.currentTarget.valueAsNumber); }}
            onPointerUp={e => { if (dragging.current === e.pointerId) apply(seek(e)); }}
            onPointerCancel={abort} onLostPointerCapture={abort} onBlur={abort}
            onDoubleClick={() => { if (reset >= 0) apply(reset); }}
            onKeyDown={e => {
              if (imeComposing(e.nativeEvent) || e.key === 'Tab' || e.key === 'Escape' || e.key === 'ArrowUp' || e.key === 'ArrowDown') return;
              e.stopPropagation();
              // The range already sits at its right edge in Persistent, so End
              // would not normally dispatch a change back to the last fixed level.
              if (persistent && (e.key === 'End' || e.key === 'ArrowRight')) { e.preventDefault(); apply(levels.length - 1); return; }
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (multi) onPick?.(); else apply(index, true); }
            }} />
        </div>
      </div>}
      <div className="depth-labels" role={small ? undefined : 'radiogroup'} aria-label={TERMS.effort}>
        {levels.map((l, i) => {
          const active = !swarm?.on && chosen === i;
          return <button type="button" key={l} title={EFFORT_DESC[l]} data-mi={small ? undefined : true} data-level={small ? undefined : l}
            role={small ? undefined : 'radio'} aria-checked={small ? undefined : active} aria-pressed={small ? active : undefined}
            data-current={lit && !multi && !persistent && index === i || undefined} disabled={disabled} onClick={() => apply(i, true)}>
            <span className="cm-l">{EFFORT_LABEL[l]}</span>
          </button>;
        })}
      </div>
    </div>}
    {swarm && <button type="button" data-mi data-id={EFFORT_MENU_ID.ultracode} role="switch" aria-checked={swarm.on}
      aria-label={ULTRACODE.label} aria-describedby={small ? undefined : hint}
      className={phone ? 'depth-swarm mm-ultra-row' : 'depth-swarm'} disabled={swarm.disabled}
      title={tr('主代理分工，子代理并行执行后汇总')} onClick={toggle}>
      <span className="depth-infinity"><SwarmMark /></span>
      <span>{inline ? tr('Swarm') : ULTRACODE.label}</span>
    </button>}
    </div>
    {supportsPersistent && <button type="button" data-mi data-level="persistent" className="depth-persistent"
      role="switch" aria-label={EFFORT_LABEL.persistent} aria-checked={persistent} title={persistentHint}
      aria-describedby={persistent && !small ? hint : undefined} disabled={disabled} onClick={togglePersistent}>
      <span className="depth-orbit"><InfinityMark /></span>
      <span>{EFFORT_LABEL.persistent}</span>
      <small>{source}</small>
      <i className="depth-switch" aria-hidden />
    </button>}
    {!small && <div className="depth-hint" id={hint}>
      {persistent ? persistentHint : multi || !current ? tr('按任务拆分并行处理，可能消耗更多额度。') : lit ? EFFORT_DESC[current] : tr('由模型选择 {control}', { control: TERMS.effort })}
    </div>}
  </div>;
}
