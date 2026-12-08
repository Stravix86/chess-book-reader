import { useCallback, useMemo, useReducer } from 'react';
import { Chess } from 'chess.js';
import type { BoardLine, BoardMove, BoardSource, MoveLink } from '../types';
import { START_FEN, fenMoveNumber, fenSide } from './chess';
import { readWritten } from './notation';

export interface BoardState {
  /** The line the board follows: the book's, or the user's own moves (see `own`) */
  line: BoardLine;
  idx: number;
  source: BoardSource;
  /** The book's line, kept so the reader can return to it after exploring */
  bookLine: BoardLine | null;
  /** Where the board's line leaves the book's (set while following the user's own moves) */
  divergedAt: number | null;
  /**
   * The user's own moves, as a branch off the book's line at move `at`: kept when the board
   * goes back to the book, so both can be stepped through (and the book's line stays whole).
   */
  own: { at: number; line: BoardLine } | null;
  orientation: 'white' | 'black';
}

type Action =
  | { t: 'load'; line: BoardLine; idx: number; source: BoardSource; orientation?: 'white' | 'black' }
  | { t: 'restore'; book: BoardLine; own: { at: number; line: BoardLine } | null; onOwn: boolean; idx: number; source: BoardSource; orientation: 'white' | 'black' }
  | { t: 'go'; idx: number }
  | { t: 'goBook'; idx: number }
  | { t: 'goOwn'; idx: number }
  | { t: 'play'; move: BoardMove }
  | { t: 'playLine'; moves: BoardMove[] }
  | { t: 'backToBook' }
  | { t: 'dropOwn' }
  | { t: 'flip' };

const EMPTY: BoardLine = { start: START_FEN, moves: [] };
const initial: BoardState = {
  line: EMPTY,
  idx: 0,
  source: { kind: 'free' },
  bookLine: EMPTY,
  divergedAt: null,
  own: null,
  orientation: 'white',
};

const clamp = (i: number, l: BoardLine) => Math.max(0, Math.min(l.moves.length, i));

function reducer(s: BoardState, a: Action): BoardState {
  switch (a.t) {
    case 'load':
      return {
        line: a.line,
        idx: a.idx,
        source: a.source,
        bookLine: a.line,
        divergedAt: null,
        own: null,
        orientation: a.orientation ?? s.orientation,
      };
    case 'restore': {
      const onOwn = a.onOwn && !!a.own;
      const line = onOwn ? a.own!.line : a.book;
      return {
        line,
        idx: clamp(a.idx, line),
        source: a.source,
        bookLine: a.book,
        divergedAt: onOwn ? a.own!.at : null,
        own: a.own,
        orientation: a.orientation,
      };
    }
    case 'go':
      return { ...s, idx: clamp(a.idx, s.line) };
    case 'goBook':
      if (!s.bookLine) return s;
      return { ...s, line: s.bookLine, idx: clamp(a.idx, s.bookLine), divergedAt: null };
    case 'goOwn':
      if (!s.own) return s;
      return { ...s, line: s.own.line, idx: clamp(a.idx, s.own.line), divergedAt: s.own.at };
    case 'play': {
      const book = s.bookLine ?? EMPTY;
      // before the branch point the two lines are the same: play as if on the book's
      const onOwn = s.divergedAt !== null && s.own !== null && s.idx > s.own.at;
      if (onOwn) {
        const next = s.line.moves[s.idx];
        if (next && next.uci === a.move.uci) return { ...s, idx: s.idx + 1 };
        const line = { start: s.line.start, moves: [...s.line.moves.slice(0, s.idx), a.move] };
        return { ...s, line, idx: s.idx + 1, own: { at: s.own!.at, line } };
      }
      const next = book.moves[s.idx];
      if (next && next.uci === a.move.uci) return { ...s, line: book, idx: s.idx + 1, divergedAt: null };
      // back into the user's own branch where it starts
      if (s.own && s.own.at === s.idx && s.own.line.moves[s.idx]?.uci === a.move.uci)
        return { ...s, line: s.own.line, idx: s.idx + 1, divergedAt: s.own.at };
      const line = { start: book.start, moves: [...book.moves.slice(0, s.idx), a.move] };
      return { ...s, line, idx: s.idx + 1, divergedAt: s.idx, own: { at: s.idx, line } };
    }
    case 'playLine': {
      let st = s;
      for (const m of a.moves) st = reducer(st, { t: 'play', move: m });
      return st;
    }
    case 'backToBook':
      if (!s.bookLine) return s;
      return { ...s, line: s.bookLine, idx: clamp(s.divergedAt ?? s.idx, s.bookLine), divergedAt: null };
    case 'dropOwn': {
      if (!s.own) return s;
      const at = s.own.at;
      const book = s.bookLine ?? EMPTY;
      return s.divergedAt !== null
        ? { ...s, own: null, line: book, idx: clamp(Math.min(s.idx, at), book), divergedAt: null }
        : { ...s, own: null };
    }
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
      /** Put back a board saved with a bookmark */
      restore: (a: Omit<Extract<Action, { t: 'restore' }>, 't'>) => dispatch({ t: 'restore', ...a }),
      go: (idx: number) => dispatch({ t: 'go', idx }),
      /** Step to a move of the book's line */
      goBook: (idx: number) => dispatch({ t: 'goBook', idx }),
      /** Step to a move of the user's own branch */
      goOwn: (idx: number) => dispatch({ t: 'goOwn', idx }),
      playLine: (moves: BoardMove[]) => dispatch({ t: 'playLine', moves }),
      backToBook: () => dispatch({ t: 'backToBook' }),
      /** Forget the user's own moves */
      dropOwn: () => dispatch({ t: 'dropOwn' }),
      flip: () => dispatch({ t: 'flip' }),
    }),
    [],
  );

  return { state, fen, lastMove, tryMove, ...actions };
}

export type BoardApi = ReturnType<typeof useBoard>;
