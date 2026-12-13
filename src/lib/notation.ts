/**
 * Finds chess moves written in a book's text and works out which position each
 * one is played from, so they can be made clickable.
 *
 * The linker reads the book in order. It remembers, for every "move N, side S"
 * key, the latest position reached, so annotations such as
 *   "12.Nf3 Nc6 (12...d6 13.d4) 13.Bb5"
 * resolve correctly, including variations in parentheses. Diagrams act as
 * anchors: moves that follow a diagram are tried from the diagram's position.
 */
import { Chess, type Move } from 'chess.js';
import type { Diagram, MoveLink, SquareDoubt } from '../types';
import { START_FEN, fenMoveNumber, fenSide, withSideAndNumber } from './chess';

type Piece = 'K' | 'Q' | 'R' | 'B' | 'N';
const PIECES: Piece[] = ['K', 'Q', 'R', 'B', 'N'];

/**
 * Characters that always mean the same thing, whatever the book: Unicode figurines,
 * the ChessBase figurine fonts most publishers use (their text layer reads ¢ £ ¤ ¥ ¦ §,
 * sometimes moved into the private use area at U+F0A2), and the check/mate daggers
 * those fonts set for + and #. Figurines become the white Unicode ones (a figurine
 * means exactly one piece, unlike the letter R).
 */
const FIXED: Record<string, string> = {
  '♔': '♔', '♚': '♔', '♕': '♕', '♛': '♕', '♖': '♖', '♜': '♖',
  '♗': '♗', '♝': '♗', '♘': '♘', '♞': '♘', '♙': 'P', '♟': 'P',
  '¢': '♔', '£': '♕', '¤': '♘', '¥': '♗', '¦': '♖', '§': 'P',
  '\uF0A2': '♔', '\uF0A3': '♕', '\uF0A4': '♘', '\uF0A5': '♗', '\uF0A6': '♖', '\uF0A7': 'P',
  '†': '+', '‡': '#',
  '×': 'x', '–': '-', '—': '-', '−': '-', '‑': '-',
};
/** Invisible characters dropped from the text (variation selectors after figurines, soft hyphens, …). */
const DROP = /[︎️​-‍⁠­]/;

/**
 * What a piece letter or symbol probably means before the book says otherwise: English
 * letters, then the letters of other languages (German S L T D, Spanish/Italian C A T D,
 * French C F T D, Russian К С Л Ф). R is a rook in English but a king in Spanish, French
 * and Italian; the book's own moves settle it (see Linker.resolve).
 */
const PRIOR: Record<string, Partial<Record<Piece, number>>> = {
  '♔': { K: 9 }, '♕': { Q: 9 }, '♖': { R: 9 }, '♗': { B: 9 }, '♘': { N: 9 },
  K: { K: 3 }, Q: { Q: 3 }, R: { R: 3 }, B: { B: 3 }, N: { N: 3 },
  S: { N: 1 }, L: { B: 1 }, T: { R: 1 }, D: { Q: 1 }, C: { N: 1 }, A: { B: 1 }, F: { B: 1 },
  Кр: { K: 1 }, К: { N: 1 }, С: { B: 1 }, Л: { R: 1 }, Ф: { Q: 1 },
};

/**
 * The pieces a slot may stand for. A known letter or figurine means one piece (a queen
 * that can't make the move doesn't become a knight that can); only R is a rook or, in
 * Spanish, French and Italian books (`romance`: the book writes its queens, rooks,
 * knights or bishops as D, T, C, A or F), a king. Unknown symbols may be anything.
 */
function allowed(slot: string, romance: boolean): Piece[] {
  if (slot === 'R') return romance ? ['R', 'K'] : ['R'];
  const prior = PRIOR[slot];
  return prior ? (Object.keys(prior) as Piece[]) : PIECES;
}

/** Promotion pieces written in other languages. */
const PROMO: Record<string, string> = {
  D: 'Q', T: 'R', S: 'N', C: 'N', L: 'B', A: 'B', F: 'B', Ф: 'Q', Л: 'R', К: 'N', С: 'B',
  '♕': 'Q', '♖': 'R', '♗': 'B', '♘': 'N',
};

/**
 * Normalize a run of text for the move finder. Returns the text and, for each of its
 * characters, the index of the character in `raw` it came from.
 */
export function normalizeText(raw: string, ocr = looksOcr(raw)): { s: string; at: number[] } {
  let s = '';
  const at: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (DROP.test(ch)) continue;
    s += FIXED[ch] ?? ch;
    at.push(i);
  }
  at.push(raw.length);
  return ocr ? repairOcr(s, at) : { s, at };
}

// ------------------------------------------------------------------ scanned books
//
// Scanned books carry a text layer made by character recognition (OCR), which reads the
// figurines as whatever letters they resemble: a knight as "tll", "lll", "lLi" or "liJ", a
// bishop as "i", a rook as "El" or "l'!", a queen as "W" or "\W", a king as "@" or "'it>",
// and sometimes as "�" (unreadable). Squares and numbers suffer too ("cS" for c5, "h7t"
// for h7+, "1 6 . ." for 16...). These repairs run only on text that shows such readings.

