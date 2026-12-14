// The wide, sidebar-sized version of the same glass folder. The outer header still owns folding,
// keyboard focus, touch menus and native project drag. Only the art and the paper move.
import { memo, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import type { SessionSummary } from '@shared';
import { joinPath } from '@/features/paths';
import { tr } from '@/i18n';
import { useStore } from '@/store';
import { Icon } from '@/ui/icons';
import type { Friend, Mood } from '@/features/composer/companions/stage';
import { paint, flank, headroom, sizeOf } from '@/features/composer/companions/sprites';
import { CoverArt } from './folder-art';
import { COVERS } from './covers';
import { requestCount, usePocketFiles } from './material-count';
import { fanPages } from './folder-utils';
import { useCoverLight } from './useCoverLight';
import './pocket.css';

const back = 'M0 42Q0 25 17 25H139C161 25 159 0 182 0H283Q300 0 300 17V133Q300 150 283 150H17Q0 150 0 133Z';
const front = 'M0 17Q0 0 17 0H101C122 0 124 20 142 20H283Q300 20 300 37V89Q300 106 283 106H17Q0 106 0 89Z';

export interface PocketProps {
  id: string;
  index: number;
  name: string;
  count: number;
  chats: SessionSummary[];
  priority?: string;
  open: boolean;
  showFiles: boolean;
  busy: boolean;
  waiting: boolean;
  current: boolean;
  over?: boolean;
  selectChat?: (id: string, mode: 'replace' | 'tab' | 'split') => void;
  selectFile?: (path: string) => void;
}

/** Both views and the small cover picker use the same asset. */
export function Texture({ index }: { index: number }) {
  return <CoverArt className="pocket-art" art={COVERS[index][0]} />;
}

function Rim({ path, h, id }: { path: string; h: number; id: string }) {
  return <svg className="pocket-rim" aria-hidden="true" viewBox={`0 0 300 ${h}`} preserveAspectRatio="none">
    <defs>
      <clipPath id={id} clipPathUnits="objectBoundingBox">
        <path d={path} transform={`scale(${1 / 300} ${1 / h})`}/>
      </clipPath>
    </defs>
    <path d={path} vectorEffect="non-scaling-stroke" />
  </svg>;
}

// Use the same pixel sheets as the composer. This is a portrait, without a game loop or timer.
const visitors: Record<typeof COVERS[number][0], Friend> = {
  aurora: 'chan', none: 'dragon', ember: 'cowboy', glacier: 'whale', dusk: 'cat', verdant: 'wizard',
};
function Visitor({ id, mood }: { id: Friend; mood: Mood }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { width, height } = sizeOf(id);
  useEffect(() => {
    if (!ref.current) return;
    const pose = mood === 'waiting' ? 'look' : mood === 'working' ? 'chat' : 'heart';
    paint(ref.current, { id, pose, start: 0, end: 1, face: -1, held: false, flying: false }, 0, mood, true);
  }, [mood, id]);
  return <canvas ref={ref} data-guest={id} className="pocket-visitor" aria-hidden
    width={width + 2 * flank} height={height + headroom} />;
}

// While closed, only the front page is a shortcut. When open, put the original
// interactive SessionRows over their paper instead of repeating titles below.
// Parents with branches stay in the list alongside their children.
export function usePocketFan(p: PocketProps | undefined, rows: SessionSummary[], kids: (s: SessionSummary) => number) {
  const materials = usePocketFiles(p?.id);
  if (!p) return [];
  const chats = p.open ? rows.slice(0, 3).filter(s => !kids(s)) : p.chats;
  const pages = fanPages(
    !p.selectChat ? [] : chats.map(s => ({ id: 's:' + s.sessionId, time: s.lastModified, name: s.title || tr('新对话') })),
    p.showFiles && p.selectFile && materials?.dir
      ? materials.latest.map(f => ({ id: 'f:' + f.name, time: f.mtime, name: f.name }))
      : [],
    p.priority && 's:' + p.priority,
  );
  // The rear sheet appears at the top. Preserve the sidebar sort among chats.
  if (!p.open) return pages;
  return [...pages.filter(p => p.id.startsWith('f:')), ...chats.flatMap(s => pages.filter(p => p.id === 's:' + s.sessionId)).reverse()];
}

export const Pocket = memo(function Pocket({ id, index, name, count, pages, open, busy, waiting, current, over, selectChat, selectFile }:
  PocketProps & { pages: ReturnType<typeof usePocketFan> }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const outer = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const connected = useStore(s => s.connected);
  const materials = usePocketFiles(id);
  const n = materials?.count;
  useCoverLight(outer);
  const [art, tone, place] = COVERS[index];
  const guest = visitors[art];
  const showGuest = useStore(s => {
    const hidden = s.settings['ui.companions.hidden'];
    return s.settings['ui.companions'] !== 'off' && s.settings['ui.companions'] !== 'solo' && !(Array.isArray(hidden) && hidden.includes(guest));
  });
  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    // Only metadata is deferred. The tiny shared cover must survive a drawer or tab getting hidden.
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: '180px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => near && connected ? requestCount(id) : undefined, [id, near, connected]);

  const meta = n == null ? tr('{n} 个对话', { n: count }) : tr('{n} 对话 · {m} 资料', { n: count, m: n });
  const line = over ? tr('添加到项目资料') : waiting ? tr('等你确认') : busy ? tr('运行中') : meta;
  return <div ref={outer} className="pocket-stack" data-open={open || undefined} data-pages={pages.length}>
    <div className="pocket" data-cover={art} data-tone={tone} data-place={place}
    data-current={current || undefined} data-working={busy || undefined} data-wait={waiting || undefined}
    data-over={over || undefined}>
    <div className="pocket-back" style={{ clipPath: `url(#pb${uid})` }}>
      <Texture index={index} />
    </div>
    <Rim path={back} h={150} id={'pb' + uid} />
    {pages.length > 0 && <div className="pocket-sheets">
      {pages.map((page, i) => {
        const file = page.id.startsWith('f:');
        const texture = i > 0 || tone === 'dark' ? (i === 2 ? 'verdant' : i === 1 ? 'dusk' : 'aurora') : null;
        const visible = open ? file : i === 0;
        const link = <><Icon name={file ? 'read' : 'chat'} size={12} /><span>{page.name}</span></>;
        const label = file ? tr('打开资料「{name}」', { name: page.name }) : tr('打开对话「{name}」', { name: page.name });
        return <div className="pocket-paper" key={page.id} data-page={i} data-art={texture || undefined} data-file={file || undefined}
          aria-hidden={!visible} style={{ '--tier': i } as CSSProperties}>
          {near && texture && <CoverArt className="pocket-print" art={texture} />}
          {open && !file ? null : visible && selectChat && selectFile
            ? <button type="button" className="paper-link" title={page.name} aria-label={label}
              onClick={e => {
                e.stopPropagation();
                if (file && materials) selectFile(joinPath(materials.dir, page.name));
                else if (!file) selectChat(page.id.slice(2), e.metaKey || e.ctrlKey ? 'split' : 'replace');
              }}>{link}</button>
            : <span className="paper-link">{link}</span>}
        </div>;
      })}
    </div>}
    {near && showGuest && <Visitor id={guest} mood={waiting ? 'waiting' : busy ? 'working' : 'idle'} />}
    <div className="pocket-lid">
      <div className="pocket-glass" style={{ clipPath: `url(#pf${uid})` }} />
      <Rim path={front} h={106} id={'pf' + uid} />
    </div>
    <div className="pocket-label">
      <span className="name" title={name}>{name}</span>
      <span className="pocket-meta" title={meta}>
        {(busy || waiting) && <i/>}{line}
      </span>
    </div>
    </div>
  </div>;
});
