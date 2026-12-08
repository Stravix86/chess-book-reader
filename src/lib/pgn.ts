import type { BoardLine, BoardMove } from '../types';
import { START_FEN, fenMoveNumber, fenSide } from './chess';

export interface PgnInfo {
  /** e.g. "Chess Structures, p. 27" */
  event?: string;
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** "12." before White's move; "12..." before Black's when it opens a line. */
function num(before: string, first: boolean) {
  const n = fenMoveNumber(before);
  return fenSide(before) === 'w' ? `${n}. ` : first ? `${n}... ` : '';
}

function moveText(start: string, moves: BoardMove[], from: number, to: number) {
  const out: string[] = [];
  for (let i = from; i < to; i++) {
    const before = i === 0 ? start : moves[i - 1].fen;
    out.push(num(before, i === from) + moves[i].san);
  }
  return out;
}

/** Break PGN movetext into lines of at most 80 characters (as the PGN standard asks). */
function wrap(tokens: string[]) {
  const lines: string[] = [];
  let cur = '';
  for (const t of tokens.join(' ').split(' ')) {
    if (cur && cur.length + 1 + t.length > 80) {
      lines.push(cur);
      cur = t;
    } else cur = cur ? `${cur} ${t}` : t;
  }
  if (cur) lines.push(cur);
  return lines.join('\n');
}

/**
 * The board's line as PGN: the book's line, with the user's own moves (a branch off it at
 * move `own.at`) as a variation, or carrying on from its end.
 */
export function toPgn(book: BoardLine, own: { at: number; line: BoardLine } | null, info: PgnInfo = {}): string {
  const start = book.start;
  const tags: [string, string][] = [
    ['Event', info.event ?? '?'],
    ['Site', '?'],
    ['Date', '????.??.??'],
    ['Round', '?'],
    ['White', '?'],
    ['Black', '?'],
    ['Result', '*'],
  ];
  if (start !== START_FEN) tags.push(['SetUp', '1'], ['FEN', start]);
  const head = tags.map(([k, v]) => `[${k} "${esc(v)}"]`).join('\n');

  const bm = book.moves;
  let tokens: string[];
  if (!own || own.at > bm.length) tokens = moveText(start, bm, 0, bm.length);
  else if (own.at === bm.length) {
    // the user's moves carry on where the book's stop
    tokens = moveText(start, own.line.moves, 0, own.line.moves.length);
  } else {
    const at = own.at;
    tokens = moveText(start, bm, 0, at + 1);
    const variation = moveText(start, own.line.moves, at, own.line.moves.length);
    tokens.push(`(${variation.join(' ')})`);
    // the book's line resumes (numbered again, as after any variation)
    tokens.push(...moveText(start, bm, at + 1, bm.length));
  }
  tokens.push('*');
  return `${head}\n\n${wrap(tokens)}\n`;
}
