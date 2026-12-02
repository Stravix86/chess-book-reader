/**
 * Dev-only benchmark for the diagram recognizer (not imported by the app).
 * In the browser console on the dev server:
 *   (await import('/src/dev/visionBench.ts')).run()
 */
import { detectPdfPage } from '../lib/pageScan';
import { openPdf, renderPage } from '../lib/pdf';
import { vision } from '../lib/vision/client';

const EXPECTED: Record<number, string> = {
  2: 'rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R',
  4: '6k1/5ppp/8/8/8/8/5PPP/3R2K1',
  5: '1K1k4/1P6/8/8/8/8/r7/2R5',
  6: 'r1bqk2r/pppp1ppp/2n2n2/8/1bBPP3/5N2/PP3PPP/RNBQK2R',
  7: 'r1b3kr/ppp1Nppp/8/8/8/8/PPP2PPP/R1B1K2R',
};

function diff(a: string, b: string) {
  const ex = (p: string) => p.split('/').map((r) => r.replace(/\d/g, (d) => '.'.repeat(Number(d)))).join('');
  const A = ex(a);
  const B = ex(b);
  const out: string[] = [];
  for (let i = 0; i < 64; i++) if (A[i] !== B[i]) out.push(`${'abcdefgh'[i % 8]}${8 - (i >> 3)}:${B[i]}→${A[i]}`);
  return out.join(' ');
}

export async function run(widths = [1007, 700, 1400], url = '/samples/chess-primer-sample.pdf', sequential = false) {
  const expected: Record<number, string> = sequential
    ? Object.fromEntries(Object.values(EXPECTED).map((f, i) => [i + 2, f]))
    : EXPECTED;
  const doc = await openPdf(await (await fetch(url + '?' + Date.now())).arrayBuffer());
  const lines: string[] = [];
  let ok = 0;
  let total = 0;
  for (const w of widths)
    for (const [pn, fen] of Object.entries(expected)) {
      const page = await doc.getPage(Number(pn));
      const c = document.createElement('canvas');
      await renderPage(page, c, w);
      const t = performance.now();
      const res = await vision.detect(c.getContext('2d')!.getImageData(0, 0, c.width, c.height));
      const ms = Math.round(performance.now() - t);
      const r = res[0];
      total++;
      if (r && r.placement === fen) ok++;
      lines.push(`${w} p${pn} ${ms}ms ${!r ? 'NONE' : r.placement === fen ? 'OK' : 'BAD ' + diff(r.placement, fen)} c=${r?.confidence.toFixed(2)}`);
    }
  return `${ok}/${total} correct\n` + lines.join('\n');
}

