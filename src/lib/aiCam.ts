import { AiEnhanceResult } from '../types/camera';

export const DEFAULT_AI_ENHANCE_PROMPT =
  'perbaiki kualitas gambar seperti diambil menggunakan kamera dslr';

interface LocalGradeProfile {
  shadowLift: number;
  highlightRecover: number;
  contrast: number;
  saturation: number;
  warmth: number;
  sharpen: number;
  denoise: number;
  blackFloor: number;
  mono: boolean;
}

function resolvePromptProfile(prompt: string): LocalGradeProfile {
  const p = prompt.toLowerCase();
  const isNight = /malam|night|gelap|low\s*light|redup/.test(p);
  const isWarm = /hangat|warm|golden|senja|sunset|kuning/.test(p);
  const isCool = /sejuk|cool|dingin|biru|blue/.test(p);
  const isMono = /hitam\s*putih|black\s*and\s*white|\bbw\b|monokrom|mono/.test(p);
  const isFilm = /film|log|cinematic|sinematik|analog|vintage/.test(p);
  const isPunchy = /vivid|cerah|pekat|tajam|sharp|jernih|hd|4k/.test(p);

  return {
    shadowLift: isNight ? 0.24 : 0.14,
    highlightRecover: isNight ? 0.12 : 0.1,
    contrast: isMono ? 1.22 : isFilm ? 1.06 : isPunchy ? 1.15 : 1.12,
    saturation: isMono ? 0 : isFilm ? 0.94 : isPunchy ? 1.18 : 1.08,
    warmth: isWarm ? 0.08 : isCool ? -0.07 : 0.02,
    sharpen: isPunchy ? 0.65 : isNight ? 0.35 : 0.48,
    denoise: isNight ? 0.62 : 0.32,
    blackFloor: isFilm ? 10 : 0,
    mono: isMono,
  };
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * 100% free, offline, on-device DSLR optics enhancer:
 * - Chroma-safe shadow/midtone denoising (reduces phone sensor grain)
 * - Shadow lift + highlight roll-off + natural DSLR S-curve
 * - Edge-aware unsharp masking for optical micro-clarity
 * - Keyword-aware tone tuning from the user's prompt
 */
export async function enhanceImageWithAi(
  source: HTMLCanvasElement,
  prompt: string = DEFAULT_AI_ENHANCE_PROMPT
): Promise<AiEnhanceResult> {
  const cleanPrompt = prompt.trim() || DEFAULT_AI_ENHANCE_PROMPT;
  const profile = resolvePromptProfile(cleanPrompt);

  const w = source.width;
  const h = source.height;
  const work = document.createElement('canvas');
  work.width = w;
  work.height = h;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Gagal menyiapkan kanvas pemrosesan DSLR lokal.');
  }
  ctx.drawImage(source, 0, 0, w, h);

  const img = ctx.getImageData(0, 0, w, h);
  const src = new Uint8ClampedArray(img.data);
  const out = img.data;

  // Pass 1: Edge-preserving 3x3 denoise weighted by luma similarity (stronger in shadows)
  const denoised = new Float32Array(w * h * 3);
  const lumaBuf = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y < h - 1 ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const r0 = src[idx];
      const g0 = src[idx + 1];
      const b0 = src[idx + 2];
      const lum0 = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;
      lumaBuf[y * w + x] = lum0;

      // Apply stronger smoothing in shadows where phone ISO grain is worst
      const shadowFactor = Math.max(0.15, 1.0 - lum0 / 220);
      const strength = profile.denoise * shadowFactor;

      if (strength < 0.05 || x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        const o3 = (y * w + x) * 3;
        denoised[o3] = r0;
        denoised[o3 + 1] = g0;
        denoised[o3 + 2] = b0;
        continue;
      }

      let sr = r0 * 2.0;
      let sg = g0 * 2.0;
      let sb = b0 * 2.0;
      let sw = 2.0;

      const neighbors = [
        (y0 * w + x) * 4,
        (y1 * w + x) * 4,
        (y * w + (x - 1)) * 4,
        (y * w + (x + 1)) * 4,
      ];
      for (let k = 0; k < 4; k++) {
        const ni = neighbors[k];
        const nr = src[ni];
        const ng = src[ni + 1];
        const nb = src[ni + 2];
        const nl = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
        const diff = Math.abs(nl - lum0);
        if (diff < 26) {
          const wt = strength * (1.0 - diff / 26);
          sr += nr * wt;
          sg += ng * wt;
          sb += nb * wt;
          sw += wt;
        }
      }

      const o3 = (y * w + x) * 3;
      denoised[o3] = sr / sw;
      denoised[o3 + 1] = sg / sw;
      denoised[o3 + 2] = sb / sw;
    }
  }

  // Pass 2: Optical clarity unsharp mask + shadow lift + highlight recovery + DSLR tone curve
  const sharp = profile.sharpen;
  const sat = profile.saturation;
  const contrast = profile.contrast;
  const warmR = 1 + profile.warmth;
  const warmB = 1 - profile.warmth;

  for (let y = 0; y < h; y++) {
    const yUp = y > 0 ? y - 1 : 0;
    const yDn = y < h - 1 ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const o3 = p * 3;
      const o4 = p * 4;

      let r = denoised[o3];
      let g = denoised[o3 + 1];
      let b = denoised[o3 + 2];

      // Subtle edge-aware unsharp detail boost (ignores flat noisy skies via threshold)
      if (sharp > 0 && x > 0 && y > 0 && x < w - 1 && y < h - 1) {
        const avgLum =
          (lumaBuf[yUp * w + x] +
            lumaBuf[yDn * w + x] +
            lumaBuf[y * w + (x - 1)] +
            lumaBuf[y * w + (x + 1)]) *
          0.25;
        const detail = lumaBuf[p] - avgLum;
        if (Math.abs(detail) > 2.2) {
          const boost = Math.max(-18, Math.min(18, detail * sharp));
          r += boost;
          g += boost;
          b += boost;
        }
      }

      // Dynamic range curve: lift shadows, gently compress highlights
      const lumNorm = Math.max(0, Math.min(1, (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255));
      const shadowGain = profile.shadowLift * Math.pow(1 - lumNorm, 2.2);
      const highlightCut = profile.highlightRecover * Math.pow(lumNorm, 2.6);
      const drMult = 1 + shadowGain - highlightCut;
      r *= drMult;
      g *= drMult;
      b *= drMult;

      // Natural DSLR S-curve contrast around mid-gray (128)
      r = (r - 128) * contrast + 128;
      g = (g - 128) * contrast + 128;
      b = (b - 128) * contrast + 128;

      // Warmth tint
      r *= warmR;
      b *= warmB;

      // Saturation / monochrome
      const lOut = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (profile.mono) {
        r = lOut;
        g = lOut;
        b = lOut;
      } else {
        r = lOut + (r - lOut) * sat;
        g = lOut + (g - lOut) * sat;
        b = lOut + (b - lOut) * sat;
      }

      // Optional film black floor
      if (profile.blackFloor > 0) {
        const floor = profile.blackFloor;
        r = floor + r * ((255 - floor) / 255);
        g = floor + g * ((255 - floor) / 255);
        b = floor + b * ((255 - floor) / 255);
      }

      out[o4] = clampByte(r);
      out[o4 + 1] = clampByte(g);
      out[o4 + 2] = clampByte(b);
      out[o4 + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);

  return {
    dataUrl: work.toDataURL('image/jpeg', 0.94),
    width: w,
    height: h,
    prompt: cleanPrompt,
    model: 'local-dslr',
  };
}

/**
 * Converts a data URL into a Blob for gallery storage/download.
 */
export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  if (!res.ok) {
    throw new Error('Gagal membaca gambar hasil DSLR lokal.');
  }
  return await res.blob();
}
