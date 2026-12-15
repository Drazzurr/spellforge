# Where Spellforge keeps data today

This is the full list of everything the current apps (web/phone app and Electron desktop app,
branch `phase1-desktop-shell` at #43, live build `Drazzurr/spellforge-phone` "Deploy: audit
fixes") save, checked against the code. The migration in this folder reads every item marked
**user data**, never writes to any of them, and keeps each one's original bytes.

Legend: **user data** = made by Jacob or a friend and must never be lost. *setting* = a
preference worth carrying over. *cache* = can be rebuilt or downloaded again.

## 1. Web / phone app (GitHub Pages, origin `drazzurr.github.io`)

The page origin is shared with every other app on `drazzurr.github.io` (Character Ledger too),
so localStorage holds other apps' keys. The migration only reads the keys listed here, plus any
value that is a Card Conjurer card, and records the names (never the values) of the rest.

### IndexedDB `spellforge` (v1), written by `web/src/inject/host.js` and `web/src/app.js`

| Store | Key | Record | Kind |
|---|---|---|---|
| `cards` | `key` (card name) | `{ key, json, savedAt, createdAt }`; `json` is the Card Conjurer card as a string, art included as data URLs | **user data** |
| `history` | auto-increment | `{ key, json, savedAt }`, older versions (app keeps 20 per card; the launcher trims once a day) | **user data** |
| `trash` | auto-increment | `{ key, json, deletedAt }`, deleted cards (app empties after 30 days) | **user data** |
| `state` | `autosave` | `{ key:'autosave', json, name, savedAt }`, the editor's unsaved card | **user data** |
| `state` | `thumb:<card key>` | `{ key, dataUrl }`, JPEG preview | *cache* (kept anyway) |

### IndexedDB `spellforge-frames` (v1), `src/ui/myframes.js`
| `styles` | `id` | `{ id, name, createdAt, frame, pt, crown, thumb, ... }`, PNG data URLs (My frames) | **user data** |

### IndexedDB `spellforge-fonts` (v1), `src/ui/fonts.js`
| `fonts` | `id` | `{ id, name, faces:[{ weight, italic, file, data }], createdAt }`, font files as data URLs (My fonts) | **user data** |

### IndexedDB `spellforge-studio` (v1), `src/ui/studio-store.js`
| `templates` | `id` | `{ id, name, createdAt, thumb, card }`, a whole card object | **user data** |

### localStorage

| Key | What | Kind |
|---|---|---|
| `sf-pending-writes` | journal of library writes that had not landed when the editor closed: `[{t:'set',key,json,at} \| {t:'rm',key,json,at} \| {t:'state',value}]`. A `set` here can be **newer than the card in IndexedDB** | **user data** |
| `sf-decks` | decks `[{ id, name, cards:[{ key, count }] }]` | **user data** |
| `sf-sets` | collections / sets | **user data** |
| `sf-favorites` | favorite card keys | **user data** |
| `sf-favorite-frames` | favorite frame ids | **user data** |
| `sf-exports` | export history | *setting* |
| `sf-card-meta` | search index of card titles, types, colours | *cache* |
| `sf-dash-prefs` | Home screen preferences | *setting* |
| `sf-deck-frame`, `sf-section`, `sf-lib-sort` | last choices in the editor | *setting* |
| `sf-sync` | Sync settings `{ token, owner, name, device, auto }`. **The token is a GitHub key**: backups leave it out | *setting* (secret) |
| `sf-sync-state`, `sf-sync-api` | Sync bookkeeping | *setting* |
| `sf-cc-missing`, `sf-tidy-at`, `sf-install-dismissed` | app bookkeeping | *cache* |
| `cardKeys` + one key per card name | Card Conjurer's own saves from before the library existed (or from opening Card Conjurer without the shim). Any value that parses as a card counts | **user data** |
| `autoFrame`, `autoFit`, `autoLoadFrameVersion`, `autoframe-always-nyx`, `defaultCollector`, `enableCollectorInfo`, `enableImportCollectorInfo`, `enableNewCollectorStyle`, `high-res`, `lockSetSymbolCode`, `lockSetSymbolURL`, `preserveArtPosition`, `set-symbol-source` | Card Conjurer settings (checked in CC `js/creator-23.js` at the pinned commit) | *setting* |

sessionStorage `sf-open-thumb` is a one-page hand-over and is not kept.

### Cache Storage (service worker)
`sf-shell-<version>` (app files), `sf-cc-<ref>` (Card Conjurer files, up to 4.5 GB),
`sf-extras` (extra symbols). All *cache*: downloaded again on demand. Not migrated.

### Other places a card can be
- **Exported card files** `.sfcard` (`{ format:'spellforge-card', version:1, card }`) and plain
  Card Conjurer `.json`/`.cardconjurer` files on people's computers. Already readable by
  "Open card file"; the migration's importer accepts both.
- **PNG/JPEG exports** are pictures only (no card data inside). Nothing to migrate.
- **Sync** (GitHub repo `spellforge-sync` per person): a copy of cards, templates, decks,
  frames and fonts. It is a copy, not the only copy; see "Sync" in the README for the risk.

## 2. Desktop app (Electron, Windows)

### Files
| Path | What | Kind |
|---|---|---|
| `Documents/Spellforge/Library/library.json` | index `{ version:1, cards:{ key:{ file, createdAt, updatedAt, set, thumb } } }` | **user data** |
| `…/Library/cards/<file>.json` | one card per file (same JSON as the web `json` string) | **user data** |
| `…/Library/history/<file>/<stamp>.json` | older versions, 50 kept per card | **user data** |
| `…/Library/trash/<ms>-<file>.json` | deleted cards, never emptied | **user data** |
| `…/Library/thumbs/<file>.jpg` | previews | *cache* |
| (Library folder can be moved: `libraryDir` in config.json) | | |
| `%APPDATA%/Spellforge/autosave/current.json` | `{ savedAt, name, json }` unsaved card | **user data** |
| `%APPDATA%/Spellforge/config.json` | `ccDir`, `libraryDir`, `lastExportDir`, ... | *setting* |
| `%APPDATA%/Spellforge/extras/` | downloaded extra symbols | *cache* |
| `%APPDATA%/Spellforge/cardconjurer/` | Card Conjurer copy (4.5 GB) | *cache* |
| `Documents/Spellforge/Tabletop Simulator/<deck>/` + TTS `Saves/Saved Objects/Spellforge/*.json` | deck sheets and TTS saved objects | **user data** (left where they are; the new app can read them) |
| `Pictures/Spellforge/` | PNG exports | user files, untouched |

### Browser storage inside the desktop app (origin `cc://app`)
The desktop page keeps **the same IndexedDB databases and localStorage keys as the web app**
(My frames, My fonts, templates, decks, sets, favorites, sync settings). Cards themselves go
to the Library folder instead of IndexedDB `spellforge`.

This storage lives in Chromium's own files under `%APPDATA%/Spellforge/` (`IndexedDB/`,
`Local Storage/`) and **cannot be read by another app or another origin**. A Tauri app is a
different browser with a different origin, so it starts without these. The only safe way to
carry them over is to read them inside the Electron app itself, which is what
`migrate/src/backup.js` does (see the held PR in the README).
