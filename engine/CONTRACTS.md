# Engine internal contracts (who owns what, and the calls between modules)

All modules are ES modules. Drawing modules use browser APIs (Canvas 2D, OffscreenCanvas when
available, FontFace, fetch); the card-model, catalog logic and the Rust core facade also run in Node
(tests, tools). No Card Conjurer code is copied. Card Conjurer files may be read only to learn data
formats and measurements; write every function yourself.

## Two layers
- **Rust core** (`rust/crates/spellforge-core`, WebAssembly in `engine/wasm/`, facade `engine/core-wasm.js`):
  card model and envelopes, validation, auto-frame, layout-data settling, Scryfall import, text-code
  tokenizer, export packaging. Every function has a JS twin with the same name and result
  (card-model.js, catalog/auto-frame.js, catalog/scryfall.js, catalog/layout-data.js, text/preprocess.js);
  `rust/tools/diff-autoframe.mjs` must report 0 differences between them.
- **JS canvas layer**: everything that draws or measures (render.js, frames.js, text/, layouts/,
  bottom-info.js, symbols.js, assets.js) and the frame catalog built from Card Conjurer's data.

Drawing code imports the JS twins directly (per-keystroke paths; a WebAssembly call passes the card as
JSON and is 10-30x slower there). Hosts and the editor use the core through `getCore()` for one-off work.

## core-wasm.js  (core facade)
- `startCore({ timeout = 3000, wasm?, disable?, reload? }) -> Promise<core>`: loads once; the JS core
  when WebAssembly is not in within `timeout` ms (the WebAssembly core may still arrive later).
- `getCore() -> core`: at once; the loaded core, or the JS core while loading.
- `loadCore(opts) -> Promise<core>`, `coreIfLoaded() -> core|null`.
- `core.wasm` (boolean), `core.version`, `core.loadError`; the functions of rust `api::NAMES` under their JS
  names. Rust-only functions (`validateCard`, `imageRefs`, `checkText`, `manaCostTokens`, `isSymbolCode`,
  `buildSavedObject`, `safeName`, `fileUrl`, `cardDefaults`, `normalizePath`) throw `CoreUnavailableError`
  on the JS core. `ZipWriter` falls back to a stored (uncompressed) zip writer.
- Picture fields (`artSource`, `setSymbolSource`, `watermarkSource`, and those of `sfDFC.other`) longer
  than 256 characters never cross into WebAssembly for `normalizeCard`, `autoFrameCard`,
  `settleLayoutData` and `sizeSagaChapters`: a stand-in goes over and the picture is put back.
- The .wasm file: `new URL('./wasm/spellforge_wasm_bg.wasm', import.meta.url)` unless `opts.wasm` is given.

## env (passed to every drawing function; render.js makeEnv)
```
{ card,            // the normalized card (read-only)
  assets,          // see assets.js
  warn(msg),
  W, H,            // canvas size in px = round(width*(1+2*marginX)), round(height*(1+2*marginY))
  width, height, marginX, marginY,
  x(f), y(f),      // fraction -> canvas px, margin included: round((f + marginX) * width)
  w(f), h(f),      // fraction -> px length: round(f * width|height)
  fieldValues,     // { 'info-number': ..., 'info-rarity': ..., ... } for {elemid...}
  editor: { guidelines },
  options,         // the editor's text switches (renderSwitches)
  signal, makeCanvas(w, h), prePTCtx, prePTCanvas }
```

## render.js  (core)
`renderCard(card, { assets, canvas?, signal?, warn?, layoutMode?, ptBaseline?, options?, guidelines?,
grayscaleArt?, rotateLandscape?, legacyWatermarkLeft? }) -> Promise<canvas>`. Normalizes the card,
applies the P/T baseline view in 'load' mode (pt-baseline.js), then draws in the order of ENGINE.md.
A frame image that fails to load is drawn as nothing (warned); the rest of the card is drawn.

