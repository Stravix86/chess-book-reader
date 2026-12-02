import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type MouseEvent as RMouseEvent } from 'react';
import { tick } from '../lib/native';
import { flushSync } from 'react-dom';
import { IconBoard } from './Icons';
import { busy } from '../lib/quiet';

/*
 * Dragging panels without jank: while a finger or mouse moves, nothing goes through
 * React and nothing is laid out again. The phone sheet only slides (a GPU transform);
 * the desktop panel is resized as an overlay above the page. The reading area is laid
 * out once, when the drag ends.
 */

export type SheetState = 'closed' | 'half' | 'full';

const CLOSED_H = 52;
/** the stylesheet's own (tap) transition */
const SETTLE_MS = 550;

/*
 * The sheet settles like the iOS dock pill: a spring that starts at the finger's speed,
 * so a flick carries straight on into the settle with no change of pace.
 */
const RESPONSE = 0.42; // s: the spring's period, as iOS describes springs
const DAMPING = 0.84; // < 1: a hint of overshoot
const W0 = (2 * Math.PI) / RESPONSE;
const WD = W0 * Math.sqrt(1 - DAMPING * DAMPING);

/** Offset from the target and velocity after `t` s, starting at `x0` px moving at `v0` px/s. */
function spring(x0: number, v0: number, t: number) {
  const e = Math.exp(-DAMPING * W0 * t);
  const b = (v0 + DAMPING * W0 * x0) / WD;
  const c = Math.cos(WD * t);
  const s = Math.sin(WD * t);
  return {
    x: e * (x0 * c + b * s),
    v: e * ((b * WD - DAMPING * W0 * x0) * c - (x0 * WD + DAMPING * W0 * b) * s),
  };
}

/**
 * Keyframes (one per 60th of a second) for a spring from `from` to `to`, and their
 * duration in ms. Overshoot past `to` is rubber-banded to at most about `give` px, so a
 * hard flick only bounces a little (and never pushes the closed sheet off the screen).
 */
export function springFrames(from: number, to: number, v0: number, give: number) {
  const step = 1 / 60;
  const xs: number[] = [];
  const dir = Math.sign(to - from) || Math.sign(v0) || 1;
  for (let t = 0; t < 1.2; t += step) {
    const { x, v } = spring(from - to, v0, t);
    const over = x * dir;
    xs.push(to + (over > 0 ? rubber(over, give) * dir : x));
    if (t > 0.05 && Math.abs(x) < 0.4 && Math.abs(v) < 8) break;
  }
  xs.push(to);
  return { frames: xs.map((y) => ({ transform: `translate3d(0, ${y}px, 0)` })), duration: (xs.length - 1) * step * 1000 };
}

/** iOS-style rubber banding past an end: the further out, the harder it pulls. */
function rubber(over: number, dim: number) {
  const c = 0.55;
  return (1 - 1 / ((Math.abs(over) * c) / dim + 1)) * dim * Math.sign(over);
}

interface Sample {
  t: number;
  v: number;
}

/** Speed (per ms) over the last ~80 ms of samples; 0 if the pointer stopped before letting go. */
function speedOf(samples: Sample[], now = samples[samples.length - 1]?.t ?? 0) {
  const b = samples[samples.length - 1];
  if (!b || now - b.t > 80) return 0;
  let a = b;
  for (let i = samples.length - 2; i >= 0 && b.t - samples[i].t <= 80; i--) a = samples[i];
  return b.t > a.t ? (b.v - a.v) / (b.t - a.t) : 0;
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
  } | null>(null);
  const settleId = useRef(0);
  const settleMs = useRef(SETTLE_MS);
  const [settled, setSettled] = useState(sheet);

  useEffect(() => {
    const order = { closed: 0, half: 1, full: 2 };
    if (order[sheet] <= order[settled]) {
      setSettled(sheet);
      return;
    }
    const t = setTimeout(() => setSettled(sheet), settleMs.current);
    settleMs.current = SETTLE_MS;
    return () => clearTimeout(t);
  }, [sheet, settled]);

  const cycle = () => setSheet(sheet === 'closed' ? 'half' : sheet === 'half' ? 'full' : 'closed');

  const release = (e: RPointerEvent<HTMLElement> | null) => {
    const d = drag.current;
    const el = ref.current;
    drag.current = null;
    if (!d || !el) return;
    if (!d.moved) {
      el.style.transition = '';
      el.style.transform = '';
      if (e) cycle();
      return;
    }
    // where to come to rest: the nearest stop after the flick carries on a little
    const h = d.full - d.off;
    const speed = -speedOf(d.samples, e?.timeStamp); // px/ms, upwards positive
    const projected = h + speed * 200;
    let target: SheetState = 'closed';
    for (const k of ['closed', 'half', 'full'] as SheetState[])
      if (Math.abs(d.heights[k] - projected) < Math.abs(d.heights[target] - projected)) target = k;
    // Start the settle animation first (it runs off the main thread), then let React
    // catch up: the re-render can't delay or stutter the sheet. The spring starts at the
    // finger's speed (capped, so a wild flick doesn't fling it far past the stop).
    const from = d.off;
    const to = d.full - d.heights[target];
    const v0 = Math.max(-6000, Math.min(6000, -speed * 1000));
    const { frames, duration } = springFrames(from, to, v0, target === 'half' ? 24 : 10);
    settleMs.current = duration;
    busy(duration + 150); // background work waits until the sheet has come to rest
    tick();
    el.style.transform = `translate3d(0, ${to}px, 0)`;
    const anim = el.animate(frames, { duration, easing: 'linear' });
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
      drag.current = { y0: e.clientY, off0, off: off0, full, heights: measureHeights(el, full), moved: false, samples: [{ t: e.timeStamp, v: off0 }] };
      capture(e);
    },
    onPointerMove: (e: RPointerEvent<HTMLElement>) => {
      const d = drag.current;
      const el = ref.current;
      if (!d || !el) return;
      const dy = e.clientY - d.y0;
      if (!d.moved && Math.abs(dy) < 5) return;
      d.moved = true;
      let off = d.off0 + dy;
      const max = d.full - CLOSED_H;
      // resistance past the ends
      if (off < 0) off = rubber(off, d.full * 0.15);
      if (off > max) off = max + rubber(off - max, CLOSED_H * 2);
      d.off = off;
      d.samples.push({ t: e.timeStamp, v: off });
      if (d.samples.length > 12) d.samples.shift();
      // straight onto the sheet, in this frame: browsers already deliver pointer moves
      // once a frame, and waiting for the next one would leave the sheet a frame behind
      el.style.transform = `translate3d(0, ${off}px, 0)`;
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
