// Read aloud: turns a page's text into sentences, and chess notation into
// words a voice can say ("Nxf3+" → "Knight takes f3, check").

import type { TextChunk } from '../types';

const PIECE: Record<string, string> = {
  K: 'King', Q: 'Queen', R: 'Rook', B: 'Bishop', N: 'Knight', S: 'Knight',
  '♔': 'King', '♕': 'Queen', '♖': 'Rook', '♗': 'Bishop', '♘': 'Knight',
  '♚': 'King', '♛': 'Queen', '♜': 'Rook', '♝': 'Bishop', '♞': 'Knight',
};

const NOTE: Record<string, string> = {
  '!!': 'brilliant move', '!?': 'interesting move', '?!': 'dubious move', '??': 'blunder', '!': 'good move', '?': 'mistake',
};

const CHECK = (s: string) => (!s ? '' : s.includes('#') || s === '++' || s.includes('‡') ? ', checkmate' : ', check');

// a move: optional piece, optional from-file/rank, capture, square, promotion, check, annotation
const MOVE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])` +
    String.raw`([KQRBNS♔♕♖♗♘♚♛♜♝♞])?([a-h])?([1-8])?([x×:])?([a-h][1-8])(?:=?([QRBN♕♖♗♘♛♜♝♞]))?` +
    String.raw`(\+\+|[+#†‡])?(!!|!\?|\?!|\?\?|!|\?)?` +
    String.raw`(?![\p{L}\p{N}])`,
  'gu',
);
const CASTLE = /(?<![\p{L}\p{N}-])([O0]-[O0](?:-[O0])?)(\+\+|[+#†‡])?(!!|!\?|\?!|\?\?|!|\?)?(?![\p{L}\p{N}-])/gu;

/** Chess notation in a sentence, spelled out for a voice. */
export function speakable(text: string): string {
  let s = text;
  // results and evaluations
  s = s
    .replace(/(?<![\d/])(?:1\/2|½)\s*-\s*(?:1\/2|½)(?![\d/])/g, 'draw')
    .replace(/(?<![\d.])1-0(?![\d.])/g, 'White wins')
    .replace(/(?<![\d.])0-1(?![\d.])/g, 'Black wins')
    .replace(/\+-(?!\d)|\+−/g, ', White is winning,')
    .replace(/(?<![\d\w])-\+|−\+/g, ', Black is winning,')
    .replace(/±|\+\/=|⩲/g, ', White is better,')
    .replace(/∓|=\/\+|⩱/g, ', Black is better,')
    .replace(/∞/g, ', unclear,');
  // "12...Nf6" (Black's move) and "12.Nf6"
  s = s.replace(/(?<![\d.])(\d{1,3})\s*(?:\.\s*\.\s*\.|…)\s*/g, '$1, Black: ');
  s = s.replace(/(?<![\d.])(\d{1,3})\.(?=\s*(?:[KQRBNS♔-♟]|[a-h][1-8x×]|[O0]-[O0]))\s*/gu, '$1. ');
  s = s.replace(CASTLE, (_m, c: string, chk = '', note = '') =>
    `castles ${c.length > 3 ? 'queenside' : 'kingside'}${CHECK(chk)}${note ? `, ${NOTE[note]}` : ''}\u0001`,
  );
  s = s.replace(MOVE, (m, piece = '', file = '', rank = '', cap = '', to: string, promo = '', chk = '', note = '') => {
    const words: string[] = [];
    if (piece) words.push(PIECE[piece]);
    if (file) words.push(file);
    if (rank) words.push(rank);
    if (cap) words.push('takes');
    words.push(to);
    if (promo) words.push('promotes to', PIECE[promo] ?? promo);
    // a bare square with a "?" in prose is a question, not a mistake
    const moveLike = !!(piece || cap || promo || chk);
    if (!moveLike && note === '?') return `${to}?`;
    if (!moveLike && note === '!') return `${to}!`;
    if (!moveLike && !note && !file && !rank) return `${m}\u0001`;
    return words.join(' ') + CHECK(chk) + (note ? `, ${NOTE[note]}` : '') + '\u0001';
  });
  // a short pause between moves in a line of play
  s = s.replace(/\u0001(?=\s+(?:\d|(?:King|Queen|Rook|Bishop|Knight) |[a-h](?: takes)? ?[a-h]?[1-8]|castles))/g, ',').replace(/\u0001/g, '');
  return s.replace(/,\s*([.!?;:])/g, '$1').replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ').trim();
}

const ABBREV = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|St|vs|cf|etc|e\.g|i\.e|No|Ch|Fig|Diag|Ex|p|pp|ed|vol)\.$/i;

/** Splits text into sentences short enough for any voice to say in one go. */
export function sentences(text: string, max = 220): string[] {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return [];
  const parts: string[] = [];
  let cur = '';
  // split after . ! ? … when the next thing starts a new sentence
  for (const piece of flat.split(/(?<=[.!?…]["”’)]?)\s+(?=["“‘(]?[\p{Lu}\d])/u)) {
    cur = cur ? `${cur} ${piece}` : piece;
    // "12." (a move number) or "Mr." doesn't end a sentence
    // nor does a move marked good or bad ("13.Rxd7! Rxd7")
    if (/(?:^|\s)\d{1,3}\.$/.test(cur) || ABBREV.test(cur) || /(?:[a-h][1-8]|[O0]-[O0])[+#]?(?:!!|!\?|\?!|\?\?|!|\?)$/.test(cur)) continue;
    parts.push(cur);
    cur = '';
  }
  if (cur) parts.push(cur);
  // long ones are cut at ; , or spaces
  const out: string[] = [];
  for (let p of parts) {
    while (p.length > max) {
      const head = p.slice(0, max);
      let at = Math.max(head.lastIndexOf('; '), head.lastIndexOf(', '));
      if (at < max * 0.4) at = head.lastIndexOf(' ');
      if (at < max * 0.3) at = max;
      out.push(p.slice(0, at + 1).trim());
      p = p.slice(at + 1).trim();
    }
    if (p) out.push(p);
  }
  return out;
}

/** A PDF page's text as one string, from where the reader is on it (0 = top). */
export function pdfPageText(chunks: TextChunk[], from = 0): string {
  let out = '';
  let prev: TextChunk | null = null;
  for (const c of chunks) {
    if (c.y + c.h < from) continue;
    if (prev && !prev.eol && out && !/\s$/.test(out) && !/^\s/.test(c.s)) {
      const gap = c.x - (prev.x + prev.w);
      const newLine = Math.abs(c.y - prev.y) > prev.h * 0.6;
      if (newLine || gap > 0.004) out += newLine ? '\n' : ' ';
    }
    out += c.s;
    if (c.eol) out += '\n';
    prev = c;
  }
  return cleanText(out);
}

const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figcaption,dt,dd,td,th,caption';

/** An EPUB chapter's text, block by block; with `from`, starting at that block. */
export function htmlBlocks(root: Element): Element[] {
  const all = Array.from(root.querySelectorAll(BLOCKS));
  return all.filter((b) => !b.querySelector(BLOCKS));
}

export function blocksText(blocks: Element[]): string {
  return cleanText(blocks.map((b) => b.textContent ?? '').join('\n'));
}

function cleanText(s: string): string {
  return s
    .replace(/(\p{L})[-\u00AD]\s*\n\s*(\p{Ll})/gu, '$1$2') // words broken across lines
    .replace(/\u00AD/g, '')
    // pictures drawn with a font (a diagram's squares and pieces) say nothing
    .replace(/[\uE000-\uF8FF\u2500-\u259F]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
