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
 *   node parity/parity.js mutationtest [--per 25]
 *        Draw cards with one small text change each (a letter, a comma, power/toughness, the
 *        name) and compare with the unchanged references: every one must fail.
 *   node parity/parity.js inspect  [--golden parity/.golden]
 *        Check the references themselves: every card must have a real picture (not a blank
 *        canvas), unless fixtures/known-broken.json says why today's app draws it wrong.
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
// Sample cards kept beside the reference images are read from the same place.
process.env.PARITY_GOLDEN = golden;

/** In GitHub Actions, results also go on the run's page as annotations (readable through the API). */
function annotate(level, title, message) {
  if (!process.env.GITHUB_ACTIONS) return;
  const esc = (v) => String(v).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::${level} title=${esc(title).replace(/,/g, '%2C').replace(/:/g, '%3A')}::${esc(message)}`);
}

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
      annotate(failed.length ? 'warning' : 'notice', 'Reference images', `${m.cards.length - failed.length} of ${m.cards.length} cards drawn in ${m.seconds}s; ${unstable.length} not identical on a second drawing${unstable.length ? ': ' + unstable.map((c) => c.key).join(', ') : ''}`);
      for (const c of failed.slice(0, 20)) annotate('error', `Not drawn: ${c.key}`, c.error);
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
      const report = path.resolve(opt('--report', path.join(PARITY, 'out', cmd === 'selftest' ? 'selftest' : 'report')));
      const code = await runCompare({
        engine: cmd === 'selftest' ? 'cardconjurer' : opt('--engine'),
        golden,
        report,
        only: opt('--only'),
        thresholds: opt('--thresholds'),
        jobs: Number(opt('--jobs', 3)),
        keepRenders: flag('--keep-renders'),
        pictures: flag('--no-pictures') ? false : undefined,
      });
      try {
        const r = JSON.parse(fs.readFileSync(path.join(report, 'report.json'), 'utf8'));
        const c = r.counts || {};
        annotate(code === 0 ? 'notice' : 'warning', cmd === 'selftest' ? 'Self-test' : 'Comparison', Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', '));
        const bad = (r.cards || []).filter((x) => x.status !== 'pass');
        for (const x of bad.slice(0, 30)) annotate('error', `${x.status}: ${x.key}`, (x.reasons || []).join('; ').slice(0, 900));
      } catch {}
      return code;
    }
    case 'mutationtest': {
      // Today's app draws cards with one small text change each; the check must fail every one.
      const { runCompare } = require('./lib/run');
      const report = path.resolve(opt('--report', path.join(PARITY, 'out', 'mutations')));
      const code = await runCompare({
        engine: 'cardconjurer',
        golden,
        report,
        only: opt('--only'),
        thresholds: opt('--thresholds'),
        jobs: Number(opt('--jobs', 3)),
        per: Number(opt('--per', 25)),
        mutate: true,
        pictures: flag('--no-pictures') ? false : undefined,
      });
      try {
        const m = JSON.parse(fs.readFileSync(path.join(report, 'mutations.json'), 'utf8'));
        annotate(code === 0 ? 'notice' : 'warning', 'Mutation test', m.text);
        for (const x of m.missed.slice(0, 10)) annotate('error', `Missed change: ${x.key}`, `${JSON.stringify(x.mutation.from).slice(0, 150)} -> ${JSON.stringify(x.mutation.to).slice(0, 150)}; largest patch ${x.metrics?.largestBlob} px, ${x.metrics?.largestCore} solid`);
      } catch {}
      return code;
    }
    case 'inspect': {
      const { inspectGolden } = require('./lib/inspect');
      const { rows } = inspectGolden(golden);
      const pct = (v) => `${(100 * v).toFixed(1)}%`;
      let bad = 0;
      for (const r of rows) {
        if (r.status === 'ok') continue;
        const line = `${r.status.padEnd(14)} ${r.key}: ${r.opaque === undefined ? r.note : `${pct(r.opaque)} opaque, ${pct(r.transparent)} transparent`}${r.missingAssets?.length ? `; files not found: ${r.missingAssets.join(', ')}` : ''}${r.note && r.opaque !== undefined ? ` (${r.note})` : ''}`;
        console.log(line);
        if (r.status === 'blank' || r.status === 'listed-but-ok' || r.status === 'missing') {
          bad++;
          annotate('error', r.status === 'blank' ? `Blank reference: ${r.key}` : r.status === 'missing' ? `No reference: ${r.key}` : `Listed as broken but draws fine: ${r.key}`, line);
        } else annotate('warning', `Known broken in today's app: ${r.key}`, line);
      }
      console.log(`references checked: ${rows.length}, ok ${rows.filter((r) => r.status === 'ok').length}, known broken ${rows.filter((r) => r.status === 'known-broken').length}, problems ${bad}`);
      return bad ? 1 : 0;
    }
    case 'list': {
      const { fixtures: list } = require('./lib/fixtures').load({ only: opt('--only') });
      for (const f of list) console.log(`${f.key.padEnd(40)} ${f.kind.padEnd(7)} ${f.card ? 'ready   ' : 'unbuilt '} ${f.category} | ${f.covers.join(', ')}`);
      console.log(`${list.length} cards`);
      return 0;
    }
    default:
      const lines = fs.readFileSync(__filename, 'utf8').split('\n');
      console.log(lines.slice(3, lines.findIndex((l) => l.trim() === '*/')).map((l) => l.replace(/^ \*\s?/, '')).join('\n'));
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
