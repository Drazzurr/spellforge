# Spellforge card engine (clean-room) — spec v1

Status: draft for the `rework/engine` branch. The main app, `main` and the live phone app are untouched.

## Goals

1. Draw every card Spellforge and Card Conjurer can save, from the saved card object alone, the same as
   Card Conjurer draws it today (judged image by image).
2. No Card Conjurer code in Spellforge. Card Conjurer's **assets** (frame images, masks, symbols, fonts) and
   its **data** (frame-pack lists, text-box measurements) are still downloaded onto the user's own device
   from the pinned upstream commit, exactly as today, and never committed or shipped by us.
3. Zero data loss: the engine reads the saved card format as-is and never drops a field it does not know.

## Stack decision: a Rust core and a thin JS canvas layer

The engine is two parts:

- **Rust core** (`rust/crates/spellforge-core`): everything that does not draw. Built to
  WebAssembly for the browser (`rust/build-wasm.sh` -> `engine/wasm/`, committed, no build step for
  hosts) and used natively by the desktop app (`spellforge-cli`). `engine/core-wasm.js` is its JS
  facade: the same function names, arguments and results as the JS functions it stands for, plus a
  JS fallback built on those functions when WebAssembly can't load. `rust/tools/diff-autoframe.mjs`
  holds the two to the same outputs (0 differences over ~755,000 cases).
- **JS canvas layer** (`engine/*.js`, plain ES modules on the Canvas 2D API, no dependencies): drawing,
  text measuring and wrapping, fonts, images, frame compositing and the layout hooks.

What is in Rust: the saved card object (`normalizeCard`, defaults, numeric fields) and its file
envelopes (`readEnvelope`, `writeEnvelope`, `envelopeToJSON`: .sfcard v1/v2, .cardconjurer lists,
library records, bare cards), validation (`validateCard`, `imageRefs`, `checkText`,
`manaCostTokens`; Rust only), auto-frame (the 21 styles, `autoFrameCard`, `buildAutoFrame`),
layout-data settling (`settleLayoutData`, `sizeSagaChapters`), Scryfall import (`cardFromScryfall`,
`cardFromSpec` and their parsers), the text-code tokenizer (`prepareRawText`, `tokenize`, ...), and
export packaging (Tabletop Simulator saved objects, zip with deflate, PNG encoding).

What stays JS, and why:
- **Drawing and text measuring/wrapping.** Existing cards were drawn by the browser's own canvas and
  font rasterizer. Drawing on the same Canvas 2D API gives the same glyph shapes, antialiasing,
  compositing and line breaks; a Rust rasterizer would move glyph edges and text wraps by a pixel.
- **Per-keystroke paths.** A call into WebAssembly passes the card as JSON. Node benchmark with the
  built core (a creature card): `normalizeCard` 0.007 ms JS vs 0.33 ms WebAssembly, `autoFrameCard`
  0.02 vs 0.3 ms, `settleLayoutData` 0.03 vs 0.36 ms, `prepareRawText` 0.001 vs 0.19 ms. So the
  renderer's `normalizeCard` and text tokenizing, and auto-frame after a text edit, call the JS
  versions directly (same results). Picture fields (`artSource`, `setSymbolSource`,
  `watermarkSource`, also on `sfDFC.other`) never cross into WebAssembly: the facade sends a
  stand-in and puts the picture back, so a 1.4 MB uploaded picture doesn't make a call 30-60x slower.
- **The frame catalog** is built on the device from Card Conjurer's data scripts in a sandboxed
  Worker (`engine/catalog/`), so frame versions and imports that need it (`opts.catalog`,
  `opts.measureImage`) run in JS even through the core.

Loading: `startCore({ timeout })` loads the core once (hosts call it at start-up; the editor does,
with a 3 s timeout, `__SF_EDITOR__.coreTimeout` / `.coreWasm` to change it); `getCore()` answers at
once with the WebAssembly core when it is in and the JS core until then. The .wasm file is found at
`new URL('./wasm/spellforge_wasm_bg.wasm', import.meta.url)`, i.e. next to `engine/core-wasm.js`.
The editor uses the core for reading saved-card files, Scryfall import, and opening a card.

## Units and coordinates

Identical to the saved card format (see CARD-FORMAT.md):
- Canvas size = `round(width * (1 + 2*marginX))` × `round(height * (1 + 2*marginY))`.
- Every box (`bounds`, text boxes, `artBounds`, `setSymbolBounds`, `watermarkBounds`, bottom-info boxes)
  is a fraction of `card.width` / `card.height`: `px = round((x + marginX) * width)`,
  `py = round((y + marginY) * height)`, `pw = round(w * width)`, `ph = round(h * height)`.
- `artX/artY`, `setSymbolX/Y`, `watermarkX/Y`: top-left as a fraction of card size (plus margin).
  `*Zoom`: scale relative to the image's natural pixel size. `artRotate`: degrees about the art's top-left.

## Public API (`engine/index.js`)

