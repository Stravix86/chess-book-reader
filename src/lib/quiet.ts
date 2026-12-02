/**
 * When the user is touching the app (dragging the board sheet or panel, pinching or
 * scrolling the book, moving pieces, stepping through moves), background work waits:
 * the diagram scanner's page rendering and pixel reads run on the main thread, the same
 * thread every drag and animation needs.
 *
 * `quiet()` resolves once nothing has happened for a moment. Long gestures hold it
 * until they end; anything else (a scroll, a key, a move animation) holds it briefly.
 */

/** how long after the last activity background work may resume */
const SETTLE_MS = 450;
/** a pointer that is down but hasn't moved for this long (a resting finger) no longer holds */
const STILL_MS = 2500;

let last = 0;
let until = 0;
const down = new Set<number>();

const now = () => performance.now();

/** Something is happening right now (and the screen may keep moving for `ms`). */
export function busy(ms = SETTLE_MS) {
  const t = now();
  last = t;
  until = Math.max(until, t + ms);
}

export function isBusy() {
  const t = now();
  return t < until || (down.size > 0 && t - last < STILL_MS);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const idleCallback = () =>
  new Promise<void>((r) => ('requestIdleCallback' in window ? requestIdleCallback(() => r(), { timeout: 300 }) : setTimeout(r, 16)));

/** Resolves when the user has left the app alone for a moment (and the browser is idle). */
export async function quiet() {
  for (;;) {
    while (isBusy()) await sleep(Math.max(60, Math.min(250, until - now())));
    await idleCallback();
    if (!isBusy()) return;
  }
}

let installed = false;

/** Watch the whole page for gestures (called once at start-up). */
export function watchActivity() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const opts = { capture: true, passive: true } as const;
  window.addEventListener(
    'pointerdown',
    (e) => {
      down.add(e.pointerId);
      busy();
    },
    opts,
  );
  window.addEventListener(
    'pointermove',
    (e) => {
      if (down.size || e.pointerType === 'touch') busy();
    },
    opts,
  );
  const up = (e: PointerEvent) => {
    down.delete(e.pointerId);
    busy();
  };
  window.addEventListener('pointerup', up, opts);
  window.addEventListener('pointercancel', up, opts);
  window.addEventListener('blur', () => down.clear());
  // scroll events don't bubble, but a capturing listener on the document sees them all
  document.addEventListener('scroll', () => busy(), opts);
  window.addEventListener('wheel', () => busy(), opts);
  window.addEventListener('touchmove', () => busy(), opts);
  window.addEventListener('keydown', () => busy(), opts);
}
