/**
 * Side to move from what is printed next to a diagram, read from the page image (for
 * scanned books without a text layer, and for markers drawn in symbol fonts):
 *
 * - a marker at the board's top-right corner or right edge, as most modern publishers
 *   print one: hollow (△ □) for White, filled (▼ ■) for Black;
 * - a letter label left of the board, as in Dvoretsky's books: "W", "W?" or "B", "B?".
 *   A B has two enclosed holes and a straight stem on its left; a W is wide and has none.
 */

export interface Box {
  x: number;
  y: number;
  size: number;
}

interface Comp {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  n: number;
  /** the component's own pixels inside its box (1 = ink), row by row */
  mask: Uint8Array;
}

/** Ink components in a rectangle of the page, ignoring the inside of any board. */
export function components(img: ImageData, rx0: number, ry0: number, rx1: number, ry1: number, boards: Box[]): Comp[] {
  const { width: W, height: H, data } = img;
  const x0 = Math.max(0, Math.floor(rx0));
  const y0 = Math.max(0, Math.floor(ry0));
  const x1 = Math.min(W, Math.ceil(rx1));
  const y1 = Math.min(H, Math.ceil(ry1));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 4 || h < 4) return [];
  const lum = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = ((y + y0) * W + x + x0) * 4;
      lum[y * w + x] = data[i + 3] < 128 ? 255 : 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
  // paper is the bright majority; ink is well below it
  const sorted = Array.from(lum).sort((a, b) => a - b);
  const paper = sorted[Math.floor(sorted.length * 0.9)];
  if (paper < 120) return []; // not a light page here
  const cut = paper * 0.55;
  const inBoard = (px: number, py: number) => boards.some((b) => px >= b.x - b.size * 0.01 && px <= b.x + b.size * 1.01 && py >= b.y - b.size * 0.01 && py <= b.y + b.size * 1.01);
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (lum[y * w + x] < cut && !inBoard(x + x0, y + y0)) ink[y * w + x] = 1;
  const label = new Int32Array(w * h).fill(-1);
  const out: Comp[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!ink[start] || label[start] >= 0) continue;
    const id = out.length;
    let cx0 = w, cy0 = h, cx1 = 0, cy1 = 0, n = 0;
    stack.push(start);
    label[start] = id;
    const pix: number[] = [];
    while (stack.length) {
      const k = stack.pop()!;
      pix.push(k);
      const x = k % w;
      const y = (k - x) / w;
      n++;
      if (x < cx0) cx0 = x;
      if (x > cx1) cx1 = x;
      if (y < cy0) cy0 = y;
      if (y > cy1) cy1 = y;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (ink[j] && label[j] < 0) {
            label[j] = id;
            stack.push(j);
          }
        }
    }
    const bw = cx1 - cx0 + 1;
    const mask = new Uint8Array(bw * (cy1 - cy0 + 1));
    for (const k of pix) {
      const x = k % w;
      const y = (k - x) / w;
      mask[(y - cy0) * bw + (x - cx0)] = 1;
    }
    out.push({ x0: cx0 + x0, y0: cy0 + y0, x1: cx1 + x0, y1: cy1 + y0, n, mask });
  }
  return out;
}

/** Enclosed background regions of a component (holes), as areas in pixels. */
export function holes(c: Comp): number[] {
  const w = c.x1 - c.x0 + 1;
  const h = c.y1 - c.y0 + 1;
  const seen = new Uint8Array(w * h);
  const fill = (start: number) => {
    let area = 0;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const k = stack.pop()!;
      area++;
      const x = k % w;
      const y = (k - x) / w;
      const nb = [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1];
      for (const j of nb) if (j >= 0 && !seen[j] && !c.mask[j]) {
        seen[j] = 1;
        stack.push(j);
      }
    }
    return area;
  };
  // background reachable from the box's edge is outside
  for (let x = 0; x < w; x++) {
    if (!c.mask[x] && !seen[x]) fill(x);
    const b = (h - 1) * w + x;
    if (!c.mask[b] && !seen[b]) fill(b);
  }
  for (let y = 0; y < h; y++) {
    const l = y * w;
    const r = y * w + w - 1;
    if (!c.mask[l] && !seen[l]) fill(l);
    if (!c.mask[r] && !seen[r]) fill(r);
  }
  const out: number[] = [];
  for (let k = 0; k < w * h; k++) if (!c.mask[k] && !seen[k]) out.push(fill(k));
  return out.filter((a) => a >= Math.max(2, w * h * 0.02));
}

