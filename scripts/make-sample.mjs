// Generates the bundled sample book (public/samples/chess-primer-sample.pdf).
//   node scripts/make-sample.mjs && <chrome> --headless --print-to-pdf=... samples/sample-book.html
// Diagrams are drawn with Unicode chess glyphs in "Arial Unicode MS" on hatched or
// gray dark squares, imitating printed book diagrams.
import { Chess } from 'chess.js';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const GLYPH = { k: ['♔', '♚'], q: ['♕', '♛'], r: ['♖', '♜'], b: ['♗', '♝'], n: ['♘', '♞'], p: ['♙', '♟︎'] };

// Chess Merida (Armando H. Marroquin, freeware) – the classic diagram font used in
// countless chess books. Keymap: white piece on light square = pnbrqk, black = omvtwl,
// uppercase for dark squares; ' ' / '+' empty squares; 1-9 frame pieces.
const MERIDA = { P: 'p', N: 'n', B: 'b', R: 'r', Q: 'q', K: 'k', p: 'o', n: 'm', b: 'v', r: 't', q: 'w', k: 'l' };

function board(fen, { caption = '' } = {}) {
  const rows = fen.split(' ')[0].split('/');
  const lines = ['12222222' + '23'];
  rows.forEach((row, r) => {
    let line = '4';
    let c = 0;
    for (const ch of row) {
      const n = /\d/.test(ch) ? Number(ch) : 1;
      for (let i = 0; i < n; i++, c++) {
        const dark = (r + c) % 2 === 1;
        if (/\d/.test(ch)) line += dark ? '+' : '*';
        else line += dark ? MERIDA[ch].toUpperCase() : MERIDA[ch];
      }
    }
    lines.push(line + '5');
  });
  lines.push('7888888889');
  return `<figure class="diagram"><div class="mboard">${lines.map((l) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;')).join('<br>')}</div>${caption ? `<figcaption>${caption}</figcaption>` : ''}</figure>`;
}

function fenAfter(moves, start) {
  const c = new Chess(start);
  for (const m of moves.split(/\s+/).filter((t) => t && !/^\d+\.+$/.test(t))) c.move(m.replace(/^\d+\.+/, ''));
  return c.fen();
}

// sanity-check every line printed in the book
const opera = '1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5';
const operaFinish = '10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.O-O-O Rd8 13.Rxd7 Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8#';
const operaFen = fenAfter(opera);
fenAfter(opera + ' ' + operaFinish);

const backRank = '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1';
const lucena = '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1';
const lucenaLine = '1.Rd1+ Ke7 2.Rd4 Ra1 3.Kc7 Rc1+ 4.Kb6 Rb1+ 5.Kc6 Rc1+ 6.Kb5 Rb1+ 7.Rb4';
fenAfter(lucenaLine, lucena);
const italian = '1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d4 exd4 6.cxd4 Bb4+';
const italianFen = fenAfter(italian);
fenAfter('7.Bd2 Bxd2+ 8.Nbxd2 d5', italianFen);
const smothered = 'r1b3kr/ppp1Nppp/8/8/8/8/PPP2PPP/R1B1K2R b KQ - 0 1';

