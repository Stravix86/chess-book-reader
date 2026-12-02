/**
 * Finding boards on a page and fitting their 8×8 grid precisely.
 *
 *  1. Candidates: roughly square connected components of "ink" (dark squares,
 *     frames, pieces) on downsampled masks.
 *  2. Skew: the angle at which the board's edges produce the sharpest projection
 *     profiles (scans are often tilted by a degree or two).
 *  3. Grid: on the deskewed crop, square boundaries are peaks of the gradient
 *     profile; a 9-tooth comb (period = square size) is fitted to them, which
 *     ignores frames, coordinates and pieces.
 *  4. Verification: light and dark squares must alternate.
 */
import { cropRotated, makeImg, rectMean, boxBlur2, median, type Img } from './image';

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Connected components on a downsampled ink mask (any dark pixel in an f×f block). */
export function componentBoxes(img: Img, f: number, thr: number): Box[] {
  const w = Math.ceil(img.w / f);
  const h = Math.ceil(img.h / f);
  const m = new Uint8Array(w * h);
  for (let y = 0; y < img.h; y++) {
    const yy = (y / f) | 0;
    for (let x = 0; x < img.w; x++) if (img.g[y * img.w + x] < thr) m[yy * w + ((x / f) | 0)] = 1;
  }
  const labels = new Int32Array(w * h);
  const parent: number[] = [0];
  const find = (a: number) => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  let next = 1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!m[i]) continue;
      let l = 0;
      const nb = [x > 0 ? labels[i - 1] : 0, y > 0 ? labels[i - w] : 0, y > 0 && x > 0 ? labels[i - w - 1] : 0, y > 0 && x < w - 1 ? labels[i - w + 1] : 0];
      for (const n of nb) {
        if (!n) continue;
        if (!l) l = find(n);
        else {
          const a = find(l);
          const b = find(n);
          if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
          l = Math.min(a, b);
        }
      }
      if (!l) {
        l = next++;
        parent.push(l);
      }
      labels[i] = l;
    }
  const boxes = new Map<number, Box & { n: number }>();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const l0 = labels[y * w + x];
      if (!l0) continue;
      const l = find(l0);
      const b = boxes.get(l);
      if (!b) boxes.set(l, { x0: x, y0: y, x1: x, y1: y, n: 1 });
      else {
        if (x < b.x0) b.x0 = x;
        if (x > b.x1) b.x1 = x;
        if (y < b.y0) b.y0 = y;
        if (y > b.y1) b.y1 = y;
        b.n++;
      }
    }
  const minSide = Math.max(56, 0.06 * Math.min(img.w, img.h)) / f;
  const out: Box[] = [];
  for (const b of boxes.values()) {
    const bw = b.x1 - b.x0 + 1;
    const bh = b.y1 - b.y0 + 1;
    if (bw < minSide || bh < minSide) continue;
    const ar = bw / bh;
    if (ar < 0.75 || ar > 1.33) continue;
    if (b.n < 0.05 * bw * bh) continue;
    out.push({ x0: b.x0 * f, y0: b.y0 * f, x1: Math.min(img.w, (b.x1 + 1) * f), y1: Math.min(img.h, (b.y1 + 1) * f) });
  }
  return out;
}

// ---------------------------------------------------------------- skew

