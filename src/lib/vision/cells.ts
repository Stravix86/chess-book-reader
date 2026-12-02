/**
 * Per-square analysis: separate the piece from the square's background and turn
 * it into normalised features (filled silhouette + interior tones).
 *
 * Background models per board:
 *   light squares  – paper (or a pale colour)
 *   dark squares   – a flat tone (grey/colour) or a pattern (hatching/dots)
 * Foreground = pixels that clearly differ from the square's background; the
 * silhouette is everything not reachable from the square's edge through
 * background, so white pieces (outline + paper inside) are filled in.
 */
import { bilinear, boxBlur2, percentile, rectMean, type Img } from './image';

export const M = 24; // canonical feature resolution
export const TH = M - 2; // canonical piece height

export interface CellFeat {
  shape: Float32Array; // M×M filled silhouette, bbox-normalised by height, blurred
  lum: Float32Array; // M×M interior tone 0..1 (NaN outside)
  h: number; // silhouette height / square size
  w: number; // silhouette width / square size
  bottom: number; // silhouette bottom / square size
  area: number; // silhouette area / square area
}

export interface BoardCells {
  feats: (CellFeat | null)[];
  occupied: boolean[];
  /** 0..1, how sure we are about occupied/empty */
  occConf: number[];
  hatched: boolean;
  lightIsEven: boolean;
}

function floodOutside(free: Uint8Array, n: number) {
  const out = new Uint8Array(n * n);
  const stack: number[] = [];
  // seed from the top, left and right edges: piece bases often touch the bottom
  for (let i = 0; i < n; i++) stack.push(i, i * n, i * n + n - 1);
  while (stack.length) {
    const p = stack.pop()!;
    if (out[p] || !free[p]) continue;
    out[p] = 1;
    const x = p % n;
    if (x > 0) stack.push(p - 1);
    if (x < n - 1) stack.push(p + 1);
    if (p >= n) stack.push(p - n);
    if (p < n * (n - 1)) stack.push(p + n);
  }
  return out;
}

export function dilate(m: Uint8Array, n: number, r: number) {
  if (r <= 0) return m;
  const tmp = new Uint8Array(n * n);
  const out = new Uint8Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let v = 0;
      for (let d = -r; d <= r && !v; d++) {
        const xx = x + d;
        if (xx >= 0 && xx < n && m[y * n + xx]) v = 1;
      }
      tmp[y * n + x] = v;
    }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let v = 0;
      for (let d = -r; d <= r && !v; d++) {
        const yy = y + d;
        if (yy >= 0 && yy < n && tmp[yy * n + x]) v = 1;
      }
      out[y * n + x] = v;
    }
  return out;
}

function largestComponent(m: Uint8Array, n: number) {
  const lab = new Int32Array(n * n);
  let best = 0;
  let bestSize = 0;
  let next = 0;
  for (let s = 0; s < n * n; s++) {
    if (!m[s] || lab[s]) continue;
    next++;
    let size = 0;
    const stack = [s];
    lab[s] = next;
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const x = p % n;
      const y = (p / n) | 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
          const q = yy * n + xx;
          if (m[q] && !lab[q]) {
            lab[q] = next;
            stack.push(q);
          }
        }
    }
    if (size > bestSize) {
      bestSize = size;
      best = next;
    }
  }
  const out = new Uint8Array(n * n);
  for (let i = 0; i < n * n; i++) out[i] = lab[i] === best && best ? 1 : 0;
  return out;
}

/** Sample a cell into C×C normalised values (0 = ink, 1 = light square tone). */
function sampleCell(img: Img, x: number, y: number, w: number, h: number, C: number, ink: number, L: number) {
  const out = new Float32Array(C * C);
  const sx = w / C;
  const sy = h / C;
  const range = Math.max(1, L - ink);
  const area = sx >= 1.5 && sy >= 1.5; // downsampling: box average; else bilinear
  for (let i = 0; i < C; i++)
    for (let j = 0; j < C; j++) {
      const v = area
        ? rectMean(img, x + j * sx, y + i * sy, x + (j + 1) * sx, y + (i + 1) * sy)
        : bilinear(img, x + (j + 0.5) * sx - 0.5, y + (i + 0.5) * sy - 0.5);
      out[i * C + j] = Math.max(0, Math.min(1.25, (v - ink) / range));
    }
  return out;
}

