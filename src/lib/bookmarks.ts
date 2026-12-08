import { useCallback, useEffect, useState } from 'react';
import type { BoardLine, Bookmark, MoveLink, SavedBoard } from '../types';
import * as db from './db';
import type { BoardState } from './useBoard';

/** The user's bookmarks for a book, in reading order. */
export function useBookmarks(bookId: string) {
  const [list, setList] = useState<Bookmark[]>([]);
  useEffect(() => {
    let live = true;
    db.getBookmarks(bookId).then((l) => live && setList(sortMarks(l)));
    return () => {
      live = false;
    };
  }, [bookId]);
  const save = useCallback(async (b: Bookmark) => {
    setList((l) => sortMarks([...l.filter((x) => x.id !== b.id), b]));
    await db.putBookmark(b);
  }, []);
  const remove = useCallback(async (id: string) => {
    setList((l) => l.filter((x) => x.id !== id));
    await db.deleteBookmark(id);
  }, []);
  return { list, save, remove };
}

const sortMarks = (l: Bookmark[]) => [...l].sort((a, b) => a.unit - b.unit || a.offset - b.offset || a.createdAt - b.createdAt);

export function newBookmarkId() {
  return `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Moves are stored without their links to the book's text: those are numbered afresh each time the book is read. */
const bare = (l: BoardLine): BoardLine => ({ start: l.start, moves: l.moves.map(({ san, uci, fen }) => ({ san, uci, fen })) });

export function saveBoard(s: BoardState, fen: string, label: string, diagramId?: string): SavedBoard {
  return {
    label,
    fen,
    line: bare(s.bookLine ?? s.line),
    idx: s.idx,
    own: s.own ? { at: s.own.at, line: bare(s.own.line) } : null,
    divergedAt: s.divergedAt,
    orientation: s.orientation,
    diagramId,
  };
}

const key = (fen: string, uci: string) => `${fen.split(' ').slice(0, 2).join(' ')}|${uci}`;

/** Link a saved line's moves to the book's text again (the moves the book writes, near the bookmark). */
export function relinkLine(line: BoardLine, links: MoveLink[], unit: number): BoardLine {
  const want = new Set<string>();
  line.moves.forEach((m, i) => want.add(key(i === 0 ? line.start : line.moves[i - 1].fen, m.uci)));
  const best = new Map<string, MoveLink>();
  for (const l of links) {
    const k = key(l.fenBefore, l.uci);
    if (!want.has(k)) continue;
    const cur = best.get(k);
    if (!cur || Math.abs(l.unit - unit) < Math.abs(cur.unit - unit)) best.set(k, l);
  }
  let prev: MoveLink | null = null;
  return {
    start: line.start,
    moves: line.moves.map((m, i) => {
      const l = best.get(key(i === 0 ? line.start : line.moves[i - 1].fen, m.uci));
      // only moves of the book's text near the bookmark (a game a few pages on is another game)
      const ok = l && Math.abs(l.unit - unit) <= 3 && (!prev || l.prev < 0 || l.unit - prev.unit <= 3);
      prev = ok ? l! : prev;
      return ok ? { ...m, linkId: l!.id } : m;
    }),
  };
}
