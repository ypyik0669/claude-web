import { memo, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { tr } from '@/i18n';
import { fmtSize } from '@/model/attachments';
import { useStore } from '@/store';
import { Icon } from '@/ui/icons';
import { RecordingViewer } from './RecordingViewer';
import { extractKeyframes } from './extract';
import { fmtDuration } from './keyframes';
import { framesState, restoreFrames, retryFrames, withFrames, withoutFrame, type ComposerRecording } from './pending';

export const RecordingAttachment = memo(function RecordingAttachment({ recording: r, update, inputRef }: {
  recording: ComposerRecording;
  update: Dispatch<SetStateAction<ComposerRecording[]>>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const [playing, play] = useState(false);
  const preview = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLSpanElement>(null);
  const state = framesState(r);
  const canUndo = !!r.priorFrames?.length;
  const { id, blob, ms } = r;
  const frames = useMemo(() => r.frames?.map((f) => `data:${f.mediaType};base64,${f.data}`) ?? [], [r.frames]);
  useEffect(() => {
    if (state !== 'pending') return;
    const job = new AbortController();
    void extractKeyframes(blob, ms, job.signal).then(({ frames: found, durationMs }) => {
      if (!job.signal.aborted) update((list) => withFrames(list, id, found.length ? found : null, durationMs));
    }, () => {
      if (!job.signal.aborted) update((list) => withFrames(list, id, null));
    });
    return () => job.abort();
  }, [state, id, blob, ms, update]);
  const focusPreview = () => preview.current?.focus({ preventScroll: true });
  const pictures = () => strip.current?.querySelectorAll<HTMLButtonElement>('.att-rec-zoom');
  const remove = (index: number) => {
    // Focus an image, never a different delete button in the same position.
    const thumbnail = pictures()?.[Math.min(index, frames.length - 2)];
    if (thumbnail) thumbnail.focus();
    else focusPreview();
    update((list) => withoutFrame(list, id, index));
  };
  const videoOnly = () => {
    focusPreview();
    update((list) => {
      const current = list.find((x) => x.id === id);
      return current?.frames?.length ? withoutFrame(list, id) : withFrames(list, id, []);
    });
  };
  return (
    <span className="att-rec-wrap">
      <span className="att-rec-head">
        <span className="att-chip att-rec" data-att="recording">
          <button ref={preview} type="button" className="att-rec-play" aria-haspopup="dialog" title={tr('预览录屏')} onClick={() => play(true)}>
            <Icon name="play" size={13} /> {tr('录屏 · {d}', { d: fmtDuration(ms) })} <span className="sz">{fmtSize(blob.size)}</span>
          </button>
          <button type="button" className="att-rec-remove" aria-label={tr('移除录屏')} title={tr('移除录屏')}
            onClick={() => { update((s) => s.filter((x) => x.id !== id)); inputRef.current?.focus({ preventScroll: true }); }}>
            <Icon name="close" size={12} />
          </button>
        </span>
        <span className="att-rec-note" role="status">
          {state === 'pending' ? <><span className="spinner" /> {tr('正在取关键帧…')}</>
            : state === 'failed' ? tr('没取到关键帧，仅附视频。')
              : frames.length ? tr('{n} 张关键帧', { n: frames.length }) : tr('仅附视频')}
        </span>
        {state === 'pending' || frames.length > 0
          ? <button type="button" className="att-rec-act att-rec-only" onClick={videoOnly}>{tr('只附视频')}</button>
          : !canUndo && <button type="button" className="att-rec-act" onClick={() => {
            focusPreview();
            update((list) => retryFrames(list, id));
          }}>{tr('提取关键帧')}</button>}
        {canUndo && <button type="button" className="att-rec-act att-rec-undo" onClick={() => {
          focusPreview();
          update((list) => restoreFrames(list, id));
        }}>{tr('撤销移除')}</button>}
      </span>
      {frames.length > 0 && (
        <span ref={strip} className="att-rec-frames" role="list" aria-label={tr('随录屏发送的关键帧')}>
          {frames.map((src, i) => (
            <span key={i} className="att-rec-frame" role="listitem">
              <button type="button" className="att-rec-zoom" aria-haspopup="dialog" title={tr('放大关键帧 {n}', { n: i + 1 })}
                onKeyDown={(e) => {
                  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
                  const next = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 :
                    e.key === 'Home' ? 0 : e.key === 'End' ? frames.length - 1 : null;
                  if (next == null) return;
                  e.preventDefault();
                  e.stopPropagation();
                  pictures()?.[next]?.focus();
                }}
                onClick={() => useStore.getState().openViewer(frames, i)}>
                <img src={src} alt={tr('关键帧 {n}', { n: i + 1 })} />
              </button>
              <button type="button" className="att-rec-drop" aria-label={tr('去掉关键帧 {n}', { n: i + 1 })} title={tr('去掉这张附图，原视频不变')}
                onClick={() => remove(i)}><Icon name="close" size={11} /></button>
            </span>
          ))}
        </span>
      )}
      {playing && <RecordingViewer recording={r} close={() => play(false)} />}
    </span>
  );
});
