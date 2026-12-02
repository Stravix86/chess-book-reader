/**
 * Finds chess moves written in a book's text and works out which position each
 * one is played from, so they can be made clickable.
 *
 * The linker reads the book in order. It remembers, for every "move N, side S"
 * key, the latest position reached, so annotations such as
 *   "12.Nf3 Nc6 (12...d6 13.d4) 13.Bb5"
 * resolve correctly, including variations in parentheses. Diagrams act as
 * anchors: moves that follow a diagram are tried from the diagram's position.
 */
import { Chess } from 'chess.js';
import type { Diagram, MoveLink } from '../types';
import { START_FEN, fenMoveNumber, fenSide, withSideAndNumber } from './chess';

type Piece = 'K' | 'Q' | 'R' | 'B' | 'N';
const PIECES: Piece[] = ['K', 'Q', 'R', 'B', 'N'];

/**
 * Characters that always mean the same thing, whatever the book: Unicode figurines,
 * the ChessBase figurine fonts most publishers use (their text layer reads ¢ £ ¤ ¥ ¦ §,
 * sometimes moved into the private use area at U+F0A2), and the check/mate daggers
 * those fonts set for + and #. Figurines become the white Unicode ones (a figurine
 * means exactly one piece, unlike the letter R).
 */
const FIXED: Record<string, string> = {
  '♔': '♔', '♚': '♔', '♕': '♕', '♛': '♕', '♖': '♖', '♜': '♖',
  '♗': '♗', '♝': '♗', '♘': '♘', '♞': '♘', '♙': 'P', '♟': 'P',
  '¢': '♔', '£': '♕', '¤': '♘', '¥': '♗', '¦': '♖', '§': 'P',
  '\uF0A2': '♔', '\uF0A3': '♕', '\uF0A4': '♘', '\uF0A5': '♗', '\uF0A6': '♖', '\uF0A7': 'P',
  '†': '+', '‡': '#',
  '×': 'x', '–': '-', '—': '-', '−': '-', '‑': '-',
};
/** Invisible characters dropped from the text (variation selectors after figurines, soft hyphens, …). */
const DROP = /[︎️​-‍⁠­]/;

/**
 * What a piece letter or symbol probably means before the book says otherwise: English
 * letters, then the letters of other languages (German S L T D, Spanish/Italian C A T D,
 * French C F T D, Russian К С Л Ф). R is a rook in English but a king in Spanish, French
 * and Italian; the book's own moves settle it (see Linker.resolve).
 */
const PRIOR: Record<string, Partial<Record<Piece, number>>> = {
  '♔': { K: 9 }, '♕': { Q: 9 }, '♖': { R: 9 }, '♗': { B: 9 }, '♘': { N: 9 },
  K: { K: 3 }, Q: { Q: 3 }, R: { R: 3 }, B: { B: 3 }, N: { N: 3 },
  S: { N: 1 }, L: { B: 1 }, T: { R: 1 }, D: { Q: 1 }, C: { N: 1 }, A: { B: 1 }, F: { B: 1 },
  Кр: { K: 1 }, К: { N: 1 }, С: { B: 1 }, Л: { R: 1 }, Ф: { Q: 1 },
};

/**
 * The pieces a slot may stand for. A known letter or figurine means one piece (a queen
 * that can't make the move doesn't become a knight that can); only R is a rook or, in
 * Spanish, French and Italian books (`romance`: the book writes its queens, rooks,
 * knights or bishops as D, T, C, A or F), a king. Unknown symbols may be anything.
 */
function allowed(slot: string, romance: boolean): Piece[] {
  if (slot === 'R') return romance ? ['R', 'K'] : ['R'];
  const prior = PRIOR[slot];
  return prior ? (Object.keys(prior) as Piece[]) : PIECES;
}

/** Promotion pieces written in other languages. */
const PROMO: Record<string, string> = { D: 'Q', T: 'R', S: 'N', C: 'N', L: 'B', A: 'B', F: 'B', Ф: 'Q', Л: 'R', К: 'N', С: 'B' };

/**
 * Normalize a run of text for the move finder. Returns the text and, for each of its
 * characters, the index of the character in `raw` it came from.
 */
export function normalizeText(raw: string): { s: string; at: number[] } {
  let s = '';
  const at: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (DROP.test(ch)) continue;
    s += FIXED[ch] ?? ch;
    at.push(i);
  }
  at.push(raw.length);
  return { s, at };
}

/**
 * A piece: an English or foreign letter, or any symbol a figurine font may have left in
 * the text (Cyrillic, accented capitals, private-use glyphs, chess and dingbat symbols).
 */
