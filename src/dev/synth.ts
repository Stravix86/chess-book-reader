/**
 * Dev-only synthetic diagram generator + accuracy bench for the scanner.
 * In the browser console on the dev server:
 *   (await import('/src/dev/synth.ts')).bench({ n: 200 })
 * Test-only piece sets live in public/dev-fixtures/pieces (not shipped).
 */
import { Chess } from 'chess.js';
import { vision } from '../lib/vision/client';

export const SHIPPED_SETS = ['cburnett', 'merida', 'leipzig', 'companion', 'chess7', 'chessnut', 'fantasy', 'celtic', 'pirouetti', 'mpchess', 'spatial'];
export const HELDOUT_SETS = ['alpha', 'staunty', 'california', 'cardinal', 'maestro', 'tatiana', 'dubrovny', 'fresca', 'kosal', 'governor', 'icpieces', 'riohacha', 'reillycraig'];
const GLYPH_FONTS = ['Apple Symbols', 'Arial Unicode MS'];

export type Squares = 'hatch' | 'hatch-fine' | 'grey' | 'lightgrey' | 'brown' | 'green' | 'blue';
export interface Spec {
  pieces: string; // 'svg:<set>' | 'glyph:<font>' | 'font:merida'
  squares: Squares;
  halo: boolean; // white halo around pieces on patterned squares (common in print)
  frame: 'none' | 'thin' | 'thick' | 'double';
  coords: 'none' | 'outside' | 'inside';
  sq: number; // square size in px
  flipped: boolean;
  rotate: number; // degrees
  blur: number; // px
  noise: number; // std dev in grey levels
  jpeg: number; // 0 = none, else quality 0..1
  paper: 'white' | 'cream' | 'grey';
  binarize: boolean;
  layout: 'single' | 'page' | 'two';
  seed: number;
}

// ---------------------------------------------------------------- utils
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T,>(r: () => number, a: T[]) => a[Math.floor(r() * a.length)];

export function randomPosition(r: () => number): string {
  const c = new Chess();
  const plies = 6 + Math.floor(r() * 70);
  for (let i = 0; i < plies; i++) {
    const ms = c.moves();
    if (!ms.length) break;
    // prefer captures a little so middlegames thin out
    const caps = ms.filter((m) => m.includes('x'));
    c.move(caps.length && r() < 0.35 ? pick(r, caps) : pick(r, ms));
  }
  let placement = c.fen().split(' ')[0];
  if (r() < 0.25) {
    // endgame-like: drop most non-king pieces
    const rows = placement.split('/').map((row) => row.replace(/\d/g, (d) => '.'.repeat(+d)).split(''));
    for (const row of rows) for (let i = 0; i < 8; i++) if (row[i] !== '.' && row[i].toLowerCase() !== 'k' && r() < 0.7) row[i] = '.';
    placement = rows.map((row) => row.join('').replace(/\.+/g, (m) => String(m.length))).join('/');
  }
  return placement;
}

const imgCache = new Map<string, Promise<HTMLImageElement>>();
function loadImg(url: string) {
  let p = imgCache.get(url);
  if (!p) {
    p = new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('load ' + url));
      im.src = url;
    });
    imgCache.set(url, p);
  }
  return p;
}
let meridaReady: Promise<void> | null = null;
function loadMerida() {
  meridaReady ??= (async () => {
    const f = new FontFace('Synth Merida', 'url(/fonts/chess-merida.ttf)');
    await f.load();
    document.fonts.add(f);
  })();
  return meridaReady;
}
const UNI: Record<string, string> = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙', k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟︎' };
const MER: Record<string, string> = { K: 'k', Q: 'q', R: 'r', B: 'b', N: 'n', P: 'p', k: 'l', q: 'w', r: 't', b: 'v', n: 'm', p: 'o' };

