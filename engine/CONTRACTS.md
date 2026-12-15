# Engine internal contracts (who owns what, and the calls between modules)

All modules are ES modules, browser-only APIs (Canvas 2D, OffscreenCanvas when available, FontFace, fetch).
No Card Conjurer code is copied. Card Conjurer files may be read only to learn data formats and
measurements; write every function yourself.

## env (passed to every drawing function)
```
{ card,            // the normalized card (read-only)
  assets,          // see assets.js
  warn(msg),
  W, H,            // canvas size in px = round(width*(1+2*marginX)), round(height*(1+2*marginY))
  x(f), y(f),      // fraction -> canvas px, margin included: round((f + marginX) * width)
  w(f), h(f),      // fraction -> px length: round(f * width|height)
  fieldValues,     // { 'info-number': ..., 'info-rarity': ..., ... } for {elemid...}
  editor: { guidelines } }
```

## assets.js  (core)
`createAssets(opts)` -> `{ ready(), url(path), image(path) -> Promise<Image|null> (cached; null + warn on failure),
ensureFont(family) -> Promise<void>, hasFont(family), addFont(family, url), invalidate(path?), makeCanvas(w, h) }`.
Paths: '/img/..', 'img/..', data:, blob:, https:, and old absolute app URLs ('cc://app/img/..',
'https://<host>/<base>/img/..', 'https://cardconjurer.com/img/..') all normalize to '/img/..' before resolveAsset.

## frames.js  (core)
`composeFrames(card, env, { from = 0, to = frames.length }) -> canvas` (layers drawn bottom-up, frames[0] on top).

## text/index.js  (text)
- `drawTextBox(ctx, card, box, env) -> Promise<{ fits, fontSizeUsed, lines }>`: one text box onto ctx.
- `drawAllText(ctx, card, env, { skip:Set }) -> Promise<void>`: every `card.text` box in key order.
- `layoutTextBox(card, box, env) -> Promise<{ fits, fontSizeUsed, lines }>` without drawing.
- `textBetweenFrames(card) -> boolean`: true when a box uses `{roll…}`; then core draws text into its own canvas
  and composites it under the first layer named like "Power/Toughness".
- `symbols.js`: `getSymbol(code, card) -> { path, width, height, matchColor, backs? } | null`.
- `bottom-info.js`: `fieldValues(card)`, `drawBottomInfo(ctx, card, env)`, `drawSerial(ctx, card, env)`.

## layouts/index.js  (layouts)
`getLayout(card) -> { preFrame?, afterFrames?, afterWatermark?, afterText?, skipText?: Set<string> }`,
each hook `async (ctx, env) => void`, chosen from `card.version` / `card.onload` / layout data
(`card.planeswalker`, `card.saga`, `card.class`, `card.dungeon`, `card.station`, `card.qrCode`, ...).
Hooks may call `drawTextBox` from text/index.js.

## catalog/  (catalog)
Builds Spellforge's own frame catalog **on the device** from the downloaded Card Conjurer data files
(js/frames/group*.js, pack*.js, version*.js, manaSymbols*.js), evaluated as data in an isolated Worker
with no DOM and no network, and saved as JSON. Exposes groups, packs (frames, masks, thumbnails),
frame versions (text boxes, art/set/watermark bounds, card size), mana-symbol sets, the 21 auto-frame
styles (`buildAutoFrame(style, {colors, manaCost, typeLine, power, toughness, ...})`), and
`cardFromScryfall(obj, opts)`.
