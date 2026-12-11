'use strict';
/**
 * Finds, downloads and updates the local Card Conjurer copy.
 *
 * Card Conjurer's frames, symbols and fonts are not ours to redistribute, so
 * Spellforge never ships them. Instead the user either points the app at a
 * folder they already have, or the app downloads the upstream repository
 * (joshbirnholz/cardconjurer) straight from GitHub onto their own PC.
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const yauzl = require('yauzl');

const UPSTREAM = { owner: 'joshbirnholz', repo: 'cardconjurer' };
/** Known-good upstream commit Spellforge is tested against. "Update" can move past it. */
const PINNED_REF = '50961f62af7f3bb5a0f1980e241dfe8254962f35';

/**
 * Spellforge uses only Card Conjurer's card creator: its page, scripts, card fonts and
 * images. The rest of the site (gallery, sample images, other tools, launchers) is skipped.
 */
const KEEP = [/^creator\//, /^js\//, /^css\//, /^fonts\//, /^img\//];
const SKIP = [/^img\/samples\//, /^img\/tutorial\//];
const isNeeded = (rel) => KEEP.some((r) => r.test(rel)) && !SKIP.some((r) => r.test(rel));

/** A folder is a usable Card Conjurer copy if it has the creator page and engine script. */
function isCardConjurerDir(dir) {
  try {
    if (!fs.existsSync(path.join(dir, 'creator', 'index.html'))) return false;
    const js = fs.readdirSync(path.join(dir, 'js'));
    return js.some((f) => /^creator-\d+\.js$/.test(f));
  } catch {
    return false;
  }
}

function zipUrl(ref) {
  return `https://codeload.github.com/${UPSTREAM.owner}/${UPSTREAM.repo}/zip/${ref}`;
}

/** Latest upstream commit on the default branch (needs internet). */
async function latestUpstreamRef(fetchImpl = fetch) {
  const res = await fetchImpl(`https://api.github.com/repos/${UPSTREAM.owner}/${UPSTREAM.repo}/commits/HEAD`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'spellforge-desktop' },
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const body = await res.json();
  return { sha: body.sha, date: body.commit?.committer?.date, message: body.commit?.message?.split('\n')[0] };
}

/**
 * Downloads upstream at `ref` and extracts it into `destDir`.
 * onProgress({ phase: 'download'|'extract', done, total }) is called as work proceeds.
 * The download is about 4.5 GB, so it streams to disk and reports progress.
 */
async function downloadCardConjurer({ destDir, ref = PINNED_REF, onProgress = () => {}, fetchImpl = fetch }) {
  const parent = path.dirname(destDir);
  await fsp.mkdir(parent, { recursive: true });
  const zipPath = path.join(parent, `cardconjurer-${ref.slice(0, 12)}.zip`);
  const tmpDir = `${destDir}.partial`;

  const res = await fetchImpl(zipUrl(ref), { headers: { 'User-Agent': 'spellforge-desktop' } });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let done = 0;
  const counted = Readable.fromWeb(res.body);
  counted.on('data', (chunk) => {
    done += chunk.length;
    onProgress({ phase: 'download', done, total });
  });
  await pipeline(counted, fs.createWriteStream(zipPath));

  await fsp.rm(tmpDir, { recursive: true, force: true });
  await extractZip(zipPath, tmpDir, (d, t) => onProgress({ phase: 'extract', done: d, total: t }));
  if (!isCardConjurerDir(tmpDir)) throw new Error('The download did not contain a Card Conjurer copy.');

  await fsp.writeFile(path.join(tmpDir, '.spellforge-source.json'), JSON.stringify({ ...UPSTREAM, ref, downloadedAt: new Date().toISOString() }, null, 2));
  // Swap in atomically-ish: old copy kept until the new one is in place.
  const old = `${destDir}.old`;
  await fsp.rm(old, { recursive: true, force: true });
  if (fs.existsSync(destDir)) await fsp.rename(destDir, old);
  await fsp.rename(tmpDir, destDir);
  await fsp.rm(old, { recursive: true, force: true });
  await fsp.rm(zipPath, { force: true });
  return destDir;
}

/** Extracts a GitHub zipball, dropping its single top-level folder. */
function extractZip(zipPath, outDir, onProgress) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const total = zip.entryCount;
      let done = 0;
      zip.on('error', reject);
      zip.on('end', () => resolve());
      zip.on('entry', (entry) => {
        done++;
        if (done % 200 === 0) onProgress(done, total);
        const rel = entry.fileName.split('/').slice(1).join('/');
        const target = path.join(outDir, rel);
        if (!rel || !target.startsWith(path.resolve(outDir)) || !isNeeded(rel)) return zip.readEntry();
        if (entry.fileName.endsWith('/')) {
          fs.mkdir(target, { recursive: true }, () => zip.readEntry());
          return;
        }
        fs.mkdir(path.dirname(target), { recursive: true }, (mkErr) => {
          if (mkErr) return reject(mkErr);
          zip.openReadStream(entry, (rsErr, rs) => {
            if (rsErr) return reject(rsErr);
            rs.on('end', () => zip.readEntry());
            rs.pipe(fs.createWriteStream(target)).on('error', reject);
          });
        });
      });
      zip.readEntry();
    });
  });
}

function readSourceInfo(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, '.spellforge-source.json'), 'utf8'));
  } catch {
    return null;
  }
}

module.exports = { UPSTREAM, PINNED_REF, isNeeded, isCardConjurerDir, downloadCardConjurer, latestUpstreamRef, readSourceInfo, extractZip };
