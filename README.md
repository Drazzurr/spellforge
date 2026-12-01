# Spellforge

A private Windows desktop studio for custom Magic: The Gathering–style cards, built around
[Card Conjurer](https://github.com/joshbirnholz/cardconjurer) (the actively maintained fork).
For personal, non-commercial use (e.g. games with friends in Tabletop Simulator).

Spellforge **wraps** Card Conjurer instead of rewriting it: Card Conjurer's engine, 380 frame
packs and text system draw the cards, and Spellforge adds the desktop app around it. Card
Conjurer's files are never modified; Spellforge injects a small bridge script into its page.

## What works now (Phase 1)

- **Desktop app (Electron)** that runs Card Conjurer fully offline from a local copy.
- **First-run setup:** download Card Conjurer from GitHub (about 4.5 GB), or point at a folder you already have.
- **Unlimited card library:** Card Conjurer's Save/Load buttons now write one JSON file per card to
  `Documents/Spellforge/Library` instead of the 5 MB browser storage. Every save keeps the previous
  version in `history/`, deleted cards go to `trash/`.
- **Card files:** File › Save Card File (`.sfcard`) / Open Card File, for sharing or backups.
- **Auto-save and crash recovery** every 10 seconds; after a crash you're offered the unsaved card.
- **Basic undo/redo** (Ctrl+Z / Ctrl+Y) for card changes outside text boxes.
- **Export PNG** (Ctrl+E) at Card Conjurer's full 2010 × 2814 resolution.
- **Automation:** render cards from JSON without opening the UI (below). This is how Claude can make cards for you.
- Works offline: Card Conjurer's one CDN library (JSZip) is served from a bundled copy.
  Scryfall import and online set-symbol lookups still need internet.

## Run it

Requirements: Node.js 22+.

```bash
npm install
npm start
```

Windows installer: every push to `main` builds `Spellforge Setup x.y.z.exe` and a portable `.exe`
in GitHub Actions (Actions › Build Windows app › Artifacts). The builds are unsigned, so Windows
SmartScreen will ask you to confirm the first time.

## Automation: cards from JSON

```bash
# one spec or an array of specs; art can be a local image path
npm run render -- examples/cards.json --out out/ --cards-out out/cards
```

- `--frame <style>` picks Card Conjurer's auto-frame style (default `M15Regular-1`; others include
  `M15BoxTopper` (extended art), `Borderless`, `UB`, `Etched`, `8th`, `Seventh`, `FullArtNew`).
- `--cards-out <dir>` also writes editable `.sfcard` files you can open in the app.
- `--cc-dir <folder>` uses a specific Card Conjurer copy.

Spec format: see [docs/card-spec.md](docs/card-spec.md).

## Tests

```bash
npm test                                   # unit tests (no Card Conjurer needed)
npm run selftest -- --cc-dir <folder>      # drives the real app: import, save, reload, export
```

## Licensing notes (read before sharing anything)

- Spellforge's own code is in this private repo.
- Card Conjurer's code has had **no open-source licence since Dec 2020** (it was GPL-3.0 up to v3.0).
- Frames, symbols and fonts are Wizards of the Coast / Monotype / community artists' property.
- So: keep this repo private, never commit Card Conjurer files to it, and never distribute builds
  that include them. Spellforge downloads Card Conjurer onto your own PC instead of shipping it.
