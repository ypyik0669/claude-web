import { useRef, useState } from 'react';
import type { PermissionMode } from '@shared';
import { clsx } from '@/util';
import { Icon } from '@/ui/icons';
import { ErrorBoundary } from '@/ui/ErrorBoundary';
import { PERMISSION_MODES, PERMISSION_MODE_ORDER } from '@/ui/terms';
import { useStore } from '@/store';
import { Popover } from './Popover';
import { tr } from '@/i18n';

/**
 * The permission chip (spec §5.4): what Claude may do without asking, told as consequences. All six modes stay;
 * 「完全放开」 in the danger colour. `compact` = icon only (narrow composer, phone).
 */
export function PermissionChip({ mode, onPick, compact, disabled, available }: { mode: PermissionMode; available?: readonly PermissionMode[]; onPick: (m: PermissionMode) => void; compact?: boolean; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const term = (m: PermissionMode) => {
    const t = PERMISSION_MODES[m] ?? PERMISSION_MODES.default;
    if (!available) return t;
    const desc = m === 'default' ? tr('按照 Antigravity 的权限设置询问')
      : m === 'auto' ? tr('由 Antigravity 判断哪些操作需要你确认')
      : m === 'plan' ? tr('先由 Antigravity 制订计划') : tr('自动应用工作区内的文件修改');
    return { ...t, desc };
  };
  const cur = term(mode);
  const close = (refocus: boolean) => { setOpen(false); if (refocus) chip.current?.focus(); };
  return (
    <>
      <button ref={chip} type="button" className={clsx('cchip perm-chip', open && 'open', cur.danger && 'danger', compact && 'compact')} disabled={disabled} onClick={() => setOpen((o) => !o)}
        title={tr('权限：{label} — {desc}', { label: cur.label, desc: cur.desc })} aria-label={tr('权限：{label}', { label: cur.label })} aria-haspopup="menu" aria-expanded={open}>
        <Icon name={cur.danger ? 'alert' : 'approval'} size={15} />
        <span className="cc-l opt">{cur.label}</span>
        <span className="caret opt"><Icon name="chevronDown" size={10} /></span>
      </button>
      {open && (
        <ErrorBoundary area={tr('权限菜单')} compact onReset={() => setOpen(false)}>
          <Popover anchor={chip} onClose={close} prefer="up" align="right" className="perm-menu" label={tr('权限')}>
            {PERMISSION_MODE_ORDER.filter((m) => !available || available.includes(m)).map((m) => {
              const t = term(m);
              return (
                <button key={m} type="button" data-mi data-mode={m} role="menuitemradio" aria-checked={m === mode} className={clsx('cm-it', t.danger && 'danger', m === mode && 'on')}
                  onClick={() => { close(true); if (m !== mode) onPick(m); }}>
                  <span className="cm-ck">{m === mode ? <Icon name="check" size={13} /> : t.danger ? <Icon name="alert" size={13} /> : null}</span>
                  <span className="cm-tx">
                    <span className="cm-l">{t.label}{t.recommended && <span className="cm-rec">{tr('推荐')}</span>}</span>
                    <span className="cm-d">{t.desc}</span>
                  </span>
                </button>
              );
            })}
            {!available && <><div className="menu-sep" />
            <button type="button" data-mi className="cm-it cm-foot" onClick={() => { close(false); useStore.getState().openSettings({ section: 'session', reveal: 'ui.defaultMode' }); }}>
              <span className="cm-ck"><Icon name="settings" size={13} /></span>
              <span className="cm-tx"><span className="cm-l">{tr('设为新对话的默认…')}</span></span>
            </button></>}
          </Popover>
        </ErrorBoundary>
      )}
    </>
  );
}
