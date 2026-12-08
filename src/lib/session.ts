import type { BookMeta, Diagram, LooseMove, MoveFix, MoveLink, PageRecord, Rect, SquareDoubt, TextChunk } from '../types';
import { isBusy, quiet } from './quiet';
import * as db from './db';
import { openPdf, closePdf, outline as pdfOutline, pageSizes, pageText, type OutlineItem, type PDFDocumentProxy } from './pdf';
import { openEpub, loadChapter, assetUrl, type EpubBook } from './epub';
import { vision, VisionError } from './vision/client';
import { learnSamples } from './vision/features';
import type { DetectedBoard, LearnedSample, Reading } from './vision/protocol';
import { buildFen, placementToGrid, gridToPlacement, flipGrid, fenSide, sideInCheck } from './chess';
import { sideFromMarks } from './vision/sideMarks';
import { detectPdfPage } from './pageScan';
import { Linker, buildChildren, renumberLines, type Children, type TextHit } from './notation';

/** Bump to force re-analysis of stored pages after detector improvements. */
export const SCAN_VERSION = 11;

/** Bump when the text layer gains information (1: font weights); pages are re-read, not re-scanned. */
export const TEXT_VERSION = 1;

/** Below this, an unreviewed scanned diagram is checked with the user before analysis. */
export const REVIEW_THRESHOLD = 0.8;

/** A scanned diagram that should be checked against the book before it is analysed. */
export function needsReview(d: Diagram | null | undefined): boolean {
  return !!d && d.source === 'image' && !d.edited && !d.reviewed && d.confidence < REVIEW_THRESHOLD;
}

export interface SessionState {
  book: BookMeta;
  status: 'loading' | 'ready' | 'error';
  error?: string;
  pdf?: { doc: PDFDocumentProxy; sizes: { w: number; h: number }[]; outline: OutlineItem[] };
  epub?: EpubBook;
  diagrams: Diagram[];
  links: MoveLink[];
  children: Children;
  linksByUnit: Map<number, MoveLink[]>;
  /** PDF: moves in the text that aren't linked to the book's lines, by page */
  looseByUnit: Map<number, LooseMove[]>;
  /** EPUB: per chapter, hits as offsets into the chapter's text stream */
  epubHits: Map<number, TextHit[]>;
  scan: { done: number; total: number; complete: boolean };
  /** Pages/chapters whose scan failed, with the reason */
  scanErrors: { unit: number; error: string }[];
  /** Piece pictures learned from this book's confirmed diagrams */
  learned: number;
}

// "White to move" in the languages chess books are printed in
const SIDE_W = new RegExp(
  [
    String.raw`\bwhite\s+(?:to\s+(?:move|play|win|draw)|moves|plays|wins|draws|is\s+to\s+move)\b`,
    String.raw`\bwhite['’]?s\s+(?:move|turn)\b`,
    String.raw`\(w\)`,
    String.raw`\bw\s+to\s+(?:move|play)\b`,
    String.raw`\b(?:juegan|mueven|juega|mueve)\s+(?:las\s+)?blancas\b|\bblancas\s+(?:juegan|mueven|ganan|tablas)\b|\bturno\s+de\s+(?:las\s+)?blancas\b`,
    String.raw`\b(?:les\s+)?blancs\s+(?:jouent|au\s+trait|gagnent)\b|\btrait\s+aux\s+blancs\b`,
    String.raw`\bwei(?:ß|ss)\s+(?:am\s+zug|zieht|gewinnt)\b`,
    String.raw`\b(?:il\s+)?bianco\s+(?:muove|gioca|vince)\b|\bmuove\s+il\s+bianco\b|\btratto\s+al\s+bianco\b`,
    String.raw`\bwit\s+(?:aan\s+zet|speelt|wint)\b`,
    String.raw`\b(?:jogam|joga)\s+(?:as\s+)?brancas\b|\bbrancas\s+jogam\b`,
    'ход\\s+белых|белые\\s+(?:начинают|выигрывают)',
  ].join('|'),
  'iu',
);
const SIDE_B = new RegExp(
  [
    String.raw`\bblack\s+(?:to\s+(?:move|play|win|draw)|moves|plays|wins|draws|is\s+to\s+move)\b`,
    String.raw`\bblack['’]?s\s+(?:move|turn)\b`,
    String.raw`\(b\)`,
    String.raw`\bb\s+to\s+(?:move|play)\b`,
    String.raw`\b(?:juegan|mueven|juega|mueve)\s+(?:las\s+)?negras\b|\bnegras\s+(?:juegan|mueven|ganan|tablas)\b|\bturno\s+de\s+(?:las\s+)?negras\b`,
    String.raw`\b(?:les\s+)?noirs\s+(?:jouent|au\s+trait|gagnent)\b|\btrait\s+aux\s+noirs\b`,
    String.raw`\bschwarz\s+(?:am\s+zug|zieht|gewinnt)\b`,
    String.raw`\b(?:il\s+)?nero\s+(?:muove|gioca|vince)\b|\bmuove\s+il\s+nero\b|\btratto\s+al\s+nero\b`,
    String.raw`\bzwart\s+(?:aan\s+zet|speelt|wint)\b`,
    String.raw`\b(?:jogam|joga)\s+(?:as\s+)?pretas\b|\bpretas\s+jogam\b`,
    'ход\\s+ч[её]рных|ч[её]рные\\s+(?:начинают|выигрывают)',
  ].join('|'),
  'iu',
);
/** "(position) after 23.Qe7" – Black is to move; "after 23...Qe7" – White is. */
const AFTER = /\b(?:after|tras|despu[eé]s\s+de|nach|apr[eè]s|dopo|na|после)\s+(\d{1,3})\s?(\.\s?\.\s?\.|…|\.)\s?[^\s\d]/iu;