/** Board tilt in radians, from projection-profile sharpness of gradient maps. */
export function estimateSkew(img: Img): number {
  // work on a ≤ 360 px copy
  const k = Math.max(1, Math.ceil(Math.max(img.w, img.h) / 360));
  const w = Math.floor(img.w / k);
  const h = Math.floor(img.h / k);
  if (w < 24 || h < 24) return 0;
  const s = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) s[y * w + x] = rectMean(img, x * k, y * k, x * k + k, y * k + k);
  const b = boxBlur2(s, w, h, 1);
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      gx[i] = Math.abs(b[i + 1] - b[i - 1]);
      gy[i] = Math.abs(b[i + w] - b[i - w]);
    }
  const D = Math.ceil(Math.hypot(w, h)) + 4;
  const sharp = (a: number) => {
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const px = new Float32Array(D * 2);
    const py = new Float32Array(D * 2);
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const u = x * ca + y * sa + D;
        const v = -x * sa + y * ca + D;
        if (gx[i] > 2) px[u | 0] += gx[i];
        if (gy[i] > 2) py[v | 0] += gy[i];
      }
    let e = 0;
    for (let i = 0; i < px.length; i++) e += px[i] * px[i] + py[i] * py[i];
    return e;
  };
  const deg = Math.PI / 180;
  let best = 0;
  let bestE = sharp(0);
  for (let a = -4; a <= 4.001; a += 0.25) {
    if (Math.abs(a) < 1e-6) continue;
    const e = sharp(a * deg);
    if (e > bestE) {
      bestE = e;
      best = a;
    }
  }
  for (let a = best - 0.2; a <= best + 0.2001; a += 0.05) {
    const e = sharp(a * deg);
    if (e > bestE * 1.0005) {
      bestE = e;
      best = a;
    }
  }
  // tiny angles are noise; don't resample for them
  return Math.abs(best) < 0.15 ? 0 : best * deg;
}

// ---------------------------------------------------------------- grid

export interface GridScore {
  score: number;
  contrast: number; // light - dark (negative = parity flipped)
  consistency: number;
  L: number;
  D: number;
}

function cornerBg(img: Img, x: number, y: number, cw: number, ch: number) {
  const ix = 0.1 * cw;
  const iy = 0.1 * ch;
  const pw = 0.16 * cw;
  const ph = 0.16 * ch;
  const v = [
    rectMean(img, x + ix, y + iy, x + ix + pw, y + iy + ph),
    rectMean(img, x + cw - ix - pw, y + iy, x + cw - ix, y + iy + ph),
    rectMean(img, x + ix, y + ch - iy - ph, x + ix + pw, y + ch - iy),
    rectMean(img, x + cw - ix - pw, y + ch - iy - ph, x + cw - ix, y + ch - iy),
  ].sort((a, b) => a - b);
  return (v[1] + v[2]) / 2;
}

export function gridScore(img: Img, x: number, y: number, cw: number, ch: number): GridScore {
  const light: number[] = [];
  const dark: number[] = [];
  const all: number[] = [];
  for (let r = 0; r < 8; r++)
    for (let f = 0; f < 8; f++) {
      const v = cornerBg(img, x + f * cw, y + r * ch, cw, ch);
      all.push(v);
      ((r + f) % 2 === 0 ? light : dark).push(v);
    }
  const L = median(light);
  const D = median(dark);
  const contrast = L - D;
  const mid = (L + D) / 2;
  let ok = 0;
  for (let i = 0; i < 64; i++) {
    const isLight = ((i >> 3) + (i & 7)) % 2 === 0;
    const v = all[i];
    if (contrast >= 0 ? (isLight ? v > mid : v < mid) : isLight ? v < mid : v > mid) ok++;
  }
  const consistency = ok / 64;
  return { score: Math.abs(contrast) * consistency * consistency, contrast, consistency, L, D };
}

/**
 * Edge-strength profiles along x and y: |mean of the δ pixels after − mean of the
 * δ pixels before|, summed over the other axis. A square boundary gives a sharp
 * triangular peak exactly on the edge; hatching finer than δ averages out.
 */
export function profiles(img: Img, delta: number) {
  const { w, h, g } = img;
  const d = Math.max(1, Math.round(delta));
  const px = new Float32Array(w);
  const py = new Float32Array(h);
  const c = new Float64Array(Math.max(w, h) + 1);
  for (let y = 0; y < h; y++) {
    c[0] = 0;
    for (let x = 0; x < w; x++) c[x + 1] = c[x] + g[y * w + x];
    for (let x = d; x <= w - d; x++) px[x] += Math.abs(c[x + d] - 2 * c[x] + c[x - d]) / d;
  }
  for (let x = 0; x < w; x++) {
    c[0] = 0;
    for (let y = 0; y < h; y++) c[y + 1] = c[y] + g[y * w + x];
    for (let y = d; y <= h - d; y++) py[y] += Math.abs(c[y + d] - 2 * c[y] + c[y - d]) / d;
  }
  return { px, py };
}

