# Card assets: where they come from

Spellforge stores **no** card art, frames, symbols or fonts in this repository or in its
installers. Every asset is downloaded by the app on the device the first time it is needed,
from the public address below, then kept for offline use. Personal, non-commercial use.

## What the apps download

| Asset | Source | License / terms | How it is used |
|---|---|---|---|
| Frames (380 packs), fonts, mana symbols (610), set symbols (387 sets, all rarities), 57 watermarks | [Card Conjurer](https://github.com/joshbirnholz/cardconjurer) at the pinned commit in `src/main/cc-manager.js` | No license file since Dec 2020; frames and symbols are Wizards of the Coast material, fonts belong to their foundries | The card engine and its asset folders (`/img`, `/fonts`) |
| 57 extra watermarks: basic lands, Color Pie, Magic logos, Wizards, Tarkir, Conspiracy, Arena, FNM, Pro Tour, Grand Prix, WPN, Judge Academy, Junior and Scholarship Series, Hero's Path, D&D, Transformers, Nerf, CoroCoro, Dengeki Maoh, Un-set flavor marks, cutie marks | [mtg-vectors](https://github.com/Investigamer/mtg-vectors) (Investigamer), optimized SVGs at a pinned commit | MPL-2.0 for the vector files; the symbols are WotC trademarks | Watermark tab, listed under Card Conjurer's own as "(Spellforge extras)" |
| Set-code watermarks ("Via Set Code") | [Keyrune](https://github.com/andrewgioia/keyrune) 3.19.0 | Icons GPL-3.0, font SIL OFL 1.1; symbols are WotC trademarks | Card Conjurer already used Keyrune from an unpinned CDN on every use; Spellforge now serves a pinned, cached copy, so it is faster and works offline |
| Magic card back | Scryfall's image CDN (`backs.scryfall.io`, the standard back used by almost every card), PNG 745x1040 with a JPEG fallback | Wizards of the Coast artwork; used under the WotC Fan Content Policy and Scryfall's image guidelines | Default back in the Tabletop Simulator deck export ("Magic back"); "Blank frame back" is Card Conjurer's template |

All extras are listed in `src/assets/extras.js` (pinned commits, mirrors) and served at
`/sfx/<source>/<path>`: desktop `src/main/protocol.js` (cache in `<userData>/extras`),
phone `web/src/sw.js` (cache `sf-extras`; "Clear downloads" also clears it).

## Checked and not used (Dec 2026)

- **Card Conjurer vs. mtg-vectors set symbols**: Card Conjurer's set symbols are the
  mtg-vectors files (355 of 357 sets match; the other two are folders, not sets). Nothing to add.
- **Keyrune set icons**: single-color glyphs; Card Conjurer's rarity-colored set symbols are
  better for the set symbol slot. Used only for set-code watermarks, as above.
- **Mana font** (andrewgioia/mana): every mana and loyalty symbol on real cards is already in
  Card Conjurer's 610 colored SVGs. The font's extras are Arena keyword icons and counters, which
  do not appear on printed cards.
- **Magic Set Editor templates**: about 375x523 px images, far below Card Conjurer's 2010x2814.
- **MTG.design, MTG Cardsmith, MTGCardBuilder, Card Craft**: closed web apps; their frames are not
  offered for download or reuse, so nothing was taken.
- **Proxyshop templates**: Photoshop PSD files shared through Discord and Google Drive for use with
  Proxyshop; not a fit for a browser canvas engine.
- **Fonts**: Card Conjurer already has Beleren, Beleren Small Caps, MPlantin, Matrix, Gotham,
  Plantin Semibold, and the special frame fonts.
