import { useCallback, useMemo, useReducer } from 'react';
import { Chess } from 'chess.js';
import type { BoardLine, BoardMove, BoardSource, MoveLink } from '../types';
import { START_FEN, fenMoveNumber, fenSide } from './chess';
import { readWritten } from './notation';

export interface BoardState {
  line: BoardLine;
  idx: number;
  source: BoardSource;
  /** The book's line, kept so the reader can return to it after exploring */
  bookLine: BoardLine | null;
  /** Index where the user's exploration left the book line */
  divergedAt: number | null;
  orientation: 'white' | 'black';
}

type Action =
  | { t: 'load'; line: BoardLine; idx: number; source: BoardSource; orientation?: 'white' | 'black' }
  | { t: 'go'; idx: number }
  | { t: 'play'; move: BoardMove }
  | { t: 'playLine'; moves: BoardMove[] }
  | { t: 'backToBook' }
  | { t: 'flip' };

const initial: BoardState = {
  line: { start: START_FEN, moves: [] },
  idx: 0,
  source: { kind: 'free' },
  bookLine: null,
  divergedAt: null,
  orientation: 'white',
};

function reducer(s: BoardState, a: Action): BoardState {
  switch (a.t) {
    case 'load':
      return {
        line: a.line,
        idx: a.idx,
        source: a.source,
        bookLine: a.line,
        divergedAt: null,
        orientation: a.orientation ?? s.orientation,
      };
    case 'go':
      return { ...s, idx: Math.max(0, Math.min(s.line.moves.length, a.idx)) };
    case 'play': {
      const next = s.line.moves[s.idx];
      if (next && next.uci === a.move.uci) return { ...s, idx: s.idx + 1 };
      const moves = [...s.line.moves.slice(0, s.idx), a.move];
      return {
        ...s,
        line: { start: s.line.start, moves },
        idx: s.idx + 1,
        divergedAt: s.divergedAt === null ? s.idx : Math.min(s.divergedAt, s.idx),
      };
    }
    case 'playLine': {
      let st = s;
      for (const m of a.moves) st = reducer(st, { t: 'play', move: m });
      return st;
    }
    case 'backToBook':
      if (!s.bookLine) return s;
      return { ...s, line: s.bookLine, idx: Math.min(s.divergedAt ?? s.idx, s.bookLine.moves.length), divergedAt: null };
    case 'flip':
      return { ...s, orientation: s.orientation === 'white' ? 'black' : 'white' };
  }
}

/**
 * Where on the board's line a move written in the book can be played: the position shown,
 * else (a move numbered for the other side, or an alternative to a move already made) the
 * nearest earlier position with that side to move, the one with its move number first.
 */
export function placeWritten(s: BoardState, written: string): { idx: number; move: BoardMove } | null {
  const w = readWritten(written);
  if (!w) return null;
  const fenAt = (k: number) => (k === 0 ? s.line.start : s.line.moves[k - 1].fen);
  let ks = Array.from({ length: s.idx + 1 }, (_, i) => s.idx - i);
  if (w.side) {
    ks = ks.filter((k) => fenSide(fenAt(k)) === w.side);
    ks = [...ks.filter((k) => fenMoveNumber(fenAt(k)) === w.num), ...ks.filter((k) => fenMoveNumber(fenAt(k)) !== w.num)];
  } else ks = ks.slice(0, 2); // no number: from here (or just before)
  for (const k of ks) {
    const r = w.play(fenAt(k));
    if (r) return { idx: k, move: r };
  }
  return null;
}

export function linkToMove(l: MoveLink): BoardMove {
  return { san: l.san, uci: l.uci, fen: l.fenAfter, linkId: l.id };
}

export function useBoard() {
  const [state, dispatch] = useReducer(reducer, initial);
  const fen = state.idx === 0 ? state.line.start : state.line.moves[state.idx - 1].fen;
  const lastMove = state.idx > 0 ? state.line.moves[state.idx - 1] : null;

  const tryMove = useCallback(
    (from: string, to: string, promotion = 'q'): boolean => {
      try {
        const c = new Chess(fen);
        const m = c.move({ from, to, promotion });
        dispatch({ t: 'play', move: { san: m.san, uci: m.from + m.to + (m.promotion ?? ''), fen: c.fen() } });
        return true;
      } catch {
        return false;
      }
    },
    [fen],
  );

  const actions = useMemo(
    () => ({
      load: (line: BoardLine, idx: number, source: BoardSource, orientation?: 'white' | 'black') =>
        dispatch({ t: 'load', line, idx, source, orientation }),
      go: (idx: number) => dispatch({ t: 'go', idx }),
      playLine: (moves: BoardMove[]) => dispatch({ t: 'playLine', moves }),
      backToBook: () => dispatch({ t: 'backToBook' }),
      flip: () => dispatch({ t: 'flip' }),
    }),
    [],
  );

  return { state, fen, lastMove, tryMove, ...actions };
}

export type BoardApi = ReturnType<typeof useBoard>;