function normalize(sil: Uint8Array, val: Float32Array | null, C: number, box: { x0: number; y0: number; x1: number; y1: number }) {
  const w = new Float32Array(M * M);
  const wv = new Float32Array(M * M);
  const bh = box.y1 - box.y0;
  const bw = box.x1 - box.x0;
  const k = TH / bh;
  const ox = (M - bw * k) / 2;
  const oy = (M - TH) / 2;
  const SS = 3;
  for (let i = 0; i < M; i++)
    for (let j = 0; j < M; j++) {
      let s = 0;
      let sv = 0;
      for (let si = 0; si < SS; si++)
        for (let sj = 0; sj < SS; sj++) {
          const u = box.x0 + (j + (sj + 0.5) / SS - ox) / k;
          const v = box.y0 + (i + (si + 0.5) / SS - oy) / k;
          if (u < 0 || v < 0 || u >= C || v >= C) continue;
          const q = Math.floor(v) * C + Math.floor(u);
          if (!sil[q]) continue;
          s++;
          if (val) sv += Math.min(1, val[q]);
        }
      w[i * M + j] = s / (SS * SS);
      wv[i * M + j] = sv / (SS * SS);
    }
  const bw2 = boxBlur2(w, M, M, 1);
  if (!val) return bw2;
  const bv2 = boxBlur2(wv, M, M, 1);
  const out = new Float32Array(M * M);
  for (let i = 0; i < M * M; i++) out[i] = bw2[i] > 0.5 ? bv2[i] / bw2[i] : NaN;
  return out;
}

/** Dev hook: receives each square's intermediate masks. */
export const cellDebug: { fn: ((i: number, info: Record<string, unknown>) => void) | null } = { fn: null };

export function erode(m: Uint8Array, C: number, r: number) {
  const inv = new Uint8Array(C * C);
  for (let p = 0; p < C * C; p++) inv[p] = m[p] ? 0 : 1;
  const d = dilate(inv, C, r);
  const out = new Uint8Array(C * C);
  for (let p = 0; p < C * C; p++) out[p] = d[p] ? 0 : 1;
  return out;
}

/** Area of the largest object in a mask once its enclosed holes are filled. */
function solidArea(m: Uint8Array, C: number) {
  const free = new Uint8Array(C * C);
  for (let p = 0; p < C * C; p++) free[p] = m[p] ? 0 : 1;
  const out = floodOutside(free, C);
  const s = new Uint8Array(C * C);
  for (let p = 0; p < C * C; p++) s[p] = out[p] ? 0 : 1;
  const big = largestComponent(s, C);
  let a = 0;
  for (let p = 0; p < C * C; p++) a += big[p];
  return a;
}

function closeMask(m: Uint8Array, C: number, r: number) {
  const grown = dilate(m, C, r);
  const inv = new Uint8Array(C * C);
  for (let p = 0; p < C * C; p++) inv[p] = grown[p] ? 0 : 1;
  const back = dilate(inv, C, r);
  const out = new Uint8Array(C * C);
  for (let p = 0; p < C * C; p++) out[p] = back[p] ? 0 : 1;
  return out;
}

/**
 * Books mark key squares with a cross (×, +) drawn over the square. Such a mark is two
 * straight strokes through one centre: almost all of its (thinned) ink lies on them and
 * both run their whole length. No piece looks like that.
 */
