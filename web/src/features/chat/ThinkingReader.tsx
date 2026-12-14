import { useLayoutEffect, useRef, useState } from 'react';
import { tr } from '@/i18n';
import { Icon } from '@/ui/icons';
import type { CodeRunContext } from './CodeBlock';
import { Markdown } from './Markdown';

type Section = { title:string; top:number; node:HTMLElement };
type Marker = { title:string; index:number; total:number };

/** Only mounted inside an open, non-redacted Fold. Use the rendered summary's
 * own headings so a fenced code sample or bold words in prose can't create steps.
 * Keep scroll local to this reader, independent of the chat's live follow mode. */
export function ThinkingReader({ text, streaming, run }: { text:string; streaming:boolean; run?:CodeRunContext }) {
  const body = useRef<HTMLDivElement>(null);
  const sections = useRef<Section[]>([]);
  const chosen = useRef<{ top:number; index:number } | null>(null);
  const active = useRef<HTMLElement | null>(null);
  const atEnd = useRef(true);
  const [paused, pause] = useState(false);
  const [marker, mark] = useState<Marker | null>(null);

  const locate = () => {
    const el = body.current;
    const list = sections.current;
    if (!el || !list.length) {
      active.current?.removeAttribute('data-reading');
      active.current = null;
      mark(null);
      return;
    }
    const top = el.scrollTop;
    const picked = chosen.current;
    let index = 0;
    if (picked && Math.abs(top - picked.top) < 1 && picked.index < list.length) {
      // The last two short sections may share a scroll position.
      index = picked.index;
    } else {
      chosen.current = null;
      if (el.scrollHeight - top - el.clientHeight <= 2) index = list.length - 1;
      else while (index + 1 < list.length && list[index + 1].top <= top + 16) index++;
    }
    const { title, node } = list[index];
    if (active.current !== node) {
      active.current?.removeAttribute('data-reading');
      active.current = node;
      node.setAttribute('data-reading', '');
    }
    mark(old => old && old.index === index && old.total === list.length && old.title === title
      ? old : { title, index, total:list.length });
  };

  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => {
      if (!el.clientHeight) return;
      const list: Section[] = [];
      if (el.scrollHeight > el.clientHeight + 2) {
        for (const strong of el.querySelectorAll<HTMLElement>(':scope > .md > p > strong:only-child')) {
          const p = strong.parentElement!;
          const title = strong.textContent?.trim();
          if (title && title.length <= 120 && p.textContent?.trim() === title) list.push({ title, top:p.offsetTop, node:p });
        }
      }
      sections.current = list.length > 1 ? list : [];
      locate();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [streaming]);

  useLayoutEffect(() => {
    const el = body.current;
    if (el && streaming && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [text, streaming]);
  const scroll = () => {
    const el = body.current;
    if (!el) return;
    if (streaming) {
      const following = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      if (following !== atEnd.current) { atEnd.current = following; pause(!following); }
    }
    if (sections.current.length) locate();
  };
  const jump = (index:number) => {
    const el = body.current;
    const section = sections.current[index];
    if (!el || !section) return;
    el.scrollTop = index ? section.top : 0;
    chosen.current = { index, top:el.scrollTop };
    scroll();
  };
  const resume = () => {
    atEnd.current = true;
    chosen.current = null;
    pause(false);
    if (body.current) body.current.scrollTop = body.current.scrollHeight;
  };

  return <div className="th-page">
    {marker && <div className="th-jump" role="group" aria-label={tr('思考摘要分节')}
      onKeyDown={e => {
        if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        e.stopPropagation();
        jump(marker.index + (e.key === 'ArrowLeft' ? -1 : 1));
      }}>
      <span>{marker.index + 1} / {marker.total}</span>
      <b title={marker.title}>{marker.title}</b>
      <button type="button" aria-label={tr('上一节')} title={tr('上一节')} aria-disabled={marker.index === 0}
        onClick={() => jump(marker.index - 1)}><Icon name="chevronLeft" size={15}/></button>
      <button type="button" aria-label={tr('下一节')} title={tr('下一节')} aria-disabled={marker.index === marker.total - 1}
        onClick={() => jump(marker.index + 1)}><Icon name="chevronRight" size={15}/></button>
    </div>}
    <div className="thinking-body" ref={body} onScroll={scroll} tabIndex={0} role="region" aria-label={tr('思考过程')}>
      <Markdown text={text} streaming={streaming} run={run} />
    </div>
    {streaming && paused && <button type="button" className="th-resume" onClick={resume}>
      <Icon name="arrowDown" size={12}/>{tr('跟随最新内容')}
    </button>}
  </div>;
}
