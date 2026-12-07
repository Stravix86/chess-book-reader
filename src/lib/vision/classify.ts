/**
 * Turning square features into a position.
 *
 *  - Each occupied square is compared with every reference piece (many piece
 *    styles + pieces learned from this book): silhouette shape, interior tones
 *    (which also decide the colour), relative height and width.
 *  - Squares whose pieces look alike are clustered and decided together (on one
 *    diagram all white pawns are drawn the same way), which removes most
 *    isolated misreads.
 *  - Chess constraints: one king per side, ≤ 8 pawns per side, no pawns on the
 *    first/last rank.
 *  - Orientation: boards printed from Black's side are detected from where the
 *    pawns and kings stand.
 *  - Every square gets a confidence and runner-up readings for the review UI.
 */
import { M, templateFeat, type CellFeat } from './cells';
import type { SquareInfo, TemplateSet } from './protocol';
import { referenceHeight } from './features';

export const PIECES = ['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p'];

export interface Tmpl {
  piece: string;
  set: string;
  shape: Float32Array;
  lum: Float32Array;
  relH: number; // height relative to the set's king
  aspect: number; // width / height
  book?: boolean; // learned from this book
}

let library: Tmpl[] = [];
let bookLib: Tmpl[] = [];
/** Cost factor for pieces learned from this book (tuned with learnBench in src/dev/synth.ts). */
const BOOK_FACTOR = 0.7;

/** Reference pieces from rendered piece sets (heights relative to each set's king). */
export function buildLibrary(sets: TemplateSet[]): Tmpl[] {
  const lib: Tmpl[] = [];
  for (const set of sets) {
    const K = set.pieces.K && templateFeat(set.pieces.K.lum, set.pieces.K.alpha, set.size);
    if (!K) continue;
    for (const piece of PIECES) {
      const t = set.pieces[piece];
      if (!t) continue;
      const f = templateFeat(t.lum, t.alpha, set.size);
      if (!f) continue;
      lib.push({ piece, set: set.style, shape: f.shape, lum: f.lum, relH: f.hPx / K.hPx, aspect: f.wPx / f.hPx });
    }
  }
  for (const set of sets)
    for (const m of set.marks ?? []) {
      const f = templateFeat(m.lum, m.alpha, set.size);
      // marks come in any size: no height prior
      if (f) lib.push({ piece: '', set: set.style, shape: f.shape, lum: f.lum, relH: NaN, aspect: f.wPx / f.hPx });
    }
  return lib;
}

export function setLibrary(t: Tmpl[]) {
  library = t;
}
export function setBookLibrary(t: Tmpl[]) {
  bookLib = t;
}
export function bookLibrarySize() {
  return bookLib.length;
}

const COLOR_W = 0.45;
const AREA = (M - 2) * (M - 2);

function shapeDist(a: Float32Array, b: Float32Array, limit = Infinity) {
  let best = Infinity;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      let s = 0;
      const cap = Math.min(best, limit) * AREA;
      for (let i = 1; i < M - 1; i++) {
        const ti = i - dy;
        for (let j = 1; j < M - 1; j++) {
          const tj = j - dx;
          const tv = ti >= 0 && ti < M && tj >= 0 && tj < M ? b[ti * M + tj] : 0;
          const d = a[i * M + j] - tv;
          s += d * d;
        }
        if (s >= cap) break;
      }
      if (s / AREA < best) best = s / AREA;
    }
  return best;
}

function lumDist(a: Float32Array, b: Float32Array) {
  let s = 0;
  let n = 0;
  for (let i = 0; i < M * M; i++) {
    const x = a[i];
    const y = b[i];
    if (x !== x || y !== y) continue;
    s += (x - y) * (x - y);
    n++;
  }
  return n < M * 2 ? 0.3 : s / n;
}

