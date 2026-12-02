/** Packing square features for storage, and learning labelled samples from them. */
import { M, type CellFeat } from './cells';
import type { LearnedSample, PackedFeatures } from './protocol';

function q(a: Float32Array, nanAs255: boolean) {
  const out = new Uint8Array(M * M);
  for (let i = 0; i < M * M; i++) {
    const v = a[i];
    out[i] = v !== v ? (nanAs255 ? 255 : 0) : Math.max(0, Math.min(254, Math.round(v * 254)));
  }
  return out;
}
function dq(a: Uint8Array, nanFrom255: boolean) {
  const out = new Float32Array(M * M);
  for (let i = 0; i < M * M; i++) out[i] = nanFrom255 && a[i] === 255 ? NaN : a[i] / 254;
  return out;
}

export function pack(feats: (CellFeat | null)[], occupied: boolean[], occConf: number[], gridQuality: number): PackedFeatures {
  return {
    v: 1,
    occupied: occupied.map((o) => (o ? 1 : 0)),
    occConf: occConf.map((c) => Math.round(c * 100) / 100),
    gridQuality: Math.round(gridQuality * 100) / 100,
    cells: feats.flatMap((f, i) => (f ? [{ i, shape: q(f.shape, false), lum: q(f.lum, true), h: f.h, w: f.w, bottom: f.bottom, area: f.area }] : [])),
  };
}

export function unpack(p: PackedFeatures) {
  const feats: (CellFeat | null)[] = new Array(64).fill(null);
  for (const c of p.cells) feats[c.i] = { shape: dq(c.shape, false), lum: dq(c.lum, true), h: c.h, w: c.w, bottom: c.bottom, area: c.area };
  return { feats, occupied: p.occupied.map((o) => !!o), occConf: p.occConf, gridQuality: p.gridQuality };
}

/** Same reference height rule the classifier uses. */
export function referenceHeight(hs: number[]) {
  const h = [...hs].sort((a, b) => b - a);
  if (!h.length) return 1;
  return h.length > 1 && h[0] > h[1] * 1.15 ? h[1] : h[0];
}

/**
 * Labelled piece pictures from a diagram whose position is known to be right
 * (confirmed by the user or by the book's moves).
 */
export function learnSamples(p: PackedFeatures, placement: string, flipped: boolean): LearnedSample[] {
  const rows = placement.split('/').map((r) => r.replace(/\d/g, (d) => '.'.repeat(Number(d))));
  if (rows.length !== 8 || rows.some((r) => r.length !== 8)) return [];
  const labelAt = (i: number) => {
    const j = flipped ? 63 - i : i;
    const ch = rows[j >> 3][j & 7];
    return ch === '.' ? '' : ch;
  };
  const refH = referenceHeight(p.cells.map((c) => c.h));
  const out: LearnedSample[] = [];
  for (const c of p.cells) {
    const piece = labelAt(c.i);
    if (!piece) continue; // a "piece" the truth says isn't there: don't learn noise
    out.push({ piece, shape: c.shape, lum: c.lum, relH: c.h / refH, aspect: c.w / Math.max(1e-3, c.h) });
  }
  return out;
}

export { dq as dequantize };