export function isCrossMark(ink: Uint8Array, C: number, r: number) {
  let core = r > 0 ? erode(ink, C, r) : ink;
  // ignore whatever touches the square's edge (frame, the neighbour's pattern)
  const m0 = Math.max(1, Math.round(C * 0.08));
  const inner = new Uint8Array(C * C);
  for (let y = m0; y < C - m0; y++) for (let x = m0; x < C - m0; x++) inner[y * C + x] = core[y * C + x];
  core = largestComponent(inner, C);
  let all = 0;
  for (let p = 0; p < C * C; p++) all += inner[p];
  let n = 0;
  let x0 = C;
  let y0 = C;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < C; y++)
    for (let x = 0; x < C; x++)
      if (core[y * C + x]) {
        n++;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  // the mark is (nearly) all the ink there is, and a sizeable figure
  if (n < 8 || n < all * 0.8 || w < C * 0.3 || h < C * 0.3 || w > C * 0.85 || h > C * 0.85) return false;
  // two strokes, not a solid blob
  if (n > w * h * 0.6) return false;
  if (w > h * 1.45 || h > w * 1.45) return false;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const tol = Math.max(1.6, 0.09 * Math.max(w, h));
  const near = (x: number, y: number, ax: number, ay: number) => {
    // distance from (x,y) to the line through the centre with direction (ax,ay)
    const dx = x - cx;
    const dy = y - cy;
    return Math.abs(dx * ay - dy * ax) / Math.hypot(ax, ay);
  };
  const shapes: [number, number][][] = [
    [
      [w, h],
      [w, -h],
    ],
    [
      [1, 0],
      [0, 1],
    ],
  ];
  for (const lines of shapes) {
    let on = 0;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++)
        if (core[y * C + x] && lines.some(([ax, ay]) => near(x, y, ax, ay) <= tol)) on++;
    if (on < n * 0.88) continue;
    // both strokes present along (nearly) their whole length
    let ok = true;
    for (const [ax, ay] of lines) {
      const len = Math.hypot(ax, ay);
      const ux = ax / len;
      const uy = ay / len;
      const half = Math.abs(ux) * w / 2 + Math.abs(uy) * h / 2;
      let hit = 0;
      const K = 14;
      for (let k = 0; k < K; k++) {
        const t = (-0.85 + (1.7 * k) / (K - 1)) * half;
        const px = Math.round(cx + ux * t);
        const py = Math.round(cy + uy * t);
        let f = false;
        const rr = Math.ceil(tol);
        for (let dy = -rr; dy <= rr && !f; dy++)
          for (let dx = -rr; dx <= rr && !f; dx++) {
            const xx = px + dx;
            const yy = py + dy;
            if (xx >= 0 && yy >= 0 && xx < C && yy < C && core[yy * C + xx]) f = true;
          }
        if (f) hit++;
      }
      if (hit < K * 0.8) ok = false;
    }
    if (ok) return true;
  }
  return false;
}

/**
 * A straight stroke (a dotted or solid line, an arrow's shaft) crossing a square: much
 * longer than it is thick, and thinner than any piece.
 */
export function isStroke(sil: Uint8Array, C: number) {
  const m = strokeShape(sil, C);
  return !!m && m.thick < 0.16 && m.len > m.thick * 2.5 && m.len > 0.4;
}

/**
 * A dotted line drawn across the square (books mark a king's square or a path this way):
 * three or more alike small dots, all the ink there is, in a straight line.
 */
export function isDottedLine(fg: Uint8Array, C: number) {
  const seen = new Uint8Array(C * C);
  const blobs: { n: number; x: number; y: number; edge: boolean; w: number; h: number }[] = [];
  let ink = 0;
  for (let p0 = 0; p0 < C * C; p0++) {
    if (!fg[p0]) continue;
    ink++;
    if (seen[p0]) continue;
    let n = 0;
    let sx = 0;
    let sy = 0;
    let x0 = C;
    let y0 = C;
    let x1 = 0;
    let y1 = 0;
    const st = [p0];
    seen[p0] = 1;
    while (st.length) {
      const p = st.pop()!;
      const x = p % C;
      const y = (p / C) | 0;
      n++;
      sx += x;
      sy += y;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      for (const q of [x > 0 ? p - 1 : -1, x < C - 1 ? p + 1 : -1, p - C, p + C]) {
        if (q < 0 || q >= C * C || seen[q] || !fg[q]) continue;
        seen[q] = 1;
        st.push(q);
      }
    }
    if (n < 4) continue;
    blobs.push({ n, x: sx / n, y: sy / n, edge: x0 === 0 || y0 === 0 || x1 === C - 1 || y1 === C - 1, w: x1 - x0 + 1, h: y1 - y0 + 1 });
  }
  const whole = blobs.filter((b) => !b.edge);
  if (whole.length < 3) return false;
  const sizes = whole.map((b) => b.n).sort((a, b) => a - b);
  const med = sizes[sizes.length >> 1];
  // small, alike, roughly round dots
  if (med > C * C * 0.06 || sizes[sizes.length - 1] > med * 2.5 || sizes[0] < med * 0.4) return false;
  // solid (a dot, not a piece of outline)
  if (whole.some((b) => b.w > b.h * 2.2 || b.h > b.w * 2.2 || b.n < b.w * b.h * 0.5)) return false;
  // the dots are (nearly) all the ink
  const inDots = blobs.reduce((a, b) => a + b.n, 0);
  if (inDots < ink * 0.9) return false;
  // in a straight line
  const mx = whole.reduce((a, b) => a + b.x, 0) / whole.length;
  const my = whole.reduce((a, b) => a + b.y, 0) / whole.length;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const b of whole) {
    xx += (b.x - mx) ** 2;
    yy += (b.y - my) ** 2;
    xy += (b.x - mx) * (b.y - my);
  }
  const th = Math.atan2(2 * xy, xx - yy) / 2;
  const nx = -Math.sin(th);
  const ny = Math.cos(th);
  if (whole.every((b) => Math.abs((b.x - mx) * nx + (b.y - my) * ny) < C * 0.06)) return true;
  // the corner of a dotted square: every dot lines up across or down with another one
  const tol = C * 0.06;
  return whole.every((b) => whole.some((o) => o !== b && (Math.abs(o.x - b.x) < tol || Math.abs(o.y - b.y) < tol)));
}

