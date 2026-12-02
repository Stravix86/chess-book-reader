import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type MouseEvent as RMouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { IconBoard } from './Icons';

/*
 * Dragging panels without jank: while a finger or mouse moves, nothing goes through
 * React and nothing is laid out again. The phone sheet only slides (a GPU transform);
 * the desktop panel is resized as an overlay above the page. The reading area is laid
 * out once, when the drag ends.
 */

export type SheetState = 'closed' | 'half' | 'full';

const CLOSED_H = 52;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

interface Sample {
  t: number;
  v: number;
}

function speedOf(samples: Sample[]) {
  const a = samples[0];
  const b = samples[samples.length - 1];
  return a && b && b.t > a.t ? (b.v - a.v) / (b.t - a.t) : 0;
}

/** Keep receiving the pointer's events when it leaves the handle. */
function capture(e: RPointerEvent<HTMLElement>) {
  try {
    e.currentTarget.setPointerCapture(e.pointerId);
  } catch {
    /* a synthetic or already-released pointer: the drag still works while it stays over the handle */
  }
}

function translateY(el: HTMLElement) {
  const t = getComputedStyle(el).transform;
  return t && t !== 'none' ? new DOMMatrixReadOnly(t).m42 : 0;
}

/** The sheet's heights in px, as the stylesheet sets them (a probe in the sheet is sized like the half sheet). */
function measureHeights(el: HTMLElement, full: number): Record<SheetState, number> {
  const probe = el.querySelector<HTMLElement>('.sheet-probe');
  const half = probe?.offsetHeight || Math.min(window.innerHeight * 0.64, window.innerWidth + 150);
  return { closed: CLOSED_H, half, full };
}

/**
 * The mobile board sheet. It is always full height and slides up and down; a drag on
 * its handle moves it with the finger and it settles on closed, half or full (a flick
 * carries it on). A tap, or Enter, steps through the states.
 *
 * The sheet slides over the book; the book is never resized. `inset` is how much of the
 * reading area the sheet covers (so the move being shown can be kept above it), and
 * `settled` lags behind `sheet` while the sheet is still rising, for the spacer that
 * lets the end of the book scroll above the sheet.
 */
export function useSheetDrag(sheet: SheetState, setSheet: (s: SheetState) => void) {
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{
    y0: number;
    off0: number;
    off: number;
    full: number;
    heights: Record<SheetState, number>;
    moved: boolean;
    samples: Sample[];
    frame: number;
  } | null>(null);
  const settleId = useRef(0);
  const [settled, setSettled] = useState(sheet);

  useEffect(() => {
    const order = { closed: 0, half: 1, full: 2 };
    if (order[sheet] <= order[settled]) {
      setSettled(sheet);
      return;
    }
    const t = setTimeout(() => setSettled(sheet), 360);
    return () => clearTimeout(t);
  }, [sheet, settled]);

  const cycle = () => setSheet(sheet === 'closed' ? 'half' : sheet === 'half' ? 'full' : 'closed');

  const place = () => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el) return;
    d.frame = 0;
    el.style.transform = `translate3d(0, ${d.off}px, 0)`;
  };

  const release = (e: RPointerEvent<HTMLElement> | null) => {
    const d = drag.current;
    const el = ref.current;
    drag.current = null;
    if (!d || !el) return;
    if (d.frame) cancelAnimationFrame(d.frame);
    if (!d.moved) {
      el.style.transition = '';
      el.style.transform = '';
      if (e) cycle();
      return;
    }
    // where to come to rest: the nearest stop after the flick carries on a little
    const h = d.full - d.off;
    const speed = -speedOf(d.samples); // px/ms, upwards positive
    const projected = h + speed * 200;
    let target: SheetState = 'closed';
    for (const k of ['closed', 'half', 'full'] as SheetState[])
      if (Math.abs(d.heights[k] - projected) < Math.abs(d.heights[target] - projected)) target = k;
    // Start the settle animation first (it runs off the main thread), then let React
    // catch up: the re-render can't delay or stutter the sheet.
    const from = d.off;
    const to = d.full - d.heights[target];
    const dist = Math.abs(to - from);
    const v = Math.abs(speed);
    const duration = Math.max(160, Math.min(420, v > 0.4 ? (dist / v) * 2.2 : 180 + dist * 0.4));
    el.style.transform = `translate3d(0, ${to}px, 0)`;
    const anim = el.animate([{ transform: `translate3d(0, ${from}px, 0)` }, { transform: `translate3d(0, ${to}px, 0)` }], { duration, easing: EASE });
    const id = ++settleId.current;
    // hand the position back to the stylesheet once the new state is on the page
    const done = () => {
      if (id !== settleId.current || drag.current) return;
      if (!el.closest(`.sheet-${target}`)) {
        requestAnimationFrame(done);
        return;
      }
      el.style.transform = '';
      el.style.transition = '';
    };
    anim.onfinish = done;
    setSheet(target);
  };

  const handle = {
    onPointerDown: (e: RPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const el = ref.current;
      if (!el) return;
      // catch the sheet where it is, even halfway through an animation
      const off0 = translateY(el);
      el.getAnimations().forEach((a) => a.cancel());
      el.style.transition = 'none';
      el.style.transform = `translate3d(0, ${off0}px, 0)`;
      const full = el.offsetHeight;
      drag.current = { y0: e.clientY, off0, off: off0, full, heights: measureHeights(el, full), moved: false, samples: [{ t: e.timeStamp, v: off0 }], frame: 0 };
      capture(e);
    },
    onPointerMove: (e: RPointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d) return;
      const dy = e.clientY - d.y0;
      if (!d.moved && Math.abs(dy) < 5) return;
      d.moved = true;
      let off = d.off0 + dy;
      const max = d.full - CLOSED_H;
      // a little resistance past the ends
      if (off < 0) off = off / 3;
      if (off > max) off = max + (off - max) / 3;
      d.off = off;
      d.samples.push({ t: e.timeStamp, v: off });
      if (d.samples.length > 6) d.samples.shift();
      if (!d.frame) d.frame = requestAnimationFrame(place);
    },
    onPointerUp: (e: RPointerEvent<HTMLElement>) => release(e),
    onPointerCancel: () => release(null),
    // keyboard activation (pointer taps are handled on pointer up)
    onClick: (e: RMouseEvent) => {
      if (e.detail === 0) cycle();
    },
  };

  // how much of the reading area the sheet covers (beyond the closed bar), where it is going
  // (from `settled`, so it changes once the sheet has arrived, not in the release frame)
  const el = ref.current;
  const inset = settled === 'closed' || !el ? 0 : Math.max(0, measureHeights(el, el.offsetHeight)[settled] - CLOSED_H);

  return { ref, handle, settled, inset };
}