export function sideFromCaption(text: string): 'w' | 'b' | null {
  const w = text.search(SIDE_W);
  const b = text.search(SIDE_B);
  if (w >= 0 || b >= 0) {
    if (w < 0) return 'b';
    if (b < 0) return 'w';
    return w < b ? 'w' : 'b';
  }
  const a = text.match(AFTER);
  if (a) return a[2] === '.' ? 'b' : 'w';
  return null;
}

/** A bare "W" / "B" label (maybe "W?", "B/") printed beside the board, as Dvoretsky's books have. */
export function sideFromLabel(text: TextChunk[], b: Rect): 'w' | 'b' | null {
  const [x, y, w, h] = b;
  for (const c of text) {
    const m = c.s.trim().match(/^([WB])(?:\s?[?!/+=].{0,3})?$/);
    if (!m) continue;
    const cy = c.y + c.h / 2;
    const beside = cy > y + h * 0.2 && cy < y + h && ((c.x + c.w < x && c.x + c.w > x - w * 0.5) || (c.x > x + w && c.x < x + w * 1.5));
    if (beside) return m[1] === 'W' ? 'w' : 'b';
  }
  return null;
}

/**
 * Side to move from the board itself: a king in check, then a marker or label printed
 * next to it, then the board being printed from Black's side (puzzle books flip the
 * board when Black is to move). Null when nothing says.
 */
export function sideFromBoard(placement: string, canvas: HTMLCanvasElement | null, found: { x: number; y: number; size: number; flipped: boolean }, boards: { x: number; y: number; size: number }[]) {
  const check = sideInCheck(placement);
  if (check) return check;
  if (canvas) {
    const s = found.size;
    const x0 = Math.max(0, Math.floor(found.x - 0.55 * s));
    const y0 = Math.max(0, Math.floor(found.y - 0.22 * s));
    const x1 = Math.min(canvas.width, Math.ceil(found.x + 1.2 * s));
    const y1 = Math.min(canvas.height, Math.ceil(found.y + 1.06 * s));
    if (x1 > x0 && y1 > y0) {
      const img = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(x0, y0, x1 - x0, y1 - y0);
      const local = (b: { x: number; y: number; size: number }) => ({ x: b.x - x0, y: b.y - y0, size: b.size });
      const marked = sideFromMarks(img, local(found), boards.map(local));
      if (marked) return marked;
    }
  }
  return found.flipped ? 'b' : null;
}

const measureCtx = (() => {
  const c = document.createElement('canvas').getContext('2d')!;
  c.font = '100px Georgia, "Times New Roman", serif';
  return c;
})();


interface LinkCursor {
  linker: Linker;
  /** the next unit to read */
  upTo: number;
  fenDiagrams: Diagram[];
  epubHits: Map<number, TextHit[]>;
  looseByUnit: Map<number, LooseMove[]>;
}

/** Longest stretch of linking work between chances for the browser to handle a touch. */
const SLICE_MS = 8;

/** Let the browser handle pending input and draw a frame before carrying on. */
function yieldToInput() {
  const sch = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (sch?.yield) return sch.yield();
  return new Promise<void>((r) => setTimeout(r, 0));
}

export class BookSession {
  state: SessionState;
  private listeners = new Set<() => void>();
  private records = new Map<number, PageRecord>();
  private edits = new Map<string, Diagram>();
  /** The user's corrections of misread moves, by page (chapter) */
  private fixes = new Map<number, MoveFix[]>();
  private priority: number[] = [];
  private closed = false;
  private relinkTimer: ReturnType<typeof setTimeout> | null = null;
  private relinkToken = 0;
  /**
   * Where move linking has got to: the linker after reading units 0..upTo-1 in order,
   * and what it produced. Pages scanned later are read on from here instead of from the
   * start of the book; anything that changes a unit already read starts it over.
   */
  private cursor: LinkCursor | null = null;
  private streams = new Map<number, ReturnType<typeof epubTextStream>>();

