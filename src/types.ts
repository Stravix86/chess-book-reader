import type { PackedFeatures } from './lib/vision/protocol';

export type BookFormat = 'pdf' | 'epub';

export interface Progress {
  /** PDF: 0-based page index. EPUB: chapter index. */
  index: number;
  /** Fraction scrolled within the page/chapter (0..1). */
  offset: number;
  /** Overall progress 0..1 */
  percent: number;
}

export interface BookMeta {
  id: string;
  title: string;
  author?: string;
  format: BookFormat;
  fileName: string;
  size: number;
  addedAt: number;
  openedAt: number;
  cover?: string;
  /** PDF pages or EPUB chapters */
  units: number;
  progress?: Progress;
  scan?: { done: number; total: number; complete: boolean; version: number };
  diagramCount?: number;
}

export type Rect = [x: number, y: number, w: number, h: number];

export interface Diagram {
  /** Stable id: "p{page}-{n}" for PDF, "c{chapter}-{n}" for EPUB, "f..." for FEN in text */
  id: string;
  /** PDF page index or EPUB chapter index */
  unit: number;
  /** Normalized bbox inside the page (PDF) – for EPUB it is the image bbox inside the image */
  bbox: Rect;
  /** EPUB only: path of the image inside the archive */
  img?: string;
  fen: string;
  detectedFen: string;
  confidence: number;
  /** true when side to move was not found in a caption */
  sideGuessed: boolean;
  /** True if the board image appears to be drawn from Black's side */
  flipped: boolean;
  edited: boolean;
  thumb?: string;
  /** Sort key – reading order across the whole book */
  order: number;
  caption?: string;
  source: 'image' | 'fen';
  /** Squares the scanner was unsure about, with its other guesses (image diagrams). */
  doubts?: SquareDoubt[];
  /** The user looked at the position and confirmed it matches the book. */
  reviewed?: boolean;
  /** Compact scanner features, kept so the diagram can be re-read after learning this book's pieces. */
  features?: PackedFeatures;
  /** Orientation read from coordinates printed around the board (PDF text), if any. */
  flippedHint?: boolean | null;
  /** The book's own pieces (learned from confirmed diagrams) were used for this reading. */
  relearned?: boolean;
}

export interface SquareDoubt {
  /** e.g. "e4" */
  sq: string;
  /** what the scanner chose ('' = empty) */
  label: string;
  confidence: number;
  /** other likely readings, best first ('' = empty) */
  alternatives: string[];
}

/** A chunk of text on a PDF page, coordinates normalized to the page. */
export interface TextChunk {
  s: string;
  x: number;
  y: number;
  w: number;
  h: number;
  eol: boolean;
  /** Set in a bold (or semibold/black) font: books print their main line this way. */
  b?: 1;
}

export interface PageRecord {
  key: string; // `${bookId}:${page}`
  bookId: string;
  page: number;
  version: number;
  diagrams: Diagram[];
  text: TextChunk[];
  /** Version of the text layer (see TEXT_VERSION): older records lack font weights. */
  textV?: number;
  /** Set when scanning this page failed; the page can be rescanned. */
  error?: string;
}

export interface MoveLink {
  id: number;
  unit: number;
  /** PDF: rects on the page (normalized) */
  rects?: Rect[];
  /** Text as written in the book */
  text: string;
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  /** Previous link in the same line, -1 when this move starts from an anchor */
  prev: number;
  /** Diagram id this line started from, if any */
  anchor?: string;
  /** Printed in bold: the book's main line (variations are in the normal weight) */
  main?: boolean;
}

/** A move in the text the book's lines couldn't be followed to; tapping it plays it on the board. */
export interface LooseMove {
  /** `${unit}-${offset of the move in the page's (chapter's) text}` */
  id: string;
  unit: number;
  /** PDF: rects on the page (normalized) */
  rects: Rect[];
  /** Text as written in the book */
  text: string;
}

export interface BoardMove {
  san: string;
  uci: string;
  fen: string;
  linkId?: number;
  /** A move from the text that isn't linked to the book's lines (see LooseMove), played from the board */
  looseId?: string;
}

/** Where the board is in its line, shown on the book's text. */
export interface LineMarks {
  /** Book moves the board's line has already been through (before the one shown) */
  played: ReadonlySet<number>;
  /** The book's move the next-move button goes to */
  next: number | null;
  /** The unlinked move the board shows, if it shows one */
  looseId: string | null;
}

export interface BoardLine {
  start: string;
  moves: BoardMove[];
}

export type BoardSource =
  | { kind: 'diagram'; diagramId: string }
  | { kind: 'move'; linkId: number }
  | { kind: 'free' };

/** A bookmark the user saved: a place in the book, with an optional note and board position. */
export interface Bookmark {
  id: string;
  bookId: string;
  createdAt: number;
  /** PDF page or EPUB chapter, and how far down it (0..1) */
  unit: number;
  offset: number;
  note: string;
  /** A position saved from the board, with the line that led to it */
  board?: SavedBoard;
}

export interface SavedBoard {
  /** e.g. "Line from diagram 12 · 21.♘g1" */
  label: string;
  fen: string;
  line: BoardLine;
  idx: number;
  own: { at: number; line: BoardLine } | null;
  divergedAt: number | null;
  orientation: 'white' | 'black';
  diagramId?: string;
}

/** The user's correction of a move the text was misread for ("33J'.:el" → "33.Re1"). */
export interface MoveFix {
  /** `${bookId}:${looseId}` */
  id: string;
  bookId: string;
  unit: number;
  /** offset of the move in the page's (chapter's) text */
  at: number;
  /** the text as read */
  from: string;
  /** the move as the user wrote it */
  to: string;
}
