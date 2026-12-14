import { useEffect, useRef, useState } from 'react';
import { clsx } from '@/util';
import { resumeDraft } from '@/features/composer/return-focus';
import { ErrorBoundary } from '@/ui/ErrorBoundary';
import { EFFORT_DESC, EFFORT_LABEL, TERMS, ULTRACODE } from '@/ui/terms';
import { Popover } from '@/features/composer/Popover';
import { DepthScale, DepthMark, type Ladder } from './DepthScale';
import { EFFORT_PROMPT_TITLE } from './intelligence';
import { tr } from '@/i18n';

export interface EffortChipProps {
  /** the levels the current model takes; none → no ladder (Gemini) */
  intelligence?: Ladder & { mode?: 'native' | 'prompt' };
  /** 深度编排 — only where the agent has it */
  ultracode?: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean };
  compact?: boolean;
  modelLabel?: string;
  disabled?: boolean;
  /** bumped by the model menu's 强度 › row: open this chip's menu */
  openSignal?: number;
}

/** The dial stays open while scrubbing. The inline ∞ switch stays put, label picks return to the draft. */
export function EffortChip({ intelligence, ultracode, compact, disabled, openSignal, modelLabel }: EffortChipProps) {
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const seen = useRef(openSignal);
  useEffect(() => {
    if (openSignal === seen.current) return;
    seen.current = openSignal;
    if (openSignal) setOpen(true);
  }, [openSignal]);
  const levels = intelligence?.levels ?? [];
  if (!levels.length && !ultracode) return null;
  const ultra = !!ultracode?.on;
  const cur = intelligence?.value ?? intelligence?.defaultLevel;
  const label = ultra ? ULTRACODE.label : cur ? EFFORT_LABEL[cur] : TERMS.effort;
  const close = (refocus: boolean) => { setOpen(false); if (refocus) chip.current?.focus(); };
  const done = () => { close(false); resumeDraft(chip.current); };
  return (
    <>
      <button ref={chip} type="button" className={clsx('cchip depth-chip', open && 'open', ultra && 'ultra', cur === 'persistent' && !ultra && 'is-persistent', compact && 'compact')} disabled={disabled} onClick={() => setOpen((o) => !o)}
        title={ultra ? ULTRACODE.title : `${TERMS.effort}：${label}${cur ? ` — ${EFFORT_DESC[cur]}` : ''}`} aria-label={`${TERMS.effort}：${label}`} aria-haspopup="dialog" aria-expanded={open}>
        <DepthMark level={cur} swarm={ultra} />
        <span className="cc-l opt">{label}</span>
      </button>
      {open && (
        <ErrorBoundary area={TERMS.effort} compact onReset={() => setOpen(false)}>
          <Popover anchor={chip} onClose={close} prefer="up" align="right" className="depth-menu" label={TERMS.effort} role="dialog">
            <DepthScale model={modelLabel} ladder={intelligence && { ...intelligence, disabled: disabled || intelligence.disabled }}
              swarm={ultracode && { ...ultracode, disabled: disabled || ultracode.disabled }} onPick={done} />
            {/* a model without the parameter: the level goes out as a reminder in the prompt — said once, here */}
            {intelligence?.mode === 'prompt' && levels.length > 0 && <div className="menu-note depth-note">{EFFORT_PROMPT_TITLE}</div>}
          </Popover>
        </ErrorBoundary>
      )}
    </>
  );
}
