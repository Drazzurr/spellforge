# What the new card engine must expose for the parity check

The parity check hands the engine a list of cards and expects one PNG per card back.
That is the whole contract: **card data in, PNG out.**

## The jobs file

`node parity/parity.js jobs --out jobs.json` writes it (the compare step writes the same
file itself before it runs a command engine).

```json
{
  "format": "spellforge-render-jobs",
  "version": 1,
  "ccRef": "50961f62af7f3bb5a0f1980e241dfe8254962f35",
  "jobs": [
    {
      "key": "transform-front--back",
      "id": "transform-front",
      "name": "Transform (front)",
      "side": "back",
      "autoFrame": "M15RegularNew",
      "width": 2010,
      "height": 2814,
      "out": "transform-front--back.png",
      "card": { "...": "the card exactly as Spellforge saves it" }
    }
  ]
}
```

- `card` is the saved card object: the same JSON that is in the library and in exported
  `.json` files today (Card Conjurer's card format plus Spellforge's `sf*` fields).
- `side: "back"` means draw the back face, `card.sfDFC.other`, the way the app shows it
  when you flip the card. Any other value means the front.
- `autoFrame` is the auto-frame style the app had selected for that card (`false` when off).
  The card's own `frames` list is what gets drawn; it is passed for completeness.
- Image paths that start with `/` (frames, mana symbols, set symbols, watermarks, fonts)
  are Card Conjurer asset paths at commit `ccRef`, for example `/img/frames/m15/regular/m15FrameW.png`.
  The engine must ship or fetch the same files. Art in the sample cards is a `data:` URL.
- Look frame files up **ignoring upper and lower case**, the way Windows does. Card
  Conjurer's auto-frame asks for a few names in the wrong case (`/img/frames/etched/regular/holo/W.png`
  for the file `w.png`, `/img/frames/m15/ub/pt/M.png` for `m.png`). The desktop app on Windows
  finds them; the phone web app gets "not found" from GitHub and draws a blank card. The
  references are drawn the desktop way, and cards people already saved keep these names, so
  the engine has to find them too. `capture.json` lists the names fixed this way per card
  (`caseFixed`).
- `width` × `height` is the size today's app exports, margins included
  (`card.width × (1 + 2 × card.marginX)`). Draw at that size; a picture at another size
  fails unless `requireSameSize` is turned off.

## What to write back

- `<out folder>/<job.out>`: the PNG (8-bit RGBA or RGB, any compression).
- If one card can't be drawn, write `<out folder>/<key>.error.txt` with the reason and carry
  on with the rest. A missing picture with no error file counts as an error too.
- The exit code doesn't decide anything; the pictures do.

## Three ways to plug the engine in

| `--engine` | What happens |
| --- | --- |
| `cmd:<command>` | Runs the command once with the jobs file and an output folder. Use `{jobs}` and `{out}` in the command; if missing they are added at the end. Example: `cmd:cargo run --release -p spellforge-engine --bin render-jobs -- {jobs} {out}` |
| `module:<file.js>` | Requires the file and calls `render(job)` for each job; it returns a PNG `Buffer`, or `{ width, height, data }` with RGBA bytes. Handy for a WebAssembly build. |
| `dir:<folder>` | Pictures already drawn, named `<key>.png`. |

Two more are for checking the check itself: `cardconjurer` (today's app draws everything a
second time) and `golden` (the references compared with themselves).

## Running it

```sh
node parity/parity.js compare --engine "cmd:<your command>"   # one command, exit 0 = all match
node parity/parity.js compare --engine ... --only creature,planeswalker   # some cards
```

Exit codes: `0` every card matches, `1` some cards differ or failed to draw, `2` the check
itself broke (no reference images, bad engine name). The report is in
`parity/out/report/index.html` (also `summary.md`, `report.json`, `junit.xml`).

In GitHub Actions, the engine's workflow can call this one from any branch, including one
that doesn't have `parity/` yet (the check is then fetched from `parity-ref`, default
`parity/cards-on-speed`; the reference images are still drawn from the calling branch's app):

```yaml
jobs:
  parity:
    uses: Drazzurr/spellforge/.github/workflows/parity.yml@parity/cards-on-speed
    with:
      engine-setup: cargo build --release -p spellforge-engine
      engine-command: target/release/render-jobs {jobs} {out}
```

Once `parity/` is on the calling branch, `uses: ./.github/workflows/parity.yml` works too.
The first run on a new branch draws the reference images (about 8 minutes) and keeps them in
that branch's Actions cache; later runs reuse them until the app or the samples change. The
self-test and mutation test don't run when an engine calls the check. This was tried from a
branch cut from `rework/test` with a stand-in engine that hands back the references:
171/171 cards matched.

## When a card counts as matching

Defaults (change per card in `parity/thresholds.json` with a reason):

- a pixel counts as different when its colour moves more than 0.1 on a 0-to-1 scale
  (perceptual, like pixelmatch); a one-pixel edge shift is counted apart, as a shift;
- at most 0.1% of the card's pixels differ, at most 1% of any named area (title, type
  line, rules text, power and toughness, art, set symbol, watermark, collector line, each
  frame layer), at most 5% shifted pixels;
- structural similarity (SSIM) of at least 0.995;
- no connected patch of differing pixels bigger than 150 pixels (`maxBlobPixels`), and none
  with more than 8 solid pixels, whose four neighbours differ too (`maxBlobCore`): shares of
  large areas let a wrong letter or a missing comma through (0.03% of the rules text), while
  anti-aliasing and half-pixel offsets only leave thin patches with no solid pixels;
- the same size as the reference.

In GitHub Actions the report is text only (this repository is public and the pictures show
card frames); run `compare` on your own machine to see them. There, each failing card in the report shows the reference, the new picture and a difference
picture (red = real differences, amber = edge shifts), with which areas differ, by how much, and the largest patch.
