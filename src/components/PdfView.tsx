import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Diagram, LineMarks, LooseMove, MoveLink, Rect } from '../types';
import { writtenLabel } from '../lib/notation';
import type { BookSession, SessionState } from '../lib/session';
import { renderPage } from '../lib/pdf';

export interface NavTarget {
  unit: number;
  rect?: Rect;
  nonce: number;
  /** "start" scrolls the unit to the top; default centers the rect */
  align?: 'start' | 'center';
}

interface Props {
  session: BookSession;
  state: SessionState;
  zoom: number;
  /** Pinch-zoom on the page asks for a new zoom (the app itself never zooms). */
  onZoom: (zoom: number) => void;
  initial: { index: number; offset: number };
  target: NavTarget | null;
  activeLinkId: number | null;
  marks: LineMarks;
  activeDiagramId: string | null;
  dim: boolean;
  autoScroll: boolean;
  /** px at the bottom of the reading area covered by the mobile board sheet */
  bottomInset: number;
  onPosition: (page: number, offset: number) => void;
  onDiagram: (d: Diagram) => void;
  onMove: (l: MoveLink) => void;
  /** A move in the text not linked to the book's lines: play it from the board */
  onLooseMove: (l: LooseMove) => void;
}

/** (a stable empty list, so pages without such moves don't redraw) */
const NONE: LooseMove[] = [];
const GAP = 18;
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;
/** iOS Safari leaves canvases above ~16.7M pixels blank; zoomed far in, pages stay below that. */
const MAX_CANVAS_PIXELS = 12e6;
const PAD_TOP = 20;

