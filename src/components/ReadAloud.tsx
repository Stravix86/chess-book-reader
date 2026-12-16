import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Rect, TextChunk } from '../types';
import {
  domUnit,
  origToSpoken,
  pdfUnit,
  sentenceRanges,
  speakableMap,
  spokenToOrig,
  unitIndex,
  wordStart,
  type Unit,
} from '../lib/speech';
import {
  DeviceEngine,
  NATURAL_VOICES,
  NaturalEngine,
  bestDeviceVoice,
  canSpeakDevice,
  canSpeakNatural,
  deviceVoices,
  loadNatural,
  naturalReady,
  primeSpeech,
  type Engine,
} from '../lib/voices';
import { IconClose } from './Icons';

export { primeSpeech };
export const canReadAloud = canSpeakDevice || canSpeakNatural;

const RATES = [1, 1.25, 1.5, 0.75];
const PREFS = 'cbr.readAloud.v2';
/** voice: 'n:<id>' a natural voice, 'd:<voiceURI>' one of this device's, null: the device's best */
type Prefs = { rate: number; voice: string | null; highlight: boolean };
function loadPrefs(): Prefs {
  const base: Prefs = { rate: 1, voice: null, highlight: false };
  try {
    const p: Prefs = { ...base, ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') };
    // a natural voice that's no longer offered
    if (p.voice?.startsWith('n:') && !NATURAL_VOICES.some((v) => `n:${v.id}` === p.voice)) p.voice = null;
    return p;
  } catch {
    return base;
  }
}

function useDeviceVoices() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(deviceVoices);
  useEffect(() => {
    if (!canSpeakDevice) return;
    const h = () => setVoices(deviceVoices());
    speechSynthesis.addEventListener('voiceschanged', h);
    h();
    return () => speechSynthesis.removeEventListener('voiceschanged', h);
  }, []);
  return voices;
}

/** A page (PDF) or chapter (EPUB) ready to be read: its text, sentences, and where each letter is. */
interface Doc {
  unit: number;
  u: Unit;
  sents: [number, number][];
  chunks?: TextChunk[];
  nodes?: Text[];
}

type Phase = 'loading' | 'playing' | 'paused' | 'done';
interface Ui {
  phase: Phase;
  doc: Doc | null;
  si: number;
  /** the word being said, as [start, end) in the doc's text */
  word: [number, number] | null;
  note: string | null;
}

