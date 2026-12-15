#!/usr/bin/env node
'use strict';
/**
 * Spellforge parity check: does the new card engine draw every card exactly like today's app?
 *
 *   node parity/parity.js capture  --out parity/.golden [--resolve] [--only ids] [--jobs 4]
 *        Draw the reference images with today's app (needs Playwright + Chromium + web/dist).
 *   node parity/parity.js jobs     --out jobs.json [--only ids]
 *        Write the render jobs file the new engine reads (see ENGINE-INTERFACE.md).
 *   node parity/parity.js compare  --engine <engine> [--golden parity/.golden] [--report parity/out/report]
 *        Render every card with the new engine, compare with the references, write the report.
 *        Exit 0 = every card passes, 1 = some card differs, 2 = the check itself couldn't run.
 *   node parity/parity.js selftest [--golden parity/.golden]
 *        Draw everything with today's app a second time and compare: proves the references are
 *        repeatable and the comparison finds no difference where there is none.
 *   node parity/parity.js list     [--only ids]
 *
 * <engine> is one of:
 *   dir:<folder>            PNGs the engine already rendered, named <key>.png
 *   cmd:<command line>      a program that renders a jobs file; {jobs} and {out} are replaced
 *                           (appended if absent). See ENGINE-INTERFACE.md.
 *   module:<file.js>        a Node module exporting render(job) -> PNG Buffer
 *   cardconjurer            today's app again (what selftest uses)
 *   golden                  the references themselves (sanity check: must score perfect)
 */
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, def = null) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const flag = (name) => args.includes(name);
const PARITY = __dirname;
const golden = path.resolve(opt('--golden', path.join(PARITY, '.golden')));

async function main() {
  switch (cmd) {
    case 'capture': {
      const { capture } = require('./lib/capture');
      const out = path.resolve(opt('--out', golden));
      const m = await capture({ out, only: opt('--only'), resolve: flag('--resolve'), jobs: Number(opt('--jobs', 3)), dist: opt('--dist') });
      const failed = m.cards.filter((c) => c.error);
      const unstable = m.cards.filter((c) => !c.error && c.stable === false);
      console.log(`captured ${m.cards.length - failed.length}/${m.cards.length} cards in ${m.seconds}s -> ${out}${unstable.length ? `; ${unstable.length} unstable: ${unstable.map((c) => c.key).join(', ')}` : ''}`);
      if (failed.length) console.log(`failed: ${failed.map((c) => `${c.key} (${c.error})`).join(', ')}`);
      if (!flag('--no-manifest') && !opt('--only') && out === golden) writeGoldenManifest(m);
      return failed.length ? 1 : 0;
    }
    case 'jobs': {
      const { writeJobs } = require('./lib/engines');
      const file = path.resolve(opt('--out', 'parity-jobs.json'));
      const n = writeJobs(file, { only: opt('--only'), outDir: opt('--render-dir') });
      console.log(`wrote ${n} jobs -> ${file}`);
      return 0;
    }
    case 'compare':
    case 'selftest': {
      const { runCompare } = require('./lib/run');
      return runCompare({
        engine: cmd === 'selftest' ? 'cardconjurer' : opt('--engine'),
        golden,
        report: path.resolve(opt('--report', path.join(PARITY, 'out', cmd === 'selftest' ? 'selftest' : 'report'))),
        only: opt('--only'),
        thresholds: opt('--thresholds'),
        jobs: Number(opt('--jobs', 3)),
        keepRenders: flag('--keep-renders'),
      });
    }
    case 'list': {
      const { fixtures: list } = require('./lib/fixtures').load({ only: opt('--only') });
      for (const f of list) console.log(`${f.key.padEnd(40)} ${f.kind.padEnd(7)} ${f.card ? 'ready   ' : 'unbuilt '} ${f.category} | ${f.covers.join(', ')}`);
      console.log(`${list.length} cards`);
      return 0;
    }
    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 27).map((l) => l.replace(/^ \*\s?/, '')).join('\n'));
      return cmd ? 2 : 0;
  }
}

/** Fingerprints of the references (hash + 64-bit dHash), committed so a regenerated set can be checked. */
function writeGoldenManifest(m) {
  const file = path.join(PARITY, 'golden-manifest.json');
  const cards = {};
  for (const c of m.cards) if (!c.error) cards[c.key] = { width: c.width, height: c.height, sha256: c.sha256, dhash: c.dhash, stable: c.stable };
  fs.writeFileSync(file, JSON.stringify({ format: 'spellforge-parity-golden-manifest', version: 1, ccRef: m.ccRef, playwright: m.playwright, created: m.created, cards }, null, 1) + '\n');
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e.stack || e.message);
    process.exit(2);
  },
);
