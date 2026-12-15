# Spellforge card format — spec v1

## Decision: keep the saved card object exactly as it is

Every card Spellforge has ever saved is a Card Conjurer card object plus Spellforge's own `sf*` fields.
The new engine reads that object **as-is**. There is no conversion step, so nothing can be lost in one:

- Unknown fields are kept and written back untouched.
- Field names, units and meanings are unchanged (see the field list below).
- Paths to built-in assets stay root-relative (`/img/...`, `/fonts/...`); the app resolves them to wherever
  the downloaded assets live on that device.
- Uploaded art, custom frames and custom set symbols stay as `data:` URLs inside the card, as today.

The only additions are new optional fields (prefixed `sf`) and the file envelope version below.

## File envelope (`.sfcard`)

Read: `{ format: 'spellforge-card', version: 1|2, savedAt, engine, card }`, Card Conjurer's
`.cardconjurer` (`[{ key, data }]`, every entry imported, not only the first), and a bare card object.

Write (new engine):
```json
{ "format": "spellforge-card", "version": 2, "savedAt": "ISO date",
  "engine": { "name": "spellforge", "version": "1.0.0" },
  "card": { "...": "the card object, unchanged" } }
```
Version 2 differs from version 1 only in `engine.name`. Old Spellforge versions open v2 files.

## Card object fields

Top level (defaults in brackets):
- Size: `width` [2010], `height` [2814], `marginX` [0], `marginY` [0], `margins`, `landscape`, `noCorners`.
- Layout: `version` [''], `onload` (path of the layout script it was made with, e.g.
  `/js/frames/versionPlaneswalker.js`; treated as a layout name), `manaSymbols` [[] — alternate symbol
  sets named by script path], `showsFlavorBar` [true].
- `frames`: array, `frames[0]` is the top layer. Layer: `name`, `src`, `masks[{src,name}]`,
  `bounds{x,y,width,height}`, `ogBounds`, `erase`, `opacity` (0–100), `mode` (composite op),
  `preserveAlpha`, `colorOverlayCheck`, `colorOverlay`, `hslHue`, `hslSaturation`, `hslLightness`,
  `complementary`, `noDefaultMask`, `stretch`, plus Spellforge `sfRole`, `sfStyleLayer`.
- Art: `artSource`, `artX`, `artY`, `artZoom`, `artRotate` (number or string), `artBounds`, `artGrayscale`.
- Set symbol: `setSymbolSource`, `setSymbolX/Y/Zoom`, `setSymbolBounds{x,y,width,height,vertical,horizontal,outlineWidth?,outlineColor?}`.
- Watermark: `watermarkSource`, `watermarkX/Y/Zoom`, `watermarkLeft`, `watermarkRight`, `watermarkOpacity`, `watermarkBounds`.
- Text: `text{ <box>: { name, text, x, y, width, height, size, fontSize, oneLine, bounded, font, fontStyle,
  color, align, justify, allCaps, rotation, vertical, noVerticalCenter, lineSpacing, kerning, shadow…,
  outline…, arc…, mana…, conditionalColor } }`.
- Collector line: `bottomInfo{ <box>: textbox }`, `info{Number,Rarity,Set,Language,Artist,Year,Note}`,
  `bottomInfoTranslate{x,y}`, `bottomInfoRotate`, `bottomInfoZoom`, `bottomInfoColor`, `hideBottomInfoBorder`.
- Serial: `serialNumber`, `serialTotal`, `serialX`, `serialY`, `serialScale`.
- Layout data: `planeswalker`, `saga`, `class`, `dungeon`, `station`, `qrCode`, ….
- Spellforge: `sfKey`, `sfAutoFrame`, `sfDFC{other}` (the other face, a full card object), `sfFace`,
  `sfFrameStyle`, `sfFonts`, `sfEngraved`, `sfSet`, `sfProxy`, and `text.<box>.sfPtBaseline`.

New optional field: `sfEngine` — `{ name: 'spellforge', version }` of the engine that last saved the card.
The old engine ignores it.
