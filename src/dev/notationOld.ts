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
import { START_FEN, fenMoveNumber, fenSide, withSideAndNumber } from '../lib/chess';

const FIGURINES: Record<string, string> = {
  '♔': 'K', '♚': 'K', '♕': 'Q', '♛': 'Q', '♖': 'R', '♜': 'R',
  '♗': 'B', '♝': 'B', '♘': 'N', '♞': 'N', '♙': 'P', '♟': 'P',
  '×': 'x', '–': '-', '—': '-', '−': '-', '‑': '-',
};

/** Same-length normalization so offsets stay valid. */
export function normalizeText(s: string): string {
  let out = '';
  for (const ch of s) {
    const r = FIGURINES[ch];
    // figurines are BMP so 1:1 length is preserved
    out += r ?? ch;
  }
  return out;
}

const SAN = String.raw`(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=?[QRBN])?|[a-h]x[a-h][1-8](?:=?[QRBN])?|[a-h][1-8](?:=?[QRBN])?|[O0]-[O0](?:-[O0])?)`;
const LAN = String.raw`(?:[KQRBN]?[a-h][1-8][-x:][a-h][1-8](?:=?[QRBN])?)`;
const TOKEN_RE = new RegExp(
  String.raw`(\()|(\))|` +
    String.raw`((?:[rnbqkpRNBQKP1-8]{1,8}\/){7}[rnbqkpRNBQKP1-8]{1,8}(?:\s+[wb](?:\s+(?:-|[KQkq]{1,4})(?:\s+(?:-|[a-h][36])(?:\s+\d+\s+\d+)?)?)?)?)|` +
    String.raw`(?<![A-Za-z0-9/])(?:(\d{1,3})\s?(\.\s?\.\s?\.|…|\.)?\s?)?P?(${LAN}|${SAN})[+#‡]?(?![A-Za-z0-9])`,
  'g',
);

const GAP_OK = /^[\s!?+#=±∓∞⩲⩱\-,;: ]*$/;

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
      if (lan) return { m: c.move({ from: lan[2], to: lan[3], promotion: lan[4]?.toLowerCase() || undefined }), fen: c.fen() };
      return { m: c.move(san, { strict: false }), fen: c.fen() };
    } catch {
      return null;
    }
  }

  /** Process a run of text. `unit` is the page or chapter it belongs to. */
  text(raw: string, unit: number): TextHit[] {
    const s = normalizeText(raw);
    const hits: TextHit[] = [];
    let lastEnd = -1;
    TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TOKEN_RE.exec(s))) {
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
          hits.push({ start: m.index, end: m.index + m[3].length, fen });
          lastEnd = m.index + m[3].length;
        }
        continue;
      }
      const numStr = m[4];
      const dots = m[5];
      let san = m[6].replace(/0/g, 'O');
      const lan = san.match(/^([KQRBN]?)([a-h][1-8])[-x:]([a-h][1-8])=?([QRBN])?$/);
      if (!lan) san = san.replace(/^([a-h][1-8])([QRBN])$/, '$1=$2');
      const num = numStr ? Number(numStr) : 0;
      if (numStr && !dots && !/\s/.test(s.slice(m.index + numStr.length, m.index + numStr.length + 1))) {
        // "12Nf3" without a dot or space – almost always not a move
        continue;
      }
      const side: 'w' | 'b' | null = num ? (dots && dots !== '.' ? 'b' : 'w') : null;
      const gap = lastEnd >= 0 ? s.slice(lastEnd, m.index) : null;
      const continuation = gap !== null && gap.length < 14 && GAP_OK.test(gap);
      const isPawn = /^[a-h]/.test(san) && !lan;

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
        if (!isPawn && this.lastFen) push(this.lastFen);
      }

      let done = false;
      for (const before of cands) {
        const r = this.tryMove(before, san, lan);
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
          text: raw.slice(m.index, m.index + m[0].length),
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
        hits.push({ start: m.index, end: m.index + m[0].length, linkId: id });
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