```js
import { createEngine, startCore, getCore } from './engine/index.js';

const engine = createEngine({
  // Turns a path stored in a card into a URL the page can load.
  // Card paths look like '/img/frames/m15/regular/m15FrameW.png', '/fonts/x.ttf', 'data:...', 'https://...'.
  resolveAsset: (path) => 'https://assets.example/' + path.replace(/^\//, ''),
  fontCss: undefined,          // CSS with Card Conjurer's @font-face rules; fetched from fontCssPath when omitted
  fontCssPath: '/css/style-9.css',
  extraFonts: [],              // Spellforge's imported fonts: [{ family, url }] or FontFace objects
  layoutMode: 'load',          // 'load' (default): as the old app showed a saved card on opening it;
                               // 'saved' (the editor): layouts read their data from the card as saved
});

await engine.ready();                                        // fonts table parsed, core symbols known
const { canvas, warnings } = await engine.render(card, {
  canvas,              // optional HTMLCanvasElement or OffscreenCanvas to draw into (resized to fit)
  signal,              // optional AbortSignal
  guidelines: false,
  layoutMode,          // overrides the engine's
  ptBaseline: true,    // 'load' mode: lower a default P/T box that lacks sfPtBaseline (below)
  options: {},         // the editor's text switches (hideReminderText, ...)
  grayscaleArt: false, rotateLandscape: false, legacyWatermarkLeft: false,
});
const { png } = await engine.renderPNG(card, opts);          // PNG Blob at full resolution
const info = await engine.layoutText(card, 'rules', opts);   // { fits, fontSizeUsed, lines, shrink, startSize, warnings }
engine.invalidate(path?);                                    // drop cached images and layout layers
engine.core;                                                 // getCore(): the Rust core or its JS fallback
```

Rules:
- `render` never mutates `card`. It reads `card.text`, `card.frames`, etc. and tolerates missing fields.
  It resolves when every image and font it needs has loaded or failed. A failed image (a 404 frame
  layer, for example) is drawn as nothing and reported in that call's `warnings`; the rest of the card
  is drawn. (Card Conjurer itself throws on a broken image and stops drawing the frames there.)
- Every call returns its own warnings, so concurrent renders never mix them up.
- Rendering is deterministic: the same card and assets always give the same pixels.
- Images and decoded frame layers are cached by URL; a frame layer's composited result is cached by a
  signature of its inputs, so editing text does not redraw frames.
- **P/T baseline** (`engine/pt-baseline.js`): Spellforge's bridge lowered the standard P/T box
  (one line of `belerenbsc`, 0.035-0.047 high, at most 0.17 wide, upright or upside down) by 0.003 of
  the card height on every frame-pack load and every card it opened, marking the box
  `sfPtBaseline: 1`; a y with more than 4 decimals (set by hand) is marked, not moved. In 'load' mode
  `render`/`layoutText` draw an unmarked card that way (a view; the card is unchanged). The editor
  applies it to the card itself when it opens one and when a frame version loads its text boxes.

## Modules and ownership

| Module | Owns |
|---|---|
| `engine/index.js`, `engine/render.js` | API, draw order, canvases, caches, art, watermark, set symbol, serial plate, corners, margins, guidelines |
| `engine/assets.js` | image/font loading, URL resolution, cache |
| `engine/card-model.js` | defaults, reading legacy fields, preserving unknown fields, envelope read/write (JS twin of the Rust core) |
| `engine/core-wasm.js`, `engine/wasm/` | the Rust core in WebAssembly, its JS facade and fallback (`startCore`, `getCore`, `loadCore`) |
| `engine/pt-baseline.js` | Spellforge's P/T baseline fix |
| `engine/frames.js` | frame layer compositing (masks, bounds/ogBounds, erase, opacity, mode, colour overlay, HSL, preserveAlpha) |
| `engine/text/*.js` | text preprocessing, code parser, line layout, fit-to-box, drawing (all ~60 codes), inline mana symbols |
| `engine/symbols.js` | mana symbol table (+ alternate sets named by `card.manaSymbols`) |
| `engine/layouts/*.js` | layout extras keyed by `card.version` / `card.onload`: planeswalker, saga, class, dungeon, station, QR code, roll (d20), etc. |
| `engine/bottom-info.js` | collector line boxes and `{elemid…}` field values |
| `engine/catalog/*.js` | frame catalog built on the device from the downloaded Card Conjurer data; frame versions; auto-frame and Scryfall import (JS twins of the Rust core) |
| `rust/` | the Rust core (see Stack decision) |

## Draw order (one card)

1. art (translate, rotate, zoom; grayscale option)
2. layout "pre-frame" layer (planeswalker)
3. frames (bottom to top; `frames[0]` is the top layer)
4. layout overlays (planeswalker, station, QR)
5. guidelines (editor only)
6. watermark
7. layout overlays (saga, class, dungeon)
8. text (all boxes; `{roll}` text drawn under the first Power/Toughness layer)
9. set symbol (optional outline)
10. serial plate and its two text boxes
11. bottom info (collector line), with translate/rotate/zoom
12. corner cut (unless `noCorners` or margins)

## Testing

- `node --test 'engine/test/*.mjs' 'editor/test/*.test.mjs'`, `cd rust && cargo test`,
  `node rust/tools/diff-autoframe.mjs` (Rust core vs JS, must report 0 differences).
- Parity: the "Engine parity" workflow draws every parity card with `engine/tools/render-jobs.js`
  (headless Chromium) and compares it with today's app (check on `parity/cards-on-speed`).
- `engine/dev/server.js`: serves a Card Conjurer folder at `/` and this repo at `/__sf/`.
- `engine/dev/compare.js --cc-dir <dir> --cards <file.json> --out <dir>`: renders each card with the old
  engine (Card Conjurer, by loading the card object) and the new one, writes both PNGs and a diff image,
  and prints the share of pixels that differ. This is the development check; the formal comparison and
  reference set are built separately.
