import { useMemo, useRef, useState } from 'react';
import { tr } from '@/i18n';
import type { Item } from '@/model/conversation';
import { Icon } from '@/ui/icons';
import { imeComposing } from '@/ui/ime';
import { Popover } from '@/features/composer/Popover';
import { hasQuestionIndex, indexQuestions, questionQuery } from './question-index';

const PAGE = 60;

function matchText(text: string, query: string) {
  if (!query) return text;
  const start = text.toLowerCase().indexOf(query);
  if (start < 0) return text;
  const end = start + query.length;
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>;
}

export function QuestionIndex({ items, settled, hasOlder, older, loadOlder, jump }: {
  items: Item[]; settled: number; hasOlder: boolean; older: { busy: boolean; error?: string };
  loadOlder: () => void; jump: (id: string) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const visible = useMemo(() => hasOlder || hasQuestionIndex(items), [items, settled, hasOlder]);
  const result = useMemo(() => open ? indexQuestions(items, query) : null, [items, settled, open, query]);
  if (!visible) return null;
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) anchor.current?.focus({ preventScroll: true });
  };
  const choose = (id: string) => {
    close(false);
    jump(id);
  };
  const title = tr('提问导航');
  const needle = questionQuery(query);
  return <>
    <button type="button" ref={anchor} className={open ? 'icon-btn active' : 'icon-btn'} title={title} aria-label={title} aria-haspopup="dialog" aria-expanded={open} onClick={() => {
      setQuery('');
      setLimit(PAGE);
      setOpen(!open);
    }}><Icon name="questions" size={16} /></button>
    {result && (
      <Popover anchor={anchor} onClose={close} prefer="down" align="right" className="question-index" role="dialog" label={title}>
        <div className="cm-search">
          <Icon name="search" size={15} />
          <input type="search" data-mi className="field" value={query} placeholder={tr('搜索我的提问')} aria-label={tr('搜索我的提问')}
            onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || imeComposing(e.nativeEvent) || !result.rows.length) return;
              e.preventDefault();
              e.stopPropagation();
              choose(result.rows[0]!.id);
            }} />
          <span className="qi-count" role="status" aria-label={tr('已加载的提问')}>{query.trim() && `${result.rows.length} / `}{result.total}</span>
        </div>
        <div className="qi-results" ref={list} key={query}>
          {result.rows.slice(0, limit).map(({ id, n, preview }) => (
            <button type="button" className="cm-it qi-row" key={id} data-mi onClick={() => choose(id)} title={preview}>
              <span className="qi-no">{n}</span><span className="qi-text">{matchText(preview, needle)}</span>
            </button>
          ))}
          {!result.rows.length && <div className="qi-note">{tr('已加载的记录里没有匹配的提问')}</div>}
          {result.rows.length > limit ? (
            <button type="button" className="cm-it qi-more" data-mi onClick={() => {
              // Don't strand keyboard focus on the last button (or on the document if it disappears).
              const el = list.current;
              setLimit(limit + PAGE);
              requestAnimationFrame(() => {
                if (!el?.isConnected) return;
                const next = el.querySelectorAll<HTMLButtonElement>('.qi-row')[limit];
                next?.focus({ preventScroll: true });
                next?.scrollIntoView({ block: 'nearest' });
              });
            }}>{tr('显示更多提问')}</button>
          ) : hasOlder && (
            <>
              {older.error && <div className="qi-note" role="alert">{tr('加载更早的记录失败：{error}', { error: older.error })}</div>}
              <button type="button" className="cm-it qi-more" data-mi disabled={older.busy} onClick={loadOlder}>
                {older.busy ? <span className="spinner" /> : <Icon name="tasks" size={14} />}
                {older.error ? tr('重试') : tr('加载更早的记录')}
              </button>
            </>
          )}
        </div>
      </Popover>
    )}
  </>;
}
