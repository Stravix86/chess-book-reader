import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { pieceSrc } from './Board';
import type { Bookmark, Diagram } from '../types';
import { needsReview, type SessionState } from '../lib/session';
import type { OutlineItem } from '../lib/pdf';
import type { EpubTocItem } from '../lib/epub';
import { placementToGrid } from '../lib/chess';
import { BOARD_THEMES, useSettings } from '../lib/settings';
import { IconBookmark, IconClose, IconEdit, IconWarn, IconCheck } from './Icons';

interface Props {
  state: SessionState;
  tab: SidebarTab;
  onTab: (t: SidebarTab) => void;
  currentUnit: number;
  activeDiagramId: string | null;
  onGoto: (unit: number, anchor?: string) => void;
  onDiagram: (d: Diagram) => void;
  onRescan: (unit: number) => void;
  onClose: () => void;
  bookmarks: Bookmark[];
  onBookmark: (b: Bookmark) => void;
  onEditBookmark: (b: Bookmark) => void;
}

export type SidebarTab = 'contents' | 'diagrams' | 'notes';

export function Sidebar(props: Props) {
  const { state, tab } = props;
  const imageDiagrams = state.diagrams;
  const isPdf = !!state.pdf;
  return (
    <div className="sidebar-inner">
      <div className="sidebar-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'contents'} className={tab === 'contents' ? 'on' : ''} onClick={() => props.onTab('contents')}>
          Contents
        </button>
        <button role="tab" aria-selected={tab === 'diagrams'} className={tab === 'diagrams' ? 'on' : ''} onClick={() => props.onTab('diagrams')}>
          Diagrams <span className="count">{imageDiagrams.length}</span>
        </button>
        <button role="tab" aria-selected={tab === 'notes'} className={tab === 'notes' ? 'on' : ''} onClick={() => props.onTab('notes')}>
          Bookmarks {props.bookmarks.length > 0 && <span className="count">{props.bookmarks.length}</span>}
        </button>
        <button className="icon-btn sidebar-close" onClick={props.onClose} aria-label="Close sidebar">
          <IconClose />
        </button>
      </div>
      <div className="sidebar-body">
        {tab === 'contents' ? (
          isPdf ? (
            <PdfToc items={state.pdf!.outline} pages={state.pdf!.sizes.length} current={props.currentUnit} onGoto={props.onGoto} />
          ) : (
            <EpubToc items={state.epub!.toc} current={props.currentUnit} onGoto={props.onGoto} />
          )
        ) : tab === 'notes' ? (
          <BookmarkList list={props.bookmarks} isPdf={isPdf} onOpen={props.onBookmark} onEdit={props.onEditBookmark} />
        ) : (
          <DiagramGrid state={state} activeId={props.activeDiagramId} onDiagram={props.onDiagram} onRescan={props.onRescan} isPdf={isPdf} />
        )}
      </div>
    </div>
  );
}