/** Readings of figurines that only OCR produces, glued to a square. */
const OCR_SIGN = /(?:tll|lll|tlJ|llJ|liJ|lLi|ll'i|tt:l|lt:l|'it>|\\W|'W|l'!|l"l|El|\uFFFD)x?[a-h]?[a-h][1-8]/g;

/** Does this text come from OCR of a book with figurines? */
export function looksOcr(raw: string) {
  const m = raw.match(OCR_SIGN);
  return !!m && m.length >= 2;
}

/** Unknown piece: an unreadable figurine; which piece it is, the position decides. */
export const UNKNOWN_PIECE = '¿';
/** A file the scan couldn't read ("J�M7": a rook to d7): any file the position allows. */
const UNKNOWN_FILE = '⁇';

/** The figurine an OCR misreading stands for, or null when it isn't one. */
function ocrPiece(j: string): string | null {
  // an unreadable figurine, perhaps with a smudge ("�", "J�"): the position decides
  if (j.includes('\uFFFD')) return j.length <= 3 ? UNKNOWN_PIECE : null;
  if (/[WVM¥Y]|^P°$/.test(j)) return '♕';
  if (/[>@©<]/.test(j) || /^['\\]i?t/.test(j) || /;t/.test(j)) return '♔';
  if (/[E!"=§]|:g|^l3$|^:S$|^:?B:$|^J'f?$/.test(j)) return '♖';
  if (j === ":1'1") return UNKNOWN_PIECE;
  if (/^(?:i|il?\.|\.?\.i|i?J\.)$/.test(j)) return '♗';
  if (/^[tlLCiIJDbZG:'&]{2,4}$/.test(j)) return '♘';
  // a longer smudge of the same strokes (":i:'i:"): a rook or a knight, the position decides
  if (/^(?=.*[:'])[tlLCiIJDbZG:'&]{5,6}$/.test(j)) return UNKNOWN_PIECE;
  if (j === 't' || j === 'l' || j === 'm' || j === 'A') return UNKNOWN_PIECE;
  return null;
}

/** A knight misreading that is no English word, so safe to join to a square after a space. */
const SPACED_KNIGHT = /^(?=.*(?:J|:|'|ll|lL|Ll|lZ|&))[tlLCiIJDbZG:'&]{2,4}$/;

/** Replace matches of `re` in `s`, keeping each character's source index in `at`. */
function subAt(s: string, at: number[], re: RegExp, fn: (m: RegExpExecArray) => string | null) {
  let out = '';
  const outAt: number[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  re.lastIndex = 0;
  while ((m = re.exec(s))) {
    const i = m.index;
    const r = fn(m);
    if (r === null) {
      if (!m[0].length) re.lastIndex++;
      continue;
    }
    out += s.slice(last, i);
    outAt.push(...at.slice(last, i));
    out += r;
    for (let k = 0; k < r.length; k++) outAt.push(at[i + Math.min(k, Math.max(0, m[0].length - 1))]);
    last = i + m[0].length;
    if (!m[0].length) re.lastIndex++;
  }
  out += s.slice(last);
  outAt.push(...at.slice(last));
  return { s: out, at: outAt };
}

const RANK_FIX: Record<string, string> = { S: '5', s: '5', l: '1', I: '1' };

function repairOcr(s0: string, at0: number[]) {
  let r = { s: s0, at: at0 };
  const BEFORE = String.raw`(?<=^|[\s(.,;:\d])`;
  // a square, its rank perhaps split off ("Ei:d l" is ♖d1)
  const SQUARE = String.raw`(?:[a-h1-8]?x?[a-h][1-8lIsS]|[a-h1-8]?x?[a-h] [1-8lI](?![A-Za-z0-9]))`;
  // a rook read as "g" before its square ("10,gel" is 10.Re1)
  r = subAt(r.s, r.at, new RegExp(BEFORE + String.raw`g(?=[a-h] ?[1-8lIsS](?:[\s!?+t),;.:]|$))`, 'g'), () => '♖');
  // a rook read as "E1" ("28.E1e8#", "E1xe l")
  r = subAt(r.s, r.at, new RegExp(BEFORE + String.raw`E1(?=x?[a-h] ?[1-8lIsS](?:[\s!?+t#),;.:]|$))`, 'g'), () => '♖');
  // a rook read as "J'f" ("21...J'fad8"): the f is part of the figurine, not a file
  r = subAt(r.s, r.at, new RegExp(BEFORE + String.raw`J'f(?=x?[a-h]?[1-8]?x?[a-h] ?[1-8lIsS](?:[\s!?+t#),;.:]|$))`, 'g'), () => '♖');
  // knights read with file letters or digits in them ("ctJe5", "t2Jc3", "c!bf3", "fllxf3", "t/Jd2")
  r = subAt(r.s, r.at, new RegExp(BEFORE + String.raw`(?:ctJ|c!lJ|c!li|c!l|c!b|c!D|[tl]2J|t\/J|fll|'ll)( ?)(x?)(?=` + SQUARE + ')', 'g'), (m) => '♘' + m[2]);
  // a pawn capture with a capital X ("26.fXe3")
  r = subAt(r.s, r.at, new RegExp(BEFORE + String.raw`([a-h])X(?=[a-h][1-8])`, 'g'), (m) => m[1] + 'x');
  // a queen read as "'1Mf", "\Wi'", "Vff", "W/" (it may swallow an f that isn't a file)
  r = subAt(r.s, r.at, new RegExp(BEFORE + String.raw`(?:['"\\]{0,2}1?['"\\]?[MWV¥Y][*i'/\\!rf]{0,3})(x?)(?=` + SQUARE + ')', 'g'), (m) => '♕' + m[1]);
  // figurine misreadings glued to a move ("tllf6", "lllxf7", "Elaf8", "i.c4", "l3xh7", "\uFFFDxd5")
  r = subAt(r.s, r.at, new RegExp(BEFORE + String.raw`(l3|r;ti|<;t|['"\\]?i?!?\.>|(?<!\d\s*)\.?\.i|il?\.|iJ\.|J\.|:g|Ei'\.|:1'1|P°|[^\s\da-h.,;()]{1,5}?)(x?)(?=` + SQUARE + ')', 'g'), (m) => {
    const p = ocrPiece(m[1]);
    return p ? p + m[2] : null;
  });
  // ... or set apart from it ("lll fd7", "ttJ xg3")
  r = subAt(r.s, r.at, new RegExp(BEFORE + String.raw`([^\s\da-h.,;()]{2,4}) (?=` + SQUARE + String.raw`(?:[\s!?+t),;.:]|$))`, 'g'), (m) => {
    const p = ocrPiece(m[1]);
    return p && (p !== '♘' || SPACED_KNIGHT.test(m[1])) ? p : null;
  });
  // squares after a piece or capture: "xfS" is xf5, "Whl" and "gd l" are on the first rank
  r = subAt(r.s, r.at, /(?<=[♔♕♖♗♘¿x][a-h1-8]?)([a-h])(?: ?([SslI])| ([1-8]))(?=[\s!?+t),;.:]|$)/g, (m) => m[1] + (m[3] ?? RANK_FIX[m[2]]));
  // a pawn move right after its number ("15.aS")
  r = subAt(r.s, r.at, /(?<=\d ?\.(?:\.\.)? ?)([a-h])([SslI])(?=[\s!?+t),;.:]|$)/g, (m) => m[1] + RANK_FIX[m[2]]);
  // a pawn move with its 5 read as S, anywhere ("1.d4 dS 2.c4"): no English word looks like that
  r = subAt(r.s, r.at, /(?<=^|[\s(.,;:])([a-h])S(?=[\s!?+t),;.:]|$)/g, (m) => m[1] + '5');
  // smudge left in front of a figurine (":♖f6", "'.♕c2", "°1♕h6", "Y;♕")
  r = subAt(r.s, r.at, /(?<=^|[\s(.\d])(?:[:'°;][:'°;.1]{0,2}|Y;|l':|tt:|s\.)(?=[♔♕♖♗♘])/g, () => '');
  // a stray "1" before a figurine ("38.1♖xe7+", "1♖hd8")
  r = subAt(r.s, r.at, /(?<=^|[\s.(])[1lI](?=[♔♕♖♗♘]x?[a-h]?[1-8]?[a-h][1-8])/g, () => '');
  // "t" after a square is a check sign
  r = subAt(r.s, r.at, /(?<=[a-h][1-8])t(?=[\s!?),;.:]|$)/g, () => '+');
  // move numbers broken up ("1 6 . .", "l 1 .", "10,", "4S.", "SO."): "." for White, "..." for Black
  // (the pieces may even sit on lines of their own: "12\n• . .\n♘a5", when Black's dots are there)
  r = subAt(r.s, r.at, /(?<![\w\d\-⁇¿♔♕♖♗♘])([\dlISO](?: ?[\dlISOo]){0,2})[ \n]*((?:[.,•][ \n]*){1,4})(?=[♔♕♖♗♘¿KQRBN]|[a-h][1-8x]|[O0]-[O0])/g, (m) => {
    const digits = m[1].replace(/ /g, '').replace(/[lI]/g, '1').replace(/S/g, '5').replace(/[Oo]/g, '0');
    if (!/^\d{1,3}$/.test(digits) || digits.startsWith('0')) return null;
    const dots = (m[2].match(/[.,•]/g) ?? []).length;
    if (m[0].includes('\n') && dots < 2) return null;
    const out = digits + (dots >= 2 ? '...' : '.');
    return out === m[0] ? null : out;
  });
  // Last resort: a numbered move whose figurine no rule knows, glued to its square
  // ("19...J'fd8", "20.%�d2", "19 . . J�M7"): it becomes an unknown piece and the position
  // decides which (see Linker.resolve). A square whose file was misread too (the M of
  // "J�M7") keeps only its rank. Only shapes no word has: a sign in it that isn't a letter.
  r = subAt(r.s, r.at, /(?<![\w\d\-⁇¿♔♕♖♗♘])([1-9lI](?: ?[\dlISOo]){0,2})([ \n]*(?:[.,•][ \n]*){1,4})([^\s\d.,;()♔♕♖♗♘¿+#=•][^\s.,;()♔♕♖♗♘¿•]{0,4}?)(x?)([a-h]|[A-Z])([1-8])(?=[\s!?+#),;.:]|$)/g, (m) => {
    if (!/[^A-Za-z]/.test(m[3])) return null;
    const digits = m[1].replace(/ /g, '').replace(/[lI]/g, '1').replace(/S/g, '5').replace(/[Oo]/g, '0');
    if (!/^\d{1,3}$/.test(digits)) return null;
    const black = (m[2].match(/[.,•]/g) ?? []).length >= 2;
    return digits + (black ? '...' : '.') + UNKNOWN_PIECE + m[4] + (/[a-h]/.test(m[5]) ? m[5] : UNKNOWN_FILE) + m[6];
  });
  return r;
}

/**
 * A piece: an English or foreign letter, or any symbol a figurine font may have left in
 * the text (Cyrillic, accented capitals, private-use glyphs, chess and dingbat symbols).
 */
const PIECE = String.raw`(?:Кр|¿|[A-Z]|[À-ÞĀ-ɏА-Я☀-➿-])`;
const SQ = '[a-h][1-8]';
const PROMO_RE = String.raw`(?:=?[QRBNDTSCLAFФЛКС♕♖♗♘])`;
const SAN = String.raw`(?:${PIECE}[a-h]?[1-8]?[x:]?${SQ}|¿[x:]?⁇[1-8]|[a-h][x:]${SQ}${PROMO_RE}?|${SQ}${PROMO_RE}?|[O0]-[O0](?:-[O0])?|[x:]${SQ})`;
const LAN = String.raw`(?:${PIECE}?${SQ}[-x:]${SQ}${PROMO_RE}?)`;
const TOKEN_RE = new RegExp(
  String.raw`(\()|(\))|` +
    String.raw`((?:[rnbqkpRNBQKP1-8]{1,8}\/){7}[rnbqkpRNBQKP1-8]{1,8}(?:\s+[wb](?:\s+(?:-|[KQkq]{1,4})(?:\s+(?:-|[a-h][36])(?:\s+\d+\s+\d+)?)?)?)?)|` +
    String.raw`(?<![A-Za-z0-9/Ѐ-ӿ])(?:(\d{1,3})\s?(\.\s?\.\s?\.|…|\.)?\s?)?P?(${LAN}|${SAN})[+#]?(?![A-Za-z0-9])`,
  'g',
);

/** What may sit between consecutive moves (annotations, evaluation signs). */
const GAP_OK = /^[\s!?+#=±∓∞⩲⩱²³µ©ƒ‚„\-,;:]*$/;

/** A move split into its piece (or '' for a pawn, or '?' when the piece is missing) and the rest. */
interface Parsed {
  slot: string; // the piece as written ('' pawn / castling, '?' missing)
  rest: string; // disambiguation, capture, square, promotion
  lan: RegExpMatchArray | null;
  /** The rank was printed "s" in a scan, read as a 5: it may be an 8 */
  maybe8?: boolean;
}

function parseMove(t: string): Parsed {
  if (/^[O0]-[O0]/.test(t)) return { slot: '', rest: t.replace(/0/g, 'O'), lan: null };
  let slot = '';
  let rest = t;
  if (t.startsWith('Кр')) {
    slot = 'Кр';
    rest = t.slice(2);
  } else if (!/^[a-h]/.test(t) && !/^[x:]/.test(t)) {
    slot = t[0];
    rest = t.slice(1);
  } else if (/^[x:]/.test(t)) slot = '?';
  // promotion written with another language's letter
  rest = rest.replace(/=?([QRBNDTSCLAFФЛКС♕♖♗♘])$/, (_, p: string) => '=' + (PROMO[p] ?? p)).replace(':', 'x');
  const lan = rest.match(/^([a-h][1-8])[-x]([a-h][1-8])(?:=([QRBN]))?$/);
  if (!lan && slot === '') rest = rest.replace(/^([a-h][1-8])([QRBN])$/, '$1=$2');
  return { slot, rest, lan };
}

export interface TextHit {
  start: number;
  end: number;
  linkId?: number;
  fen?: string;
  /** A move the book's text couldn't be followed to: it can still be played from the board */
  loose?: true;
}

interface Snapshot {
  keys: Map<string, string>;
  lastFen: string | null;
  lastLink: number;
  mainKeys: Map<string, string>;
  mainLastFen: string | null;
}

/** How many earlier positions to remember per "move N, side S" (to return to after a variation). */
const HISTORY = 6;
/**
 * How far back (in pages) a move may continue a line from: text that reaches a position
 * already reached long before (a common opening position, say) is a new game, not more
 * of the old one.
 */
const NEAR_UNITS = 3;

function keyOf(fen: string) {
  return `${fenMoveNumber(fen)} ${fenSide(fen)}`;
}

function placementOf(fen: string) {
  return fen.split(' ')[0];
}

/** Number of squares on which two FEN placements differ. */
export function squareDiff(a: string, b: string) {
  const ex = (p: string) => p.split('/').map((r) => r.replace(/\d/g, (n) => '.'.repeat(Number(n)))).join('');
  const A = ex(a);
  const B = ex(b);
  if (A.length !== 64 || B.length !== 64) return 64;
  let n = 0;
  for (let i = 0; i < 64; i++) if (A[i] !== B[i]) n++;
  return n;
}

/** Every move from a position and the position after it (the last few hundred asked kept). */
const nextCache = new Map<string, { mv: Move; f1: string }[] | null>();
function nextPositions(fen: string) {
  let out = nextCache.get(fen);
  if (out !== undefined) return out;
  try {
    const c = new Chess(fen);
    out = c.moves({ verbose: true }).map((mv) => {
      c.move(mv);
      const f1 = c.fen();
      c.undo();
      return { mv, f1 };
    });
  } catch {
    out = null;
  }
  if (nextCache.size > 300) nextCache.clear();
  nextCache.set(fen, out);
  return out;
}

/**
 * Other readings of a scanned diagram, from the scanner's second guesses for the squares
 * it was least sure of: each one alone, then pairs of them. Most likely first.
 */
function rereadings(fen: string, doubts: SquareDoubt[]): string[] {
  const [placement, ...rest] = fen.split(' ');
  const grid = placement.split('/').map((r) => [...r.replace(/\d/g, (n) => '.'.repeat(Number(n)))]);
  if (grid.length !== 8 || grid.some((r) => r.length !== 8)) return [];
  const at = (sq: string) => [8 - Number(sq[1]), sq.charCodeAt(0) - 97] as const;
  const ds = [...doubts].sort((a, b) => a.confidence - b.confidence).slice(0, 4);
  const edits: { sq: string; to: string }[][] = [];
  for (const d of ds) for (const a of d.alternatives.slice(0, 2)) edits.push([{ sq: d.sq, to: a }]);
  for (let i = 0; i < Math.min(3, ds.length); i++)
    for (let j = i + 1; j < Math.min(3, ds.length); j++)
      for (const a of ds[i].alternatives.slice(0, 2)) for (const b of ds[j].alternatives.slice(0, 2)) edits.push([{ sq: ds[i].sq, to: a }, { sq: ds[j].sq, to: b }]);
  const out: string[] = [];
  for (const e of edits) {
    const g = grid.map((r) => [...r]);
    for (const { sq, to } of e) {
      const [r, c] = at(sq);
      if (r < 0 || r > 7 || c < 0 || c > 7) continue;
      g[r][c] = to || '.';
    }
    const p = g.map((r) => r.join('').replace(/\.+/g, (m) => String(m.length))).join('/');
    const f = [p, ...rest].join(' ');
    if (p !== placement && !out.includes(f)) out.push(f);
  }
  return out;
}

/**
 * Whether two placements differ the way positions a few moves apart do, rather than the
 * way a misread picture does: some piece has left one square and the same kind of piece
 * stands on another. (A misread loses a piece, invents one, or takes one kind for
 * another; it doesn't move a piece somewhere else.)
 */
export function movedApart(a: string, b: string) {
  const ex = (p: string) => p.split('/').map((r) => r.replace(/\d/g, (n) => '.'.repeat(Number(n)))).join('');
  const A = ex(a);
  const B = ex(b);
  if (A.length !== 64 || B.length !== 64) return true;
  const gone = new Set<string>();
  const came = new Set<string>();
  for (let i = 0; i < 64; i++)
    if (A[i] !== B[i]) {
      if (A[i] !== '.') gone.add(A[i]);
      if (B[i] !== '.') came.add(B[i]);
    }
  for (const p of gone) if (came.has(p)) return true;
  return false;
}

type Tried = { m: Move; fen: string } | null;

type Man = { t: string; f: number; r: number };
/** The pieces of the side to move in a position, by kind (a few hundred positions kept). */
const menCache = new Map<string, Man[]>();
function menOf(fen: string): Man[] {
  let men = menCache.get(fen);
  if (men) return men;
  men = [];
  const [placement, side] = fen.split(' ');
  const white = side !== 'b';
  let r = 7;
  let f = 0;
  for (const ch of placement) {
    if (ch === '/') {
      r--;
      f = 0;
    } else if (ch >= '1' && ch <= '8') f += +ch;
    else {
      if ((ch === ch.toUpperCase()) === white) men.push({ t: ch.toUpperCase(), f, r });
      f++;
    }
  }
  if (menCache.size > 400) menCache.clear();
  menCache.set(fen, men);
  return men;
}

const SAN_SHAPE = /^([KQRBNP])?([a-h])?([1-8])?x?([a-h])([1-8])/;

/**
 * Whether any piece of the kind a SAN move names could reach its square at all (ignoring
 * pieces in the way). Most moves the linker tries are guesses that fail; this rules out
 * nearly all of them without setting up a board. Never false for a legal move.
 */
function couldMove(fen: string, san: string): boolean {
  const m = SAN_SHAPE.exec(san);
  if (!m) return true; // castling and anything unusual: let the board decide
  const t = m[1] ?? 'P';
  const sf = m[2] ? m[2].charCodeAt(0) - 97 : -1;
  const sr = m[3] ? +m[3] - 1 : -1;
  const tf = m[4].charCodeAt(0) - 97;
  const tr = +m[5] - 1;
  const up = fen.split(' ')[1] === 'b' ? -1 : 1;
  for (const p of menOf(fen)) {
    if (p.t !== t || (sf >= 0 && p.f !== sf) || (sr >= 0 && p.r !== sr)) continue;
    const df = Math.abs(tf - p.f);
    const dr = Math.abs(tr - p.r);
    if (!df && !dr) continue;
    switch (t) {
      case 'N':
        if (df * dr === 2) return true;
        break;
      case 'B':
        if (df === dr) return true;
        break;
      case 'R':
        if (!df || !dr) return true;
        break;
      case 'Q':
        if (df === dr || !df || !dr) return true;
        break;
      case 'K':
        if (df <= 1 && dr <= 1) return true;
        break;
      default: {
        const fwd = (tr - p.r) * up;
        if (df <= 1 && (fwd === 1 || (fwd === 2 && !df))) return true;
      }
    }
  }
  return false;
}
/** Moves tried from positions (see `Linker.tryMove`), shared by every linker. */
const moveCache = new Map<string, Tried>();
const MOVE_CACHE_MAX = 100000;

export class Linker {
  links: MoveLink[] = [];
  /** Corrected FEN (side to move / move number) for diagrams learned from the text */
  diagramFens = new Map<string, string>();
  /** Diagrams whose pieces were corrected from the text (recognition near-miss) */
  corrected = new Set<string>();
  /** Image diagrams whose position exactly matches the one reached by the book's moves */
  confirmed = new Set<string>();
  private keys = new Map<string, string>();
  /** Positions reached by the book's main line (moves printed in bold), by "move N, side S" */
  private mainKeys = new Map<string, string>();
  private mainLastFen: string | null = null;
  /** Earlier positions for each "move N, side S", oldest first */
  private hist = new Map<string, string[]>();
  private stack: Snapshot[] = [];
  private lastFen: string | null = null;
  private lastLink = -1;
  /** The latest move that reached each position */
  private fenToLink = new Map<string, number>();
  /**
   * Positions of lines whose move numbers are a guess: from a diagram (numbered 1 by the
   * scanner) with no number written before the first move. A numbered move further on may
   * follow them whatever their number (the numbers are put right later: renumberLines).
   */
  private unnumbered = new Set<string>();

  /** The move this text reached `fen` with, if it was nearby (see NEAR_UNITS); else -1. */
  private nearLink(fen: string, unit: number) {
    const id = this.fenToLink.get(fen);
    if (id === undefined) return -1;
    if (unit < 0) return id; // reading ahead in a scratch copy
    const u = this.links[id].unit;
    return unit >= u && unit - u <= NEAR_UNITS ? id : -1;
  }
  private fenAnchor = new Map<string, string>();
  private pending: { id: string; fen: string; guessed: boolean; doubts?: SquareDoubt[] } | null = null;
  /** Diagrams whose other readings have been tried against the moves after them */
  private reread = new Set<string>();
  /**
   * Diagrams on this page and the one before, for moves that fit nowhere else: a diagram set
   * beside its text is read after the moves that start from it.
   */
  private nearby: { id: string; fen: string; guessed: boolean; unit: number; doubts?: SquareDoubt[] }[] = [];
  /** Diagrams already read (most recent last) and those a move was found from out of order */
  private passed: string[] = [];
  private used = new Set<string>();
  /** Diagrams some move has been found from */
  private anchored = new Set<string>();
  /**
   * Counts diagrams that start somewhere new (not the position the text reached): positions
   * remembered before the latest such diagram belong to another game or puzzle, and are only
   * tried for a move once nothing nearer fits.
   */
  private epoch = 0;
  private fenEpoch = new Map<string, number>();
  /** The linker a scratch copy was made from (see fork) */
  private base: Linker | null = null;

  private epochOf(fen: string): number | undefined {
    return this.fenEpoch.get(fen) ?? this.base?.epochOf(fen);
  }
  private seenSinceMove = 0;
  /** What each piece letter or symbol has turned out to mean in this book. */
  private votes = new Map<string, Map<Piece, number>>();

  /** Forget the running game context (e.g. at a chapter boundary). */
  reset() {
    this.keys.clear();
    this.mainKeys.clear();
    this.mainLastFen = null;
    this.hist.clear();
    this.stack = [];
    this.lastFen = null;
    this.lastLink = -1;
    this.pending = null;
    this.nearby = [];
    this.fenToLink.clear();
    this.unnumbered.clear();
  }

  /** The diagrams on a page about to be read (see `nearby`). */
  pageDiagrams(unit: number, ds: (Pick<Diagram, 'id' | 'fen' | 'sideGuessed'> & Partial<Pick<Diagram, 'doubts' | 'edited'>>)[]) {
    this.nearby = [
      ...this.nearby.filter((d) => d.unit >= unit - 1 && d.unit < unit),
      ...ds.map((d) => ({ id: d.id, fen: d.fen, guessed: d.sideGuessed, unit, doubts: d.edited ? undefined : d.doubts })),
    ];
  }

  diagram(d: Pick<Diagram, 'id' | 'fen' | 'sideGuessed'> & Partial<Pick<Diagram, 'source' | 'edited' | 'doubts'>>) {
    this.passed = [...this.passed.filter((x) => x !== d.id), d.id].slice(-12);
    // its moves were already found (it sits beside them): reading on is not starting from it
    if (this.used.has(d.id)) return;
    let fen = d.fen;
    // A diagram that shows the position just reached in the text continues that line.
    if (this.lastFen && placementOf(this.lastFen) === placementOf(fen)) {
      if (d.sideGuessed || fenSide(this.lastFen) === fenSide(fen)) {
        fen = this.lastFen;
        this.diagramFens.set(d.id, fen);
      }
      if (d.source === 'image') this.confirmed.add(d.id);
    } else if (
      this.lastFen &&
      d.source === 'image' &&
      !d.edited &&
      squareDiff(placementOf(this.lastFen), placementOf(fen)) <= 4 &&
      // a diagram of the position a move or two earlier or later is right as it is
      !movedApart(placementOf(this.lastFen), placementOf(fen)) &&
      (d.sideGuessed || fenSide(this.lastFen) === fenSide(fen))
    ) {
      // Almost the position reached in the text: trust the book's moves over a
      // misread piece or two in the scanned diagram.
      fen = this.lastFen;
      this.diagramFens.set(d.id, fen);
      this.corrected.add(d.id);
    } else this.epoch++; // a new game or puzzle
    this.fenAnchor.set(fen, d.id);
    this.pending = { id: d.id, fen, guessed: d.sideGuessed, doubts: d.source === 'image' && !d.edited && fen === d.fen ? d.doubts : undefined };
    this.seenSinceMove = 0;
  }

  private tryMove(fenBefore: string, san: string, lan: RegExpMatchArray | null) {
    // the same move is tried from the same position many times over (reading ahead to
    // confirm a guess, linking again as pages arrive): remember the answers
    const key = `${fenBefore}|${lan ? lan[0] : san}`;
    const hit = moveCache.get(key);
    if (hit !== undefined) return hit;
    const r = lan || couldMove(fenBefore, san) ? this.tryMoveUncached(fenBefore, san, lan) : null;
    if (moveCache.size >= MOVE_CACHE_MAX) moveCache.clear();
    moveCache.set(key, r);
    return r;
  }

  private tryMoveUncached(fenBefore: string, san: string, lan: RegExpMatchArray | null) {
    let c: Chess;
    try {
      c = new Chess(fenBefore);
    } catch {
      return null;
    }
    try {
      if (lan) return { m: c.move({ from: lan[1], to: lan[2], promotion: lan[3]?.toLowerCase() || undefined }), fen: c.fen() };
      return { m: c.move(san, { strict: false }), fen: c.fen() };
    } catch {
      return null;
    }
  }

  private weights(slot: string) {
    let w = this.votes.get(slot);
    if (!w) {
      w = new Map(Object.entries(PRIOR[slot] ?? {}) as [Piece, number][]);
      this.votes.set(slot, w);
    }
    return w;
  }

  /**
   * Play a move whose piece is written as `slot` from `before`. The piece is the one the
   * slot means in this book; when the book hasn't shown that yet, the only piece that can
   * legally make the move. Each unambiguous move teaches the book's notation.
   */
  private resolve(before: string, p: Parsed, learn: boolean, ahead = '') {
    const r = this.resolveAs(before, p, learn, ahead);
    if (r || !p.maybe8 || p.lan) return r;
    // A scan reads an 8 as "s" (and "s" is mostly a 5): a move to the fifth rank that no
    // piece can make may be one to the eighth ("21...♖ads" is ♖ad8).
    const rest = p.rest.replace(/([a-h])5((?:=[QRBN])?)$/, '$18$2');
    return rest === p.rest ? null : this.resolveAs(before, { ...p, rest }, learn, ahead);
  }

  private resolveAs(before: string, p: Parsed, learn: boolean, ahead = '') {
    if (p.slot === '') return this.tryMove(before, p.rest, p.lan);
    const legal: { piece: Piece; r: NonNullable<ReturnType<Linker['tryMove']>> }[] = [];
    if (p.lan) {
      // from and to are given: the board says which piece it is
      const r = this.tryMove(before, '', p.lan);
      const piece = r?.m.piece.toUpperCase() as Piece | 'P' | undefined;
      if (r && piece && piece !== 'P' && allowed(p.slot, this.romance()).includes(piece)) legal.push({ piece, r });
    } else
      for (const piece of allowed(p.slot, this.romance()))
        for (const rest of p.rest.includes(UNKNOWN_FILE) ? [...'abcdefgh'].map((f) => p.rest.replace(UNKNOWN_FILE, f)) : [p.rest]) {
          const r = this.tryMove(before, piece + rest, null);
          if (r) legal.push({ piece, r });
        }
    if (!legal.length) return null;
    // an unreadable figurine: the piece that can make the move, or the one under which the
    // moves that follow make sense (never learned: it stands for different pieces)
    if (p.slot === UNKNOWN_PIECE) {
      if (legal.length === 1) return legal[0].r;
      if (!ahead || this.depth > 0) return null;
      const scored = legal
        .map((c) => ({ c, n: this.fork(c.r.fen).text(ahead, -1, true).filter((h) => h.linkId !== undefined).length }))
        .sort((a, b) => b.n - a.n);
      return scored[0].n > 0 && scored[0].n > scored[1].n ? scored[0].c.r : null;
    }
    // a bare capture ("13.xe5": the figurine was lost from the text): when only one piece can
    if (p.slot === '?') return legal.length === 1 ? legal[0].r : null;
    const w = this.weights(p.slot);
    if (legal.length === 1) {
      if (learn) w.set(legal[0].piece, (w.get(legal[0].piece) ?? 0) + 1);
      return legal[0].r;
    }
    // several pieces could: take the one this symbol stands for, if the book has made that clear
    legal.sort((a, b) => (w.get(b.piece) ?? 0) - (w.get(a.piece) ?? 0));
    const best = w.get(legal[0].piece) ?? 0;
    if (best > 0 && best > (w.get(legal[1].piece) ?? 0)) return legal[0].r;
    // Not clear yet (a symbol from an unknown figurine font, early on): read on with each
    // piece and keep the one under which the moves that follow make sense.
    if (!ahead || this.depth > 0) return null;
    // (a reading that makes one symbol stand for two different pieces is penalised)
    const scored = legal.map((c) => {
      const f = this.fork(c.r.fen);
      const fw = f.weights(p.slot);
      fw.set(c.piece, (fw.get(c.piece) ?? 0) + 1);
      const moves = f.text(ahead, -1, true).filter((h) => h.linkId !== undefined).length;
      return { ...c, n: moves - 2 * f.conflicts() };
    });
    scored.sort((a, b) => b.n - a.n);
    if (scored[0].n <= 0 || scored[0].n === scored[1].n) return null;
    if (learn) w.set(scored[0].piece, (w.get(scored[0].piece) ?? 0) + 1);
    return scored[0].r;
  }

  private depth = 0;
  /** The book's text comes from OCR of a scan (see repairOcr) */
  private ocr = false;

  /** Does this book write its pieces in Spanish, French or Italian letters? */
  private romance() {
    let n = 0;
    for (const k of ['D', 'T', 'C', 'A', 'F']) {
      const w = this.votes.get(k);
      if (w) for (const [p, v] of w) n += v - (PRIOR[k]?.[p] ?? 0);
    }
    return n >= 3;
  }

  /** Moves read so far that disagree with what their piece symbol mostly means. */
  private conflicts() {
    let n = 0;
    for (const [slot, w] of this.votes) {
      const prior = PRIOR[slot] ?? {};
      const learned = [...w].map(([p, v]) => v - (prior[p] ?? 0));
      n += learned.reduce((a, b) => a + b, 0) - Math.max(0, ...learned);
    }
    return n;
  }

  /** A scratch copy that continues from `fen`, to try out a reading of the text. */
  private fork(fen: string) {
    const f = new Linker();
    f.depth = this.depth + 1;
    f.votes = new Map([...this.votes].map(([k, v]) => [k, new Map(v)]));
    f.keys = new Map(this.keys);
    f.keys.set(keyOf(fen), fen);
    f.hist = new Map([...this.hist].map(([k, v]) => [k, [...v]]));
    f.base = this;
    f.epoch = this.epoch;
    f.fenEpoch.set(fen, f.epoch);
    f.lastFen = fen;
    f.ocr = this.ocr;
    return f;
  }

  /** Remember a position as the latest one for its "move N, side S". */
  private remember(fen: string, main: boolean) {
    const k = keyOf(fen);
    this.fenEpoch.set(fen, this.epoch);
    this.keys.set(k, fen);
    if (main) this.mainKeys.set(k, fen);
    const h = this.hist.get(k) ?? [];
    const i = h.indexOf(fen);
    if (i >= 0) h.splice(i, 1);
    h.push(fen);
    if (h.length > HISTORY) h.shift();
    this.hist.set(k, h);
  }

  /**
   * Process a run of text. `unit` is the page or chapter it belongs to. `bold`, when the
   * book's font weights are known, says which characters of `raw` are printed in bold:
   * books print their main line in bold and variations in the normal weight.
   */
  text(raw: string, unit: number, continued = false, bold?: ArrayLike<number | boolean>): TextHit[] {
    // a scanned book's OCR text: once seen, the rest of the book is read the same way
    if (!this.ocr && this.depth === 0 && looksOcr(raw)) this.ocr = true;
    const { s, at } = normalizeText(raw, this.ocr);
    const rawAt = (i: number) => at[Math.min(i, at.length - 1)];
    // The text after a move, for reading ahead in a scratch copy. A scan's is given as
    // printed: the copy repairs it again itself (repairing twice could spoil it), and knows
    // from it which fives were printed "s" (see Parsed.maybe8).
    const aheadFrom = (i: number) => (this.ocr ? raw.slice(rawAt(i), rawAt(Math.min(i + 240, s.length))) : s.slice(i, i + 240));
    /** Is the move between these positions of `s` in bold? (undefined when weights are unknown) */
    const boldAt = (from: number, to: number): boolean | undefined => {
      if (!bold) return undefined;
      let n = 0;
      let b = 0;
      for (let i = rawAt(from); i < rawAt(to); i++)
        if (/[A-Za-z0-9]/.test(raw[i])) {
          n++;
          if (bold[i]) b++;
        }
      return n > 0 && b * 2 > n;
    };
    const hits: TextHit[] = [];
    let lastEnd = continued ? 0 : -1;
    /** End of the last move found, linked or not (a run of moves in the text) */
    let moveEnd = continued ? 0 : -1;
    const re = new RegExp(TOKEN_RE); // its own position: reading ahead runs this re-entrantly
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      if (m[1]) {
        if (this.stack.length < 24)
          this.stack.push({
            keys: new Map(this.keys),
            lastFen: this.lastFen,
            lastLink: this.lastLink,
            mainKeys: new Map(this.mainKeys),
            mainLastFen: this.mainLastFen,
          });
        lastEnd = m.index + 1;
        continue;
      }
      if (m[2]) {
        const snap = this.stack.pop();
        if (snap) {
          this.keys = snap.keys;
          this.lastFen = snap.lastFen;
          this.lastLink = snap.lastLink;
          this.mainKeys = snap.mainKeys;
          this.mainLastFen = snap.mainLastFen;
        }
        lastEnd = m.index + 1;
        continue;
      }
      if (m[3]) {
        const fen = this.fenFromText(m[3]);
        if (fen) {
          hits.push({ start: rawAt(m.index), end: rawAt(m.index + m[3].length), fen });
          lastEnd = m.index + m[3].length;
        }
        continue;
      }
      const numStr = m[4];
      const dots = m[5];
      const parsed = parseMove(m[6]);
      if (this.ocr && /[sS]/.test(raw[rawAt(m.index + m[0].length - (/[+#]$/.test(m[0]) ? 2 : 1))] ?? '')) parsed.maybe8 = true;
      const num = numStr ? Number(numStr) : 0;
      if (numStr && !dots && !/\s/.test(s.slice(m.index + numStr.length, m.index + numStr.length + 1))) {
        // "12Nf3" without a dot or space – almost always not a move
        continue;
      }
      const side: 'w' | 'b' | null = num ? (dots && dots !== '.' ? 'b' : 'w') : null;
      const gap = lastEnd >= 0 ? s.slice(lastEnd, m.index) : null;
      const continuation = gap !== null && gap.length < 14 && GAP_OK.test(gap);
      const isPawn = parsed.slot === '' && !parsed.rest.startsWith('O');
      // letters other than K Q R B N, symbols and missing pieces: only where a move is expected
      const plainPiece = parsed.slot.length === 1 && 'KQRBN♔♕♖♗♘'.includes(parsed.slot);
      const odd = parsed.slot !== '' && !plainPiece;
      if (odd && !num && !continuation && !this.pending) continue;

      const cands: string[] = [];
      const push = (f: string | null | undefined) => {
        if (f && !cands.includes(f)) cands.push(f);
      };
      let pend = this.pending;
      const diagramCands = (): string[] => {
        const d = pend;
        if (!d) return [];
        const sides: ('w' | 'b')[] = side ? [side] : d.guessed ? [fenSide(d.fen), fenSide(d.fen) === 'w' ? 'b' : 'w'] : [fenSide(d.fen)];
        return sides
          .filter((sd) => d.guessed || sd === fenSide(d.fen))
          .map((sd) => withSideAndNumber(d.fen, sd, num || fenMoveNumber(d.fen)));
      };
      const main = boldAt(m.index, m.index + m[0].length);
      // a check or mate sign the move must live up to ("+" before "–" or "=" is an evaluation, +– or +=)
      const sign = m[0].endsWith('#') ? '#' : m[0].endsWith('+') && !/^[-=/]/.test(s.slice(m.index + m[0].length)) ? '+' : '';
      // A move in bold continues the main line, wherever the variations before it went.
      // positions from before the latest new diagram: tried last, and only if the moves after agree
      const late: string[] = [];
      const known = (f: string | null | undefined) => {
        if (!f) return;
        if (this.epochOf(f) === this.epoch) push(f);
        else if (!late.includes(f)) late.push(f);
      };
      if (num) {
        const k = `${num} ${side}`;
        if (pend) diagramCands().forEach(push);
        if (main) known(this.mainKeys.get(k));
        known(this.keys.get(k));
        if (this.lastFen && fenSide(this.lastFen) === side && fenMoveNumber(this.lastFen) === num) known(this.lastFen);
        // straight on from a line whose numbers were guessed
        if (this.lastFen && fenSide(this.lastFen) === side && this.unnumbered.has(this.lastFen) && fenMoveNumber(this.lastFen) < num) known(this.lastFen);
        if (num === 1 && side === 'w') push(START_FEN);
        // back to an earlier line at this move (after a variation that went elsewhere)
        [...(this.hist.get(k) ?? [])].reverse().forEach(known);
      } else {
        if (main) {
          // straight on from a bold move; else (after a diagram or a variation) the main line
          if (continuation && this.lastFen && this.links[this.lastLink]?.main) push(this.lastFen);
          if (pend && !continuation) diagramCands().forEach(push);
          if (continuation || (!isPawn && !odd)) push(this.mainLastFen);
        }
        if (continuation && this.lastFen) push(this.lastFen);
        if (pend) diagramCands().forEach(push);
        if (!isPawn && !odd && this.lastFen) push(this.lastFen);
      }

      const mt = m;
      const tryFrom = (cands: string[]) => {
        for (const before of cands) {
          const end = mt.index + mt[0].length;
          const r = this.resolve(before, parsed, true, aheadFrom(end));
          if (!r) continue;
          if (sign && !r.m.san.endsWith(sign) && !(sign === '+' && r.m.san.endsWith('#'))) continue;
          const id = this.links.length;
          const prev = this.nearLink(before, unit);
          const fromDiagram = pend && placementOf(before) === placementOf(pend.fen) && prev < 0;
          if (fromDiagram && before !== pend!.fen) {
            // learned the diagram's side to move / move number from the text
            if (!this.diagramFens.has(pend!.id)) this.diagramFens.set(pend!.id, before);
            this.fenAnchor.set(before, pend!.id);
          }
          const anchor = prev >= 0 ? this.links[prev].anchor : fromDiagram ? pend!.id : this.fenAnchor.get(before);
          this.links.push({
            id,
            unit,
            text: raw.slice(rawAt(mt.index), rawAt(mt.index + mt[0].length)),
            san: r.m.san,
            uci: r.m.from + r.m.to + (r.m.promotion ?? ''),
            fenBefore: before,
            fenAfter: r.fen,
            prev,
            anchor,
            ...(main !== undefined ? { main } : {}),
          });
          if (anchor) this.anchored.add(anchor);
          this.fenToLink.set(r.fen, id);
          if ((fromDiagram && !num && fenMoveNumber(before) === 1) || (prev >= 0 && this.unnumbered.has(before))) this.unnumbered.add(r.fen);
          // the position it was played from is where alternatives to it start
          this.remember(before, !!main);
          this.remember(r.fen, !!main);
          if (main) this.mainLastFen = r.fen;
          this.lastFen = r.fen;
          this.lastLink = id;
          this.pending = null;
          hits.push({ start: rawAt(mt.index), end: rawAt(mt.index + mt[0].length), linkId: id });
          lastEnd = mt.index + mt[0].length;
          return true;
        }
        return false;
      };
      let done = tryFrom(cands);
      // Moves found further afield count only when the moves after them play out from there
      // too: one legal move proves little.
      const ahead = aheadFrom(m.index + m[0].length);
      const confirmed = (before: string) => {
        const r = this.resolve(before, parsed, false, ahead);
        if (!r || (sign && !r.m.san.endsWith(sign) && !(sign === '+' && r.m.san.endsWith('#')))) return false;
        const f = this.fork(r.fen);
        f.text(ahead, -1, true);
        const reach = new Set([r.fen]);
        let n = 0;
        for (const l of f.links)
          if (reach.has(l.fenBefore)) {
            n++;
            reach.add(l.fenAfter);
          }
        return n >= 2 || (!!sign && n >= 1);
      };
      if (!done && num && this.depth === 0) {
        // a numbered move that fits nowhere: perhaps it starts from a diagram nearby that
        // hasn't been reached in the text yet (set beside the text), or an earlier one
        // (diagrams no move has started from yet first: a puzzle waiting for its solution)
        const order = [
          ...this.nearby.filter((d) => !this.passed.includes(d.id)),
          ...this.nearby.filter((d) => this.passed.includes(d.id)).sort((a, b) => this.passed.indexOf(b.id) - this.passed.indexOf(a.id)),
        ].sort((a, b) => Number(this.anchored.has(a.id)) - Number(this.anchored.has(b.id)));
        for (const d of order) {
          if (d.id === this.pending?.id || this.used.has(d.id)) continue;
          pend = d;
          if (tryFrom(diagramCands().filter(confirmed))) {
            if (!this.passed.includes(d.id)) this.used.add(d.id);
            done = true;
            break;
          }
        }
      }
      if (!done && num && this.depth === 0) {
        // The first numbered move after a diagram doesn't fit it, nor anything else: the
        // scanner may have misread a square it wasn't sure of. Try its other readings of
        // those squares, and keep one under which the book's moves play out.
        const d = this.pending ?? this.nearby.find((x) => x.doubts && !this.reread.has(x.id) && !this.anchored.has(x.id));
        if (d?.doubts && !this.reread.has(d.id)) {
          this.reread.add(d.id);
          for (const v of rereadings(d.fen, d.doubts)) {
            pend = { ...d, fen: v };
            if (tryFrom(diagramCands().filter(confirmed))) {
              const l = this.links[this.links.length - 1];
              if (!this.diagramFens.has(d.id)) this.diagramFens.set(d.id, l.fenBefore);
              this.corrected.add(d.id);
              if (!l.anchor) l.anchor = d.id;
              this.anchored.add(d.id);
              done = true;
              break;
            }
          }
        }
      }
      if (!done && late.length && this.depth === 0) {
        pend = null;
        done = tryFrom(late.filter((f) => !cands.includes(f) && confirmed(f)));
      }
      if (!done && this.depth === 0 && unit >= 0) {
        pend = null;
        done = this.bridge(parsed, num || null, side, sign, s, m.index, lastEnd, ahead, unit, tryFrom);
      }
      if (!done && num && this.depth === 0 && unit >= 0) {
        // A short side line in the notes ("41.♘xg5+?"), from a position of this game a little
        // earlier: when exactly one position at that move, reached on this page or the one
        // before, allows the move, it is that one.
        const k = `${num} ${side}`;
        const near = [...(this.hist.get(k) ?? [])].filter((f) => {
          const id = this.fenToLink.get(f);
          return id !== undefined && unit - this.links[id].unit <= 1 && unit >= this.links[id].unit;
        });
        const fits = near.filter((f) => {
          const r = this.resolve(f, parsed, false, ahead);
          return !!r && (!sign || r.m.san.endsWith(sign) || (sign === '+' && r.m.san.endsWith('#')));
        });
        if (fits.length === 1) {
          pend = null;
          done = tryFrom(fits);
        }
      }
      const tokenEnd = m.index + m[0].length;
      if (!done) {
        // Not followed, but plainly a move: numbered, a piece move or capture, or one of a run
        // of moves. (A lone square in prose — "the e4 square" — is left alone.)
        const runGap = moveEnd >= 0 ? s.slice(moveEnd, m.index) : null;
        const inRun = runGap !== null && runGap.length < 14 && GAP_OK.test(runGap);
        if (num || plainPiece || /x/.test(parsed.rest) || inRun) {
          hits.push({ start: rawAt(m.index), end: rawAt(tokenEnd), loose: true });
          moveEnd = tokenEnd;
        }
      } else moveEnd = tokenEnd;
      if (!done && num) lastEnd = -1; // a broken sequence stops continuation
    }
    this.seenSinceMove++;
    return hits;
  }

  /**
   * One move of a game the text couldn't read (an OCR smudge: "33J'.:\uFFFDel"): when the
   * moves resume just after it, the missing move is the one legal move after which they
   * play out. It is added to the line (with no place in the text), so the game goes on.
   */
  private bridge(
    parsed: Parsed,
    num: number | null,
    side: 'w' | 'b' | null,
    sign: string,
    s: string,
    at: number,
    lastEnd: number,
    ahead: string,
    unit: number,
    tryFrom: (cands: string[]) => boolean,
  ): boolean {
    const lf = this.lastFen;
    const prev = this.links[this.lastLink];
    if (!lf || !prev || prev.fenAfter !== lf) return false;
    // the move must be the one two half-moves on from the last one read
    if (num !== null ? num !== fenMoveNumber(lf) + 1 || side !== fenSide(lf) : false) return false;
    // ... and come soon after it, with nothing like prose between
    const from = lastEnd >= 0 ? lastEnd : -1;
    if (from < 0) return false;
    const gap = s.slice(from, at);
    if (gap.length > (num !== null ? 40 : 24) || /[A-Za-z]{4,}/.test(gap) || /[()]/.test(gap)) return false;
    // something must be there that could have been a move (not just a gap in the moves)
    if (gap.replace(/[\s.,;:!?+#=\d]/g, '').length < 2) return false;
    const after = nextPositions(lf);
    if (!after) return false;
    // what the smudge still shows of its square ("el" is e1)
    const shown = new Set([...gap.matchAll(/([a-h]) ?([1-8lISs])/g)].map((g) => g[1] + (RANK_FIX[g[2]] ?? g[2])));
    // (with no square left to go by, too many moves could have been it)
    if (!shown.size) return false;
    const opts: { mv: Move; f1: string; r: NonNullable<ReturnType<Linker['resolve']>> }[] = [];
    for (const { mv, f1 } of after) {
      if (!shown.has(mv.to)) continue;
      const r = this.resolve(f1, parsed, false, ahead);
      if (!r || (sign && !r.m.san.endsWith(sign) && !(sign === '+' && r.m.san.endsWith('#')))) continue;
      opts.push({ mv, f1, r });
    }
    // too many ways for the moves after it to be checked cheaply: leave it
    if (!opts.length || opts.length > 6) return false;
    const found: { mv: Move; f1: string; n: number }[] = [];
    for (const { mv, f1, r } of opts) {
      // how many of the moves after it play out from there
      const f = this.fork(r.fen);
      f.text(ahead, -1, true);
      const reach = new Set([r.fen]);
      let n = 0;
      for (const l of f.links)
        if (reach.has(l.fenBefore)) {
          n++;
          reach.add(l.fenAfter);
        }
      found.push({ mv, f1, n });
    }
    if (!found.length) return false;
    found.sort((a, b) => b.n - a.n);
    const [best, next] = found;
    if (!(best.n >= 2 || (found.length === 1 && best.n >= 1)) || (next && next.n >= best.n)) return false;
    const id = this.links.length;
    this.links.push({
      id,
      unit,
      text: '',
      san: best.mv.san,
      uci: best.mv.from + best.mv.to + (best.mv.promotion ?? ''),
      fenBefore: lf,
      fenAfter: best.f1,
      prev: prev.id,
      anchor: prev.anchor,
      ...(prev.main !== undefined ? { main: prev.main } : {}),
    });
    this.fenToLink.set(best.f1, id);
    this.remember(best.f1, !!prev.main);
    if (tryFrom([best.f1])) return true;
    this.links.pop();
    return false;
  }

  private fenFromText(t: string): string | null {
    const parts = t.trim().split(/\s+/);
    const fen = [parts[0], parts[1] ?? 'w', parts[2] ?? '-', parts[3] ?? '-', parts[4] ?? '0', parts[5] ?? '1'].join(' ');
    try {
      new Chess(fen);
      return fen;
    } catch {
      return null;
    }
  }
}

/** A move as written, readable whatever the book's chess font ("15.¤xb5" → "15.♘xb5"). */
export function writtenLabel(written: string) {
  return normalizeText(written, true).s.replace(/\s+/g, ' ').trim();
}

/**
 * A move as written in the book ("15.♘xb5!", "¤d7", "15...axb5"): its move number and side
 * when written, and a way to play it from a position. Used for moves the book's lines
 * couldn't be followed to, played from wherever the board is.
 */
export function readWritten(written: string) {
  const { s } = normalizeText(written, true);
  const m = new RegExp(TOKEN_RE).exec(s);
  if (!m || !m[6]) return null;
  const num = m[4] ? Number(m[4]) : 0;
  const side: 'w' | 'b' | null = num ? (m[5] && m[5] !== '.' ? 'b' : 'w') : null;
  const p = parseMove(m[6]);
  const sign = m[0].endsWith('#') ? '#' : m[0].endsWith('+') ? '+' : '';
  const play = (fen: string): { san: string; uci: string; fen: string } | null => {
    const attempt = (san: string, lan: RegExpMatchArray | null) => {
      try {
        const c = new Chess(fen);
        const mv = lan ? c.move({ from: lan[1], to: lan[2], promotion: lan[3]?.toLowerCase() || undefined }) : c.move(san, { strict: false });
        return { piece: mv.piece.toUpperCase(), san: mv.san, uci: mv.from + mv.to + (mv.promotion ?? ''), fen: c.fen() };
      } catch {
        return null;
      }
    };
    let found: NonNullable<ReturnType<typeof attempt>>[] = [];
    if (p.slot === '') {
      const r = attempt(p.rest, p.lan);
      if (r) found = [r];
    } else if (p.lan) {
      const r = attempt('', p.lan);
      if (r && r.piece !== 'P' && allowed(p.slot, true).includes(r.piece as Piece)) found = [r];
    } else
      for (const piece of p.slot === '?' ? PIECES : allowed(p.slot, true)) {
        const r = attempt(piece + p.rest, null);
        if (r) found.push(r);
      }
    // a check or mate sign settles it between pieces that could both move there
    if (found.length > 1 && sign) found = found.filter((r) => r.san.endsWith(sign) || (sign === '+' && r.san.endsWith('#')));
    if (found.length > 1) {
      // the piece the symbol most likely means
      const prior = PRIOR[p.slot] ?? {};
      found.sort((a, b) => (prior[b.piece as Piece] ?? 0) - (prior[a.piece as Piece] ?? 0));
      if ((prior[found[0].piece as Piece] ?? 0) === (prior[found[1].piece as Piece] ?? 0)) return null;
    }
    return found[0] ? { san: found[0].san, uci: found[0].uci, fen: found[0].fen } : null;
  };
  return { num, side, play };
}

/**
 * Build lookups to walk the book's lines forwards. The first child is the main line: the
 * move printed in bold when the book marks its main line that way, else the first one written.
 * A move written more than once (a variation mentions the main move) is kept once, as the
 * main line if any of its mentions is.
 */
/** The move number written before a move ("25…♘a5" → 25, Black), if it has one. */
function writtenNumber(text: string): { num: number; side: 'w' | 'b' } | null {
  const { s } = normalizeText(text, true);
  const m = new RegExp(TOKEN_RE).exec(s);
  if (!m || !m[4]) return null;
  return { num: Number(m[4]), side: m[5] && m[5] !== '.' ? 'b' : 'w' };
}

const shiftNumber = (fen: string, d: number) => {
  const p = fen.split(' ');
  p[5] = String(Math.max(1, Number(p[5] || 1) + d));
  return p.join(' ');
};

/**
 * Lines whose move numbers the text didn't give where they start: a diagram followed by
 * "…♘a5" (no number) starts at move 1 until a numbered move ("26.♘c3") shows where the
 * game is. Each line (the moves joined from one start) takes the numbers its written
 * moves agree on; returns renumbered copies of the links (the others as they are) and
 * the positions learned for the diagrams the lines start from.
 */
export function renumberLines(links: MoveLink[]): { links: MoveLink[]; diagramFens: Map<string, string> } {
  const rootOf = new Int32Array(links.length);
  const votes = new Map<number, Map<number, number>>();
  for (const l of links) {
    const r = l.prev >= 0 && l.prev < l.id ? rootOf[l.prev] : l.id;
    rootOf[l.id] = r;
    if (!l.text) continue;
    const w = writtenNumber(l.text);
    if (!w || w.side !== fenSide(l.fenBefore)) continue;
    const d = w.num - fenMoveNumber(l.fenBefore);
    const v = votes.get(r) ?? new Map<number, number>();
    v.set(d, (v.get(d) ?? 0) + 1);
    votes.set(r, v);
  }
  const shift = new Map<number, number>();
  for (const [r, v] of votes) {
    let best = 0;
    let n = 0;
    let all = 0;
    for (const [d, c] of v) {
      all += c;
      if (c > n) [best, n] = [d, c];
    }
    if (best !== 0 && n * 2 > all) shift.set(r, best);
  }
  const diagramFens = new Map<string, string>();
  if (!shift.size) return { links, diagramFens };
  const out = links.map((l) => {
    const d = shift.get(rootOf[l.id]);
    if (!d) return l;
    const c = { ...l, fenBefore: shiftNumber(l.fenBefore, d), fenAfter: shiftNumber(l.fenAfter, d) };
    if (l.prev < 0 && l.anchor && !diagramFens.has(l.anchor)) diagramFens.set(l.anchor, c.fenBefore);
    return c;
  });
  return { links: out, diagramFens };
}

export function buildChildren(links: MoveLink[]) {
  const byPrev = new Map<number, number[]>();
  /** moves that start a line (from a diagram, or a position the text sets up), in reading order */
  const roots = new Map<string, number[]>();
  // the same move written again (in the notes, say) is the same move: its moves follow on
  // from the first copy, and the first copy's from it
  const canon: number[] = [];
  const firstOf = new Map<string, number>();
  for (const l of links) {
    const at = l.prev >= 0 ? `p${canon[l.prev]}` : `r${l.fenBefore}|${l.anchor ?? 'u' + l.unit}`;
    const key = `${at}|${l.san}`;
    let first = firstOf.get(key);
    // (a copy pages later is in another passage: the moves after it are its own)
    if (first !== undefined && Math.abs(l.unit - links[first].unit) > NEAR_UNITS) first = undefined;
    canon[l.id] = first ?? l.id;
    if (first === undefined) firstOf.set(key, l.id);
    else if (l.main && !links[first].main) links[first].main = true;
    if (l.prev >= 0) {
      const p = canon[l.prev];
      const a = byPrev.get(p) ?? [];
      if (first === undefined) a.push(l.id);
      byPrev.set(p, a);
    } else {
      const a = roots.get(l.fenBefore) ?? [];
      a.push(l.id);
      roots.set(l.fenBefore, a);
    }
  }
  byPrev.forEach(mainFirst(links));
  // every copy of a move has the same moves after it
  for (const l of links) if (canon[l.id] !== l.id && byPrev.has(canon[l.id])) byPrev.set(l.id, byPrev.get(canon[l.id])!);
  return { byPrev, roots };
}

const mainFirst = (links: MoveLink[]) => (a: number[]) => a.sort((x, y) => Number(!!links[y].main) - Number(!!links[x].main) || x - y);

/** Whether two moves are written in the same passage of the book (and so may be alternatives). */
function samePassage(a: MoveLink, b: MoveLink) {
  if (a.anchor || b.anchor) return a.anchor === b.anchor && Math.abs(a.unit - b.unit) <= NEAR_UNITS;
  return Math.abs(a.unit - b.unit) <= 1;
}

/** The book's other moves from the position before this one (the alternatives to it), main line first. */
export function siblingsOf(links: MoveLink[], children: Children, linkId: number): number[] {
  const l = links[linkId];
  if (l.prev >= 0) return children.byPrev.get(l.prev) ?? [linkId];
  // a line's first move: alternatives are the other first moves from here in the same passage
  const out: number[] = [];
  for (const id of children.roots.get(l.fenBefore) ?? []) {
    const o = links[id];
    if (id !== linkId && (!samePassage(l, o) || o.san === l.san)) continue;
    const same = out.findIndex((x) => links[x].san === o.san);
    if (same < 0) out.push(id);
    else if (id === linkId) out[same] = id;
  }
  if (!out.includes(linkId)) out.push(linkId);
  return mainFirst(links)(out);
}

export type Children = ReturnType<typeof buildChildren>;

/** Full line through a link: moves back to its anchor, then the main continuation. */
export function lineThrough(links: MoveLink[], children: Children, linkId: number) {
  const back: MoveLink[] = [];
  let cur = linkId;
  const seen = new Set<number>();
  while (cur >= 0 && !seen.has(cur) && back.length < 400) {
    seen.add(cur);
    back.unshift(links[cur]);
    cur = links[cur].prev;
  }
  const fwd: MoveLink[] = [];
  let tail = linkId;
  while (fwd.length < 400) {
    const next = children.byPrev.get(tail)?.[0];
    if (next === undefined || seen.has(next)) break;
    seen.add(next);
    fwd.push(links[next]);
    tail = next;
  }
  return { start: back[0].fenBefore, moves: [...back, ...fwd], index: back.length };
}

/**
 * The line the book plays from a position: from a diagram, the moves written after that
 * diagram (never a game elsewhere in the book that happens to reach the same position).
 */
export function lineFrom(links: MoveLink[], children: Children, fen: string, from?: { diagramId?: string; unit: number }) {
  let first: number | undefined;
  if (from) {
    // moves the text plays from this diagram; else the first ones played from its position
    // on its page or soon after
    // (the same position and side to move: the diagram's move number may be a guess)
    const pos = (f: string) => f.split(' ').slice(0, 2).join(' ');
    const want = pos(fen);
    const cands = links.filter((l) => pos(l.fenBefore) === want);
    first =
      cands.find((l) => from.diagramId && l.anchor === from.diagramId && l.prev < 0)?.id ??
      cands.find((l) => from.diagramId && l.anchor === from.diagramId)?.id ??
      cands.find((l) => l.unit >= from.unit && l.unit - from.unit <= 1)?.id;
  } else first = children.roots.get(fen)?.[0] ?? findByFenBefore(links, fen);
  if (first === undefined) return [];
  const moves = lineThrough(links, children, first).moves;
  const i = moves.findIndex((m) => m.id === first);
  return i >= 0 ? moves.slice(i) : [];
}

function findByFenBefore(links: MoveLink[], fen: string) {
  return links.find((l) => l.fenBefore === fen)?.id;
}
