// 录屏 → the pictures sent with it (spec E3): sample the video, keep the frames where the screen changed most.
import { pickKeyframes, sampleTimes, type FrameSample } from './keyframes';

const once = (el: HTMLElement, ev: string, ms: number, signal?: AbortSignal) =>
  new Promise<boolean>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(t);
      el.removeEventListener(ev, ready);
      el.removeEventListener('error', failed);
      signal?.removeEventListener('abort', failed);
    };
    const ready = () => { cleanup(); resolve(true); };
    const failed = () => { cleanup(); reject(new Error('video stopped')); };
    const t = setTimeout(() => { cleanup(); resolve(false); }, ms);
    if (signal?.aborted) { failed(); return; }
    signal?.addEventListener('abort', failed, { once: true });
    el.addEventListener('error', failed);
    el.addEventListener(ev, ready);
  });

async function seek(v: HTMLVideoElement, t: number, signal?: AbortSignal): Promise<boolean> {
  const done = once(v, 'seeked', 2000, signal);
  v.currentTime = t;
  return done;
}

export async function extractKeyframes(blob: Blob, ms: number, signal?: AbortSignal) {
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.src = url;
  try {
    if (!(await once(v, 'loadedmetadata', 10_000, signal))) throw new Error('video did not load');
    let d = v.duration;
    if (!Number.isFinite(d)) {
      // MediaRecorder's webm has no duration written: seek far to make the browser find the end
      const changed = once(v, 'durationchange', 3000, signal);
      v.currentTime = 1e9;
      await changed;
      d = Number.isFinite(v.duration) ? v.duration : ms / 1000;
      await seek(v, 0, signal);
    }
    const small = document.createElement('canvas');
    small.width = 64;
    small.height = 36;
    const sctx = small.getContext('2d', { willReadFrequently: true })!;
    const samples: FrameSample[] = [];
    for (const t of sampleTimes(d)) {
      if (!(await seek(v, t, signal))) continue;
      sctx.drawImage(v, 0, 0, 64, 36);
      const px = sctx.getImageData(0, 0, 64, 36).data;
      const luma = new Uint8Array(64 * 36);
      for (let i = 0; i < luma.length; i++) luma[i] = (px[i * 4] * 299 + px[i * 4 + 1] * 587 + px[i * 4 + 2] * 114) / 1000;
      samples.push({ t, luma });
    }
    const picked = pickKeyframes(samples);
    const big = document.createElement('canvas');
    const bctx = big.getContext('2d')!;
    const out: { mediaType: 'image/jpeg'; data: string }[] = [];
    for (const t of picked) {
      if (!(await seek(v, t, signal))) continue;
      // A user may resize a captured window or dock. Preserve the aspect ratio at this timestamp.
      const { videoWidth: w, videoHeight: h } = v;
      if (!w || !h) continue;
      const scale = Math.min(1, 1568 / Math.max(w, h));
      const width = Math.max(1, Math.round(w * scale));
      const height = Math.max(1, Math.round(h * scale));
      if (big.width !== width) big.width = width;
      if (big.height !== height) big.height = height;
      bctx.drawImage(v, 0, 0, big.width, big.height);
      out.push({ mediaType: 'image/jpeg', data: big.toDataURL('image/jpeg', 0.8).split(',')[1] ?? '' });
    }
    // The first captured frame can arrive after the record button was pressed. Use the media clock
    // for the attachment and its name, so they match the player's scrubber even near a whole second.
    const durationMs = Number.isFinite(d) && d > 0 ? Math.floor(d * 1000) : ms;
    return { frames: out.filter((x) => x.data), durationMs };
  } finally {
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  }
}
