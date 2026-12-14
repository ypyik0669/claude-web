import { useEffect, useRef, useState } from 'react';
import { useStore } from '@/store';
import { clsx, shortModel } from '@/util';
import { Icon } from '@/ui/icons';
import { ErrorBoundary } from '@/ui/ErrorBoundary';
import { ModelMenu } from './ModelMenu';
import { OWN_PROVIDER } from './menu';
import { SUBAGENT_DEFAULT, crossPick, crossValue, subagentModelFor } from '../../../../server/src/models/subagent';
import { crossProviders, subagentLabel } from './subagent-label';
export { subagentLabel } from './subagent-label';
import type { RelaySetup } from './relay';
import { tr } from '@/i18n';

/**
 * 子代理: the model a conversation's subagents (and workflows) run on, next to the model chip — the main task on the
 * main model, the subagents on a cheaper one (user request 2026-10-14: a friend's subagents spent the budget on the
 * main model). Any model the split route can reach, whatever the conversation runs on (user, 2026-10-18); a pick is a
 * whole (provider, model), '' = the same as the main model. The bottom of the menu makes the pick the default for new
 * conversations (`subagentModel` in meta.json).
 */
export function SubagentChip(p: {
  providerId: string;
  value: string;
  onPick: (model: string) => void;
  builtin?: { value: string; displayName: string; description?: string }[];
  builtinTitle?: string;
  /** this machine's own login is a relay of the user's (config.auth's relaySetup): menu.ts `ownRelay` */
  ownRelay?: RelaySetup;
  /**
   * Nothing picked (or a pick the relay does not offer, already made '' by the caller: relay.ts effectiveSubagent) on a
   * relay that gives subagents a model of its own: that model's name — the chip and the 「跟主模型一样」 row say it
   */
  follow?: string;
  disabled?: boolean;
  /** bumped by the model menu's 「子代理用的模型」 row: open this menu */
  openSignal?: number;
}) {
  const [open, setOpen] = useState(false);
  // only a bump while mounted opens it: a chip mounted again (resumed from the phone, handed back) keeps it closed
  const seenSignal = useRef(p.openSignal);
  useEffect(() => {
    if (p.openSignal === seenSignal.current) return;
    seenSignal.current = p.openSignal;
    if (p.openSignal) setOpen(true);
  }, [p.openSignal]);
  const anchor = useRef<HTMLSpanElement>(null);
  const providers = useStore((s) => s.providers);
  const settings = useStore((s) => s.settings);
  const setSetting = useStore((s) => s.setSetting);
  const label = subagentLabel({ providers, providerId: p.providerId, model: p.value, builtin: p.builtin });
  const def = subagentModelFor({ settings, providerId: p.providerId });
  const also = crossProviders(providers, p.providerId);
  const cross = crossPick(p.value);
  // a relay that gives subagents a model of its own: 「跟主模型一样」 is really that model — the menu's row says so, and
  // the chip and its title name it while it holds
  const follow = p.follow ? tr('跟随中转的设置（{name}）', { name: p.follow }) : undefined;
  const title = tr("子代理用的模型：{label}{v}\n主任务用主模型，子代理（Task / 工作流）用这里选的，可以选个便宜的省额度", { label: p.value ? label : follow ?? tr('跟主模型一样'), v: def === p.value && p.value ? tr('（新对话默认）') : '' });
  return (
    <span ref={anchor} className={clsx('mm-anchor sub-anchor', !p.value && 'same', !p.value && !follow && 'follows-main')}>
      <button type="button" className={clsx('chip', open && 'active', p.value && 'on')} title={title} disabled={p.disabled} aria-label={tr('子代理：{label}', { label })} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="agent" size={13} />
        {/* nothing picked: just 「子代理」 (the row is full already); a pick: its name, 「子代理 · 」 when there is room */}
        <span className="mm-chip-label">{p.value ? <><span className="opt">{tr('子代理 ·')} </span>{label === p.value ? shortModel(label) : label}</> : p.follow ? <><span className="opt">{tr('子代理 ·')} </span>{shortModel(p.follow)}</> : tr('子代理')}</span>
        <span className="caret"><Icon name="chevronDown" size={10} /></span>
      </button>
      {open && (
        <ErrorBoundary area={tr('子代理菜单')} compact onReset={() => setOpen(false)}>
          <ModelMenu
            agent="claude"
            current={cross ? { providerId: cross.providerId, model: cross.model } : { providerId: p.providerId, model: p.value || null }}
            builtin={p.builtin}
            builtinTitle={p.builtinTitle}
            ownRelay={p.ownRelay}
            lockProvider={p.providerId}
            lockNote={also.length ? tr('子代理（Task、工作流）用哪个模型，任何供应商的都行：主任务还是用主模型') : tr('子代理（Task、工作流）用哪个模型：主任务还是用主模型')}
            anchor={anchor}
            onClose={() => setOpen(false)}
            onPick={(it) => p.onPick(crossValue(it.providerId || OWN_PROVIDER, it.model))}
            subagent={{
              same: !p.value,
              onSame: () => p.onPick(''),
              ...(follow ? { sameLabel: follow, sameTitle: tr('子代理用中转在 settings.json 里给子代理设的模型，和在终端里用 Claude Code 一样') } : {}),
              isDefault: def === p.value,
              onToggleDefault: () => void setSetting(SUBAGENT_DEFAULT, def === p.value ? '' : p.value),
              alsoProviders: also,
            }}
          />
        </ErrorBoundary>
      )}
    </span>
  );
}
