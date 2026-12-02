import { useEffect, useRef } from 'react';

/*
 * The Android back button (and back gesture), as native apps handle it: it closes
 * whatever was opened last (a menu, the position editor, the contents drawer, the board
 * sheet), then leaves the book for the library, then leaves the app.
 *
 * Components register a handler while something they own is open; the most recent one
 * runs first.
 */

const stack: { run: () => void }[] = [];

/** While `active`, the back button runs `handler` (before anything registered earlier). */
export function useBack(active: boolean, handler: () => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!active) return;
    const entry = { run: () => latest.current() };
    stack.push(entry);
    return () => {
      const i = stack.lastIndexOf(entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [active]);
}

/** Run the most recent handler; false when nothing is open (the app should go to the background). */
export function goBack(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.run();
  return true;
}
