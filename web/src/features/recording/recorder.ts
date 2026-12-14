// Exactly one acquisition at a time, including automatic recordings of the built-in browser.
// Reserve it *before* telling the shell which one-shot getDisplayMedia request to allow.
import { create } from 'zustand';
import { useStore } from '@/store';
import { desktop } from '@/desktop';
import { tr } from '@/i18n';
import { compressImage, type PendingImage } from '@/model/attachments';
import { pickRecorderMime } from './keyframes';
import { captureStill, release } from './still';

export type CapturePick = { kind: 'source'; id: string } | { kind: 'guest'; webContentsId: number };
export type CaptureMode = 'still' | 'video';
export type RecState = { phase: 'idle' | 'picking' | 'countdown' | 'acquiring' | 'recording'; startedAt?: number; left?: number; target?: string; mode?: CaptureMode };
export interface PendingRecording { id: string; target: string; blob: Blob; ext: 'mp4' | 'webm'; ms: number; start: number }

/** 10 minutes, or just under the 200 MB attachment limit */
const MAX_MS = 10 * 60_000;
const MAX_BYTES = 190 * 1024 * 1024;

export const useRecording = create<RecState>(() => ({ phase: 'idle' }));
const reset = () => useRecording.setState({ phase: 'idle' }, true);

const listeners = new Set<(r: PendingRecording) => void>();
export function onRecorded(cb: (r: PendingRecording) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

const drafts = new Map<string, (image: PendingImage) => void>();
export function onScreenshot(target: string, cb: (image: PendingImage) => void): () => void {
  drafts.set(target, cb);
  return () => {
    if (drafts.get(target) !== cb) return;
    drafts.delete(target);
    // Allow a React remount in the same commit. Never keep capturing after the initiating box is gone.
    queueMicrotask(() => {
      const s = useRecording.getState();
      if (s.target !== target || drafts.has(target)) return;
      if (s.phase === 'picking') closePicker();
      else if (s.phase === 'countdown') cancelRecording();
      else {
        cancelled = true;
        stopRecording();
        useStore.getState().toast(tr('原来的对话已关闭，已停止采集'));
      }
    });
  };
}

let cur: { rec: MediaRecorder; timer: ReturnType<typeof setTimeout> } | null = null;
let cancelCountdown: (() => void) | null = null;
let cancelled = false;

export function openPicker(target: string) {
  if (useRecording.getState().phase !== 'idle') {
    useStore.getState().toast(tr('请先结束当前截屏或录屏'));
    return;
  }
  useRecording.setState({ phase: 'picking', target });
}

export function closePicker() {
  if (useRecording.getState().phase === 'picking') reset();
}

function countdown(): Promise<boolean> {
  return new Promise((resolve) => {
    let left = 3;
    useRecording.setState({ phase: 'countdown', left });
    const t = setInterval(() => {
      left--;
      if (left <= 0) { clearInterval(t); cancelCountdown = null; resolve(true); return; }
      useRecording.setState({ left });
    }, 1000);
    cancelCountdown = () => { clearInterval(t); cancelCountdown = null; resolve(false); };
  });
}

export function cancelRecording() {
  if (cancelCountdown) { cancelCountdown(); reset(); }
}

export async function startCapture(target: string, pick: CapturePick, mode: CaptureMode, delay: boolean): Promise<void> {
  const { phase, target: chosen } = useRecording.getState();
  const auto = target.startsWith('browser:');
  if (auto ? phase !== 'idle' : phase !== 'picking' || chosen !== target) return;
  cancelled = false;
  useRecording.setState({ mode, target });
  let stream: MediaStream | undefined;
  try {
    // Escape can cancel before a source has even been granted.
    if (delay && !(await countdown())) return;
    useRecording.setState({ phase: 'acquiring', left: undefined });
    // With the countdown off, let the title bar settle before getDisplayMedia samples the window.
    // A hidden window may not receive animation frames, so never wait on one indefinitely.
    if (!auto && mode === 'video' && !delay && typeof requestAnimationFrame === 'function') {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, 120);
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); done(); }));
      });
      if (cancelled) { reset(); return; }
    }
    if (!await desktop?.chooseCapture?.(pick)) throw new Error('source expired');
    const video = mode === 'still' ? true : { frameRate: 30 };
    stream = await navigator.mediaDevices.getDisplayMedia({ video, audio: false });
    if (cancelled) { release(stream); reset(); return; }
    if (mode === 'still') {
      const single = stream;
      stream = undefined; // captureStill owns all tracks, even on failure
      const blob = await captureStill(single);
      if (cancelled) { reset(); return; }
      const image = await compressImage(blob, `screenshot-${Date.now()}.png`);
      if (cancelled) { reset(); return; }
      const draft = drafts.get(target);
      reset();
      if (draft) draft(image);
      else useStore.getState().toast(tr('原来的对话已关闭，截屏已丢弃'));
      return;
    }
    record(stream, target);
  } catch {
    if (stream) release(stream);
    if (cur) clearTimeout(cur.timer);
    cur = null;
    reset();
    if (!auto && !cancelled) useStore.getState().toast(mode === 'still'
      ? tr('截屏失败。请检查屏幕录制权限，再重新选择窗口。')
      : tr('没能开始录屏。请检查屏幕录制权限，再重新选择窗口。'));
  }
}

function record(stream: MediaStream, target: string) {
  const { mime, ext } = pickRecorderMime((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m));
  const rec = new MediaRecorder(stream, { mimeType: mime });
  const chunks: Blob[] = [];
  let bytes = 0;
  const start = Date.now();
  // A recorder error can be followed by a non-empty, incomplete final dataavailable and then stop.
  let failed = false;
  rec.onerror = () => { failed = true; };
  rec.ondataavailable = (e) => {
    if (!e.data.size) return;
    chunks.push(e.data);
    bytes += e.data.size;
    if (bytes >= MAX_BYTES && cur?.rec === rec) stopRecording();
  };
  rec.onstop = () => {
    if (cur?.rec !== rec) return;
    release(stream);
    clearTimeout(cur.timer);
    cur = null;
    reset();
    if (cancelled) return;
    if (failed || bytes > 200 * 1024 * 1024) {
      if (!target.startsWith('browser:')) useStore.getState().toast(failed
        ? tr('录制中断，视频不完整。请重新选择来源再试。')
        : tr('这段录屏超过 200 MB，无法作为附件。请缩短录制时间。'));
      return;
    }
    const blob = new Blob(chunks, { type: mime.split(';')[0] });
    if (!blob.size) {
      if (!target.startsWith('browser:')) useStore.getState().toast(tr('这次没有录到画面，请重新选择窗口。'));
      return;
    }
    const r: PendingRecording = { id: `rec-${start}`, target, blob, ext, ms: Date.now() - start, start };
    for (const l of [...listeners]) l(r);
  };
  stream.getVideoTracks().forEach((t) => t.addEventListener('ended', () => { if (cur?.rec === rec) stopRecording(); }, { once: true }));
  cur = { rec, timer: setTimeout(stopRecording, MAX_MS) };
  rec.start(1000);
  useRecording.setState({ phase: 'recording', startedAt: start, target, left: undefined });
}

export function stopRecording(): void {
  if (useRecording.getState().phase === 'acquiring') cancelled = true;
  if (!cur) return;
  try { if (cur.rec.state !== 'inactive') cur.rec.stop(); } catch { /* already stopped */ }
}

/** Includes pending requests so a second browser action cannot replace the shell's one-shot grant. */
export const recordingTarget = () => useRecording.getState().target;