function sizeCost(relH: number, aspect: number, tRelH: number, tAspect: number) {
  if (tRelH !== tRelH) {
    const da = (aspect - tAspect) / 0.2;
    return 0.003 * da * da;
  }
  const dh = (relH - tRelH) / 0.12;
  const da = (aspect - tAspect) / 0.2;
  return 0.006 * dh * dh + 0.003 * da * da;
}

/** Cost per piece letter for one square (lower = better). */
function pieceCosts(f: CellFeat, refH: number) {
  const relH = f.h / refH;
  const aspect = f.w / Math.max(1e-3, f.h);
  const out: Record<string, number> = { '': Infinity };
  for (const p of PIECES) out[p] = Infinity;
  const consider = (t: Tmpl, factor: number) => {
    const sz = sizeCost(relH, aspect, t.relH, t.aspect);
    const cur = out[t.piece];
    const sd = shapeDist(f.shape, t.shape, (cur - sz) / factor);
    if (!(sd < Infinity)) return;
    const c = (sd + COLOR_W * lumDist(f.lum, t.lum) + sz) * factor;
    if (c < cur) out[t.piece] = c;
  };
  // pieces learned from this very book are the best evidence there is
  for (const t of bookLib) consider(t, BOOK_FACTOR);
  for (const t of library) consider(t, 1);
  for (const p of PIECES) if (!(out[p] < Infinity)) out[p] = 1;
  // a square mark (×, dot, circle) that looks more like a mark than like any piece
  out[''] = out[''] < Infinity ? out[''] + 0.01 : EMPTY_COST;
  return out;
}

/** Dev: best matches for one square, with the cost broken down. */
export function explainCosts(f: CellFeat, refH: number, top = 8) {
  const relH = f.h / refH;
  const aspect = f.w / Math.max(1e-3, f.h);
  return [...bookLib, ...library]
    .map((t) => {
      const sd = shapeDist(f.shape, t.shape);
      const ld = lumDist(f.lum, t.lum);
      const sz = sizeCost(relH, aspect, t.relH, t.aspect);
      return { piece: t.piece, set: t.set, sd: +sd.toFixed(3), ld: +ld.toFixed(3), sz: +sz.toFixed(3), c: +((sd + COLOR_W * ld + sz) * (t.book ? BOOK_FACTOR : 1)).toFixed(3) };
    })
    .sort((a, b) => a.c - b.c)
    .slice(0, top);
}

function cellDist(a: CellFeat, b: CellFeat, refH: number) {
  const sz = sizeCost(a.h / refH, a.w / a.h, b.h / refH, b.w / b.h);
  return shapeDist(a.shape, b.shape) + COLOR_W * lumDist(a.lum, b.lum) + sz;
}

/** Dev hook: called with the per-square costs before and after clustering. */
export const classifyDebug: { fn: null | ((info: { costs: Record<string, number>[]; blended: Record<string, number>[]; labels: string[]; clusters: number[][] }) => void) } = { fn: null };

const EMPTY_COST = 1;
/**
 * How much worse than its own reading a square's king reading may be for the board still
 * to count as showing that king (a real king, even a smudged one, is far closer).
 */
const KINGLESS_GAP = 0.2;
const TYPICAL_MAX: Record<string, number> = { K: 1, Q: 1, R: 2, B: 2, N: 2, P: 8 };

export interface Classified {
  labels: string[]; // 64, row 0 = top of the image
  squares: SquareInfo[]; // in final (White at bottom) orientation
  confidence: number;
  flipped: boolean;
  placement: string;
}

export interface ClassifyInput {
  feats: (CellFeat | null)[];
  occupied: boolean[];
  occConf: number[];
  /** fit quality of the grid, 0..1 */
  gridQuality: number;
  /** orientation known from outside (printed coordinates): true = Black at bottom */
  flippedHint?: boolean | null;
}

const VALUE: Record<string, number> = { Q: 9, R: 5, B: 3, N: 3, P: 1 };
/** How close the other colour's reading must be for a material-balance recolour. */
export const COLOUR_SWAP_GAP = 0.05;
/** The material difference (in pawns) a recolour must bring the position back to. */
const LEVEL = 3;