  constructor(book: BookMeta) {
    this.state = {
      book,
      status: 'loading',
      diagrams: [],
      links: [],
      children: buildChildren([]),
      linksByUnit: new Map(),
      looseByUnit: new Map(),
      epubHits: new Map(),
      scan: { done: 0, total: book.units, complete: false },
      scanErrors: [],
      learned: 0,
    };
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
  getState = () => this.state;

  private notifyLater = false;

  /**
   * Update the state and tell the views. Background updates (the scanner's progress,
   * new diagrams and links) wait while the user is dragging or scrolling: re-rendering
   * the reader mid-gesture would cost frames. They are shown once the app is left alone.
   */
  private set(patch: Partial<SessionState>, background = false) {
    this.state = { ...this.state, ...patch };
    if (background && isBusy()) {
      if (this.notifyLater) return;
      this.notifyLater = true;
      void quiet().then(() => {
        if (!this.notifyLater || this.closed) return;
        this.notifyLater = false;
        this.listeners.forEach((l) => l());
      });
      return;
    }
    this.notifyLater = false;
    this.listeners.forEach((l) => l());
  }

  /** A unit's text or diagrams changed: linking must read it (and what follows) again. */
  private touched(unit: number) {
    if (this.cursor && unit < this.cursor.upTo) this.cursor = null;
  }

  close() {
    this.closed = true;
    this.listeners.clear();
    if (this.state.pdf) closePdf(this.state.pdf.doc);
  }

  async open() {
    try {
      const blob = await db.getFile(this.state.book.id);
      if (!blob) throw new Error('The book file is missing from this browser’s storage.');
      const data = await blob.arrayBuffer();
      // user corrections and confirmations (rows without either are leftovers: ignore them)
      for (const row of await db.getDiagramRows(this.state.book.id)) if (row.edited || row.reviewed) this.edits.set(row.id, row);
      for (const f of await db.getFixes(this.state.book.id)) this.fixes.set(f.unit, [...(this.fixes.get(f.unit) ?? []), f]);
      for (const rec of await db.getPages(this.state.book.id)) if (rec.version === SCAN_VERSION) this.records.set(rec.page, rec);
      if (this.state.book.format === 'pdf') {
        const doc = await openPdf(data);
        const [sizes, ol] = await Promise.all([pageSizes(doc), pdfOutline(doc)]);
        this.set({ pdf: { doc, sizes, outline: ol }, status: 'ready', scan: { done: this.records.size, total: doc.numPages, complete: false } });
      } else {
        const epub = await openEpub(data);
        this.set({ epub, status: 'ready', scan: { done: this.records.size, total: epub.chapters.length, complete: false } });
      }
      this.publishDiagrams();
      this.relink(true);
      void this.scanLoop();
      void this.refreshText();
    } catch (e) {
      this.set({ status: 'error', error: (e as Error).message });
    }
  }

  /** Ask the scanner to look at these units (pages/chapters) next. */
  prioritize(units: number[]) {
    for (const u of units) if (!this.records.has(u) && !this.priority.includes(u)) this.priority.unshift(u);
    this.priority = this.priority.slice(0, 12);
  }

  private nextUnit(): number | null {
    while (this.priority.length) {
      const u = this.priority.shift()!;
      if (!this.records.has(u)) return u;
    }
    const total = this.state.scan.total;
    for (let i = 0; i < total; i++) if (!this.records.has(i)) return i;
    return null;
  }

  private errors() {
    return [...this.records.values()].filter((r) => r.error).map((r) => ({ unit: r.page, error: r.error! })).sort((a, b) => a.unit - b.unit);
  }

  /** Scan a page/chapter again (after a failure, or when the user asks). */
  rescan(unit: number) {
    this.records.delete(unit);
    this.touched(unit);
    this.priority.unshift(unit);
    this.set({ scan: { ...this.state.scan, done: this.records.size, complete: false }, scanErrors: this.errors() });
    this.publishDiagrams();
    if (!this.scanning) void this.scanLoop();
  }

  private scanning = false;

  private async scanLoop() {
    if (this.scanning) return;
    this.scanning = true;
    while (!this.closed) {
      const u = this.nextUnit();
      if (u === null) break;
      try {
        await quiet();
        const rec = this.state.pdf ? await this.analyzePdfPage(u) : await this.analyzeChapter(u);
        if (this.closed) return;
        this.records.set(u, rec);
        this.touched(u);
        await db.putPage(rec);
      } catch (e) {
        console.warn('scan failed for unit', u, e);
        const error = e instanceof VisionError ? e.message : `This ${this.state.pdf ? 'page' : 'chapter'} couldn’t be scanned (${(e as Error)?.message ?? e}).`;
        // not persisted: the next visit tries again
        this.records.set(u, { key: `${this.state.book.id}:${u}`, bookId: this.state.book.id, page: u, version: SCAN_VERSION, diagrams: [], text: [], error });
        this.touched(u);
      }
      this.set({ scan: { ...this.state.scan, done: this.records.size }, scanErrors: this.errors() }, true);
      this.publishDiagrams(undefined, true);
      this.scheduleRelink();
      // the next page waits until the user leaves the app alone for a moment
      await quiet();
    }
    this.scanning = false;
    if (this.closed) return;
    this.set({ scan: { ...this.state.scan, done: this.records.size, complete: true } }, true);
    await this.relink(false);
    void this.relearn();
    db.patchBook(this.state.book.id, {
      scan: { done: this.records.size, total: this.state.scan.total, complete: true, version: SCAN_VERSION },
      diagramCount: this.state.diagrams.filter((d) => d.source === 'image').length,
    });
  }

  // ------------------------------------------------------------------ PDF

  private async analyzePdfPage(p: number): Promise<PageRecord> {
    const doc = this.state.pdf!.doc;
    const page = await doc.getPage(p + 1);
    const { canvas, boards } = await detectPdfPage(page);
    // after drawing: the page's fonts are loaded, so their weights can be read
    const text = await pageText(page);
    page.cleanup();
    const W = canvas.width;
    const H = canvas.height;
    const diagrams: Diagram[] = [];
    for (const [i, found] of boards.entries()) {
      const bbox: Rect = [found.x / W, found.y / H, found.size / W, found.size / H];
      // coordinates printed around the board tell which side is at the bottom
      const hint = orientationFromText(text, bbox);
      let b: DetectedBoard | Reading = found;
      if (hint !== null && hint !== found.flipped) b = (await vision.classify([{ features: found.features, flippedHint: hint }]))[0];
      const caption = captionNear(text, bbox);
      const side = sideFromCaption(caption) ?? sideFromLabel(text, bbox);
      const toMove = side ?? sideFromBoard(b.placement, canvas, { ...found, flipped: b.flipped }, boards) ?? 'w';
      diagrams.push({
        id: `p${p}-${i}`,
        unit: p,
        bbox,
        fen: buildFen(b.placement, toMove),
        detectedFen: buildFen(b.placement, toMove),
        confidence: b.confidence,
        sideGuessed: !side,
        flipped: b.flipped,
        edited: false,
        thumb: cropThumb(canvas, found.x, found.y, found.size),
        order: p * 1000 + i,
        caption: caption.slice(0, 160) || undefined,
        source: 'image',
        doubts: doubtsOf(b),
        features: found.features,
        flippedHint: hint,
      });
    }
    canvas.width = canvas.height = 0;
    return { key: `${this.state.book.id}:${p}`, bookId: this.state.book.id, page: p, version: SCAN_VERSION, diagrams, text, textV: TEXT_VERSION };
  }

  /** Re-read the text of pages scanned before the text layer had font weights (no rescan). */
  private async refreshText() {
    const doc = this.state.pdf?.doc;
    if (!doc) return;
    const stale = [...this.records.values()].filter((r) => !r.error && r.textV !== TEXT_VERSION).sort((a, b) => a.page - b.page);
    let n = 0;
    for (const rec of stale) {
      await quiet();
      if (this.closed) return;
      try {
        const page = await doc.getPage(rec.page + 1);
        rec.text = await pageText(page);
        rec.textV = TEXT_VERSION;
        this.touched(rec.page);
        page.cleanup();
        await db.putPage(rec);
      } catch (e) {
        console.warn('text refresh failed for page', rec.page, e);
      }
      if (++n % 16 === 0) this.scheduleRelink();
    }
    if (n) this.scheduleRelink();
  }

  // ------------------------------------------------------------------ EPUB

  private async analyzeChapter(c: number): Promise<PageRecord> {
    const epub = this.state.epub!;
    const { body } = await loadChapter(epub, c);
    const diagrams: Diagram[] = [];
    const imgs = Array.from(body.querySelectorAll('img[data-src-key]'));
    const seen = new Set<string>();
    let n = 0;
    for (const el of imgs) {
      const path = el.getAttribute('data-src-key')!;
      if (seen.has(path)) continue;
      seen.add(path);
      const url = await assetUrl(epub.zip, path);
      if (!url) continue;
      const found = await analyzeImageUrl(url).catch((e) => {
        // a broken image is skipped; a scanner failure fails the chapter (it can be retried)
        if (e instanceof VisionError) throw e;
        return null;
      });
      if (!found) continue;
      const { boards, canvas } = found;
      const block = el.closest('p,div,figure,section,li,td') ?? el.parentElement;
      const around = [el.getAttribute('alt') ?? '', block?.textContent ?? '', block?.nextElementSibling?.textContent ?? '', block?.previousElementSibling?.textContent ?? '']
        .join(' \n ')
        .slice(0, 600);
      const side = sideFromCaption(around);
      for (const b of boards) {
        const toMove = side ?? sideFromBoard(b.placement, canvas, b, boards) ?? 'w';
        diagrams.push({
          id: `c${c}-${diagrams.length}-${hash(path)}`,
          unit: c,
          img: path,
          bbox: [b.x / canvas.width, b.y / canvas.height, b.size / canvas.width, b.size / canvas.height],
          fen: buildFen(b.placement, toMove),
          detectedFen: buildFen(b.placement, toMove),
          confidence: b.confidence,
          sideGuessed: !side,
          flipped: b.flipped,
          edited: false,
          thumb: cropThumb(canvas, b.x, b.y, b.size),
          order: c * 1000 + n++,
          caption: around.trim().slice(0, 160) || undefined,
          source: 'image',
          doubts: doubtsOf(b),
          features: b.features,
        });
      }
      canvas.width = canvas.height = 0;
    }
    return { key: `${this.state.book.id}:${c}`, bookId: this.state.book.id, page: c, version: SCAN_VERSION, diagrams, text: [] };
  }

  /** Diagrams (with user edits applied) for an EPUB chapter, analyzing it on demand. */
  async chapterDiagrams(c: number): Promise<Diagram[]> {
    if (!this.records.has(c)) {
      const rec = await this.analyzeChapter(c);
      if (!this.records.has(c)) {
        this.records.set(c, rec);
        this.touched(c);
        await db.putPage(rec);
        this.publishDiagrams();
        this.scheduleRelink();
      }
    }
    return this.state.diagrams.filter((d) => d.unit === c && d.source === 'image');
  }

  // ------------------------------------------------------------------ diagrams & links

  private publishDiagrams(extra: Diagram[] = this.state.diagrams.filter((d) => d.source === 'fen'), background = false) {
    const all: Diagram[] = [];
    for (const rec of this.records.values()) for (const d of rec.diagrams) all.push(this.edits.get(d.id) ?? d);
    all.push(...extra.map((d) => this.edits.get(d.id) ?? d));
    all.sort((a, b) => a.order - b.order);
    this.set({ diagrams: all }, background);
  }

  async saveDiagram(d: Diagram) {
    const edited = { ...d, edited: true, reviewed: true, doubts: undefined };
    this.edits.set(d.id, edited);
    await db.putDiagramRow(this.state.book.id, edited);
    this.publishDiagrams();
    await this.relink(true);
    this.scheduleRelearn();
  }

  /** The user checked the position against the book and it is right. */
  async confirmDiagram(d: Diagram) {
    const ok = { ...d, reviewed: true, confidence: Math.max(d.confidence, 0.99), doubts: undefined };
    this.edits.set(d.id, ok);
    await db.putDiagramRow(this.state.book.id, ok);
    this.publishDiagrams();
    this.scheduleRelearn();
  }

  /** The user's correction of a move, if they made one */
  fixOf(l: LooseMove): MoveFix | undefined {
    const at = Number(l.id.slice(l.id.lastIndexOf('-') + 1));
    return this.fixes.get(l.unit)?.find((f) => f.at === at);
  }

  /** Read a misread move as the user wrote it (`to` empty: as printed again). */
  async fixMove(l: LooseMove, to: string) {
    const at = Number(l.id.slice(l.id.lastIndexOf('-') + 1));
    const prev = this.fixOf(l);
    const list = (this.fixes.get(l.unit) ?? []).filter((f) => f.at !== at);
    const f: MoveFix = { id: `${this.state.book.id}:${l.id}`, bookId: this.state.book.id, unit: l.unit, at, from: prev?.from ?? l.text, to };
    if (to) list.push(f);
    this.fixes.set(l.unit, list);
    if (to) await db.putFix(f);
    else await db.deleteFix(f.id);
    await this.relink(true);
  }

  /**
   * Read text with the user's corrections in place of what was misread; the moves found
   * are placed back on the text as printed.
   */
  private linkText(linker: Linker, seg: string, unit: number, base: number, bold?: number[]): TextHit[] {
    const fixes = (this.fixes.get(unit) ?? [])
      .filter((f) => f.at >= base && f.at + f.from.length <= base + seg.length && seg.startsWith(f.from, f.at - base))
      .sort((a, b) => a.at - b.at);
    if (!fixes.length) return linker.text(seg, unit, false, bold);
    let out = '';
    const nb: number[] | undefined = bold ? [] : undefined;
    const regions: { ns: number; ne: number; os: number; oe: number }[] = [];
    let pos = 0;
    for (const f of fixes) {
      const s0 = f.at - base;
      if (s0 < pos) continue;
      out += seg.slice(pos, s0);
      nb?.push(...bold!.slice(pos, s0));
      // set apart, so the correction reads as a move of its own
      const to = ` ${f.to} `;
      const ns = out.length;
      out += to;
      nb?.push(...Array<number>(to.length).fill(bold![s0] ?? 0));
      regions.push({ ns, ne: out.length, os: s0, oe: s0 + f.from.length });
      pos = s0 + f.from.length;
    }
    out += seg.slice(pos);
    nb?.push(...bold!.slice(pos));
    const back = (i: number, end: boolean) => {
      let d = 0;
      for (const r of regions) {
        if (end ? i <= r.ns : i < r.ns) break;
        if (end ? i <= r.ne : i < r.ne) return end ? r.oe : r.os;
        d = r.oe - r.ne;
      }
      return i + d;
    };
    return linker.text(out, unit, false, nb).map((h) => ({ ...h, start: back(h.start, false), end: back(h.end, true) }));
  }

  async resetDiagram(d: Diagram) {
    this.edits.delete(d.id);
    await db.deleteDiagramRow(this.state.book.id, d.id);
    this.publishDiagrams();
    await this.relink(true);
    this.scheduleRelearn();
  }

  private textConfirmed = new Set<string>();
  private textCorrected = new Map<string, string>();
  private relearnTimer: ReturnType<typeof setTimeout> | null = null;
  private learnedKey = '';

  private scheduleRelearn() {
    if (this.relearnTimer) clearTimeout(this.relearnTimer);
    this.relearnTimer = setTimeout(() => {
      this.relearnTimer = null;
      void this.relearn();
    }, 800);
  }

  /**
   * Learn what this book's pieces look like from diagrams known to be right
   * (confirmed or corrected by the user, or matching the position reached by the
   * book's own moves), then re-read the diagrams nobody has checked yet.
   */
  async relearn() {
    if (this.closed) return;
    const samples: LearnedSample[] = [];
    const sources: string[] = [];
    for (const rec of this.records.values())
      for (const orig of rec.diagrams) {
        if (!orig.features) continue;
        const user = this.edits.get(orig.id);
        let fen: string | undefined;
        if (user && (user.edited || user.reviewed)) fen = user.fen;
        else if (this.textCorrected.has(orig.id)) fen = this.textCorrected.get(orig.id);
        else if (this.textConfirmed.has(orig.id)) fen = orig.fen;
        if (!fen) continue;
        // the stored features are in picture orientation; a user's fix may have turned the board
        const flipped = user?.edited ? orientationOf(orig, fen) : orig.flipped;
        sources.push(orig.id + ':' + fen.split(' ')[0] + ':' + flipped);
        samples.push(...learnSamples(orig.features, fen.split(' ')[0], flipped));
      }
    const key = sources.sort().join('|');
    if (key === this.learnedKey) return;
    this.learnedKey = key;
    // keep the library small: at most 12 pictures per piece, newest diagrams win evenly
    const byPiece = new Map<string, LearnedSample[]>();
    for (const s of samples) byPiece.set(s.piece, [...(byPiece.get(s.piece) ?? []), s]);
    const kept: LearnedSample[] = [];
    for (const list of byPiece.values()) {
      const step = Math.max(1, list.length / 12);
      for (let k = 0; k < Math.min(12, list.length); k++) kept.push(list[Math.floor(k * step)]);
    }
    vision.setBook(kept);
    this.set({ learned: kept.length }, true);
    if (!kept.length) return;
    // re-read diagrams that nobody has checked
    const targets: { rec: PageRecord; d: Diagram }[] = [];
    for (const rec of this.records.values())
      for (const d of rec.diagrams)
        if (d.features && !this.edits.has(d.id) && !this.textConfirmed.has(d.id) && !this.textCorrected.has(d.id) && d.confidence < 0.97)
          targets.push({ rec, d });
    if (!targets.length) return;
    let readings: Reading[];
    try {
      readings = await vision.classify(targets.map(({ d }) => ({ features: d.features!, flippedHint: d.flippedHint ?? null })));
    } catch (e) {
      console.warn('re-reading diagrams failed', e);
      return;
    }
    if (this.closed) return;
    const changed = new Set<PageRecord>();
    targets.forEach(({ rec, d }, k) => {
      const r = readings[k];
      if (!r) return;
      const side = fenSide(d.fen);
      const fen = buildFen(r.placement, side);
      if (fen.split(' ')[0] === d.fen.split(' ')[0] && Math.abs(r.confidence - d.confidence) < 0.02) return;
      d.fen = fen;
      d.detectedFen = fen;
      d.confidence = r.confidence;
      d.flipped = r.flipped;
      d.doubts = doubtsOf(r);
      d.relearned = true;
      changed.add(rec);
    });
    if (!changed.size) return;
    for (const rec of changed) await db.putPage(rec);
    this.publishDiagrams();
    await this.relink(true);
  }

  private scheduleRelink() {
    if (this.relinkTimer) return;
    this.relinkTimer = setTimeout(() => {
      this.relinkTimer = null;
      this.relink(false);
    }, 1500);
  }

  /**
   * Link the book's moves to positions, reading everything scanned so far in order.
   * Normally this reads on from where the last run stopped (see `cursor`); `force`
   * starts from the first page (after a diagram was corrected, say). The work is cut
   * into slices of a few milliseconds and waits while the user is touching the app, so
   * a drag never lands in the middle of a long step.
   */
  async relink(force: boolean) {
    const token = ++this.relinkToken;
    if (force || !this.cursor) {
      this.cursor = { linker: new Linker(), upTo: 0, fenDiagrams: [], epubHits: new Map(), looseByUnit: new Map() };
      // Start from what the scanner read: the text corrects diagrams afresh below. (Earlier
      // versions took a diagram of the position a move away for a misread one and saved it.)
      for (const rec of this.records.values())
        for (const d of rec.diagrams) {
          const seen = d.detectedFen.split(' ')[0];
          if (!this.edits.has(d.id) && d.fen.split(' ')[0] !== seen) d.fen = [seen, ...d.fen.split(' ').slice(1)].join(' ');
        }
    }
    const cur = this.cursor;
    const { linker, fenDiagrams, epubHits, looseByUnit } = cur;
    const total = this.state.scan.total;
    const diagramsByUnit = new Map<number, Diagram[]>();
    for (const d of this.state.diagrams) if (d.source === 'image') diagramsByUnit.set(d.unit, [...(diagramsByUnit.get(d.unit) ?? []), d]);
    let slice = performance.now();
    for (let u = cur.upTo; u < total; u++) {
      if (performance.now() - slice > SLICE_MS) {
        await yieldToInput();
        if (isBusy()) await quiet();
        if (token !== this.relinkToken || this.closed || this.cursor !== cur) return;
        slice = performance.now();
      }
      if (!this.records.has(u)) {
        if (this.state.pdf) break; // stop at the first gap: context must be read in order
        cur.upTo = u + 1;
        continue;
      }
      if (this.state.pdf) {
        looseByUnit.set(u, this.linkPdfPage(linker, u, diagramsByUnit.get(u) ?? [], fenDiagrams));
      } else {
        const hits = await this.linkChapter(linker, u, diagramsByUnit.get(u) ?? [], fenDiagrams);
        if (token !== this.relinkToken || this.closed || this.cursor !== cur) return;
        epubHits.set(u, hits);
      }
      cur.upTo = u + 1;
    }
    if (performance.now() - slice > SLICE_MS) {
      await yieldToInput();
      if (isBusy()) await quiet();
    }
    if (token !== this.relinkToken || this.closed || this.cursor !== cur) return;
    // apply side-to-move/move-number learned from the text to diagrams the user hasn't edited
    if (linker.diagramFens.size) {
      for (const rec of this.records.values())
        for (const d of rec.diagrams) {
          const f = linker.diagramFens.get(d.id);
          if (!f || this.edits.has(d.id)) continue;
          if (linker.corrected.has(d.id)) {
            // (its doubts are kept: a full relink starts again from the scanner's reading)
            d.fen = f;
            d.confidence = Math.max(d.confidence, 0.9);
          } else if (d.sideGuessed || f.split(' ').slice(0, 2).join(' ') === d.fen.split(' ').slice(0, 2).join(' ')) d.fen = f; // (and the move number from the text)
          if (linker.confirmed.has(d.id) && !linker.corrected.has(d.id)) {
            d.confidence = Math.max(d.confidence, 0.95);
            d.doubts = undefined;
          }
        }
    }
    // move numbers the start of a line didn't give, from its numbered moves further on
    const renum = renumberLines(linker.links);
    if (renum.diagramFens.size)
      for (const rec of this.records.values())
        for (const d of rec.diagrams) {
          const f = renum.diagramFens.get(d.id);
          if (f && !this.edits.has(d.id) && f.split(' ').slice(0, 2).join(' ') === d.fen.split(' ').slice(0, 2).join(' ')) d.fen = withNumber(d.fen, f);
        }
    this.textConfirmed = linker.confirmed;
    this.textCorrected = new Map([...linker.corrected].map((id) => [id, linker.diagramFens.get(id)!]));
    const links = renum.links;
    const byUnit = new Map<number, MoveLink[]>();
    for (const l of links) {
      const list = byUnit.get(l.unit);
      if (list) list.push(l);
      else byUnit.set(l.unit, [l]);
    }
    this.publishDiagrams([...fenDiagrams], !force);
    this.set({ links: [...links], children: buildChildren(links), linksByUnit: byUnit, looseByUnit: new Map(looseByUnit), epubHits: new Map(epubHits) }, !force);
  }

  /** Link a page's moves; returns the moves that couldn't be linked. */
  private linkPdfPage(linker: Linker, p: number, diagrams: Diagram[], fenOut: Diagram[]): LooseMove[] {
    const loose: LooseMove[] = [];
    const rec = this.records.get(p)!;
    // ignore text drawn inside diagrams (chess-font boards, coordinates)
    const inside = (c: TextChunk) =>
      diagrams.some((d) => {
        const cx = c.x + c.w / 2;
        const cy = c.y + c.h / 2;
        return cx > d.bbox[0] - 0.01 && cx < d.bbox[0] + d.bbox[2] + 0.01 && cy > d.bbox[1] - 0.01 && cy < d.bbox[1] + d.bbox[3] + 0.01;
      });
    const chunks = rec.text.filter((c) => !inside(c));
    linker.pageDiagrams(p, diagrams);
    // build text with char→chunk map
    let text = '';
    const map: { chunk: number; start: number }[] = [];
    // which characters are in bold (when this page's text knows its font weights)
    const weights = rec.textV === TEXT_VERSION;
    const bold: number[] = [];
    chunks.forEach((c, i) => {
      if (i > 0) {
        const prev = chunks[i - 1];
        const sameLine = Math.abs(prev.y - c.y) < prev.h * 0.5;
        const gap = c.x - (prev.x + prev.w);
        if (prev.eol || !sameLine) text += '\n';
        else if (gap > prev.h * 0.12 && !text.endsWith(' ') && !c.s.startsWith(' ')) text += ' ';
      }
      map.push({ chunk: i, start: text.length });
      text += c.s;
      if (weights) {
        while (bold.length < text.length - c.s.length) bold.push(0);
        for (let k = 0; k < c.s.length; k++) bold.push(c.b ? 1 : 0);
      }
    });
    // diagram insertion points
    const inserts = diagrams
      .map((d) => {
        const idx = chunks.findIndex((c) => c.y > d.bbox[1] + d.bbox[3] * 0.5 && c.x < d.bbox[0] + d.bbox[2] && c.x + c.w > d.bbox[0]);
        return { d, at: idx < 0 ? text.length : map[idx].start };
      })
      .sort((a, b) => a.at - b.at || a.d.order - b.d.order);
    let pos = 0;
    let fenN = 0;
    const runText = (from: number, to: number) => {
      if (to <= from) return;
      const hits = this.linkText(linker, text.slice(from, to), p, from, weights ? bold.slice(from, to) : undefined);
      for (const h of hits) {
        const rects = this.rectsFor(chunks, map, from + h.start, from + h.end);
        if (h.linkId !== undefined) linker.links[h.linkId].rects = rects;
        else if (h.loose) {
          if (rects.length) {
            const at = from + h.start;
            const fix = this.fixes.get(p)?.find((f) => f.at === at);
            loose.push({ id: `${p}-${at}`, unit: p, rects, text: fix?.to ?? text.slice(at, from + h.end) });
          }
        } else if (h.fen && rects.length) {
          const r = rects[0];
          const d: Diagram = {
            id: `f${p}-${fenN++}`, unit: p, bbox: r, fen: h.fen, detectedFen: h.fen, confidence: 1, sideGuessed: false,
            flipped: false, edited: false, order: p * 1000 + 500 + fenN, source: 'fen', caption: text.slice(from + h.start, from + h.end),
          };
          fenOut.push(d);
          linker.diagram(d);
        }
      }
    };
    for (const ins of inserts) {
      runText(pos, ins.at);
      linker.diagram(ins.d);
      pos = ins.at;
    }
    runText(pos, text.length);
    return loose;
  }

  private rectsFor(chunks: TextChunk[], map: { chunk: number; start: number }[], s: number, e: number): Rect[] {
    const out: Rect[] = [];
    for (const m of map) {
      const c = chunks[m.chunk];
      const cs = m.start;
      const ce = cs + c.s.length;
      if (ce <= s || cs >= e) continue;
      const a = Math.max(s, cs) - cs;
      const b = Math.min(e, ce) - cs;
      const full = measureCtx.measureText(c.s).width || 1;
      const x0 = c.x + (c.w * measureCtx.measureText(c.s.slice(0, a)).width) / full;
      const x1 = c.x + (c.w * measureCtx.measureText(c.s.slice(0, b)).width) / full;
      out.push([x0, c.y, Math.max(0.004, x1 - x0), c.h]);
    }
    return out;
  }

  private async linkChapter(linker: Linker, c: number, diagrams: Diagram[], fenOut: Diagram[]): Promise<TextHit[]> {
    linker.reset();
    let stream = this.streams.get(c);
    if (!stream) {
      const { body } = await loadChapter(this.state.epub!, c);
      stream = epubTextStream(body);
      for (const it of stream.items) if (it.kind === 'text') delete it.node;
      this.streams.set(c, stream);
    }
    const allHits: TextHit[] = [];
    let buf = '';
    let bold: number[] = [];
    let bufStart = 0;
    let fenN = 0;
    const flush = () => {
      if (!buf) return;
      for (const h of this.linkText(linker, buf, c, bufStart, bold)) {
        const hit = { ...h, start: h.start + bufStart, end: h.end + bufStart };
        if (h.fen) {
          const d: Diagram = {
            id: `f${c}-${fenN++}`, unit: c, bbox: [0, 0, 1, 1], fen: h.fen, detectedFen: h.fen, confidence: 1, sideGuessed: false,
            flipped: false, edited: false, order: c * 1000 + 500 + fenN, source: 'fen', caption: buf.slice(h.start, h.end),
          };
          fenOut.push(d);
          linker.diagram(d);
        }
        allHits.push(hit);
      }
      buf = '';
      bold = [];
    };
    for (const item of stream.items) {
      if (item.kind === 'text') {
        if (!buf) bufStart = item.start;
        buf += item.text;
        for (let k = 0; k < item.text.length; k++) bold.push(item.bold ? 1 : 0);
      } else {
        flush();
        for (const d of diagrams.filter((x) => x.img === item.path)) linker.diagram(d);
      }
    }
    flush();
    return allHits;
  }
}

/** Text stream over a chapter DOM: text nodes in order, block boundaries as "\n". */
export function epubTextStream(body: HTMLElement) {
  const items: ({ kind: 'text'; text: string; start: number; node?: Text; bold?: boolean } | { kind: 'img'; path: string })[] = [];
  let offset = 0;
  const BLOCK = /^(p|div|li|h[1-6]|br|tr|td|th|blockquote|section|figure|figcaption|dd|dt|pre|table)$/i;
  /** Bold by markup: <b>/<strong>, a bold inline style, or a class named for it. */
  const isBold = (el: Element) => {
    if (el.localName === 'b' || el.localName === 'strong') return true;
    const w = (el as HTMLElement).style?.fontWeight;
    if (w && (w === 'bold' || w === 'bolder' || Number(w) >= 600)) return true;
    return /(^|[\s_-])(bold|strong|main-?line|mainline)([\s_-]|$)/i.test(el.getAttribute('class') ?? '');
  };
  const walk = (n: Node, bold: boolean) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = (n as Text).data;
      if (t) {
        items.push({ kind: 'text', text: t, start: offset, node: n as Text, bold });
        offset += t.length;
      }
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const el = n as Element;
    if (el.localName === 'img') {
      const p = el.getAttribute('data-src-key');
      if (p) items.push({ kind: 'img', path: p });
      return;
    }
    const block = BLOCK.test(el.localName);
    if (block) {
      items.push({ kind: 'text', text: '\n', start: offset });
      offset += 1;
    }
    const b = bold || isBold(el);
    for (const ch of Array.from(el.childNodes)) walk(ch, b);
    if (block) {
      items.push({ kind: 'text', text: '\n', start: offset });
      offset += 1;
    }
  };
  walk(body, false);
  return { items, length: offset };
}