const PIECE = String.raw`(?:Кр|[A-Z]|[À-ÞĀ-ɏА-Я☀-➿-])`;
const SQ = '[a-h][1-8]';
const PROMO_RE = String.raw`(?:=?[QRBNDTSCLAFФЛКС])`;
const SAN = String.raw`(?:${PIECE}[a-h]?[1-8]?[x:]?${SQ}|[a-h][x:]${SQ}${PROMO_RE}?|${SQ}${PROMO_RE}?|[O0]-[O0](?:-[O0])?|[x:]${SQ})`;
const LAN = String.raw`(?:${PIECE}?${SQ}[-x:]${SQ}${PROMO_RE}?)`;
const TOKEN_RE = new RegExp(
  String.raw`(\()|(\))|` +
    String.raw`((?:[rnbqkpRNBQKP1-8]{1,8}\/){7}[rnbqkpRNBQKP1-8]{1,8}(?:\s+[wb](?:\s+(?:-|[KQkq]{1,4})(?:\s+(?:-|[a-h][36])(?:\s+\d+\s+\d+)?)?)?)?)|` +
    String.raw`(?<![A-Za-z0-9/Ѐ-ӿ])(?:(\d{1,3})\s?(\.\s?\.\s?\.|…|\.)?\s?)?P?(${LAN}|${SAN})[+#]?(?![A-Za-z0-9])`,
  'g',
);

