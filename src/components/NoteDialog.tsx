import { useEffect, useRef, useState } from 'react';
import { useBack } from '../lib/back';
import { MiniBoard } from './Sidebar';
import { IconClose } from './Icons';

/** Add or edit a bookmark's note. */
export function NoteDialog(props: {
  title: string;
  /** where the bookmark is: "Page 27", "Line from diagram 12 · 21.♘g1" */
  where: string;
  fen?: string;
  note: string;
  onSave: (note: string) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState(props.note);
  const ref = useRef<HTMLTextAreaElement>(null);
  useBack(true, props.onClose);
  useEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal note-dialog" role="dialog" aria-modal="true" aria-label={props.title}>
        <header className="modal-head">
          <div>
            <h2>{props.title}</h2>
            <p className="sub">{props.where}</p>
          </div>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            <IconClose />
          </button>
        </header>
        <div className="note-body">
          {props.fen && (
            <div className="note-board">
              <MiniBoard fen={props.fen} />
            </div>
          )}
          <textarea
            ref={ref}
            className="note-input"
            value={note}
            placeholder="Add a note (optional)"
            rows={props.fen ? 6 : 4}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) props.onSave(note.trim());
              if (e.key === 'Escape') props.onClose();
            }}
          />
        </div>
        <footer className="modal-foot">
          {props.onDelete && (
            <button className="btn ghost danger" onClick={props.onDelete}>
              Delete bookmark
            </button>
          )}
          <span className="spacer" />
          <button className="btn ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => props.onSave(note.trim())}>
            Save
          </button>
        </footer>
      </div>
    </div>
  );
}
