import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Diagram, LineMarks, LooseMove, MoveLink } from '../types';
import { epubTextStream, type BookSession, type SessionState } from '../lib/session';
import { loadChapter } from '../lib/epub';
import type { NavTarget } from './PdfView';
import { IconBack, IconNext } from './Icons';

interface Props {
  session: BookSession;
  state: SessionState;
  chapter: number;
  initialOffset: number;
  target: (NavTarget & { anchor?: string; linkId?: number; diagramId?: string }) | null;
  activeLinkId: number | null;
  marks: LineMarks;
  activeDiagramId: string | null;
  autoScroll: boolean;
  /** px at the bottom of the reading area covered by the mobile board sheet */
  bottomInset: number;
  onChapter: (c: number, offset?: number) => void;
  onPosition: (c: number, offset: number) => void;
  onDiagram: (d: Diagram) => void;
  onMove: (l: MoveLink) => void;
  /** A move in the text not linked to the book's lines: play it from the board */
  onLooseMove: (l: LooseMove) => void;
}

export function EpubView(props: Props) {
  const { state, chapter } = props;
  const epub = state.epub!;
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const pendingOffset = useRef<number>(props.initialOffset);
  const hits = state.epubHits.get(chapter);
  const chapterDiagrams = state.diagrams.filter((d) => d.unit === chapter);
  const diagramKey = chapterDiagrams.map((d) => d.id + d.fen).join('|');
  const onPosRef = useRef(props.onPosition);
  onPosRef.current = props.onPosition;
  const insetRef = useRef(props.bottomInset);
  insetRef.current = props.bottomInset;

  /** Is `el` well inside the part of the reading area the board sheet leaves uncovered? */
  const inView = (el: Element, margin: number) => {
    const r = el.getBoundingClientRect();
    const b = scrollRef.current!.getBoundingClientRect();
    return r.top >= b.top + margin && r.bottom <= b.bottom - insetRef.current - margin;
  };
  /** Scroll `el` to a third of the way down the uncovered part. */
  const reveal = (el: Element) => {
    const box = scrollRef.current!;
    const r = el.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    const visible = Math.max(120, b.height - insetRef.current);
    box.scrollTo({ top: box.scrollTop + r.top - b.top - visible * 0.35, behavior: 'smooth' });
  };

  // Build the chapter DOM: sanitized HTML + clickable moves + diagram overlays
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    if (contentRef.current) delete contentRef.current.dataset.chapter;
    setError(null);
    (async () => {
      try {
        const { body } = await loadChapter(epub, chapter);
        const diagrams = await props.session.chapterDiagrams(chapter);
        if (cancelled) return;
        decorateMoves(body, hits ?? [], chapter);
        decorateDiagrams(body, diagrams);
        const el = contentRef.current!;
        el.replaceChildren(...Array.from(body.childNodes));
        el.dataset.chapter = String(chapter);
        setVersion((v) => v + 1);
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setError((e as Error).message);
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epub, chapter, hits, diagramKey]);

  // restore scroll position once content is in
  useLayoutEffect(() => {
    if (loading) return;
    const el = scrollRef.current!;
    const off = pendingOffset.current;
    if (off >= 0) {
      requestAnimationFrame(() => {
        el.scrollTop = off * Math.max(0, el.scrollHeight - el.clientHeight);
      });
      pendingOffset.current = -1;
    }
  }, [loading, version]);

  useEffect(() => {
    pendingOffset.current = 0;
  }, [chapter]);

  useEffect(() => {
    const el = scrollRef.current!;
    let raf = 0;
    const h = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const max = Math.max(1, el.scrollHeight - el.clientHeight);
        onPosRef.current(chapter, Math.min(1, el.scrollTop / max));
      });
    };
    el.addEventListener('scroll', h, { passive: true });
    return () => el.removeEventListener('scroll', h);
  }, [chapter]);

  // active highlights
  useEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    root.querySelectorAll('.mv.active, .mv.played, .mv.next').forEach((n) => n.classList.remove('active', 'played', 'next'));
    for (const id of props.marks.played) root.querySelectorAll(`.mv[data-link="${id}"]`).forEach((n) => n.classList.add('played'));
    if (props.marks.next !== null) root.querySelectorAll(`.mv[data-link="${props.marks.next}"]`).forEach((n) => n.classList.add('next'));
    if (props.marks.looseId) root.querySelector(`.mv[data-loose="${CSS.escape(props.marks.looseId)}"]`)?.classList.add('active');
    root.querySelectorAll('.dg-wrap.active').forEach((n) => n.classList.remove('active'));
    if (props.activeLinkId !== null) {
      const els = root.querySelectorAll(`.mv[data-link="${props.activeLinkId}"]`);
      els.forEach((n) => n.classList.add('active'));
      const first = els[0] as HTMLElement | undefined;
      if (first && props.autoScroll && !inView(first, 50)) reveal(first);
    }
    if (props.activeDiagramId) root.querySelector(`.dg-wrap[data-diagram="${props.activeDiagramId}"]`)?.classList.add('active');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.activeLinkId, props.activeDiagramId, props.marks, version]);

  // when the board sheet rises over the text, keep the move it shows above the sheet
  const prevInset = useRef(props.bottomInset);
  useEffect(() => {
    const grew = props.bottomInset > prevInset.current;
    prevInset.current = props.bottomInset;
    const el = contentRef.current?.querySelector('.mv.active');
    if (grew && el && !inView(el, 40)) reveal(el);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.bottomInset]);

  // navigation targets inside this chapter
  useEffect(() => {
    const t = props.target;
    if (!t || t.unit !== chapter || loading) return;
    const root = contentRef.current!;
    let el: Element | null = null;
    if (t.linkId !== undefined) el = root.querySelector(`.mv[data-link="${t.linkId}"]`);
    else if (t.diagramId) el = root.querySelector(`[data-diagram="${t.diagramId}"]`);
    else if (t.anchor) el = root.querySelector(`#${CSS.escape(t.anchor)}`);
    if (el) {
      if (t.align === 'start') el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      else reveal(el);
      if (t.align !== 'start') {
        el.classList.remove('flash-el');
        void (el as HTMLElement).offsetWidth;
        el.classList.add('flash-el');
      }
    } else if (t.align === 'start') scrollRef.current!.scrollTop = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.target, loading, version]);

  const onClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const mv = t.closest('[data-link]');
    if (mv) {
      e.preventDefault();
      const l = state.links[Number(mv.getAttribute('data-link'))];
      if (l) props.onMove(l);
      return;
    }
    const lm = t.closest('[data-loose]');
    if (lm) {
      e.preventDefault();
      props.onLooseMove({ id: lm.getAttribute('data-loose') ?? '', unit: chapter, rects: [], text: lm.textContent ?? '' });
      return;
    }
    const dg = t.closest('[data-diagram]');
    if (dg) {
      e.preventDefault();
      const d = state.diagrams.find((x) => x.id === dg.getAttribute('data-diagram'));
      if (d) props.onDiagram(d);
      return;
    }
    const a = t.closest('a[data-internal]');
    if (a) {
      e.preventDefault();
      const [path] = a.getAttribute('data-internal')!.split('#');
      const idx = epub.chapters.findIndex((c) => c.href === path);
      if (idx >= 0) props.onChapter(idx);
    }
  };

  const ch = epub.chapters[chapter];
  return (
    <div className="epub-scroll" ref={scrollRef}>
      <article className="epub-article">
        {loading && (
          <div className="epub-loading">
            <div className="skeleton-line w60" />
            <div className="skeleton-line" />
            <div className="skeleton-line" />
            <div className="skeleton-line w80" />
          </div>
        )}
        {error && <p className="error-text">Could not load this section: {error}</p>}
        <div className="epub-content" ref={contentRef} onClick={onClick} aria-label={ch?.title} />
        <nav className="chapter-nav">
          <button className="btn ghost" disabled={chapter === 0} onClick={() => props.onChapter(chapter - 1, 1)}>
            <IconBack size={16} /> Previous
          </button>
          <span className="chapter-count">
            {chapter + 1} / {epub.chapters.length}
          </span>
          <button className="btn ghost" disabled={chapter >= epub.chapters.length - 1} onClick={() => props.onChapter(chapter + 1, 0)}>
            Next <IconNext size={16} />
          </button>
        </nav>
      </article>
      <div className="sheet-spacer" />
    </div>
  );
}

