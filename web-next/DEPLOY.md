# Deploying the web test version (web-next)

The test version of the phone web app: the new editor on the new engine, with its own storage,
beside the live app. The live app (repo `Drazzurr/spellforge-phone`, built from `web/`) is not
changed by any of this.

## Build

```
BASE=/spellforge-phone/next/ node web-next/build.js     # for a next/ folder in spellforge-phone
BASE=/spellforge-next/ node web-next/build.js           # for its own repo, spellforge-next
```

`BASE` must be the folder the files are served from (the editor page, the manifest id and the
service worker are made for it; the worker warns in the console if it runs elsewhere). The
output is `web-next/dist/` (`OUT=<folder>` to put it elsewhere). It needs `jszip` from the repo's
`node_modules` or `test/web-next/node_modules`. It holds only Spellforge's own files: Card
Conjurer is never in it; the service worker downloads it on the device from GitHub at the pinned
revision, or reads the live app's already downloaded copy (same site, read-only).

Check before deploying: the "Web test version (web-next)" workflow (`.github/workflows/web-next.yml`)
must be green for the commit being deployed. It runs the S11 browser check for both folders.

## Option A: a `next/` folder in spellforge-phone (same site as the live app)

Friends' cards are copied from the live app on their phone the first time they open the test
version (nothing for them to do), because both apps are on `https://drazzurr.github.io`.

1. The lead opens a pull request on `Drazzurr/spellforge-phone` that adds the build as `next/`:
   ```
   BASE=/spellforge-phone/next/ node web-next/build.js
   git -C <spellforge-phone checkout> checkout -b add-next-test-version
   rm -rf <spellforge-phone checkout>/next && cp -r web-next/dist <spellforge-phone checkout>/next
   ```
   Only the `next/` folder may change in that pull request: no file of the live app.
   (`next/.nojekyll` is harmless; the repo root's own `.nojekyll` setting is what counts.)
2. Merging waits for the owner's (Jacob's) yes. GitHub Pages then serves it at
   `https://drazzurr.github.io/spellforge-phone/next/`.
3. Updates: rebuild with the same `BASE` and replace `next/` the same way. Returning visitors get
   the new version on their next visit (the worker is checked past the HTTP cache).

The live deploy (`web/build.js` output copied to the repo root) must keep `next/` when it replaces
the root files. If the live deploy deletes everything first, add `next/` to what it keeps.

Why it is safe beside the live app (each is checked by S11 in a real browser):
- the test version's worker is registered for `/spellforge-phone/next/` only and never
  unregisters another worker; the live worker's scope covers `next/` too, but it passes those
  requests through untouched, and the test version's pages are controlled by their own worker;
- caches: `sfn-shell-*`, `sfn-cc-*`, `sfn-extras` only, and only those are ever deleted;
- IndexedDB: writes only `spellforge-next` (and `spellforge-next-catalog`, the new engine's
  frame catalog cache); the live databases are only read, by the migration;
- localStorage: only `sfn:` keys (the migration's hold is `sfn:migrate-hold`).

## Option B: its own repo, `spellforge-next`

1. Create `Drazzurr/spellforge-next` with GitHub Pages on its default branch (root folder).
2. `BASE=/spellforge-next/ node web-next/build.js` and push the contents of `web-next/dist/` to it.
   It is served at `https://drazzurr.github.io/spellforge-next/`.

It is on the same site (`drazzurr.github.io`), so it copies the live app's cards on the device
exactly like option A, with the same isolation (its folder does not overlap the live app's).

## On another site

From any other origin the test version can't read the live app's storage at all. Data then moves
with a `.sfbackup` file made where the live data is (the migration's status page
`__spellforge/migrate/check.html` of a test version on the live app's site, or
`migrate/cli/desktop-backup.js` for the desktop app; today's live web app has no backup button),
restored in the test version with Settings, Your cards from the main app, Restore from a backup.

## Removing it

Delete the folder (or repo). On devices, its storage stays until the person clears site data or
uses Settings, Your cards from the main app, Delete this version's copy; the live app's data is
never affected either way.
