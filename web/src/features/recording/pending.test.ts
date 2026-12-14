import { describe, expect, it } from 'vitest';
import { framesState, restoreFrames, retryFrames, withFrames, withoutFrame, type ComposerRecording } from './pending';

const rec = (id: string): ComposerRecording => ({ id, target: 's', blob: new Blob(['x']), ext: 'webm', ms: 3000, start: 1 });
const f = (d: string) => ({ mediaType: 'image/jpeg' as const, data: d });

describe('composer recordings (E-minor: keyframes previewed before sending)', () => {
  it('frames land on their own recording; failure is remembered', () => {
    let l = [rec('a'), rec('b')];
    expect(framesState(l[0])).toBe('pending');
    l = withFrames(l, 'a', [f('1'), f('2'), f('3')]);
    l = withFrames(l, 'b', null);
    expect(l[0].frames!.map((x) => x.data)).toEqual(['1', '2', '3']);
    expect(framesState(l[0])).toBe('ready');
    expect(framesState(l[1])).toBe('failed');
  });
  it('uses the measured duration of the video, including after trimming frames', () => {
    const l = withFrames([rec('a'), rec('b')], 'a', [f('a')], 2890);
    expect(withoutFrame(l, 'a', 0).map((r) => r.ms)).toEqual([2890, 3000]);
  });
  it('a late sampler cannot put images back after opting for video only', () => {
    const only = withFrames([rec('a')], 'a', []);
    expect(withFrames(only, 'a', [f('late')])[0]).toBe(only[0]);
    expect(withFrames(only, 'a', null)[0]).toBe(only[0]);
  });
  it('keeping only video and undoing leaves an earlier sensitive omission alone', () => {
    const original = withFrames([rec('a'), rec('b')], 'a', [f('1'), f('omit'), f('3')]);
    const chosen = withoutFrame(original, 'a', 1);
    const none = withoutFrame(chosen, 'a');
    expect(none[0].frames).toEqual([]);
    expect(none[1]).toBe(original[1]);
    expect(retryFrames(none, 'a')[0]).toBe(none[0]);
    const back = restoreFrames(none, 'a');
    expect(back[0].frames).toBe(chosen[0].frames);
    expect(back[0].frames).toEqual([f('1'), f('3')]);
    const full = restoreFrames(back, 'a');
    expect(full[0].frames).toBe(original[0].frames);
    expect(restoreFrames(full, 'a')[0]).toBe(full[0]);
  });
  it('only retries an unsampled or failed recording on explicit request', () => {
    for (const frames of [[], null]) {
      const original = withFrames([rec('a')], 'a', frames);
      expect(framesState(retryFrames(original, 'a')[0])).toBe('pending');
    }
    const ready = withFrames([rec('a')], 'a', [f('1')]);
    expect(retryFrames(ready, 'a')[0]).toBe(ready[0]);
    expect(withoutFrame(ready, 'a', 7)[0]).toBe(ready[0]);
  });
  it('removing a frame removes exactly that one; all removed still counts as ready (send none)', () => {
    let l = withFrames([rec('a'), rec('b')], 'a', [f('1'), f('2'), f('3')]);
    l = withoutFrame(l, 'a', 1);
    expect(l[0].frames!.map((x) => x.data)).toEqual(['1', '3']);
    l = withoutFrame(withoutFrame(l, 'a', 0), 'a', 0);
    expect(l[0].frames).toEqual([]);
    expect(framesState(l[0])).toBe('ready');
    expect(withoutFrame(l, 'b', 0)[1]).toBe(l[1]);
  });
});
