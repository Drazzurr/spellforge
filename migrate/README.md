# Spellforge data migration

Moves everything people have saved in today's Spellforge into the new Spellforge (the
rebuilt engine), with nothing lost and nothing for friends to do.

What it carries: every saved card (current text, older versions, recently deleted cards,
cards from unfinished saves, and cards saved by plain Card Conjurer), the editor's unsaved
auto-save, card previews, templates, My frames, My fonts, decks, collections, favorites,
Card Conjurer and Spellforge settings. `STORAGE-MAP.md` lists every place and its shape.

## Guarantees (each has a test)

1. **Old data is only read.** The old databases, localStorage keys and desktop files are
   never written, upgraded or deleted. Missing old databases are never created.
2. **Nothing is dropped.** Every card keeps its original text (`raw`) next to the new
   engine's version, byte for byte, even if the engine can't convert it yet.
3. **Safe to run on every launch.** A rerun only adds what changed in the old app since. If
   a run is cut short it carries on next time. A small ledger (`imp:` rows in `meta`) records
   which text of each old item was copied, so something deleted in the new app stays deleted;
   if the old app changes it afterwards, that newer text goes to Recently deleted (cards) or
   `superseded` (everything else) instead of coming back.
4. **Never overwrites newer work.** A card, template, frame or font edited in the new app keeps
   that edit; a later change made in the old app is kept beside it (a card's as an older
   version, anything else in the `superseded` store). A copy replaced by a newer one from the
   old app is kept the same way.
5. **Follows the old app's deletions, carefully.** A card deleted in the old app after it was
   copied moves to the new app's Recently deleted when the old trash holds the same text, or
   one of the card's later versions (edited, then deleted, between two runs), and the card
   wasn't edited in the new app. A card renamed in the old app goes from its old name. Its
   text is always kept as a version first, each deletion is followed once (a card put back
   in the new app stays), and a card that is just missing from the old storage is never removed.
6. **Checks itself.** After each run every old item is looked up in the new storage and
   compared. If anything is missing or a step failed, the run is marked failed and the old
   data stays the source. If some old files couldn't be read, it is marked `incomplete`.
7. **Leaves room for the old app.** On the same site both apps share one storage allowance,
   and when it fills up the old app's own saves fail. So `start()` checks free space first and
   only copies when usage would stay under 80% of the allowance with room to spare; the run
   stops at the first "storage full" error; after either it waits a day before trying again.
   Settings has "Delete this version's copy" to give the space back.
8. **Writes only its own storage.** The migration refuses any target other than
   `spellforge-next` (test version) and `spellforge-v2` (after promotion).
9. **Backups leave out the GitHub sync key** and other apps' data on the same site. A
   restore only adds: nothing already there is replaced or deleted.

Both web storage layouts are handled: the one friends run today, and the speed update's
(`claude/speed`: older versions as `hist:` rows, `meta:` summaries), including a library
where the speed update's daily tidy was cut short. Older versions get an id from their card,
save time and text, so a version is stored once wherever the old app kept it, also when the
speed update starts putting new versions in `hist:` rows next to the old `history` store.

## Files

