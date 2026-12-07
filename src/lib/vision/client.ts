import { NO_BITMAPS, type DetectedBoard, type LearnedSample, type PackedFeatures, type PieceTemplate, type Reading, type TemplateSet } from './protocol';

const SIZE = 96;
const KEYS = ['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p'];
/** Piece styles shipped in public/pieces and used as recognition references. */
export const REFERENCE_SETS = ['merida', 'leipzig', 'companion', 'chess7', 'chessnut', 'cburnett', 'fantasy', 'celtic', 'pirouetti', 'mpchess', 'spatial'];

function canvasToTemplate(ctx: CanvasRenderingContext2D): PieceTemplate {
  const d = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const lum = new Float32Array(SIZE * SIZE);
  const alpha = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < lum.length; i++) {
    const a = d[i * 4 + 3] / 255;
    alpha[i] = a;
    lum[i] = a > 0 ? (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255 : 1;
  }
  return { lum, alpha };
}

function newCtx() {
  const c = document.createElement('canvas');
  c.width = SIZE;
  c.height = SIZE;
  return c.getContext('2d', { willReadFrequently: true })!;
}

async function svgToTemplate(svgOrUrl: string, isUrl: boolean) {
  const url = isUrl ? svgOrUrl : URL.createObjectURL(new Blob([svgOrUrl], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const ctx = newCtx();
    ctx.drawImage(img, 0, 0, SIZE, SIZE);
    return canvasToTemplate(ctx);
  } finally {
    if (!isUrl) URL.revokeObjectURL(url);
  }
}

/** The board's own piece set (cburnett, as drawn by the app's board). */
async function boardPieceSet(): Promise<TemplateSet> {
  const set = await svgPieceSet('cburnett');
  if (!set) throw new Error('The board piece set could not be loaded.');
  return { ...set, style: 'board' };
}

async function svgPieceSet(name: string): Promise<TemplateSet | null> {
  try {
    const pieces: Record<string, PieceTemplate> = {};
    await Promise.all(
      KEYS.map(async (k) => {
        const file = (k === k.toUpperCase() ? 'w' : 'b') + k.toUpperCase();
        pieces[k] = await svgToTemplate(`${import.meta.env.BASE_URL}pieces/${name}/${file}.svg`, true);
      }),
    );
    return { style: name, size: SIZE, pieces };
  } catch {
    return null;
  }
}

/** Mark everything not reachable from the canvas border through transparent pixels. */
function silhouette(alpha: Float32Array, S: number) {
  const outside = new Uint8Array(S * S);
  const stack: number[] = [];
  for (let i = 0; i < S; i++) stack.push(i, (S - 1) * S + i, i * S, i * S + S - 1);
  while (stack.length) {
    const p = stack.pop()!;
    if (outside[p] || alpha[p] > 0.35) continue;
    outside[p] = 1;
    const x = p % S;
    const y = (p / S) | 0;
    if (x > 0) stack.push(p - 1);
    if (x < S - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - S);
    if (y < S - 1) stack.push(p + S);
  }
  return outside;
}

/**
 * Piece templates from a font: each glyph is drawn in black; its silhouette
 * (outline + enclosed interior) becomes opaque, enclosed holes become white –
 * exactly how printed diagram fonts look on paper.
 */
function glyphTemplate(font: string, ch: string, minH = SIZE * 0.3): PieceTemplate | null {
  const ctx = newCtx();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const m = ctx.measureText(ch);
  const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  if (!(h > minH)) return null; // font/glyph missing on this system
  ctx.fillStyle = '#000';
  ctx.fillText(ch, SIZE / 2, SIZE / 2 + h / 2 - m.actualBoundingBoxDescent);
  const d = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const ink = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < ink.length; i++) ink[i] = d[i * 4 + 3] / 255;
  const out = silhouette(ink, SIZE);
  const lum = new Float32Array(SIZE * SIZE);
  const alpha = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < ink.length; i++) {
    alpha[i] = out[i] ? ink[i] : 1;
    lum[i] = 1 - ink[i];
  }
  return { lum, alpha };
}

function fontPieceSet(style: string, font: string, chars: Record<string, string>): TemplateSet | null {
  const pieces: Record<string, PieceTemplate> = {};
  for (const k of KEYS) {
    const t = glyphTemplate(font, chars[k]);
    if (!t) return null;
    pieces[k] = t;
  }
  return { style, size: SIZE, pieces };
}

/**
 * Marks that books print on squares instead of pieces (× for key squares, dots,
 * circles, crosses). They are recognised so they read as empty squares.
 */
function markSet(): TemplateSet {
  const marks: PieceTemplate[] = [];
  const fonts = ['bold 80px Arial, Helvetica, sans-serif', '80px Arial, Helvetica, sans-serif', '80px "Apple Symbols", "Segoe UI Symbol", "DejaVu Sans", sans-serif'];
  for (const f of fonts)
    for (const ch of ['×', '✕', '✖', 'X', '+', '●', '○', '◆', '✱', '■', '□'])
      {
        const t = glyphTemplate(f, ch, SIZE * 0.12);
        if (t) marks.push(t);
      }
  // drawn crosses of different weights (not every font has them)
  for (const w of [0.08, 0.14, 0.2]) {
    const ctx = newCtx();
    ctx.strokeStyle = '#000';
    ctx.lineWidth = SIZE * w;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(SIZE * 0.2, SIZE * 0.2);
    ctx.lineTo(SIZE * 0.8, SIZE * 0.8);
    ctx.moveTo(SIZE * 0.8, SIZE * 0.2);
    ctx.lineTo(SIZE * 0.2, SIZE * 0.8);
    ctx.stroke();
    marks.push(canvasToTemplate(ctx));
  }
  return { style: 'marks', size: SIZE, pieces: {}, marks };
}

