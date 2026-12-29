/**
 * Port of Stacker.kt:
 * Penggabungan multi-frame ala HDR+: sejajarkan beberapa foto beruntun lalu
 * rata-ratakan dengan penolakan "ghost" -> noise turun, detail & rentang dinamis naik.
 */

interface SmallFrame {
  w: number;
  h: number;
  y: Uint8Array;
}

function lumaOf(r: number, g: number, b: number): number {
  return (r * 54 + g * 183 + b * 19) >> 8;
}

function makeSmall(img: ImageData, factor = 4): SmallFrame {
  const sw = Math.max(16, Math.floor(img.width / factor));
  const sh = Math.max(16, Math.floor(img.height / factor));
  const yArr = new Uint8Array(sw * sh);
  const src = img.data;
  const w = img.width;

  for (let sy = 0; sy < sh; sy++) {
    const oy = sy * factor;
    for (let sx = 0; sx < sw; sx++) {
      const ox = sx * factor;
      const p = (oy * w + ox) * 4;
      yArr[sy * sw + sx] = lumaOf(src[p], src[p + 1], src[p + 2]);
    }
  }
  return { w: sw, h: sh, y: yArr };
}

function sharpness(s: SmallFrame): number {
  let acc = 0;
  for (let y = 2; y < s.h - 2; y += 2) {
    for (let x = 2; x < s.w - 2; x += 2) {
      const i = y * s.w + x;
      const c = s.y[i];
      acc += Math.abs(4 * c - s.y[i - 1] - s.y[i + 1] - s.y[i - s.w] - s.y[i + s.w]);
    }
  }
  return acc;
}

function coarseAlign(ref: SmallFrame, f: SmallFrame, r = 8): [number, number] {
  let best = Number.MAX_SAFE_INTEGER;
  let bx = 0;
  let by = 0;
  const m = r + 2;

  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      let sad = 0;
      for (let y = m; y < ref.h - m; y += 3) {
        const ro = y * ref.w;
        const fo = (y + dy) * f.w + dx;
        for (let x = m; x < ref.w - m; x += 3) {
          sad += Math.abs(ref.y[ro + x] - f.y[fo + x]);
        }
      }
      sad += (Math.abs(dx) + Math.abs(dy)) * 40;
      if (sad < best) {
        best = sad;
        bx = dx;
        by = dy;
      }
    }
  }
  return [bx, by];
}

function refineAlign(
  ref: ImageData,
  cur: ImageData,
  cx: number,
  cy: number
): [number, number] | null {
  const w = ref.width;
  const h = ref.height;
  const patch = Math.min(256, Math.floor(Math.min(w, h) * 0.4));
  const m = 5;
  if (w < patch + 2 * m || h < patch + 2 * m) return [cx, cy];

  const px = Math.floor((w - patch) / 2);
  const py = Math.floor((h - patch) / 2);
  if (
    px + cx - m < 0 ||
    py + cy - m < 0 ||
    px + cx + patch + m > w ||
    py + cy + patch + m > h
  ) {
    return [cx, cy];
  }

  let best = Number.MAX_SAFE_INTEGER;
  let bx = 0;
  let by = 0;
  const a = ref.data;
  const b = cur.data;

  for (let fy = -m; fy <= m; fy++) {
    for (let fx = -m; fx <= m; fx++) {
      let sad = 0;
      for (let j = 0; j < patch; j += 3) {
        const ay = py + j;
        const byRow = py + cy + j + fy;
        for (let i = 0; i < patch; i += 3) {
          const ap = (ay * w + (px + i)) * 4;
          const bp = (byRow * w + (px + cx + i + fx)) * 4;
          const la = lumaOf(a[ap], a[ap + 1], a[ap + 2]);
          const lb = lumaOf(b[bp], b[bp + 1], b[bp + 2]);
          sad += Math.abs(la - lb);
        }
      }
      if (sad < best) {
        best = sad;
        bx = fx;
        by = fy;
      }
    }
  }

  return [cx + bx, cy + by];
}

export function mergeFrames(frames: ImageData[]): ImageData | null {
  if (frames.length < 2) return null;
  const w = frames[0].width;
  const h = frames[0].height;
  if (w < 64 || h < 64) return null;

  const smalls = frames.map((f) => makeSmall(f, 4));
  const order = frames
    .map((_, i) => i)
    .filter((i) => frames[i].width === w && frames[i].height === h)
    .sort((a, b) => sharpness(smalls[b]) - sharpness(smalls[a]));

  if (order.length < 2) return null;

  const refIdx = order[0];
  const ref = frames[refIdx];
  const refSmall = smalls[refIdx];

  const aligned: Array<{ data: Uint8ClampedArray; dx: number; dy: number }> = [];
  for (let k = 1; k < order.length; k++) {
    const idx = order[k];
    const [cx, cy] = coarseAlign(refSmall, smalls[idx], 8);
    const refined = refineAlign(ref, frames[idx], cx * 4, cy * 4);
    if (refined) {
      aligned.push({ data: frames[idx].data, dx: refined[0], dy: refined[1] });
    }
  }

  if (aligned.length === 0) return null;

  const out = new ImageData(w, h);
  const res = out.data;
  const refData = ref.data;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p0 = (y * w + x) * 4;
      const r0 = refData[p0];
      const g0 = refData[p0 + 1];
      const b0 = refData[p0 + 2];
      const l0 = lumaOf(r0, g0, b0);

      let sr = r0 * 16;
      let sg = g0 * 16;
      let sb = b0 * 16;
      let sw = 16;

      for (let k = 0; k < aligned.length; k++) {
        const item = aligned[k];
        const sx = Math.max(0, Math.min(w - 1, x + item.dx));
        const sy = Math.max(0, Math.min(h - 1, y + item.dy));
        const p = (sy * w + sx) * 4;
        const rr = item.data[p];
        const gg = item.data[p + 1];
        const bb = item.data[p + 2];
        const d = Math.abs(lumaOf(rr, gg, bb) - l0);
        const wt = d < 12 ? 16 : d < 40 ? ((40 - d) * 16) / 28 : 0;
        if (wt > 0) {
          sr += rr * wt;
          sg += gg * wt;
          sb += bb * wt;
          sw += wt;
        }
      }

      res[p0] = (sr / sw) | 0;
      res[p0 + 1] = (sg / sw) | 0;
      res[p0 + 2] = (sb / sw) | 0;
      res[p0 + 3] = 255;
    }
  }

  return out;
}
