import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelRecording, closePicker, onRecorded, onScreenshot, openPicker, recordingTarget, startCapture, stopRecording, useRecording } from './recorder';
import { captureStill } from './still';

const { choose, toast, compress } = vi.hoisted(() => ({ choose: vi.fn(), toast: vi.fn(), compress: vi.fn() }));
vi.mock('@/desktop', () => ({ desktop: { chooseCapture: choose } }));
vi.mock('@/store', () => ({ useStore: { getState: () => ({ toast }) } }));
vi.mock('@/i18n', () => ({ tr: (s: string) => s }));
vi.mock('@/model/attachments', () => ({ compressImage: compress }));

describe('display capture lease', () => {
  const pick = { kind: 'source', id: 'window:0' } as const;
  const guest = { kind: 'guest', webContentsId: 3 } as const;
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
  const getDisplayMedia = vi.fn();
  const play = vi.fn();
  const encode = vi.fn();
  beforeEach(() => {
    vi.resetAllMocks();
    choose.mockResolvedValue(true);
    play.mockResolvedValue(undefined);
    compress.mockResolvedValue({ url: 'draft' });
    getDisplayMedia.mockResolvedValue(stream);
    encode.mockImplementation((done) => {
      expect(stop).toHaveBeenCalledOnce();
      done(new Blob(['png'], { type: 'image/png' }));
    });
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
    vi.stubGlobal('document', { createElement: (name: string) => name === 'video'
      ? { play, videoWidth: 720, videoHeight: 480, readyState: 3 }
      : { getContext: () => ({ drawImage: vi.fn() }), toBlob: encode } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    closePicker();
    expect(useRecording.getState().phase).toBe('idle');
  });

  it('ends sharing before encoding and attaches once to the initiating draft only', async () => {
    const a = vi.fn(), b = vi.fn();
    const offA = onScreenshot('draft:A', a), offB = onScreenshot('draft:B', b);
    openPicker('draft:B');
    const snap = startCapture('draft:B', pick, 'still', false);
    await startCapture('browser:1', guest, 'video', false);
    await startCapture('draft:B', pick, 'still', false);
    await snap;
    expect(choose).toHaveBeenCalledOnce();
    expect(choose).toHaveBeenCalledWith(pick);
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledWith({ url: 'draft' });
    expect(b).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    offA(); offB();
  });
  it('does not grant the source on cancel or let a browser action replace it during the countdown', async () => {
    vi.useFakeTimers();
    openPicker('draft:A');
    const p = startCapture('draft:A', pick, 'video', true);
    await startCapture('browser:1', guest, 'video', false);
    expect(recordingTarget()).toBe('draft:A');
    cancelRecording();
    await p;
    vi.advanceTimersByTime(4000);
    expect(choose).not.toHaveBeenCalled();
    expect(getDisplayMedia).not.toHaveBeenCalled();
  });
  it('cancels on a real draft unmount without cancelling a synchronous React remount', async () => {
    vi.useFakeTimers();
    const off = onScreenshot('draft:A', vi.fn());
    openPicker('draft:A');
    const p = startCapture('draft:A', pick, 'video', true);
    off();
    const again = onScreenshot('draft:A', vi.fn());
    await Promise.resolve();
    expect(useRecording.getState().phase).toEqual('countdown');
    again();
    await p;
    expect(choose).not.toHaveBeenCalled();
  });
  it('stops an ongoing recording and never puts it in a replacement draft', async () => {
    vi.stubGlobal('MediaRecorder', class {
      static isTypeSupported() { return true; }
      state = 'recording';
      onstop?: () => void;
      start() {}
      stop() { this.onstop?.(); }
    });
    getDisplayMedia.mockResolvedValueOnce({ ...stream, getVideoTracks: () => [] });
    const off = onScreenshot('draft:closed', vi.fn());
    openPicker('draft:closed');
    await startCapture('draft:closed', pick, 'video', false);
    expect(useRecording.getState().phase).toEqual('recording');
    off();
    await Promise.resolve();
    expect(stop).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledOnce();
  });
  it('does not acquire the window after the draft unmounts while the layout is settling', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', () => 1);
    const off = onScreenshot('draft:closed', vi.fn());
    openPicker('draft:closed');
    const start = startCapture('draft:closed', guest, 'video', false);
    off();
    await vi.advanceTimersByTimeAsync(140);
    await start;
    expect(choose).not.toHaveBeenCalled();
    expect(getDisplayMedia).not.toHaveBeenCalled();
  });
  it('does not attach a partial file from a failed encoder', async () => {
    vi.stubGlobal('MediaRecorder', class {
      static isTypeSupported() { return true; }
      state = 'recording';
      onstop?: () => void;
      onerror?: () => void;
      ondataavailable?: (ev: { data: Blob }) => void;
      start() {}
      stop() {
        this.onerror?.();
        this.ondataavailable?.({ data: new Blob(['incomplete']) });
        this.onstop?.();
      }
    });
    getDisplayMedia.mockResolvedValueOnce({ ...stream, getVideoTracks: () => [] });
    const received = vi.fn();
    const off = onRecorded(received);
    openPicker('draft:A');
    await startCapture('draft:A', pick, 'video', false);
    stopRecording();
    off();
    expect(stop).toHaveBeenCalledOnce();
    expect(received).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledOnce();
  });
  it('releases a stream that arrives after a browser turn ended', async () => {
    const p = startCapture('browser:1', guest, 'video', false);
    stopRecording();
    await p;
    expect(stop).toHaveBeenCalledOnce();
    expect(toast).not.toHaveBeenCalled();
  });
  it('releases a video stream even when the recorder cannot initialize', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    openPicker('draft:A');
    await startCapture('draft:A', pick, 'video', false);
    expect(stop).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledOnce();
  });
  it('releases on a failed frame and on an encoder failure', async () => {
    play.mockRejectedValueOnce(new Error('no frame'));
    await expect(captureStill(stream)).rejects.toThrow('no frame');
    expect(stop).toHaveBeenCalledOnce();
    encode.mockImplementationOnce((done) => done(null));
    await expect(captureStill(stream)).rejects.toThrow('no PNG');
    expect(stop).toHaveBeenCalledTimes(2);
  });
  it('times out a silent window and discards a capture whose target is gone', async () => {
    vi.useFakeTimers();
    play.mockImplementationOnce(() => new Promise(() => {}));
    openPicker('draft:A');
    const p = startCapture('draft:A', pick, 'still', false);
    await vi.advanceTimersByTimeAsync(5100);
    await p;
    expect(stop).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledOnce();
    stop.mockClear();
    openPicker('draft:deleted');
    await startCapture('draft:deleted', pick, 'still', false);
    expect(stop).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledTimes(2);
  });
});
