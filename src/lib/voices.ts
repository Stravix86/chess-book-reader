// The voices that read a book aloud: this device's own, and natural ones (Piper).
// Both say one sentence at a time and report each word as they reach it.

export const canSpeakDevice =
  typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';

export interface Said {
  /** reached the spoken letter `c` (the start of a word) */
  onWord: (c: number) => void;
  onEnd: () => void;
  onError: (msg: string) => void;
}

export interface Engine {
  say(text: string, ev: Said): void;
  /** get a sentence ready ahead of time */
  prepare(text: string): void;
  pause(): void;
  resume(): void;
  stop(): void;
  setRate(r: number): void;
}

// ------------------------------------------------------------------ this device

// the joke voices some computers come with
const NOVELTY =
  /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Deranged|Hysterical|Pipe Organ|Princess)\b/i;

export function deviceVoices(): SpeechSynthesisVoice[] {
  return canSpeakDevice ? speechSynthesis.getVoices().filter((v) => !NOVELTY.test(v.name)) : [];
}

/** The nicest-sounding voice for the language, if the device has several. */
export function bestDeviceVoice(voices: SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | null {
  const base = lang.slice(0, 2).toLowerCase();
  const same = voices.filter((v) => v.lang.toLowerCase().startsWith(base));
  const pool = same.length ? same : voices;
  const score = (v: SpeechSynthesisVoice) =>
    (/natural|neural|premium|enhanced/i.test(v.name) ? 8 : 0) +
    (/google/i.test(v.name) ? 4 : 0) +
    (/samantha|daniel|karen|serena|ava|allison/i.test(v.name) ? 3 : 0) +
    (v.lang.toLowerCase() === lang.toLowerCase() ? 2 : 0) +
    (v.localService ? 1 : 0) +
    (v.default ? 1 : 0);
  return [...pool].sort((a, b) => score(b) - score(a))[0] ?? null;
}

export class DeviceEngine implements Engine {
  private tok = 0;
  private text = '';
  private last = 0;
  private ev: Said | null = null;
  private rate = 1;
  private sawWord = false;
  private nativePause = false;
  private keep: ReturnType<typeof setInterval> | null = null;
  constructor(private voice: SpeechSynthesisVoice | null) {}

  say(text: string, ev: Said) {
    this.text = text;
    this.ev = ev;
    this.last = 0;
    this.nativePause = false;
    this.run(0);
  }
  prepare() {}

  private run(from: number) {
    const my = ++this.tok;
    this.clearKeep();
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(this.text.slice(from));
    if (this.voice) {
      u.voice = this.voice;
      u.lang = this.voice.lang;
    }
    u.rate = this.rate;
    u.onstart = () => my === this.tok && this.ev?.onWord(from);
    u.onboundary = (e) => {
      if (my !== this.tok || (e.name && e.name !== 'word')) return;
      this.sawWord = true;
      this.last = from + e.charIndex;
      this.ev?.onWord(this.last);
    };
    u.onend = () => {
      if (my !== this.tok) return;
      this.tok++;
      this.clearKeep();
      this.ev?.onEnd();
    };
    u.onerror = (e) => {
      if (my !== this.tok || e.error === 'interrupted' || e.error === 'canceled') return;
      this.ev?.onError(e.error);
    };
    speechSynthesis.speak(u);
    // Chrome stops an online voice that runs long; a nudge keeps it going
    if (this.voice && !this.voice.localService) {
      this.keep = setInterval(() => {
        if (my === this.tok && speechSynthesis.speaking && !speechSynthesis.paused) {
          speechSynthesis.pause();
          speechSynthesis.resume();
        }
      }, 10000);
    }
  }
  private clearKeep() {
    if (this.keep) clearInterval(this.keep);
    this.keep = null;
  }

  pause() {
    // where the voice tells us its words, stop and later go on from the last one;
    // otherwise the browser's own pause
    if (this.sawWord) {
      this.tok++;
      this.clearKeep();
      speechSynthesis.cancel();
    } else {
      this.nativePause = true;
      speechSynthesis.pause();
    }
  }
  resume() {
    if (this.nativePause) {
      this.nativePause = false;
      speechSynthesis.resume();
      return;
    }
    this.run(this.last);
  }
  stop() {
    this.tok++;
    this.clearKeep();
    speechSynthesis.cancel();
  }
  setRate(r: number) {
    this.rate = r;
  }
}

// ------------------------------------------------------------------ natural (Piper)

export const NATURAL_VOICES = [
  { id: 'en_US-hfc_female-medium', name: 'Hannah', sub: 'American · woman' },
  { id: 'en_US-lessac-medium', name: 'Linda', sub: 'American · woman' },
  { id: 'en_US-ryan-medium', name: 'Ryan', sub: 'American · man' },
  { id: 'en_US-hfc_male-medium', name: 'Henry', sub: 'American · man' },
  { id: 'en_GB-cori-medium', name: 'Cori', sub: 'British · woman' },
  { id: 'en_GB-alan-medium', name: 'Alan', sub: 'British · man' },
] as const;

export const canSpeakNatural = typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';

type Out =
  | { type: 'progress'; voice: string; p: number }
  | { type: 'ready'; voice: string }
  | { type: 'failed'; voice: string; msg: string }
  | { type: 'audio'; id: number; wav: Blob }
  | { type: 'error'; id: number; msg: string };

let worker: Worker | null = null;
const readyVoices = new Set<string>();
const waiting = new Map<number, { ok: (url: string) => void; fail: (e: Error) => void }>();
const loadListeners = new Set<(voice: string, p: number | 'ready' | Error) => void>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./piperWorker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<Out>) => {
    const m = e.data;
    if (m.type === 'progress') loadListeners.forEach((f) => f(m.voice, m.p));
    else if (m.type === 'ready') {
      readyVoices.add(m.voice);
      loadListeners.forEach((f) => f(m.voice, 'ready'));
    } else if (m.type === 'failed') loadListeners.forEach((f) => f(m.voice, new Error(m.msg)));
    else if (m.type === 'audio') {
      waiting.get(m.id)?.ok(URL.createObjectURL(m.wav));
      waiting.delete(m.id);
    } else if (m.type === 'error') {
      waiting.get(m.id)?.fail(new Error(m.msg));
      waiting.delete(m.id);
    }
  };
  return worker;
}