function captionNear(text: TextChunk[], b: Rect): string {
  const [x, y, w, h] = b;
  const parts: { y: number; s: string }[] = [];
  for (const c of text) {
    const overlapX = c.x < x + w * 1.1 && c.x + c.w > x - w * 0.1;
    if (!overlapX) continue;
    // skip diagram-font residue (frame/piece glyphs, private-use codes, digit runs)
    const s = c.s.trim();
    const readable = s.replace(/[^\p{L}\p{N}\p{P}\p{Zs}]/gu, '');
    if (!s || readable.length < s.length * 0.9 || !/\p{L}{2,}/u.test(s)) continue;
    const below = c.y > y + h && c.y < y + h + h * 0.35;
    const above = c.y + c.h < y && c.y + c.h > y - h * 0.18;
    const beside = c.y > y && c.y < y + h && (c.x > x + w || c.x + c.w < x);
    if (below || above || beside) parts.push({ y: c.y, s: c.s });
  }
  return parts
    .sort((a, b2) => a.y - b2.y)
    .map((p) => p.s)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cropThumb(canvas: HTMLCanvasElement, x: number, y: number, size: number): string {
  const pad = size * 0.03;
  const out = document.createElement('canvas');
  out.width = out.height = 160;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 160, 160);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, x - pad, y - pad, size + pad * 2, size + pad * 2, 0, 0, 160, 160);
  return out.toDataURL('image/jpeg', 0.8);
}