/** What may sit between consecutive moves (annotations, evaluation signs). */
const GAP_OK = /^[\s!?+#=±∓∞⩲⩱²³µ©ƒ‚„\-,;:]*$/;

/** A move split into its piece (or '' for a pawn, or '?' when the piece is missing) and the rest. */
interface Parsed {
  slot: string; // the piece as written ('' pawn / castling, '?' missing)
  rest: string; // disambiguation, capture, square, promotion
  lan: RegExpMatchArray | null;
}

function parseMove(t: string): Parsed {
  if (/^[O0]-[O0]/.test(t)) return { slot: '', rest: t.replace(/0/g, 'O'), lan: null };
  let slot = '';
  let rest = t;
  if (t.startsWith('Кр')) {
    slot = 'Кр';
    rest = t.slice(2);
  } else if (!/^[a-h]/.test(t) && !/^[x:]/.test(t)) {
    slot = t[0];
    rest = t.slice(1);
  } else if (/^[x:]/.test(t)) slot = '?';
  // promotion written with another language's letter
  rest = rest.replace(/=?([QRBNDTSCLAFФЛКС])$/, (_, p: string) => '=' + (PROMO[p] ?? p)).replace(':', 'x');
  const lan = rest.match(/^([a-h][1-8])[-x]([a-h][1-8])(?:=([QRBN]))?$/);
  if (!lan && slot === '') rest = rest.replace(/^([a-h][1-8])([QRBN])$/, '$1=$2');
  return { slot, rest, lan };
}

export interface TextHit {
  start: number;
  end: number;
  linkId?: number;
  fen?: string;
}

interface Snapshot {
  keys: Map<string, string>;
  lastFen: string | null;
  lastLink: number;
}

function keyOf(fen: string) {
  return `${fenMoveNumber(fen)} ${fenSide(fen)}`;
}

function placementOf(fen: string) {
  return fen.split(' ')[0];
}

/** Number of squares on which two FEN placements differ. */
export function squareDiff(a: string, b: string) {
  const ex = (p: string) => p.split('/').map((r) => r.replace(/\d/g, (n) => '.'.repeat(Number(n)))).join('');
  const A = ex(a);
  const B = ex(b);
  if (A.length !== 64 || B.length !== 64) return 64;
  let n = 0;
  for (let i = 0; i < 64; i++) if (A[i] !== B[i]) n++;
  return n;
}

export class Linker {
  links: MoveLink[] = [];
  /** Corrected FEN (side to move / move number) for diagrams learned from the text */
  diagramFens = new Map<string, string>();
  /** Diagrams whose pieces were corrected from the text (recognition near-miss) */
  corrected = new Set<string>();
  /** Image diagrams whose position exactly matches the one reached by the book's moves */
  confirmed = new Set<string>();
  private keys = new Map<string, string>();
  private stack: Snapshot[] = [];
  private lastFen: string | null = null;
  private lastLink = -1;
  private fenToLink = new Map<string, number>();
  private fenAnchor = new Map<string, string>();
  private pending: { id: string; fen: string; guessed: boolean } | null = null;
  private seenSinceMove = 0;
  /** What each piece letter or symbol has turned out to mean in this book. */
  private votes = new Map<string, Map<Piece, number>>();

  /** Forget the running game context (e.g. at a chapter boundary). */
  reset() {
    this.keys.clear();
    this.stack = [];
    this.lastFen = null;
    this.lastLink = -1;
    this.pending = null;
  }

  diagram(d: Pick<Diagram, 'id' | 'fen' | 'sideGuessed'> & Partial<Pick<Diagram, 'source' | 'edited'>>) {
    let fen = d.fen;
    // A diagram that shows the position just reached in the text continues that line.
    if (this.lastFen && placementOf(this.lastFen) === placementOf(fen)) {
      if (d.sideGuessed || fenSide(this.lastFen) === fenSide(fen)) {
        fen = this.lastFen;
        this.diagramFens.set(d.id, fen);
      }
      if (d.source === 'image') this.confirmed.add(d.id);
    } else if (
      this.lastFen &&
      d.source === 'image' &&
      !d.edited &&
      squareDiff(placementOf(this.lastFen), placementOf(fen)) <= 4 &&
      (d.sideGuessed || fenSide(this.lastFen) === fenSide(fen))
    ) {
      // Almost the position reached in the text: trust the book's moves over a
      // misread piece or two in the scanned diagram.
      fen = this.lastFen;
      this.diagramFens.set(d.id, fen);
      this.corrected.add(d.id);
    }
    this.fenAnchor.set(fen, this.fenAnchor.get(fen) ?? d.id);
    this.pending = { id: d.id, fen, guessed: d.sideGuessed };
    this.seenSinceMove = 0;
  }

  private tryMove(fenBefore: string, san: string, lan: RegExpMatchArray | null) {
    let c: Chess;
    try {
      c = new Chess(fenBefore);
    } catch {
      return null;
    }
    try {
      if (lan) return { m: c.move({ from: lan[1], to: lan[2], promotion: lan[3]?.toLowerCase() || undefined }), fen: c.fen() };
      return { m: c.move(san, { strict: false }), fen: c.fen() };
    } catch {
      return null;
    }
  }

  private weights(slot: string) {
    let w = this.votes.get(slot);
    if (!w) {
      w = new Map(Object.entries(PRIOR[slot] ?? {}) as [Piece, number][]);
      this.votes.set(slot, w);
    }
    return w;
  }

  /**
   * Play a move whose piece is written as `slot` from `before`. The piece is the one the
   * slot means in this book; when the book hasn't shown that yet, the only piece that can
   * legally make the move. Each unambiguous move teaches the book's notation.
   */
  private resolve(before: string, p: Parsed, learn: boolean, ahead = '') {
    if (p.slot === '') return this.tryMove(before, p.rest, p.lan);
    const legal: { piece: Piece; r: NonNullable<ReturnType<Linker['tryMove']>> }[] = [];
    if (p.lan) {
      // from and to are given: the board says which piece it is
      const r = this.tryMove(before, '', p.lan);
      const piece = r?.m.piece.toUpperCase() as Piece | 'P' | undefined;
      if (r && piece && piece !== 'P' && allowed(p.slot, this.romance()).includes(piece)) legal.push({ piece, r });
    } else
      for (const piece of allowed(p.slot, this.romance())) {
        const r = this.tryMove(before, piece + p.rest, null);
        if (r) legal.push({ piece, r });
      }
    if (!legal.length) return null;
    // a bare capture ("13.xe5": the figurine was lost from the text): when only one piece can
    if (p.slot === '?') return legal.length === 1 ? legal[0].r : null;
    const w = this.weights(p.slot);
    if (legal.length === 1) {
      if (learn) w.set(legal[0].piece, (w.get(legal[0].piece) ?? 0) + 1);
      return legal[0].r;
    }
    // several pieces could: take the one this symbol stands for, if the book has made that clear
    legal.sort((a, b) => (w.get(b.piece) ?? 0) - (w.get(a.piece) ?? 0));
    const best = w.get(legal[0].piece) ?? 0;
    if (best > 0 && best > (w.get(legal[1].piece) ?? 0)) return legal[0].r;
    // Not clear yet (a symbol from an unknown figurine font, early on): read on with each
    // piece and keep the one under which the moves that follow make sense.
    if (!ahead || this.depth > 0) return null;
    // (a reading that makes one symbol stand for two different pieces is penalised)
    const scored = legal.map((c) => {
      const f = this.fork(c.r.fen);
      const fw = f.weights(p.slot);
      fw.set(c.piece, (fw.get(c.piece) ?? 0) + 1);
      const moves = f.text(ahead, -1, true).filter((h) => h.linkId !== undefined).length;
      return { ...c, n: moves - 2 * f.conflicts() };
    });
    scored.sort((a, b) => b.n - a.n);
    if (scored[0].n <= 0 || scored[0].n === scored[1].n) return null;
    if (learn) w.set(scored[0].piece, (w.get(scored[0].piece) ?? 0) + 1);
    return scored[0].r;
  }

  private depth = 0;

  /** Does this book write its pieces in Spanish, French or Italian letters? */
  private romance() {
    let n = 0;
    for (const k of ['D', 'T', 'C', 'A', 'F']) {
      const w = this.votes.get(k);
      if (w) for (const [p, v] of w) n += v - (PRIOR[k]?.[p] ?? 0);
    }
    return n >= 3;
  }

  /** Moves read so far that disagree with what their piece symbol mostly means. */
  private conflicts() {
    let n = 0;
    for (const [slot, w] of this.votes) {
      const prior = PRIOR[slot] ?? {};
      const learned = [...w].map(([p, v]) => v - (prior[p] ?? 0));
      n += learned.reduce((a, b) => a + b, 0) - Math.max(0, ...learned);
    }
    return n;
  }

  /** A scratch copy that continues from `fen`, to try out a reading of the text. */
  private fork(fen: string) {
    const f = new Linker();
    f.depth = this.depth + 1;
    f.votes = new Map([...this.votes].map(([k, v]) => [k, new Map(v)]));
    f.keys = new Map(this.keys);
    f.keys.set(keyOf(fen), fen);
    f.lastFen = fen;
    return f;
  }

  /** Process a run of text. `unit` is the page or chapter it belongs to. */
  text(raw: string, unit: number, continued = false): TextHit[] {
    const { s, at } = normalizeText(raw);
    const rawAt = (i: number) => at[Math.min(i, at.length - 1)];
    const hits: TextHit[] = [];
    let lastEnd = continued ? 0 : -1;
    const re = new RegExp(TOKEN_RE); // its own position: reading ahead runs this re-entrantly
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      if (m[1]) {
        if (this.stack.length < 24) this.stack.push({ keys: new Map(this.keys), lastFen: this.lastFen, lastLink: this.lastLink });
        lastEnd = m.index + 1;
        continue;
      }
      if (m[2]) {
        const snap = this.stack.pop();
        if (snap) {
          this.keys = snap.keys;
          this.lastFen = snap.lastFen;
          this.lastLink = snap.lastLink;
        }
        lastEnd = m.index + 1;
        continue;
      }
      if (m[3]) {
        const fen = this.fenFromText(m[3]);
        if (fen) {
          hits.push({ start: rawAt(m.index), end: rawAt(m.index + m[3].length), fen });
          lastEnd = m.index + m[3].length;
        }
        continue;
      }
      const numStr = m[4];
      const dots = m[5];
      const parsed = parseMove(m[6]);
      const num = numStr ? Number(numStr) : 0;
      if (numStr && !dots && !/\s/.test(s.slice(m.index + numStr.length, m.index + numStr.length + 1))) {
        // "12Nf3" without a dot or space – almost always not a move
        continue;
      }
      const side: 'w' | 'b' | null = num ? (dots && dots !== '.' ? 'b' : 'w') : null;
      const gap = lastEnd >= 0 ? s.slice(lastEnd, m.index) : null;
      const continuation = gap !== null && gap.length < 14 && GAP_OK.test(gap);
      const isPawn = parsed.slot === '' && !parsed.rest.startsWith('O');
      // letters other than K Q R B N, symbols and missing pieces: only where a move is expected
      const plainPiece = parsed.slot.length === 1 && 'KQRBN♔♕♖♗♘'.includes(parsed.slot);
      const odd = parsed.slot !== '' && !plainPiece;
      if (odd && !num && !continuation && !this.pending) continue;

      const cands: string[] = [];
      const push = (f: string | null | undefined) => {
        if (f && !cands.includes(f)) cands.push(f);
      };
      const pend = this.pending;
      const diagramCands = (): string[] => {
        if (!pend) return [];
        const sides: ('w' | 'b')[] = side ? [side] : pend.guessed ? [fenSide(pend.fen), fenSide(pend.fen) === 'w' ? 'b' : 'w'] : [fenSide(pend.fen)];
        return sides
          .filter((sd) => pend.guessed || sd === fenSide(pend.fen))
          .map((sd) => withSideAndNumber(pend.fen, sd, num || fenMoveNumber(pend.fen)));
      };
      if (num) {
        if (pend) diagramCands().forEach(push);
        push(this.keys.get(`${num} ${side}`));
        if (this.lastFen && fenSide(this.lastFen) === side && fenMoveNumber(this.lastFen) === num) push(this.lastFen);
        if (num === 1 && side === 'w') push(START_FEN);
      } else {
        if (continuation && this.lastFen) push(this.lastFen);
        if (pend) diagramCands().forEach(push);
        if (!isPawn && !odd && this.lastFen) push(this.lastFen);
      }

      let done = false;
      for (const before of cands) {
        const end = m.index + m[0].length;
        const r = this.resolve(before, parsed, true, s.slice(end, end + 240));
        if (!r) continue;
        const id = this.links.length;
        const fromDiagram = pend && placementOf(before) === placementOf(pend.fen) && !this.fenToLink.has(before);
        if (fromDiagram && before !== pend!.fen) {
          // learned the diagram's side to move / move number from the text
          if (!this.diagramFens.has(pend!.id)) this.diagramFens.set(pend!.id, before);
          this.fenAnchor.set(before, pend!.id);
        }
        const prev = this.fenToLink.get(before) ?? -1;
        const anchor = prev >= 0 ? this.links[prev].anchor : this.fenAnchor.get(before) ?? (fromDiagram ? pend!.id : undefined);
        this.links.push({
          id,
          unit,
          text: raw.slice(rawAt(m.index), rawAt(m.index + m[0].length)),
          san: r.m.san,
          uci: r.m.from + r.m.to + (r.m.promotion ?? ''),
          fenBefore: before,
          fenAfter: r.fen,
          prev,
          anchor,
        });
        if (!this.fenToLink.has(r.fen)) this.fenToLink.set(r.fen, id);
        this.keys.set(keyOf(r.fen), r.fen);
        this.lastFen = r.fen;
        this.lastLink = id;
        this.pending = null;
        hits.push({ start: rawAt(m.index), end: rawAt(m.index + m[0].length), linkId: id });
        lastEnd = m.index + m[0].length;
        done = true;
        break;
      }
      if (!done && num) lastEnd = -1; // a broken sequence stops continuation
    }
    this.seenSinceMove++;
    return hits;
  }

  private fenFromText(t: string): string | null {
    const parts = t.trim().split(/\s+/);
    const fen = [parts[0], parts[1] ?? 'w', parts[2] ?? '-', parts[3] ?? '-', parts[4] ?? '0', parts[5] ?? '1'].join(' ');
    try {
      new Chess(fen);
      return fen;
    } catch {
      return null;
    }
  }
}

