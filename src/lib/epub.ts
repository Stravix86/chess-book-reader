import JSZip from 'jszip';
import DOMPurify from 'dompurify';

export interface EpubChapter {
  index: number;
  href: string; // path inside the zip
  title: string;
}

export interface EpubTocItem {
  title: string;
  chapter: number;
  anchor?: string;
  items: EpubTocItem[];
}

export interface EpubBook {
  title: string;
  author?: string;
  chapters: EpubChapter[];
  toc: EpubTocItem[];
  coverPath?: string;
  zip: JSZip;
}

function dirOf(p: string) {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(0, i + 1) : '';
}

export function resolvePath(base: string, rel: string) {
  if (/^[a-z]+:/i.test(rel)) return rel;
  const parts = (dirOf(base) + rel).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return decodeURIComponent(out.join('/'));
}

function parseXml(text: string, type: DOMParserSupportedType = 'application/xml') {
  return new DOMParser().parseFromString(text, type);
}

function byTag(doc: Document | Element, local: string): Element[] {
  return Array.from(doc.getElementsByTagNameNS('*', local));
}

export async function openEpub(data: ArrayBuffer): Promise<EpubBook> {
  const zip = await JSZip.loadAsync(data);
  const container = await zip.file('META-INF/container.xml')?.async('text');
  if (!container) throw new Error('Not a valid EPUB (missing container.xml)');
  const opfPath = byTag(parseXml(container), 'rootfile')[0]?.getAttribute('full-path');
  if (!opfPath) throw new Error('Not a valid EPUB (missing package file)');
  const opfText = await zip.file(opfPath)?.async('text');
  if (!opfText) throw new Error('Not a valid EPUB (package file not found)');
  const opf = parseXml(opfText);

  const title = byTag(opf, 'title')[0]?.textContent?.trim() || 'Untitled';
  const author = byTag(opf, 'creator')[0]?.textContent?.trim() || undefined;

  const manifest = new Map<string, { href: string; type: string; props: string }>();
  for (const it of byTag(opf, 'item')) {
    manifest.set(it.getAttribute('id') ?? '', {
      href: resolvePath(opfPath, it.getAttribute('href') ?? ''),
      type: it.getAttribute('media-type') ?? '',
      props: it.getAttribute('properties') ?? '',
    });
  }
  const spine = byTag(opf, 'spine')[0];
  const chapters: EpubChapter[] = [];
  for (const ref of byTag(opf, 'itemref')) {
    if (ref.getAttribute('linear') === 'no') continue;
    const item = manifest.get(ref.getAttribute('idref') ?? '');
    if (!item || !/html|xml/.test(item.type)) continue;
    chapters.push({ index: chapters.length, href: item.href, title: '' });
  }

  let coverPath = [...manifest.values()].find((m) => m.props.includes('cover-image'))?.href;
  if (!coverPath) {
    const metaCover = byTag(opf, 'meta').find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
    if (metaCover) coverPath = manifest.get(metaCover)?.href;
  }

  const chapterIndex = (href: string) => {
    const [p, anchor] = href.split('#');
    const idx = chapters.findIndex((c) => c.href === p);
    return { idx, anchor };
  };

  // Table of contents: EPUB3 nav first, then NCX
  let toc: EpubTocItem[] = [];
  const nav = [...manifest.values()].find((m) => m.props.split(' ').includes('nav'));
  if (nav) {
    const text = await zip.file(nav.href)?.async('text');
    if (text) {
      const doc = parseXml(text, 'application/xhtml+xml');
      const navEl = byTag(doc, 'nav').find((n) => (n.getAttribute('epub:type') ?? n.getAttributeNS('*', 'type') ?? '').includes('toc')) ?? byTag(doc, 'nav')[0];
      const walk = (ol: Element | undefined): EpubTocItem[] => {
        if (!ol) return [];
        return Array.from(ol.children)
          .filter((li) => li.localName === 'li')
          .map((li) => {
            const a = Array.from(li.children).find((c) => c.localName === 'a' || c.localName === 'span');
            const href = a?.getAttribute('href');
            const { idx, anchor } = href ? chapterIndex(resolvePath(nav.href, href)) : { idx: -1, anchor: undefined };
            return {
              title: a?.textContent?.trim() || '',
              chapter: idx,
              anchor,
              items: walk(Array.from(li.children).find((c) => c.localName === 'ol')),
            };
          });
      };
      if (navEl) toc = walk(byTag(navEl, 'ol')[0]);
    }
  }
  if (!toc.length) {
    const ncxId = spine?.getAttribute('toc');
    const ncx = ncxId ? manifest.get(ncxId) : [...manifest.values()].find((m) => m.type.includes('ncx'));
    const text = ncx ? await zip.file(ncx.href)?.async('text') : null;
    if (ncx && text) {
      const doc = parseXml(text);
      const walk = (parent: Element): EpubTocItem[] =>
        Array.from(parent.children)
          .filter((c) => c.localName === 'navPoint')
          .map((np) => {
            const label = byTag(np, 'text')[0]?.textContent?.trim() ?? '';
            const src = byTag(np, 'content')[0]?.getAttribute('src') ?? '';
            const { idx, anchor } = chapterIndex(resolvePath(ncx.href, src));
            return { title: label, chapter: idx, anchor, items: walk(np) };
          });
      const navMap = byTag(doc, 'navMap')[0];
      if (navMap) toc = walk(navMap);
    }
  }
  // chapter titles from toc
  const flat = (items: EpubTocItem[]): EpubTocItem[] => items.flatMap((i) => [i, ...flat(i.items)]);
  for (const t of flat(toc)) if (t.chapter >= 0 && !chapters[t.chapter].title) chapters[t.chapter].title = t.title;
  chapters.forEach((c, i) => {
    if (!c.title) c.title = `Section ${i + 1}`;
  });
  if (!toc.length) toc = chapters.map((c) => ({ title: c.title, chapter: c.index, items: [] }));

  return { title, author, chapters, toc, coverPath, zip };
}

