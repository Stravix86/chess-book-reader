// Read aloud: a page's text with where each letter sits on the page, cut into
// sentences, and chess notation turned into words a voice can say
// ("Nxf3+" → "Knight takes f3, check"), keeping track of which spoken words
// came from which printed ones (for the highlight and for resuming).

import type { TextChunk } from '../types';
import { looksOcr, normalizeText } from './notation';

/** A page's (or chapter's) text. For each letter: `a` = the chunk (PDF) or
 *  text node (EPUB) it came from, `b` = the letter in it (-1: a space we added). */
export interface Unit {
  text: string;
  a: Int32Array;
  b: Int32Array;
}

type Ch = { c: string; a: number; b: number };

const DROP = /[-─-▟­]/;
const WS = /\s/;

function finish(chars: Ch[]): Unit {
  // pictures drawn with a font (a diagram's squares and pieces) and soft hyphens say nothing
  const xs = chars.filter((x) => !DROP.test(x.c));
  // words broken across lines: "posi-\ntion"
  const joined: Ch[] = [];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    if (x.c === '-' && joined.length && /\p{L}/u.test(joined[joined.length - 1].c)) {
      let j = i + 1;
      let nl = false;
      while (j < xs.length && WS.test(xs[j].c)) {
        if (xs[j].c === '\n') nl = true;
        j++;
      }
      if (nl && j < xs.length && /\p{Ll}/u.test(xs[j].c)) {
        i = j - 1;
        continue;
      }
    }
    joined.push(x);
  }
  // one space between words
  const out: Ch[] = [];
  for (const x of joined) {
    if (WS.test(x.c)) {
      if (!out.length || out[out.length - 1].c === ' ') continue;
      out.push({ c: ' ', a: x.a, b: -1 });
    } else out.push(x);
  }
  while (out.length && out[out.length - 1].c === ' ') out.pop();
  const a = new Int32Array(out.length);
  const b = new Int32Array(out.length);
  out.forEach((x, i) => {
    a[i] = x.a;
    b[i] = x.b;
  });
  return readable({ text: out.map((x) => x.c).join(''), a, b });
}

/** Moves as the reader's move finder reads them: figurine fonts become figurines, and
 *  in scanned books the scan's misreadings are repaired ("W'xg7t" → "♕xg7+"), keeping
 *  where each letter came from. */
function readable(u: Unit): Unit {
  const { s, at } = normalizeText(u.text, looksOcr(u.text));
  if (s === u.text) return u;
  // only the moves (and move numbers) take the repaired form; words stay as printed
  const spans: [number, number][] = [];
  for (const re of [CASTLE, MOVE, NUM_BLACK, NUM_WHITE]) {
    re.lastIndex = 0;
    for (let m = re.exec(s); m; m = re.exec(s)) {
      if (!m[0]) {
        re.lastIndex++;
        continue;
      }
      const st = m.index;
      const en = st + m[0].length;
      if (!spans.some(([x, y]) => st < y && en > x)) spans.push([st, en]);
    }
  }
  spans.sort((x, y) => x[0] - y[0]);
  let text = '';
  const a: number[] = [];
  const b: number[] = [];
  const raw = (from: number, to: number) => {
    for (let j = from; j < to; j++) {
      text += u.text[j];
      a.push(u.a[j]);
      b.push(u.b[j]);
    }
  };
  let r = 0;
  for (const [st, en] of spans) {
    raw(r, at[st]);
    for (let i = st; i < en; i++) {
      const j = Math.min(at[i], u.text.length - 1);
      text += s[i];
      a.push(u.a[j]);
      b.push(u.b[j]);
    }
    r = at[en];
  }
  raw(r, u.text.length);
  return { text, a: Int32Array.from(a), b: Int32Array.from(b) };
}

/** A PDF page's text, from pdf.js's chunks. */
export function pdfUnit(chunks: TextChunk[]): Unit {
  const chars: Ch[] = [];
  let prev: TextChunk | null = null;
  chunks.forEach((c, i) => {
    const last = chars[chars.length - 1]?.c;
    if (prev && !prev.eol && last && !WS.test(last) && !WS.test(c.s[0] ?? '')) {
      const gap = c.x - (prev.x + prev.w);
      const newLine = Math.abs(c.y - prev.y) > prev.h * 0.6;
      if (newLine || gap > 0.004) chars.push({ c: newLine ? '\n' : ' ', a: i, b: -1 });
    }
    for (let k = 0; k < c.s.length; k++) chars.push({ c: c.s[k], a: i, b: k });
    if (c.eol) chars.push({ c: '\n', a: i, b: -1 });
    prev = c;
  });
  return finish(chars);
}

