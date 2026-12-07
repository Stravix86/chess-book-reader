/// <reference lib="webworker" />
/**
 * Chess diagram scanner (runs in a Web Worker).
 *
 *   image.ts    paper normalisation, sampling, rotation
 *   locate.ts   board candidates, skew, grid fitting, checkerboard verification
 *   cells.ts    per-square segmentation and features
 *   classify.ts piece identification, clustering, chess constraints, orientation,
 *               confidence
 *
 * Messages: init (reference piece sets), book (pieces learned from the current
 * book), detect (find + read boards in an image), classify (re-read boards from
 * stored features, e.g. after learning).
 */
import { makeImg, normalizePaper, toGray } from './image';
import { componentBoxes, fitBoard, iou, type Box } from './locate';
import { analyzeBoard } from './cells';
import { buildLibrary, classify, setBookLibrary, setLibrary } from './classify';
import { dequantize, pack, unpack } from './features';
import { NO_BITMAPS, type ClassifyRequest, type DetectRequest, type DetectedBoard, type LearnedSample, type Reading, type WorkerIn } from './protocol';

function setBook(samples: LearnedSample[]) {
  setBookLibrary(
    samples.map((s) => ({ piece: s.piece, set: 'book', shape: dequantize(s.shape, false), lum: dequantize(s.lum, true), relH: s.relH, aspect: s.aspect, book: true })),
  );
}

function gridQuality(consistency: number) {
  return Math.max(0.3, Math.min(1, (consistency - 0.75) / 0.2));
}

/** A page picture's pixels, read here rather than on the main thread when it came as a bitmap. */
function pixelsOf(req: DetectRequest): Uint8ClampedArray {
  if (req.data) return req.data;
  const bmp = req.bitmap!;
  const ctx = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(req.width, req.height).getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bmp.close();
    throw new Error(NO_BITMAPS);
  }
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return ctx.getImageData(0, 0, req.width, req.height).data;
}

function detect(req: DetectRequest): DetectedBoard[] {
  const { width: w, height: h } = req;
  const img = makeImg(w, h, normalizePaper(toGray(pixelsOf(req), w, h), w, h));
  const cands: Box[] = [...componentBoxes(img, 2, 200), ...componentBoxes(img, 4, 228)];
  // bigger candidates first: a board beats a piece of it
  cands.sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0));
  const found: DetectedBoard[] = [];
  const boxes: Box[] = [];
  for (const cb of cands) {
    if (boxes.some((b) => iou(b, cb) > 0.4 || (cb.x0 >= b.x0 - 4 && cb.y0 >= b.y0 - 4 && cb.x1 <= b.x1 + 4 && cb.y1 <= b.y1 + 4))) continue;
    const fit = fitBoard(img, cb);
    if (!fit) continue;
    if (boxes.some((b) => iou(b, fit.page) > 0.3)) continue;
    const { g } = fit;
    const cells = analyzeBoard(fit.crop, fit.x, fit.y, fit.cw, fit.ch, Math.max(g.L, g.D), Math.min(g.L, g.D), g.contrast >= 0);
    // a "board" with almost nothing that looks like pieces and no clear checkerboard is
    // more likely a table or a picture
    if (!cells.occupied.some(Boolean) && g.consistency < 0.9) continue;
    const quality = gridQuality(g.consistency);
    const reading = classify({ feats: cells.feats, occupied: cells.occupied, occConf: cells.occConf, gridQuality: quality });
    const p = fit.page;
    boxes.push(p);
    found.push({
      x: p.x0,
      y: p.y0,
      size: ((p.x1 - p.x0) + (p.y1 - p.y0)) / 2,
      angle: fit.angle,
      placement: reading.placement,
      confidence: reading.confidence,
      flipped: reading.flipped,
      squares: reading.squares,
      features: pack(cells.feats, cells.occupied, cells.occConf, quality),
    });
  }
  return found.sort((a, b) => a.y - b.y || a.x - b.x);
}

function reclassify(req: ClassifyRequest): Reading[] {
  return req.items.map(({ features, flippedHint }) => {
    const u = unpack(features);
    const r = classify({ ...u, flippedHint });
    return { placement: r.placement, confidence: r.confidence, flipped: r.flipped, squares: r.squares };
  });
}

const post = (m: unknown) => (self as unknown as Worker).postMessage(m);

self.onmessage = (e: MessageEvent<WorkerIn>) => {
  const msg = e.data;
  try {
    if (msg.type === 'init') {
      setLibrary(buildLibrary(msg.templates));
      post({ type: 'ready' });
    } else if (msg.type === 'book') {
      setBook(msg.samples);
    } else if (msg.type === 'detect') {
      post({ type: 'result', id: msg.id, boards: detect(msg) });
    } else if (msg.type === 'classify') {
      post({ type: 'result', id: msg.id, readings: reclassify(msg) });
    }
  } catch (err) {
    if ('id' in msg) post({ type: 'result', id: msg.id, error: err instanceof Error ? err.message : String(err) });
    else post({ type: 'error', error: String(err) });
  }
};
