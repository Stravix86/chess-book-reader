import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useBack } from '../lib/back';
import type { BookMeta, Bookmark, BoardSource, Diagram, LineMarks, LooseMove, MoveLink } from '../types';
import * as db from '../lib/db';
import { BookSession, needsReview } from '../lib/session';
import { useBoard, linkToMove, placeWritten } from '../lib/useBoard';
import { tick } from '../lib/native';
import { lineFrom, lineThrough, writtenLabel } from '../lib/notation';
import { engine, formatEval } from '../lib/engine';
import { useSettings } from '../lib/settings';
import { BoardPanel } from './BoardPanel';
import { MAX_ZOOM, MIN_ZOOM, PdfView, type NavTarget } from './PdfView';
import { EpubView } from './EpubView';
import { Sidebar, type SidebarTab } from './Sidebar';
import { NoteDialog } from './NoteDialog';
import { FixMoveDialog } from './FixMoveDialog';
import { newBookmarkId, relinkLine, saveBoard, useBookmarks } from '../lib/bookmarks';
import { fenMoveNumber, fenSide } from '../lib/chess';
import { PositionEditor } from './PositionEditor';
import { PanelResizer, savedRightWidth, useSheetDrag, type SheetState } from './dragPanels';
import { SettingsMenu } from './SettingsMenu';
import { IconBack, IconBoard, IconBookmark, IconChevronDown, IconChevronUp, IconMinus, IconPlus, IconSliders, IconSpeaker, IconToc } from './Icons';
import { ReadAloud, canReadAloud, primeSpeech } from './ReadAloud';
import { pageText } from '../lib/pdf';
import { loadChapter } from '../lib/epub';
import { blocksText, htmlBlocks, pdfPageText } from '../lib/speech';

function useMedia(q: string) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const h = () => setM(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, [q]);
  return m;
}

const noopSub = () => () => {};

export function Reader({ bookId, onExit }: { bookId: string; onExit: () => void }) {
  const [session, setSession] = useState<BookSession | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let s: BookSession | null = null;
    let cancelled = false;
    db.getBook(bookId).then((meta) => {
      if (cancelled) return;
      if (!meta) {
        setMissing(true);
        return;
      }
      const m: BookMeta = { ...meta, openedAt: Date.now() };
      db.putBook(m);
      s = new BookSession(m);
      // (for checking the reader against books in development)
      if (import.meta.env.DEV) (window as unknown as { __session?: BookSession }).__session = s;
      setSession(s);
      s.open();
    });
    return () => {
      cancelled = true;
      s?.close();
      engine.stop();
    };
  }, [bookId]);

  if (missing)
    return (
      <div className="center-msg">
        <p>This book isn’t in your library anymore.</p>
        <button className="btn primary" onClick={onExit}>
          Back to library
        </button>
      </div>
    );
  if (!session) return <div className="center-msg">Opening…</div>;
  return <ReaderInner session={session} onExit={onExit} />;
}