function decorateMoves(body: HTMLElement, hits: { start: number; end: number; linkId?: number; fen?: string; loose?: true }[], chapter: number) {
  if (!hits.length) return;
  const stream = epubTextStream(body);
  const texts = stream.items.filter((i): i is { kind: 'text'; text: string; start: number; node: Text } => i.kind === 'text' && !!i.node);
  // fen hits are numbered in order (must match the session's numbering)
  let fenN = 0;
  const numbered = hits.map((h) => ({ ...h, fenId: h.fen ? `f${chapter}-${fenN++}` : undefined }));
  // wrap from the end so earlier offsets stay valid
  for (const h of [...numbered].sort((a, b) => b.start - a.start)) {
    for (let k = texts.length - 1; k >= 0; k--) {
      const t = texts[k];
      const s = t.start;
      const e = s + t.text.length;
      if (e <= h.start || s >= h.end) continue;
      const a = Math.max(h.start, s) - s;
      const b = Math.min(h.end, e) - s;
      const node = t.node;
      if (!node.parentNode || b > node.data.length) continue;
      const range = document.createRange();
      range.setStart(node, a);
      range.setEnd(node, b);
      const span = document.createElement('span');
      if (h.linkId !== undefined) {
        span.className = 'mv';
        span.setAttribute('data-link', String(h.linkId));
        span.setAttribute('role', 'button');
        span.setAttribute('tabindex', '0');
      } else if (h.loose) {
        span.className = 'mv loose';
        span.setAttribute('data-loose', `${chapter}-${h.start}`);
        span.setAttribute('role', 'button');
        span.setAttribute('tabindex', '0');
        span.title = 'Play this move from the board’s position';
      } else {
        span.className = 'mv fen';
        span.setAttribute('data-diagram', h.fenId!);
      }
      try {
        range.surroundContents(span);
      } catch {
        /* ignore odd ranges */
      }
    }
  }
}

