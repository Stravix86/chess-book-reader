/**
 * Grayscale image helpers for the diagram scanner.
 * Values are floats in 0..255 after paper normalization (paper = 255).
 */

export interface Img {
  w: number;
  h: number;
  g: Float32Array;
  ii: Float64Array; // integral image, (w+1)*(h+1)
}

export function makeImg(w: number, h: number, g: Float32Array): Img {
  const W = w + 1;
  const ii = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += g[y * w + x];
      ii[(y + 1) * W + x + 1] = ii[y * W + x + 1] + row;
    }
  }
  return { w, h, g, ii };
}

/** RGBA → luminance; transparent pixels count as paper. */
export function toGray(data: Uint8ClampedArray, w: number, h: number) {
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) {
    const a = data[p + 3] / 255;
    const l = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    g[i] = l * a + 255 * (1 - a);
  }
  return g;
}

/**
 * Flatten the paper: estimate the local paper brightness (bright envelope over
 * ~160 px neighbourhoods, which always include some light square or margin) and
 * divide it out. Grey/yellowed scans and uneven lighting become white paper.
 */
export function normalizePaper(g: Float32Array, w: number, h: number): Float32Array {
  const B = 32;
  const bw = Math.ceil(w / B);
  const bh = Math.ceil(h / B);
  // 92nd percentile per block (robust to specks)
  const blk = new Float32Array(bw * bh);
  const hist = new Uint32Array(64);
  for (let by = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++) {
      hist.fill(0);
      let n = 0;
      const y1 = Math.min(h, (by + 1) * B);
      const x1 = Math.min(w, (bx + 1) * B);
      for (let y = by * B; y < y1; y += 2)
        for (let x = bx * B; x < x1; x += 2) {
          hist[Math.min(63, g[y * w + x] >> 2)]++;
          n++;
        }
      let acc = 0;
      let k = 63;
      for (; k > 0; k--) {
        acc += hist[k];
        if (acc >= n * 0.08) break;
      }
      blk[by * bw + bx] = k * 4 + 2;
    }
  // max over a 5×5 block neighbourhood, then smooth
  const R = 2;
  const mx = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++) {
      let m = 0;
      for (let dy = -R; dy <= R; dy++)
        for (let dx = -R; dx <= R; dx++) {
          const yy = by + dy;
          const xx = bx + dx;
          if (yy < 0 || xx < 0 || yy >= bh || xx >= bw) continue;
          m = Math.max(m, blk[yy * bw + xx]);
        }
      mx[by * bw + bx] = m;
    }
  const sm = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++) {
      let s = 0;
      let c = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const yy = by + dy;
          const xx = bx + dx;
          if (yy < 0 || xx < 0 || yy >= bh || xx >= bw) continue;
          s += mx[yy * bw + xx];
          c++;
        }
      sm[by * bw + bx] = Math.max(60, s / c);
    }
  // global paper level: if the whole image is a board crop, don't over-brighten dark
  // regions — never scale by more than the brightest paper estimate allows
  let top = 0;
  for (const v of sm) top = Math.max(top, v);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(bh - 1.001, Math.max(0, y / B - 0.5));
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(bw - 1.001, Math.max(0, x / B - 0.5));
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const a = sm[y0 * bw + x0];
      const b = sm[y0 * bw + x0 + 1] ?? a;
      const c = sm[(y0 + 1) * bw + x0] ?? a;
      const d = sm[(y0 + 1) * bw + x0 + 1] ?? a;
      let bg = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
      bg = Math.max(bg, top * 0.6);
      out[y * w + x] = Math.min(255, (g[y * w + x] * 255) / bg);
    }
  }
  return out;
}

export function rectMean(img: Img, x0: number, y0: number, x1: number, y1: number) {
  x0 = Math.max(0, Math.min(img.w, Math.round(x0)));
  x1 = Math.max(0, Math.min(img.w, Math.round(x1)));
  y0 = Math.max(0, Math.min(img.h, Math.round(y0)));
  y1 = Math.max(0, Math.min(img.h, Math.round(y1)));
  if (x1 <= x0) x1 = Math.min(img.w, x0 + 1);
  if (y1 <= y0) y1 = Math.min(img.h, y0 + 1);
  const W = img.w + 1;
  const s = img.ii[y1 * W + x1] - img.ii[y0 * W + x1] - img.ii[y1 * W + x0] + img.ii[y0 * W + x0];
  return s / ((x1 - x0) * (y1 - y0) || 1);
}

export function bilinear(img: Img, x: number, y: number) {
  if (x < 0) x = 0;
  if (y < 0) y = 0;
  if (x > img.w - 1) x = img.w - 1;
  if (y > img.h - 1) y = img.h - 1;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(img.w - 1, x0 + 1);
  const y1 = Math.min(img.h - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;
  const g = img.g;
  const w = img.w;
  return (g[y0 * w + x0] * (1 - tx) + g[y0 * w + x1] * tx) * (1 - ty) + (g[y1 * w + x0] * (1 - tx) + g[y1 * w + x1] * tx) * ty;
}

/**
 * Crop a region, rotating it by `angle` (radians, about the region centre) so a
 * slightly skewed board becomes axis-aligned.
 */
export function cropRotated(img: Img, x0: number, y0: number, w: number, h: number, angle: number): Img {
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  const out = new Float32Array(w * h);
  const cx = x0 + w / 2;
  const cy = y0 + h / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - w / 2;
      const dy = y + 0.5 - h / 2;
      const sx = cx + dx * cos - dy * sin - 0.5;
      const sy = cy + dx * sin + dy * cos - 0.5;
      out[y * w + x] = sx < -1 || sy < -1 || sx > img.w || sy > img.h ? 255 : bilinear(img, sx, sy);
    }
  return makeImg(w, h, out);
}

/** Separable box blur of a w×h float image. */
export function boxBlur2(src: Float32Array, w: number, h: number, r: number) {
  if (r <= 0) return src.slice();
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    let c = 0;
    for (let x = -r; x < w + r; x++) {
      if (x + r < w) {
        s += src[y * w + x + r];
        c++;
      }
      if (x - r - 1 >= 0) {
        s -= src[y * w + x - r - 1];
        c--;
      }
      if (x >= 0 && x < w) tmp[y * w + x] = s / c;
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    let c = 0;
    for (let y = -r; y < h + r; y++) {
      if (y + r < h) {
        s += tmp[(y + r) * w + x];
        c++;
      }
      if (y - r - 1 >= 0) {
        s -= tmp[(y - r - 1) * w + x];
        c--;
      }
      if (y >= 0 && y < h) out[y * w + x] = s / c;
    }
  }
  return out;
}

export function percentile(a: ArrayLike<number>, p: number) {
  if (!a.length) return 0;
  const s = Array.from(a).sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * s.length)))];
}

export function median(a: number[]) {
  return percentile(a, 0.5);
}