/** A triangle (rows' ink spans grow or shrink steadily to a point) or a square (every row spans it). */
function shape(c: Comp): 'triangle' | 'square' | null {
  const w = c.x1 - c.x0 + 1;
  const h = c.y1 - c.y0 + 1;
  const spans: number[] = [];
  for (let y = 0; y < h; y++) {
    let l = -1;
    let r = -1;
    for (let x = 0; x < w; x++)
      if (c.mask[y * w + x]) {
        if (l < 0) l = x;
        r = x;
      }
    spans.push(l < 0 ? 0 : r - l + 1);
  }
  if (spans.every((v) => v >= w * 0.85)) return 'square';
  // correlation between row and span
  const n = spans.length;
  const my = (n - 1) / 2;
  const ms = spans.reduce((a, v) => a + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  spans.forEach((v, y) => {
    sxy += (y - my) * (v - ms);
    sxx += (y - my) ** 2;
    syy += (v - ms) ** 2;
  });
  const corr = sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
  return Math.abs(corr) > 0.9 && Math.min(...spans) < w * 0.45 && Math.max(...spans) > w * 0.8 ? 'triangle' : null;
}

/**
 * A hollow (△ □) or filled (▼ ■) marker by the board's top-right corner or right edge:
 * a lone triangle or square, not a letter in a line of text.
 */
export function marker(img: ImageData, b: Box, boards: Box[]): 'w' | 'b' | null {
  const s = b.size;
  const votes: ('w' | 'b')[] = [];
  for (const region of [
    [b.x + 0.7 * s, b.y - 0.2 * s, b.x + 1.2 * s, b.y - 0.004 * s],
    [b.x + s * 1.004, b.y - 0.05 * s, b.x + s * 1.16, b.y + s * 1.05],
  ]) {
    const found = components(img, region[0], region[1], region[2], region[3], boards);
    for (const c of found) {
      const w = c.x1 - c.x0 + 1;
      const h = c.y1 - c.y0 + 1;
      if (w < s * 0.025 || h < s * 0.025 || w > s * 0.1 || h > s * 0.1) continue;
      const aspect = w / h;
      if (aspect < 0.8 || aspect > 1.3) continue;
      // nothing else on its line nearby (letters of a title come in rows)
      const near = found.some(
        (o) => o !== c && o.y0 < c.y1 && o.y1 > c.y0 && o.y1 - o.y0 + 1 > h * 0.3 && (Math.abs(o.x0 - c.x1) < w * 1.5 || Math.abs(c.x0 - o.x1) < w * 1.5),
      );
      if (near) continue;
      const kind = shape(c);
      if (!kind) continue;
      const hole = holes(c).reduce((a, x) => a + x, 0) / (w * h);
      const fill = c.n / (w * h);
      if (hole > 0.2 && fill < 0.6) votes.push('w');
      else if (hole < 0.03 && fill > (kind === 'square' ? 0.85 : 0.4)) votes.push('b');
    }
  }
  if (!votes.length || votes.some((v) => v !== votes[0])) return null;
  return votes[0];
}

/** A "W" / "B" label (maybe followed by ?, / …) on the board's left, on its own line at the bottom. */
export function letterLabel(img: ImageData, b: Box, boards: Box[]): 'w' | 'b' | null {
  const s = b.size;
  const left = b.x - 0.4 * s;
  const comps = components(img, left, b.y + 0.2 * s, b.x - 0.015 * s, b.y + s * 1.0, boards).filter((c) => {
    const h = c.y1 - c.y0 + 1;
    // letters of a caption, not specks, rules, a coordinate column hugging the board, or
    // the neighbouring column's text cut by the search area
    return h >= s * 0.04 && h <= s * 0.16 && c.x1 < b.x - 0.09 * s && c.x0 > left + 1;
  });
  if (!comps.length) return null;
  // the lowest line of text
  const low = comps.reduce((a, c) => (c.y1 > a.y1 ? c : a));
  const line = comps.filter((c) => c.y0 < low.y1 && c.y1 > low.y0 && Math.abs((c.y0 + c.y1) / 2 - (low.y0 + low.y1) / 2) < (low.y1 - low.y0) * 0.6);
  line.sort((a, c) => a.x0 - c.x0);
  if (line.length > 8) return null; // "W", "B?", "W?/Play" — not a sentence
  const g = line[0];
  const w = g.x1 - g.x0 + 1;
  const h = g.y1 - g.y0 + 1;
  if (h < s * 0.045) return null;
  const aspect = w / h;
  const hs = holes(g);
  if (aspect >= 1.05 && hs.length === 0) return 'w';
  if (hs.length === 2 && aspect >= 0.55 && aspect <= 1.0) {
    // B, not 8: ink in the left fifth of almost every row
    const lw = Math.max(1, Math.round(w * 0.2));
    let rows = 0;
    for (let y = 0; y < h; y++) {
      let any = false;
      for (let x = 0; x < lw && !any; x++) if (g.mask[y * w + x]) any = true;
      if (any) rows++;
    }
    if (rows / h >= 0.85) return 'b';
  }
  return null;
}

export function sideFromMarks(img: ImageData, b: Box, boards: Box[]): 'w' | 'b' | null {
  return marker(img, b, boards) ?? letterLabel(img, b, boards);
}
