import type { BookMeta } from '../types';
import * as db from './db';
import { openPdf, closePdf, pdfMetadata, renderPage } from './pdf';
import { openEpub, assetUrl } from './epub';

function newId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    try {
      return crypto.randomUUID();
    } catch {
      /* insecure context */
    }
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export function detectFormat(file: File): 'pdf' | 'epub' | null {
  const n = file.name.toLowerCase();
  if (n.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (n.endsWith('.epub') || file.type === 'application/epub+zip') return 'epub';
  return null;
}

function prettyTitle(fileName: string) {
  return fileName
    .replace(/\.(pdf|epub)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function downscale(src: CanvasImageSource, w: number, h: number, maxW = 320) {
  const s = Math.min(1, maxW / w);
  const c = document.createElement('canvas');
  c.width = Math.round(w * s);
  c.height = Math.round(h * s);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

export async function importFile(file: File): Promise<BookMeta> {
  const format = detectFormat(file);
  if (!format) throw new Error('Please choose a PDF or EPUB file.');
  const existing = (await db.listBooks()).find((b) => b.fileName === file.name && b.size === file.size);
  if (existing) return existing;

  const data = await file.arrayBuffer();
  let title = prettyTitle(file.name);
  let author: string | undefined;
  let cover: string | undefined;
  let units = 0;

  if (format === 'pdf') {
    const doc = await openPdf(data.slice(0));
    try {
      units = doc.numPages;
      const md = await pdfMetadata(doc);
      if (md.title && md.title.length > 2 && !/untitled|microsoft word|\.pdf$/i.test(md.title)) title = md.title;
      author = md.author;
      const page = await doc.getPage(1);
      const c = document.createElement('canvas');
      await renderPage(page, c, 360);
      cover = await downscale(c, c.width, c.height);
    } finally {
      closePdf(doc);
    }
  } else {
    const book = await openEpub(data);
    units = book.chapters.length;
    if (book.title && book.title !== 'Untitled') title = book.title;
    author = book.author;
    if (book.coverPath) {
      const url = await assetUrl(book.zip, book.coverPath);
      if (url) {
        try {
          const img = new Image();
          img.src = url;
          await img.decode();
          cover = await downscale(img, img.naturalWidth, img.naturalHeight);
        } catch {
          /* no cover */
        }
      }
    }
  }

  const id = newId();
  const meta: BookMeta = {
    id,
    title,
    author,
    format,
    fileName: file.name,
    size: file.size,
    addedAt: Date.now(),
    openedAt: Date.now(),
    cover,
    units,
  };
  await db.putFile(id, file);
  await db.putBook(meta);
  return meta;
}