/** Draw one piece (as a black-on-transparent or coloured image) into a square-sized canvas. */
async function pieceCanvas(spec: Spec, p: string, size: number) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const [kind, name] = spec.pieces.split(':');
  if (kind === 'svg') {
    const dir = SHIPPED_SETS.includes(name) ? '/pieces/' : '/dev-fixtures/pieces/';
    const im = await loadImg(`${dir}${name}/${p === p.toUpperCase() ? 'w' : 'b'}${p.toUpperCase()}.svg`);
    ctx.drawImage(im, 0, 0, size, size);
  } else {
    if (kind === 'font') await loadMerida();
    const ch = kind === 'font' ? MER[p] : UNI[p];
    ctx.font = kind === 'font' ? `${size * 0.92}px "Synth Merida"` : `${size * 0.86}px "${name}"`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(ch);
    const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    ctx.fillStyle = '#000';
    ctx.fillText(ch, size / 2, size / 2 + h / 2 - m.actualBoundingBoxDescent);
  }
  return c;
}

function haloCanvas(piece: HTMLCanvasElement, r: number) {
  const s = piece.width;
  const white = document.createElement('canvas');
  white.width = white.height = s;
  const w = white.getContext('2d')!;
  w.drawImage(piece, 0, 0);
  w.globalCompositeOperation = 'source-in';
  w.fillStyle = '#fff';
  w.fillRect(0, 0, s, s);
  const out = document.createElement('canvas');
  out.width = out.height = s;
  const o = out.getContext('2d')!;
  for (let a = 0; a < 16; a++) o.drawImage(white, Math.cos((a / 16) * Math.PI * 2) * r, Math.sin((a / 16) * Math.PI * 2) * r);
  o.drawImage(white, 0, 0);
  return out;
}

const SQ_COLORS: Record<Squares, [string, string]> = {
  hatch: ['#fff', '#000'],
  'hatch-fine': ['#fff', '#000'],
  grey: ['#fff', '#a8a8a8'],
  lightgrey: ['#fff', '#d2d2d2'],
  brown: ['#f0d9b5', '#b58863'],
  green: ['#eeeed2', '#769656'],
  blue: ['#dee3e6', '#8ca2ad'],
};

