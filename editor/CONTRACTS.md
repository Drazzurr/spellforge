# New editor (replaces Card Conjurer's creator page in the test version)

The editor is Spellforge's own page built on engine/ (drawing) and engine/catalog/ (frames, versions,
auto-frame, Scryfall import). Spellforge's existing UI modules (src/ui/*.js, src/inject/bridge*.js)
keep working with as few edits as possible, because the editor offers the same page structure
(element ids, tab sections `#creator-menu-<id>`) and a compatibility API with the same global names
those modules call today (inventory: /home/claude/work/inventory-cc-features.md section A).
The compatibility API is our own implementation of an interface; no Card Conjurer code.

## Files
- editor/creator.html          page fragment (tabs, popups, canvas), same ids as today where Spellforge relies on them
- editor/state.js              (EDITOR-A) the card store
- editor/render-loop.js        (EDITOR-A) redraw scheduling on engine.render
- editor/compat.js             (EDITOR-A) legacy globals: card, drawCard, drawFrames, drawText, saveCard, loadCard,
                               loadAvailableCards, deleteCard, getCardName, textEdited, uploadArt, artEdited,
                               setSymbolEdited, uploadSetSymbol, artistEdited, bottomInfoEdited, importCard,
                               processScryfallCard, addFrame, removeFrame, loadTextOptions, setAutoFrame, autoFrame,
                               autoFitArt, loadScript (no-op shim for frame data), notify, fixUri, canvases
                               (cardCanvas, previewCanvas) and the other names in inventory A.2
- editor/tab-text.js, tab-art.js, tab-import.js       (EDITOR-A)
- editor/tab-frame.js, tab-setsymbol.js, tab-watermark.js, tab-collector.js, tab-layouts.js, popups.js (EDITOR-B)
- editor/editor.css            (EDITOR-B owns; EDITOR-A may append a clearly marked section)

## state.js API (EDITOR-B codes against this)
```js
import { store } from './state.js';
store.card                     // current card object (plain JSON, never holds Image objects)
store.update(fn, { frames, text, art, all, history = true, source = 'edit' })   // fn(card) mutates; schedules redraw of the named parts; pushes undo
store.replace(card, { history = true, source = 'load' })   // whole card (load)
store.touch(parts), store.redraw(parts)                    // a change made elsewhere (window.card) / a redraw only
store.on('change', ({ parts, source }) => {}), store.off(...)   store.on('rendered', () => {})
store.undo() / store.redo() / store.checkpoint() / store.canUndo / store.canRedo
store.idle(), store.busy       // wait for pending renders and tracked work
store.engine                   // the engine instance (createEngine, layoutMode 'saved')
store.catalog                  // Promise<catalog> (engine/catalog loadOrBuildCatalog)
store.assets.url(path)         // resolve an asset path for <img> thumbnails
store.selectedText             // key of the selected text box
store.selectFrameLayer(index)  // opens the frame image editor
store.savedText                // text typed in boxes a frame version removed (comes back with the box)
store.hooks                    // set by the tabs: addFrame, removeFrame, loadScript, loadFrameVersion,
                               // selectFrameLayer, textboxEditor
store.settings                 // { autoFrame, autoFit, enableCollectorInfo, hideReminderText, ... } persisted;
                               // every localStorage key the editor writes starts with 'sfn:' (STORAGE_PREFIX)
```

## Opening a card (compat.js prepareOpenedCard)
Fills `text` / `frames`, gives an old card with a watermark and a 'none' left colour White (as the old
editor did; not for cards saved by this editor, `sfEngine`), lowers the default P/T box once
(`lowerDefaultPT`, engine/pt-baseline.js, as the old app's bridge did on every card it opened), settles
layout data through the Rust core (`getCore().settleLayoutData`) and stamps `sfEngine`.

## Frame tab (tab-frame.js)
- `loadGroup(id)`, `loadPack(id, { applyVersion })`, `applyFrameVersion(pack)`, `addSelectedFrame()`,
  `runAutoFrame(store)` (JS auto-frame: it runs after text edits, where JS is faster than WebAssembly).
- `store.hooks.loadFrameVersion(pack)` (My Frames, `spellforgeEditor.loadFrameVersion`): the group and pack
  pickers switch to that pack first, then its frame version is applied.
- A layer added from a pack takes the stretch of the card's frames from the same folder (`inheritStretch`).

## Layouts tab (tab-layouts.js): frame stretch
`STRETCH` (Mystical Archive JP, its horizontal frames, Kamigawa basics), `applyStretch(card, kind, i, value)`
sets `change` on the matching frames' `stretch` entries and sizes the bar's text box (the horizontal bars
size their boxes even with no frame to stretch, as Card Conjurer). The engine reshapes the SVG when it
draws (frames.js `applySvgStretch`).

## window.spellforgeEditor
`{ store, engine, core (getter: getCore()), loop, view, ready, artGesture, idle(o), redrawAll(),
openCard(obj, o), serializeCard(), loadFrameVersion(packId|pack), autoFitArt(force), libraryKeys(),
notify(), frameEditedByHand(), curlyQuotes() }`, dispatched with `spellforge:editor-ready`.
At start-up the editor calls `startCore()` (timeout `__SF_EDITOR__.coreTimeout`, default 3000 ms;
`__SF_EDITOR__.coreWasm` to hand it the .wasm bytes or URL). Saved-card files (`uploadSavedCards`,
`cardFileEntries`) are read with the core's `readEnvelope`; Scryfall import goes through the core.