/** Length and thickness (as fractions of the square) of the bar a silhouette is closest to. */
export function strokeShape(sil: Uint8Array, C: number) {
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let y = 0; y < C; y++)
    for (let x = 0; x < C; x++)
      if (sil[y * C + x]) {
        n++;
        sx += x;
        sy += y;
      }
  if (n < 8) return null;
  const mx = sx / n;
  const my = sy / n;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let y = 0; y < C; y++)
    for (let x = 0; x < C; x++)
      if (sil[y * C + x]) {
        xx += (x - mx) ** 2;
        yy += (y - my) ** 2;
        xy += (x - mx) * (y - my);
      }
  xx /= n;
  yy /= n;
  xy /= n;
  const tr = xx + yy;
  const det = xx * yy - xy * xy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc;
  const l2 = Math.max(0, tr / 2 - disc);
  // a uniform bar of length L and thickness T has variances L²/12 and T²/12
  const len = Math.sqrt(12 * l1) / C;
  const thick = Math.sqrt(12 * l2) / C;
  return { len, thick };
}

export function analyzeBoard(img: Img, x: number, y: number, cw: number, ch: number, Lraw: number, Draw: number, lightIsEven: boolean): BoardCells {
  const c = Math.min(cw, ch);
  const C = Math.max(24, Math.min(64, Math.round(c * 0.92)));
  // ink level: typical value of pixels clearly darker than the dark squares
  const darkPx: number[] = [];
  const stepPx = Math.max(1, Math.floor((8 * c) / 260));
  for (let yy = Math.round(y); yy < y + 8 * ch && yy < img.h; yy += stepPx)
    for (let xx = Math.round(x); xx < x + 8 * cw && xx < img.w; xx += stepPx) {
      const v = img.g[yy * img.w + xx];
      if (v < Math.min(Draw - 40, Lraw - 80)) darkPx.push(v);
    }
  const ink = darkPx.length > 20 ? Math.min(percentile(darkPx, 0.3), Draw - 30) : Math.max(0, Draw - 120);
  const range = Math.max(1, Lraw - ink);
  const Dn = Math.max(0, Math.min(1, (Draw - ink) / range));

  const isLight = (i: number) => (((i >> 3) + (i & 7)) % 2 === 0) === lightIsEven;
  const inset = 0.03;
  const vals: Float32Array[] = [];
  for (let i = 0; i < 64; i++) {
    const r = i >> 3;
    const f = i & 7;
    vals.push(sampleCell(img, x + (f + inset) * cw, y + (r + inset) * ch, cw * (1 - 2 * inset), ch * (1 - 2 * inset), C, ink, Lraw));
  }

  // dark squares: patterned (hatch/dots) or flat? Compare raw vs blurred texture in
  // the corners of each dark square (corners are rarely covered by pieces).
  const tex: number[] = [];
  const bright: number[] = [];
  const darkF: number[] = [];
  const pr = Math.max(1, Math.round(C * 0.08));
  const blurred = vals.map((v) => boxBlur2(v, C, C, pr));
  for (let i = 0; i < 64; i++) {
    if (isLight(i)) continue;
    const v = vals[i];
    const n = Math.max(3, Math.round(C * 0.22));
    for (const [ox, oy] of [
      [1, 1],
      [C - n - 1, 1],
      [1, C - n - 1],
      [C - n - 1, C - n - 1],
    ]) {
      let s = 0;
      let sq = 0;
      for (let yy = oy; yy < oy + n; yy++)
        for (let xx = ox; xx < ox + n; xx++) {
          const q = v[yy * C + xx];
          s += q;
          sq += q * q;
        }
      const m = s / (n * n);
      tex.push(Math.sqrt(Math.max(0, sq / (n * n) - m * m)));
      let br = 0;
      let dk = 0;
      for (let yy = oy; yy < oy + n; yy++)
        for (let xx = ox; xx < ox + n; xx++) {
          const q = v[yy * C + xx];
          if (q > 0.75) br++;
          else if (q < 0.45) dk++;
        }
      bright.push(br / (n * n));
      darkF.push(dk / (n * n));
    }
  }
  // hatched: ink lines with paper between them (both show up in the corners);
  // textured: a pattern too fine for this resolution, sampled as a mottled grey
  const texMed = percentile(tex, 0.5);
  const hatched = texMed > 0.08 && percentile(bright, 0.5) > 0.08 && percentile(darkF, 0.5) > 0.08;
  const textured = !hatched && texMed > 0.05;
  const smoothR = Math.max(1, Math.round(C * 0.04));
  const smooth = textured ? vals.map((v) => boxBlur2(v, C, C, smoothR)) : vals;
  let texDelta = 0;
  if (textured) {
    const sds: number[] = [];
    for (let i = 0; i < 64; i++) {
      if (isLight(i)) continue;
      const v = smooth[i];
      const n = Math.max(3, Math.round(C * 0.22));
      let s0 = 0;
      let sq = 0;
      for (let yy = 1; yy < 1 + n; yy++)
        for (let xx = 1; xx < 1 + n; xx++) {
          s0 += v[yy * C + xx];
          sq += v[yy * C + xx] ** 2;
        }
      const m = s0 / (n * n);
      sds.push(Math.sqrt(Math.max(0, sq / (n * n) - m * m)));
    }
    texDelta = 3.5 * percentile(sds, 0.5);
  }
  // paper noise on light squares decides how faint an outline we can trust
  const lightTex: number[] = [];
  for (let i = 0; i < 64; i++) {
    if (!isLight(i)) continue;
    const v = vals[i];
    const n = Math.max(3, Math.round(C * 0.22));
    for (const [ox, oy] of [
      [1, 1],
      [C - n - 1, 1],
      [1, C - n - 1],
      [C - n - 1, C - n - 1],
    ]) {
      let s0 = 0;
      let sq = 0;
      for (let yy = oy; yy < oy + n; yy++)
        for (let xx = ox; xx < ox + n; xx++) {
          const q = v[yy * C + xx];
          s0 += q;
          sq += q * q;
        }
      const m = s0 / (n * n);
      lightTex.push(Math.sqrt(Math.max(0, sq / (n * n) - m * m)));
    }
  }
  const weakT = Math.max(0.6, Math.min(0.84, 0.96 - 5 * percentile(lightTex, 0.5)));
  // how strong an opening the hatching needs: the smallest radius that erases the ink of
  // (mostly empty) dark squares. Anything stronger also erases thin parts of pieces
  // (a bishop's base, a knight's mane).
  let hatchR = Math.max(1, Math.round(C * 0.05));
  if (hatched) {
    const maxR = Math.max(1, Math.round(C * 0.07));
    const darkIdx: number[] = [];
    for (let i = 0; i < 64; i++) if (!isLight(i)) darkIdx.push(i);
    for (let r = 1; r <= maxR; r++) {
      const left: number[] = [];
      for (const i of darkIdx) {
        const v = vals[i];
        const ink = new Uint8Array(C * C);
        let n = 0;
        for (let p = 0; p < C * C; p++) if (v[p] < 0.6) {
          ink[p] = 1;
          n++;
        }
        if (!n) continue;
        const er = erode(ink, C, r);
        let k = 0;
        for (let p = 0; p < C * C; p++) k += er[p];
        left.push(k / n);
      }
      if (left.length && percentile(left, 0.25) < 0.03) {
        hatchR = r;
        break;
      }
    }
  }

  const feats: (CellFeat | null)[] = [];
  const occupied: boolean[] = [];
  const occConf: number[] = [];
  for (let i = 0; i < 64; i++) {
    const light = isLight(i);
    const g = vals[i];
    const bgTone = light ? 1 : Dn;
    // foreground: clearly different from the square's own background
    let fg: Uint8Array = new Uint8Array(C * C);
    if (light) {
      // hysteresis: clear ink, plus fainter ink connected to it (thin anti-aliased
      // outlines of white pieces are often lighter than the 0.6 cut)
      const stack: number[] = [];
      for (let p = 0; p < C * C; p++)
        if (g[p] < 0.6) {
          fg[p] = 1;
          stack.push(p);
        }
      while (stack.length) {
        const p = stack.pop()!;
        const x0 = p % C;
        const y0 = (p / C) | 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x0 + dx;
            const yy = y0 + dy;
            if (xx < 0 || yy < 0 || xx >= C || yy >= C) continue;
            const q = yy * C + xx;
            if (!fg[q] && g[q] < weakT) {
              fg[q] = 1;
              stack.push(q);
            }
          }
      }
    } else if (hatched) {
      for (let p = 0; p < C * C; p++) fg[p] = g[p] < 0.6 ? 1 : 0;
    } else {
      const delta = Math.max(0.1, Math.min(Dn, 1.05 - Dn) * 0.5, texDelta);
      const src = smooth[i];
      for (let p = 0; p < C * C; p++) fg[p] = Math.abs(src[p] - bgTone) > delta ? 1 : 0;
      // a piece's outline can blur into a flat dark square's tone, leaving its fill as
      // separate islands: a closing joins them into one silhouette again
      // (only when the foreground really is in pieces)
      let total = 0;
      let main = 0;
      const big = largestComponent(fg, C);
      for (let p = 0; p < C * C; p++) {
        total += fg[p];
        main += big[p];
      }
      if (total > C * C * 0.03 && main < total * 0.6) fg = closeMask(fg, C, Math.max(1, Math.round(C * 0.05)));
    }
    const fgRaw = fg;
    // close hairline gaps in outlines so paper inside white pieces stays enclosed
    if (light && C >= 34) {
      // closing hairline gaps keeps the paper inside a white piece enclosed, but it can
      // also close the notches of a small piece (a queen's crown): keep the plain
      // silhouette when it is intact, the dilated one when the inside leaked out
      const grown = dilate(fg, C, 1);
      const plain = solidArea(fg, C);
      const closed = solidArea(grown, C);
      if (plain < closed * 0.8) fg = grown;
    }
    const free = new Uint8Array(C * C);
    for (let p = 0; p < C * C; p++) free[p] = fg[p] ? 0 : 1;
    let outside = floodOutside(free, C);
    if (!light && hatched && C >= 40) {
      // paper between hatch lines can be cut off from the square's edges (by a piece, a
      // line drawn over the board): such channels are thin and lie right next to other
      // hatching paper. The inside of a white piece is thicker, and the white details
      // inside a black piece lie behind the piece's own outline.
      const enclosed = new Uint8Array(C * C);
      for (let p = 0; p < C * C; p++) enclosed[p] = free[p] && !outside[p] ? 1 : 0;
      const core = erode(enclosed, C, Math.max(1, Math.round(C * 0.04)));
      const thick = new Uint8Array(C * C);
      const stack: number[] = [];
      for (let p = 0; p < C * C; p++) if (core[p]) stack.push(p);
      while (stack.length) {
        const p = stack.pop()!;
        if (thick[p] || !enclosed[p]) continue;
        thick[p] = 1;
        const x = p % C;
        if (x > 0) stack.push(p - 1);
        if (x < C - 1) stack.push(p + 1);
        if (p >= C) stack.push(p - C);
        if (p < C * (C - 1)) stack.push(p + C);
      }
      // thin channels, as components
      const comp = new Int32Array(C * C).fill(-1);
      const comps: number[][] = [];
      for (let p0 = 0; p0 < C * C; p0++) {
        if (!enclosed[p0] || thick[p0] || comp[p0] >= 0) continue;
        const id = comps.length;
        const list: number[] = [];
        const st = [p0];
        comp[p0] = id;
        while (st.length) {
          const p = st.pop()!;
          list.push(p);
          const x = p % C;
          for (const q of [x > 0 ? p - 1 : -1, x < C - 1 ? p + 1 : -1, p - C, p + C]) {
            if (q < 0 || q >= C * C || comp[q] >= 0 || !enclosed[q] || thick[q]) continue;
            comp[q] = id;
            st.push(q);
          }
        }
        // hatching runs diagonally: keep only long thin channels at about 45°
        let mx = 0;
        let my = 0;
        for (const p of list) {
          mx += p % C;
          my += (p / C) | 0;
        }
        mx /= list.length;
        my /= list.length;
        let xx = 0;
        let yy = 0;
        let xy = 0;
        for (const p of list) {
          const dx = (p % C) - mx;
          const dy = ((p / C) | 0) - my;
          xx += dx * dx;
          yy += dy * dy;
          xy += dx * dy;
        }
        const tr = xx + yy;
        const disc = Math.sqrt(Math.max(0, tr * tr / 4 - (xx * yy - xy * xy)));
        const l1 = tr / 2 + disc;
        const l2 = Math.max(1e-6, tr / 2 - disc);
        const angle = Math.abs(((Math.atan2(2 * xy, xx - yy) / 2) * 180) / Math.PI); // 0..90
        const diagonal = Math.abs(angle - 45) < 20;
        comps.push(diagonal && l1 > l2 * 6 && list.length >= 3 ? list : []);
      }
      const out2 = outside.slice();
      const done = new Uint8Array(comps.length);
      for (let iter = 0; iter < 12; iter++) {
        const near = dilate(out2, C, 2);
        let added = false;
        comps.forEach((list, id) => {
          if (done[id] || !list.length || !list.some((p) => near[p])) return;
          done[id] = 1;
          added = true;
          for (const p of list) out2[p] = 1;
        });
        if (!added) break;
      }
      outside = out2;
    }
    let sil = new Uint8Array(C * C);
    if (!light && hatched) {
      // hatch lines are thin ink between "outside" paper: an opening removes them
      const r = hatchR;
      const grown = dilate(outside, C, r);
      for (let p = 0; p < C * C; p++) sil[p] = grown[p] ? 0 : 1;
      const back = dilate(sil, C, r + 1);
      for (let p = 0; p < C * C; p++) sil[p] = back[p] && (fg[p] || !outside[p]) ? 1 : 0;
    } else {
      for (let p = 0; p < C * C; p++) sil[p] = outside[p] ? 0 : 1;
    }
    sil = largestComponent(sil, C);
    if (light || !hatched) {
      // a silhouette running into the cell's edge has usually picked up the neighbouring
      // square's hatching or the frame: cut a thin band on those sides and look again
      const b = Math.max(1, Math.round(C * 0.06));
      let top = false;
      let bottom = false;
      let left = false;
      let right = false;
      for (let k = 0; k < C; k++) {
        if (sil[k]) top = true;
        if (sil[(C - 1) * C + k]) bottom = true;
        if (sil[k * C]) left = true;
        if (sil[k * C + C - 1]) right = true;
      }
      if (top || bottom || left || right) {
        const cut = fg.slice();
        for (let yy = 0; yy < C; yy++)
          for (let xx = 0; xx < C; xx++)
            if ((top && yy < b) || (bottom && yy >= C - b) || (left && xx < b) || (right && xx >= C - b)) cut[yy * C + xx] = 0;
        const free2 = new Uint8Array(C * C);
        for (let p = 0; p < C * C; p++) free2[p] = cut[p] ? 0 : 1;
        const out2 = floodOutside(free2, C);
        let sil2 = new Uint8Array(C * C);
        for (let p = 0; p < C * C; p++) sil2[p] = out2[p] ? 0 : 1;
        sil2 = largestComponent(sil2, C);
        let a1 = 0;
        let a2 = 0;
        for (let p = 0; p < C * C; p++) {
          a1 += sil[p];
          a2 += sil2[p];
        }
        // keep the cut only if the piece survives it largely intact
        if (a2 > C * C * 0.05 && a2 > a1 * 0.6) sil = sil2;
      }
    }
    let area = 0;
    let x0 = C;
    let y0 = C;
    let x1 = 0;
    let y1 = 0;
    for (let yy = 0; yy < C; yy++)
      for (let xx = 0; xx < C; xx++) {
        if (!sil[yy * C + xx]) continue;
        area++;
        if (xx < x0) x0 = xx;
        if (yy < y0) y0 = yy;
        if (xx + 1 > x1) x1 = xx + 1;
        if (yy + 1 > y1) y1 = yy + 1;
      }
    const hh = area ? (y1 - y0) / C : 0;
    const ww = area ? (x1 - x0) / C : 0;
    const a = area / (C * C);
    // occupancy evidence
    let occ = a > 0.05 && hh > 0.3 && ww > 0.18 && hh < 0.995 + (light ? 0 : 0.01);
    // a silhouette that fills the whole square is background, not a piece
    if (a > 0.9) occ = false;
    // a key-square mark (×, +), or a line or arrow drawn across the board, is not a piece
    let mark = false;
    if (occ && C >= 36 && (isStroke(sil, C) || (light && isDottedLine(fgRaw, C)))) {
      mark = true;
      occ = false;
    }
    if (occ) {
      let ink = fg;
      if (!light && hatched) {
        ink = new Uint8Array(C * C);
        for (let p = 0; p < C * C; p++) ink[p] = g[p] < 0.6 ? 1 : 0;
      }
      mark = isCrossMark(ink, C, !light && hatched ? hatchR : 1) || (light && isCrossMark(ink, C, 0));
      if (mark) occ = false;
    }
    // an empty square is judged by its middle: ink along its edges is the neighbours'
    // pattern, grid lines or the frame, not a piece
    let aIn = 0;
    if (!occ) {
      const m1 = Math.round(C * 0.12);
      for (let yy = m1; yy < C - m1; yy++) for (let xx = m1; xx < C - m1; xx++) aIn += sil[yy * C + xx];
      aIn /= C * C;
    }
    let conf = mark ? 0.9 : occ ? Math.min(1, (a - 0.05) / 0.08, (hh - 0.3) / 0.12) : aIn < 0.02 ? 1 : Math.min(1, Math.max(0.3, 1 - aIn / 0.05));
    // a lone speck far smaller than any piece (one dot of a dotted outline) is no doubt
    // (only on squares big enough that a piece's outline does not break into specks)
    if (!occ && !mark && C >= 36 && hh < 0.24 && ww < 0.45) conf = Math.max(conf, 0.8);
    if (!light && hatched && !mark) {
      // an empty patterned dark square is a uniform tone once blurred
      const B = blurred[i];
      const m0 = Math.round(C * 0.12);
      let s = 0;
      let sq = 0;
      let n = 0;
      for (let yy = m0; yy < C - m0; yy++)
        for (let xx = m0; xx < C - m0; xx++) {
          const v = B[yy * C + xx];
          s += v;
          sq += v * v;
          n++;
        }
      const mean = s / n;
      const sd = Math.sqrt(Math.max(0, sq / n - mean * mean));
      if (sd < 0.05 && Math.abs(mean - Dn) < 0.15) {
        // both tests say empty: a dotted line or speck over the pattern makes the tone a
        // little uneven, which must not undo a clean middle
        const even = Math.min(1, (0.06 - sd) / 0.03);
        conf = occ ? even : Math.max(conf, even);
        occ = false;
      } else if (occ) conf = Math.min(conf, Math.min(1, (sd - 0.04) / 0.04));
    }
    if (cellDebug.fn) cellDebug.fn(i, { C, g, fg, sil, occ, conf, a, hh, ww, light, hatched, textured, Dn, ink, Lraw, texMed, bright: percentile(bright, 0.5), darkF: percentile(darkF, 0.5) });
    occupied.push(occ);
    occConf.push(Math.max(0, Math.min(1, conf)));
    if (!occ) {
      feats.push(null);
      continue;
    }
    const box = { x0, y0, x1, y1 };
    feats.push({
      shape: normalize(sil, null, C, box),
      lum: normalize(sil, g, C, box),
      h: hh,
      w: ww,
      bottom: y1 / C,
      area: a,
    });
  }
  return { feats, occupied, occConf, hatched, lightIsEven };
}

/** Normalised features for a template (alpha = filled silhouette, lum = tones). */
export function templateFeat(lum: Float32Array, alpha: Float32Array, S: number) {
  let x0 = S;
  let y0 = S;
  let x1 = 0;
  let y1 = 0;
  const sil = new Uint8Array(S * S);
  for (let yy = 0; yy < S; yy++)
    for (let xx = 0; xx < S; xx++)
      if (alpha[yy * S + xx] > 0.35) {
        sil[yy * S + xx] = 1;
        if (xx < x0) x0 = xx;
        if (xx + 1 > x1) x1 = xx + 1;
        if (yy < y0) y0 = yy;
        if (yy + 1 > y1) y1 = yy + 1;
      }
  if (x1 <= x0) return null;
  const box = { x0, y0, x1, y1 };
  return { shape: normalize(sil, null, S, box), lum: normalize(sil, lum, S, box), hPx: y1 - y0, wPx: x1 - x0 };
}
