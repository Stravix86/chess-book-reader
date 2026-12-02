import { useEffect, useRef, type CSSProperties } from 'react';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Config } from 'chessground/config';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import { BOARD_THEMES, type Settings } from '../lib/settings';

/** The board's squares as an SVG background, in the chosen colours. */
function boardImage(light: string, dark: string) {
  let rects = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if ((x + y) % 2) rects += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" shape-rendering="crispEdges"><rect width="8" height="8" fill="${light}"/><g fill="${dark}">${rects}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const images = new Map<string, string>();
function themeImage(theme: Settings['boardTheme']) {
  let img = images.get(theme);
  if (!img) {
    const t = BOARD_THEMES[theme];
    img = boardImage(t.light, t.dark);
    images.set(theme, img);
  }
  return img;
}

interface Props {
  /** Applied with `api.set` whenever it changes: keep it memoised. */
  config: Config;
  theme: Settings['boardTheme'];
  className?: string;
  /** Receives the chessground api once the board exists (and null when it goes). */
  onApi?: (api: Api | null) => void;
}

/**
 * The lichess board (chessground) as a React component. It owns its DOM: React only
 * passes configuration down.
 */
export function Board({ config, theme, className, onApi }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const api = useRef<Api | null>(null);
  const first = useRef(config);
  const onApiRef = useRef(onApi);
  onApiRef.current = onApi;

  useEffect(() => {
    const node = el.current!;
    const cg = Chessground(node, first.current);
    api.current = cg;
    onApiRef.current?.(cg);
    // chessground measures the board once; follow size changes (panel resize, sheet drag)
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => cg.redrawAll());
    });
    ro.observe(node);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      cg.destroy();
      api.current = null;
      onApiRef.current?.(null);
    };
  }, []);

  useEffect(() => {
    if (api.current && config !== first.current) api.current.set(config);
  }, [config]);

  return (
    <div className={`cg-board-wrap ${className ?? ''}`} style={{ ['--cg-board-image' as string]: themeImage(theme) } as CSSProperties}>
      <div ref={el} className="cg-host" />
    </div>
  );
}

/** Piece image for palettes, chips and thumbnails (the same cburnett set as the board). */
export function pieceSrc(p: string) {
  const key = (p === p.toUpperCase() ? 'w' : 'b') + p.toUpperCase();
  return `${import.meta.env.BASE_URL}pieces/cburnett/${key}.svg`;
}