| File | What it does |
|---|---|
| `src/codec.js` | Turns any stored value (including binary) into JSON and back; fingerprints. Never builds anything a file names. |
| `src/guard.js` | The import safety check (see Import safety). |
| `src/legacy-web.js` | Reads the old web storage, read-only. Also reads a backup's snapshot. |
| `src/migrate.js` | The migration: `run`, `verify`, `reconvert`, `libraryView`. |
| `src/zip.js` | Streaming zip reader and writer (shared with the current app's zip export). |
| `src/backup.js` | Full backup file (`.sfbackup`), add-only restore, ask the browser to keep storage. |
| `src/autorun.js` | Browser hook-up: `start()` on launch, `panel(el)` for Settings. |
| `src/desktop-library.js` | Reads the desktop app's library folder (read-only). |
| `src/desktop-paths.js` | Finds the folders the desktop app really uses (`paths.json`, `config.json`, Documents). |
| `cli/desktop-backup.js` | Makes a `.sfbackup` from the desktop app's files. |
| `page/check.html` | Status page: what the main app has, copy now, back up, restore. |
| `build.js` | Copies the scripts and the page into a web build. |

## Hooking it into the test version

```
node migrate/build.js web-test/dist/__migrate
```

Load `codec.js`, `guard.js`, `legacy-web.js`, `migrate.js`, `zip.js`, `backup.js`, `autorun.js` in that order (nothing is copied or restored without `guard.js`), then:

```js
SpellforgeMigrate.start({ targetName: 'spellforge-next', converter: SpellforgeEngine.converter });
SpellforgeMigrate.panel(document.querySelector('#settings-backup'));
```

`start()` asks the browser to keep the site's storage, copies, verifies, and fires
`spellforge:migrated` with the report. On later launches it first takes a cheap
fingerprint of the old storage (card names, version keys, counts, settings) and skips the
full read when nothing changed since the last copy; it still reads everything at least
once a day, and `start({ force: true })` always does. Until a run has finished, `migrate.libraryView()`
serves cards straight from the old storage.

### Backup files

A `.sfbackup` holds one JSON record per line, so a backup of any size is written and
restored a record at a time (a single JSON document stops working past about 512 MB):

```
{ format: 'spellforge-backup', version: 2, layout: 'lines', createdAt, app }
{ t: 'ls', values, looseCards, otherLocalStorageKeys, origin, takenAt, errors, unreadable }
{ t: 'next', name, version }    then { t: 'n', s: <store>, v: <record> }   (the new app's storage)
{ t: 'db', db, version }, { t: 'store', db, s, ... }, { t: 'r', db, s, k, v, ref? }   (the old app's)
{ t: 'end', summary, lines }
```

Values use `codec.js`. A card text of 2 KB or more that is already in the new app's part is
written once; the old app's row then has `ref` (the text's fingerprint) and `json: null`. A
file without the `end` line is refused as cut short before its old part is restored.
Version 1 files (one JSON document) still restore. The desktop command writes the same format.
A zip holding a `.sfbackup` (what the current app's Settings > Backup exports) restores too:
`zip.js` reads the first `.sfbackup` inside it as a stream and checks its CRC-32.

### What the engine provides

A converter: `{ id, version, convertCard(cardConjurerObject, { key, kind }) -> newCard }`.
Without one, cards are stored with `status: 'raw'`; `migrate.reconvert()` converts them
later, and a newer converter `version` converts them again on the next run. The new
storage's records are:

- `cards` `{ key, raw, card, format, status, createdAt, savedAt, editedAt, migratedAt, source }`
- `history` `{ id, key, raw, savedAt, source }` and `trash` `{ id, key, raw, deletedAt, source }`
- `templates`, `frames`, `fonts`: `{ id, ..., rawRecord }` (the old record whole)
- `settings` `{ key, value }`, `state` `{ key, rawRecord }`, `meta` (run reports)

- `superseded` `{ id, store, itemId, record, note, at }`: copies that lost to another copy
  (never shown in lists; kept so nothing is lost)

Rules for the new app (the migration relies on them):

- When it edits a card, template, frame or font, or restores one from Recently deleted, it
  sets `editedAt` (later than `migratedAt`). That is what keeps a rerun from replacing the edit.
- It keeps each record's `source` as it is.
- Its own localStorage keys start with `sfn:` (the old-settings read skips them). It doesn't
  reuse old settings keys or the `autosave` state key for its own data.

## The test version beside the live app

Jacob's rule: the rework is a separate test version, the main app stays as it is until he
promotes it.

- **Web.** The test version is served from the same site as the live app, under its own
  path (for example `/spellforge-next/`), so it can read the live data with nothing for
  friends to do. On that site it must:
  - only read the live app's databases, and write only `spellforge-next` (enforced);
  - keep its localStorage keys under `sfn:`;
  - register its service worker with a scope limited to its own path, and never unregister
    another scope;
  - name its caches `sfn-shell-*`, `sfn-cc-*` and `sfn-extras`, and delete only caches with
    its own prefix (the live worker deletes other `sf-shell-*` caches, and the test worker
    must not delete the live one's);
  - leave room for the live app (see guarantee 7).
  From a different site it can't read the live data at all; then data moves with a backup
  file (Settings, Back up everything, then Restore in the test version).
- **Desktop.** The test desktop app has its own data folder. Library files are read with
  `desktop-library.js`. The old desktop app's frames, fonts, templates, decks, sets,
  favorites and sync settings live in the Electron page's own browser storage, which only
  Electron can read: the held Electron change writes them to a file on launch, and
  `cli/desktop-backup.js --browser <that file>` puts them in the backup.

## Promoting the test version to the live address

When Jacob says the test version is ready:

1. The new app is deployed at the live address. On each friend's first visit, `start()`
   runs with `targetName: 'spellforge-v2'` and copies from the old app's storage on that
   device, exactly as the test version does. Friends do nothing.
2. Anything made in the test version on the same site (`spellforge-next`) should be added
   with the same add-only rules as a restore; nothing in it is deleted. (Not built yet: until
   then, a backup from the test version restored into the new one does the same.)
3. The old databases stay where they are as a fallback. Removing them is a separate,
   later decision for Jacob.

## Import safety

Everything that comes from the old app or a backup file is treated as data someone may have
tampered with. Nothing in it is ever run. Each record is checked (`guard.js`) just before it is
written, on every path: the live migration (IndexedDB and localStorage), backup restore (both
parts, plain or zipped) and the desktop library import.

- **Cards:** must be JSON objects shaped like a card (size within 8192 px; frames, masks and text
  boxes of the right kinds). Refused: HTML that could run (`<script>`, `<img onerror>`, `<iframe>`,
  `<svg>` and the like), `javascript:`-style and local-system addresses (also when hidden with
  entities, `%3A` or tabs), `data:` addresses that aren't pictures, fonts or plain text,
  `__proto__`/`constructor` keys, nesting past 64 levels, and anything far bigger than Spellforge
  saves. Card text is never rewritten, so a card that passes is byte-identical to the original.
- **Pictures and fonts:** checked by what the file really is (PNG, JPEG, GIF, WebP, BMP, ICO,
  TIFF, HEIF/AVIF; TTF, OTF, WOFF, WOFF2, TTC), not by the name it claims. SVG only without script.
- **Settings:** all are kept, the known ones are checked against their real shape
  (`SAFE_SETTINGS`), and the new app only ever applies the ones it knows.
- **Backup rows:** only the new app's stores, only the fields each store has (`STORE_FIELDS`);
  `meta` rows and unknown stores are dropped. A line that can't be read is kept as text.
- **Zip files:** unsafe names, more than 10,000 entries, a backup over 8 GB, or a file that would
  grow more than 1100 times are refused; reading stops as soon as more comes out than the entry
  says it holds. Nothing from a zip is ever written as a file.

A record that fails is never thrown away: it goes to the `quarantine` store
(`{ id, store, itemId, record, reasons, at, source }`, kept whole, never listed or loaded) with a
plain reason, the run's report counts it (`stats.quarantined`, `stats.held`), and Settings says how
many were kept aside. `verify()` counts quarantined items as kept, not missing. The target database
is version 3 for this store. Records already copied and unchanged are not checked again.

The desktop app (Tauri) does the same in Rust (`src-tauri/src/guard.rs`), held to the same cases
as `guard.js` (`test/fixtures/guard-corpus.json`, written by `make-guard-corpus.js`; both test
suites read it). When it copies the old Windows app's library it never follows links or copies
files over 128 MiB, checks every card, earlier version, deleted card and thumbnail, keeps only the
index fields it writes, and checks the old app's settings and frame, font and template records
before the first-run page writes them. What fails goes whole to `<library>/quarantine/`, with the
reason in `held.jsonl`; it is never listed, loaded or rebuilt into the index. A library copied by
an earlier test version is checked once at start (`quarantine/checked-v1`).

## Running the tests

```
cd migrate && npm install --no-package-lock
npm test              # live storage code, both layouts, desktop library
npm run test:browser  # real browser, live web app's own files (needs LIVE_DIR)
```

GitHub Actions runs both on every change (`.github/workflows/migrate-tests.yml`).

## What could still be lost

- The live app's own clean-up: Recently deleted is emptied after 30 days, and only the
  newest 20 versions of a card are kept (50 on desktop). That happens in the old app,
  before or after migration, as it does today.
- The desktop app names old versions by the millisecond, and the speed update names them
  by the time of the save: two saves of one card in the same millisecond keep one version.
- Sync: a device still on the old app and one on the new app can both push to the same
  sync repository. Until sync understands the new format, sync should stay off in the test
  version.
- The old desktop app's frames, fonts, templates, decks and favorites need the held Electron
  change (or the Tauri app's first-run import) to reach the new app.
- Two different texts with the same fingerprint (two 32-bit hashes plus the length) would be
  taken as the same. That is about one in 10^19 per pair; it is how a rerun recognises a
  text it already copied.
- If a device has too little free space, the copy waits (and says so in Settings) rather than
  squeezing the live app. Nothing is lost, but that device's cards reach the test version only
  once there is room, or through a backup file.
- Full copies keep every card's art inside the card text, so the test version's copy takes
  about as much space as the live library. That is on purpose: a copy without the art
  couldn't stand in for the original.
