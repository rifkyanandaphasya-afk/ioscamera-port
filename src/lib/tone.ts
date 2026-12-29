/**
 * Port of Tone.kt:
 * Tone ala iPhone: bayangan sedikit terangkat, kontras lembut (S-curve),
 * highlight tidak pecah, warna "vibrant" (warna kulit dilindungi), sedikit hangat.
 * 0 = mati, 1 = iPhone (iOS), 2 = VIVID (GCam), 3 = LOG 2 (Apple Log 2 Restore).
 */

function rawCurve(x: number, lv: number): number {
  if (lv === 3) {
    // Apple Log 2 Restore: lifted matte charcoal shadows + creamy highlight roll-off
    let y = Math.pow(x, 0.90);
    const s = y * y * (3 - 2 * y);
    y += 0.22 * (s - y);
    // Soft highlight knee starting early (0.72) so direct night flash skin never clips
    if (y > 0.72) {
      const t = (y - 0.72) / 0.28;
      y = 0.72 + 0.28 * (t - 0.26 * t * t);
    }
    // Matte charcoal shadow floor (classic Log-to-Rec.709 filmic toe)
    return 0.055 + 0.945 * y;
  }

  const g = lv === 2 ? 0.88 : 0.94;
  const sc = lv === 2 ? 0.42 : 0.30;
  let y = Math.pow(x, g);
  const s = y * y * (3 - 2 * y);
  y += sc * (s - y);
  if (y > 0.85) {
    const t = (y - 0.85) / 0.15;
    y = 0.85 + 0.15 * (t - 0.1 * t * t);
  }
  return y;
}

function buildCurves(): Float32Array[] {
  const out: Float32Array[] = [];
  for (let lv = 0; lv <= 3; lv++) {
    const l = lv === 0 ? 1 : lv;
    const white = rawCurve(1, l);
    const arr = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const v = rawCurve(i / 255, l) / white;
      arr[i] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
    out.push(arr);
  }
  return out;
}

const CURVES = buildCurves();

function clamp8(v: number): number {
  const i = (v * 255 + 0.5) | 0;
  return i < 0 ? 0 : i > 255 ? 255 : i;
}

export function tonePixel(
  ri: number,
  gi: number,
  bi: number,
  lv: number
): [number, number, number] {
  const clampedLv = lv < 0 ? 0 : lv > 3 ? 3 : lv;
  const cv = CURVES[clampedLv];
  let r = cv[ri];
  let g = cv[gi];
  let b = cv[bi];

  const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
  const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
  const sat = mx > 1e-4 ? (mx - mn) / mx : 0;

  const isSkin = r >= g && g >= b && sat >= 0.12 && sat <= 0.65;

  let boost =
    clampedLv === 2
      ? 0.42 * (1 - sat) + 0.12
      : clampedLv === 3
        ? isSkin
          ? 0.02
          : -0.09 // Restrained filmic color while keeping skin lifelike
        : 0.20 * (1 - sat) + 0.05;

  // lindungi warna kulit
  if (clampedLv !== 3 && isSkin) {
    boost *= 0.5;
  }

  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  r = l + (r - l) * (1 + boost);
  g = l + (g - l) * (1 + boost);
  b = l + (b - l) * (1 + boost);

  if (clampedLv === 3) {
    // Apple Log 2 Restore: cool-neutral charcoal shadows + warm-peach flash midtones/highlights
    const lm = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const sw = Math.max(0, 0.52 - lm) * 1.9;
    const hw = Math.max(0, lm - 0.45) * 1.6;
    r += hw * 0.022 - sw * 0.010;
    g += hw * 0.008 + sw * 0.002;
    b += sw * 0.016 - hw * 0.014;
  } else if (clampedLv !== 2) {
    r *= 1.012;
    b *= 0.988;
  }

  return [clamp8(r), clamp8(g), clamp8(b)];
}

export function applyToneToImageData(img: ImageData, lv: number): void {
  if (lv <= 0) return;
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = tonePixel(data[i], data[i + 1], data[i + 2], lv);
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
}

/** Approximation CSS filter for low-latency live preview feedback & Live Photo clip recording */
export function getPreviewToneFilter(toneLevel: number, isCinema: boolean): string {
  if (isCinema || toneLevel === 3) {
    // Apple Log 2 Restore live preview & clip look: lifted matte shadows, soft contrast, natural warm filmic tone
    return 'contrast(0.95) saturate(0.90) brightness(1.07) sepia(0.05)';
  }
  if (toneLevel === 1) {
    return 'contrast(1.07) saturate(1.12) sepia(0.05) brightness(1.02)';
  }
  if (toneLevel === 2) {
    return 'contrast(1.16) saturate(1.30) brightness(1.03)';
  }
  return 'none';
}
