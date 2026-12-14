import { useEffect, useRef, useState } from 'react';
import { tr } from '@/i18n';
import { Icon } from '@/ui/icons';
import { imeComposing } from '@/ui/ime';
import { Viewer } from '@/ui/Viewer';
import { fmtDuration } from './keyframes';
import type { ComposerRecording } from './pending';

const rates = [1, 1.25, 1.5, 2, 0.5];

/** Chromium's native media toolbar is a separate focus scope. Keep the slider and buttons inside
 *  the same Tab / Esc loop as the viewer, including when a user drags to the end of the movie. */
export function RecordingViewer({ recording, close }: { recording: ComposerRecording; close: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [length, setLength] = useState(0);
  const [at, setAt] = useState(0);
  const [rate, setRate] = useState(1);
  // The draft owns the blob. Opening and dismissing the player does not copy or upload it.
  useEffect(() => {
    const url = URL.createObjectURL(recording.blob);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [recording.blob]);
  if (!src) return null;
  // A streamed WebM can report Infinity until it has reached the last frame.
  const ms = length || Math.max(1, recording.ms);
  const end = !playing && at >= ms;
  const title = tr('预览录屏 · {d}', { d: fmtDuration(ms) });
  const action = playing ? tr('暂停') : end ? tr('重播') : tr('播放');
  const time = `${fmtDuration(Math.min(at, ms))} / ${fmtDuration(ms)}`;
  const toggle = () => {
    const v = video.current;
    if (!v) return;
    if (!v.paused) return v.pause();
    if (end || v.ended) v.currentTime = 0;
    void v.play().catch(() => { if (v.error) setFailed(true); });
  };
  const seek = (to: number) => {
    const v = video.current;
    if (!v || !v.readyState) return;
    const value = Math.max(0, Math.min(ms, to));
    v.currentTime = value / 1000;
    setAt(value);
  };
  return (
    <Viewer className="rec-viewer" label={title} onClose={close}
      bar={<>
        <span className="viewer-title" title={title}>{title}</span><span className="grow" />
        <a className="btn sm ghost" href={src} download={`recording-${recording.start}.${recording.ext}`}>{tr('下载')}</a>
      </>}
      onKeyDown={(e) => {
        if (failed || e.altKey || e.metaKey || e.ctrlKey || imeComposing(e.nativeEvent)) return;
        const step = e.shiftKey ? 1000 : 5000;
        switch (e.key) {
          case ' ':
            if ((e.target as HTMLElement).closest('a, button')) return;
            if (!e.repeat) toggle();
            break;
          case 'ArrowLeft': seek(at - step); break;
          case 'ArrowRight': seek(at + step); break;
          case 'Home': seek(0); break;
          case 'End': seek(ms); break;
          default: return;
        }
        e.preventDefault();
      }}>
      <div className="viewer-stage" onClick={(e) => { if (e.currentTarget === e.target) close(); }}>
        {failed ? <span role="alert">{tr('暂时无法播放这段录屏。可以关闭预览，检查关键帧或重新录制。')}</span> :
          <video ref={video} src={src} muted autoPlay playsInline aria-label={tr('预览录屏')}
            onClick={toggle} onError={() => setFailed(true)}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
            onEnded={() => { setAt(ms); setPlaying(false); }}
            onDurationChange={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setLength(Math.ceil(d * 1000));
            }}
            onTimeUpdate={(e) => setAt(Math.round(e.currentTarget.currentTime * 1000))} />}
      </div>
      {!failed && <div className="rec-controls">
        <button type="button" className="btn ghost rec-toggle" title={action} aria-label={action} onClick={toggle}>
          <Icon name={playing ? 'pause' : end ? 'refresh' : 'play'} size={17} />
        </button>
        <input className="rec-seek" type="range" aria-label={tr('播放进度')} aria-valuetext={time}
          title={tr('左右键跳转 5 秒，按住 Shift 跳转 1 秒')} min={0} max={ms} step="any" value={Math.min(at, ms)}
          onChange={(e) => seek(e.currentTarget.valueAsNumber)} />
        <span className="rec-time">{time}</span>
        <button type="button" className="btn ghost rec-rate" aria-label={tr('播放速度 {rate}×', { rate })}
          title={tr('切换播放速度')} onClick={() => {
            const next = rates[(rates.indexOf(rate) + 1) % rates.length];
            if (video.current) video.current.playbackRate = next;
            setRate(next);
          }}>{rate}×</button>
      </div>}
    </Viewer>
  );
}
