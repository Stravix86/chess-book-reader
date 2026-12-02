import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { Api } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { Key } from 'chessground/types';
import { Board, pieceSrc } from './Board';
import type { Diagram } from '../types';
import { buildFen, emptyGrid, flipGrid, gridToPlacement, inferCastling, placementToGrid, positionProblems, START_FEN, fenSide, type Grid } from '../lib/chess';
import { useSettings } from '../lib/settings';
import { IconClose, IconFlip, IconMove, IconTrash, IconUndo, IconWarn, IconCheck } from './Icons';

interface Props {
  diagram: Diagram;
  onSave: (fen: string) => void;
  onReset: () => void;
  onClose: () => void;
}

const TOOLS = ['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p'];

function sqToRc(sq: string): [number, number] {
  return [8 - Number(sq[1]), sq.charCodeAt(0) - 97];
}

export function PositionEditor({ diagram, onSave, onReset, onClose }: Props) {
  const settings = useSettings();
  const [grid, setGrid] = useState<Grid>(() => placementToGrid(diagram.fen));
  const [side, setSide] = useState<'w' | 'b'>(fenSide(diagram.fen));
  // 'move' drags pieces around; a piece letter or 'x' (eraser) is applied by tapping squares
  const [tool, setTool] = useState<string>('move');
  const [castling, setCastling] = useState<string>(() => diagram.fen.split(' ')[2] ?? '-');
  const [castleTouched, setCastleTouched] = useState(false);
  const moveNo = Number(diagram.fen.split(' ')[5]) || 1;

  const placement = gridToPlacement(grid);
  useEffect(() => {
    if (!castleTouched) setCastling(inferCastling(grid));
  }, [grid, castleTouched]);
  const fen = buildFen(placement, side, moveNo, castlingValid(grid, castling));
  const problems = useMemo(() => positionProblems(fen), [fen]);
  const doubts = diagram.doubts ?? [];
  const custom = useMemo(() => new Map<Key, string>(doubts.map((d) => [d.sq as Key, 'doubt'])), [doubts]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const setSq = (sq: string, v: string) => {
    const [r, c] = sqToRc(sq);
    setGrid((g) => {
      const n = g.map((row) => [...row]);
      n[r][c] = v;
      return n;
    });
  };

  // ---- the board (chessground in free-edit mode, like the lichess board editor)
  const cg = useRef<Api | null>(null);
  const onChange = useCallback(() => {
    if (cg.current) setGrid(placementToGrid(cg.current.getFen()));
  }, []);
  const moving = tool === 'move';
  const config = useMemo<Config>(
    () => ({
      fen: placement,
      orientation: 'white',
      coordinates: true,
      animation: { enabled: false },
      highlight: { lastMove: false, check: false, custom },
      movable: { free: true, color: moving ? 'both' : undefined, showDests: false },
      draggable: { enabled: moving, deleteOnDropOff: true },
      selectable: { enabled: moving },
      premovable: { enabled: false },
      drawable: { enabled: false },
      events: { change: onChange },
    }),
    [placement, custom, moving, onChange],
  );

  const onBoardPointer = (e: PointerEvent) => {
    if (moving || !cg.current) return;
    const key = cg.current.getKeyAtDomPos([e.clientX, e.clientY]);
    if (!key) return;
    const [r, c] = sqToRc(key);
    if (tool === 'x') setSq(key, '');
    else setSq(key, grid[r][c] === tool ? '' : tool);
  };

  const toggleCastle = (ch: string) => {
    setCastleTouched(true);
    const cur = castling === '-' ? '' : castling;
    const next = cur.includes(ch) ? cur.replace(ch, '') : 'KQkq'.split('').filter((x) => x === ch || cur.includes(x)).join('');
    setCastling(next || '-');
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal editor" role="dialog" aria-modal="true" aria-label="Edit position">
        <header className="modal-head">
          <div>
            <h2>Check the position</h2>
            <p className="sub">Compare with the book and fix any squares that were read wrongly. Your corrections are saved with the book.</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </header>
        <div className="editor-body">
          <div className="editor-ref">
            <div className="editor-label">In the book</div>
            {diagram.thumb ? <img src={diagram.thumb} alt="Diagram from the book" /> : <div className="no-thumb">No image</div>}
            {diagram.caption && <p className="caption">“{diagram.caption}”</p>}
          </div>
          <div className="editor-board">
            <div className="editor-label">On the board</div>
            <div className={`editor-cg ${moving ? '' : 'placing'}`} onPointerDown={onBoardPointer}>
              <Board config={config} theme={settings.boardTheme} onApi={(a) => (cg.current = a)} />
            </div>
            <div className="palette" role="toolbar" aria-label="Pieces">
              <button className={`pal tool ${moving ? 'on' : ''}`} onClick={() => setTool('move')} title="Move pieces (drag them; drag off the board to remove)">
                <IconMove />
              </button>
              {TOOLS.map((t) => {
                const key = (t === t.toUpperCase() ? 'w' : 'b') + t.toUpperCase();
                return (
                  <button key={t} className={`pal ${tool === t ? 'on' : ''}`} onClick={() => setTool(tool === t ? 'move' : t)} title={`Place ${key}`}>
                    <img src={pieceSrc(t)} alt={key} draggable={false} />
                  </button>
                );
              })}
              <button className={`pal eraser ${tool === 'x' ? 'on' : ''}`} onClick={() => setTool('x')} title="Eraser">
                <IconTrash />
              </button>
            </div>
            <p className="hint small">
              {moving
                ? 'Drag pieces to move them, or off the board to remove them. Pick a piece below to place it by tapping squares.'
                : 'Tap squares to place the piece (tap it again to remove). Pick ✥ to go back to dragging.'}
            </p>
          </div>
          <div className="editor-side">
            {doubts.length > 0 && (
              <div className="field">
                <span className="field-label">Squares to check</span>
                <ul className="doubt-list">
                  {doubts.map((d) => {
                    const [r, c] = sqToRc(d.sq);
                    const cur = grid[r][c];
                    return (
                      <li key={d.sq}>
                        <span className="doubt-sq">{d.sq}</span>
                        <PieceChip p={cur} on onClick={() => undefined} />
                        <span className="doubt-or">or</span>
                        {[...new Set([d.label, ...d.alternatives])]
                          .filter((p) => p !== cur)
                          .slice(0, 3)
                          .map((p) => (
                            <PieceChip key={p || 'empty'} p={p} onClick={() => setSq(d.sq, p)} />
                          ))}
                      </li>
                    );
                  })}
                </ul>
                <p className="hint small">Outlined on the board. Tap a choice to change that square.</p>
              </div>
            )}
            <div className="field">
              <span className="field-label">Side to move</span>
              <div className="segmented">
                <button className={side === 'w' ? 'on' : ''} onClick={() => setSide('w')}>
                  <span className="turn-dot w" /> White
                </button>
                <button className={side === 'b' ? 'on' : ''} onClick={() => setSide('b')}>
                  <span className="turn-dot b" /> Black
                </button>
              </div>
            </div>
            <div className="field">
              <span className="field-label">Castling</span>
              <div className="castle-row">
                {[
                  ['K', 'White O-O'],
                  ['Q', 'White O-O-O'],
                  ['k', 'Black O-O'],
                  ['q', 'Black O-O-O'],
                ].map(([ch, label]) => (
                  <label key={ch} className="check">
                    <input type="checkbox" checked={castling.includes(ch)} onChange={() => toggleCastle(ch)} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <div className="field">
              <span className="field-label">Tools</span>
              <div className="tool-row">
                <button className="btn ghost sm" onClick={() => setGrid((g) => flipGrid(g))} title="Use when the book shows the board from Black's side">
                  <IconFlip size={16} /> Rotate 180°
                </button>
                <button className="btn ghost sm" onClick={() => setGrid(emptyGrid())}>
                  <IconTrash size={16} /> Clear
                </button>
                <button className="btn ghost sm" onClick={() => setGrid(placementToGrid(START_FEN))}>
                  Start position
                </button>
                <button
                  className="btn ghost sm"
                  onClick={() => {
                    setGrid(placementToGrid(diagram.detectedFen));
                    setSide(fenSide(diagram.detectedFen));
                    setCastleTouched(false);
                  }}
                >
                  <IconUndo size={16} /> As detected
                </button>
              </div>
            </div>
            <div className={`validation ${problems.length ? 'bad' : 'good'}`}>
              {problems.length ? (
                <>
                  <IconWarn size={16} /> {problems.join(' · ')}
                </>
              ) : (
                <>
                  <IconCheck size={16} /> Legal position
                </>
              )}
            </div>
          </div>
        </div>
        <footer className="modal-foot">
          {diagram.edited && (
            <button className="btn ghost danger" onClick={onReset}>
              Discard my corrections
            </button>
          )}
          <span className="spacer" />
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => onSave(fen)} disabled={problems.some((p) => /king/i.test(p))}>
            Save position
          </button>
        </footer>
      </div>
    </div>
  );
}

function castlingValid(g: Grid, c: string) {
  let s = '';
  for (const ch of c === '-' ? '' : c) {
    if (ch === 'K' && g[7][4] === 'K' && g[7][7] === 'R') s += ch;
    if (ch === 'Q' && g[7][4] === 'K' && g[7][0] === 'R') s += ch;
    if (ch === 'k' && g[0][4] === 'k' && g[0][7] === 'r') s += ch;
    if (ch === 'q' && g[0][4] === 'k' && g[0][0] === 'r') s += ch;
  }
  return s || '-';
}

function PieceChip({ p, on, onClick }: { p: string; on?: boolean; onClick: () => void }) {
  if (!p)
    return (
      <button className={`piece-chip empty ${on ? 'on' : ''}`} onClick={onClick} disabled={on} title="Empty square">
        empty
      </button>
    );
  const key = (p === p.toUpperCase() ? 'w' : 'b') + p.toUpperCase();
  return (
    <button className={`piece-chip ${on ? 'on' : ''}`} onClick={onClick} disabled={on} title={on ? `Now: ${key}` : `Make it ${key}`}>
      <img src={pieceSrc(p)} alt={key} draggable={false} />
    </button>
  );
}
