import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useBack } from '../lib/back';
import { tick } from '../lib/native';
import type { Square } from 'chess.js';
import type { Api } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { DrawBrushes, DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { Board, pieceSrc } from './Board';
import type { BoardMove, Diagram, MoveLink } from '../types';
import { siblingsOf, type Children } from '../lib/notation';
import type { BoardApi } from '../lib/useBoard';
import { engine, evalToBar, formatEval, type EngineState } from '../lib/engine';
import { setSettings, useSettings } from '../lib/settings';
import { busy } from '../lib/quiet';
import { fenMoveNumber, fenSide, positionProblems, safeChess } from '../lib/chess';
import {
  IconBack, IconBookmark, IconCheck, IconCopy, IconEdit, IconExternal, IconFirst, IconFlip, IconLast, IconLocate, IconMore, IconNext, IconSpark,
  IconUndo, IconWarn,
} from './Icons';
import { toPgn } from '../lib/pgn';

interface Props {
  board: BoardApi;
  diagram: Diagram | null;
  sourceLabel: string;
  engineOn: boolean;
  onToggleEngine: () => void;
  onEditPosition: (() => void) | null;
  /** The scanned diagram this line starts from, when it still needs checking */
  review: Diagram | null;
  onConfirm: (() => void) | null;
  onShowInBook: (() => void) | null;
  onPrevDiagram: (() => void) | null;
  onNextDiagram: (() => void) | null;
  compact?: boolean;
  /** The book's moves, to show its other lines (variations) beside the one on the board */
  book?: BookLines | null;
  /** Save the board's position (and line) as a bookmark */
  onBookmark?: () => void;
  /** The PGN's Event tag: the book and page */
  pgnEvent?: string;
}

export interface BookLines {
  links: MoveLink[];
  children: Children;
  /** Load the book's line through this move */
  open: (linkId: number) => void;
  /** The book prints its main line in bold and its variations in the normal weight */
  weighted: boolean;
}

/** The move the line takes at each of its moves, and the book's alternatives there (main line first). */
function bookChoices(book: BookLines, m: BoardMove) {
  if (m.linkId === undefined) return null;
  const l = book.links[m.linkId];
  if (!l) return null;
  const sib = siblingsOf(book.links, book.children, l.id);
  const mainId = sib[0];
  return { link: l, onMain: book.links[mainId]?.san === l.san, mainId, alts: sib.filter((id) => book.links[id].san !== l.san) };
}

/** The first few moves of the line starting with this move. */
function preview(book: BookLines, id: number, max = 4) {
  const ids = [id];
  let t = id;
  while (ids.length < max) {
    const n = book.children.byPrev.get(t)?.[0];
    if (n === undefined) break;
    ids.push(n);
    t = n;
  }
  return { ids, more: (book.children.byPrev.get(t)?.length ?? 0) > 0 };
}

/** Added to chessground's own brushes (merged into them, so the defaults stay). */
const ENGINE_BRUSHES = {
  engine: { key: 'en', color: '#1f6fd6', opacity: 0.85, lineWidth: 11 },
  engineAlt: { key: 'ea', color: '#1f6fd6', opacity: 0.4, lineWidth: 8 },
} as unknown as DrawBrushes;

function useEngine(): EngineState {
  const [s, setS] = useState<EngineState>(engine.state);
  useEffect(() => engine.subscribe(setS), []);
  return s;
}

export function BoardPanel(props: Props) {
  const { board, engineOn } = props;
  const settings = useSettings();
  const eng = useEngine();
  const [toast, setToast] = useState<string | null>(null);
  const fen = board.fen;
  const problems = useMemo(() => positionProblems(fen), [fen]);
  const playable = problems.length === 0;
  const game = useMemo(() => safeChess(fen), [fen]);
  // analysis of an unchecked, uncertain scan waits until the user has looked at it
  const [anyway, setAnyway] = useState<string | null>(null);
  const reviewId = props.review?.id ?? null;
  const gated = !!props.review && anyway !== reviewId;
  const atDiagram = board.state.idx === 0;

  // engine follows the board
  useEffect(() => {
    engine.multiPv = settings.engineLines;
    engine.maxDepth = settings.engineDepth;
    if (engineOn && playable && !gated && game && !game.isGameOver()) engine.analyze(fen);
    else if (engineOn) engine.stop();
  }, [engineOn, fen, playable, gated, game, settings.engineLines, settings.engineDepth]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1600);
    return () => clearTimeout(t);
  }, [toast]);

  const engineLive = engineOn && !gated && eng.fen === fen && eng.lines.length > 0;
  const best = engineLive ? eng.lines[0] : undefined;

  // ---- the board (chessground, the lichess board)
  const cg = useRef<Api | null>(null);
  const [promo, setPromo] = useState<{ from: string; to: string; color: 'w' | 'b' } | null>(null);
  const turn = fenSide(fen) === 'w' ? 'white' : 'black';
  const live = useRef({ game, board, fen });
  live.current = { game, board, fen };

  const dests = useMemo(() => {
    const m = new Map<Key, Key[]>();
    if (!game || !playable) return m;
    for (const mv of game.moves({ verbose: true })) {
      const list = m.get(mv.from as Key) ?? [];
      list.push(mv.to as Key);
      m.set(mv.from as Key, list);
    }
    return m;
  }, [game, playable]);

  const onMove = useCallback((orig: Key, dest: Key) => {
    const { game, board, fen } = live.current;
    const piece = game?.get(orig as Square);
    if (piece?.type === 'p' && (dest[1] === '8' || dest[1] === '1')) {
      setPromo({ from: orig, to: dest, color: piece.color });
      return;
    }
    // chessground has already moved the piece: put it back if the move is refused
    if (!board.tryMove(orig, dest)) cg.current?.set({ fen });
    else tick();
  }, []);

  const promote = (role: string | null) => {
    const p = promo;
    setPromo(null);
    if (!p) return;
    if (!role || !board.tryMove(p.from, p.to, role)) cg.current?.set({ fen });
    else tick();
  };
  useEffect(() => setPromo(null), [fen]);
  useBack(!!promo, () => promote(null));

  // the user's own arrows and circles belong to one position; and the move is animated
  // now, so background work waits a moment
  useEffect(() => {
    cg.current?.setShapes([]);
    busy(300);
  }, [fen]);

  // squares the scanner was unsure about
  const custom = useMemo(() => {
    const m = new Map<Key, string>();
    if (props.review?.doubts && atDiagram) for (const d of props.review.doubts) m.set(d.sq as Key, 'doubt');
    return m;
  }, [props.review, atDiagram]);

  const autoShapes = useMemo<DrawShape[]>(() => {
    if (!engineLive || !settings.engineArrows) return [];
    return eng.lines
      .slice(0, 3)
      .filter((l) => l.pv[0])
      .map((l, i) => ({ orig: l.pv[0].slice(0, 2) as Key, dest: l.pv[0].slice(2, 4) as Key, brush: i === 0 ? 'engine' : 'engineAlt' }))
      .reverse();
  }, [engineLive, eng.lines, settings.engineArrows]);

  const lm = board.lastMove;
  const config = useMemo<Config>(
    () => ({
      fen,
      orientation: board.state.orientation,
      turnColor: turn,
      check: !!game?.inCheck(),
      lastMove: lm ? [lm.uci.slice(0, 2) as Key, lm.uci.slice(2, 4) as Key] : undefined,
      coordinates: settings.coordinates,
      animation: { enabled: true, duration: 220 },
      highlight: { lastMove: true, check: true, custom },
      movable: { free: false, color: playable && game ? turn : undefined, dests, showDests: true, events: { after: onMove } },
      premovable: { enabled: false },
      draggable: { enabled: true, showGhost: true },
      selectable: { enabled: true },
      drawable: {
        enabled: true,
        brushes: ENGINE_BRUSHES,
      },
    }),
    [fen, board.state.orientation, turn, game, lm, settings.coordinates, custom, playable, dests, onMove],
  );

  // Engine arrows go to the board on their own: re-applying the whole config (with the
  // position) for each engine update would restart, and cut short, the move animation.
  const shapes = useRef(autoShapes);
  shapes.current = autoShapes;
  useEffect(() => cg.current?.setAutoShapes(autoShapes), [autoShapes]);
  const onApi = useCallback((a: Api | null) => {
    cg.current = a;
    a?.setAutoShapes(shapes.current);
  }, []);

  const copy = async (text: string, what: string) => {
    setMenu(false);
    try {
      await navigator.clipboard.writeText(text);
      setToast(`${what} copied`);
    } catch {
      setToast('Copy failed');
    }
  };
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useBack(menu, () => setMenu(false));
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  const pgn = () => toPgn(board.state.bookLine ?? board.state.line, board.state.own, { event: props.pgnEvent });

  const moves = board.state.line.moves;
  const doubts = props.review?.doubts?.length ?? 0;
  const bookMoves = (board.state.bookLine ?? board.state.line).moves;
  // following the user's own moves, off a line from the book
  const diverged = board.state.divergedAt !== null && bookMoves.length > 0;
  // where the line leaves the book's main line for a variation
  const book = props.book ?? null;
  const offMain = useMemo(() => {
    if (!book) return null;
    for (const m of bookMoves) {
      const c = bookChoices(book, m);
      if (c && !c.onMain) return c.mainId;
    }
    return null;
  }, [book, bookMoves]);

  const status = (() => {
    if (!playable) return null;
    if (!game) return null;
    if (game.isCheckmate()) return game.turn() === 'w' ? 'Checkmate — Black wins' : 'Checkmate — White wins';
    if (game.isStalemate()) return 'Stalemate';
    if (game.isDraw()) return 'Draw';
    return null;
  })();

  return (
    <div className={`board-panel ${props.compact ? 'compact' : ''}`}>
      <div className="bp-head">
        <div className="bp-source">
          <span className="bp-source-label">{props.sourceLabel}</span>
          <span className="bp-turn">
            <span className={`turn-dot ${fenSide(fen)}`} />
            {fenSide(fen) === 'w' ? 'White' : 'Black'} to move
          </span>
        </div>
        <div className="bp-head-actions">
          {props.onShowInBook && (
            <button className="icon-btn" onClick={props.onShowInBook} title="Show in book">
              <IconLocate />
            </button>
          )}
          {props.onEditPosition && (
            <button className="icon-btn" onClick={props.onEditPosition} title="Edit position (correct the diagram)">
              <IconEdit />
            </button>
          )}
          {props.onBookmark && (
            <button className="icon-btn" onClick={props.onBookmark} title="Save this position as a bookmark" aria-label="Save position">
              <IconBookmark />
            </button>
          )}
          <div className="bp-menu-anchor" ref={menuRef}>
            <button className={`icon-btn ${menu ? 'on' : ''}`} onClick={() => setMenu((v) => !v)} title="Copy or export" aria-label="More" aria-expanded={menu}>
              <IconMore />
            </button>
            {menu && (
              <div className="popover bp-menu" role="menu">
                <button role="menuitem" onClick={() => void copy(fen, 'FEN')}>
                  <IconCopy size={16} /> Copy FEN <span className="bp-menu-hint">this position</span>
                </button>
                <button role="menuitem" onClick={() => void copy(pgn(), 'PGN')}>
                  <IconCopy size={16} /> Copy PGN <span className="bp-menu-hint">the whole line</span>
                </button>
                <a
                  role="menuitem"
                  href={`https://lichess.org/analysis/standard/${fen.replace(/ /g, '_')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setMenu(false)}
                >
                  <IconExternal size={16} /> Open in Lichess
                </a>
              </div>
            )}
          </div>
        </div>
      </div>

      {props.review && playable && (
        <div className="review-card" role="region" aria-label="Check the scanned position">
          <div className="review-text">
            <IconWarn size={16} />
            <span>
              <b>Does this match the book?</b>{' '}
              {doubts
                ? `The scanner wasn’t sure about ${doubts === 1 ? 'one square' : `${doubts} squares`}${atDiagram ? ' (outlined)' : ''}.`
                : 'This diagram was hard to read.'}{' '}
              {gated && engineOn ? 'Analysis starts once you’ve checked it.' : ''}
            </span>
          </div>
          <div className="review-actions">
            {props.onConfirm && (
              <button className="btn primary sm" onClick={props.onConfirm}>
                <IconCheck size={15} /> Looks right
              </button>
            )}
            {props.onEditPosition && (
              <button className="btn ghost sm" onClick={props.onEditPosition}>
                <IconEdit size={15} /> Fix position
              </button>
            )}
          </div>
        </div>
      )}
      {!playable && (
        <button className="notice error" onClick={props.onEditPosition ?? undefined}>
          <IconWarn size={16} />
          <span>
            <b>Not a legal position:</b> {problems[0]}. {props.onEditPosition ? 'Tap to fix it.' : ''}
          </span>
        </button>
      )}

      <div className="bp-board-row">
        {engineOn && (
          <div className="eval-bar" title={best ? formatEval(best) : ''} data-flipped={board.state.orientation === 'black'}>
            <div className="eval-fill" style={{ height: `${evalToBar(best) * 100}%` }} />
            <span className={`eval-num ${evalToBar(best) >= 0.5 ? 'w' : 'b'}`}>{best ? formatEval(best).replace('+', '') : ''}</span>
          </div>
        )}
        <div className="bp-board">
          <Board config={config} theme={settings.boardTheme} onApi={onApi} />
          {promo && (
            <PromotionPicker
              square={promo.to}
              color={promo.color}
              orientation={board.state.orientation}
              onPick={promote}
            />
          )}
        </div>
      </div>

      <div className="bp-controls">
        <button className="icon-btn" onClick={() => board.go(0)} disabled={board.state.idx === 0} title="Start (Home)">
          <IconFirst />
        </button>
        <button className="icon-btn big" onClick={() => board.go(board.state.idx - 1)} disabled={board.state.idx === 0} title="Previous move (←)">
          <IconBack size={22} />
        </button>
        <button className="icon-btn big" onClick={() => board.go(board.state.idx + 1)} disabled={board.state.idx >= moves.length} title="Next move (→)">
          <IconNext size={22} />
        </button>
        <button className="icon-btn" onClick={() => board.go(moves.length)} disabled={board.state.idx >= moves.length} title="End (End)">
          <IconLast />
        </button>
        <span className="spacer" />
        <button className="icon-btn" onClick={board.flip} title="Flip board (F)">
          <IconFlip />
        </button>
        {(props.onPrevDiagram || props.onNextDiagram) && (
          <div className="diagram-stepper">
            <button className="chip-btn" onClick={props.onPrevDiagram ?? undefined} disabled={!props.onPrevDiagram} title="Previous diagram (P)">
              ‹ Diagram
            </button>
            <button className="chip-btn" onClick={props.onNextDiagram ?? undefined} disabled={!props.onNextDiagram} title="Next diagram (N)">
              Diagram ›
            </button>
          </div>
        )}
      </div>

      <section className="bp-section engine">
        <div className="bp-section-head">
          <label className="switch">
            <input type="checkbox" role="switch" aria-checked={engineOn} checked={engineOn} onChange={props.onToggleEngine} />
            <span className="switch-track">
              <span className="switch-thumb" />
            </span>
            <span className="switch-label">
              <IconSpark size={15} /> Engine
            </span>
          </label>
          {engineOn && (
            <span className="engine-meta">
              {eng.status === 'loading' && 'Loading Stockfish…'}
              {eng.status === 'error' && <span className="err">{eng.error}</span>}
              {(eng.status === 'thinking' || eng.status === 'done') && eng.fen === fen && (
                <>
                  depth {eng.depth}
                  {eng.status === 'thinking' && <span className="pulse" />}
                </>
              )}
            </span>
          )}
          {engineOn && (
            <select
              className="mini-select"
              value={settings.engineLines}
              onChange={(e) => setSettings({ engineLines: Number(e.target.value) })}
              title="Number of lines"
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? 'line' : 'lines'}
                </option>
              ))}
            </select>
          )}
        </div>
        {engineOn && (
          <div className="engine-lines">
            {status && <div className="engine-empty">{status}</div>}
            {!status && !playable && <div className="engine-empty">Fix the position to analyse it.</div>}
            {!status && playable && gated && (
              <div className="engine-empty gated">
                <span>Check the scanned position first — analysing a misread diagram gives misleading results.</span>
                <button className="chip-btn" onClick={() => setAnyway(reviewId)}>
                  Analyse anyway
                </button>
              </div>
            )}
            {!status && playable && !gated && !engineLive && eng.status !== 'error' && (
              <div className="engine-empty">
                <span className="pulse" /> Thinking…
              </div>
            )}
            {engineLive &&
              eng.lines.map((l) => (
                <div className="engine-line" key={l.multipv}>
                  <span className={`eval-pill ${(l.mate ?? l.cp ?? 0) >= 0 ? 'w' : 'b'}`}>{formatEval(l)}</span>
                  <span className="pv">
                    {l.san.slice(0, 12).map((m, i) => {
                      const before = i === 0 ? fen : l.san[i - 1].fen;
                      const num = fenSide(before) === 'w' ? `${fenMoveNumber(before)}.` : i === 0 ? `${fenMoveNumber(before)}…` : '';
                      return (
                        <button key={i} className="pv-move" onClick={() => board.playLine(l.san.slice(0, i + 1))} title="Play this line on the board">
                          {num && <span className="num">{num}</span>}
                          {m.san}
                        </button>
                      );
                    })}
                  </span>
                </div>
              ))}
          </div>
        )}
        {!engineOn && <p className="hint">Turn on Stockfish to see the evaluation and best lines. Press <kbd>E</kbd>.</p>}
      </section>

      <section className="bp-section moves">
        <div className="bp-section-head">
          <h3>Moves</h3>
          {diverged && (
            <button className="chip-btn accent" onClick={board.backToBook} title="Return to the moves from the book">
              <IconUndo size={14} /> Back to book line
            </button>
          )}
          {!diverged && offMain !== null && book && (
            <button className="chip-btn accent" onClick={() => book.open(offMain)} title="Leave this variation for the book's main line">
              <IconUndo size={14} /> Main line
            </button>
          )}
        </div>
        <MoveList board={board} book={book} />
      </section>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/** Lichess-style promotion choice: a column of pieces on the promotion square's file. */
function PromotionPicker({
  square,
  color,
  orientation,
  onPick,
}: {
  square: string;
  color: 'w' | 'b';
  orientation: 'white' | 'black';
  onPick: (role: string | null) => void;
}) {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]);
  const col = orientation === 'white' ? file : 7 - file;
  const fromTop = (orientation === 'white') === (rank === 8);
  return (
    <div className="promo-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onPick(null)}>
      {['q', 'n', 'r', 'b'].map((role, i) => {
        const row = fromTop ? i : 7 - i;
        return (
          <button
            key={role}
            className="promo-piece"
            style={{ left: `${col * 12.5}%`, top: `${row * 12.5}%` }}
            onClick={() => onPick(role)}
            title={{ q: 'Queen', n: 'Knight', r: 'Rook', b: 'Bishop' }[role]}
          >
            <img src={pieceSrc(color === 'w' ? role.toUpperCase() : role)} alt="" draggable={false} />
          </button>
        );
      })}
    </div>
  );
}

function MoveList({ board, book }: { board: BoardApi; book: BookLines | null }) {
  const st = board.state;
  const bookLine = st.bookLine ?? st.line;
  const own = st.own;
  const onOwn = st.divergedAt !== null && !!own && st.idx > own.at;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // scroll only the list itself, never the surrounding panel
    const box = ref.current;
    const el = box?.querySelector<HTMLElement>('.mv-item.current');
    if (!box || !el) return;
    const top = el.offsetTop - box.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top - 4;
    else if (top + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + el.offsetHeight - box.clientHeight + 4;
  }, [st.idx, onOwn]);
  // no moves from the book here: the user's moves are the line
  const ownOnly = !bookLine.moves.length && !!own;
  if (!bookLine.moves.length && !own)
    return (
      <div className="move-list empty" ref={ref}>
        <p className="hint">Drag a piece or tap a square to play a move. Moves written in the book are clickable in the text.</p>
      </div>
    );
  const numOf = (before: string, first: boolean) =>
    fenSide(before) === 'w' ? `${fenMoveNumber(before)}.` : first ? `${fenMoveNumber(before)}…` : '';

  const ownBlock = (inline: boolean) => {
    if (!own) return null;
    const ms = own.line.moves;
    const items = ms.slice(own.at).map((m, k) => {
      const i = own.at + k;
      const before = i === 0 ? own.line.start : ms[i - 1].fen;
      const num = numOf(before, k === 0);
      return (
        <button key={i} className={`mv-item own ${onOwn && st.idx === i + 1 ? 'current' : ''}`} onClick={() => board.goOwn(i + 1)}>
          {num && <span className="num">{num}</span>}
          {m.san}
        </button>
      );
    });
    if (inline) return items;
    return (
      <div key="own" className={`mv-own ${onOwn ? 'on' : ''}`} role="group" aria-label="Your moves">
        <span className="mv-own-label">Your moves</span>
        {items}
        <button className="mv-own-drop" onClick={board.dropOwn} title="Remove your moves" aria-label="Remove your moves">
          ×
        </button>
      </div>
    );
  };

  if (ownOnly)
    return (
      <div className="move-list" ref={ref}>
        <button className={`mv-item start ${st.idx === 0 ? 'current' : ''}`} onClick={() => board.goOwn(0)}>
          Start
        </button>
        {ownBlock(true)}
      </div>
    );

  const moves = bookLine.moves;
  let afterBreak = false;
  const items: ReactNode[] = [];
  if (own && own.at === 0) {
    items.push(ownBlock(false)!);
    afterBreak = true;
  }
  moves.forEach((m, i) => {
    const before = i === 0 ? bookLine.start : moves[i - 1].fen;
    const num = numOf(before, i === 0 || afterBreak);
    // the book's own lines: its moves in bold or not as printed, its other moves here in brackets
    const c = book ? bookChoices(book, m) : null;
    const weight = book?.weighted && c ? (c.link.main ? 'main' : 'var') : '';
    // the shared start of the two lines counts as the book's
    const current = st.idx === i + 1 && !onOwn;
    items.push(
      <button
        key={i}
        className={`mv-item ${current ? 'current' : ''} ${m.linkId !== undefined ? 'book' : 'own'} ${weight}`}
        onClick={() => board.goBook(i + 1)}
      >
        {num && <span className="num">{num}</span>}
        {m.san}
      </button>,
    );
    afterBreak = false;
    for (const alt of c?.alts.slice(0, 3) ?? []) {
      const p = preview(book!, alt);
      afterBreak = true;
      items.push(
        <span key={`${i}-v${alt}`} className="mv-var" role="group" aria-label="Variation">
          {p.ids.map((id, k) => {
            const l = book!.links[id];
            const n = numOf(l.fenBefore, k === 0);
            return (
              <button
                key={id}
                className={`mv-alt ${book!.weighted && l.main ? 'main' : ''}`}
                onClick={() => book!.open(id)}
                title={k === 0 ? 'Play this variation' : undefined}
              >
                {n && <span className="num">{n}</span>}
                {l.san}
              </button>
            );
          })}
          {p.more && <span className="mv-more">…</span>}
        </span>,
      );
    }
    if (own && own.at === i + 1) {
      items.push(ownBlock(false)!);
      afterBreak = true;
    }
  });
  return (
    <div className="move-list" ref={ref}>
      <button className={`mv-item start ${st.idx === 0 ? 'current' : ''}`} onClick={() => board.goBook(0)}>
        Start
      </button>
      {items}
    </div>
  );
}
