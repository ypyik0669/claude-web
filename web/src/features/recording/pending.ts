// 录屏 in the composer (spec E3, fix E-minor): the keyframes are taken as soon as a recording is in the box and shown
// under its chip, each with a remove button — what is sent is what the user saw. Pure.
import type { PendingRecording } from './recorder';

export type Frame = { mediaType: 'image/jpeg'; data: string };
/** frames: taken (possibly trimmed by the user); undefined = still being taken; framesFailed = could not be taken */
export type ComposerRecording = PendingRecording & {
  frames?: Frame[];
  framesFailed?: boolean;
  /** Local undo only. Array snapshots share the original JPEGs and never enter sendRecordings. */
  priorFrames?: Frame[][];
};

export function withFrames(list: readonly ComposerRecording[], id: string, frames: Frame[] | null, durationMs?: number): ComposerRecording[] {
  return list.map((r) => {
    if (r.id !== id || framesState(r) !== 'pending') return r;
    return { ...r, ms: durationMs ?? r.ms, frames: frames ?? undefined, framesFailed: frames === null };
  });
}

/** No index = keep just the video. Undo restores the last selection, including any earlier omissions. */
export function withoutFrame(list: readonly ComposerRecording[], id: string, index?: number): ComposerRecording[] {
  return list.map((r) => {
    if (r.id !== id || !r.frames?.length || (index != null && !r.frames[index])) return r;
    const next = index == null ? [] : r.frames.filter((_, i) => i !== index);
    return { ...r, frames: next, priorFrames: [...(r.priorFrames ?? []), r.frames] };
  });
}

export function restoreFrames(list: readonly ComposerRecording[], id: string): ComposerRecording[] {
  return list.map((r) => {
    if (r.id !== id || !r.priorFrames?.length) return r;
    return { ...r, frames: r.priorFrames.at(-1), priorFrames: r.priorFrames.slice(0, -1) };
  });
}

/** The user stopped the first pass before any pictures existed, or decoding failed. */
export function retryFrames(list: readonly ComposerRecording[], id: string): ComposerRecording[] {
  return list.map((r) => r.id === id && !r.frames?.length && !r.priorFrames?.length && framesState(r) !== 'pending'
    ? { ...r, frames: undefined, framesFailed: undefined } : r);
}

/** What a recording sends: its shown frames ('ready'), none because they could not be taken ('failed'), or not yet taken ('pending'). */
export function framesState(r: ComposerRecording): 'ready' | 'failed' | 'pending' {
  return r.frames ? 'ready' : r.framesFailed ? 'failed' : 'pending';
}
