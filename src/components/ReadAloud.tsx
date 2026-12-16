import { useCallback, useEffect, useRef, useState } from 'react';
import { sentences, speakable } from '../lib/speech';
import { IconClose } from './Icons';

export const canReadAloud =
  typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';

/** Call straight from the tap that opens the player: some phones only let a
 *  page speak if the first words start inside a tap. */
export function primeSpeech() {
  if (!canReadAloud) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

const RATES = [1, 1.25, 1.5, 0.75];
const PREFS = 'cbr.readAloud.v1';
type Prefs = { rate: number; voice: string | null };
function loadPrefs(): Prefs {
  try {
    return { rate: 1, voice: null, ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') };
  } catch {
    return { rate: 1, voice: null };
  }
}

// the joke voices some computers come with
const NOVELTY = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Deranged|Hysterical|Pipe Organ|Princess)\b/i;

function useVoices() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    if (!canReadAloud) return;
    const h = () => setVoices(speechSynthesis.getVoices().filter((v) => !NOVELTY.test(v.name)));
    speechSynthesis.addEventListener('voiceschanged', h);
    h();
    return () => speechSynthesis.removeEventListener('voiceschanged', h);
  }, []);
  return voices;
}

/** The nicest-sounding voice for the language, if the device has several. */
function bestVoice(voices: SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | null {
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

interface Props {
  /** The page or chapter the reader shows now. */
  unit: number;
  count: number;
  /** "page" or "chapter", for the labels */
  noun: string;
  /** The text of a page/chapter; `fromHere` = from where the reader is scrolled to. */
  loadText: (unit: number, fromHere: boolean) => Promise<string>;
  /** The voice has moved on to the next page: show it. */
  onTurn: (unit: number) => void;
  onClose: () => void;
  bottom: number;
}

/** A small player over the page: reads the book out loud, page after page. */
export function ReadAloud({ unit, count, noun, loadText, onTurn, onClose, bottom }: Props) {
  const voices = useVoices();
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [lines, setLines] = useState<string[]>([]);
  const [idx, setIdx] = useState(0);
  const [readUnit, setReadUnit] = useState(unit);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(true);
  const [done, setDone] = useState(false);
  const [showVoices, setShowVoices] = useState(false);
  const token = useRef(0);
  const live = useRef({ lines, idx, readUnit, playing, prefs, unit });
  live.current = { lines, idx, readUnit, playing, prefs, unit };

  const lang = document.documentElement.lang || navigator.language || 'en';
  const voice = voices.find((v) => v.voiceURI === prefs.voice) ?? bestVoice(voices, lang);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const fns = useRef({ loadText, onTurn });
  fns.current = { loadText, onTurn };

  useEffect(() => {
    try {
      localStorage.setItem(PREFS, JSON.stringify(prefs));
    } catch {
      /* not kept */
    }
  }, [prefs]);

  const stopVoice = () => {
    token.current++;
    speechSynthesis.cancel();
  };

  // loads a page and says it from line `at`; empty pages are skipped
  const start = useCallback(
    async (u: number, fromHere: boolean, at = 0) => {
      const my = ++token.current;
      speechSynthesis.cancel();
      setBusy(true);
      setDone(false);
      let page = u;
      let got: string[] = [];
      while (page < count) {
        got = sentences(await fns.current.loadText(page, fromHere && page === u).catch(() => ''));
        if (my !== token.current) return;
        if (got.length) break;
        page++;
      }
      setBusy(false);
      if (!got.length) {
        setPlaying(false);
        setDone(true);
        return;
      }
      if (page !== live.current.unit) fns.current.onTurn(page);
      setReadUnit(page);
      setLines(got);
      setIdx(Math.min(at, got.length - 1));
      setPlaying(true);
    },
    [count],
  );

  // say the current line; at its end, the next one (or the next page)
  useEffect(() => {
    if (!playing || busy || !lines.length) return;
    const my = ++token.current;
    const u = new SpeechSynthesisUtterance(speakable(lines[idx]));
    const voice = voiceRef.current;
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    }
    u.rate = prefs.rate;
    u.onend = () => {
      if (my !== token.current) return;
      if (idx + 1 < lines.length) setIdx(idx + 1);
      else if (readUnit + 1 < count) void start(readUnit + 1, false);
      else {
        setPlaying(false);
        setDone(true);
      }
    };
    u.onerror = (e) => {
      if (my !== token.current || e.error === 'interrupted' || e.error === 'canceled') return;
      setPlaying(false);
    };
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    // Chrome on some computers stops a voice that runs long; a nudge keeps it going
    const keep = setInterval(() => {
      if (voice && !voice.localService && my === token.current && speechSynthesis.speaking && !speechSynthesis.paused) {
        speechSynthesis.pause();
        speechSynthesis.resume();
      }
    }, 10000);
    return () => clearInterval(keep);
  }, [playing, busy, lines, idx, voice?.voiceURI, prefs.rate, readUnit, count, start]);

  // open: start reading where the reader is
  useEffect(() => {
    void start(unit, true);
    const stop = () => stopVoice();
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stopVoice();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const play = () => {
    // the reader moved to another page while paused: read from there
    if (unit !== readUnit || done) {
      primeSpeech();
      void start(unit, true);
      return;
    }
    primeSpeech();
    setPlaying(true);
  };
  const pause = () => {
    stopVoice();
    setPlaying(false);
  };
  const step = (d: number) => {
    const n = idx + d;
    if (n >= 0 && n < lines.length) {
      stopVoice();
      setIdx(n);
    } else if (d > 0 && readUnit + 1 < count) void start(readUnit + 1, false);
    else if (d < 0 && n < 0) {
      stopVoice();
      setIdx(0);
    }
  };
  const nextRate = () => setPrefs((p) => ({ ...p, rate: RATES[(RATES.indexOf(p.rate) + 1) % RATES.length] ?? 1 }));

  const base = lang.slice(0, 2).toLowerCase();
  const choices = voices.filter((v) => v.lang.toLowerCase().startsWith(base));
  const list = choices.length ? choices : voices;

  return (
    <div className="read-aloud" style={{ bottom: bottom + 14 }} role="region" aria-label="Read aloud">
      <div className="ra-line" aria-live="off">
        {busy ? (
          <span className="muted">Getting the {noun} ready…</span>
        ) : done ? (
          <span className="muted">That’s the end of the book.</span>
        ) : (
          <>
            <span className="ra-where">
              {noun === 'page' ? 'Page' : 'Chapter'} {readUnit + 1}
            </span>
            {lines[idx]}
          </>
        )}
      </div>
      <div className="ra-controls">
        <button className="icon-btn" onClick={() => step(-1)} disabled={busy} aria-label="Back a sentence" title="Back a sentence">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6 5h2v14H6zM20 5v14L9 12z" />
          </svg>
        </button>
        {playing ? (
          <button className="ra-play" onClick={pause} aria-label="Pause" title="Pause">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
            </svg>
          </button>
        ) : (
          <button className="ra-play" onClick={play} disabled={busy} aria-label="Read aloud" title="Play">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M8 5v14l11-7z" />
            </svg>
          </button>
        )}
        <button className="icon-btn" onClick={() => step(1)} disabled={busy} aria-label="Next sentence" title="Next sentence">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M16 5h2v14h-2zM4 5v14l11-7z" />
          </svg>
        </button>
        <button className="ra-rate" onClick={nextRate} aria-label={`Speed ${prefs.rate} times`} title="Speed">
          {prefs.rate}×
        </button>
        {list.length > 1 && (
          <div className="ra-voice-anchor">
            <button className={`ra-rate ${showVoices ? 'on' : ''}`} onClick={() => setShowVoices((v) => !v)} aria-expanded={showVoices} title="Voice">
              Voice
            </button>
            {showVoices && (
              <div className="popover ra-voices" role="listbox" aria-label="Voice">
                {list.map((v) => (
                  <button
                    key={v.voiceURI}
                    role="option"
                    aria-selected={v.voiceURI === voice?.voiceURI}
                    className={v.voiceURI === voice?.voiceURI ? 'on' : ''}
                    onClick={() => {
                      setPrefs((p) => ({ ...p, voice: v.voiceURI }));
                      setShowVoices(false);
                    }}
                  >
                    {v.name.replace(/^(Microsoft|Google|Apple)\s+/, '').replace(/\s*\((?:English|[^()]*\([^()]*\))[^)]*\)$/, '')}
                    <small>{v.lang}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <button className="icon-btn ra-close" onClick={onClose} aria-label="Stop reading aloud" title="Stop">
          <IconClose size={16} />
        </button>
      </div>
    </div>
  );
}
