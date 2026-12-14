// Geometry, lighting, layered paper and hinge adapted from the supplied Glass Folder Cards.
import * as React from 'react';
import { tr } from '@/i18n';
import { CoverArt, fanSlot, hashString, rng, type ArtPreset } from './folder-art';
import { COVERS } from './covers';
import { useCoverLight } from './useCoverLight';
import './glass.css';

const W = 340
const H = 272
const HEADROOM = 104 // room above the back panel for the files to rise into
const FRONT_TOP = 74
const FRONT_H = H - FRONT_TOP
const SHEET_W = 272
const SHEET_H = 184

const BACK_PATH =
  "M0 56A22 22 0 0 1 22 34L146 34C170 34 172 0 198 0L318 0A22 22 0 0 1 340 22L340 250A22 22 0 0 1 318 272L22 272A22 22 0 0 1 0 250Z"
const FRONT_PATH =
  "M0 22A22 22 0 0 1 22 0L118 0C144 0 146 32 172 32L318 32A22 22 0 0 1 340 54L340 " +
  (FRONT_H - 22) +
  "A22 22 0 0 1 318 " +
  FRONT_H +
  "L22 " +
  FRONT_H +
  "A22 22 0 0 1 0 " +
  (FRONT_H - 22) +
  "Z"

export const hasAddButton = (index: number) => COVERS[index % COVERS.length][2] === 'bottom-left';

export interface Sheet {
  id: string;
  name: string;
  meta: string;
  select: () => void;
}

export function GlassFolder({
  label, meta, index, open, onToggle, sheets, dropped, actionLabel, onAction, menuOpen, onDrop, busy,
}: {
  label: string; meta: string; index: number; open: boolean; onToggle: () => void;
  sheets: Sheet[]; dropped?: string; actionLabel: string; onAction: (anchor: HTMLButtonElement) => void;
  menuOpen: boolean; onDrop: (files: File[]) => void; busy: boolean;
}) {
  const uid = React.useId();
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [k, scale] = React.useState(0);
  const [entered, enter] = React.useState(false);
  const [over, hover] = React.useState(false);
  const [art, tone, labelPlacement] = COVERS[index % COVERS.length];
  const action = hasAddButton(index) ? 'add' : 'more';
  const visible = sheets.slice(0, 3).reverse();

  React.useLayoutEffect(() => {
    const el = rootRef.current!;
    const fit = () => scale(el.clientWidth / W);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    const timer = window.setTimeout(() => enter(true), 30 + Math.min(5, index) * 60);
    return () => { ro.disconnect(); clearTimeout(timer); };
  }, [index]);

  useCoverLight(rootRef);
  return (
    <div ref={rootRef} className="gf-root" data-tone={tone} data-open={open || over || undefined}
      data-archive={art === 'none' && visible.length > 0 || undefined} data-place={labelPlacement} data-entered={entered || undefined} data-over={over || undefined}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = busy ? 'none' : 'copy';
        if (!busy) hover(true);
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hover(false); }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        hover(false);
        if (!busy && e.dataTransfer.files.length) onDrop(Array.from(e.dataTransfer.files));
      }}>
      <div className="gf-stage" style={{
        transform: `translateY(${HEADROOM * k}px) scale(${k})`,
        '--gf-hit': Math.ceil(48 / (k || 1)) + 'px',
      } as React.CSSProperties}>
        <div className="gf-tilt">
          <div className="gf-shadow" aria-hidden="true" />
          <div className="gf-back" onClick={onToggle} style={{ clipPath: "path('" + BACK_PATH + "')" }} aria-hidden="true">
            <CoverArt className="gf-art" art={art} />
            <div className="gf-back-sheen" />
          </div>
          <svg className="gf-rim gf-back-rim" viewBox={`0 0 ${W} ${H}`} aria-hidden="true"><path d={BACK_PATH} /></svg>
          <div className={`gf-front${dropped ? ' gf-front--bump' : ''}`} style={{ clipPath: "path('" + FRONT_PATH + "')" }}>
            <div className="gf-tint" aria-hidden="true" />
            <div className="gf-spec" aria-hidden="true" />
            <svg className="gf-rim gf-front-rim" viewBox={`0 0 ${W} ${FRONT_H}`} aria-hidden="true">
              <defs>
                <linearGradient id={"gf-rim-" + uid} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#fff" stopOpacity="0.95" />
                  <stop offset="0.35" stopColor="#fff" stopOpacity="0.35" />
                  <stop offset="1" stopColor="#fff" stopOpacity="0.12" />
                </linearGradient>
              </defs>
              <path d={FRONT_PATH} stroke={"url(#gf-rim-" + uid + ")"} />
            </svg>
            <button type="button" className="gf-hit" onClick={onToggle} aria-expanded={open}
              title={label} aria-label={label + ' · ' + meta} />
            <div className="gf-label" aria-hidden="true">
              <span className="gf-title">{label}</span>
              <span className="gf-meta" key={meta}>{busy ? tr('正在上传…') : over ? tr('添加到项目资料') : meta}</span>
            </div>
          </div>
          <div className="gf-files" inert={!open}>
            {visible.map((file, v) => {
              const jitter = rng(hashString(file.id));
              const sheetArt: ArtPreset | null = tone === 'dark' && (v === 0 || v === visible.length - 1)
                ? (v ? 'aurora' : 'verdant')
                : v < visible.length - 1 ? (v ? 'ember' : 'dusk') : null;
              return (
                <button key={file.id} type="button" title={file.name} onClick={file.select}
                  className={'gf-sheet' + (sheetArt ? ' gf-sheet--art' : '') + (file.id === dropped ? ' gf-sheet--drop' : '')}
                  style={{
                    '--gf-slot': fanSlot(v, visible.length),
                    '--gf-depth': visible.length - 1 - v,
                    '--gf-jx': (jitter() - .5) * 8 + 'px',
                    '--gf-jr': (jitter() - .5) * 2.4 + 'deg',
                    zIndex: v + 1,
                  } as React.CSSProperties}>
                  {sheetArt
                    ? <CoverArt className="gf-sheet-art" art={sheetArt} />
                    : <span className="gf-lines" aria-hidden="true">{['86%', '92%', '64%', '88%', '42%'].map(width => <i key={width} style={{ width }} />)}</span>}
                  <span className="gf-sheet-head">
                    <span className="gf-sheet-name">{file.name}</span>
                    <span className="gf-sheet-meta">{file.meta}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <button type="button" className={'gf-key gf-key--' + action} aria-label={actionLabel} title={actionLabel}
            aria-haspopup={action === 'more' ? 'menu' : undefined} aria-expanded={action === 'more' ? menuOpen : undefined}
            disabled={busy && action === 'add'} onClick={(e) => onAction(e.currentTarget)}>
            {action === 'add' ? (
              <svg key={dropped} className="gf-glyph gf-glyph--plus" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 4.5v15M4.5 12h15" />
              </svg>
            ) : (
              <svg className="gf-glyph gf-glyph--more" viewBox="0 0 30 12" aria-hidden="true">
                <rect x="1" y="1.5" width="8" height="9" rx="3.4" />
                <rect x="11" y="1.5" width="8" height="9" rx="3.4" />
                <rect x="21" y="1.5" width="8" height="9" rx="3.4" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
