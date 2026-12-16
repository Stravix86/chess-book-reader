# Chess Book Reader

A reader for chess books in **PDF** and **EPUB**. Open a book and the reader finds the
printed diagrams, turns them into live positions, makes every move in the text
clickable, and runs Stockfish when you want analysis. Everything happens in the
browser: books are stored on your device (IndexedDB) and never uploaded.

Use it at https://chess-book-reader.vercel.app, or install the **Android app**: download
the `.apk` from the [latest release](https://github.com/Stravix86/chess-book-reader/releases/latest)
on your phone and open it (Android asks once to allow installing apps from your browser).

## Running it

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5173. To try it straight away, click **Open the sample book**
in the library.

For a production build (output in `dist/`, served as static files):

```bash
npm run build
```

Stockfish is copied from `node_modules/stockfish` into `public/engine` automatically
before `dev` and `build` (and after `npm install`).

## Features

- **Library**: drag and drop, or pick, PDF and EPUB files. Covers, reading progress, and
  "continue where you left off".
- **Reading**: PDF pages are rendered sharply at any zoom. EPUBs are reflowed with
  adjustable size, spacing and font. Light, sepia and dark themes. In the dark theme
  PDF pages stay as printed unless you turn on **Dark PDF pages too** in the display
  settings.
- **Diagram detection**: every page or chapter image is scanned in a background worker
  (see "How the scanner works" below). Side to move comes from captions ("Black to
  move") or from the moves that follow. FEN strings printed in the text become diagrams
  too.
- **Check before you analyse**: a scanned diagram the scanner isn't sure about shows a
  "Does this match the book?" card with **Looks right** and **Fix position**, and the
  engine waits until it has been checked (or you choose **Analyse anyway**). The squares
  it was unsure about are outlined on the board. The diagram gallery can be filtered to
  the diagrams still to check.
- **Correct a position**: the editor shows the book's diagram next to an editable board,
  lists the uncertain squares with one-tap alternatives, and has a piece palette, side to
  move, castling rights and a "rotate 180°" fix. Corrections are saved with the book.
- **Learns the book's pieces**: diagrams you confirm or correct, and diagrams whose
  position is reached exactly by the book's own moves, teach the scanner what this
  book's pieces look like. The diagrams nobody has checked are then read again.
- **Scan errors**: a page or chapter that can't be scanned is listed in the Diagrams tab
  with **Try again**; a stuck scan is stopped after 30 seconds and the scanner restarts.
- **Moves in the text**: algebraic notation (`3...a6`, `O-O`, long `Ng1-f3`, variations
  in parentheses) is linked to the game it belongs to. Figurines work whichever way the
  book sets them: Unicode (♘f3), the ChessBase figurine fonts most publishers use (their
  text reads `¤f3`, with `†` for check), and unknown figurine fonts, whose symbols are
  worked out from which piece can legally make each move and remembered for the rest of
  the book. Piece letters in other languages work too (German S L T D, Spanish C A T D R,
  French C F T D R, Russian К С Л Ф Кр); R is read as king or rook from the book's moves. Click a move to
  see the position; the board's move list follows the book's line, and you can branch
  off and return with "Back to book". When the text leads up to a diagram, the book's
  own moves are used to fix the odd misread piece in that diagram.
- **Analyze badge**: a small icon above the top-right corner of each diagram on the
  page opens it on the board (it widens to show "Analyze" on hover), so it never covers
  the back rank.
- **The board**: [chessground](https://github.com/lichess-org/chessground), the board
  lichess.org uses: drag or click to move (legal moves are shown), smooth animation,
  lichess-style promotion choice, right-click drag to draw your own arrows and circles,
  and the engine's best moves as arrows. The position editor uses it too (drag pieces,
  drag them off to remove, or pick a piece and tap squares).
- **Engine**: Stockfish (lite, single-threaded WASM build), off by default. Turn it on with
  the switch or <kbd>E</kbd>. Evaluation bar, up to 3 lines, best-move arrow, depth
  presets.
- **Navigation**: contents and a diagram gallery in the sidebar, previous/next diagram,
  keyboard shortcuts (<kbd>←</kbd> <kbd>→</kbd> moves, <kbd>N</kbd>/<kbd>P</kbd>
  diagrams, <kbd>F</kbd> flip, <kbd>E</kbd> engine, <kbd>B</kbd> back to book).
- **Board panel**: on wide screens, drag the panel's edge to resize it, drag it to the
  right edge to hide it, and drag the tab there to bring it back (the width is
  remembered). On phones the board lives in a bottom sheet you drag up and down; it
  settles closed, half or full, and opens by itself when you tap a move or diagram,
  keeping the move you tapped in view.
- **Read aloud**: the speaker button reads the book out loud from where you are, page
  after page. Moves are said as words ("Nxf3+" is "Knight takes f3, check"; old books'
  "P x P" is "pawn takes pawn"; scanned books' misread figurines are repaired first).
  Pause resumes from the exact word, **Start here** starts at any word you tap, and an
  optional highlight follows the voice word by word. Voices: the device's own, or six
  natural ones ([Piper](https://github.com/rhasspy/piper)) made on the device, each
  downloaded once (about 60 MB). Speed 0.75–1.5×.

## How the scanner works

1. **Clean up the page**: uneven paper (yellowed scans, shadows) is evened out.
2. **Find boards**: dark regions of a plausible size and shape are candidates; a small
   tilt is measured and straightened.
3. **Fit the grid**: the 9 lines of the 8×8 grid are fitted to the edges between squares,
   moved off any frame line around the board, and checked for a real checkerboard
   pattern (this rejects tables and photos).
4. **Cut out each piece**: every square is separated from its own background, whether
   plain, hatched or coloured, and from anything bleeding in from neighbouring squares.
   Marks books draw on key squares (×, +, dots, circles), and lines, arrows and dotted
   outlines drawn across the board (a king's "square", a path), are recognised and read
   as empty squares.
5. **Recognise pieces**: each silhouette and its inner tones are compared with 11
   reference piece styles plus glyph fonts and the pieces learned from the open book.
   Squares that look alike on one board are read consistently.
6. **Apply chess sense**: one king per side, no pawns on the first or last rank, at most
   eight pawns, and an extra queen, rook, bishop or knight only on clear evidence. The two
   kings are placed together, so a king can't be read twice or as the wrong colour.
   Coordinates printed around a PDF diagram, or the pawns' and kings' positions, tell
   whether the board is shown from Black's side.
7. **Score it**: every square gets a confidence and runner-up readings; the board's
   confidence decides whether it should be checked.

Small diagrams on PDF pages are scanned again at a higher resolution. Scanned books
(pages that are photos or scans, including JPEG 2000 and JBIG2 images) are rendered with
pdf.js's image decoders, which the build copies to `public/pdfjs/`. Two-column layouts
and several diagrams per page are handled. A book scanned by an older version of the
scanner is scanned again when it is opened.

## Limits worth knowing

- Recognition works best on typical printed diagrams. Very small diagrams, very pale
  boards, black-and-white (thresholded) scans and unusual piece styles are harder; those
  diagrams are flagged for checking, and confirming a few of them teaches the scanner the
  book's style. Old yellowed scans where the hatching has bled into the pieces (some
  1900s–1920s books) are the weakest case: expect to correct most of their diagrams.
- The scanner is cautious: with a piece style it hasn't seen it flags most diagrams of a
  book, even when the reading is right, until a couple have been confirmed.
- Scanned PDFs without a text layer still get diagram detection, but their moves can't be
  linked and side-to-move labels next to diagrams ("W", "Black to move") can't be read
  (no OCR). Side to move is then marked as a guess; set it on the board if needed.
- DRM-protected EPUBs can't be opened.

## Project layout

```
src/
  components/   Library, Reader, PdfView, EpubView, Board (chessground), BoardPanel, dragPanels, Sidebar, PositionEditor, SettingsMenu
  lib/
    session.ts  Opens a book, scans pages/chapters for diagrams, links moves in the text
    vision/     Diagram detector (Web Worker) and piece templates
    notation.ts Move tokenizer and linker (text to positions)
    engine.ts   Stockfish UCI wrapper
    pdf.ts, epub.ts, db.ts, chess.ts, settings.ts, useBoard.ts
  dev/visionBench.ts   Accuracy check for the detector on the sample book (dev only)
  dev/notationBench.ts Move notation checks: every notation, plus publisher excerpts (dev only)
  dev/synth.ts         Synthetic diagram bench: many piece styles, layouts and image faults (dev only)
scripts/
  copy-engine.mjs      Copies Stockfish into public/engine
  make-sample.mjs      Builds the sample book's HTML (printed to PDF with a headless browser)
```

To check the detector while working on it, open http://localhost:5173/bench.html (keep
the tab in front: page rendering pauses in background tabs) and run in its console:

```js
(await import('/src/dev/visionBench.ts')).run()                      // the sample book
(await import('/src/dev/synth.ts')).bench({ n: 120, heldout: true })  // unseen piece styles
(await import('/src/dev/synth.ts')).learnBench()                      // learning a book's style
```

Real books can be checked too, if you put them in `dev-fixtures/books/` (test-only, not in
git, never shipped):

```js
const b = await import('/src/dev/visionBench.ts')
await b.truth()                                   // hand-checked boards from real books
await b.survey('/dev-fixtures/books/x.pdf', 2)    // every 2nd page, at the app's resolution
b.summary('/dev-fixtures/books/x.pdf'); b.gallery('/dev-fixtures/books/x.pdf')
```

Books it has been tried on (scans from the Internet Archive plus one modern scan): Walker's
*Art of Chess-Play* (1846), Hastings 1895, Greco (1900 edition), Baird's *700 Chess
Problems* (1902), Steinitz's *Modern Chess Instructor* (thresholded scan), Lasker's
*Common Sense in Chess* (1910), Capablanca's *Chess Fundamentals* (1921), Znosko-Borovsky's
*The Middle Game in Chess* (1922), Kotov and Yudovich's *The Soviet School of Chess*
(1961), Sokolsky's *Your First Move* (1987), a 1997 chess teaching manual, three Spanish
school chess books (2010–2013), *Bongcloud* (2010) and Dvoretsky's *Endgame Manual*.

The held-out styles are test-only piece sets kept in `dev-fixtures/` (not in git and
never shipped, because their licences don't allow redistribution here). Put lichess
piece sets such as `alpha`, `staunty` or `california` in `dev-fixtures/pieces/<name>/` to
use them.

## Deploying

The app is a static site (all reading, scanning and analysis happen in the browser; books
never leave the reader's device). It is deployed to Vercel as a prebuilt output, so only
the build is uploaded and never `dev-fixtures/`:

```bash
npx vercel build --prod && npx vercel deploy --prebuilt --prod
```

`vercel.json` holds the build settings and `.vercelignore` keeps test material out of any
source upload. Live at https://chess-book-reader.vercel.app.

## Android app

`android/` is a [Capacitor](https://capacitorjs.com) project: the same web app, built into
the APK, so it works offline. The app runs edge to edge; Capacitor passes the status and
navigation bar heights to the page as `--safe-area-inset-*` (used in `styles.css`).

GitHub Actions builds it (`.github/workflows/android.yml`) — no Android tools needed
locally. To publish a release:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

The workflow builds a signed APK and attaches it to a GitHub Release. Signing uses the
repository secrets named at the top of the workflow; keep a copy of the keystore safe,
since Android only installs updates signed with the same key. Running the workflow by
hand instead gives a test APK as a download on the run's page.

## Credits and licences

- [Stockfish](https://stockfishchess.org) via the `stockfish` npm package: GPL-3.0.
  If you distribute this app, the GPL applies to the engine files you ship.
- The board: [chessground](https://github.com/lichess-org/chessground) by the lichess
  project, GPL-3.0-or-later. Like Stockfish, it means the GPL applies if you distribute
  the app.
- Piece images on the board: Colin M.L. Burnett's set (via chessground's cburnett theme
  and `public/pieces/cburnett`), GPLv2+ / CC BY-SA 3.0.
- Chess Merida font by Armando H. Marroquin (freeware), used for the sample book's
  diagrams and as a recognition reference (`public/fonts/chess-merida-README.txt`).
- Recognition reference piece sets in `public/pieces/` (from the lichess project):
  merida and cburnett (GPLv2+), mpchess (GPLv3+), pirouetti (AGPLv3+), chessnut
  (Apache-2.0), fantasy, celtic and spatial by Maurizio Monge (MIT), leipzig and companion
  (freeware, via enpassant.dk), chess7 by Style-7 (freeware).
- PDF rendering: pdf.js (Apache-2.0), including its image decoders, CMaps, standard
  fonts and ICC profiles copied to `public/pdfjs/` (Apache-2.0; the JBIG2, OpenJPEG and
  QCMS decoders' own licence files are copied with them). Move logic: chess.js (BSD-2-Clause).
- The sample book's text and games (Morphy's Opera Game, 1858; standard textbook
  positions) were written for this project.
