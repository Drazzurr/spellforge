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
   a run is cut short it carries on next time.
4. **Never overwrites newer work.** A card edited in the new app keeps that edit; a later
   change made in the old app is filed as an older version of it.
5. **Follows the old app's deletions, carefully.** A card deleted in the old app after it was
   copied moves to the new app's Recently deleted, but only when the old trash holds exactly
   the same text and the card wasn't edited in the new app. A card that is just missing
   from the old storage is never removed.
6. **Checks itself.** After each run every old item is looked up in the new storage and
   compared. If anything is missing or a step failed, the run is marked failed and the old
   data stays the source.
7. **Backups leave out the GitHub sync key** and other apps' data on the same site.

Both web storage layouts are handled: the one friends run today, and the speed update's
(`claude/speed`: older versions as `hist:` rows, `meta:` summaries), including a library
where the speed update's daily tidy was cut short. Each older version is stored once,
wherever the old app kept it.

## Files

| File | What it does |
|---|---|
| `src/codec.js` | Turns any stored value (including binary) into JSON and back; fingerprints. |
| `src/legacy-web.js` | Reads the old web storage, read-only. Also reads a backup's snapshot. |
| `src/migrate.js` | The migration: `run`, `verify`, `reconvert`, `libraryView`. |
| `src/backup.js` | Full backup file (`.sfbackup`), restore, ask the browser to keep storage. |
| `src/autorun.js` | Browser hook-up: `start()` on launch, `panel(el)` for Settings. |
| `src/desktop-library.js` | Reads the desktop app's library folder (read-only). |
| `cli/desktop-backup.js` | Makes a `.sfbackup` from the desktop app's files. |
| `page/check.html` | Status page: what the main app has, copy now, back up, restore. |
| `build.js` | Copies the scripts and the page into a web build. |

## Hooking it into the test version

```
node migrate/build.js web-test/dist/__migrate
```

Load `codec.js`, `legacy-web.js`, `migrate.js`, `backup.js`, `autorun.js` in that order, then:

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

### What the engine provides

A converter: `{ id, version, convertCard(cardConjurerObject, { key, kind }) -> newCard }`.
Without one, cards are stored with `status: 'raw'`; `migrate.reconvert()` converts them
later, and a newer converter `version` converts them again on the next run. The new
storage's records are:

- `cards` `{ key, raw, card, format, status, createdAt, savedAt, editedAt, migratedAt, source }`
- `history` `{ id, key, raw, savedAt, source }` and `trash` `{ id, key, raw, deletedAt, source }`
- `templates`, `frames`, `fonts`: `{ id, ..., rawRecord }` (the old record whole)
- `settings` `{ key, value }`, `state` `{ key, rawRecord }`, `meta` (run reports)

When the new app edits a card it sets `editedAt` (later than `migratedAt`); that is what
keeps a rerun from replacing the edit.

## The test version beside the live app

Jacob's rule: the rework is a separate test version, the main app stays as it is until he
promotes it.

- **Web.** If the test version is served from `drazzurr.github.io` like the live app, it
  shares the site's storage. It must only read the live app's storage names and write its
  own (`spellforge-next`). It must also keep its own localStorage key prefix and service
  worker cache names, because the live service worker deletes other `sf-shell-*` caches.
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
2. Anything made in the test version on the same site (`spellforge-next`) is added as a
   second source, with the same newer-wins rules; nothing in it is deleted.
3. The old databases stay where they are as a fallback. Removing them is a separate,
   later decision for Jacob.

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