interface Props {
  format: 'pdf' | 'epub';
  /** The page or chapter the reader shows now, and how far down it is (0–1). */
  unit: number;
  offset: number;
  count: number;
  pdfText: (unit: number) => Promise<TextChunk[]>;
  /** Show this page / chapter. */
  onTurn: (unit: number) => void;
  onClose: () => void;
  bottom: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Highlights = Map<string, { [Symbol.iterator](): Iterator<Range> }>;
const highlights = () => (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights;
/** How many pages in a row without text before we say the book can't be read aloud. */
const NO_TEXT_RUN = 6;
const PICTURES = 'These pages are pictures with no text in them, so they can’t be read aloud.';

/** A small player over the page: reads the book out loud, page after page. */
export function ReadAloud(props: Props) {
  const { format } = props;
  const P = useRef(props);
  P.current = props;
  const devices = useDeviceVoices();
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [ui, setUiState] = useState<Ui>({ phase: 'loading', doc: null, si: 0, word: null, note: null });
  const S = useRef(ui);
  const set = useCallback((patch: Partial<Ui>) => {
    S.current = { ...S.current, ...patch };
    setUiState(S.current);
  }, []);
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState(false);
  const [menuMax, setMenuMax] = useState(460);
  const box = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const engineKey = useRef('');
  const run = useRef(0);
  const lastUser = useRef(0);
  const pdfDocs = useRef(new Map<number, Doc>());

  useEffect(() => {
    try {
      localStorage.setItem(PREFS, JSON.stringify(prefs));
    } catch {
      /* not kept */
    }
  }, [prefs]);

  const lang = document.documentElement.lang || navigator.language || 'en';
  const natural = prefs.voice?.startsWith('n:') ? prefs.voice.slice(2) : null;
  const deviceVoice = useMemo(
    () => devices.find((v) => `d:${v.voiceURI}` === prefs.voice) ?? bestDeviceVoice(devices, lang),
    [devices, prefs.voice, lang],
  );
  const PR = useRef({ prefs, natural, deviceVoice });
  PR.current = { prefs, natural, deviceVoice };
  const keyOf = () => (PR.current.natural ? `n:${PR.current.natural}` : `d:${PR.current.deviceVoice?.voiceURI ?? ''}`);

  /** The engine for the chosen voice (a new one when the voice changes). */
  const getEngine = useCallback((): Engine => {
    const { natural: n, deviceVoice: dv, prefs: pf } = PR.current;
    const key = keyOf();
    if (!engine.current || engineKey.current !== key) {
      engine.current?.stop();
      engine.current = n ? new NaturalEngine(n) : new DeviceEngine(dv ?? null);
      engineKey.current = key;
    }
    engine.current.setRate(pf.rate);
    return engine.current;
  }, []);

  // ------------------------------------------------------------- the book's text

  const chapterRoot = (u: number) => document.querySelector<HTMLElement>(`.epub-content[data-chapter="${u}"]`);

  const loadDoc = useCallback(
    async (u: number): Promise<Doc> => {
      if (format === 'pdf') {
        const hit = pdfDocs.current.get(u);
        if (hit) return hit;
        const chunks = await P.current.pdfText(u);
        const unit = pdfUnit(chunks);
        const doc: Doc = { unit: u, u: unit, sents: sentenceRanges(unit.text), chunks };
        pdfDocs.current.set(u, doc);
        if (pdfDocs.current.size > 8) pdfDocs.current.delete(pdfDocs.current.keys().next().value!);
        return doc;
      }
      // EPUB: read the chapter as shown, so the highlight can sit on it
      if (!chapterRoot(u)) P.current.onTurn(u);
      for (let t = 0; t < 150 && !chapterRoot(u); t++) await sleep(100);
      const root = chapterRoot(u);
      if (!root) return { unit: u, u: { text: '', a: new Int32Array(), b: new Int32Array() }, sents: [] };
      const { unit, nodes } = domUnit(root);
      return { unit: u, u: unit, sents: sentenceRanges(unit.text), nodes };
    },
    [format],
  );

  /** The first page from `from` with something to read; 'pictures' when the pages have no text. */
  const findText = useCallback(
    async (from: number, my: number): Promise<Doc | 'pictures' | null | undefined> => {
      let empty = 0;
      for (let u = from; u < P.current.count; u++) {
        const doc = await loadDoc(u).catch(() => null);
        if (my !== run.current) return undefined;
        if (doc?.sents.length) return doc;
        if (++empty >= NO_TEXT_RUN) return 'pictures';
      }
      return null;
    },
    [loadDoc],
  );

  /** Where the reader is looking, as a letter of the doc. */
  const viewIndex = (doc: Doc): number => {
    if (format === 'pdf') {
      if (doc.unit !== P.current.unit) return 0;
      const from = Math.max(0, P.current.offset - 0.01);
      for (let i = 0; i < doc.u.text.length; i++) {
        const c = doc.chunks![doc.u.a[i]];
        if (c && c.y + c.h > from) return i;
      }
      return 0;
    }
    const scroller = document.querySelector('.epub-scroll');
    if (!scroller || !doc.nodes) return 0;
    const top = scroller.getBoundingClientRect().top + 8;
    const k = doc.nodes.findIndex((n) => {
      const r = n.parentElement?.getBoundingClientRect();
      return !!r && r.bottom > top;
    });
    return k <= 0 ? 0 : unitIndex(doc.u, k, 0);
  };

  // ------------------------------------------------------------- saying it

  const ensureNatural = useCallback(
    (my: number, voice: string) =>
      new Promise<boolean>((done) => {
        if (naturalReady(voice)) return done(true);
        const off = loadNatural(voice, (p) => {
          if (my !== run.current) {
            off();
            return done(false);
          }
          if (p === 'ready') {
            off();
            set({ note: null });
            done(true);
          } else if (p instanceof Error) {
            off();
            set({ note: 'The natural voice couldn’t be loaded here, so this device’s voice is reading.' });
            setPrefs((x) => ({ ...x, voice: null }));
            PR.current = { ...PR.current, natural: null };
            done(true);
          } else set({ note: `Getting the natural voice ready… ${Math.round(p * 100)}% (only the first time)` });
        });
      }),
    [set],
  );

  const advanceRef = useRef<(doc: Doc, si: number) => void>(() => {});

  const sayFrom = useCallback(
    async (doc: Doc, si: number, at?: number) => {
      const my = ++run.current;
      engine.current?.stop();
      const nv = PR.current.natural;
      if (nv && !naturalReady(nv)) {
        set({ phase: 'loading', doc, si, word: null });
        if (!(await ensureNatural(my, nv)) || my !== run.current) return;
      }
      const eng = getEngine();
      const [s, e] = doc.sents[si];
      const orig = doc.u.text.slice(s, e);
      const sp = speakableMap(orig);
      const mid = at !== undefined && at > s;
      const from = mid ? origToSpoken(sp, at - s) : 0;
      set({ phase: 'playing', doc, si, word: mid ? [at, at] : null, note: S.current.note?.startsWith('The natural voice couldn') ? S.current.note : null });
      if (format === 'pdf' && doc.unit !== P.current.unit && Date.now() - lastUser.current > 4000) P.current.onTurn(doc.unit);
      eng.say(sp.text.slice(from), {
        onWord: (c) => {
          if (my !== run.current) return;
          const [a, b] = spokenToOrig(sp, orig, from + c);
          set({ word: [s + a, s + b] });
        },
        onEnd: () => {
          if (my === run.current) advanceRef.current(doc, si);
        },
        onError: (msg) => {
          if (my !== run.current) return;
          set({ phase: 'paused', note: `The voice stopped (${msg}). Press play to go on.` });
        },
      });
      // the next sentences, ready ahead of time
      for (const nx of doc.sents.slice(si + 1, si + 3)) eng.prepare(speakableMap(doc.u.text.slice(nx[0], nx[1])).text);
    },
    [format, getEngine, ensureNatural, set],
  );

  const advance = useCallback(
    async (doc: Doc, si: number) => {
      if (si + 1 < doc.sents.length) return sayFrom(doc, si + 1);
      const my = ++run.current;
      set({ phase: 'loading', word: null });
      const next = await findText(doc.unit + 1, my);
      if (next === undefined) return;
      if (next && next !== 'pictures') return sayFrom(next, 0);
      set({ phase: 'done', word: null, note: next === 'pictures' ? PICTURES : null });
    },
    [findText, sayFrom, set],
  );
  advanceRef.current = (d, i) => void advance(d, i);

  /** Start reading at letter `idx` of page/chapter `u` ('view': where the reader is looking). */
  const startAt = useCallback(
    async (u: number, idx: number | 'view') => {
      const my = ++run.current;
      engine.current?.stop();
      set({ phase: 'loading', word: null, note: null });
      const doc = await findText(u, my);
      if (doc === undefined) return;
      if (!doc || doc === 'pictures') return set({ phase: 'done', note: doc === 'pictures' ? PICTURES : null });
      const i = doc.unit !== u ? 0 : idx === 'view' ? viewIndex(doc) : idx;
      const at = wordStart(doc.u.text, i);
      const si = Math.max(0, doc.sents.findIndex(([, e]) => at < e));
      return sayFrom(doc, si, at);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [findText, sayFrom, set],
  );

  // open: start reading where the reader is
  useEffect(() => {
    void startAt(P.current.unit, 'view');
    const stop = () => engine.current?.stop();
    const touched = (e: Event) => {
      if (!(e.target as Element)?.closest?.('.read-aloud')) lastUser.current = Date.now();
    };
    const kinds = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
    window.addEventListener('pagehide', stop);
    for (const t of kinds) document.addEventListener(t, touched, { passive: true, capture: true });
    return () => {
      window.removeEventListener('pagehide', stop);
      for (const t of kinds) document.removeEventListener(t, touched, { capture: true });
      run.current++;
      engine.current?.stop();
      highlights()?.delete('ra-sent');
      highlights()?.delete('ra-word');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------------- controls

  const play = () => {
    primeSpeech();
    const { phase, doc, si, word } = S.current;
    if (phase === 'paused' && doc && engine.current && engineKey.current === keyOf()) {
      // go on from exactly where it stopped
      engine.current.resume();
      set({ phase: 'playing', note: null });
    } else if (phase === 'paused' && doc) void sayFrom(doc, si, word?.[0]);
    else void startAt(P.current.unit, 'view');
  };
  const pause = () => {
    engine.current?.pause();
    set({ phase: 'paused' });
  };
  const step = (d: number) => {
    const { doc, si } = S.current;
    if (!doc) return;
    primeSpeech();
    if (si + d >= doc.sents.length) void advance(doc, si);
    else void sayFrom(doc, Math.max(0, si + d));
  };
  const nextRate = () => {
    const rate = RATES[(RATES.indexOf(prefs.rate) + 1) % RATES.length] ?? 1;
    setPrefs((p) => ({ ...p, rate }));
    PR.current = { ...PR.current, prefs: { ...PR.current.prefs, rate } };
    engine.current?.setRate(rate);
  };
  const chooseVoice = (v: string | null) => {
    setPrefs((p) => ({ ...p, voice: v }));
    PR.current = {
      ...PR.current,
      natural: v?.startsWith('n:') ? v.slice(2) : null,
      deviceVoice: devices.find((x) => `d:${x.voiceURI}` === v) ?? bestDeviceVoice(devices, lang),
    };
    setMenu(false);
    primeSpeech();
    const { doc, si, word, phase } = S.current;
    // carry on in the new voice, from the same word
    if (doc && phase !== 'done') void sayFrom(doc, si, word?.[0]);
  };

  // ------------------------------------------------------------- tap where to start

  useEffect(() => {
    if (!picking) return;
    const h = (e: MouseEvent) => {
      const t = e.target as Element;
      if (t.closest('.read-aloud') || !t.closest('.content')) return;
      e.preventDefault();
      e.stopPropagation();
      setPicking(false);
      void pickAt(e.clientX, e.clientY);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPicking(false);
    document.addEventListener('click', h, true);
    document.addEventListener('keydown', esc);
    document.documentElement.classList.add('ra-picking');
    return () => {
      document.removeEventListener('click', h, true);
      document.removeEventListener('keydown', esc);
      document.documentElement.classList.remove('ra-picking');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picking]);

  const pickAt = async (x: number, y: number) => {
    primeSpeech();
    if (format === 'pdf') {
      const page = document.elementsFromPoint(x, y).find((el) => el.classList.contains('pdf-page')) as HTMLElement | undefined;
      if (!page) return;
      const u = Number(page.dataset.page);
      const r = page.getBoundingClientRect();
      const fx = (x - r.left) / r.width;
      const fy = (y - r.top) / r.height;
      const doc = await loadDoc(u);
      let best = -1;
      let score = Infinity;
      doc.chunks!.forEach((c, i) => {
        if (!c.s.trim()) return;
        const dy = fy < c.y ? c.y - fy : fy > c.y + c.h ? fy - c.y - c.h : 0;
        const dx = fx < c.x ? c.x - fx : fx > c.x + c.w ? fx - c.x - c.w : 0;
        const sc = dy * 6 + dx;
        if (sc < score) {
          score = sc;
          best = i;
        }
      });
      if (best < 0) return startAt(u, 0);
      const c = doc.chunks![best];
      const k = Math.round(Math.max(0, Math.min(1, (fx - c.x) / Math.max(1e-6, c.w))) * c.s.length);
      return startAt(u, unitIndex(doc.u, best, Math.min(k, c.s.length - 1)));
    }
    const d = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    const pos = d.caretPositionFromPoint?.(x, y);
    const range = pos ? null : document.caretRangeFromPoint?.(x, y);
    const node = pos?.offsetNode ?? range?.startContainer;
    const off = pos?.offset ?? range?.startOffset ?? 0;
    const root = (node instanceof Element ? node : node?.parentElement)?.closest('.epub-content') as HTMLElement | null;
    if (!node || !root) return;
    const u = Number(root.dataset.chapter);
    const { unit, nodes } = domUnit(root);
    const k = nodes.indexOf(node as Text);
    return startAt(u, k < 0 ? 0 : unitIndex(unit, k, off));
  };

  // ------------------------------------------------------------- highlight

  const { doc, si, word, phase } = ui;
  const sent = doc?.sents[si];
  const showMarks = prefs.highlight && !!doc && !!sent && phase !== 'done';

  const pageEl = showMarks && format === 'pdf' ? document.querySelector(`.pdf-page[data-page="${doc!.unit}"]`) : null;
  const marks =
    pageEl && doc && sent ? (
      <div className="ra-hl" aria-hidden="true">
        {pdfRects(doc, sent[0], sent[1]).map((r, i) => (
          <span key={`s${i}`} className="ra-hl-sent" style={pct(r)} />
        ))}
        {word &&
          word[1] > word[0] &&
          pdfRects(doc, word[0], word[1]).map((r, i) => <span key={`w${i}`} className="ra-hl-word" style={pct(r, 0.002)} />)}
      </div>
    ) : null;

  // EPUB: the browser's own highlights over the chapter's text
  useEffect(() => {
    const reg = highlights();
    const HL = (window as unknown as { Highlight?: new (...r: Range[]) => { [Symbol.iterator](): Iterator<Range> } }).Highlight;
    if (format !== 'epub' || !reg || !HL) return;
    reg.delete('ra-sent');
    reg.delete('ra-word');
    if (!showMarks || !doc?.nodes || !sent) return;
    // the chapter was drawn again (new moves found): find its text afresh
    if (doc.nodes.length && !doc.nodes[0].isConnected) {
      const root = chapterRoot(doc.unit);
      if (root) doc.nodes = domUnit(root).nodes;
    }
    const range = (s: number, e: number) => {
      let i = s;
      let j = e - 1;
      while (i <= j && doc.u.b[i] < 0) i++;
      while (j >= i && doc.u.b[j] < 0) j--;
      if (i > j) return null;
      const a = doc.nodes![doc.u.a[i]];
      const z = doc.nodes![doc.u.a[j]];
      if (!a?.isConnected || !z?.isConnected) return null;
      const r = document.createRange();
      r.setStart(a, Math.min(doc.u.b[i], a.length));
      r.setEnd(z, Math.min(doc.u.b[j] + 1, z.length));
      return r;
    };
    const rs = range(sent[0], sent[1]);
    if (rs) reg.set('ra-sent', new HL(rs));
    const rw = word && word[1] > word[0] ? range(word[0], word[1]) : null;
    if (rw) reg.set('ra-word', new HL(rw));
  }, [format, showMarks, doc, sent, word]);

  // keep what's being read in view, unless the reader is looking elsewhere
  useEffect(() => {
    if (!showMarks || phase !== 'playing' || Date.now() - lastUser.current < 4000) return;
    const scroller = document.querySelector(format === 'pdf' ? '.pdf-scroll' : '.epub-scroll');
    if (!scroller) return;
    let r: DOMRect | null = null;
    if (format === 'pdf') r = document.querySelector('.ra-hl-word, .ra-hl-sent')?.getBoundingClientRect() ?? null;
    else {
      const hl = highlights()?.get('ra-word') ?? highlights()?.get('ra-sent');
      const first = hl ? [...hl][0] : null;
      r = first?.getBoundingClientRect() ?? null;
    }
    if (!r || (!r.width && !r.height)) return;
    const box = scroller.getBoundingClientRect();
    const player = document.querySelector('.read-aloud')?.getBoundingClientRect();
    const bottom = Math.min(box.bottom, player ? player.top : box.bottom) - 12;
    if (r.top < box.top + 8 || r.bottom > bottom) scroller.scrollBy({ top: r.top - (box.top + (bottom - box.top) * 0.3), behavior: 'smooth' });
  }, [showMarks, phase, word, si, doc, format]);

  // ------------------------------------------------------------- the player

  const lineText = doc && sent ? doc.u.text.slice(sent[0], sent[1]) : '';
  const line =
    prefs.highlight && word && sent && word[1] > word[0] ? (
      <>
        {lineText.slice(0, word[0] - sent[0])}
        <mark>{lineText.slice(word[0] - sent[0], word[1] - sent[0])}</mark>
        {lineText.slice(word[1] - sent[0])}
      </>
    ) : (
      lineText
    );
  const base = lang.slice(0, 2).toLowerCase();
  const sameLang = devices.filter((v) => v.lang.toLowerCase().startsWith(base));
  const deviceList = sameLang.length ? sameLang : devices;
  const chosen = natural ? `n:${natural}` : deviceVoice ? `d:${deviceVoice.voiceURI}` : null;
  const where = doc ? `${format === 'pdf' ? 'Page' : 'Chapter'} ${doc.unit + 1}` : '';

  return (
    <>
      {pageEl && marks && createPortal(marks, pageEl)}
      <div ref={box} className={`read-aloud ${picking ? 'is-picking' : ''}`} style={{ bottom: props.bottom + 10 }} role="region" aria-label="Read aloud">
        <div className="ra-line">
          {picking ? (
            <span className="ra-pick-hint">Tap a word to start reading from there.</span>
          ) : ui.note && phase !== 'playing' ? (
            <span className="muted">{ui.note}</span>
          ) : phase === 'done' ? (
            <span className="muted">That’s the end of the book.</span>
          ) : !doc ? (
            <span className="muted">Getting the {format === 'pdf' ? 'page' : 'chapter'} ready…</span>
          ) : (
            <>
              <span className="ra-where">
                {where}
                {phase === 'paused' ? ' · paused' : ''}
              </span>
              {line}
            </>
          )}
        </div>
        <div className="ra-controls">
          <button className="icon-btn" onClick={() => step(-1)} disabled={!doc} aria-label="Back a sentence" title="Back a sentence">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M6 5h2v14H6zM20 5v14L9 12z" />
            </svg>
          </button>
          {phase === 'playing' ? (
            <button className="ra-play" onClick={pause} aria-label="Pause" title="Pause">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
              </svg>
            </button>
          ) : (
            <button className="ra-play" onClick={play} disabled={phase === 'loading'} aria-label="Play" title="Play">
              {phase === 'loading' ? (
                <span className="spinner" />
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M8 5v14l11-7z" />
                </svg>
              )}
            </button>
          )}
          <button className="icon-btn" onClick={() => step(1)} disabled={!doc} aria-label="Next sentence" title="Next sentence">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M16 5h2v14h-2zM4 5v14l11-7z" />
            </svg>
          </button>
          <button className="ra-chip" onClick={nextRate} aria-label={`Speed ${prefs.rate} times`} title="Speed">
            {prefs.rate}×
          </button>
          <button
            className={`ra-chip ${picking ? 'on' : ''}`}
            onClick={() => {
              primeSpeech();
              setPicking((v) => !v);
            }}
            aria-pressed={picking}
            title="Choose where to start: tap a word in the book"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z" />
              <circle cx="12" cy="10" r="2.2" />
            </svg>
            {picking ? 'Cancel' : 'Start here'}
          </button>
          <div className="ra-menu-anchor">
            <button
              className={`icon-btn ${menu ? 'on' : ''}`}
              onClick={() => {
                // the menu opens upwards: no taller than the room above the player
                setMenuMax(Math.max(180, Math.min(460, (box.current?.getBoundingClientRect().top ?? 470) - 14)));
                setMenu((v) => !v);
              }} aria-expanded={menu} aria-label="Voice and highlight" title="Voice and highlight">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
                <circle cx="16" cy="7" r="2" />
                <circle cx="10" cy="17" r="2" />
              </svg>
            </button>
          </div>
          <button className="icon-btn ra-close" onClick={props.onClose} aria-label="Stop reading aloud" title="Stop">
            <IconClose size={16} />
          </button>
        </div>
        {menu && (
          <div className="popover ra-menu" role="dialog" aria-label="Voice and highlight" style={{ maxHeight: menuMax }}>
            <label className="ra-toggle">
              <span>
                Highlight as it reads
                <small>A soft mark follows the voice, word by word.</small>
              </span>
              <input type="checkbox" checked={prefs.highlight} onChange={(e) => setPrefs((p) => ({ ...p, highlight: e.target.checked }))} />
            </label>
            {canSpeakNatural && (
              <>
                <div className="ra-menu-head">
                  Natural voices
                  <small>The most human-sounding. Made on this device; each downloads once (about 60 MB).</small>
                </div>
                <div className="ra-voices">
                  {NATURAL_VOICES.map((v) => (
                    <button key={v.id} className={`ra-voice ${chosen === `n:${v.id}` ? 'on' : ''}`} onClick={() => chooseVoice(`n:${v.id}`)}>
                      {v.name}
                      <small>{v.sub}</small>
                    </button>
                  ))}
                </div>
              </>
            )}
            {deviceList.length > 0 && (
              <>
                <div className="ra-menu-head">
                  This device’s voices
                  <small>Start straight away; how they sound depends on the device.</small>
                </div>
                <div className="ra-voices">
                  {deviceList.map((v) => (
                    <button key={v.voiceURI} className={`ra-voice ${chosen === `d:${v.voiceURI}` ? 'on' : ''}`} onClick={() => chooseVoice(`d:${v.voiceURI}`)}>
                      {v.name.replace(/^(Microsoft|Google|Apple)\s+/, '').replace(/\s*\((?:English|[^()]*\([^()]*\))[^)]*\)$/, '')}
                      <small>{v.lang}</small>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function pdfRects(d: Doc, s: number, e: number): Rect[] {
  const by = new Map<number, [number, number]>();
  for (let i = s; i < e; i++) {
    const b = d.u.b[i];
    if (b < 0) continue;
    const k = d.u.a[i];
    const m = by.get(k);
    by.set(k, m ? [Math.min(m[0], b), Math.max(m[1], b)] : [b, b]);
  }
  const out: Rect[] = [];
  for (const [k, [b0, b1]] of [...by].sort((x, y) => x[0] - y[0])) {
    const c = d.chunks![k];
    const len = Math.max(1, c.s.length);
    const r: Rect = [c.x + (c.w * b0) / len, c.y, (c.w * (b1 + 1 - b0)) / len, c.h];
    const last = out[out.length - 1];
    // pieces of one line join into one mark
    if (last && Math.abs(last[1] - r[1]) < r[3] * 0.5 && r[0] - (last[0] + last[2]) < 0.03 && r[0] >= last[0]) {
      const x1 = Math.max(last[0] + last[2], r[0] + r[2]);
      const y0 = Math.min(last[1], r[1]);
      const y1 = Math.max(last[1] + last[3], r[1] + r[3]);
      out[out.length - 1] = [last[0], y0, x1 - last[0], y1 - y0];
    } else out.push(r);
  }
  return out;
}

function pct(r: Rect, pad = 0) {
  return {
    left: `${(r[0] - pad) * 100}%`,
    top: `${(r[1] - pad) * 100}%`,
    width: `${(r[2] + pad * 2) * 100}%`,
    height: `${(r[3] + pad * 2) * 100}%`,
  };
}