/** Dump segmentation and piece costs for some squares of a sample-book page (dev only). */
export async function inspect(pn: number, width: number, squares: string[], url = '/samples/chess-primer-sample.pdf', board = 0) {
  const im = await import('../lib/vision/image');
  const lo = await import('../lib/vision/locate');
  const ce = await import('../lib/vision/cells');
  const cl = await import('../lib/vision/classify');
  const { loadTemplates } = await import('../lib/vision/client');
  cl.setLibrary(cl.buildLibrary(await loadTemplates()));
  const doc = await openPdf(await (await fetch(url)).arrayBuffer());
  const page = await doc.getPage(pn);
  const c = document.createElement('canvas');
  await renderPage(page, c, width);
  const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
  const img = im.makeImg(c.width, c.height, im.normalizePaper(im.toGray(data.data, c.width, c.height), c.width, c.height));
  const cands = [...lo.componentBoxes(img, 2, 200), ...lo.componentBoxes(img, 4, 228)];
  // like the worker: big candidates first, skip ones overlapping a board already fitted
  cands.sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0));
  const fits: NonNullable<ReturnType<typeof lo.fitBoard>>[] = [];
  for (const cb of cands) {
    if (fits.some((f) => lo.iou(f.page, cb) > 0.3)) continue;
    const f = lo.fitBoard(img, cb);
    if (f && !fits.some((g) => lo.iou(g.page, f.page) > 0.3)) fits.push(f);
  }
  fits.sort((a, b) => a.page.y0 - b.page.y0 || a.page.x0 - b.page.x0);
  const fit = fits[board];
  if (!fit) return 'no board';
  const want = squares.map((sq) => (8 - Number(sq[1])) * 8 + (sq.charCodeAt(0) - 97));
  const out: string[] = [`fit x=${fit.x} y=${fit.y} cw=${fit.cw.toFixed(2)} g=${JSON.stringify(fit.g)}`];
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
    const core = ce.erode(fg, C, 1);
    const crows: string[] = [];
    for (let y = 0; y < C; y++) crows.push(Array.from(core.slice(y * C, y * C + C), (v) => (v ? '#' : '.')).join(''));
    out.push(`square ${i} occ=${info.occ} conf=${(info.conf as number).toFixed(2)} hh=${(info.hh as number).toFixed(2)} stroke=${JSON.stringify(ce.strokeShape(sil, C))} cross r1=${ce.isCrossMark(fg, C, 1)} r0=${ce.isCrossMark(fg, C, 0)}\n${rows.join('\n')}\ncore r1:\n${crows.join('\n')}`);
  };
  const cells = ce.analyzeBoard(fit.crop, fit.x, fit.y, fit.cw, fit.ch, Math.max(fit.g.L, fit.g.D), Math.min(fit.g.L, fit.g.D), fit.g.contrast >= 0);
  ce.cellDebug.fn = null;
  const { referenceHeight } = await import('../lib/vision/features');
  cl.classifyDebug.fn = (info) => {
    for (const i of want) {
      const top = (r: Record<string, number>) =>
        Object.entries(r)
          .sort((a, b) => a[1] - b[1])
          .slice(0, 5)
          .map(([k, v]) => `${k || '.'}:${v.toFixed(3)}`)
          .join(' ');
      out.push(`costs ${i}: ${top(info.costs[i])}\nblend ${i}: ${top(info.blended[i])} cluster=${JSON.stringify(info.clusters.find((m) => m.includes(i)))}`);
    }
    out.push('pre-constraint labels: ' + info.labels.map((l) => l || '.').join(''));
  };
  const r = cl.classify({ feats: cells.feats, occupied: cells.occupied, occConf: cells.occConf, gridQuality: 1 });
  cl.classifyDebug.fn = null;
  out.push('placement ' + r.placement + ' conf ' + r.confidence.toFixed(2));
  const refH = referenceHeight(cells.feats.filter((f) => !!f).map((f) => f!.h));
  for (const i of want) if (cells.feats[i]) out.push(`explain ${i}: ` + JSON.stringify(cl.explainCosts(cells.feats[i]!, refH)));
  return out.join('\n');
}