function sampleProfile(p: Float32Array, x: number) {
  if (x < 0 || x > p.length - 1) return 0;
  const i = Math.floor(x);
  const t = x - i;
  // peaks may fall between samples: take the larger neighbour
  const a = p[i];
  const b = p[Math.min(p.length - 1, i + 1)];
  return Math.max(a * (1 - t) + b * t, t < 0.5 ? a : b);
}

interface Comb {
  start: number;
  period: number;
  score: number;
}

/** Best 9-line combs (square boundaries) along one profile. */
export function fitComb(p: Float32Array, estPeriod: number, lo: number, hi: number): Comb[] {
  const n = p.length;
  // normalise so the comb contrast is comparable across periods
  let mean = 0;
  for (const v of p) mean += v;
  mean /= n || 1;
  const out: Comb[] = [];
  const pStep = Math.max(0.05, estPeriod / 400);
  for (let period = estPeriod * lo; period <= estPeriod * hi; period += pStep) {
    let best: Comb | null = null;
    for (let s = 0; s + period * 8 <= n - 1; s += 0.25) {
      let on = 0;
      let off = 0;
      for (let k = 0; k <= 8; k++) on += sampleProfile(p, s + k * period);
      for (let k = 0; k < 8; k++) off += sampleProfile(p, s + (k + 0.5) * period);
      // inner boundaries matter most: board edges may be invisible on light squares
      const score = on / 9 - off / 8;
      if (!best || score > best.score) best = { start: s, period, score };
    }
    if (best) out.push({ ...best, score: best.score / (mean || 1) });
  }
  out.sort((a, b) => b.score - a.score);
  // keep a few distinct hypotheses
  const keep: Comb[] = [];
  for (const c of out) {
    if (keep.some((k) => Math.abs(k.period - c.period) < estPeriod * 0.03 && Math.abs(k.start - c.start) < estPeriod * 0.2)) continue;
    keep.push(c);
    if (keep.length >= 4) break;
  }
  return keep;
}

export interface BoardFit {
  crop: Img; // deskewed crop the grid lives in
  ox: number; // crop origin in page coords (before rotation, top-left of region)
  oy: number;
  angle: number;
  x: number; // grid origin inside the crop
  y: number;
  cw: number; // square width / height in crop px
  ch: number;
  g: GridScore;
  /** page-space axis-aligned bounding box of the playing area */
  page: Box;
}

/** Fit the board grid inside a candidate region. Returns null if it isn't a board. */
export function fitBoard(page: Img, cand: Box): BoardFit | null {
  const bw = cand.x1 - cand.x0;
  const bh = cand.y1 - cand.y0;
  const pad = Math.round(Math.max(bw, bh) * 0.06) + 2;
  const rx = Math.max(0, cand.x0 - pad);
  const ry = Math.max(0, cand.y0 - pad);
  const rw = Math.min(page.w, cand.x1 + pad) - rx;
  const rh = Math.min(page.h, cand.y1 + pad) - ry;
  let crop = cropRotated(page, rx, ry, rw, rh, 0);
  const angle = estimateSkew(crop);
  if (angle) crop = cropRotated(page, rx, ry, rw, rh, angle);

  const est = Math.min(bw, bh) / 8;
  const { px, py } = profiles(crop, Math.max(2, est / 6));
  // the candidate box may include coordinates/frames (smaller squares) or miss a
  // light edge row (larger squares)
  const cx = fitComb(px, est, 0.74, 1.12);
  const cy = fitComb(py, est, 0.74, 1.12);
  let best: { x: number; y: number; cw: number; ch: number; g: GridScore; s: number } | null = null;
  for (const a of cx)
    for (const b of cy) {
      if (Math.abs(a.period - b.period) > Math.max(a.period, b.period) * 0.12) continue;
      const g = gridScore(crop, a.start, b.start, a.period, b.period);
      const s = g.score * (a.score + b.score);
      if (!best || s > best.s) best = { x: a.start, y: b.start, cw: a.period, ch: b.period, g, s };
    }
  if (!best) return null;
  if (best.g.consistency < 0.8 || Math.abs(best.g.contrast) < 10) return null;
  // the outer comb teeth often lock onto the frame line around the board instead of the
  // playing area's own edge: move such edges to the inner side of the line
  const snapped = snapToFrame(crop, best.x, best.y, best.cw, best.ch, 0.55 * Math.min(best.g.L, best.g.D));
  if (snapped) {
    const g = gridScore(crop, snapped.x, snapped.y, snapped.cw, snapped.ch);
    if (g.consistency >= best.g.consistency - 0.02) best = { ...best, ...snapped, g };
  }
  // page-space bounding box of the grid (rotate the 4 corners back)
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const corners = [
    [best.x, best.y],
    [best.x + 8 * best.cw, best.y],
    [best.x, best.y + 8 * best.ch],
    [best.x + 8 * best.cw, best.y + 8 * best.ch],
  ].map(([x, y]) => {
    const dx = x - rw / 2;
    const dy = y - rh / 2;
    return [rx + rw / 2 + dx * cos - dy * sin, ry + rh / 2 + dx * sin + dy * cos];
  });
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  return {
    crop,
    ox: rx,
    oy: ry,
    angle,
    x: best.x,
    y: best.y,
    cw: best.cw,
    ch: best.ch,
    g: best.g,
    page: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
  };
}

