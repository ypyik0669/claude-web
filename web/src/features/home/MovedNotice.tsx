import { useId, useState } from 'react';
import { useStore } from '@/store';
import { Icon } from '@/ui/icons';
import { tr } from '@/i18n';
import { MOVED_NOTICE_KEY, movedLines, showMovedNotice } from './moved-notice';

/** Keep the old layout guide within reach, even when a small window has little room below the input. */
export function MovedNotice() {
  const metaLoaded = useStore((s) => s.metaLoaded);
  const seen = useStore((s) => s.settings[MOVED_NOTICE_KEY] === true);
  const onboarded = useStore((s) => s.settings.onboarded === true);
  const projects = useStore((s) => s.workspaces.length);
  const mobile = useStore((s) => s.mobile);
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!showMovedNotice({ metaLoaded, seen, onboarded, projects })) return null;
  return (
    <section className="moved-notice" aria-label={tr('东西搬到哪了')} data-id="moved-notice">
      <div className="mn-head">
        <button className="mn-toggle" type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          <Icon name="sparkle" size={14} />{tr('东西搬到哪了')}<Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} />
        </button>
        <button type="button" className="icon-btn" data-act="dismiss" aria-label={tr('不再显示入口说明')} title={tr('不再显示入口说明')}
          onClick={(e) => {
            e.currentTarget.closest('.home-col')?.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus({ preventScroll: true });
            void useStore.getState().setSetting(MOVED_NOTICE_KEY, true);
          }}><Icon name="close" size={13} /></button>
      </div>
      <div id={id} hidden={!open}>
        <dl className="mn-list">
          {movedLines(mobile).map((l) => (
            <div key={l.id} className="mn-row" data-id={l.id}>
              <dt>{l.from}</dt>
              <dd>{l.to}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
