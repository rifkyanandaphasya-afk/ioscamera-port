import { MediaItem } from '../types/camera';

export function makeStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

export function canvasToBlob(canvas: HTMLCanvasElement, quality = 0.96): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Gagal mengonversi gambar'));
      },
      'image/jpeg',
      quality
    );
  });
}

export function makeThumbnailUrl(source: HTMLCanvasElement | HTMLVideoElement, size = 180): string {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return '';

  const sw = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const sh = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  if (sw <= 0 || sh <= 0) return '';

  const minSide = Math.min(sw, sh);
  const sx = (sw - minSide) / 2;
  const sy = (sh - minSide) / 2;
  ctx.drawImage(source, sx, sy, minSide, minSide, 0, 0, size, size);
  return c.toDataURL('image/jpeg', 0.8);
}

export function pickVideoMime(): string {
  const candidates = [
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  for (const m of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) {
      return m;
    }
  }
  return '';
}

export function triggerDownload(item: MediaItem): void {
  const a = document.createElement('a');
  a.href = item.url;
  a.download = item.name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  if (item.kind === 'live' && item.liveVideoUrl) {
    const ext = item.liveVideoBlob?.type.includes('mp4') ? 'mp4' : 'webm';
    const base = item.name.replace(/\.[^.]+$/, '');
    window.setTimeout(() => {
      const v = document.createElement('a');
      v.href = item.liveVideoUrl as string;
      v.download = `${base}_LIVE.${ext}`;
      document.body.appendChild(v);
      v.click();
      document.body.removeChild(v);
    }, 250);
  }
}

export function formatZoom(v: number): string {
  if (v >= 10) return Math.round(v).toString();
  const s = v.toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}
