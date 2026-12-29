import { tonePixel } from './tone';

/**
 * Port of Enhancer.kt:
 * Pemrosesan foto software: tone iPhone + "AI enhance"
 * (kontras lokal ala Smart HDR, angkat bayangan, penajaman dengan coring agar noise tidak ikut tajam).
 */

const CELL_SIZE = 32;

const NIGHT_LUT = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  const v = Math.round(255 * Math.pow(i / 255, 0.80));
  NIGHT_LUT[i] = v < 0 ? 0 : v > 255 ? 255 : v;
}

function buildGrid(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  gw: number,
  gh: number
): Float32Array {
  const sum = new Float32Array(gw * gh);
  const cnt = new Int32Array(gw * gh);

  for (let y = 0; y < h; y += 2) {
    const cy = (y / CELL_SIZE) | 0;
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x += 2) {
      const idx = rowOff + x * 4;
      const l = (data[idx] * 54 + data[idx + 1] * 183 + data[idx + 2] * 19) >> 8;
      const gi = cy * gw + ((x / CELL_SIZE) | 0);
      sum[gi] += l;
      cnt[gi] += 1;
    }
  }

  let g = new Float32Array(gw * gh);
  for (let i = 0; i < g.length; i++) {
    g[i] = cnt[i] > 0 ? sum[i] / cnt[i] : 128;
  }

  // blur kotak 3x3 dua kali
  for (let pass = 0; pass < 2; pass++) {
    const o = new Float32Array(gw * gh);
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        let s = 0;
        let n = 0;
        for (let dj = -1; dj <= 1; dj++) {
          const jj = j + dj;
          if (jj < 0 || jj >= gh) continue;
          for (let di = -1; di <= 1; di++) {
            const ii = i + di;
            if (ii < 0 || ii >= gw) continue;
            s += g[jj * gw + ii];
            n++;
          }
        }
        o[j * gw + i] = s / n;
      }
    }
    g = o;
  }

  return g;
}

export interface EnhanceOptions {
  toneLevel: number; // 0, 1, 2, 3
  enhance: boolean;
  strength?: number;
  night?: boolean;
}

export function enhanceImageData(img: ImageData, opts: EnhanceOptions): boolean {
  const { toneLevel, enhance, strength = 1, night = false } = opts;
  const doTone = toneLevel > 0;
  if (!doTone && !enhance && !night) return false;

  const { width: w, height: h, data } = img;
  if (w <= 0 || h <= 0) return false;

  const gw = Math.ceil(w / CELL_SIZE);
  const gh = Math.ceil(h / CELL_SIZE);
  const grid = enhance ? buildGrid(data, w, h, gw, gh) : null;

  // precompute original luma for sharpening/local contrast
  const lum = enhance ? new Uint8Array(w * h) : null;
  if (lum) {
    for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
      lum[i] = (data[p] * 54 + data[p + 1] * 183 + data[p + 2] * 19) >> 8;
    }
  }

  // precompute horizontal bilinear grid indices
  const gx0 = new Int32Array(w);
  const gx1 = new Int32Array(w);
  const gxt = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const gf = (x + 0.5) / CELL_SIZE - 0.5;
    const i0 = gf < 0 ? 0 : gf | 0;
    gx0[x] = i0 < gw - 1 ? i0 : gw - 1;
    gx1[x] = i0 + 1 < gw - 1 ? i0 + 1 : gw - 1;
    const t = gf - i0;
    gxt[x] = t < 0 ? 0 : t > 1 ? 1 : t;
  }

  const coringThresh = night ? 7 : 3;
  const coringScale = night ? 0.2 : 0.35;

  for (let y = 0; y < h; y++) {
    const gy = (y + 0.5) / CELL_SIZE - 0.5;
    const j0 = gy < 0 ? 0 : gy | 0;
    const r0 = (j0 < gh - 1 ? j0 : gh - 1) * gw;
    const r1 = (j0 + 1 < gh - 1 ? j0 + 1 : gh - 1) * gw;
    const tyRaw = gy - j0;
    const ty = tyRaw < 0 ? 0 : tyRaw > 1 ? 1 : tyRaw;

    const upY = y > 0 ? y - 1 : y;
    const dnY = y < h - 1 ? y + 1 : y;

    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      let r = data[p];
      let g = data[p + 1];
      let b = data[p + 2];

      if (doTone) {
        [r, g, b] = tonePixel(r, g, b, toneLevel);
      }
      if (night) {
        r = NIGHT_LUT[r];
        g = NIGHT_LUT[g];
        b = NIGHT_LUT[b];
      }

      if (enhance && grid && lum) {
        const xl = x > 0 ? x - 1 : x;
        const xr = x < w - 1 ? x + 1 : x;
        const yc = lum[y * w + x];
        const avg =
          (lum[upY * w + xl] +
            lum[upY * w + x] +
            lum[upY * w + xr] +
            lum[y * w + xl] +
            yc +
            lum[y * w + xr] +
            lum[dnY * w + xl] +
            lum[dnY * w + x] +
            lum[dnY * w + xr]) /
          9;

        let d = yc - avg;
        if (Math.abs(d) < coringThresh) {
          d *= coringScale;
        }

        const a = gx0[x];
        const bI = gx1[x];
        const t = gxt[x];
        const top = grid[r0 + a] * (1 - t) + grid[r0 + bI] * t;
        const bot = grid[r1 + a] * (1 - t) + grid[r1 + bI] * t;
        const lb = top * (1 - ty) + bot * ty;

        const yn = yc / 255;
        const wgt = 4 * yn * (1 - yn);
        const delta = 0.55 * strength * d + 0.22 * strength * (yc - lb) * wgt;
        let gain = yc > 6 ? (yc + delta) / yc : 1;
        if (gain < 0.75) gain = 0.75;
        else if (gain > 1.35) gain = 1.35;

        const shadowBoost = Math.max(0, 110 - lb) / 110;
        gain *= 1 + 0.12 * shadowBoost;

        r = Math.min(255, (r * gain + 0.5) | 0);
        g = Math.min(255, (g * gain + 0.5) | 0);
        b = Math.min(255, (b * gain + 0.5) | 0);
      }

      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
    }
  }

  return true;
}

