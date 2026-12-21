'use strict';
/** compare / selftest: render with an engine, compare every card in parallel, write the report. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const fixtures = require('./fixtures');
const { render } = require('./engines');
const { loadThresholds, forCard } = require('./verdict');
const { writeReport } = require('./report');

function pool(size) {
  const spawn = () => new Worker(path.join(__dirname, 'compare-worker.js'));
  const workers = Array.from({ length: size }, spawn);
  const idle = [...workers];
  const queue = [];
  const pump = () => {
    while (idle.length && queue.length) {
      const w = idle.pop();
      const { task, resolve } = queue.shift();
      // A worker that dies (out of memory, say) answers with an error instead of never answering.
      const done = (m, replace) => {
        w.off('message', onMessage);
        w.off('error', onError);
        w.off('exit', onExit);
        if (replace) {
          const fresh = spawn();
          workers[workers.indexOf(w)] = fresh;
          idle.push(fresh);
        } else idle.push(w);
        resolve(m);
        pump();
      };
      const onMessage = (m) => done(m, false);
      const onError = (e) => done({ key: task.key, error: `comparison crashed: ${e.message}` }, true);
      const onExit = (code) => done({ key: task.key, error: `comparison stopped (exit ${code})` }, true);
      w.on('message', onMessage);
      w.once('error', onError);
      w.once('exit', onExit);
      w.postMessage(task);
    }
  };
  return {
    run: (task) => new Promise((resolve) => {
      queue.push({ task, resolve });
      pump();
    }),
    close: () => Promise.all(workers.map((w) => { w.removeAllListeners('exit'); return w.terminate(); })),
  };
}

async function runCompare(opts) {
  const log = opts.log || console.log;
  let { ccRef, fixtures: list } = fixtures.load({ only: opts.only });
  if (opts.mutate) {
    // Changed copies of the cards, each compared with its unchanged card's reference: every one must fail.
    const { mutations } = require('./mutate');
    list = mutations(list.filter((f) => f.card), { per: opts.per }).map((f) => ({ ...f, refKey: f.key, key: `${f.key}~${f.mutation.kind}` }));
  }
  const capFile = path.join(opts.golden, 'capture.json');
  if (!fs.existsSync(capFile)) {
    log(`no reference images in ${opts.golden}: run "node parity/parity.js capture" first`);
    return 2;
  }
  const cap = JSON.parse(fs.readFileSync(capFile, 'utf8'));
  const capByKey = Object.fromEntries(cap.cards.map((c) => [c.key, c]));
  const manifestFile = path.join(fixtures.PARITY, 'golden-manifest.json');
  const manifest = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : null;
  const thresholds = loadThresholds(opts.thresholds);

  const work = path.join(fixtures.PARITY, '.renders', opts.engine.replace(/[^a-z0-9]+/gi, '-').slice(0, 40));
  fs.mkdirSync(work, { recursive: true });
  const t0 = Date.now();
  log(`rendering ${list.length} cards with ${opts.engine}`);
  const { results: rendered, info } = await render(opts.engine, list, { work, golden: opts.golden, ccRef, jobs: opts.jobs, log });
  const renderSeconds = Math.round((Date.now() - t0) / 1000);

  fs.rmSync(opts.report, { recursive: true, force: true });
  const picDir = path.join(opts.report, 'img');
  fs.mkdirSync(picDir, { recursive: true });
  // Two full-size cards and their working copies take a few hundred MB per worker.
  const p = pool(Math.max(1, Math.min(os.cpus().length, 8, Math.floor(os.totalmem() / 1.5e9) || 1)));
  const t1 = Date.now();
  const rows = await Promise.all(list.map(async (f) => {
    const row = { key: f.key, id: f.id, kind: f.kind, name: f.name, category: f.category, covers: f.covers, side: f.side, mutation: f.mutation };
    const refKey = f.refKey || f.key;
    const ref = capByKey[refKey];
    const refFile = path.join(opts.golden, `${refKey}.png`);
    if (!ref || ref.error || !fs.existsSync(refFile)) {
      row.status = 'no-reference';
      row.reasons = [ref?.error ? `reference could not be drawn: ${ref.error}` : 'no reference image (run capture)'];
      return row;
    }
    if (manifest?.cards?.[refKey] && manifest.cards[refKey].sha256 !== ref.sha256) {
      row.referenceNote = manifest.cards[refKey].dhash === ref.dhash ? 'reference redrawn: tiny pixel changes since the committed fingerprint' : 'reference looks different from the committed fingerprint';
    }
    if (ref.stable === false) row.referenceNote = (row.referenceNote ? row.referenceNote + '; ' : '') + "today's app doesn't draw this card the same way twice";
    const got = rendered[f.key];
    if (!got || got.error) {
      row.status = 'error';
      row.reasons = [got?.error || 'not rendered'];
      return row;
    }
    const th = forCard(thresholds, f.key, f.id);
    const m = await p.run({
      key: f.key,
      ref: refFile,
      cand: got.file,
      th,
      regions: fixtures.regionsFor(fixtures.faceCard(f)),
      // Off where the report may be seen by anyone (a public repository's CI): the pictures show card frames.
      pictures: opts.pictures ?? process.env.PARITY_PICTURES !== '0',
      pics: { diff: path.join(picDir, `${f.key}.diff.png`), ref: path.join(picDir, `${f.key}.ref.png`), cand: path.join(picDir, `${f.key}.new.png`), small: path.join(picDir, `${f.key}.small.png`) },
    });
    if (m.error) {
      row.status = 'error';
      row.reasons = [`could not compare: ${m.error}`];
      return row;
    }
    row.status = m.verdict.pass ? 'pass' : 'fail';
    row.reasons = m.verdict.reasons;
    row.metrics = m.result;
    row.thresholds = th;
    row.pics = Object.fromEntries(Object.entries(m.pics).map(([k, v]) => [k, path.relative(opts.report, v)]));
    return row;
  }));
  await p.close();
  const compareSeconds = Math.round((Date.now() - t1) / 1000);
  if (!opts.keepRenders && !opts.engine.startsWith('dir:') && opts.engine !== 'golden') fs.rmSync(work, { recursive: true, force: true });

  if (opts.mutate) {
    // Every changed card should have failed: a pass is a change the check missed.
    // A changed card drawn pixel for pixel like its reference shows the changed text nowhere
    // (that layout doesn't draw the field): nothing for the check to catch, so it isn't a miss.
    const hidden = rows.filter((r) => r.status === 'pass' && r.metrics?.mismatchPixels === 0 && !r.metrics?.shift);
    const missed = rows.filter((r) => r.status === 'pass' && !hidden.includes(r));
    const broken = rows.filter((r) => r.status === 'error' || r.status === 'no-reference');
    const byKind = {};
    for (const r of rows) {
      if (hidden.includes(r)) continue;
      const k = (byKind[r.mutation.kind] ||= { total: 0, caught: 0 });
      k.total++;
      if (r.status === 'fail') k.caught++;
    }
    const shown = rows.length - hidden.length;
    const text = `mutation test: caught ${shown - missed.length - broken.length} of ${shown} changed cards (${Object.entries(byKind).map(([k, v]) => `${k} ${v.caught}/${v.total}`).join(', ')})${broken.length ? `; ${broken.length} could not be checked` : ''}${hidden.length ? `; ${hidden.length} change(s) not drawn by that card's layout: ${hidden.map((r) => r.key).join(', ')}` : ''}`;
    fs.mkdirSync(opts.report, { recursive: true });
    fs.writeFileSync(path.join(opts.report, 'mutations.json'), JSON.stringify({ text, byKind, missed: missed.map((r) => ({ key: r.key, mutation: r.mutation, metrics: r.metrics && { mismatch: r.metrics.mismatch, largestBlob: r.metrics.largestBlob, largestCore: r.metrics.largestCore, ssim: r.metrics.ssim } })), broken: broken.map((r) => ({ key: r.key, reasons: r.reasons })), notDrawn: hidden.map((r) => ({ key: r.key, mutation: r.mutation })) }, null, 1));
    fs.writeFileSync(path.join(opts.report, 'summary.md'), `### Mutation test\n\n${text}\n\n${missed.map((r) => `- missed **${r.key}**: ${JSON.stringify(r.mutation.from).slice(0, 80)} → ${JSON.stringify(r.mutation.to).slice(0, 80)} (largest patch ${r.metrics?.largestBlob} px, ${r.metrics?.largestCore} solid)`).join('\n')}\n`);
    log(text);
    for (const r of missed) log(`  missed ${r.key}: largest patch ${r.metrics?.largestBlob} px, ${r.metrics?.largestCore} solid, ${r.metrics?.mismatchPixels} pixels differ`);
    for (const r of broken) log(`  not checked ${r.key}: ${r.reasons.join('; ')}`);
    return missed.length || broken.length ? 1 : 0;
  }

  const summary = writeReport(opts.report, { rows, engine: info, ccRef, reference: { created: cap.created, playwright: cap.playwright }, renderSeconds, compareSeconds, thresholds: thresholds.default, selftest: opts.engine === 'cardconjurer' });
  log(summary.text);
  log(`report: ${path.join(opts.report, 'index.html')}`);
  return summary.ok ? 0 : 1;
}

module.exports = { runCompare };