function BookmarkList({
  list,
  isPdf,
  onOpen,
  onEdit,
}: {
  list: Bookmark[];
  isPdf: boolean;
  onOpen: (b: Bookmark) => void;
  onEdit: (b: Bookmark) => void;
}) {
  if (!list.length)
    return (
      <div className="toc-empty">
        <p>No bookmarks yet.</p>
        <p className="hint">
          Tap <IconBookmark size={14} /> at the top to bookmark the page you’re reading, or the same button above the board to save a
          position with a note.
        </p>
      </div>
    );
  return (
    <ul className="bm-list">
      {list.map((b) => (
        <li key={b.id} className="bm-item">
          <button className="bm-open" onClick={() => onOpen(b)}>
            {b.board && (
              <span className="bm-board">
                <MiniBoard fen={b.board.fen} />
              </span>
            )}
            <span className="bm-text">
              <span className="bm-where">
                {isPdf ? `Page ${b.unit + 1}` : `Section ${b.unit + 1}`}
                {b.board && <span className="bm-label"> · {b.board.label}</span>}
              </span>
              {b.note ? <span className="bm-note">{b.note}</span> : <span className="bm-note empty">No note</span>}
            </span>
          </button>
          <button className="icon-btn bm-edit" onClick={() => onEdit(b)} title="Edit note" aria-label="Edit note">
            <IconEdit size={16} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function PdfToc({ items, pages, current, onGoto }: { items: OutlineItem[]; pages: number; current: number; onGoto: (u: number) => void }) {
  if (!items.length)
    return (
      <div className="toc-empty">
        <p>This PDF has no table of contents.</p>
        <div className="page-list">
          {Array.from({ length: pages }, (_, i) => (
            <button key={i} className={`page-pill ${i === current ? 'on' : ''}`} onClick={() => onGoto(i)}>
              {i + 1}
            </button>
          ))}
        </div>
      </div>
    );
  const render = (list: OutlineItem[], depth: number) => (
    <ul className="toc-list">
      {list.map((it, i) => (
        <li key={i}>
          <button className={`toc-item d${Math.min(depth, 3)}`} disabled={it.page === null} onClick={() => it.page !== null && onGoto(it.page)}>
            <span className="toc-title">{it.title}</span>
            {it.page !== null && <span className="toc-page">{it.page + 1}</span>}
          </button>
          {it.items.length > 0 && render(it.items, depth + 1)}
        </li>
      ))}
    </ul>
  );
  return render(items, 0);
}

function EpubToc({ items, current, onGoto }: { items: EpubTocItem[]; current: number; onGoto: (u: number, anchor?: string) => void }) {
  const render = (list: EpubTocItem[], depth: number) => (
    <ul className="toc-list">
      {list.map((it, i) => (
        <li key={i}>
          <button
            className={`toc-item d${Math.min(depth, 3)} ${it.chapter === current && !it.anchor ? 'on' : ''}`}
            disabled={it.chapter < 0}
            onClick={() => onGoto(it.chapter, it.anchor)}
          >
            <span className="toc-title">{it.title}</span>
          </button>
          {it.items.length > 0 && render(it.items, depth + 1)}
        </li>
      ))}
    </ul>
  );
  return render(items, 0);
}

function DiagramGrid({
  state,
  activeId,
  onDiagram,
  onRescan,
  isPdf,
}: {
  state: SessionState;
  activeId: string | null;
  onDiagram: (d: Diagram) => void;
  onRescan: (unit: number) => void;
  isPdf: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [onlyCheck, setOnlyCheck] = useState(false);
  // one callback for every card, so cards whose diagram hasn't changed aren't drawn again
  const latest = useRef({ onDiagram, diagrams: state.diagrams });
  latest.current = { onDiagram, diagrams: state.diagrams };
  const open = useCallback((id: string) => {
    const d = latest.current.diagrams.find((x) => x.id === id);
    if (d) latest.current.onDiagram(d);
  }, []);
  const toCheck = state.diagrams.filter(needsReview).length;
  const unitName = (u: number) => (isPdf ? `Page ${u + 1}` : `Section ${u + 1}`);
  useEffect(() => {
    ref.current?.querySelector('.dg-card.on')?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);
  const { scan } = state;
  return (
    <div className="dg-grid-wrap" ref={ref}>
      {!scan.complete && (
        <div className="scan-note">
          <div className="scan-bar">
            <div style={{ width: `${(scan.done / Math.max(1, scan.total)) * 100}%` }} />
          </div>
          Looking for diagrams… {scan.done} / {scan.total} {isPdf ? 'pages' : 'sections'}
        </div>
      )}
      {state.scanErrors.length > 0 && (
        <div className="scan-errors" role="alert">
          <div className="scan-errors-head">
            <IconWarn size={15} /> {state.scanErrors.length === 1 ? 'One' : state.scanErrors.length} {isPdf ? 'page' : 'section'}
            {state.scanErrors.length === 1 ? '' : 's'} couldn’t be scanned
          </div>
          <ul>
            {state.scanErrors.slice(0, 5).map((e) => (
              <li key={e.unit}>
                <span title={e.error}>{unitName(e.unit)}</span>
                <button className="chip-btn" onClick={() => onRescan(e.unit)}>
                  Try again
                </button>
              </li>
            ))}
          </ul>
          {state.scanErrors.length > 5 && (
            <button className="chip-btn" onClick={() => state.scanErrors.forEach((e) => onRescan(e.unit))}>
              Retry all {state.scanErrors.length}
            </button>
          )}
        </div>
      )}
      {toCheck > 0 && (
        <div className="check-bar">
          <span>
            <IconWarn size={14} /> {toCheck} to check
          </span>
          <label className="check">
            <input type="checkbox" checked={onlyCheck} onChange={(e) => setOnlyCheck(e.target.checked)} />
            Show only these
          </label>
        </div>
      )}
      {scan.complete && state.diagrams.length === 0 && (
        <div className="toc-empty">
          <p>No diagrams were found in this book.</p>
          <p className="hint">You can still analyse any position: use the board panel to set one up.</p>
        </div>
      )}
      <div className="dg-grid">
        {state.diagrams.map((d, i) =>
          onlyCheck && !needsReview(d) ? null : (
            <DiagramCard
              key={d.id}
              id={d.id}
              n={i + 1}
              where={isPdf ? `p. ${d.unit + 1}` : `§${d.unit + 1}`}
              thumb={d.thumb}
              fen={d.fen}
              badge={d.edited ? 'edited' : d.reviewed ? 'reviewed' : d.source === 'fen' ? 'fen' : needsReview(d) ? 'check' : null}
              active={d.id === activeId}
              onOpen={open}
            />
          ),
        )}
      </div>
    </div>
  );
}

/**
 * One diagram in the list. Its props are plain values, so it is drawn again only when
 * something it shows has changed (not every time the scanner adds a page).
 */
const DiagramCard = memo(function DiagramCard(p: {
  id: string;
  n: number;
  where: string;
  thumb?: string;
  fen: string;
  badge: 'edited' | 'reviewed' | 'fen' | 'check' | null;
  active: boolean;
  onOpen: (id: string) => void;
}) {
  return (
    <button className={`dg-card ${p.active ? 'on' : ''}`} onClick={() => p.onOpen(p.id)}>
      <div className="dg-thumb">{p.thumb ? <img src={p.thumb} alt="" loading="lazy" /> : <MiniBoard fen={p.fen} />}</div>
      <div className="dg-meta">
        <span>
          #{p.n} · {p.where}
        </span>
        {p.badge === 'edited' || p.badge === 'reviewed' ? (
          <span className="badge ok" title={p.badge === 'edited' ? 'Corrected by you' : 'Checked by you'}>
            <IconCheck size={12} />
          </span>
        ) : p.badge === 'fen' ? (
          <span className="badge">FEN</span>
        ) : p.badge === 'check' ? (
          <span className="badge warn" title="The scan is uncertain — check it against the book">
            <IconWarn size={12} /> Check
          </span>
        ) : null}
      </div>
    </button>
  );
});

export function MiniBoard({ fen, size }: { fen: string; size?: number }) {
  const settings = useSettings();
  const theme = BOARD_THEMES[settings.boardTheme];
  const g = placementToGrid(fen);
  return (
    <div className="mini-board" style={size ? { width: size, height: size } : undefined}>
      {g.flatMap((row, r) =>
        row.map((p, c) => {
          return (
            <div key={`${r}${c}`} style={{ background: (r + c) % 2 ? theme.dark : theme.light }}>
              {p && <img src={pieceSrc(p)} alt="" draggable={false} loading="lazy" />}
            </div>
          );
        }),
      )}
    </div>
  );
}
