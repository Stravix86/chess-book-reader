import { Chess } from 'chess.js';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** 8x8 array, row 0 = rank 8, col 0 = file a. '' for empty, otherwise FEN letter. */
export type Grid = string[][];

export function emptyGrid(): Grid {
  return Array.from({ length: 8 }, () => Array(8).fill(''));
}

export function gridToPlacement(g: Grid): string {
  return g
    .map((row) => {
      let s = '';
      let n = 0;
      for (const c of row) {
        if (!c) n++;
        else {
          if (n) s += n;
          n = 0;
          s += c;
        }
      }
      if (n) s += n;
      return s;
    })
    .join('/');
}

export function placementToGrid(placement: string): Grid {
  const g = emptyGrid();
  const rows = placement.split(' ')[0].split('/');
  for (let r = 0; r < 8 && r < rows.length; r++) {
    let c = 0;
    for (const ch of rows[r]) {
      if (/\d/.test(ch)) c += Number(ch);
      else if (c < 8) g[r][c++] = ch;
    }
  }
  return g;
}

export function flipGrid(g: Grid): Grid {
  return g.map((row) => [...row].reverse()).reverse();
}

/** Guess castling rights from piece placement. */
export function inferCastling(g: Grid): string {
  let s = '';
  if (g[7][4] === 'K') {
    if (g[7][7] === 'R') s += 'K';
    if (g[7][0] === 'R') s += 'Q';
  }
  if (g[0][4] === 'k') {
    if (g[0][7] === 'r') s += 'k';
    if (g[0][0] === 'r') s += 'q';
  }
  return s || '-';
}

export function buildFen(placement: string, side: 'w' | 'b', fullmove = 1, castling?: string): string {
  const g = placementToGrid(placement);
  return `${placement} ${side} ${castling ?? inferCastling(g)} - 0 ${Math.max(1, fullmove)}`;
}

/**
 * The side that must be to move because its king is in check (only one king can be):
 * null when neither or both are, or the position isn't valid.
 */
export function sideInCheck(placement: string): 'w' | 'b' | null {
  const inCheck = (side: 'w' | 'b') => {
    try {
      return new Chess(`${placement} ${side} - - 0 1`, { skipValidation: true }).inCheck();
    } catch {
      return false;
    }
  };
  if (!/K/.test(placement) || !/k/.test(placement)) return null;
  const w = inCheck('w');
  const b = inCheck('b');
  return w === b ? null : w ? 'w' : 'b';
}

export function fenSide(fen: string): 'w' | 'b' {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}

export function fenMoveNumber(fen: string): number {
  return Number(fen.split(' ')[5]) || 1;
}

export function withSideAndNumber(fen: string, side: 'w' | 'b', n?: number): string {
  const parts = fen.split(' ');
  while (parts.length < 6) parts.push(['w', '-', '-', '0', '1'][parts.length - 1]);
  parts[1] = side;
  parts[3] = '-';
  if (n) parts[5] = String(n);
  return parts.join(' ');
}

/** Light validation so we never hand chess.js / the engine an impossible position. */
export function positionProblems(fen: string): string[] {
  const g = placementToGrid(fen);
  const issues: string[] = [];
  let K = 0;
  let k = 0;
  g.forEach((row, r) =>
    row.forEach((c) => {
      if (c === 'K') K++;
      if (c === 'k') k++;
      if ((c === 'P' || c === 'p') && (r === 0 || r === 7)) issues.push('Pawn on first/last rank');
    }),
  );
  if (K !== 1) issues.push(K === 0 ? 'White king missing' : 'More than one white king');
  if (k !== 1) issues.push(k === 0 ? 'Black king missing' : 'More than one black king');
  if (!issues.length) {
    try {
      const c = new Chess(fen);
      // side not to move must not be in check
      const flipped = withSideAndNumber(fen, fenSide(fen) === 'w' ? 'b' : 'w');
      const o = new Chess(flipped, { skipValidation: true });
      if (o.inCheck()) issues.push('The side not to move is in check');
      void c;
    } catch (e) {
      issues.push((e as Error).message.replace(/^Invalid FEN: ?/i, ''));
    }
  }
  return [...new Set(issues)];
}

export function isPlayable(fen: string): boolean {
  return positionProblems(fen).length === 0;
}

export function safeChess(fen: string): Chess | null {
  try {
    return new Chess(fen);
  } catch {
    try {
      return new Chess(fen, { skipValidation: true });
    } catch {
      return null;
    }
  }
}

export function uciToSanLine(fen: string, uciMoves: string[], max = 99): { san: string; fen: string; uci: string }[] {
  const c = safeChess(fen);
  if (!c) return [];
  const out: { san: string; fen: string; uci: string }[] = [];
  for (const u of uciMoves.slice(0, max)) {
    try {
      const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
      out.push({ san: m.san, fen: c.fen(), uci: u });
    } catch {
      break;
    }
  }
  return out;
}

/** "12." / "12..." prefix for a move played from `fenBefore`. */
export function movePrefix(fenBefore: string, force = false): string {
  const n = fenMoveNumber(fenBefore);
  if (fenSide(fenBefore) === 'w') return `${n}.`;
  return force ? `${n}…` : '';
}

export const PIECE_NAMES: Record<string, string> = {
  K: 'King',
  Q: 'Queen',
  R: 'Rook',
  B: 'Bishop',
  N: 'Knight',
  P: 'Pawn',
};
