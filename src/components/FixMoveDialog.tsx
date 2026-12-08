import { useEffect, useMemo, useRef, useState } from 'react';
import { useBack } from '../lib/back';
import { readWritten, writtenLabel } from '../lib/notation';
import { placeWritten, type BoardState } from '../lib/useBoard';
import { IconClose } from './Icons';

/**
 * Correct a move the book's text was misread for: the user types it as the book prints
 * it, and it is read that way from then on (and played on the board when it can be).
 */
export function FixMoveDialog(props: {
  /** the text as read from the page */
  read: string;
  /** the user's earlier correction, if any */
  current?: string;
  board: BoardState;
  onSave: (to: string) => void;
  onRemove?: () => void;
  onClose: () => void;
}) {
  const guess = useMemo(() => {
    // keep the move number that could be read ("33" from "33J'.:el")
    const m = writtenLabel(props.read).match(/^(\d{1,3})\s*(\.{3}|…|\.)?/);
    return m ? `${m[1]}${m[2] === '.' || !m[2] ? '.' : '...'}` : '';
  }, [props.read]);
  const [text, setText] = useState(props.current ?? guess);
  const ref = useRef<HTMLInputElement>(null);
  useBack(true, props.onClose);
  useEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
  }, []);
  const clean = text.trim();
  // only the move number so far
  const started = !!clean && !/^\d{1,3}\s*(\.+|…)?$/.test(clean);
  const valid = !!clean && !!readWritten(clean);
  const placed = valid ? placeWritten(props.board, clean) : null;
  const submit = () => valid && props.onSave(clean);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal fix-dialog" role="dialog" aria-modal="true" aria-label="Fix this move">
        <header className="modal-head">
          <div>
            <h2>Fix this move</h2>
            <p className="sub">
              The text here was read as <q className="fix-read">{props.read.trim()}</q>. Type the move as the book prints it.
            </p>
          </div>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            <IconClose />
          </button>
        </header>
        <form
          className="fix-body"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            ref={ref}
            className="fix-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="e.g. 33.Re1 or Nf3"
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            aria-label="The move"
          />
          <p className={`fix-status ${!started ? '' : !valid ? 'bad' : placed ? 'ok' : ''}`}>
            {!started
              ? 'Use English letters for the pieces: K, Q, R, B, N.'
              : !valid
                ? 'That doesn’t look like a move.'
                : placed
                  ? `Plays ${placed.move.san} on the board.`
                  : 'Can’t be played from the board’s position, but it will be saved and used when the book’s moves are read.'}
          </p>
        </form>
        <footer className="modal-foot">
          {props.onRemove && (
            <button className="btn ghost danger" onClick={props.onRemove}>
              Undo my fix
            </button>
          )}
          <span className="spacer" />
          <button className="btn ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={submit} disabled={!valid}>
            Save
          </button>
        </footer>
      </div>
    </div>
  );
}