function ReaderInner({ session, onExit }: { session: BookSession; onExit: () => void }) {
  const state = useSyncExternalStore(session ? session.subscribe : noopSub, session.getState);
  const settings = useSettings();
  const mobile = useMedia('(max-width: 960px)');
  const board = useBoard();
  const book = state.book;
  const isPdf = book.format === 'pdf';

  const [engineOn, setEngineOn] = useState(false);
  const [leftOpen, setLeftOpen] = useState(() => !matchMedia('(max-width: 1200px)').matches);
  const [rightOpen, setRightOpen] = useState(true);
  const [sheet, setSheet] = useState<SheetState>('closed');
  const sheetDrag = useSheetDrag(sheet, setSheet);
  const [rightW, setRightW] = useState<number | null>(savedRightWidth);
  const [tab, setTab] = useState<SidebarTab>('diagrams');
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState(() => ({ index: book.progress?.index ?? 0, offset: book.progress?.offset ?? 0 }));
  const [chapter, setChapter] = useState(book.progress?.index ?? 0);
  const [target, setTarget] = useState<(NavTarget & { anchor?: string; linkId?: number; diagramId?: string }) | null>(null);
  const [editing, setEditing] = useState<Diagram | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [pageInput, setPageInput] = useState<string | null>(null);
  const initial = useRef({ index: book.progress?.index ?? 0, offset: book.progress?.offset ?? 0 });

  // the Android back button: what was opened last closes first, then the book closes
  useBack(true, onExit);
  useBack(mobile && sheet !== 'closed', () => setSheet('closed'));
  useBack(mobile && leftOpen, () => setLeftOpen(false));
  useBack(showSettings, () => setShowSettings(false));
  useBack(!!editing, () => setEditing(null));
  const bookmarks = useBookmarks(book.id);
  const [noteEdit, setNoteEdit] = useState<{ bookmark: Bookmark; isNew: boolean } | null>(null);

  // ------------------------------------------------------------- progress
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onPosition = useCallback(
    (index: number, offset: number) => {
      setPos((p) => (p.index === index && Math.abs(p.offset - offset) < 0.01 ? p : { index, offset }));
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        const percent = Math.min(1, (index + offset) / Math.max(1, state.scan.total));
        db.patchBook(book.id, { progress: { index, offset, percent } });
      }, 600);
    },
    [book.id, state.scan.total],
  );

  // ------------------------------------------------------------- board sources
  const source = board.state.source;
  const activeDiagram = source.kind === 'diagram' ? state.diagrams.find((d) => d.id === source.diagramId) ?? null : null;
  const currentMove = board.state.idx > 0 ? board.state.line.moves[board.state.idx - 1] : null;
  const activeLinkId = currentMove?.linkId ?? null;
  const anchorDiagramId =
    activeDiagram?.id ?? (source.kind === 'move' ? state.links[source.linkId]?.anchor ?? null : null);
  const anchorDiagram = anchorDiagramId ? state.diagrams.find((d) => d.id === anchorDiagramId) ?? null : null;
  const highlightDiagramId = board.state.idx === 0 ? anchorDiagramId : null;
  // the board's line on the page: the moves it has been through, and where "next" goes
  const lineMoves = board.state.line.moves;
  const lineIdx = board.state.idx;
  const marks = useMemo<LineMarks>(() => {
    const played = new Set<number>();
    for (let k = 0; k < lineIdx - 1; k++) {
      const id = lineMoves[k].linkId;
      if (id !== undefined) played.add(id);
    }
    return { played, next: lineMoves[lineIdx]?.linkId ?? null, looseId: lineMoves[lineIdx - 1]?.looseId ?? null };
  }, [lineMoves, lineIdx]);

  const revealBoard = useCallback(() => {
    if (mobile) setSheet((s) => (s === 'closed' ? 'half' : s));
    else setRightOpen(true);
  }, [mobile]);

  const openDiagram = useCallback(
    (d: Diagram) => {
      const moves = lineFrom(state.links, state.children, d.fen, { diagramId: d.id, unit: d.unit }).map(linkToMove);
      board.load({ start: d.fen, moves }, 0, { kind: 'diagram', diagramId: d.id }, d.flipped ? 'black' : 'white');
      revealBoard();
    },
    [state.links, state.children, board, revealBoard],
  );

  const openMove = useCallback(
    (l: MoveLink) => {
      const line = lineThrough(state.links, state.children, l.id);
      const anchor = l.anchor ? state.diagrams.find((d) => d.id === l.anchor) : undefined;
      board.load(
        { start: line.start, moves: line.moves.map(linkToMove) },
        line.index,
        anchor && line.start === anchor.fen ? { kind: 'diagram', diagramId: anchor.id } : { kind: 'move', linkId: l.id },
        anchor?.flipped ? 'black' : undefined,
      );
      revealBoard();
    },
    [state.links, state.children, state.diagrams, board, revealBoard],
  );

  // a move the book's lines couldn't be followed to: play it from wherever the board is
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeFix, setNoticeFix] = useState<LooseMove | null>(null);
  const [fixing, setFixing] = useState<LooseMove | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => {
      setNotice(null);
      setNoticeFix(null);
    }, noticeFix ? 4200 : 2600);
    return () => clearTimeout(t);
  }, [notice, noticeFix]);
  const say = useCallback((text: string, fix: LooseMove | null = null) => {
    setNotice(text);
    setNoticeFix(fix);
  }, []);
  const boardState = board.state;
  const playLoose = useCallback(
    (l: LooseMove) => {
      const text = session.fixOf(l)?.to ?? l.text;
      const r = placeWritten(boardState, text);
      if (!r) {
        // misread, or not a move of this position: the user can say what it is
        setFixing(l);
        return;
      }
      board.go(r.idx);
      board.playLine([{ ...r.move, looseId: l.id }]);
      tick();
      revealBoard();
      say(`Played ${writtenLabel(text)}`, l);
    },
    [boardState, board, revealBoard, session, say],
  );

  const bookLines = useMemo(
    () => ({
      links: state.links,
      children: state.children,
      open: (id: number) => openMove(state.links[id]),
      weighted: state.links.some((l) => l.main) && state.links.some((l) => l.main === false),
    }),
    [state.links, state.children, openMove],
  );

  // keep the board in sync when a diagram is corrected
  const activeFen = activeDiagram?.fen;
  const lastFenRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (activeDiagram && lastFenRef.current && lastFenRef.current !== activeFen && board.state.line.start !== activeFen) openDiagram(activeDiagram);
    lastFenRef.current = activeFen;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFen]);

  // ------------------------------------------------------------- navigation
  const nonce = useRef(0);
  const gotoUnit = useCallback(
    (unit: number, anchor?: string) => {
      if (!isPdf) {
        setChapter(unit);
        initial.current = { index: unit, offset: 0 };
      }
      setTarget({ unit, nonce: ++nonce.current, align: 'start', anchor });
      if (mobile) setLeftOpen(false);
    },
    [isPdf, mobile],
  );

  // ------------------------------------------------------------- read aloud
  const [reading, setReading] = useState(false);
  const posRef = useRef(pos);
  posRef.current = pos;
  const loadSpoken = useCallback(
    async (u: number, fromHere: boolean): Promise<string> => {
      if (isPdf) {
        const page = await state.pdf!.doc.getPage(u + 1);
        const here = fromHere && posRef.current.index === u ? Math.max(0, posRef.current.offset - 0.02) : 0;
        return pdfPageText(await pageText(page), here);
      }
      const root = document.querySelector('.epub-content');
      const scroller = document.querySelector('.epub-scroll');
      if (fromHere && root && scroller) {
        const blocks = htmlBlocks(root);
        const top = scroller.getBoundingClientRect().top + 8;
        const i = blocks.findIndex((b) => b.getBoundingClientRect().bottom > top);
        if (blocks.length) return blocksText(blocks.slice(Math.max(0, i)));
      }
      const { body } = await loadChapter(state.epub!, u);
      const blocks = htmlBlocks(body);
      return blocksText(blocks.length ? blocks : [body]);
    },
    [isPdf, state.pdf, state.epub],
  );

  const showDiagramInBook = useCallback(
    (d: Diagram) => {
      if (!isPdf && chapter !== d.unit) setChapter(d.unit);
      setTarget({ unit: d.unit, rect: d.bbox, nonce: ++nonce.current, diagramId: d.id });
      if (mobile) setSheet('closed');
    },
    [isPdf, chapter, mobile],
  );

  const showInBook = useMemo(() => {
    const link = activeLinkId !== null ? state.links[activeLinkId] : source.kind === 'move' ? state.links[source.linkId] : null;
    if (link) {
      return () => {
        if (!isPdf && chapter !== link.unit) setChapter(link.unit);
        setTarget({ unit: link.unit, rect: link.rects?.[0], nonce: ++nonce.current, linkId: link.id });
        if (mobile) setSheet('half');
      };
    }
    if (anchorDiagram) return () => showDiagramInBook(anchorDiagram);
    return null;
  }, [activeLinkId, source, state.links, anchorDiagram, isPdf, chapter, mobile, showDiagramInBook]);

  const diagramIndex = anchorDiagram ? state.diagrams.findIndex((d) => d.id === anchorDiagram.id) : -1;
  const stepDiagram = useCallback(
    (dir: 1 | -1) => {
      const list = state.diagrams;
      if (!list.length) return;
      let i: number;
      if (diagramIndex >= 0) i = diagramIndex + dir;
      else {
        const cur = isPdf ? pos.index : chapter;
        i = dir > 0 ? list.findIndex((d) => d.unit >= cur) : list.map((d) => d.unit <= cur).lastIndexOf(true);
      }
      const d = list[i];
      if (!d) return;
      openDiagram(d);
      showDiagramInBook(d);
      if (mobile) setSheet('half');
    },
    [state.diagrams, diagramIndex, isPdf, pos.index, chapter, openDiagram, showDiagramInBook, mobile],
  );

  // ------------------------------------------------------------- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing) return;
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case 'ArrowLeft':
          board.go(board.state.idx - 1);
          break;
        case 'ArrowRight':
          board.go(board.state.idx + 1);
          break;
        case 'Home':
          board.go(0);
          break;
        case 'End':
          board.go(board.state.line.moves.length);
          break;
        case 'f':
        case 'F':
          board.flip();
          break;
        case 'e':
        case 'E':
          setEngineOn((v) => !v);
          break;
        case 'n':
        case 'N':
          stepDiagram(1);
          break;
        case 'p':
        case 'P':
          stepDiagram(-1);
          break;
        case 'b':
        case 'B':
          if (mobile) setSheet((s) => (s === 'closed' ? 'half' : 'closed'));
          else setRightOpen((v) => !v);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [board, editing, stepDiagram, mobile]);

  useEffect(() => {
    if (!engineOn) engine.stop();
  }, [engineOn]);

  // ------------------------------------------------------------- labels
  const unitLabel = (u: number) => (isPdf ? `p. ${u + 1}` : `§${u + 1}`);
  const sourceLabel = (() => {
    if (anchorDiagram) {
      const n = diagramIndex + 1;
      return board.state.idx === 0 ? `Diagram ${n} · ${unitLabel(anchorDiagram.unit)}` : `Line from diagram ${n}`;
    }
    if (source.kind === 'move') return `From the text · ${unitLabel(state.links[source.linkId]?.unit ?? 0)}`;
    return 'Analysis board';
  })();

  // ------------------------------------------------------------- bookmarks
  const bookmarkPage = () =>
    setNoteEdit({
      isNew: true,
      bookmark: { id: newBookmarkId(), bookId: book.id, createdAt: Date.now(), unit: isPdf ? pos.index : chapter, offset: isPdf ? pos.offset : 0, note: '' },
    });
  const bookmarkBoard = () => {
    const cur = currentMove?.linkId !== undefined ? state.links[currentMove.linkId] : null;
    const unit = cur?.unit ?? anchorDiagram?.unit ?? (isPdf ? pos.index : chapter);
    const offset = cur?.rects?.[0]?.[1] ?? (anchorDiagram && anchorDiagram.unit === unit ? anchorDiagram.bbox[1] : isPdf && unit === pos.index ? pos.offset : 0);
    const before = board.state.idx > 1 ? board.state.line.moves[board.state.idx - 2].fen : board.state.line.start;
    const moveLabel = currentMove ? `${fenMoveNumber(before)}${fenSide(before) === 'w' ? '.' : '…'}${currentMove.san}` : '';
    const label = [sourceLabel.replace(/ · .*$/, ''), moveLabel].filter(Boolean).join(' · ');
    setNoteEdit({
      isNew: true,
      bookmark: {
        id: newBookmarkId(), bookId: book.id, createdAt: Date.now(), unit, offset: Math.max(0, offset - 0.02), note: '',
        board: saveBoard(board.state, board.fen, label, anchorDiagram?.id),
      },
    });
  };
  const openBookmark = (b: Bookmark) => {
    if (!isPdf) {
      setChapter(b.unit);
      initial.current = { index: b.unit, offset: b.offset };
    }
    setTarget({ unit: b.unit, rect: [0, b.offset, 1, 0], align: 'start', nonce: ++nonce.current });
    if (mobile) setLeftOpen(false);
    const sb = b.board;
    if (!sb) return;
    const bookLine = relinkLine(sb.line, state.links, b.unit);
    const own = sb.own ? { at: sb.own.at, line: relinkLine(sb.own.line, state.links, b.unit) } : null;
    const dg = sb.diagramId ? state.diagrams.find((d) => d.id === sb.diagramId) : undefined;
    const firstLink = bookLine.moves.find((m) => m.linkId !== undefined)?.linkId;
    const src: BoardSource =
      dg && dg.fen.split(' ')[0] === bookLine.start.split(' ')[0]
        ? { kind: 'diagram', diagramId: dg.id }
        : firstLink !== undefined
          ? { kind: 'move', linkId: firstLink }
          : { kind: 'free' };
    board.restore({ book: bookLine, own, onOwn: sb.divergedAt !== null, idx: sb.idx, source: src, orientation: sb.orientation });
    if (mobile) setSheet('half');
    else setRightOpen(true);
  };

  const pageCount = state.scan.total;
  const progressLabel = isPdf ? `${pos.index + 1} / ${pageCount}` : `${chapter + 1} / ${pageCount}`;
  const chapterTitle = !isPdf ? state.epub?.chapters[chapter]?.title : undefined;
  const engineState = useEngineBrief(engineOn);

  const panel = (
    <BoardPanel
      board={board}
      diagram={board.state.idx === 0 ? anchorDiagram : null}
      sourceLabel={sourceLabel}
      engineOn={engineOn}
      onToggleEngine={() => setEngineOn((v) => !v)}
      onEditPosition={anchorDiagram && anchorDiagram.source === 'image' ? () => setEditing(anchorDiagram) : null}
      review={needsReview(anchorDiagram) ? anchorDiagram : null}
      onConfirm={anchorDiagram && anchorDiagram.source === 'image' ? () => void session.confirmDiagram(anchorDiagram) : null}
      onShowInBook={showInBook}
      onPrevDiagram={state.diagrams.length ? () => stepDiagram(-1) : null}
      onNextDiagram={state.diagrams.length ? () => stepDiagram(1) : null}
      compact={mobile}
      book={bookLines}
      onBookmark={bookmarkBoard}
      pgnEvent={`${book.title}, ${sourceLabel.includes('·') ? sourceLabel.split('· ').pop() : unitLabel(isPdf ? pos.index : chapter)}`}
    />
  );

  return (
    <div
      className={`reader ${leftOpen ? 'left-open' : ''} ${rightOpen && !mobile ? 'right-open' : ''} ${mobile ? 'mobile' : ''} sheet-${sheet} settled-${sheetDrag.settled}`}
      style={{
        ['--right-w' as string]: rightW ? `${rightW}px` : undefined,
        // reading typography for EPUB
        ['--read-size' as string]: `${settings.fontSize}px`,
        ['--read-lh' as string]: String(settings.lineHeight),
        ['--read-font' as string]: settings.fontFamily === 'serif' ? 'var(--font-read)' : 'var(--font-ui)',
      }}
    >
      <header className="topbar">
        <button className="icon-btn" onClick={onExit} title="Library" aria-label="Back to library">
          <IconBack />
        </button>
        <button className={`icon-btn ${leftOpen ? 'on' : ''}`} onClick={() => setLeftOpen((v) => !v)} title="Contents & diagrams" aria-label="Toggle contents">
          <IconToc />
        </button>
        <div className="title-block">
          <span className="book-title">{book.title}</span>
          {chapterTitle && <span className="chapter-title">{chapterTitle}</span>}
        </div>
        <div className="topbar-right">
          {!state.scan.complete && state.status === 'ready' && (
            <button className="scan-pill" onClick={() => { setLeftOpen(true); setTab('diagrams'); }} title="Scanning the book for diagrams">
              <span className="spinner" />
              <span className="scan-text">Scanning {Math.round((state.scan.done / Math.max(1, state.scan.total)) * 100)}%</span>
            </button>
          )}
          {isPdf && (
            <div className="zoom">
              <button className="icon-btn" onClick={() => setZoom((z) => Math.max(MIN_ZOOM, +(z - 0.1).toFixed(2)))} aria-label="Zoom out">
                <IconMinus size={16} />
              </button>
              <button className="zoom-val" onClick={() => setZoom(1)} title="Fit width">
                {Math.round(zoom * 100)}%
              </button>
              <button className="icon-btn" onClick={() => setZoom((z) => Math.min(MAX_ZOOM, +(z + 0.1).toFixed(2)))} aria-label="Zoom in">
                <IconPlus size={16} />
              </button>
            </div>
          )}
          {pageInput === null ? (
            <button className="page-indicator" onClick={() => isPdf && setPageInput(String(pos.index + 1))} title={isPdf ? 'Go to page' : undefined}>
              {progressLabel}
            </button>
          ) : (
            <form
              className="page-form"
              onSubmit={(e) => {
                e.preventDefault();
                const n = Number(pageInput);
                if (n >= 1 && n <= pageCount) gotoUnit(n - 1);
                setPageInput(null);
              }}
            >
              <input autoFocus inputMode="numeric" value={pageInput} onChange={(e) => setPageInput(e.target.value)} onBlur={() => setPageInput(null)} aria-label="Page number" />
              <span>/ {pageCount}</span>
            </form>
          )}
          {canReadAloud && state.status === 'ready' && (
            <button
              className={`icon-btn ${reading ? 'on' : ''}`}
              onClick={() => {
                if (!reading) primeSpeech();
                setReading((v) => !v);
              }}
              title={reading ? 'Stop reading aloud' : 'Read aloud'}
              aria-label={reading ? 'Stop reading aloud' : 'Read aloud'}
              aria-pressed={reading}
            >
              <IconSpeaker />
            </button>
          )}
          <button className="icon-btn" onClick={bookmarkPage} title="Bookmark this page" aria-label="Bookmark this page">
            <IconBookmark />
          </button>
          <div className="settings-anchor">
            <button className={`icon-btn ${showSettings ? 'on' : ''}`} data-settings-toggle onClick={() => setShowSettings((v) => !v)} title="Display settings" aria-label="Display settings">
              <IconSliders />
            </button>
            {showSettings && <SettingsMenu format={book.format} onClose={() => setShowSettings(false)} />}
          </div>
          {!mobile && (
            <button className={`icon-btn ${rightOpen ? 'on' : ''}`} onClick={() => setRightOpen((v) => !v)} title="Board (B)" aria-label="Toggle board">
              <IconBoard />
            </button>
          )}
        </div>
      </header>

      <aside className="sidebar" aria-hidden={!leftOpen}>
        {state.status === 'ready' && (
          <Sidebar
            state={state}
            tab={tab}
            onTab={setTab}
            currentUnit={isPdf ? pos.index : chapter}
            activeDiagramId={highlightDiagramId ?? anchorDiagramId}
            onGoto={gotoUnit}
            onDiagram={(d) => {
              openDiagram(d);
              showDiagramInBook(d);
              if (mobile) {
                setLeftOpen(false);
                setSheet('half');
              }
            }}
            onRescan={(u) => session.rescan(u)}
            onClose={() => setLeftOpen(false)}
            bookmarks={bookmarks.list}
            onBookmark={openBookmark}
            onEditBookmark={(b) => setNoteEdit({ bookmark: b, isNew: false })}
          />
        )}
      </aside>
      {mobile && leftOpen && <div className="scrim" onClick={() => setLeftOpen(false)} />}

      {notice && (
        <div className={`toast reader-toast ${noticeFix ? 'with-action' : ''}`} role="status">
          {notice}
          {noticeFix && (
            <button
              className="toast-action"
              onClick={() => {
                setFixing(noticeFix);
                setNotice(null);
                setNoticeFix(null);
              }}
            >
              Wrong move? Fix it
            </button>
          )}
        </div>
      )}
      <main className="content">
        {state.status === 'loading' && (
          <div className="center-msg">
            <span className="spinner big" />
            Opening book…
          </div>
        )}
        {state.status === 'error' && (
          <div className="center-msg">
            <p>Sorry, this book couldn’t be opened.</p>
            <p className="muted">{state.error}</p>
            <button className="btn primary" onClick={onExit}>
              Back to library
            </button>
          </div>
        )}
        {state.status === 'ready' && isPdf && (
          <PdfView
            session={session}
            state={state}
            zoom={zoom}
            onZoom={setZoom}
            initial={initial.current}
            target={target}
            activeLinkId={activeLinkId}
            marks={marks}
            activeDiagramId={highlightDiagramId}
            dim={settings.theme === 'dark' && settings.darkPages}
            autoScroll={settings.autoScroll}
            bottomInset={mobile ? sheetDrag.inset : 0}
            onPosition={onPosition}
            onDiagram={openDiagram}
            onMove={openMove}
            onLooseMove={playLoose}
          />
        )}
        {state.status === 'ready' && !isPdf && (
          <EpubView
            session={session}
            state={state}
            chapter={chapter}
            initialOffset={initial.current.index === chapter ? initial.current.offset : 0}
            target={target}
            activeLinkId={activeLinkId}
            marks={marks}
            activeDiagramId={highlightDiagramId}
            autoScroll={settings.autoScroll}
            bottomInset={mobile ? sheetDrag.inset : 0}
            onChapter={(c) => {
              setChapter(c);
              initial.current = { index: c, offset: 0 };
              onPosition(c, 0);
            }}
            onPosition={onPosition}
            onDiagram={openDiagram}
            onMove={openMove}
            onLooseMove={playLoose}
          />
        )}
        {reading && state.status === 'ready' && (
          <ReadAloud
            unit={isPdf ? pos.index : chapter}
            count={pageCount}
            noun={isPdf ? 'page' : 'chapter'}
            loadText={loadSpoken}
            onTurn={(u) => gotoUnit(u)}
            onClose={() => setReading(false)}
            bottom={mobile ? sheetDrag.inset : 0}
          />
        )}
      </main>

      {!mobile && (
        <aside className="right-panel" aria-hidden={!rightOpen}>
          {panel}
        </aside>
      )}
      {!mobile && <PanelResizer open={rightOpen} width={rightW} onOpen={setRightOpen} onWidth={setRightW} />}

      {mobile && (
        <section className="sheet" aria-label="Board" ref={sheetDrag.ref}>
          <div className="sheet-probe" aria-hidden />
          <button className="sheet-handle" {...sheetDrag.handle} aria-label="Drag or tap to resize the board panel">
            <span className="grabber" />
            <span className="sheet-summary">
              <IconBoard size={16} />
              <span className="sheet-title">{sourceLabel}</span>
              {engineOn && engineState && <span className="eval-pill">{engineState}</span>}
              {sheet === 'full' ? <IconChevronDown size={18} /> : <IconChevronUp size={18} />}
            </span>
          </button>
          {/* always mounted, so opening the sheet costs nothing; out of reach while closed */}
          <div className="sheet-body" inert={sheet === 'closed'}>
            {panel}
          </div>
        </section>
      )}

      {fixing && (
        <FixMoveDialog
          read={session.fixOf(fixing)?.from ?? fixing.text}
          current={session.fixOf(fixing)?.to}
          board={board.state}
          onClose={() => setFixing(null)}
          onSave={(to) => {
            const l = fixing;
            setFixing(null);
            const r = placeWritten(board.state, to);
            if (r) {
              board.go(r.idx);
              board.playLine([{ ...r.move, looseId: l.id }]);
              revealBoard();
            }
            say('Saved. The book’s moves are being read again with your fix.');
            void session.fixMove(l, to);
          }}
          onRemove={
            session.fixOf(fixing)
              ? () => {
                  const l = fixing;
                  setFixing(null);
                  void session.fixMove(l, '');
                }
              : undefined
          }
        />
      )}
      {noteEdit && (
        <NoteDialog
          title={noteEdit.isNew ? (noteEdit.bookmark.board ? 'Save position' : 'Bookmark page') : 'Bookmark'}
          where={[unitLabel(noteEdit.bookmark.unit).replace('p. ', 'Page ').replace('§', 'Section '), noteEdit.bookmark.board?.label].filter(Boolean).join(' · ')}
          fen={noteEdit.bookmark.board?.fen}
          note={noteEdit.bookmark.note}
          onClose={() => setNoteEdit(null)}
          onSave={(note) => {
            void bookmarks.save({ ...noteEdit.bookmark, note });
            setNoteEdit(null);
            say(noteEdit.isNew ? 'Bookmark saved' : 'Note saved');
          }}
          onDelete={
            noteEdit.isNew
              ? undefined
              : () => {
                  void bookmarks.remove(noteEdit.bookmark.id);
                  setNoteEdit(null);
                }
          }
        />
      )}
      {editing && (
        <PositionEditor
          diagram={editing}
          onClose={() => setEditing(null)}
          onSave={async (fen) => {
            const d = { ...editing, fen, sideGuessed: false };
            setEditing(null);
            await session.saveDiagram(d);
            const moves = lineFrom(state.links, state.children, fen, { diagramId: d.id, unit: d.unit }).map(linkToMove);
            board.load({ start: fen, moves }, 0, { kind: 'diagram', diagramId: d.id }, d.flipped ? 'black' : 'white');
          }}
          onReset={async () => {
            const d = editing;
            setEditing(null);
            await session.resetDiagram(d);
          }}
        />
      )}
    </div>
  );
}

function useEngineBrief(on: boolean) {
  const [txt, setTxt] = useState<string | null>(null);
  useEffect(() => {
    if (!on) {
      setTxt(null);
      return;
    }
    return engine.subscribe((s) => setTxt(s.lines[0] ? formatEval(s.lines[0]) : null));
  }, [on]);
  return txt;
}