/**
 * Software portrait bokeh approximation (since browsers don't expose Android ExtensionMode.BOKEH).
 * Blurs edges radially while keeping the center focus subject sharp.
 */
export function applyPortraitBokeh(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  focusX = 0.5,
  focusY = 0.44
): void {
  const w = source.width;
  const h = source.height;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0);

  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = w;
  blurCanvas.height = h;
  const bCtx = blurCanvas.getContext('2d');
  if (!bCtx) return;

  const blurRadius = Math.max(6, Math.round(Math.min(w, h) * 0.016));
  bCtx.filter = `blur(${blurRadius}px)`;
  bCtx.drawImage(source, 0, 0);
  bCtx.filter = 'none';

  // Radial mask: transparent in center (sharp subject), opaque on edges (blurred background)
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = w;
  maskCanvas.height = h;
  const mCtx = maskCanvas.getContext('2d');
  if (!mCtx) return;

  const cx = w * focusX;
  const cy = h * focusY;
  const innerR = Math.min(w, h) * 0.24;
  const outerR = Math.max(w, h) * 0.56;

  mCtx.drawImage(blurCanvas, 0, 0);
  mCtx.globalCompositeOperation = 'destination-out';
  const grad = mCtx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
  grad.addColorStop(0, 'rgba(0,0,0,1)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.45)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  mCtx.fillStyle = grad;
  mCtx.fillRect(0, 0, w, h);

  ctx.drawImage(maskCanvas, 0, 0);
}

/**
 * Applies fine-grained Gemini AI Cam color & exposure tuning to an ImageData buffer.
 */
export function applyAiAdjustments(
  img: ImageData,
  params: {
    exposureAdjust: number; // -0.25..0.25
    contrastAdjust: number; // 0.90..1.20
    saturationAdjust: number; // 0.88..1.28
    warmthAdjust: number; // -0.12..0.12
  }
): void {
  const { exposureAdjust, contrastAdjust, saturationAdjust, warmthAdjust } = params;
  const expGain = Math.pow(2, exposureAdjust * 1.4);
  const warmR = 1 + warmthAdjust;
  const warmB = 1 - warmthAdjust;
  const data = img.data;

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i] * expGain * warmR;
    let g = data[i + 1] * expGain;
    let b = data[i + 2] * expGain * warmB;

    // Soft contrast pivot around mid-grey
    r = (r - 128) * contrastAdjust + 128;
    g = (g - 128) * contrastAdjust + 128;
    b = (b - 128) * contrastAdjust + 128;

    // Luminance-preserving saturation tweak
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = luma + (r - luma) * saturationAdjust;
    g = luma + (g - luma) * saturationAdjust;
    b = luma + (b - luma) * saturationAdjust;

    data[i] = r < 0 ? 0 : r > 255 ? 255 : r;
    data[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    data[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }
}

/**
 * Adds fine, organic luminance film grain weighted to shadows & midtones
 * to match the matte night-flash Apple Log 2 Restore aesthetic.
 */
export function applyLog2Grain(img: ImageData, amount = 6.5): void {
  const data = img.data;
  let seed = 0x51a7c3d9;
  const nextRand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5;
  };

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    // Stronger grain in matte night shadows & lower mids, gentle in bright flash highlights
    const weight = 0.35 + 0.65 * Math.max(0, 1 - l * 0.85);
    const n = nextRand() * amount * 2 * weight;
    const nr = r + n;
    const ng = g + n;
    const nb = b + n;
    data[i] = nr < 0 ? 0 : nr > 255 ? 255 : nr;
    data[i + 1] = ng < 0 ? 0 : ng > 255 ? 255 : ng;
    data[i + 2] = nb < 0 ? 0 : nb > 255 ? 255 : nb;
  }
}
