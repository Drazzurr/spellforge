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
node parity/parity.js selftest                   # today's app against itself: the noise floor
node --test parity/test/*.test.js                # the tool's own tests (no browser needed)
```

`capture` and `selftest` need the phone web build (`node web/build.js`) and Playwright with
Chromium (`npm install --no-save playwright && npx playwright install chromium`). Nothing
here is part of the app's build or its dependencies.

## Where the reference images live

They contain Card Conjurer's frame art, which isn't ours to publish, so **they are never
committed or uploaded**. The only pictures that leave the cache are the small ones in a
report (the cards that differ), kept with the run for 7 days and visible only to people
with access to this private repository. GitHub Actions keeps the references in its cache,
keyed by everything that can change them (presets, samples, art, app code, Card Conjurer
commit, Playwright version), and redraws them when any of that changes. What is committed:

- `fixtures/samples.js`, `fixtures/assets/art/` (original abstract art, made by `make-art.js`);
- `fixtures/cards/*.json`: each sample as the saved card the app built from it, so both
  engines get exactly the same input;
- `golden-manifest.json`: a fingerprint (SHA-256 and a perceptual hash) of every reference.

## What isn't covered

- frames, fonts or symbols people uploaded themselves (My frames), and set symbols fetched
  online; the check uses only what ships with Card Conjurer at the pinned commit;
- cards that exist only on someone's device; the migration work checks those are kept,
  and they can be added here as fixtures later.
