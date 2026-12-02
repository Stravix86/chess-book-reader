/**
 * Dev-only checks for move notation: the same games written in each notation books use
 * (English letters, figurines from Unicode, ChessBase and unknown fonts, other languages),
 * plus text that must not produce moves. Run in the console of the dev server:
 *
 *   (await import('/src/dev/notationBench.ts')).cases()
 *   (await import('/src/dev/notationBench.ts')).books()   // the publisher excerpts in dev-fixtures
 */
import { Chess } from 'chess.js';
import { Linker } from '../lib/notation';
import { Linker as OldLinker } from './notationOld';

const OPERA = '1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5 10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.O-O-O Rd8 13.Rxd7 Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8#';
const RUY = '1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 5.O-O Be7 6.Re1 b5 7.Bb3 d6 8.c3 O-O 9.h3 Nb8 10.d4 Nbd7 11.Kh1 Bb7 12.Nbd2 Re8';

/** Write a game with other piece signs (and other check/castling signs). */
function write(game: string, signs: Record<string, string>, extra: [RegExp, string][] = []) {
  let out = game.replace(/[KQRBN](?=[a-h1-8x])/g, (p) => signs[p] ?? p);
  for (const [re, by] of extra) out = out.replace(re, by);
  return out;
}

const FIG_W = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘' };
const FIG_B = { K: '♚︎', Q: '♛︎', R: '♜︎', B: '♝︎', N: '♞︎' };
const CHESSBASE = { K: '¢', Q: '£', R: '¦', B: '¥', N: '¤' };
const CB_PUA = { K: '', Q: '', R: '', B: '', N: '' };
const UNKNOWN = { K: '', Q: '', R: '', B: '', N: '' };
const GERMAN = { K: 'K', Q: 'D', R: 'T', B: 'L', N: 'S' };
const SPANISH = { K: 'R', Q: 'D', R: 'T', B: 'A', N: 'C' };
const FRENCH = { K: 'R', Q: 'D', R: 'T', B: 'F', N: 'C' };
const RUSSIAN = { K: 'Кр', Q: 'Ф', R: 'Л', B: 'С', N: 'К' };