async function analyzeImageUrl(url: string) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const w0 = img.naturalWidth || 300;
  const h0 = img.naturalHeight || 300;
  if (Math.min(w0, h0) < 64) return null;
  const scale = Math.min(Math.max(1, 480 / Math.min(w0, h0)), 2000 / Math.max(w0, h0));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w0 * scale);
  canvas.height = Math.round(h0 * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  await quiet();
  const boards = await vision.detect(ctx.getImageData(0, 0, canvas.width, canvas.height));
  if (!boards.length) return null;
  return { boards, canvas };
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Flip a FEN placement 180° (for diagrams printed from Black's side). */
export function flipPlacement(fen: string) {
  return gridToPlacement(flipGrid(placementToGrid(fen)));
}

/** Squares the scanner wasn't sure about, for the review UI. */
function doubtsOf(r: Reading): SquareDoubt[] | undefined {
  const out: SquareDoubt[] = [];
  r.squares.forEach((q, i) => {
    if (q.confidence >= 0.75 || !q.alternatives.length) return;
    out.push({ sq: 'abcdefgh'[i & 7] + (8 - (i >> 3)), label: q.label, confidence: q.confidence, alternatives: q.alternatives });
  });
  return out.length ? out : undefined;
}

/** Whether a (corrected) position is the scanned picture turned around. */
function orientationOf(orig: Diagram, fen: string) {
  const a = placementToGrid(orig.detectedFen.split(' ')[0]);
  const b = placementToGrid(fen.split(' ')[0]);
  const fb = flipGrid(b);
  let same = 0;
  let turned = 0;
  for (let r = 0; r < 8; r++)
    for (let c = 0; c < 8; c++) {
      if (a[r][c] && a[r][c] === b[r][c]) same++;
      if (a[r][c] && a[r][c] === fb[r][c]) turned++;
    }
  return turned > same ? !orig.flipped : orig.flipped;
}

/**
 * Read board coordinates printed around a diagram (a–h along one edge, 1–8 along
 * another) from the PDF text layer. Returns true when the board is shown from
 * Black's side, false for White's, null if there are no usable coordinates.
 */
export function orientationFromText(text: TextChunk[], b: Rect): boolean | null {
  const [x, y, w, h] = b;
  const files: { v: number; pos: number }[] = [];
  const ranks: { v: number; pos: number }[] = [];
  for (const c of text) {
    const s = c.s.trim();
    if (s.length !== 1) continue;
    const cx = c.x + c.w / 2;
    const cy = c.y + c.h / 2;
    const nearX = cx > x - w * 0.1 && cx < x + w * 1.1;
    const nearY = cy > y - h * 0.1 && cy < y + h * 1.1;
    if (!nearX || !nearY) continue;
    const besideV = cx < x + w * 0.06 || cx > x + w * 0.94; // left/right margin
    const besideH = cy < y + h * 0.06 || cy > y + h * 0.94; // top/bottom margin
    if (/[a-h]/.test(s) && besideH && !besideV) files.push({ v: s.charCodeAt(0) - 97, pos: cx });
    else if (/[1-8]/.test(s) && besideV && !besideH) ranks.push({ v: Number(s), pos: cy });
  }
  let vote = 0;
  const trend = (pts: { v: number; pos: number }[]) => {
    if (pts.length < 3) return 0;
    let up = 0;
    let down = 0;
    const sorted = [...pts].sort((p, q) => p.pos - q.pos);
    for (let k = 1; k < sorted.length; k++) {
      if (sorted[k].v > sorted[k - 1].v) up++;
      else if (sorted[k].v < sorted[k - 1].v) down++;
    }
    return up > down * 3 ? 1 : down > up * 3 ? -1 : 0;
  };
  // normal: files a→h left to right, ranks 8→1 top to bottom
  vote += trend(files); // +1 normal
  vote -= trend(ranks); // ranks increasing downwards = flipped
  return vote > 0 ? false : vote < 0 ? true : null;
}

/** `fen` with the move number of `from` */
function withNumber(fen: string, from: string) {
  const p = fen.split(' ');
  while (p.length < 6) p.push(['w', '-', '-', '0', '1'][p.length - 1]);
  p[5] = from.split(' ')[5] ?? p[5];
  return p.join(' ');
}