/** Memoised: moving the board sheet or panel re-renders the reader, not every page. */
export const PdfView = memo(function PdfView(props: Props) {
  const { state, zoom } = props;
  const sizes = state.pdf!.sizes;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [cw, setCw] = useState(0);
  const [viewH, setViewH] = useState(800);
  const [near, setNear] = useState<[number, number]>([0, 2]);
  const posRef = useRef({ page: props.initial.index, offset: props.initial.offset });
  const restored = useRef(false);
  const onPosRef = useRef(props.onPosition);
  onPosRef.current = props.onPosition;
  const [flash, setFlash] = useState<{ unit: number; rect: Rect; nonce: number } | null>(null);
  const insetRef = useRef(props.bottomInset);
  insetRef.current = props.bottomInset;
  /** the height of the part of the reading area not covered by the board sheet */
  const visibleH = (el: HTMLElement) => Math.max(120, el.clientHeight - insetRef.current);

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const ro = new ResizeObserver(() => {
      setCw(el.clientWidth);
      setViewH(el.clientHeight);
    });
    ro.observe(el);
    setCw(el.clientWidth);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const pageW = useMemo(() => {
    const gutter = cw < 640 ? 8 : 32;
    const fit = Math.max(200, Math.min(cw - gutter * 2, 920));
    return Math.round(fit * zoom);
  }, [cw, zoom]);

  const layout = useMemo(() => {
    const tops: number[] = [];
    const heights: number[] = [];
    let y = PAD_TOP;
    for (const s of sizes) {
      const h = Math.round((pageW * s.h) / s.w);
      tops.push(y);
      heights.push(h);
      y += h + GAP;
    }
    return { tops, heights, total: y + 40 };
  }, [sizes, pageW]);

  const pageAt = useCallback(
    (y: number) => {
      const { tops } = layout;
      let lo = 0;
      let hi = tops.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (tops[mid] <= y) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    },
    [layout],
  );

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const pageWRef = useRef(pageW);
  pageWRef.current = pageW;
  const pageAtRef = useRef(pageAt);
  pageAtRef.current = pageAt;

  const scrollToPos = useCallback(
    (page: number, offset: number, behavior: ScrollBehavior = 'auto') => {
      const el = scrollRef.current;
      if (!el || !layout.tops.length) return;
      const p = Math.max(0, Math.min(sizes.length - 1, page));
      el.scrollTo({ top: layout.tops[p] + offset * layout.heights[p] - PAD_TOP, behavior });
    },
    [layout, sizes.length],
  );

  // restore position on first layout and keep it on zoom/resize
  const spaceRef = useRef<HTMLDivElement>(null);
  const pinchAnchor = useRef<{ page: number; fx: number; fy: number; sx: number; sy: number } | null>(null);
  useLayoutEffect(() => {
    if (!cw) return;
    const a = pinchAnchor.current;
    const el = scrollRef.current!;
    if (a) {
      // after a pinch: the point that was under the fingers stays under them
      pinchAnchor.current = null;
      const left = Math.max(0, cw / 2 - pageW / 2) + a.fx * pageW;
      const top = layout.tops[a.page] + a.fy * layout.heights[a.page];
      el.scrollTo({ left: left - a.sx, top: top - a.sy });
    } else scrollToPos(posRef.current.page, posRef.current.offset);
    // swap the pinch's stretched picture for the laid-out pages in the same frame
    const sp = spaceRef.current;
    if (sp) {
      sp.style.transform = '';
      sp.style.transformOrigin = '';
    }
    restored.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageW, cw, scrollToPos]);

  // Pinch to zoom the pages (not the app): while the fingers move the pages are scaled
  // as a picture; when they lift, the pages are laid out at the new zoom.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const onZoomRef = useRef(props.onZoom);
  onZoomRef.current = props.onZoom;
  useEffect(() => {
    const el = scrollRef.current!;
    type P = { d0: number; m0: { x: number; y: number }; m: { x: number; y: number }; ox: number; oy: number; s: number; frame: number };
    let p: P | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = (t: TouchList) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    const draw = () => {
      const sp = spaceRef.current;
      if (!p || !sp) return;
      p.frame = 0;
      sp.style.transformOrigin = `${p.ox}px ${p.oy}px`;
      sp.style.transform = `translate(${p.m.x - p.m0.x}px, ${p.m.y - p.m0.y}px) scale(${p.s})`;
    };
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const m0 = mid(e.touches);
      p = { d0: dist(e.touches) || 1, m0, m: m0, ox: el.scrollLeft + m0.x - r.left, oy: el.scrollTop + m0.y - r.top, s: 1, frame: 0 };
    };
    const move = (e: TouchEvent) => {
      if (!p || e.touches.length !== 2) return;
      e.preventDefault();
      const z0 = zoomRef.current;
      const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (z0 * dist(e.touches)) / p.d0));
      p.s = z / z0;
      p.m = mid(e.touches);
      if (!p.frame) p.frame = requestAnimationFrame(draw);
    };
    const end = (e: TouchEvent) => {
      if (!p || e.touches.length >= 2) return;
      const q = p;
      p = null;
      if (q.frame) cancelAnimationFrame(q.frame);
      const z0 = zoomRef.current;
      const z = Math.round(z0 * q.s * 100) / 100;
      const sp = spaceRef.current;
      if (z === z0 || !sp) {
        if (sp) sp.style.transform = '';
        return;
      }
      // remember where the fingers were, as a point on a page, to keep it there after the relayout
      const lay = layoutRef.current;
      const r = el.getBoundingClientRect();
      const cwNow = el.clientWidth;
      const pw = pageWRef.current;
      const page = pageAtRef.current(q.oy);
      const left = Math.max(0, cwNow / 2 - pw / 2);
      pinchAnchor.current = {
        page,
        fx: (q.ox - left) / pw,
        fy: (q.oy - lay.tops[page]) / lay.heights[page],
        sx: q.m.x - r.left,
        sy: q.m.y - r.top,
      };
      onZoomRef.current(z);
    };
    // Safari's own page zoom
    const gesture = (e: Event) => e.preventDefault();
    el.addEventListener('touchstart', start, { passive: false });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    el.addEventListener('gesturestart', gesture);
    el.addEventListener('gesturechange', gesture);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('gesturestart', gesture);
      el.removeEventListener('gesturechange', gesture);
    };
  }, []);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !restored.current) return;
    const y = el.scrollTop + PAD_TOP;
    const p = pageAt(y + el.clientHeight * 0.25);
    const offset = Math.max(0, Math.min(1, (y - layout.tops[p]) / layout.heights[p]));
    posRef.current = { page: p, offset };
    onPosRef.current(p, offset);
    const first = pageAt(el.scrollTop - el.clientHeight);
    const last = pageAt(el.scrollTop + el.clientHeight * 2);
    setNear((n) => (n[0] === first && n[1] === last ? n : [first, last]));
  }, [pageAt, layout]);

  useEffect(() => {
    const el = scrollRef.current!;
    let raf = 0;
    const h = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(onScroll);
    };
    el.addEventListener('scroll', h, { passive: true });
    onScroll();
    return () => {
      el.removeEventListener('scroll', h);
      cancelAnimationFrame(raf);
    };
  }, [onScroll]);

  // scanning priority follows the reader
  useEffect(() => {
    const vis: number[] = [];
    for (let i = near[0]; i <= near[1]; i++) vis.push(i);
    props.session.prioritize(vis);
  }, [near, props.session]);

  // explicit navigation
  useEffect(() => {
    const t = props.target;
    if (!t) return;
    const el = scrollRef.current!;
    if (t.rect && t.align !== 'start') {
      const top = layout.tops[t.unit] + (t.rect[1] + t.rect[3] / 2) * layout.heights[t.unit] - visibleH(el) * 0.4;
      el.scrollTo({ top, behavior: 'smooth' });
      setFlash({ unit: t.unit, rect: t.rect, nonce: t.nonce });
    } else {
      scrollToPos(t.unit, t.rect ? Math.max(0, t.rect[1] - 0.02) : 0, 'auto');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.target]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [flash]);

  // keep the move being shown on the board in view
  const activeLink = props.activeLinkId !== null ? state.links[props.activeLinkId] : null;
  useEffect(() => {
    if (!props.autoScroll || !activeLink?.rects?.length) return;
    const el = scrollRef.current!;
    const r = activeLink.rects[0];
    const top = layout.tops[activeLink.unit] + r[1] * layout.heights[activeLink.unit];
    const bottom = top + r[3] * layout.heights[activeLink.unit];
    if (top < el.scrollTop + 60 || bottom > el.scrollTop + visibleH(el) - 60) {
      el.scrollTo({ top: top - visibleH(el) * 0.35, behavior: 'smooth' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.activeLinkId]);

  // when the board sheet rises over the page, keep the move it shows above the sheet
  const activeRef = useRef(activeLink);
  activeRef.current = activeLink;
  const prevInset = useRef(props.bottomInset);
  useEffect(() => {
    const grew = props.bottomInset > prevInset.current;
    prevInset.current = props.bottomInset;
    const el = scrollRef.current;
    const l = activeRef.current;
    if (!grew || !el || !l?.rects?.length) return;
    const r = l.rects[0];
    const top = layout.tops[l.unit] + r[1] * layout.heights[l.unit];
    const bottom = top + r[3] * layout.heights[l.unit];
    if (top < el.scrollTop + 40 || bottom > el.scrollTop + visibleH(el) - 40)
      el.scrollTo({ top: top - visibleH(el) * 0.35, behavior: 'smooth' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.bottomInset]);

  const diagramsByPage = useMemo(() => {
    const m = new Map<number, Diagram[]>();
    for (const d of state.diagrams) m.set(d.unit, [...(m.get(d.unit) ?? []), d]);
    return m;
  }, [state.diagrams]);

  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  const renderLo = Math.max(0, near[0]);
  const renderHi = Math.min(sizes.length - 1, near[1]);
  void viewH;

  return (
    <div className={`pdf-scroll ${props.dim ? 'dim' : ''}`} ref={scrollRef}>
      <div className="pdf-canvas-space" ref={spaceRef} style={{ height: layout.total }}>
        {sizes.map((_, i) => {
          const visible = i >= renderLo && i <= renderHi;
          return (
            <div
              key={i}
              className="pdf-page"
              data-page={i}
              style={{ top: layout.tops[i], width: pageW, height: layout.heights[i], left: `max(0px, calc(50% - ${pageW / 2}px))` }}
            >
              {visible ? (
                <PdfPageCanvas session={props.session} state={state} index={i} pixelWidth={Math.min(Math.round(pageW * dpr), Math.floor(Math.sqrt((MAX_CANVAS_PIXELS * sizes[i].w) / sizes[i].h)))} />
              ) : null}
              {visible && (
                <PageOverlay
                  diagrams={diagramsByPage.get(i) ?? []}
                  links={state.linksByUnit.get(i) ?? []}
                  loose={state.looseByUnit.get(i) ?? NONE}
                  activeLinkId={props.activeLinkId}
                  marks={props.marks}
                  activeDiagramId={props.activeDiagramId}
                  onDiagram={props.onDiagram}
                  onMove={props.onMove}
                  onLooseMove={props.onLooseMove}
                  flash={flash && flash.unit === i ? flash : null}
                />
              )}
              <span className="page-num">{i + 1}</span>
            </div>
          );
        })}
      </div>
      <div className="sheet-spacer" />
    </div>
  );
});

const PdfPageCanvas = memo(function PdfPageCanvas({
  state,
  index,
  pixelWidth,
}: {
  session: BookSession;
  state: SessionState;
  index: number;
  pixelWidth: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  // while the reading area is being resized (a panel dragged or animating), the page
  // already drawn is stretched to fit and redrawn sharply once the size settles
  const [width, setWidth] = useState(pixelWidth);
  useEffect(() => {
    if (width === pixelWidth) return;
    const t = setTimeout(() => setWidth(pixelWidth), 220);
    return () => clearTimeout(t);
  }, [pixelWidth, width]);
  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    const doc = state.pdf!.doc;
    const off = document.createElement('canvas');
    (async () => {
      try {
        const page = await doc.getPage(index + 1);
        if (cancelled) return;
        task = await renderPage(page, off, width);
        if (cancelled || !ref.current) return;
        const c = ref.current;
        c.width = off.width;
        c.height = off.height;
        c.getContext('2d')!.drawImage(off, 0, 0);
        off.width = off.height = 0;
        setReady(true);
      } catch {
        /* cancelled or failed */
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [state.pdf, index, width]);
  return (
    <>
      {!ready && <div className="page-skeleton" />}
      <canvas ref={ref} className={`page-canvas ${ready ? 'ready' : ''}`} />
    </>
  );
});

const PageOverlay = memo(function PageOverlay({
  diagrams,
  links,
  loose,
  activeLinkId,
  marks,
  activeDiagramId,
  onDiagram,
  onMove,
  onLooseMove,
  flash,
}: {
  diagrams: Diagram[];
  links: MoveLink[];
  loose: LooseMove[];
  onLooseMove: (l: LooseMove) => void;
  activeLinkId: number | null;
  marks: LineMarks;
  activeDiagramId: string | null;
  onDiagram: (d: Diagram) => void;
  onMove: (l: MoveLink) => void;
  flash: { rect: Rect; nonce: number } | null;
}) {
  const pct = (r: Rect) => ({ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${r[2] * 100}%`, height: `${r[3] * 100}%` });
  return (
    <div className="page-overlay">
      {links.map((l) =>
        (l.rects ?? []).map((r, k) => (
          <button
            key={`${l.id}-${k}`}
            className={`move-hit ${l.main === false ? 'var' : ''} ${activeLinkId === l.id ? 'active' : marks.next === l.id ? 'next' : marks.played.has(l.id) ? 'played' : ''}`}
            style={pct([r[0] - 0.002, r[1], r[2] + 0.004, r[3]])}
            onClick={() => onMove(l)}
            title={`Show ${l.san} on the board${l.main === false ? ' (variation)' : l.main ? ' (main line)' : ''}`}
            aria-label={`Move ${l.san}`}
          />
        )),
      )}
      {loose.map((l) =>
        l.rects.map((r, k) => (
          <button
            key={`${l.id}-${k}`}
            className={`move-hit loose ${marks.looseId === l.id ? 'active' : ''}`}
            style={pct([r[0] - 0.002, r[1], r[2] + 0.004, r[3]])}
            onClick={() => onLooseMove(l)}
            title={`Play ${writtenLabel(l.text)} from the board's position (misread? you can fix it)`}
            aria-label={`Play ${writtenLabel(l.text)} on the board`}
          />
        )),
      )}
      {diagrams.map((d) =>
        d.source === 'fen' ? (
          <button key={d.id} className="move-hit fen" style={pct(d.bbox)} onClick={() => onDiagram(d)} title="Open this FEN on the board" />
        ) : (
          <button
            key={d.id}
            className={`diagram-hit ${activeDiagramId === d.id ? 'active' : ''} ${d.confidence < 0.55 && !d.edited ? 'unsure' : ''}`}
            style={pct(d.bbox)}
            onClick={() => onDiagram(d)}
            aria-label="Open diagram on the board"
            title="Analyze this diagram"
          >
            <span className="diagram-chip">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="M3 9h6V3M9 15h6V9h6M15 21v-6h-6M3 15h6" />
              </svg>
              <span className="chip-label">Analyze</span>
            </span>
          </button>
        ),
      )}
      {flash && <div key={flash.nonce} className="flash" style={pct([flash.rect[0] - 0.01, flash.rect[1] - 0.005, flash.rect[2] + 0.02, flash.rect[3] + 0.01])} />}
    </div>
  );
});