const urlCache = new WeakMap<JSZip, Map<string, string>>();

export async function assetUrl(zip: JSZip, path: string): Promise<string | null> {
  let cache = urlCache.get(zip);
  if (!cache) urlCache.set(zip, (cache = new Map()));
  const hit = cache.get(path);
  if (hit) return hit;
  const f = zip.file(path);
  if (!f) return null;
  const blob = await f.async('blob');
  const ext = path.split('.').pop()?.toLowerCase();
  const type = ext === 'svg' ? 'image/svg+xml' : ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  const url = URL.createObjectURL(new Blob([blob], { type }));
  cache.set(path, url);
  return url;
}

export interface ChapterContent {
  /** sanitized body element (detached) */
  body: HTMLElement;
  /** image paths in document order */
  images: string[];
}

/**
 * Loads a chapter, strips the publisher's styling (we provide our own reading
 * typography) and resolves image URLs. Images get `data-src-key` with their path.
 */
export async function loadChapter(book: EpubBook, index: number): Promise<ChapterContent> {
  const ch = book.chapters[index];
  const text = (await book.zip.file(ch.href)?.async('text')) ?? '';
  let doc = parseXml(text, 'application/xhtml+xml');
  if (doc.getElementsByTagName('parsererror').length) doc = parseXml(text, 'text/html');
  const bodySrc = doc.getElementsByTagName('body')[0] ?? doc.documentElement;

  // SVG <image> wrappers (common for full-page images) → plain <img>
  for (const svg of Array.from(bodySrc.getElementsByTagNameNS('http://www.w3.org/2000/svg', 'svg'))) {
    const im = svg.getElementsByTagNameNS('http://www.w3.org/2000/svg', 'image')[0];
    const href = im?.getAttribute('href') ?? im?.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (href) {
      const img = doc.createElementNS('http://www.w3.org/1999/xhtml', 'img');
      img.setAttribute('src', href);
      svg.replaceWith(img);
    }
  }

  const html = new XMLSerializer().serializeToString(bodySrc);
  const clean = DOMPurify.sanitize(html, {
    FORBID_TAGS: ['style', 'link', 'script', 'iframe', 'form', 'input', 'button', 'video', 'audio'],
    FORBID_ATTR: ['style', 'class', 'width', 'height', 'align', 'bgcolor', 'color', 'face'],
    RETURN_DOM: true,
  }) as HTMLElement;

  const images: string[] = [];
  for (const img of Array.from(clean.querySelectorAll('img'))) {
    const src = img.getAttribute('src');
    if (!src) continue;
    const path = resolvePath(ch.href, src);
    images.push(path);
    img.setAttribute('data-src-key', path);
    img.removeAttribute('src');
    img.setAttribute('loading', 'lazy');
    const url = await assetUrl(book.zip, path);
    if (url) img.setAttribute('src', url);
  }
  // links: keep internal ones as data attributes, external open in new tab
  for (const a of Array.from(clean.querySelectorAll('a[href]'))) {
    const href = a.getAttribute('href')!;
    if (/^(https?:|mailto:)/i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    } else {
      const target = resolvePath(ch.href, href.split('#')[0] || ch.href.split('/').pop()!);
      a.setAttribute('data-internal', target + (href.includes('#') ? '#' + href.split('#')[1] : ''));
      a.setAttribute('href', '#');
    }
  }
  return { body: clean, images };
}

/** List images per chapter without building DOM (for background diagram scanning). */
export async function chapterImages(book: EpubBook, index: number): Promise<string[]> {
  const ch = book.chapters[index];
  const text = (await book.zip.file(ch.href)?.async('text')) ?? '';
  const out: string[] = [];
  const re = /<(?:img|image)\b[^>]*?(?:src|xlink:href|href)\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(resolvePath(ch.href, m[1]));
  return out;
}