const html = `<!doctype html><html><head><meta charset="utf-8"><title>A Short Chess Primer</title>
<style>
@page { size: 148mm 210mm; margin: 17mm 15mm 18mm; }
* { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: Georgia, 'Times New Roman', serif; font-size: 10.5pt; line-height: 1.5; color: #111; }
h1 { font-size: 22pt; margin: 30mm 0 4mm; font-weight: normal; letter-spacing: -0.5px; }
h2 { font-size: 14pt; margin: 0 0 4mm; font-weight: bold; break-before: page; }
.sub { font-style: italic; color: #444; margin-bottom: 20mm; }
p { margin: 0 0 3mm; text-align: justify; hyphens: auto; }
.moves { font-weight: bold; }
.diagram { margin: 4mm auto 5mm; width: 58mm; break-inside: avoid; }
@font-face { font-family: 'Chess Merida'; src: url('fonts/MERIFONT.TTF'); }
.mboard { font-family: 'Chess Merida'; font-size: 16.5pt; line-height: 1; text-align: center; white-space: pre; letter-spacing: 0; }
.sq { position: relative; }
.hatch .sq.d { background: repeating-linear-gradient(45deg, #000 0 0.35px, #fff 0.35px 1.5px); }
.gray .sq.d { background: #b8b8b8; }
.pc { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      font-family: 'Arial Unicode MS'; font-size: 19.5pt; line-height: 1; color: #000; }
.pc.under { color: #fff; }
figcaption { text-align: center; font-style: italic; font-size: 9.5pt; margin-top: 2mm; }
.toc li { margin-bottom: 1.5mm; }
</style></head><body>
<h1>A Short Chess Primer</h1>
<div class="sub">Five lessons with diagrams — a sample book for Chess Book Reader</div>
<p>This little book is here so you can try the reader. Every diagram can be opened on the board, and every move written in the text can be clicked. Turn on the engine whenever you want a second opinion.</p>
<ol class="toc"><li>The Opera Game</li><li>The back-rank mate</li><li>The Lucena position</li><li>An Italian opening</li><li>A smothered king</li></ol>

<h2>1. The Opera Game</h2>
<p>In 1858, during a performance at the Paris opera, Paul Morphy played a casual game against two strong amateurs consulting together. It has become the most famous lesson in rapid development ever played.</p>
<p class="moves">${opera}</p>
<p>White has given up the bishop pair, but every one of his pieces is now active, while Black still has his kingside asleep. Black's last move, 9...b5, tries to chase the bishop away. Morphy simply ignores it.</p>
${board(operaFen, { caption: 'White to move' })}
<p class="moves">10.Nxb5! cxb5 11.Bxb5+ Nbd7 12.O-O-O</p>
<p>The rook arrives on the d-file with gain of time. After 12...Rd8 13.Rxd7! Rxd7 14.Rd1 Qe6 White has every piece pointed at d7.</p>
<p>The finish is a model of economy: 15.Bxd7+ Nxd7 16.Qb8+!! Nxb8 17.Rd8# and the rook delivers mate with the support of the bishop on g5.</p>

<h2>2. The back-rank mate</h2>
<p>A king that hides behind its own unmoved pawns can become a prisoner. When the back rank is only defended by the king, a single rook or queen can end the game.</p>
${board(backRank, { caption: 'White to move' })}
<p>Here 1.Rd8# is immediate. The pawns on f7, g7 and h7 take away every flight square. Making "luft" with ...h6 or ...g6 at a quiet moment is the usual cure.</p>

<h2>3. The Lucena position</h2>
<p>The most important position in rook endings. White's king shelters in front of his pawn, but it cannot step out without being checked from the side. The winning method is called <i>building a bridge</i>.</p>
${board(lucena, { caption: 'White to play and win' })}
<p class="moves">1.Rd1+ Ke7 2.Rd4!</p>
<p>The rook goes to the fourth rank so that it can later block the checks. Black waits with 2...Ra1 and now 3.Kc7 Rc1+ 4.Kb6 Rb1+ 5.Kc6 Rc1+ 6.Kb5 Rb1+ 7.Rb4 and the bridge is complete: the pawn will promote.</p>

<h2>4. An Italian opening</h2>
<p>Classical development: knights before bishops, castle early, and fight for the centre with pawns.</p>
<p class="moves">1.e4 e5 2.♘f3 ♘c6 3.♗c4 ♗c5 4.c3 ♘f6 5.d4 exd4 6.cxd4 ♗b4+</p>
${board(italianFen, { caption: 'White to move' })}
<p>White should not fear the check. The calm 7.Bd2 Bxd2+ 8.Nbxd2 d5 leads to a balanced game with a strong centre for White. Try the engine here and compare its suggestions with the book.</p>

<h2>5. A smothered king</h2>
<p>When the king is surrounded by its own pieces, a knight can give mate on its own. In this position the knight on e7 is already giving check.</p>
${board(smothered, { caption: 'Black to move' })}
<p>Black has only one legal move, 1...Kf8, and the knight is free to keep annoying the king. Use the board to find White's best continuation, then check your idea with the engine.</p>
<p>FEN for the curious: 6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1</p>
</body></html>`;

mkdirSync(join(root, 'samples'), { recursive: true });
writeFileSync(join(root, 'samples', 'sample-book.html'), html);
console.log('wrote samples/sample-book.html');
