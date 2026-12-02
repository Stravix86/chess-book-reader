// Copies the single-threaded Stockfish WASM build into public/engine so it can be
// served as a classic Web Worker (no cross-origin isolation headers needed).
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'stockfish', 'bin');
const dest = join(root, 'public', 'engine');
mkdirSync(dest, { recursive: true });
for (const f of ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm']) {
  if (!existsSync(join(src, f))) {
    console.warn(`[copy-engine] missing ${f} – run npm install`);
    continue;
  }
  copyFileSync(join(src, f), join(dest, f));
}
console.log('[copy-engine] Stockfish copied to public/engine');

// pdf.js support files: WebAssembly image decoders (JPEG 2000 and JBIG2, used by most
// scanned books), character maps, the standard fonts and colour profiles. Without
// them scanned pages render blank.
import { cpSync } from 'node:fs';
const pdfjsSrc = join(root, 'node_modules', 'pdfjs-dist');
const pdfjsDest = join(root, 'public', 'pdfjs');
for (const dir of ['wasm', 'cmaps', 'standard_fonts', 'iccs']) {
  if (!existsSync(join(pdfjsSrc, dir))) {
    console.warn(`[copy-engine] missing pdfjs-dist/${dir} – run npm install`);
    continue;
  }
  cpSync(join(pdfjsSrc, dir), join(pdfjsDest, dir), { recursive: true });
}
console.log('[copy-engine] pdf.js decoders copied to public/pdfjs');