/** Show each board found on a PDF page next to what was read (dev only). */
export async function showBoards(url: string, pages: number[], width = 1300, size = 220) {
  const doc = await openPdf(await (await fetch(url)).arrayBuffer());
  document.body.innerHTML = '';
  document.body.style.cssText = 'margin:0;background:#fff;font:12px system-ui;display:flex;flex-wrap:wrap;gap:8px;padding:8px';
  const glyph: Record<string, string> = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙', k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
  const lines: string[] = [];
  for (const pn of pages) {
    const page = await doc.getPage(pn);
    let c = document.createElement('canvas');
    // width 0: the app's own rule (page-relative width, rescan small boards larger)
    const base = page.getViewport({ scale: 1 });
    const w0 = width || Math.round(Math.min(base.width * 2.4, Math.max(1300, base.width * 1.6)));
    await renderPage(page, c, w0);
    let boards = await vision.detect(c.getContext('2d')!.getImageData(0, 0, c.width, c.height));
    const smallest = Math.min(...boards.map((b) => b.size / 8));
    if (!width && boards.length && smallest < 44) {
      const w1 = Math.round(Math.min(4200, w0 * Math.min(2.5, 52 / smallest)));
      if (w1 > w0 * 1.2) {
        const big = document.createElement('canvas');
        await renderPage(page, big, w1);
        const again = await vision.detect(big.getContext('2d')!.getImageData(0, 0, big.width, big.height));
        if (again.length >= boards.length) {
          c = big;
          boards = again;
        }
      }
    }
    boards.forEach((b, i) => {
      const box = document.createElement('div');
      box.style.cssText = `display:flex;gap:4px;align-items:flex-start;border:1px solid #ccc;padding:4px`;
      const crop = document.createElement('canvas');
      crop.width = crop.height = size;
      crop.getContext('2d')!.drawImage(c, b.x, b.y, b.size, b.size, 0, 0, size, size);
      const grid = document.createElement('div');
      grid.style.cssText = `display:grid;grid-template-columns:repeat(8,${size / 8}px);grid-auto-rows:${size / 8}px;font-size:${size / 10}px;line-height:${size / 8}px;text-align:center`;
      const rows = b.placement.split('/').map((r) => r.replace(/\d/g, (d) => '.'.repeat(+d)));
      const doubt = new Set(b.squares.map((q, k) => (q.confidence < 0.75 ? k : -1)));
      rows.join('').split('').forEach((ch, k) => {
        const cell = document.createElement('div');
        const dark = ((k >> 3) + (k & 7)) % 2 === 1;
        // show in the picture's orientation
        cell.style.background = doubt.has(k) ? '#f6c26b' : dark ? '#bbb' : '#eee';
        cell.textContent = glyph[ch] ?? '';
        grid.appendChild(cell);
      });
      if (b.flipped) grid.style.transform = 'rotate(180deg)';
      const cap = document.createElement('div');
      cap.textContent = `p${pn}#${i} c=${b.confidence.toFixed(2)}${b.flipped ? ' flipped' : ''}`;
      const col = document.createElement('div');
      col.append(cap, crop);
      box.append(col, grid);
      document.body.appendChild(box);
      lines.push(`p${pn}#${i} ${b.placement} c=${b.confidence.toFixed(2)}`);
    });
  }
  return lines.join('\n');
}

// ------------------------------------------------------------------ book survey

type SurveyBoard = { pn: number; i: number; placement: string; conf: number; flipped: boolean; sq: number; thumb: string; doubts: number[] };
type Survey = { url: string; pages: number; sampled: number; textPages: number; ms: number; boards: SurveyBoard[]; errors: string[] };
const surveys: Record<string, Survey> = ((globalThis as Record<string, unknown>).__surveys ??= {}) as Record<string, Survey>;

/** Scan a page the way the app does (page-relative width, small boards rescanned larger). */
async function appDetect(page: Awaited<ReturnType<Awaited<ReturnType<typeof openPdf>>['getPage']>>) {
  return detectPdfPage(page);
}

/** Scan every `step`-th page of a book (or the listed pages) and keep thumbnails for review. */
export async function survey(url: string, step = 1, only?: number[]) {
  const t0 = performance.now();
  const doc = await openPdf(await (await fetch(url)).arrayBuffer());
  const s: Survey = { url, pages: doc.numPages, sampled: 0, textPages: 0, ms: 0, boards: [], errors: [] };
  surveys[url] = s;
  const list = only ?? Array.from({ length: Math.ceil(doc.numPages / step) }, (_, k) => 1 + k * step);
  for (const pn of list) {
    if (pn > doc.numPages) continue;
    try {
      const page = await doc.getPage(pn);
      const tc = await page.getTextContent();
      if (tc.items.some((it) => 'str' in it && it.str.trim())) s.textPages++;
      const { canvas, boards } = await appDetect(page);
      boards.forEach((b, i) => {
        const t = document.createElement('canvas');
        t.width = t.height = 200;
        t.getContext('2d')!.drawImage(canvas, b.x, b.y, b.size, b.size, 0, 0, 200, 200);
        s.boards.push({
          pn,
          i,
          placement: b.placement,
          conf: b.confidence,
          flipped: b.flipped,
          sq: Math.round(b.size / 8),
          thumb: t.toDataURL('image/jpeg', 0.8),
          doubts: b.squares.flatMap((q, k) => (q.confidence < 0.75 ? [k] : [])),
        });
      });
      canvas.width = canvas.height = 0;
      page.cleanup();
    } catch (e) {
      s.errors.push(`p${pn}: ${e instanceof Error ? e.message : String(e)}`);
    }
    s.sampled++;
  }
  s.ms = Math.round(performance.now() - t0);
  return summary(url);
}