async function drawBoard(ctx: CanvasRenderingContext2D, spec: Spec, placement: string, x: number, y: number) {
  const s = spec.sq;
  const rows = placement.split('/').map((row) => row.replace(/\d/g, (d) => '.'.repeat(+d)));
  const [lc, dc] = SQ_COLORS[spec.squares];
  const hatchStep = spec.squares === 'hatch-fine' ? Math.max(2, s / 14) : Math.max(2.5, s / 8);
  for (let r = 0; r < 8; r++)
    for (let f = 0; f < 8; f++) {
      const dark = (r + f) % 2 === 1;
      const px = x + f * s;
      const py = y + r * s;
      ctx.fillStyle = dark && !spec.squares.startsWith('hatch') ? dc : lc;
      ctx.fillRect(px, py, s, s);
      if (dark && spec.squares.startsWith('hatch')) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(px, py, s, s);
        ctx.clip();
        ctx.strokeStyle = '#000';
        ctx.lineWidth = Math.max(0.6, hatchStep * 0.33);
        for (let k = -s; k < s * 2; k += hatchStep) {
          ctx.beginPath();
          ctx.moveTo(px + k, py + s);
          ctx.lineTo(px + k + s, py);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  // pieces (board drawn from the reader's view: flipped = Black at the bottom)
  for (let r = 0; r < 8; r++)
    for (let f = 0; f < 8; f++) {
      const p = spec.flipped ? rows[7 - r][7 - f] : rows[r][f];
      if (p === '.') continue;
      const pc = await pieceCanvas(spec, p, Math.round(s));
      const px = x + f * s;
      const py = y + r * s;
      const dark = (r + f) % 2 === 1;
      if (dark && spec.halo && (spec.squares.startsWith('hatch') || spec.squares === 'grey')) ctx.drawImage(haloCanvas(pc, Math.max(1, s * 0.05)), px, py, s, s);
      ctx.drawImage(pc, px, py, s, s);
    }
  // coordinates
  const files = spec.flipped ? 'hgfedcba' : 'abcdefgh';
  const ranks = spec.flipped ? '12345678' : '87654321';
  if (spec.coords === 'inside') {
    ctx.font = `${Math.max(7, s * 0.2)}px sans-serif`;
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 ? SQ_COLORS[spec.squares][0] === '#fff' ? '#666' : SQ_COLORS[spec.squares][0] : '#666';
      ctx.textBaseline = 'top';
      ctx.fillText(ranks[i], x + 2, y + i * s + 2);
      ctx.textBaseline = 'bottom';
      ctx.fillText(files[i], x + i * s + s - s * 0.2, y + 8 * s - 1);
    }
  }
  // frame
  const B = 8 * s;
  ctx.strokeStyle = '#000';
  if (spec.frame === 'thin') {
    ctx.lineWidth = Math.max(1, s * 0.04);
    ctx.strokeRect(x, y, B, B);
  } else if (spec.frame === 'thick') {
    const t = Math.max(2, s * 0.14);
    ctx.lineWidth = t;
    ctx.strokeRect(x - t / 2, y - t / 2, B + t, B + t);
  } else if (spec.frame === 'double') {
    ctx.lineWidth = Math.max(1, s * 0.04);
    ctx.strokeRect(x, y, B, B);
    ctx.lineWidth = Math.max(1.5, s * 0.08);
    const g = s * 0.12;
    ctx.strokeRect(x - g, y - g, B + 2 * g, B + 2 * g);
  }
  if (spec.coords === 'outside') {
    ctx.fillStyle = '#000';
    ctx.font = `${Math.max(8, s * 0.32)}px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const off = spec.frame === 'double' || spec.frame === 'thick' ? s * 0.5 : s * 0.35;
    for (let i = 0; i < 8; i++) {
      ctx.fillText(ranks[i], x - off, y + i * s + s / 2);
      ctx.fillText(files[i], x + i * s + s / 2, y + B + off);
    }
    ctx.textAlign = 'start';
  }
}

const WORDS = 'the white king black queen rook bishop knight pawn move after with threat position attack defence endgame centre file rank square check mate'.split(' ');
function drawText(ctx: CanvasRenderingContext2D, r: () => number, x: number, y: number, w: number, lines: number, size: number) {
  ctx.fillStyle = '#111';
  ctx.font = `${size}px Georgia, serif`;
  ctx.textBaseline = 'alphabetic';
  for (let l = 0; l < lines; l++) {
    let s = '';
    while (ctx.measureText(s).width < w * 0.92) s += pick(r, WORDS) + (r() < 0.15 ? ` ${1 + Math.floor(r() * 30)}.${pick(r, ['Nf3', 'e4', 'Bxc6', 'O-O', 'Qd2', 'Rfe1'])} ` : ' ');
    ctx.fillText(s, x, y + l * size * 1.5);
  }
}

export interface Sample {
  spec: Spec;
  truth: { placement: string; x: number; y: number; size: number }[];
  image: ImageData;
  canvas: HTMLCanvasElement;
}

export async function render(spec: Spec): Promise<Sample> {
  const r = rng(spec.seed);
  const B = spec.sq * 8;
  const margin = Math.round(spec.sq * 1.6);
  const nBoards = spec.layout === 'two' ? 2 : 1;
  const textH = spec.layout === 'single' ? 0 : Math.round(spec.sq * 4);
  const W = spec.layout === 'two' ? B * 2 + margin * 3 : Math.max(B + margin * 2, spec.layout === 'page' ? B * 1.8 : 0);
  const H = B + margin * 2 + textH * 2;
  const c = document.createElement('canvas');
  c.width = Math.round(W);
  c.height = Math.round(H);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  const fontPx = Math.max(9, spec.sq * 0.42);
  if (textH) {
    drawText(ctx, r, margin * 0.5, margin * 0.5 + fontPx, c.width - margin, Math.floor(textH / (fontPx * 1.5)), fontPx);
    drawText(ctx, r, margin * 0.5, textH + B + margin * 2 + fontPx, c.width - margin, Math.floor(textH / (fontPx * 1.5)), fontPx);
  }
  const truth: Sample['truth'] = [];
  for (let b = 0; b < nBoards; b++) {
    const placement = randomPosition(r);
    const x = spec.layout === 'two' ? margin + b * (B + margin) : (c.width - B) / 2;
    const y = textH + margin;
    ctx.save();
    if (spec.rotate) {
      ctx.translate(x + B / 2, y + B / 2);
      ctx.rotate((spec.rotate * Math.PI) / 180);
      ctx.translate(-(x + B / 2), -(y + B / 2));
    }
    await drawBoard(ctx, spec, placement, Math.round(x), Math.round(y));
    ctx.restore();
    truth.push({ placement, x, y, size: B });
  }
  // degradations
  let out = c;
  if (spec.blur) {
    const b2 = document.createElement('canvas');
    b2.width = c.width;
    b2.height = c.height;
    const x2 = b2.getContext('2d')!;
    x2.filter = `blur(${spec.blur}px)`;
    x2.drawImage(c, 0, 0);
    out = b2;
  }
  const octx = out.getContext('2d', { willReadFrequently: true })!;
  const id = octx.getImageData(0, 0, out.width, out.height);
  const d = id.data;
  const tint = spec.paper === 'cream' ? [244, 236, 214] : spec.paper === 'grey' ? [205, 205, 200] : [255, 255, 255];
  const inkLift = spec.paper === 'grey' ? 40 : 0;
  for (let i = 0; i < d.length; i += 4) {
    for (let k = 0; k < 3; k++) {
      let v = d[i + k];
      v = inkLift + (v / 255) * (tint[k] - inkLift);
      if (spec.noise) {
        const u = r() + r() + r() - 1.5;
        v += u * spec.noise * 2;
      }
      d[i + k] = v;
    }
    if (spec.binarize) {
      const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
      d[i] = d[i + 1] = d[i + 2] = l < 150 ? 0 : 255;
    }
  }
  octx.putImageData(id, 0, 0);
  if (spec.jpeg) {
    const url = out.toDataURL('image/jpeg', spec.jpeg);
    const im = await loadImg(url);
    const j = document.createElement('canvas');
    j.width = out.width;
    j.height = out.height;
    j.getContext('2d')!.drawImage(im, 0, 0);
    imgCache.delete(url);
    out = j;
  }
  const image = out.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, out.width, out.height);
  return { spec, truth, image, canvas: out };
}

// ---------------------------------------------------------------- bench

export function randomSpec(r: () => number, seed: number, over: Partial<Spec> = {}, heldout = true): Spec {
  const sets = [
    ...(heldout ? HELDOUT_SETS : SHIPPED_SETS).map((s) => 'svg:' + s),
    ...(heldout ? [] : ['font:merida', ...GLYPH_FONTS.map((f) => 'glyph:' + f)]),
  ];
  const squares = pick<Squares>(r, ['hatch', 'hatch', 'hatch-fine', 'grey', 'grey', 'lightgrey', 'brown', 'green', 'blue']);
  const clean = r() < 0.4;
  return {
    pieces: pick(r, sets),
    squares,
    halo: r() < 0.7,
    frame: pick(r, ['none', 'thin', 'thin', 'thick', 'double']),
    coords: pick(r, ['none', 'none', 'outside', 'outside', 'inside']),
    sq: pick(r, [14, 18, 22, 28, 36, 48]),
    flipped: r() < 0.15,
    rotate: clean ? 0 : r() < 0.3 ? (r() - 0.5) * 3 : 0,
    blur: clean ? 0 : r() < 0.4 ? 0.4 + r() * 0.8 : 0,
    noise: clean ? 0 : r() < 0.4 ? 4 + r() * 10 : 0,
    jpeg: clean ? 0 : r() < 0.4 ? 0.35 + r() * 0.4 : 0,
    paper: clean ? 'white' : pick(r, ['white', 'white', 'cream', 'grey']),
    binarize: !clean && r() < 0.1,
    layout: pick(r, ['single', 'page', 'page', 'two']),
    seed,
    ...over,
  };
}

function expand(p: string) {
  return p.split('/').map((row) => row.replace(/\d/g, (d) => '.'.repeat(+d))).join('');
}

export interface Result {
  spec: Spec;
  found: boolean;
  exact: boolean;
  wrongSquares: number;
  orientationOk: boolean;
  diff: string;
  confidence: number;
  ms: number;
  /** "truth→read" for every wrong square */
  pairs: string[];
}

export async function evaluate(sample: Sample): Promise<Result[]> {
  const t = performance.now();
  const boards = await vision.detect(sample.image);
  const ms = performance.now() - t;
  return sample.truth.map((tr) => {
    const b = boards.find((bb) => Math.abs(bb.x - tr.x) < tr.size * 0.12 && Math.abs(bb.y - tr.y) < tr.size * 0.12 && Math.abs(bb.size - tr.size) < tr.size * 0.15);
    if (!b) return { spec: sample.spec, found: false, exact: false, wrongSquares: 64, orientationOk: false, diff: 'NOT FOUND', confidence: 0, ms, pairs: [] };
    const A = expand(b.placement);
    const T = expand(tr.placement);
    const out: string[] = [];
    const pairs: string[] = [];
    for (let i = 0; i < 64; i++)
      if (A[i] !== T[i]) {
        out.push(`${'abcdefgh'[i % 8]}${8 - (i >> 3)}:${T[i]}→${A[i]}`);
        pairs.push(`${T[i]}→${A[i]}`);
      }
    // orientation error = the reversed placement would have matched better
    const R = [...A].reverse().join('');
    let rev = 0;
    for (let i = 0; i < 64; i++) if (R[i] !== T[i]) rev++;
    return { spec: sample.spec, found: true, exact: out.length === 0, wrongSquares: out.length, orientationOk: !(rev < out.length && b.flipped !== sample.spec.flipped), diff: out.slice(0, 8).join(' '), confidence: b.confidence, ms, pairs };
  });
}

function group(results: Result[], key: (s: Spec) => string) {
  const m = new Map<string, Result[]>();
  for (const r of results) {
    const k = key(r.spec);
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return [...m.entries()]
    .sort()
    .map(([k, rs]) => {
      const found = rs.filter((r) => r.found).length;
      const exact = rs.filter((r) => r.exact).length;
      const sqAcc = 1 - rs.reduce((a, r) => a + r.wrongSquares, 0) / (rs.length * 64);
      return `  ${k.padEnd(22)} n=${String(rs.length).padStart(3)} found=${pct(found / rs.length)} exact=${pct(exact / rs.length)} squares=${(sqAcc * 100).toFixed(1)}%`;
    })
    .join('\n');
}
function confusions(results: Result[]) {
  const m = new Map<string, number>();
  for (const r of results) for (const p of r.pairs) m.set(p, (m.get(p) ?? 0) + 1);
  // fold colour: "b→p" and "B→P" are the same mistake in shape
  const total = [...m.values()].reduce((a, b) => a + b, 0);
  return (
    `${total} wrong squares\n  ` +
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 18)
      .map(([k, v]) => `${k} ${v}`)
      .join('  ')
  );
}
const pct = (v: number) => `${Math.round(v * 100)}%`.padStart(4);

/** Run the bench. `heldout` = piece styles the scanner has never seen. */
export async function bench({ n = 120, seed = 1, heldout = true, over = {} as Partial<Spec>, verbose = false } = {}) {
  const r = rng(seed * 7919);
  const results: Result[] = [];
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    const spec = randomSpec(r, seed * 100000 + i, over, heldout);
    const sample = await render(spec);
    results.push(...(await evaluate(sample)));
  }
  const total = results.length;
  const found = results.filter((r) => r.found).length;
  const exact = results.filter((r) => r.exact).length;
  const sqAcc = 1 - results.reduce((a, r) => a + r.wrongSquares, 0) / (total * 64);
  const orient = results.filter((r) => r.found && !r.orientationOk).length;
  // calibration: how often is a high-confidence answer wrong?
  const hi = results.filter((r) => r.found && r.confidence >= 0.55);
  const lines = [
    `boards=${total} found=${pct(found / total)} exact=${pct(exact / total)} squares=${(sqAcc * 100).toFixed(1)}% orientation-errors=${orient} time=${Math.round((performance.now() - t0) / 1000)}s`,
    `confident(>=0.55): ${hi.length} of which wrong: ${hi.filter((r) => !r.exact).length}`,
    'by pieces:\n' + group(results, (s) => s.pieces),
    'by squares:\n' + group(results, (s) => s.squares),
    'by size:\n' + group(results, (s) => 'sq' + String(s.sq).padStart(2)),
    'by quality:\n' + group(results, (s) => (s.binarize ? 'binarized' : s.jpeg ? 'jpeg' : s.noise ? 'noise' : s.blur ? 'blur' : 'clean') + (s.rotate ? '+rot' : '')),
    'by frame:\n' + group(results, (s) => s.frame + '/' + s.coords),
    'by layout:\n' + group(results, (s) => s.layout + (s.flipped ? ' flipped' : '') + ' ' + s.paper),
    'top confusions (found, orientation right): ' + confusions(results.filter((r) => r.found && r.orientationOk)),
  ];
  if (verbose)
    lines.push(
      'failures:\n' +
        results
          .filter((r) => !r.exact)
          .slice(0, 40)
          .map((r) => `  #${r.spec.seed} ${r.spec.pieces} ${r.spec.squares} sq${r.spec.sq} ${r.spec.frame}/${r.spec.coords}${r.spec.flipped ? ' F' : ''} c=${r.confidence.toFixed(2)}: ${r.diff}`)
          .join('\n'),
    );
  return lines.join('\n');
}

/** Show one sample on the page for eyeballing (dev aid). */
export async function show(spec: Partial<Spec> & { seed: number }, heldout = true) {
  const r = rng(spec.seed);
  const s = await render(randomSpec(r, spec.seed, spec, heldout));
  const res = await evaluate(s);
  let el = document.getElementById('synth-preview') as HTMLImageElement | null;
  if (!el) {
    el = document.createElement('img');
    el.id = 'synth-preview';
    el.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;max-width:100vw;max-height:100vh;background:#fff;border:2px solid red';
    el.onclick = () => el!.remove();
    document.body.appendChild(el);
  }
  el.src = s.canvas.toDataURL();
  return { spec: s.spec, truth: s.truth.map((t) => t.placement), res };
}

/** Re-create the i-th sample of a bench run. */
export function replaySpec(i: number, { seed = 1, heldout = true, over = {} as Partial<Spec> } = {}) {
  const r = rng(seed * 7919);
  let spec: Spec | null = null;
  for (let k = 0; k <= i; k++) spec = randomSpec(r, seed * 100000 + k, over, heldout);
  return spec!;
}

/** Run the scanner stages on the main thread and dump the given squares (e.g. ['h4','b2']). */
export async function debugSample(spec: Spec, squares: string[] = []) {
  const im = await import('../lib/vision/image');
  const lo = await import('../lib/vision/locate');
  const ce = await import('../lib/vision/cells');
  const smp = await render(spec);
  const { width: w, height: h, data } = smp.image;
  const img = im.makeImg(w, h, im.normalizePaper(im.toGray(data, w, h), w, h));
  const cands = [...lo.componentBoxes(img, 2, 200), ...lo.componentBoxes(img, 4, 228)];
  const out: string[] = [`truth ${smp.truth.map((t) => `${t.placement} @${Math.round(t.x)},${Math.round(t.y)} s${t.size}`).join(' | ')}`, `cands ${JSON.stringify(cands)}`];
  const want = squares.map((sq) => {
    const f = sq.charCodeAt(0) - 97;
    const r = 8 - Number(sq[1]);
    return spec.flipped ? 63 - (r * 8 + f) : r * 8 + f;
  });
  ce.cellDebug.fn = (i, info) => {
    if (!want.includes(i)) return;
    const C = info.C as number;
    const g = info.g as Float32Array;
    const fg = info.fg as Uint8Array;
    const sil = info.sil as Uint8Array;
    const rows: string[] = [];
    for (let y = 0; y < C; y++) {
      let l = '';
      for (let x = 0; x < C; x++) {
        const q = y * C + x;
        l += sil[q] ? (fg[q] ? '#' : 'o') : fg[q] ? '-' : g[q] > 0.8 ? '.' : ':';
      }
      rows.push(l);
    }
    out.push(`square ${i} ${JSON.stringify({ occ: info.occ, conf: info.conf, a: info.a, hh: info.hh, ww: info.ww, light: info.light, hatched: info.hatched, Dn: info.Dn, ink: info.ink, L: info.Lraw })}\n${rows.join('\n')}`);
  };
  try {
    for (const cb of cands.slice(0, 3)) {
      const fit = lo.fitBoard(img, cb);
      if (!fit) {
        out.push('fit null for ' + JSON.stringify(cb));
        continue;
      }
      out.push(`fit x=${fit.x.toFixed(1)} y=${fit.y.toFixed(1)} cw=${fit.cw.toFixed(2)} ch=${fit.ch.toFixed(2)} angle=${((fit.angle * 180) / Math.PI).toFixed(2)} page=${JSON.stringify(fit.page)} g=${JSON.stringify(fit.g)}`);
      const g = fit.g;
      ce.analyzeBoard(fit.crop, fit.x, fit.y, fit.cw, fit.ch, Math.max(g.L, g.D), Math.min(g.L, g.D), g.contrast >= 0);
      break;
    }
  } finally {
    ce.cellDebug.fn = null;
  }
  return out.join('\n');
}

/**
 * Learning bench: "books" with one consistent style. The scanner learns from the
 * first `teach` diagrams (as if the user had confirmed them) and re-reads the rest.
 */
export async function learnBench({ books = 10, perBook = 8, teach = 2, seed = 5, heldout = true } = {}) {
  const { learnSamples } = await import('../lib/vision/features');
  const r = rng(seed * 104729);
  let before = 0;
  let after = 0;
  let exactB = 0;
  let exactA = 0;
  let n = 0;
  const lines: string[] = [];
  for (let k = 0; k < books; k++) {
    const style = randomSpec(r, seed * 100000 + k * 100, { layout: 'single', rotate: 0 }, heldout);
    const items: { truth: string; flipped: boolean; board: Awaited<ReturnType<typeof vision.detect>>[number] | null }[] = [];
    for (let j = 0; j < perBook; j++) {
      const spec = { ...style, seed: style.seed + j + 1, flipped: j === perBook - 1 ? !style.flipped : style.flipped };
      const smp = await render(spec);
      const boards = await vision.detect(smp.image);
      items.push({ truth: smp.truth[0].placement, flipped: spec.flipped, board: boards[0] ?? null });
    }
    const samples = items.slice(0, teach).flatMap((it) => (it.board ? learnSamples(it.board.features, it.truth, it.flipped) : []));
    vision.setBook(samples);
    const rest = items.slice(teach).filter((it) => it.board);
    const reread = await vision.classify(rest.map((it) => ({ features: it.board!.features })));
    vision.setBook([]);
    let b0 = 0;
    let a0 = 0;
    rest.forEach((it, i) => {
      const T = expand(it.truth);
      const B = expand(it.board!.placement);
      const A = expand(reread[i].placement);
      let wb = 0;
      let wa = 0;
      for (let q = 0; q < 64; q++) {
        if (B[q] !== T[q]) wb++;
        if (A[q] !== T[q]) wa++;
      }
      b0 += wb;
      a0 += wa;
      if (!wb) exactB++;
      if (!wa) exactA++;
      n++;
    });
    before += b0;
    after += a0;
    lines.push(`  ${style.pieces.padEnd(18)} ${style.squares.padEnd(10)} sq${style.sq} wrong squares ${b0} → ${a0} (${rest.length} diagrams, ${samples.length} samples)`);
  }
  return [
    `diagrams=${n} squares before=${(100 - (before / (n * 64)) * 100).toFixed(1)}% after=${(100 - (after / (n * 64)) * 100).toFixed(1)}% exact ${exactB} → ${exactA}`,
    ...lines,
  ].join('\n');
}
