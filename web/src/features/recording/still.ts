// A display stream is a one-shot resource. Always release the tracks, including a muted source,
// an empty frame, a permission revoked while decoding and a failed PNG encoder.
export function release(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

export async function captureStill(stream: MediaStream): Promise<Blob> {
  let video: HTMLVideoElement | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const canvas = document.createElement('canvas');
  try {
    video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    // play() resolves once playback has actually started (a frame can be drawn).
    await Promise.race([
      video.play(),
      new Promise<never>((_, reject) => { timeout = setTimeout(reject, 5000); }),
    ]);
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) throw new Error('no frame');
    const scale = Math.min(1, 4096 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('no canvas');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  } finally {
    clearTimeout(timeout);
    release(stream);
    if (video) video.srcObject = null;
  }
  // The screen is no longer shared while the image is encoded.
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => { if (blob?.size) resolve(blob); else reject(new Error('no PNG')); }, 'image/png');
  });
}