/** Build lookups to walk the book's lines forwards (first child = main line). */
export function buildChildren(links: MoveLink[]) {
  const byPrev = new Map<number, number[]>();
  const roots = new Map<string, number[]>();
  for (const l of links) {
    if (l.prev >= 0) {
      const a = byPrev.get(l.prev) ?? [];
      if (!a.some((i) => links[i].san === l.san)) a.push(l.id);
      byPrev.set(l.prev, a);
    } else {
      const a = roots.get(l.fenBefore) ?? [];
      if (!a.some((i) => links[i].san === l.san)) a.push(l.id);
      roots.set(l.fenBefore, a);
    }
  }
  return { byPrev, roots };
}

export type Children = ReturnType<typeof buildChildren>;

/** Full line through a link: moves back to its anchor, then the main continuation. */
export function lineThrough(links: MoveLink[], children: Children, linkId: number) {
  const back: MoveLink[] = [];
  let cur = linkId;
  const seen = new Set<number>();
  while (cur >= 0 && !seen.has(cur) && back.length < 400) {
    seen.add(cur);
    back.unshift(links[cur]);
    cur = links[cur].prev;
  }
  const fwd: MoveLink[] = [];
  let tail = linkId;
  while (fwd.length < 400) {
    const next = children.byPrev.get(tail)?.[0];
    if (next === undefined || seen.has(next)) break;
    seen.add(next);
    fwd.push(links[next]);
    tail = next;
  }
  return { start: back[0].fenBefore, moves: [...back, ...fwd], index: back.length };
}

/** Main line the book plays from a given position (e.g. right after a diagram). */
export function lineFrom(links: MoveLink[], children: Children, fen: string) {
  const first = children.roots.get(fen)?.[0] ?? findByFenBefore(links, fen);
  if (first === undefined) return [];
  const moves = lineThrough(links, children, first).moves;
  const i = moves.findIndex((m) => m.fenBefore === fen);
  return i >= 0 ? moves.slice(i) : [];
}

function findByFenBefore(links: MoveLink[], fen: string) {
  return links.find((l) => l.fenBefore === fen)?.id;
}
