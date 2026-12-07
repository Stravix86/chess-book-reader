export interface PieceTemplate {
  lum: Float32Array;
  alpha: Float32Array;
}

export interface TemplateSet {
  style: string;
  size: number;
  pieces: Record<string, PieceTemplate>;
  /** Not pieces: marks books draw on squares (× key squares, dots, circles). Read as empty. */
  marks?: PieceTemplate[];
}

/** What the scanner thinks is on one square. */
export interface SquareInfo {
  /** FEN letter, '' = empty */
  label: string;
  /** 0..1 */
  confidence: number;
  /** next most likely readings ('' = empty) */
  alternatives: string[];
}

/** Compact per-square features kept with a diagram so it can be re-read later. */
export interface PackedCell {
  i: number; // square index in image orientation (row 0 = top of the picture)
  shape: Uint8Array; // M×M, 0..255
  lum: Uint8Array; // M×M, 0..254, 255 = outside the piece
  h: number;
  w: number;
  bottom: number;
  area: number;
}
export interface PackedFeatures {
  v: 1;
  occupied: number[];
  occConf: number[];
  gridQuality: number;
  cells: PackedCell[];
}

/** A labelled piece picture learned from this book (verified diagram). */
export interface LearnedSample {
  piece: string;
  shape: Uint8Array;
  lum: Uint8Array;
  relH: number;
  aspect: number;
}

/** The worker's answer when it can't read a bitmap's pixels (no OffscreenCanvas there) */
export const NO_BITMAPS = 'no-offscreen-canvas';

export interface DetectRequest {
  type: 'detect';
  id: number;
  width: number;
  height: number;
  /** the pixels, or a picture to read them from in the worker (off the main thread) */
  data?: Uint8ClampedArray;
  bitmap?: ImageBitmap;
}

export interface ClassifyRequest {
  type: 'classify';
  id: number;
  items: { features: PackedFeatures; flippedHint?: boolean | null }[];
}

export type WorkerIn =
  | { type: 'init'; templates: TemplateSet[] }
  | { type: 'book'; samples: LearnedSample[] }
  | DetectRequest
  | ClassifyRequest;

export interface Reading {
  /** FEN piece placement, White at the bottom */
  placement: string;
  confidence: number;
  /** the picture shows the board from Black's side */
  flipped: boolean;
  /** 64 squares in FEN order (a8 … h1) */
  squares: SquareInfo[];
}

export interface DetectedBoard extends Reading {
  /** page-pixel bounding box of the 8×8 playing area */
  x: number;
  y: number;
  size: number;
  /** tilt of the board in the picture, radians */
  angle: number;
  features: PackedFeatures;
}