function snapToFrame(img: Img, x: number, y: number, cw: number, ch: number, lineMax: number) {
  if (lineMax < 20) return null;
  // a frame line is dark on average AND either dark nearly everywhere along the board or
  // one long unbroken run (a thin anti-aliased line). A row of piece bases can be as dark
  // on average but is broken up between the pieces. Returns 0 for a line, else 255.
  const thr = (lineMax / 0.55) * 0.75;
  const scan = (get: (k: number) => number, from: number, to: number) => {
    let run = 0;
    let best = 0;
    let gap = 0;
    let n = 0;
    let sum = 0;
    let dark = 0;
    for (let k = Math.round(from); k < to; k++) {
      const v = get(k);
      if (v < 0) continue;
      n++;
      sum += v;
      if (v < lineMax) dark++;
      if (v < thr) {
        run += gap + 1;
        gap = 0;
      } else if (run && gap < 2) gap++;
      else {
        run = 0;
        gap = 0;
      }
      if (run > best) best = run;
    }
    if (!n || sum / n >= lineMax) return 255;
    return dark >= n * 0.75 || best >= n * 0.6 ? 0 : 255;
  };
  const colMean = (xx: number) =>
    xx < 0 || xx >= img.w ? 255 : scan((yy) => (yy < 0 || yy >= img.h ? -1 : img.g[yy * img.w + xx]), y + ch * 0.5, y + 7.5 * ch);
  const rowMean = (yy: number) =>
    yy < 0 || yy >= img.h ? 255 : scan((xx) => (xx < 0 || xx >= img.w ? -1 : img.g[yy * img.w + xx]), x + cw * 0.5, x + 7.5 * cw);
  // edge at `e`; inside lies in direction `dir`. Returns the inner side of a dark line near e.
  const snap = (e: number, dir: 1 | -1, at: (v: number) => number, period: number) => {
    const r = Math.max(2, Math.round(period * 0.15));
    const e0 = Math.round(e);
    let inner: number | null = null;
    for (let k = -r; k <= r; k++) {
      const v = at(e0 + k);
      if (v >= lineMax) continue;
      if (inner === null || (dir === 1 ? k > inner : k < inner)) inner = k;
    }
    if (inner === null) return e;
    // the line must end before the squares start (not a dark square run)
    if (at(e0 + inner + dir * 2) < lineMax) return e;
    return dir === 1 ? e0 + inner + 1 : e0 + inner;
  };
  const x0 = snap(x, 1, colMean, cw);
  const x1 = snap(x + 8 * cw, -1, colMean, cw);
  const y0 = snap(y, 1, rowMean, ch);
  const y1 = snap(y + 8 * ch, -1, rowMean, ch);
  if (x0 === x && x1 === x + 8 * cw && y0 === y && y1 === y + 8 * ch) return null;
  const ncw = (x1 - x0) / 8;
  const nch = (y1 - y0) / 8;
  if (Math.abs(ncw - cw) > cw * 0.06 || Math.abs(nch - ch) > ch * 0.06) return null;
  return { x: x0, y: y0, cw: ncw, ch: nch };
}

export function iou(a: Box, b: Box) {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const ua = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return inter / (ua || 1);
}

export { makeImg };