/** Downloads (once) and starts a natural voice; reports progress 0–1, then 'ready'. */
export function loadNatural(voice: string, on: (p: number | 'ready' | Error) => void): () => void {
  const f = (v: string, p: number | 'ready' | Error) => v === voice && on(p);
  loadListeners.add(f);
  if (readyVoices.has(voice)) on('ready');
  else getWorker().postMessage({ type: 'load', voice });
  return () => loadListeners.delete(f);
}
export const naturalReady = (voice: string) => readyVoices.has(voice);

// one <audio> for everything: on phones, once it has played from a tap it may play again
let audioEl: HTMLAudioElement | null = null;
export function sharedAudio(): HTMLAudioElement {
  audioEl ??= new Audio();
  return audioEl;
}

/** A moment of silence, played inside a tap so the page may speak afterwards. */
function silence(): string {
  const n = 800;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 16000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, 'data');
  v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
let silent: string | null = null;

/** Call straight from a tap: some phones only let a page speak if it starts inside one. */
export function primeSpeech() {
  if (canSpeakDevice) {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
  }
  const a = sharedAudio();
  if (a.paused) {
    silent ??= silence();
    a.src = silent;
    a.play().catch(() => {});
  }
}

let nextId = 1;

export class NaturalEngine implements Engine {
  private tok = 0;
  private rate = 1;
  private cache = new Map<string, { id: number; url: Promise<string> }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(private voice: string) {}

  private get(text: string) {
    let hit = this.cache.get(text);
    if (!hit) {
      const id = nextId++;
      const url = new Promise<string>((ok, fail) => waiting.set(id, { ok, fail }));
      getWorker().postMessage({ type: 'say', id, text, voice: this.voice });
      hit = { id, url };
      this.cache.set(text, hit);
      // keep a few
      while (this.cache.size > 6) {
        const [k, old] = this.cache.entries().next().value!;
        this.cache.delete(k);
        getWorker().postMessage({ type: 'drop', ids: [old.id] });
        void old.url.then((u) => URL.revokeObjectURL(u), () => {});
      }
    }
    return hit.url;
  }

  prepare(text: string) {
    void this.get(text).catch(() => {});
  }

  say(text: string, ev: Said) {
    const my = ++this.tok;
    this.stopTimer();
    const a = sharedAudio();
    a.pause();
    // the voice is said evenly, so each word's moment is worked out from its share
    const words: { at: number; w: number }[] = [];
    for (const m of text.matchAll(/\S+/g)) words.push({ at: m.index!, w: m[0].length + 1 + (/[.!?]$/.test(m[0]) ? 6 : /[,;:]$/.test(m[0]) ? 3 : 0) });
    const total = words.reduce((s, x) => s + x.w, 0) || 1;
    this.get(text).then(
      (url) => {
        if (my !== this.tok) return;
        a.src = url;
        a.playbackRate = this.rate;
        a.preservesPitch = true;
        a.onended = () => {
          if (my !== this.tok) return;
          this.stopTimer();
          ev.onEnd();
        };
        a.play().catch((e: Error) => my === this.tok && ev.onError(e.message));
        let shown = -1;
        this.timer = setInterval(() => {
          if (my !== this.tok || !a.duration || !isFinite(a.duration)) return;
          // a little silence at each end
          const f = Math.max(0, Math.min(1, (a.currentTime - 0.12) / Math.max(0.1, a.duration - 0.3)));
          let acc = 0;
          let i = 0;
          for (; i < words.length - 1; i++) {
            acc += words[i].w;
            if (acc / total > f) break;
          }
          if (i !== shown) {
            shown = i;
            ev.onWord(words[i]?.at ?? 0);
          }
        }, 60);
      },
      (e: Error) => my === this.tok && ev.onError(e.message),
    );
  }
  private stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  pause() {
    sharedAudio().pause();
  }
  resume() {
    sharedAudio().play().catch(() => {});
  }
  stop() {
    this.tok++;
    this.stopTimer();
    sharedAudio().pause();
  }
  setRate(r: number) {
    this.rate = r;
    sharedAudio().playbackRate = r;
  }
}