## pt-baseline.js
`ptBoxNeedsBaseline(key, box)`, `ptBoxWithBaseline(box)`, `lowerDefaultPT(card)` (in place),
`withPtBaseline(card)` (a copy, or the card itself when nothing changes). See ENGINE.md, P/T baseline.

## assets.js  (core)
`createAssets(opts)` -> `{ ready(), url(path), normalize(path), image(path, warn?) -> Promise<Image|null>
(cached; null + warn on failure), peekImage(path), text(path), ensureFont(family), hasFont(family),
addFont(family, url), invalidate(path?), onInvalidate(fn), makeCanvas(w, h), acquireCanvas(w, h),
releaseCanvas(c), warn }`.
Paths: '/img/..', 'img/..', data:, blob:, https:, and old absolute app URLs ('cc://app/img/..',
'https://<host>/<base>/img/..', 'https://cardconjurer.com/img/..') all normalize to '/img/..' before resolveAsset.

## frames.js  (core)
`composeFrames(card, env, { from = 0, to = frames.length, target? }) -> Promise<canvas>` (layers drawn
bottom-up, frames[0] on top; without a target the result is a cached canvas, read-only).
`applySvgStretch(svg, stretch, g)`: Mystical Archive / Kamigawa basics SVG stretching (layers with a
`stretch` list are fetched as text, reshaped and drawn as a data: SVG).
`frameGeometry(card)`, `layerSignature`, `stackSignature`, `prePTIndex(card)`, `adjustHSL`, `preloadFrames`.

## text/index.js  (text)
- `drawTextBox(ctx, card, box, env, opts) -> Promise<{ fits, fontSizeUsed, lines, ... }>`: one text box onto ctx.
- `drawAllText(ctx, card, env, { skip:Set })`, `drawBoxes(ctx, card, list, env)`.
- `layoutTextBox(card, box, env)` without drawing.
- `textBetweenFrames(card) -> boolean`: true when a box uses `{roll…}`; then core draws text into its own canvas
  and composites it under the first layer named like "Power/Toughness".
- `clearTextCache()`, `fieldValues(card)`, `textSymbols(card)`.
- `symbols.js`: `getSymbol(code, card)`, `symbolTable(card)`, `prepareSymbols(card, assets, warn)`.
- `bottom-info.js`: `fieldValues(card)`, `drawBottomInfo(ctx, card, env)`, `drawSerial(ctx, card, env)`.

## layouts/index.js  (layouts)
`getLayout(card, { mode?, drawTextBox? }) -> { name, text, preFrame?, afterFrames?, afterWatermark?,
afterText?, skipText?: Set<string> }`; each hook `async (ctx, env) => void`, chosen from `card.version` /
`card.onload` / layout data (`card.planeswalker`, `card.saga`, `card.class`, `card.dungeon`,
`card.station`, `card.qrCode`, ...). `text` is the card's text boxes where the layout puts them.
`mode`: 'load' (default, `layoutOptions.mode`) or 'saved'. `clearLayoutCaches()`.

## catalog/  (catalog)
Builds Spellforge's own frame catalog **on the device** from the downloaded Card Conjurer data files
(js/frames/group*.js, pack*.js, version*.js, manaSymbols*.js), evaluated as data in an isolated Worker
with no DOM and no network, and saved as JSON. Exposes groups, packs (frames with masks, `stretch`
lists, thumbnails), frame versions (`applyFrameVersion[Detailed]`: text boxes, art/set/watermark bounds,
card size; `spellforgeFixes` lowers the P/T box and carries hand-set text sizes), mana-symbol sets,
`layersForFrame(packFrames, index, { maskIndex, extraMasks, replacementMasks })`,
`inheritStretch(card, layers)` (a new layer takes the stretch of the card's frames from the same folder,
as Card Conjurer's packs share one stretch list), the 21 auto-frame styles (`autoFrameCard`,
`buildAutoFrame`), and Scryfall import (`cardFromScryfall[Detailed]`, `cardFromSpec[Detailed]`).