export function summary(url: string) {
  const s = surveys[url];
  if (!s) return 'not surveyed';
  const pagesWith = new Set(s.boards.map((b) => b.pn)).size;
  const unsure = s.boards.filter((b) => b.conf < 0.8).length;
  return `${url.split('/').pop()}: ${s.pages}p sampled=${s.sampled} text=${s.textPages} boards=${s.boards.length} on ${pagesWith} pages, unsure=${unsure}, errors=${s.errors.length} ${Math.round(s.ms / Math.max(1, s.sampled))}ms/page`;
}

/** Thumbnails next to the reading; doubtful squares in amber. */
export function gallery(url: string, from = 0, count = 40, size = 150) {
  const s = surveys[url];
  if (!s) return 'not surveyed';
  const glyph: Record<string, string> = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙', k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
  document.body.innerHTML = '';
  document.body.style.cssText = 'margin:0;background:#fff;font:11px system-ui;display:flex;flex-wrap:wrap;gap:6px;padding:6px';
  s.boards.slice(from, from + count).forEach((b, k) => {
    const box = document.createElement('div');
    box.style.cssText = 'display:flex;gap:3px;border:1px solid #ccc;padding:3px';
    const img = document.createElement('img');
    img.src = b.thumb;
    img.width = img.height = size;
    const grid = document.createElement('div');
    grid.style.cssText = `display:grid;grid-template-columns:repeat(8,${size / 8}px);grid-auto-rows:${size / 8}px;font-size:${size / 10}px;line-height:${size / 8}px;text-align:center`;
    const rows = b.placement.split('/').map((r) => r.replace(/\d/g, (d) => '.'.repeat(+d)));
    rows.join('').split('').forEach((ch, q) => {
      const cell = document.createElement('div');
      const dark = ((q >> 3) + (q & 7)) % 2 === 1;
      cell.style.background = b.doubts.includes(q) ? '#f6c26b' : dark ? '#bbb' : '#eee';
      cell.textContent = glyph[ch] ?? '';
      grid.appendChild(cell);
    });
    if (b.flipped) grid.style.transform = 'rotate(180deg)';
    const cap = document.createElement('div');
    cap.style.cssText = 'position:absolute;background:#fffc;padding:0 2px';
    cap.textContent = `#${from + k} p${b.pn}.${b.i} c${b.conf.toFixed(2)} sq${b.sq}`;
    const col = document.createElement('div');
    col.style.position = 'relative';
    col.append(cap, img);
    box.append(col, grid);
    document.body.appendChild(box);
  });
  return `${Math.min(count, s.boards.length - from)} of ${s.boards.length}`;
}

/** Thumbnails of whole sampled pages with nothing found (to spot missed diagrams). */
export async function missed(url: string, pages: number[], width = 360) {
  const doc = await openPdf(await (await fetch(url)).arrayBuffer());
  document.body.innerHTML = '';
  document.body.style.cssText = 'margin:0;background:#fff;font:11px system-ui;display:flex;flex-wrap:wrap;gap:6px;padding:6px';
  for (const pn of pages) {
    const c = document.createElement('canvas');
    await renderPage(await doc.getPage(pn), c, width);
    const col = document.createElement('div');
    col.textContent = `p${pn}`;
    col.appendChild(c);
    document.body.appendChild(col);
  }
}

export function surveyData(url: string) {
  const s = surveys[url];
  return s && { ...s, boards: s.boards.map(({ thumb: _t, ...b }) => b) };
}