/** Long algebraic: 1.e2-e4 e7-e5 2.Ng1-f3 … */
function long(game: string) {
  const c = new Chess();
  let out = '';
  for (const tok of game.split(' ')) {
    const m = tok.match(/^(\d+\.)?(.+?)([+#]?)$/)!;
    const mv = c.move(m[2]);
    const p = mv.piece === 'p' ? '' : mv.piece.toUpperCase();
    const s = mv.san.startsWith('O') ? mv.san.replace(/[+#]$/, '') : `${p}${mv.from}${mv.captured ? 'x' : '-'}${mv.to}`;
    out += (out ? ' ' : '') + (m[1] ?? '') + s + m[3];
  }
  return out;
}

/** Expected SANs, from the English game. */
function sans(game: string) {
  const c = new Chess();
  return game.split(' ').map((t) => c.move(t.replace(/^\d+\./, '')).san);
}

const NO_MOVES = [
  'Chapter 3 begins on page 45. See Ch3 and Section A4 for details.',
  'The bishop on e4 is strong; Black must keep an eye on f3, g2 and the long diagonal.',
  'Von 1972 bis 1975 spielte er in 12 Turnieren; Seite 45, Abschnitt C3 und Tabelle A1.',
  'El capítulo 3 trata de la columna e y de las casillas d5 y f5 (véase la figura 12).',
  'Prices: £5 for members, ¥500 in Japan, §3 of the rules.',
];

/** The moves found in `text` (after reading `earlier`, as a book would have, if given). */
function run(L: typeof Linker | typeof OldLinker, text: string, earlier = '') {
  const l = new L();
  if (earlier) {
    l.text(earlier, 0);
    l.reset();
  }
  const from = l.links.length;
  l.text(text, 1);
  return l.links.slice(from).map((x) => x.san);
}

export function cases() {
  const rows: Record<string, { before: number; after: number; of: number; ok: boolean }> = {};
  const check = (name: string, game: string, text: string, earlier = '') => {
    const want = sans(game);
    const got = run(Linker, text, earlier);
    const old = run(OldLinker, text, earlier);
    const ok = got.length === want.length && got.every((s, i) => s === want[i]);
    rows[name] = { before: old.length, after: got.length, of: want.length, ok };
  };
  for (const [g, game] of [
    ['Opera', OPERA],
    ['Ruy', RUY],
  ] as const) {
    check(`${g}: English letters`, game, game);
    check(`${g}: Unicode figurines (white)`, game, write(game, FIG_W));
    check(`${g}: Unicode figurines (black, VS15)`, game, write(game, FIG_B));
    check(`${g}: ChessBase font (¢£¤¥¦, † check)`, game, write(game, CHESSBASE, [[/\+/g, '†'], [/#/g, '‡'], [/O-O/g, '0-0']]));
    check(`${g}: ChessBase font in private use area`, game, write(game, CB_PUA));
    check(`${g}: unknown figurine font, cold (may stop at a first R/Q ambiguity)`, game, write(game, UNKNOWN));
    // a symbol can be ambiguous on its first appearances (R or Q in "6.Re1"); a book teaches it
    check(`${g}: unknown figurine font, later in a book`, game, write(game, UNKNOWN), write(g === 'Ruy' ? OPERA : RUY, UNKNOWN));
    check(`${g}: German (S L T D)`, game, write(game, GERMAN));
    check(`${g}: Spanish (C A T D R)`, game, write(game, SPANISH));
    check(`${g}: French (C F T D R)`, game, write(game, FRENCH));
    check(`${g}: Russian (К С Л Ф Кр)`, game, write(game, RUSSIAN));
    check(`${g}: long algebraic`, game, long(game));
    check(`${g}: long algebraic, ChessBase`, game, write(long(game), CHESSBASE));
    check(`${g}: annotated, ChessBase`, game, write(game, CHESSBASE).replace(/(\d+\.\S+ \S+)/g, '$1!? ±').replace(/ \d+\./g, (s) => ' ' + s.trim()));
  }
  const falsePos: Record<string, string[]> = {};
  for (const t of NO_MOVES) {
    const got = run(Linker, t);
    if (got.length) falsePos[t] = got;
  }
  console.table(rows);
  const failed = Object.entries(rows).filter(([k, r]) => !r.ok && !k.includes('cold')).map(([k]) => k);
  return { failed, falsePositives: falsePos };
}

const EXCERPTS = ['5064', '6092', '7017', '82148', '82200', '8439', '9069', 'QualityChessPuzzleBook-excerpt', 'chess-tactics-scratch-excerpt'];

/**
 * Open each excerpt in the app (in this tab) and count the moves in its text, the
 * figurine ones among them, and how many became clickable.
 */
export async function books(names = EXCERPTS, waitMs = 60000) {
  const { importFile } = await import('../lib/importBook');
  const { BookSession } = await import('../lib/session');
  const out: Record<string, unknown> = {};
  for (const n of names) {
    const url = `/dev-fixtures/books/excerpts/${n}.pdf`;
    const blob = await (await fetch(url)).blob();
    const meta = await importFile(new File([blob], `${n}.pdf`, { type: 'application/pdf' }));
    const session = new BookSession(meta);
    void session.open();
    const t0 = performance.now();
    await new Promise<void>((resolve) => {
      const tick = () => {
        const st = session.state;
        if ((st.status === 'ready' && st.scan.done >= st.scan.total && st.scan.total > 0) || performance.now() - t0 > waitMs) resolve();
        else setTimeout(tick, 500);
      };
      tick();
    });
    await new Promise((r) => setTimeout(r, 2500)); // the relink after the last page
    const st = session.state;
    const fig = /[¢£¤¥¦♔-♟-]/;
    const linkedFig = st.links.filter((l) => fig.test(l.text)).length;
    out[n] = { pages: st.scan.total, diagrams: st.diagrams.length, links: st.links.length, figurineLinks: linkedFig, sample: st.links.filter((l) => fig.test(l.text)).slice(0, 6).map((l) => `${l.text}→${l.san}`).join(' ') };
    session.close();
  }
  console.table(out);
  return out;
}

/**
 * Old vs new linker over a PDF's text alone (no diagrams), page by page in order: how many
 * moves each links. For checking that books in letter notation lose nothing.
 */
export async function textOnly(url: string, maxPages = 400) {
  const { openPdf, pageText } = await import('../lib/pdf');
  const buf = await (await fetch(url)).arrayBuffer();
  const doc = await openPdf(buf);
  const A = new OldLinker();
  const B = new Linker();
  for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
    const chunks = await pageText(await doc.getPage(p));
    let text = '';
    chunks.forEach((c, i) => {
      if (i > 0) {
        const prev = chunks[i - 1];
        const sameLine = Math.abs(prev.y - c.y) < prev.h * 0.5;
        const gap = c.x - (prev.x + prev.w);
        if (prev.eol || !sameLine) text += '\n';
        else if (gap > prev.h * 0.12 && !text.endsWith(' ') && !c.s.startsWith(' ')) text += ' ';
      }
      text += c.s;
    });
    A.text(text, p);
    B.text(text, p);
  }
  const oldSet = new Set(A.links.map((l) => `${l.unit}:${l.text}:${l.san}`));
  const newSet = new Set(B.links.map((l) => `${l.unit}:${l.text}:${l.san}`));
  return {
    old: A.links.length,
    new: B.links.length,
    lost: [...oldSet].filter((k) => !newSet.has(k)).slice(0, 12),
    gained: [...newSet].filter((k) => !oldSet.has(k)).slice(0, 12),
  };
}

/** Side to move read from the page image (markers, W/B labels) for each board on some pages. */
export async function sides(url: string, pages: number[]) {
  const { openPdf, renderPage } = await import('../lib/pdf');
  const { vision } = await import('../lib/vision/client');
  const { sideFromMarks } = await import('../lib/vision/sideMarks');
  const doc = await openPdf(await (await fetch(url)).arrayBuffer());
  const out: string[] = [];
  for (const pn of pages) {
    const page = await doc.getPage(pn + 1);
    const base = page.getViewport({ scale: 1 });
    const c = document.createElement('canvas');
    await renderPage(page, c, Math.round(Math.min(base.width * 2.4, Math.max(1300, base.width * 1.6))));
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    const boards = await vision.detect(ctx.getImageData(0, 0, c.width, c.height));
    const img = ctx.getImageData(0, 0, c.width, c.height);
    const order = [...boards].sort((a, b) => a.x - b.x || a.y - b.y);
    out.push(`p${pn}: ` + order.map((b) => `(${Math.round(b.x)},${Math.round(b.y)}) ${sideFromMarks(img, b, boards) ?? '-'}`).join('  '));
  }
  return out.join('\n');
}
