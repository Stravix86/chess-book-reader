import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { isBusy, quiet } from './quiet';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import type { TextChunk } from '../types';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type { PDFDocumentProxy, PDFPageProxy };

const tasks = new WeakMap<PDFDocumentProxy, { destroy: () => Promise<void> }>();

export async function openPdf(data: ArrayBuffer): Promise<PDFDocumentProxy> {
  // absolute URLs: pdf.js resolves these inside its worker
  const base = new URL(`${import.meta.env.BASE_URL}pdfjs/`, location.href).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    // JPEG 2000 / JBIG2 decoders: scanned books store their pages this way
    wasmUrl: base + 'wasm/',
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    iccUrl: base + 'iccs/',
    // keeps each font's name, which says whether it is bold (books print main lines in bold)
    fontExtraProperties: true,
  });
  const doc = await task.promise;
  tasks.set(doc, task);
  return doc;
}

export function closePdf(doc: PDFDocumentProxy) {
  tasks.get(doc)?.destroy();
}

export async function pageSizes(doc: PDFDocumentProxy): Promise<{ w: number; h: number }[]> {
  const out: { w: number; h: number }[] = [];
  const BATCH = 16;
  for (let i = 0; i < doc.numPages; i += BATCH) {
    const pages = await Promise.all(
      Array.from({ length: Math.min(BATCH, doc.numPages - i) }, (_, k) => doc.getPage(i + k + 1)),
    );
    for (const p of pages) {
      const v = p.getViewport({ scale: 1 });
      out.push({ w: v.width, h: v.height });
    }
  }
  return out;
}

/** Render a page into a canvas with the given CSS-pixel width. */
/**
 * Draw a page at a width in pixels. With `background`, the drawing (done in short slices
 * on the main thread) pauses while the user is dragging or scrolling.
 */
export async function renderPage(page: PDFPageProxy, canvas: HTMLCanvasElement, pixelWidth: number, background = false) {
  const base = page.getViewport({ scale: 1 });
  const scale = pixelWidth / base.width;
  const vp = page.getViewport({ scale });
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const task = page.render({ canvas, viewport: vp });
  if (background) task.onContinue = (cont: () => void) => (isBusy() ? void quiet().then(cont) : cont());
  await task.promise;
  return task;
}

/** Font names that mean a heavier weight: Bold, Black, Heavy, Demi, Semibold, "Bd". */
const HEAVY = /bold|black|heavy|demi|semibd|extrabd|ultrabd|(?:^|[-_ ,+])(?:bd|sb|db)(?:it|i)?$/i;

/** Which of the page's fonts are bold. Fonts load as the page is drawn; otherwise load them here. */
async function boldFonts(page: PDFPageProxy, names: Set<string>): Promise<Set<string>> {
  const objs = page.commonObjs as unknown as { has(id: string): boolean; get(id: string): unknown };
  if ([...names].some((n) => !objs.has(n))) await page.getOperatorList().catch(() => null);
  const out = new Set<string>();
  for (const n of names) {
    try {
      if (!objs.has(n)) continue;
      const f = objs.get(n) as { name?: string; bold?: boolean; black?: boolean } | null;
      if (f && (f.bold || f.black || HEAVY.test((f.name ?? '').replace(/^[A-Z]{6}\+/, '')))) out.add(n);
    } catch {
      /* not a font we can read */
    }
  }
  return out;
}

export async function pageText(page: PDFPageProxy): Promise<TextChunk[]> {
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const names = new Set<string>();
  for (const it of tc.items) if ('fontName' in it && it.str) names.add(it.fontName);
  const bold = await boldFonts(page, names);
  const out: TextChunk[] = [];
  for (const it of tc.items) {
    if (!('str' in it)) continue;
    if (!it.str && !it.hasEOL) continue;
    const t = pdfjs.Util.transform(vp.transform, it.transform);
    const fontH = Math.hypot(t[2], t[3]);
    const angle = Math.atan2(t[1], t[0]);
    if (Math.abs(angle) > 0.1) continue; // skip rotated text
    const x = t[4];
    const top = t[5] - fontH * 0.82;
    out.push({
      s: it.str,
      x: x / vp.width,
      y: top / vp.height,
      w: (it.width * (vp.scale || 1)) / vp.width,
      h: (fontH * 1.08) / vp.height,
      eol: !!it.hasEOL,
      ...(bold.has(it.fontName) ? { b: 1 as const } : {}),
    });
  }
  return out;
}

export interface OutlineItem {
  title: string;
  page: number | null;
  items: OutlineItem[];
}

export async function outline(doc: PDFDocumentProxy): Promise<OutlineItem[]> {
  const raw = await doc.getOutline().catch(() => null);
  if (!raw) return [];
  const resolve = async (dest: unknown): Promise<number | null> => {
    try {
      const d = typeof dest === 'string' ? await doc.getDestination(dest) : (dest as unknown[]);
      if (!d || !d[0]) return null;
      const ref = d[0];
      if (typeof ref === 'number') return ref;
      return await doc.getPageIndex(ref as never);
    } catch {
      return null;
    }
  };
  const walk = async (items: typeof raw): Promise<OutlineItem[]> =>
    Promise.all(
      items.map(async (i) => ({ title: i.title, page: await resolve(i.dest), items: i.items?.length ? await walk(i.items) : [] })),
    );
  return walk(raw);
}

export async function pdfMetadata(doc: PDFDocumentProxy) {
  const md = await doc.getMetadata().catch(() => null);
  const info = (md?.info ?? {}) as Record<string, string>;
  return { title: info.Title?.trim() || undefined, author: info.Author?.trim() || undefined };
}