const UNICODE: Record<string, string> = {
  K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟︎',
};
// Chess Merida keymap: pieces on light squares
const MERIDA: Record<string, string> = {
  K: 'k', Q: 'q', R: 'r', B: 'b', N: 'n', P: 'p',
  k: 'l', q: 'w', r: 't', b: 'v', n: 'm', p: 'o',
};

async function meridaPieceSet(): Promise<TemplateSet | null> {
  try {
    const face = new FontFace('CBR Merida', `url(${import.meta.env.BASE_URL}fonts/chess-merida.ttf)`);
    await face.load();
    document.fonts.add(face);
    return fontPieceSet('merida-font', `${SIZE * 0.9}px "CBR Merida"`, MERIDA);
  } catch {
    return null;
  }
}

export async function loadTemplates(): Promise<TemplateSet[]> {
  // system fonts with Unicode chess glyphs (whichever exist on this device)
  const glyphFonts = ['Apple Symbols', 'Segoe UI Symbol', 'DejaVu Sans', 'Arial Unicode MS'];
  const glyph = glyphFonts.map((f) => fontPieceSet('glyph-' + f, `${SIZE * 0.86}px "${f}", serif`, UNICODE));
  const sets = await Promise.all([boardPieceSet(), meridaPieceSet(), ...REFERENCE_SETS.map(svgPieceSet)]);
  return [...sets, ...glyph, markSet()].filter((s): s is TemplateSet => !!s);
}

// ---------------------------------------------------------------- worker client

export class VisionError extends Error {}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number };

const TIMEOUT_MS = 30000;

class VisionClient {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private templates: Promise<TemplateSet[]> | null = null;
  private book: LearnedSample[] = [];
  private seq = 0;
  private pending = new Map<number, Pending>();
  private queue: Promise<unknown> = Promise.resolve();

  private fail(err: Error) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    this.ready = null; // the next request starts a fresh worker
  }

  private init() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      this.templates ??= loadTemplates();
      let templates: TemplateSet[];
      try {
        templates = await this.templates;
      } catch (e) {
        this.templates = null;
        throw new VisionError('Could not prepare the piece references: ' + (e instanceof Error ? e.message : String(e)));
      }
      if (!templates.length) throw new VisionError('No piece references could be loaded.');
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      this.worker = w;
      await new Promise<void>((res, rej) => {
        w.onerror = (e) => {
          e.preventDefault();
          const err = new VisionError('The diagram scanner stopped unexpectedly' + (e.message ? `: ${e.message}` : '.'));
          rej(err);
          this.fail(err);
        };
        w.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'ready') res();
          else if (m.type === 'error') console.warn('[vision]', m.error);
          else if (m.type === 'result') {
            const p = this.pending.get(m.id);
            this.pending.delete(m.id);
            if (!p) return;
            clearTimeout(p.timer);
            if (m.error) p.reject(new VisionError(m.error));
            else p.resolve(m.boards ?? m.readings);
          }
        };
        w.postMessage({ type: 'init', templates });
        if (this.book.length) w.postMessage({ type: 'book', samples: this.book });
      });
    })().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }

  private request<T>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    const run = async () => {
      await this.init();
      const id = ++this.seq;
      return new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          // a stuck scan shouldn't block every later page
          this.fail(new VisionError('Scanning took too long and was stopped.'));
        }, TIMEOUT_MS);
        this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
        this.worker!.postMessage({ ...msg, id }, transfer);
      });
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  /** Find and read boards in an image. Calls are serialized to keep memory bounded. */
  detect(image: ImageData): Promise<DetectedBoard[]> {
    return this.request({ type: 'detect', width: image.width, height: image.height, data: image.data }, [image.data.buffer]);
  }

  private bitmaps = typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined';

  /**
   * Find and read boards in a drawn page. Its pixels are read in the worker where it can:
   * reading a big page's pixels on the main thread takes long enough to catch a drag.
   */
  async detectCanvas(canvas: HTMLCanvasElement): Promise<DetectedBoard[]> {
    if (this.bitmaps) {
      try {
        const bitmap = await createImageBitmap(canvas);
        return await this.request({ type: 'detect', width: canvas.width, height: canvas.height, bitmap }, [bitmap]);
      } catch (e) {
        if (!(e instanceof VisionError && e.message === NO_BITMAPS) && e instanceof VisionError) throw e;
        this.bitmaps = false; // read them here from now on
      }
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    return this.detect(ctx.getImageData(0, 0, canvas.width, canvas.height));
  }

  /** Re-read boards from stored features (e.g. after learning this book's pieces). */
  classify(items: { features: PackedFeatures; flippedHint?: boolean | null }[]): Promise<Reading[]> {
    return this.request({ type: 'classify', items });
  }

  /** Pieces learned from the open book; used by every later read. */
  setBook(samples: LearnedSample[]) {
    this.book = samples;
    this.worker?.postMessage({ type: 'book', samples });
  }
}

export const vision = new VisionClient();