export function classify(inp: ClassifyInput): Classified {
  const { feats, occupied, occConf } = inp;
  // reference height ≈ the king; ignore a single over-tall outlier
  const refH = referenceHeight(feats.filter((f): f is CellFeat => !!f).map((f) => f.h));

  const costs: Record<string, number>[] = feats.map((f) => {
    const sc: Record<string, number> = { '': 0 };
    for (const p of PIECES) sc[p] = EMPTY_COST;
    if (!f) return sc;
    Object.assign(sc, pieceCosts(f, refH));
    sc[''] = Math.min(EMPTY_COST, sc['']);
    return sc;
  });

  // ---- cluster look-alike squares (complete linkage, tight threshold)
  const occIdx = feats.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
  const n = occIdx.length;
  const dist: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const pairs: [number, number, number][] = [];
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++) {
      const fa = feats[occIdx[a]]!;
      const fb = feats[occIdx[b]]!;
      const d = cellDist(fa, fb, refH);
      dist[a][b] = dist[b][a] = d;
      pairs.push([d, a, b]);
    }
  pairs.sort((x, y) => x[0] - y[0]);
  const TAU = 0.03;
  const cl = occIdx.map((_, k) => k);
  const members = new Map<number, number[]>(occIdx.map((_, k) => [k, [k]]));
  for (const [d, a, b] of pairs) {
    if (d > TAU) break;
    const ca = cl[a];
    const cb = cl[b];
    if (ca === cb) continue;
    const A = members.get(ca)!;
    const B = members.get(cb)!;
    if (A.some((x) => B.some((y) => dist[x][y] > TAU))) continue;
    for (const y of B) cl[y] = ca;
    members.set(ca, [...A, ...B]);
    members.delete(cb);
  }
  const blended = costs.map((c) => ({ ...c }));
  for (const mem of members.values()) {
    if (mem.length < 2) continue;
    for (const p of PIECES) {
      let mean = 0;
      for (const k of mem) mean += costs[occIdx[k]][p];
      mean /= mem.length;
      // n identical-looking pieces can't all be something there are fewer than n of
      // (six alike are pawns, not bishops)
      const over = Math.max(0, mem.length - TYPICAL_MAX[p.toUpperCase()]);
      for (const k of mem) blended[occIdx[k]][p] = 0.35 * costs[occIdx[k]][p] + 0.65 * mean + over * 0.04;
    }
  }

  const preLabels = blended.map((s) => Object.entries(s).sort((a, b) => a[1] - b[1])[0][0]);
  if (classifyDebug.fn) classifyDebug.fn({ costs, blended, labels: preLabels, clusters: [...members.values()].map((m) => m.map((k) => occIdx[k])) });

  // ---- constraints
  const ranked = (s: Record<string, number>) => Object.entries(s).sort((a, b) => a[1] - b[1]);
  const labels = blended.map((s) => ranked(s)[0][0]);
  let fixes = 0;
  // pawns never stand on the first or last rank (rows 0 and 7 in either orientation)
  const legalAt = (i: number, l: string) => !((l === 'P' || l === 'p') && ((i >> 3) === 0 || (i >> 3) === 7));
  const reassign = (i: number, exclude: (l: string) => boolean) => {
    const r = ranked(blended[i]).find(([l]) => !exclude(l) && legalAt(i, l) && (l !== '' || !occupied[i]));
    labels[i] = r ? r[0] : '';
    fixes++;
  };
  for (let i = 0; i < 64; i++) {
    const row = i >> 3;
    if ((row === 0 || row === 7) && (labels[i] === 'P' || labels[i] === 'p')) reassign(i, (l) => l === 'P' || l === 'p');
  }
  // exactly one king per side, chosen together: a king read in the wrong colour is
  // recoloured rather than another piece being turned into the missing king. Diagrams
  // of a pawn structure (or a few pieces) show no kings: when nothing on the board looks
  // like a king, none is made up (it would take the place of a piece that is there).
  {
    const occ: number[] = [];
    for (let i = 0; i < 64; i++) if (occupied[i] || labels[i]) occ.push(i);
    const cur = (i: number) => blended[i][labels[i]] ?? 0;
    const looksLike = (k: 'K' | 'k') => labels.includes(k) || occ.some((i) => blended[i][k] - cur(i) <= KINGLESS_GAP);
    const needW = looksLike('K');
    const needB = looksLike('k');
    // best reading that isn't a king (for kings that have to give way)
    const alt = (i: number) => ranked(blended[i]).find(([l]) => l !== 'K' && l !== 'k' && legalAt(i, l) && (l !== '' || !occupied[i]))!;
    if (needW !== needB) {
      // one king only: the likeliest square for it, and no second one
      const k = needW ? 'K' : 'k';
      let bi = -1;
      for (const i of occ) if (bi < 0 || blended[i][k] - cur(i) < blended[bi][k] - cur(bi)) bi = i;
      let changed = false;
      for (const i of occ) {
        const want = i === bi ? k : labels[i] === 'K' || labels[i] === 'k' ? alt(i)[0] : labels[i];
        if (want !== labels[i]) {
          labels[i] = want;
          changed = true;
        }
      }
      if (changed) fixes++;
    } else if (needW && occ.length >= 2) {
      let base = 0;
      for (const i of occ) if (labels[i] === 'K' || labels[i] === 'k') base += alt(i)[1] - cur(i);
      const giveBack = (i: number) => (labels[i] === 'K' || labels[i] === 'k' ? alt(i)[1] - cur(i) : 0);
      let best = Infinity;
      let bw = -1;
      let bb = -1;
      for (const w of occ)
        for (const b of occ) {
          if (w === b) continue;
          const c = base - giveBack(w) - giveBack(b) + (blended[w].K - cur(w)) + (blended[b].k - cur(b));
          if (c < best - 1e-9) {
            best = c;
            bw = w;
            bb = b;
          }
        }
      if (bw >= 0) {
        let changed = false;
        for (const i of occ) {
          const want = i === bw ? 'K' : i === bb ? 'k' : labels[i] === 'K' || labels[i] === 'k' ? alt(i)[0] : labels[i];
          if (want !== labels[i]) {
            labels[i] = want;
            changed = true;
          }
        }
        if (changed) fixes++;
      }
    }
  }
  for (const P of ['P', 'p']) {
    const idx = labels.map((l, i) => (l === P ? i : -1)).filter((i) => i >= 0);
    if (idx.length > 8) {
      idx.sort((a, b) => blended[a][P] - blended[b][P]);
      for (const i of idx.slice(8)) reassign(i, (l) => l === P || l === 'K' || l === 'k');
    }
  }
  // more than the usual number of a piece (3 bishops, 2 queens …) needs promotions:
  // possible, but only on clear evidence
  for (const p of ['Q', 'R', 'B', 'N', 'q', 'r', 'b', 'n']) {
    for (;;) {
      const idx = labels.map((l, i) => (l === p ? i : -1)).filter((i) => i >= 0);
      if (idx.length <= TYPICAL_MAX[p.toUpperCase()]) break;
      // the member whose next-best reading is closest
      let bi = -1;
      let bd = Infinity;
      let bl = '';
      for (const i of idx) {
        const r = ranked(blended[i]).find(([l]) => l !== p && l !== '' && l.toUpperCase() !== 'K' && legalAt(i, l));
        if (!r) continue;
        const d = r[1] - blended[i][p];
        if (d < bd) {
          bd = d;
          bi = i;
          bl = r[0];
        }
      }
      if (bi < 0 || bd > 0.03) break;
      labels[bi] = bl;
      fixes++;
    }
  }

  // a piece read in the wrong colour (a striped black queen taken for a white one) hands
  // one side a whole queen or rook more: when the balance is that far out, and recolouring
  // a piece of the side ahead that looks nearly as much like the other colour brings it
  // back to about level, recolour it. (Composed problems are often lopsided on purpose: a
  // recolour that leaves them lopsided is not made.)
  {
    let diff = 0;
    for (const l of labels) if (l && l.toUpperCase() !== 'K') diff += (l === l.toUpperCase() ? 1 : -1) * VALUE[l.toUpperCase()];
    if (Math.abs(diff) >= 9) {
      const whiteAhead = diff > 0;
      let bi = -1;
      let bg = Infinity;
      for (let i = 0; i < 64; i++) {
        const l = labels[i];
        if (!l || l.toUpperCase() === 'K' || (l === l.toUpperCase()) !== whiteAhead) continue;
        const other = whiteAhead ? l.toLowerCase() : l.toUpperCase();
        if (!legalAt(i, other) || Math.abs(diff - Math.sign(diff) * 2 * VALUE[l.toUpperCase()]) > LEVEL) continue;
        const gap = blended[i][other] - blended[i][l];
        if (gap < bg) {
          bg = gap;
          bi = i;
        }
      }
      if (bi >= 0 && bg <= COLOUR_SWAP_GAP) {
        const l = labels[bi];
        labels[bi] = l === l.toUpperCase() ? l.toLowerCase() : l.toUpperCase();
        fixes++;
      }
    }
  }

  // ---- orientation
  let flipped = false;
  if (inp.flippedHint != null) flipped = inp.flippedHint;
  else {
    let s = 0;
    let pawns = 0;
    labels.forEach((l, i) => {
      const row = i >> 3; // 0 = top
      const d = (row - 3.5) / 3.5;
      if (l === 'P') {
        s += d;
        pawns++;
      } else if (l === 'p') {
        s -= d;
        pawns++;
      } else if (l === 'K') s += 1.5 * d;
      else if (l === 'k') s -= 1.5 * d;
    });
    // only turn the board round on clear evidence
    flipped = pawns >= 4 && s < -2.5;
  }

  // ---- per-square confidence and alternatives
  const squares: SquareInfo[] = labels.map((l, i) => {
    const r = ranked(blended[i]).filter(([p]) => p !== '' || !occupied[i] || occConf[i] < 0.6);
    const first = blended[i][l];
    const second = r.find(([p]) => p !== l)?.[1] ?? first + 1;
    let conf: number;
    if (!l) conf = occConf[i];
    else conf = Math.min(occConf[i], Math.max(0, Math.min(1, ((second - first) / (second + 0.01)) * 3)));
    const alts = r
      .map(([p]) => p)
      .filter((p) => p !== l)
      .slice(0, 3);
    if (l && occConf[i] < 0.6 && !alts.includes('')) alts.unshift('');
    return { label: l, confidence: Math.round(conf * 100) / 100, alternatives: alts.slice(0, 3) };
  });
  const finalLabels = flipped ? [...labels].reverse() : labels;
  const finalSquares = flipped ? [...squares].reverse() : squares;

  // board confidence: dominated by the weakest squares
  let penalty = 0;
  for (const sq of squares) penalty += Math.max(0, 0.55 - sq.confidence) * 2.2;
  const confidence = Math.max(0, Math.min(1, Math.exp(-penalty) * (fixes ? 0.8 : 1) * inp.gridQuality));
  return { labels: finalLabels, squares: finalSquares, confidence, flipped, placement: toPlacement(finalLabels) };
}

export function toPlacement(labels: string[]) {
  const rows: string[] = [];
  for (let r = 0; r < 8; r++) {
    let s = '';
    let n = 0;
    for (let f = 0; f < 8; f++) {
      const l = labels[r * 8 + f];
      if (!l) n++;
      else {
        if (n) s += n;
        n = 0;
        s += l;
      }
    }
    if (n) s += n;
    rows.push(s);
  }
  return rows.join('/');
}
