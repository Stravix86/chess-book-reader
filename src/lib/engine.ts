import { fenSide, uciToSanLine } from './chess';

export interface EngineLine {
  multipv: number;
  depth: number;
  /** centipawns from White's point of view */
  cp?: number;
  /** mate in N from White's point of view (negative = Black mates) */
  mate?: number;
  pv: string[];
  san: { san: string; fen: string; uci: string }[];
}

export interface EngineState {
  status: 'off' | 'loading' | 'thinking' | 'done' | 'error';
  fen: string | null;
  depth: number;
  nps: number;
  lines: EngineLine[];
  error?: string;
}

type Listener = (s: EngineState) => void;

const ENGINE_URL = `${import.meta.env.BASE_URL}engine/stockfish-19-lite-single.js`;

/**
 * Thin UCI wrapper around Stockfish (WASM, single threaded).
 * Only one search runs at a time: changing position stops the current search and
 * starts the next one once the engine has acknowledged with `bestmove`.
 */
export class Engine {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private searching = false;
  private next: { fen: string } | null = null;
  private listeners = new Set<Listener>();
  private lines = new Map<number, EngineLine>();
  multiPv = 3;
  maxDepth = 22;
  state: EngineState = { status: 'off', fen: null, depth: 0, nps: 0, lines: [] };

  subscribe(l: Listener) {
    this.listeners.add(l);
    l(this.state);
    return () => {
      this.listeners.delete(l);
    };
  }

  private emit(patch: Partial<EngineState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l(this.state));
  }

  private boot() {
    if (this.ready) return this.ready;
    this.emit({ status: 'loading' });
    this.ready = new Promise<void>((resolve, reject) => {
      try {
        const w = new Worker(ENGINE_URL);
        this.worker = w;
        const timer = setTimeout(() => reject(new Error('Engine took too long to start')), 20000);
        w.onerror = (e) => {
          clearTimeout(timer);
          reject(new Error(e.message || 'Engine failed to load'));
        };
        w.onmessage = (e) => {
          const line = String(e.data);
          if (line === 'uciok') w.postMessage('isready');
          else if (line === 'readyok') {
            clearTimeout(timer);
            w.onmessage = (ev) => this.onLine(String(ev.data));
            resolve();
          }
        };
        w.postMessage('uci');
      } catch (err) {
        reject(err as Error);
      }
    }).catch((err: Error) => {
      this.ready = null;
      this.worker?.terminate();
      this.worker = null;
      this.emit({ status: 'error', error: err.message });
      throw err;
    });
    return this.ready;
  }

  async analyze(fen: string) {
    this.next = { fen };
    try {
      await this.boot();
    } catch {
      return;
    }
    if (this.searching) {
      this.worker!.postMessage('stop');
      return; // will start from onLine('bestmove')
    }
    this.startNext();
  }

  private startNext() {
    const job = this.next;
    this.next = null;
    if (!job || !this.worker) return;
    this.lines.clear();
    this.searching = true;
    this.emit({ status: 'thinking', fen: job.fen, depth: 0, lines: [], nps: 0 });
    const w = this.worker;
    w.postMessage(`setoption name MultiPV value ${this.multiPv}`);
    w.postMessage(`position fen ${job.fen}`);
    w.postMessage(`go depth ${this.maxDepth}`);
  }

  stop() {
    this.next = null;
    if (this.searching) this.worker?.postMessage('stop');
    this.emit({ status: 'off', fen: null, lines: [], depth: 0 });
  }

  /** Re-run the current position, e.g. after changing the number of lines. */
  restart() {
    if (this.state.fen && this.state.status !== 'off') this.analyze(this.state.fen);
  }

  private onLine(line: string) {
    if (line.startsWith('bestmove')) {
      this.searching = false;
      if (this.next) this.startNext();
      else if (this.state.status === 'thinking') this.emit({ status: 'done' });
      return;
    }
    if (!line.startsWith('info') || !line.includes(' pv ') || this.next) return;
    const fen = this.state.fen;
    if (!fen) return;
    const tok = line.split(' ');
    const get = (k: string) => {
      const i = tok.indexOf(k);
      return i >= 0 ? tok[i + 1] : undefined;
    };
    const depth = Number(get('depth') ?? 0);
    const multipv = Number(get('multipv') ?? 1);
    const pvIdx = tok.indexOf('pv');
    const pv = tok.slice(pvIdx + 1);
    const sign = fenSide(fen) === 'w' ? 1 : -1;
    const scoreIdx = tok.indexOf('score');
    let cp: number | undefined;
    let mate: number | undefined;
    if (scoreIdx >= 0) {
      const kind = tok[scoreIdx + 1];
      const val = Number(tok[scoreIdx + 2]);
      if (kind === 'cp') cp = val * sign;
      else if (kind === 'mate') mate = val * sign;
    }
    if (tok.includes('lowerbound') || tok.includes('upperbound')) return;
    this.lines.set(multipv, { multipv, depth, cp, mate, pv, san: uciToSanLine(fen, pv, 16) });
    const lines = [...this.lines.values()]
      .filter((l) => l.multipv <= this.multiPv)
      .sort((a, b) => a.multipv - b.multipv);
    this.emit({ lines, depth: Math.max(this.state.depth, depth), nps: Number(get('nps') ?? this.state.nps) });
  }
}

export function formatEval(l: Pick<EngineLine, 'cp' | 'mate'> | undefined): string {
  if (!l) return '0.0';
  if (l.mate !== undefined) return l.mate === 0 ? '#' : `${l.mate > 0 ? '' : '-'}M${Math.abs(l.mate)}`;
  const v = (l.cp ?? 0) / 100;
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(Math.abs(v) >= 10 ? 1 : 2)}`;
}

/** 0..1 bar fill for White, using a logistic curve. */
export function evalToBar(l: Pick<EngineLine, 'cp' | 'mate'> | undefined): number {
  if (!l) return 0.5;
  if (l.mate !== undefined) return l.mate > 0 ? 1 : l.mate < 0 ? 0 : 0.5;
  const cp = l.cp ?? 0;
  return 1 / (1 + Math.exp(-0.0045 * cp));
}

export const engine = new Engine();
