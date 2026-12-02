import { useCallback, useEffect, useRef, useState } from 'react';
import type { BookMeta } from '../types';
import * as db from '../lib/db';
import { importFile, detectFormat } from '../lib/importBook';
import { setSettings, useSettings } from '../lib/settings';
import { IconBoard, IconBook, IconSpark, IconTrash, IconUpload, Logo } from './Icons';

export function Library({ onOpen }: { onOpen: (id: string) => void }) {
  const [books, setBooks] = useState<BookMeta[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const settings = useSettings();

  const refresh = useCallback(async () => setBooks(await db.listBooks()), []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleFiles = async (files: FileList | File[] | null) => {
    const list = Array.from(files ?? []);
    if (!list.length) return;
    setError(null);
    let last: BookMeta | null = null;
    for (const f of list) {
      if (!detectFormat(f)) {
        setError(`“${f.name}” isn’t a PDF or EPUB file.`);
        continue;
      }
      setBusy(`Adding “${f.name}”…`);
      try {
        last = await importFile(f);
      } catch (e) {
        setError(`Couldn’t open “${f.name}”: ${(e as Error).message}`);
      }
    }
    setBusy(null);
    await refresh();
    if (last && list.length === 1) onOpen(last.id);
  };

  const openSample = async () => {
    setBusy('Loading the sample book…');
    setError(null);
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}samples/chess-primer-sample.pdf`);
      if (!res.ok) throw new Error('Sample not found');
      const blob = await res.blob();
      const meta = await importFile(new File([blob], 'chess-primer-sample.pdf', { type: 'application/pdf' }));
      onOpen(meta.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (b: BookMeta) => {
    if (!confirm(`Remove “${b.title}” from your library? Your corrections for this book will be deleted too.`)) return;
    await db.deleteBook(b.id);
    refresh();
  };

  return (
    <div
      className={`library ${drag ? 'dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDrag(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        handleFiles(e.dataTransfer.files);
      }}
    >
      <header className="lib-header">
        <div className="brand">
          <Logo />
          <span>Chess Book Reader</span>
        </div>
        <div className="lib-header-actions">
          <div className="segmented sm" aria-label="Theme">
            {(['light', 'sepia', 'dark'] as const).map((t) => (
              <button key={t} className={settings.theme === t ? 'on' : ''} onClick={() => setSettings({ theme: t })}>
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="lib-main">
        <section className="hero">
          <div className="hero-text">
            <h1>Read chess books with a board beside you.</h1>
            <p>
              Open a PDF or EPUB. Diagrams become live positions, moves in the text become clickable, and Stockfish is a tap away
              when you want a second opinion.
            </p>
            <ul className="feature-list">
              <li>
                <IconBoard size={16} /> Diagrams detected automatically
              </li>
              <li>
                <IconBook size={16} /> Click any move in the text to see it
              </li>
              <li>
                <IconSpark size={16} /> Engine analysis on demand
              </li>
            </ul>
          </div>
          <div
            className="dropzone"
            role="button"
            tabIndex={0}
            onClick={() => inputRef.current?.click()}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()}
          >
            <div className="dz-icon">
              <IconUpload size={28} />
            </div>
            <div className="dz-title">{busy ?? 'Drop a chess book here'}</div>
            <div className="dz-sub">{busy ? 'This only takes a moment' : 'or click to choose a PDF or EPUB'}</div>
            {busy && <div className="dz-progress" />}
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.epub,application/pdf,application/epub+zip"
              multiple
              hidden
              onChange={(e) => {
                handleFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        </section>
        {error && <div className="lib-error">{error}</div>}

        <section className="shelf">
          <div className="shelf-head">
            <h2>Your library</h2>
            {books && books.length > 0 && <span className="muted">{books.length} {books.length === 1 ? 'book' : 'books'}</span>}
          </div>
          {books && books.length === 0 && (
            <div className="shelf-empty">
              <p>No books yet. Add your own, or try the sample to see how it works.</p>
              <button className="btn primary" onClick={openSample} disabled={!!busy}>
                Open the sample book
              </button>
            </div>
          )}
          <div className="book-grid">
            {books?.map((b) => (
              <article key={b.id} className="book-card">
                <button className="book-open" onClick={() => onOpen(b.id)} aria-label={`Open ${b.title}`}>
                  <div className="cover">
                    {b.cover ? <img src={b.cover} alt="" /> : <div className="cover-fallback">{b.title.slice(0, 1)}</div>}
                    <span className="format">{b.format.toUpperCase()}</span>
                  </div>
                  <div className="book-info">
                    <h3 title={b.title}>{b.title}</h3>
                    {b.author && <p className="author">{b.author}</p>}
                    <div className="progress">
                      <div style={{ width: `${Math.round((b.progress?.percent ?? 0) * 100)}%` }} />
                    </div>
                    <p className="meta">
                      {Math.round((b.progress?.percent ?? 0) * 100)}% read
                      {b.diagramCount !== undefined && ` · ${b.diagramCount} diagrams`}
                    </p>
                  </div>
                </button>
                <button className="icon-btn book-delete" onClick={() => remove(b)} title="Remove from library" aria-label={`Remove ${b.title}`}>
                  <IconTrash size={16} />
                </button>
              </article>
            ))}
          </div>
          {books && books.length > 0 && !books.some((b) => b.fileName === 'chess-primer-sample.pdf') && (
            <button className="link-btn" onClick={openSample} disabled={!!busy}>
              Add the sample book
            </button>
          )}
        </section>
        <footer className="lib-foot">
          Books stay on this device — nothing is uploaded. Engine: Stockfish (GPL). Pieces: Colin M.L. Burnett (CC BY-SA 3.0).
        </footer>
      </main>
      {drag && (
        <div className="drop-overlay">
          <IconUpload size={40} />
          <span>Drop to add to your library</span>
        </div>
      )}
    </div>
  );
}
