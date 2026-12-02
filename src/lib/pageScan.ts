import { renderPage, type PDFPageProxy } from './pdf';
import { vision, VisionError } from './vision/client';
import type { DetectedBoard } from './vision/protocol';
import { quiet } from './quiet';

const mean = (bs: DetectedBoard[]) => bs.reduce((a, b) => a + b.confidence, 0) / Math.max(1, bs.length);

async function scanAt(page: PDFPageProxy, canvas: HTMLCanvasElement, width: number) {
  await quiet();
  await renderPage(page, canvas, width, true);
  // reading a page's pixels is one long step on the main thread: not mid-gesture
  await quiet();
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return vision.detect(ctx.getImageData(0, 0, canvas.width, canvas.height));
}

/**
 * Find and read the diagrams on a PDF page. The page is read again with more pixels
 * when its diagrams are small (several to a page), or when a reading is unsure: pieces
 * on hatched dark squares (as in many scanned books) are told apart reliably only at
 * about 80 pixels a square. The second reading is kept when it finds as many boards and,
 * for unsure ones, reads them with more confidence.
 */
export async function detectPdfPage(page: PDFPageProxy): Promise<{ canvas: HTMLCanvasElement; boards: DetectedBoard[] }> {
  const base = page.getViewport({ scale: 1 });
  const w0 = Math.round(Math.min(base.width * 2.4, Math.max(1300, base.width * 1.6)));
  let canvas = document.createElement('canvas');
  let boards = await scanAt(page, canvas, w0);
  if (!boards.length) return { canvas, boards };
  const smallest = Math.min(...boards.map((b) => b.size / 8));
  const small = smallest < 44;
  let factor = small ? 52 / smallest : 0;
  const unsure = boards.filter((b) => b.confidence < 0.8);
  if (unsure.length) {
    const sq = Math.min(...unsure.map((b) => b.size / 8));
    if (sq < 76) factor = Math.max(factor, 84 / sq);
  }
  const width = Math.round(Math.min(4200, w0 * Math.min(3, factor)));
  if (factor && width > w0 * 1.2) {
    const big = document.createElement('canvas');
    try {
      const again = await scanAt(page, big, width);
      if (again.length >= boards.length && (small || mean(again) > mean(boards))) {
        canvas.width = canvas.height = 0;
        canvas = big;
        boards = again;
      } else big.width = big.height = 0;
    } catch (e) {
      big.width = big.height = 0;
      if (!(e instanceof VisionError)) throw e;
      console.warn('high-resolution rescan failed; keeping the first reading', e);
    }
  }
  return { canvas, boards };
}
