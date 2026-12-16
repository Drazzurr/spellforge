# Card parity check

Proves the new card engine draws every card the way today's Spellforge does.

- **Reference images**: today's phone web build (Card Conjurer inside) draws every built-in
  preset (114 faces, two-sided cards both sides) and 57 sample cards that cover every
  auto-frame style, colour mixes, mana and other symbols, text formatting codes, art
  placement, set symbols by rarity, watermarks and the collector line.
- **Comparison**: the new engine draws the same card data; each picture is scored against
  its reference, and a report shows what differs and where.

See [ENGINE-INTERFACE.md](ENGINE-INTERFACE.md) for what the engine must provide.

## Commands

```sh
node parity/parity.js list                       # the cards and what each covers
node parity/parity.js capture                    # draw the references (needs Playwright + Chromium)
node parity/parity.js compare --engine <engine>  # score an engine, write parity/out/report
node parity/parity.js selftest                   # today's app against itself: must all match
node parity/parity.js mutationtest               # 100 cards with one wrong letter, comma, number or name: must all fail
node --test parity/test/*.test.js                # the tool's own tests (no browser needed)
```

`capture` and `selftest` need the phone web build (`node web/build.js`) and Playwright with
Chromium (`npm install --no-save playwright && npx playwright install chromium`). Nothing
here is part of the app's build or its dependencies.

## Where the reference images live

They show Card Conjurer's frames (Wizards of the Coast's card frames) and this repository is
public, so **card pictures are never committed and never uploaded as artifacts**. Reports made
in GitHub Actions are text only (`PARITY_PICTURES=0`): which cards differ, where and by how
much. Run `compare` locally to see the pictures. GitHub Actions keeps the references in its
cache, which only this repository's workflows can read, keyed by everything that can change them (presets, samples, art, app code, Card Conjurer
commit, Playwright version), and redraws them when any of that changes. What is committed:

- `fixtures/samples.js`, `fixtures/assets/art/` (original abstract art, made by `make-art.js`);
- `fixtures/cards/*.json`: each sample as the saved card the app built from it, so both
  engines get exactly the same input;
- nothing else: the sample cards as built by the app, and the references' fingerprints
  (SHA-256 and a perceptual hash, in `capture.json`), are kept in the cache with the pictures.

## Blank or broken references

`node parity/parity.js inspect` (also a CI step) fails when a reference is less than 10%
opaque, because a blank picture would ask the new engine to draw nothing. Borderless cards
without art are about half transparent and pass; a card that failed to draw is under 1%.
A card that today's app really does draw wrong can be listed in `fixtures/known-broken.json`
with the reason; it then shows as a warning instead of failing, and the list is checked both
ways (a listed card that draws fine fails too).

Frame file names are matched ignoring case when the references are drawn, as on Windows,
where the desktop app runs. Without that, the Etched and M15-Eighth Universes Beyond styles
come out blank: Card Conjurer asks for `holo/W.png` and `ub/pt/M.png`, GitHub only has
`w.png` and `m.png`, and one missing frame stops the whole card drawing. (This is also a real
bug in the phone web app today, for those two styles.) `PARITY_CASE_SENSITIVE=1` draws the
way the web app does.

## How the check is checked

Every push to a `parity/` branch runs, in GitHub Actions:

1. the tool's own tests;
2. the self-test: today's app draws all 171 cards again, and all must match;
3. the mutation test: 100 cards drawn with one small text change each (a letter in the rules
   text, a missing comma, a power/toughness digit, a letter of the name), and every one must fail.
   A change the card's layout doesn't draw at all (pixel-identical result) is listed, not failed.

`PARITY_CHROMIUM_ARGS` passes extra switches to the browser. With
`--font-render-hinting=none --disable-font-subpixel-positioning`, today's app fails 162 of 171
cards against its own references: other font metrics move line breaks and whole words. So the
new engine has to lay text out with the same font metrics as Chromium, not just similar ones.

## What isn't covered

- frames, fonts or symbols people uploaded themselves (My frames), and set symbols fetched
  online; the check uses only what ships with Card Conjurer at the pinned commit;
- cards that exist only on someone's device; the migration work checks those are kept,
  and they can be added here as fixtures later.