// ------------------------------------------------------------------ verified real books
// Positions checked by eye against the page (dev-fixtures, not shipped).
const TRUTH: Record<string, Record<number, string[]>> = {
  '/dev-fixtures/books/DEGM.pdf': {
    18: ['1k6/8/1K6/1P6/8/8/8/8', '8/3k4/8/3K4/3P4/8/8/8', '5k2/8/8/8/1P6/8/8/3K4'],
    19: ['8/8/3p4/3P4/5k2/3K4/8/8', '2k5/8/8/7p/8/8/6P1/5K2', '8/8/5pk1/5r2/R7/5K2/8/8'],
    20: ['8/8/8/4p1p1/8/5P2/6K1/3k4', '8/1k6/1p6/1K6/P1P5/8/8/8', '8/5p2/8/6Pk/5P2/8/8/7K'],
    21: ['8/8/2p5/k1p1K3/p1P5/P7/8/8', '8/4k3/3p4/3P4/2P5/8/8/5K2'],
    // 1-37 "The Rule of the Square": a dotted square drawn across the board
    29: ['8/8/8/8/8/1P5k/8/7K'],
    22: ['8/8/8/1p1k4/pR6/PP6/3q4/1K6', '8/8/1p6/1p6/k7/2P5/PK6/8', '8/8/8/1p4k1/1P3p2/5K2/6P1/8', '8/5p2/4k1p1/6Rp/3K3P/5rP1/8/8', '3b4/p6k/8/2R5/8/5P2/1r3N1K/8'],
  },
  // Capablanca, Chess Fundamentals (1921): yellowed scan, faint hatching, small pieces
  '/dev-fixtures/books/ia/chessfundamental00capa/chessfundamental00capa.pdf': {
    61: ['4k3/8/8/1p5p/1P5P/8/8/4K3'],
    66: ['k7/8/1K1NN3/8/8/8/8/8'],
  },
  '/dev-fixtures/books/ia/2006700ChessProblems/2006700ChessProblems.pdf': {
    11: ['8/3R4/2n4B/2PBP3/K2kP3/2p3P1/2P5/6N1', '8/3R4/2nN3B/2P1P3/2Bk4/K5P1/1P6/6N1'],
  },
};

/** Read the verified diagrams at the app's resolution (0) and fixed widths; count exact boards. */
export async function truth(widths = [0, 1300, 1600, 2000], extra: Record<string, Record<number, string[]>> = {}) {
  const all = { ...TRUTH, ...extra };
  const lines: string[] = [];
  const tot: Record<number, [number, number]> = {};
  for (const [url, pages] of Object.entries(all)) {
    const doc = await openPdf(await (await fetch(url)).arrayBuffer());
    for (const w of widths) {
      tot[w] ??= [0, 0];
      for (const [pn, want] of Object.entries(pages)) {
        const page = await doc.getPage(+pn);
        let boards: Awaited<ReturnType<typeof vision.detect>>;
        if (w) {
          const c = document.createElement('canvas');
          await renderPage(page, c, w);
          boards = await vision.detect(c.getContext('2d')!.getImageData(0, 0, c.width, c.height));
          c.width = c.height = 0;
        } else {
          const r = await appDetect(page);
          boards = r.boards;
          r.canvas.width = r.canvas.height = 0;
        }
        const ex = (f: string) => f.split('/').map((r) => r.replace(/\d/g, (d) => '.'.repeat(+d))).join('');
        const dist = (a: string, b: string) => [...ex(a)].filter((ch, k) => ch !== ex(b)[k]).length;
        want.forEach((fen, i) => {
          // boards side by side can come back in either order: compare with the closest
          const pick = boards.length ? boards.reduce((a, b) => (dist(b.placement, fen) < dist(a.placement, fen) ? b : a)) : undefined;
          const got = pick?.placement ?? 'none';
          tot[w][1]++;
          if (got === fen) tot[w][0]++;
          else lines.push(`w${w} ${url.split('/').pop()} p${pn}#${i} ${got === 'none' ? 'MISSING' : diff(got, fen)} c=${pick?.confidence.toFixed(2)}`);
        });
      }
    }
  }
  return Object.entries(tot).map(([w, [ok, n]]) => `w${w}: ${ok}/${n}`).join('  ') + '\n' + lines.join('\n');
}

/** Per-square confidence for every board on a page, read at the app's resolution. */
export async function squareConf(url: string, pn: number) {
  const doc = await openPdf(await (await fetch(url)).arrayBuffer());
  const { boards } = await appDetect(await doc.getPage(pn));
  const files = 'abcdefgh';
  return boards.map(
    (b) =>
      `${b.placement} c=${b.confidence.toFixed(2)} ` +
      b.squares
        .flatMap((q, k) => (q.confidence < 0.55 ? [`${files[k % 8]}${8 - Math.floor(k / 8)}:${q.label || '.'}${q.confidence}`] : []))
        .join(' '),
  );
}