const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figcaption,dt,dd,td,th,caption';

/** The innermost blocks of a chapter (paragraphs, headings…), in order. */
export function htmlBlocks(root: Element): Element[] {
  const all = Array.from(root.querySelectorAll(BLOCKS)).filter((b) => !b.querySelector(BLOCKS));
  return all.length ? all : [root];
}

/** An EPUB chapter's text, from the page as shown; `nodes` are its text nodes. */
export function domUnit(root: Element): { unit: Unit; nodes: Text[] } {
  const nodes: Text[] = [];
  const chars: Ch[] = [];
  for (const block of htmlBlocks(root)) {
    const walk = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
      // the reader's own buttons on diagrams aren't part of the book
      acceptNode: (n) => (n.parentElement?.closest('.dg-wrap') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
      const i = nodes.push(n) - 1;
      const s = n.data;
      for (let k = 0; k < s.length; k++) chars.push({ c: s[k], a: i, b: k });
    }
    chars.push({ c: '\n', a: Math.max(0, nodes.length - 1), b: -1 });
  }
  return { unit: finish(chars), nodes };
}

/** The letter of `u` that came from letter `b` of chunk/node `a` (or the next one). */
export function unitIndex(u: Unit, a: number, b: number): number {
  for (let i = 0; i < u.a.length; i++) if (u.a[i] > a || (u.a[i] === a && u.b[i] >= b)) return i;
  return Math.max(0, u.text.length - 1);
}

/** Back to the start of the word at `i`. */
export function wordStart(text: string, i: number): number {
  let s = Math.max(0, Math.min(i, text.length - 1));
  if (text[s] === ' ') s++;
  while (s > 0 && text[s - 1] !== ' ') s--;
  return s;
}

// ------------------------------------------------------------------ sentences

const ABBREV = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|St|vs|cf|etc|e\.g|i\.e|No|Ch|Fig|Diag|Ex|p|pp|ed|vol)\.$/i;