function decorateDiagrams(body: HTMLElement, diagrams: Diagram[]) {
  for (const img of Array.from(body.querySelectorAll('img[data-src-key]'))) {
    const path = img.getAttribute('data-src-key');
    const ds = diagrams.filter((d) => d.img === path);
    if (!ds.length) continue;
    const wrap = document.createElement('span');
    wrap.className = 'dg-wrap';
    wrap.setAttribute('data-diagram', ds[0].id);
    img.replaceWith(wrap);
    wrap.appendChild(img);
    for (const d of ds) {
      const hit = document.createElement('span');
      hit.className = `dg-hit ${d.confidence < 0.55 && !d.edited ? 'unsure' : ''}`;
      hit.setAttribute('data-diagram', d.id);
      hit.style.left = `${d.bbox[0] * 100}%`;
      hit.style.top = `${d.bbox[1] * 100}%`;
      hit.style.width = `${d.bbox[2] * 100}%`;
      hit.style.height = `${d.bbox[3] * 100}%`;
      hit.innerHTML =
        '<span class="diagram-chip"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h6V3M9 15h6V9h6M15 21v-6h-6M3 15h6"/></svg><span class="chip-label">Analyze</span></span>';
      hit.title = 'Analyze this diagram';
      wrap.appendChild(hit);
    }
  }
}
