# Spellforge card engine (clean-room) — spec v1

Status: draft for the `rework/engine` branch. The main app, `main` and the live phone app are untouched.

## Goals

1. Draw every card Spellforge and Card Conjurer can save, from the saved card object alone, the same as
   Card Conjurer draws it today (judged image by image).
2. No Card Conjurer code in Spellforge. Card Conjurer's **assets** (frame images, masks, symbols, fonts) and
   its **data** (frame-pack lists, text-box measurements) are still downloaded onto the user's own device
   from the pinned upstream commit, exactly as today, and never committed or shipped by us.
3. Zero data loss: the engine reads the saved card format as-is and never drops a field it does not know.

## Stack decision

The engine is plain JavaScript ES modules on the Canvas 2D API, with no build step and no dependencies.

Why not a Rust/WASM renderer for this step:
- **Parity.** Existing cards were drawn by the browser's own canvas and font rasterizer. A renderer on the
  same Canvas 2D API (Chromium/WebView2 on desktop, the friends' browsers on the web) produces the same
  glyph shapes, antialiasing and compositing, so cards look identical. A Rust rasterizer (tiny-skia +
  rustybuzz) would differ on every glyph edge and every cards' text wrap could shift by a pixel.
- **Runs everywhere today.** The same files run in the web app, in the desktop app's webview (Tauri or
  Electron), and in headless Chromium for automation and image comparison.
- **Rust where it pays off:** the Tauri desktop shell (files, library, exports) is Rust; a native batch
  renderer can follow later behind the same API if bulk export speed ever needs it.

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
import { createEngine } from './engine/index.js';

const engine = createEngine({
  // Turns a path stored in a card into a URL the page can load.
  // Card paths look like '/img/frames/m15/regular/m15FrameW.png', '/fonts/x.ttf', 'data:...', 'https://...'.
  resolveAsset: (path) => 'https://assets.example/' + path.replace(/^\//, ''),
  // Optional: CSS text with Card Conjurer's @font-face rules (css/style-N.css). If omitted the engine
  // fetches resolveAsset('/css/style-9.css') once. Font URLs inside are resolved with resolveAsset.
  fontCss: undefined,
  // Optional extra fonts (Spellforge's imported fonts): [{ family, url }] or FontFace objects.
  extraFonts: [],
});

await engine.ready();                                    // fonts table parsed, core symbols known
const canvas = await engine.render(card, {
  canvas,          // optional HTMLCanvasElement or OffscreenCanvas to draw into (resized to fit)
  signal,          // optional AbortSignal
  guidelines: false,
  roundedCorners: true,   // corner cut unless card.noCorners or card has margins (matches old engine)
});
const blob = await engine.renderPNG(card);               // PNG Blob at full resolution
const info = await engine.layoutText(card, 'rules');     // { fits, fontSizeUsed, lines } for editor feedback
engine.invalidate(path?);                                // drop cached images (after My Frames upload)
```

Rules:
- `render` never mutates `card`. It reads `card.text`, `card.frames`, etc. and tolerates missing fields
  (defaults below). It resolves when every image and font it needs has loaded (or failed: a failed image
  is drawn as nothing and reported in `engine.lastWarnings`).
- Rendering is deterministic: the same card and assets always give the same pixels.
- Images and decoded frame layers are cached by URL; a frame layer's composited result is cached by a
  signature of its inputs, so editing text does not redraw frames.

## Modules and ownership

| Module | Owns |
|---|---|
| `engine/index.js`, `engine/render.js` | API, draw order, canvases, caches, art, watermark, set symbol, serial plate, corners, margins, guidelines |
| `engine/assets.js` | image/font loading, URL resolution, cache |
| `engine/card-model.js` | defaults, reading legacy fields, preserving unknown fields, envelope read/write |
| `engine/frames.js` | frame layer compositing (masks, bounds/ogBounds, erase, opacity, mode, colour overlay, HSL, preserveAlpha) |
| `engine/text/*.js` | text preprocessing, code parser, line layout, fit-to-box, drawing (all ~60 codes), inline mana symbols |
| `engine/symbols.js` | mana symbol table (+ alternate sets named by `card.manaSymbols`) |
| `engine/layouts/*.js` | layout extras keyed by `card.version` / `card.onload`: planeswalker, saga, class, dungeon, station, QR code, roll (d20), etc. |
| `engine/bottom-info.js` | collector line boxes and `{elemid…}` field values |
| `engine/catalog/*.js` | frame catalog built on the device from the downloaded Card Conjurer data; auto-frame |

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

- `engine/dev/server.js`: serves a Card Conjurer folder at `/` and this repo at `/__sf/`.
- `engine/dev/compare.js --cc-dir <dir> --cards <file.json> --out <dir>`: renders each card with the old
  engine (Card Conjurer, by loading the card object) and the new one, writes both PNGs and a diff image,
  and prints the share of pixels that differ. This is the development check; the formal comparison and
  reference set are built separately.
