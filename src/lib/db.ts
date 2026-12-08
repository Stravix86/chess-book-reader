import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { BookMeta, Bookmark, Diagram, MoveFix, PageRecord } from '../types';

interface Schema extends DBSchema {
  books: { key: string; value: BookMeta };
  files: { key: string; value: { id: string; blob: Blob } };
  pages: { key: string; value: PageRecord; indexes: { byBook: string } };
  /** EPUB image analysis cache + user edits for any diagram */
  diagrams: { key: string; value: Diagram & { key: string; bookId: string }; indexes: { byBook: string } };
  /** The user's bookmarks and notes */
  bookmarks: { key: string; value: Bookmark; indexes: { byBook: string } };
  /** The user's corrections of misread moves */
  fixes: { key: string; value: MoveFix; indexes: { byBook: string } };
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null;

function db() {
  if (!dbp) {
    dbp = openDB<Schema>('chess-book-reader', 2, {
      upgrade(d, oldVersion) {
        if (oldVersion < 1) {
          d.createObjectStore('books', { keyPath: 'id' });
          d.createObjectStore('files', { keyPath: 'id' });
          const pages = d.createObjectStore('pages', { keyPath: 'key' });
          pages.createIndex('byBook', 'bookId');
          const dg = d.createObjectStore('diagrams', { keyPath: 'key' });
          dg.createIndex('byBook', 'bookId');
        }
        if (oldVersion < 2) {
          d.createObjectStore('bookmarks', { keyPath: 'id' }).createIndex('byBook', 'bookId');
          d.createObjectStore('fixes', { keyPath: 'id' }).createIndex('byBook', 'bookId');
        }
      },
    });
  }
  return dbp;
}

export async function listBooks(): Promise<BookMeta[]> {
  const all = await (await db()).getAll('books');
  return all.sort((a, b) => b.openedAt - a.openedAt);
}

export async function getBook(id: string) {
  return (await db()).get('books', id);
}

export async function putBook(b: BookMeta) {
  await (await db()).put('books', b);
}

export async function patchBook(id: string, patch: Partial<BookMeta>) {
  const d = await db();
  const b = await d.get('books', id);
  if (b) await d.put('books', { ...b, ...patch });
}

export async function getFile(id: string): Promise<Blob | undefined> {
  return (await (await db()).get('files', id))?.blob;
}

export async function putFile(id: string, blob: Blob) {
  await (await db()).put('files', { id, blob });
}

export async function deleteBook(id: string) {
  const d = await db();
  const tx = d.transaction(['books', 'files', 'pages', 'diagrams', 'bookmarks', 'fixes'], 'readwrite');
  await tx.objectStore('books').delete(id);
  await tx.objectStore('files').delete(id);
  for (const store of ['pages', 'diagrams', 'bookmarks', 'fixes'] as const) {
    const idx = tx.objectStore(store).index('byBook');
    let cur = await idx.openCursor(id);
    while (cur) {
      await cur.delete();
      cur = await cur.continue();
    }
  }
  await tx.done;
}

export async function getPages(bookId: string): Promise<PageRecord[]> {
  return (await db()).getAllFromIndex('pages', 'byBook', bookId);
}

export async function putPage(rec: PageRecord) {
  await (await db()).put('pages', rec);
}

export async function clearPages(bookId: string) {
  const d = await db();
  const tx = d.transaction('pages', 'readwrite');
  let cur = await tx.store.index('byBook').openCursor(bookId);
  while (cur) {
    await cur.delete();
    cur = await cur.continue();
  }
  await tx.done;
}

/** Stored diagram rows: EPUB analysis results and user edits (keyed `${bookId}:${diagramId}`). */
export async function getDiagramRows(bookId: string) {
  return (await db()).getAllFromIndex('diagrams', 'byBook', bookId);
}

export async function putDiagramRow(bookId: string, dgm: Diagram) {
  await (await db()).put('diagrams', { ...dgm, key: `${bookId}:${dgm.id}`, bookId });
}

export async function deleteDiagramRow(bookId: string, diagramId: string) {
  await (await db()).delete('diagrams', `${bookId}:${diagramId}`);
}

export async function getBookmarks(bookId: string): Promise<Bookmark[]> {
  return (await db()).getAllFromIndex('bookmarks', 'byBook', bookId);
}

export async function putBookmark(b: Bookmark) {
  await (await db()).put('bookmarks', b);
}

export async function deleteBookmark(id: string) {
  await (await db()).delete('bookmarks', id);
}

export async function getFixes(bookId: string): Promise<MoveFix[]> {
  return (await db()).getAllFromIndex('fixes', 'byBook', bookId);
}

export async function putFix(f: MoveFix) {
  await (await db()).put('fixes', f);
}

export async function deleteFix(id: string) {
  await (await db()).delete('fixes', id);
}
