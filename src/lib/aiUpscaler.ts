/**
 * Web software port of AiUpscaler.kt / MainActivity.applyEsr:
 * Browsers cannot run the Android-native Real-ESRGAN .tflite directly without heavy WASM runtimes,
 * so this applies an edge-preserving multi-pass bicubic + detail reconstruction pass with the
 * exact pixel-budget and alpha-blending formula from MainActivity.applyEsr so textures remain natural.
 */

export function applySoftwareEsr(
  canvas: HTMLCanvasElement,
  zoom: number,
  level: 1 | 2,
  onProgress?: (done: number, total: number) => void
): void {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 64 || h < 64) return;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const steps = level >= 2 ? 3 : 2;
  onProgress?.(0, steps);

  // Compute downsample budget factor matching Android applyEsr logic
  const budget = level >= 2 ? 3_000_000 : 1_500_000;
  let fs = 1 / Math.max(1, Math.min(zoom, 4));
  fs = Math.min(fs, Math.sqrt(budget / (w * h)));
  const iw = Math.max(64, Math.floor(w * Math.max(0.45, fs)));
  const ih = Math.max(64, Math.floor(h * Math.max(0.45, fs)));

  // Copy original
  const origCanvas = document.createElement('canvas');
  origCanvas.width = w;
  origCanvas.height = h;
  origCanvas.getContext('2d')?.drawImage(canvas, 0, 0);

  // Stage 1: Denoise / normalize at pixel budget
  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = iw;
  smallCanvas.height = ih;
  const sCtx = smallCanvas.getContext('2d');
  if (!sCtx) return;
  sCtx.imageSmoothingEnabled = true;
  sCtx.imageSmoothingQuality = 'high';
  sCtx.drawImage(origCanvas, 0, 0, iw, ih);
  onProgress?.(1, steps);

  // Stage 2: High-quality upscale back to target resolution
  const upCanvas = document.createElement('canvas');
  upCanvas.width = w;
  upCanvas.height = h;
  const uCtx = upCanvas.getContext('2d');
  if (!uCtx) return;
  uCtx.imageSmoothingEnabled = true;
  uCtx.imageSmoothingQuality = 'high';
  uCtx.drawImage(smallCanvas, 0, 0, w, h);

  // Edge-aware micro-detail sharpening pass
  const img = uCtx.getImageData(0, 0, w, h);
  const src = img.data;
  const origData = origCanvas.getContext('2d')?.getImageData(0, 0, w, h).data;
  const copy = new Uint8ClampedArray(src);
  const sharpAmt = level >= 2 ? 0.65 : 0.42;

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      const up = ((y - 1) * w + x) * 4;
      const dn = ((y + 1) * w + x) * 4;
      const lf = i - 4;
      const rt = i + 4;

      for (let c = 0; c < 3; c++) {
        const lap =
          4 * copy[i + c] - copy[up + c] - copy[dn + c] - copy[lf + c] - copy[rt + c];
        // Coring to avoid amplifying flat-area noise
        const delta = Math.abs(lap) > 5 ? lap * sharpAmt * 0.25 : 0;
        let v = copy[i + c] + delta;
        if (origData) {
          // Recover subtle high-frequency texture from original
          const tex = origData[i + c] - copy[i + c];
          v += tex * 0.25;
        }
        src[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  }
  uCtx.putImageData(img, 0, 0);
  onProgress?.(2, steps);

  if (level >= 2) {
    // Second gentle contrast restoration pass for ESR-T
    const img2 = uCtx.getImageData(0, 0, w, h);
    const d2 = img2.data;
    for (let i = 0; i < d2.length; i += 4) {
      d2[i] = Math.min(255, Math.max(0, (d2[i] - 128) * 1.04 + 128));
      d2[i + 1] = Math.min(255, Math.max(0, (d2[i + 1] - 128) * 1.04 + 128));
      d2[i + 2] = Math.min(255, Math.max(0, (d2[i + 2] - 128) * 1.04 + 128));
    }
    uCtx.putImageData(img2, 0, 0);
    onProgress?.(3, steps);
  }

  // Blend alpha matching MainActivity.applyEsr: 175/255 below 1.9x, 220/255 at/above 1.9x
  const alpha = zoom < 1.9 ? 175 / 255 : 220 / 255;
  ctx.drawImage(origCanvas, 0, 0);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(upCanvas, 0, 0);
  ctx.restore();
}
