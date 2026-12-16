// Natural voices: Piper speech models, run on this device, away from the page.
// A voice (~60 MB) is downloaded the first time it's chosen and kept on the device.
import { TtsSession } from '@mintplex-labs/piper-tts-web';

type In = { type: 'load'; voice: string } | { type: 'say'; id: number; text: string; voice: string } | { type: 'drop'; ids: number[] };

const sessions = new Map<string, Promise<TtsSession>>();

function session(voice: string) {
  let s = sessions.get(voice);
  if (!s) {
    // the library keeps one session; a new voice needs a new one
    (TtsSession as unknown as { _instance: TtsSession | null })._instance = null;
    s = TtsSession.create({
      voiceId: voice as never,
      progress: (p: { url?: string; loaded: number; total: number }) => {
        if (p.url?.startsWith('tts://') || !p.total) return;
        postMessage({ type: 'progress', voice, p: p.loaded / p.total });
      },
    });
    s.catch(() => sessions.delete(voice));
    sessions.set(voice, s);
  }
  return s;
}

// one sentence at a time, in the order asked; ones no longer wanted are skipped
let chain: Promise<unknown> = Promise.resolve();
const dropped = new Set<number>();

self.onmessage = (e: MessageEvent<In>) => {
  const m = e.data;
  if (m.type === 'load') {
    session(m.voice).then(
      () => postMessage({ type: 'ready', voice: m.voice }),
      (err: unknown) => postMessage({ type: 'failed', voice: m.voice, msg: String((err as Error)?.message ?? err) }),
    );
    return;
  }
  if (m.type === 'drop') {
    for (const id of m.ids) dropped.add(id);
    return;
  }
  chain = chain.then(async () => {
    if (dropped.delete(m.id)) return;
    try {
      const s = await session(m.voice);
      postMessage({ type: 'audio', id: m.id, wav: await s.predict(m.text) });
    } catch (err) {
      postMessage({ type: 'error', id: m.id, msg: String((err as Error)?.message ?? err) });
    }
  });
};