/** Sentences as [start, end) in `text`, each short enough for any voice to say in one go. */
export function sentenceRanges(text: string, max = 220): [number, number][] {
  const parts: [number, number][] = [];
  let start = 0;
  const ends = /[.!?…]["”’)]?(?=\s+["“‘(]?[\p{Lu}\d])/gu;
  for (let m = ends.exec(text); m; m = ends.exec(text)) {
    const end = m.index + m[0].length;
    const cur = text.slice(start, end);
    // "12." (a move number), "Mr." and a move marked good or bad ("13.Rxd7! Rxd7") don't end a sentence
    if (/(?:^|\s)\d{1,3}\.$/.test(cur) || ABBREV.test(cur) || /(?:[a-h][1-8]|[O0]-[O0])[+#]?(?:!!|!\?|\?!|\?\?|!|\?)$/.test(cur)) continue;
    parts.push([start, end]);
    start = end;
  }
  if (start < text.length) parts.push([start, text.length]);
  const out: [number, number][] = [];
  for (let [s, e] of parts) {
    while (s < e && text[s] === ' ') s++;
    while (e > s && text[e - 1] === ' ') e--;
    while (e - s > max) {
      const head = text.slice(s, s + max);
      let cut = Math.max(head.lastIndexOf('; '), head.lastIndexOf(', '));
      let end = cut + 1;
      if (cut < max * 0.4) {
        cut = head.lastIndexOf(' ');
        end = cut;
      }
      if (cut < max * 0.3) end = cut = max;
      out.push([s, s + end]);
      s += cut + 1;
      while (s < e && text[s] === ' ') s++;
    }
    if (e > s) out.push([s, e]);
  }
  return out;
}

// ------------------------------------------------------------------ chess as words

const PIECE: Record<string, string> = {
  K: 'King', Q: 'Queen', R: 'Rook', B: 'Bishop', N: 'Knight', S: 'Knight',
  '♔': 'King', '♕': 'Queen', '♖': 'Rook', '♗': 'Bishop', '♘': 'Knight',
  '♚': 'King', '♛': 'Queen', '♜': 'Rook', '♝': 'Bishop', '♞': 'Knight',
  P: 'pawn', '¿': 'piece',
};
const NOTE: Record<string, string> = {
  '!!': 'brilliant move', '!?': 'interesting move', '?!': 'dubious move', '??': 'blunder', '!': 'good move', '?': 'mistake',
};
const CHECK = (s: string) => (!s ? '' : s.includes('#') || s === '++' || s.includes('‡') ? ', checkmate' : ', check');
const NUM_BLACK = /(?<![\d.])(\d{1,3})\s*(?:\.\s*\.\s*\.|…)\s*/g;
const NUM_WHITE = /(?<![\d.])(\d{1,3})\.(?=\s*(?:[KQRBNSP♔-♟¿]|[a-h][1-8x×]|[O0]-[O0]))\s*/gu;

const MOVE = new RegExp(
  // (a figurine may follow a stray digit the scan made of a dot: "31.♘f3 1♖hd8")
  String.raw`(?:(?<![\p{L}\p{N}])\d?(?=[♔-♞])|(?<![\p{L}\p{N}]))` +
    String.raw`([KQRBNSP♔♕♖♗♘♚♛♜♝♞¿])?⁇?([a-h])?([1-8])?(\s?[x×]\s?|[x×:X])?([a-h][1-8])(?:=?([QRBN♕♖♗♘♛♜♝♞]))?` +
    // a check sign, not the start of an evaluation ("+-", "+/="); scans read + as t
    String.raw`(\+\+|[+#†‡](?![-−/=])|t(?!\p{L}))?(!!|!\?|\?!|\?\?|!|\?)?` +
    String.raw`(?![\p{L}\p{N}])`,
  'gu',
);
const CASTLE = /(?<![\p{L}\p{N}-])([O0]-[O0](?:-[O0])?)(\+\+|[+#†‡])?(!!|!\?|\?!|\?\?|!|\?)?(?![\p{L}\p{N}-])/gu;
// another move follows: a short pause between the moves of a line
const MORE = /^\s+(?:\d|[KQRBNS♔-♟]|[a-h]x?[a-h]?[1-8]|[O0]-[O0])/u;

// Old books' descriptive notation: "P-K4", "Kt-KB3", "P x P", "Q x Kt ch", "R(Q)-Q1"
const D_PIECE: Record<string, string> = { K: 'King', Q: 'Queen', R: 'Rook', B: 'Bishop', Kt: 'Knight', N: 'Knight', P: 'pawn' };
const D_P = String.raw`(?:Kt|[KQRBNP])`;
const D_SQ = String.raw`(?:[KQ]?(?:Kt|[RBN])\s?[1-8]|[KQ]\s?[1-8])`;
const DESC = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(${D_P})(?:\s?\((${D_P}|[KQ](?:Kt|[RBN])?|[1-8])\))?` +
    String.raw`(?:\s?-\s?(${D_SQ})|\s?[x×]\s?(${D_P})(?:\s?\((${D_P}|[KQ](?:Kt|[RBN])?)\))?(?:\s?(?:at\s)?(${D_SQ}))?)` +
    String.raw`(?:\s?\(?(ch|dis\.?\s?ch|mate|dbl\.?\s?ch)\)?\.?)?(?![\p{L}\p{N}])`,
  'gu',
);
const D_WING: Record<string, string> = { K: "King's", Q: "Queen's" };
function descSquare(sq: string) {
  const m = /^([KQ])?(Kt|[RBN])?\s?([1-8])$/.exec(sq.trim());
  if (!m) return sq;
  if (m[1] && m[2]) return `${D_WING[m[1]]} ${D_PIECE[m[2]]} ${m[3]}`;
  return `${D_PIECE[m[1] ?? m[2]]} ${m[3]}`;
}
/** "R(Q)" is the queen's rook, "Kt(B3)" the knight on B3, "R(1)" the rook on the first rank. */
function descPiece(piece: string, q?: string) {
  if (!q) return D_PIECE[piece];
  if (/^[1-8]$/.test(q)) return `${D_PIECE[piece]} on ${q}`;
  if (/^[KQ]$/.test(q)) return `${D_WING[q]} ${D_PIECE[piece]}`;
  return `${D_PIECE[piece]} on ${descSquare(q)}`;
}

type Rule = [RegExp, (m: RegExpExecArray, after: string) => string];
const pause = (after: string) => (MORE.test(after) ? ',' : '');
const RULES: Rule[] = [
  [/(?<![\d/])(?:1\/2|½)\s*-\s*(?:1\/2|½)(?![\d/])/g, () => 'draw'],
  [/(?<![\d.])1-0(?![\d.])/g, () => 'White wins'],
  [/(?<![\d.])0-1(?![\d.])/g, () => 'Black wins'],
  [/\+-(?!\d)|\+−/g, () => ', White is winning,'],
  [/(?<![\d\w])-\+|−\+/g, () => ', Black is winning,'],
  [/±|\+\/=|⩲/g, () => ', White is better,'],
  [/∓|=\/\+|⩱/g, () => ', Black is better,'],
  [/∞/g, () => ', unclear,'],
  [CASTLE, (m, after) => `castles ${m[1].length > 3 ? 'queenside' : 'kingside'}${CHECK(m[2] ?? '')}${m[3] ? `, ${NOTE[m[3]]}` : ''}${pause(after)}`],
  // "12...Nf6" (Black's move) and "12.Nf6"
  [
    DESC,
    (m, after) => {
      const [, piece, qual, to, took, , at, chk] = m;
      let s = descPiece(piece, qual);
      s += to ? ` to ${descSquare(to)}` : ` takes ${D_PIECE[took!].toLowerCase()}${at ? ` on ${descSquare(at)}` : ''}`;
      if (chk) s += /mate/.test(chk) ? ', mate' : /dis/.test(chk) ? ', discovered check' : ', check';
      return s + pause(after);
    },
  ],
  [NUM_BLACK, (m) => `${m[1]}, Black: `],
  [NUM_WHITE, (m) => `${m[1]}. `],
  [
    MOVE,
    (m, after) => {
      const [, piece = '', file = '', rank = '', cap = '', to, promo = '', chk = '', note = ''] = m;
      const moveLike = !!(piece || cap || promo || chk);
      // a bare square with a "?" in prose is a question, not a mistake
      if (!moveLike && (note === '?' || note === '!')) return `${to}${note}`;
      const words: string[] = [];
      if (piece) words.push(PIECE[piece]);
      if (file) words.push(file);
      if (rank) words.push(rank);
      if (cap) words.push('takes');
      words.push(to);
      if (promo) words.push('promotes to', PIECE[promo] ?? promo);
      return words.join(' ') + CHECK(chk) + (note ? `, ${NOTE[note]}` : '') + pause(after);
    },
  ],
];

/** What the voice says for a piece of text, and which printed letters each part came from. */
export interface Spoken {
  text: string;
  /** spoken [s0, s1) came from printed [o0, o1); `whole`: said as one (a move) */
  segs: { s0: number; s1: number; o0: number; o1: number; whole: boolean }[];
}

export function speakableMap(orig: string): Spoken {
  const taken: { start: number; end: number; rep: string }[] = [];
  for (const [re, rep] of RULES) {
    re.lastIndex = 0;
    for (let m = re.exec(orig); m; m = re.exec(orig)) {
      if (!m[0]) {
        re.lastIndex++;
        continue;
      }
      const start = m.index;
      const end = start + m[0].length;
      if (taken.some((t) => start < t.end && end > t.start)) continue;
      taken.push({ start, end, rep: rep(m, orig.slice(end)) });
    }
  }
  taken.sort((x, y) => x.start - y.start);
  const segs: Spoken['segs'] = [];
  let text = '';
  let o = 0;
  const add = (piece: string, o0: number, o1: number, whole: boolean) => {
    if (!piece && o0 === o1) return;
    segs.push({ s0: text.length, s1: text.length + piece.length, o0, o1, whole });
    text += piece;
  };
  for (const t of taken) {
    add(orig.slice(o, t.start), o, t.start, false);
    // keep a space between a replaced move and the next word
    const rep = !/\s$/.test(t.rep) && /^[\p{L}\p{N}]/u.test(orig.slice(t.end)) ? `${t.rep} ` : t.rep;
    add(rep, t.start, t.end, true);
    o = t.end;
  }
  add(orig.slice(o), o, orig.length, false);
  return { text, segs };
}

/** For a spoken letter: the printed word it belongs to, as [start, end) in the original. */
export function spokenToOrig(sp: Spoken, orig: string, c: number): [number, number] {
  const seg = sp.segs.find((g) => c >= g.s0 && c < g.s1) ?? sp.segs[sp.segs.length - 1];
  if (!seg) return [0, 0];
  if (seg.whole) return [seg.o0, seg.o1];
  let s = Math.min(seg.o0 + (c - seg.s0), orig.length);
  while (s < orig.length && orig[s] === ' ') s++;
  let e = s;
  while (s > 0 && orig[s - 1] !== ' ') s--;
  while (e < orig.length && orig[e] !== ' ') e++;
  return [s, e];
}

/** For a printed letter: where the voice says it. */
export function origToSpoken(sp: Spoken, o: number): number {
  const seg = sp.segs.find((g) => o >= g.o0 && o < g.o1);
  if (!seg) return 0;
  return seg.whole ? seg.s0 : seg.s0 + (o - seg.o0);
}

/** The spoken text in plain form (for a quick check, and tests). */
export function speakable(text: string): string {
  return speakableMap(text).text.replace(/\s{2,}/g, ' ').trim();
}