const RIGHT_KEY = 'cbr.rightWidth';
const MIN_W = 320;
const maxW = () => Math.min(820, window.innerWidth * 0.62);

export function savedRightWidth(): number | null {
  try {
    const v = Number(localStorage.getItem(RIGHT_KEY));
    return v >= MIN_W ? v : null;
  } catch {
    return null;
  }
}

/**
 * The edge between the reading area and the board panel on wide screens: drag it to
 * resize the panel, drag it to the right edge to hide the panel, and drag the tab at
 * the window's edge to bring it back. A click toggles the panel.
 *
 * While dragging, the panel floats over the page at the dragged width (set straight on
 * the element, every animation frame); the page itself is laid out again only once,
 * when the drag ends.
 */
export function PanelResizer({
  open,
  width,
  onOpen,
  onWidth,
}: {
  open: boolean;
  width: number | null;
  onOpen: (open: boolean) => void;
  onWidth: (w: number) => void;
}) {
  const drag = useRef<{ x0: number; w0: number; w: number; moved: boolean; samples: Sample[]; frame: number; reader: HTMLElement } | null>(null);

  const place = () => {
    const d = drag.current;
    if (!d) return;
    d.frame = 0;
    d.reader.style.setProperty('--drag-w', `${d.w}px`);
  };

  const finish = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.frame) cancelAnimationFrame(d.frame);
    const { reader } = d;
    if (!d.moved) {
      if (commit) onOpen(!open);
      return;
    }
    // switch from the floating panel to the laid-out one in a single frame, without the
    // column animation (the panel is already where it should be)
    reader.dataset.settle = '';
    if (commit) {
      const v = -speedOf(d.samples);
      flushSync(() => {
        if (d.w + v * 200 < MIN_W * 0.6) onOpen(false);
        else {
          const w = Math.round(Math.max(MIN_W, d.w));
          onWidth(w);
          onOpen(true);
          try {
            localStorage.setItem(RIGHT_KEY, String(w));
          } catch {
            /* ignore */
          }
        }
      });
    }
    delete reader.dataset.drag;
    reader.style.removeProperty('--drag-w');
    requestAnimationFrame(() => requestAnimationFrame(() => delete reader.dataset.settle));
  };

  return (
    <div
      className={`panel-resizer ${open ? 'open' : 'closed'}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={open ? 'Drag to resize the board panel' : 'Drag to show the board panel'}
      title={open ? 'Drag to resize · click to hide' : 'Drag or click to show the board'}
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const reader = e.currentTarget.closest<HTMLElement>('.reader');
        if (!reader) return;
        const w0 = open ? (document.querySelector('.right-panel')?.getBoundingClientRect().width ?? width ?? 400) : 0;
        drag.current = { x0: e.clientX, w0, w: w0, moved: false, samples: [{ t: e.timeStamp, v: w0 }], frame: 0, reader };
        capture(e);
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        if (!d.moved) {
          if (Math.abs(d.x0 - e.clientX) < 4) return;
          d.moved = true;
          d.reader.dataset.drag = '';
        }
        d.w = Math.max(0, Math.min(maxW(), d.w0 + d.x0 - e.clientX));
        d.samples.push({ t: e.timeStamp, v: d.w });
        if (d.samples.length > 6) d.samples.shift();
        if (!d.frame) d.frame = requestAnimationFrame(place);
      }}
      onPointerUp={() => finish(true)}
      onPointerCancel={() => finish(false)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(!open);
        }
      }}
      tabIndex={0}
    >
      <span className="grip" />
      {!open && (
        <span className="panel-tab">
          <IconBoard size={16} />
        </span>
      )}
    </div>
  );
}
