'use strict';
/** Writes the parity report: index.html (to look at), summary.md, report.json, junit.xml. */
const fs = require('node:fs');
const path = require('node:path');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (v) => (v == null ? '' : `${(v * 100).toFixed(v < 0.001 ? 3 : 2)}%`);
const ORDER = { error: 0, 'no-reference': 1, fail: 2, pass: 3 };
const LABEL = { pass: 'Pass', fail: 'Differs', error: 'Engine error', 'no-reference': 'No reference' };

function sortRows(rows) {
  return [...rows].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (b.metrics?.mismatch ?? 0) - (a.metrics?.mismatch ?? 0) || a.key.localeCompare(b.key));
}

function coverage(rows) {
  const tags = {};
  for (const r of rows) for (const t of r.covers || []) {
    const g = (tags[t] ||= { tag: t, total: 0, pass: 0, keys: [] });
    g.total++;
    if (r.status === 'pass') g.pass++;
    else g.keys.push(r.key);
  }
  return Object.values(tags).sort((a, b) => a.pass / a.total - b.pass / b.total || a.tag.localeCompare(b.tag));
}

function topRegions(r, n = 3) {
  return (r.metrics?.regions || []).filter((g) => g.mismatchPixels > 0).sort((a, b) => b.mismatchPixels - a.mismatchPixels).slice(0, n);
}

/** "largest patch 354 px (51 solid)", or '' when nothing really differs or the result predates patches. */
function patchText(m) {
  if (!m || !(m.largestBlob > 0)) return '';
  return `largest patch ${m.largestBlob.toLocaleString('en')} px${m.largestCore ? ` (${m.largestCore.toLocaleString('en')} solid)` : ''}`;
}

function writeReport(dir, ctx) {
  const rows = sortRows(ctx.rows);
  const count = (s) => rows.filter((r) => r.status === s).length;
  const counts = { total: rows.length, pass: count('pass'), fail: count('fail'), error: count('error'), noReference: count('no-reference') };
  const ok = counts.pass === counts.total && counts.total > 0;
  const cov = coverage(rows);
  const title = ctx.selftest ? "Self-test: today's app against itself" : 'New engine against today\'s app';

  // ---------------------------------------------------------------- report.json (machine-readable)
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ format: 'spellforge-parity-report', version: 1, ok, counts, engine: ctx.engine, ccRef: ctx.ccRef, reference: ctx.reference, thresholds: ctx.thresholds, renderSeconds: ctx.renderSeconds, compareSeconds: ctx.compareSeconds, coverage: cov, cards: rows }, null, 1));

  // ---------------------------------------------------------------- summary.md (PR comments, run page)
  const md = [];
  md.push(`## Card parity: ${ok ? 'every card matches' : `${counts.pass} of ${counts.total} cards match`}`);
  md.push('');
  md.push(`${title}. Engine: ${ctx.engine?.engine || 'unknown'}. ${counts.fail} differ, ${counts.error} failed to render, ${counts.noReference} have no reference. Rendering took ${ctx.renderSeconds}s, comparing ${ctx.compareSeconds}s.`);
  const bad = rows.filter((r) => r.status !== 'pass');
  if (bad.length) {
    md.push('');
    md.push('| Card | Result | Differs | Similarity | Where |');
    md.push('| --- | --- | --- | --- | --- |');
    for (const r of bad.slice(0, 40)) {
      const where = r.status === 'fail' ? [...topRegions(r).map((g) => `${g.name} ${pct(g.mismatch)}`), patchText(r.metrics)].filter(Boolean).join(', ') : (r.reasons || []).join('; ');
      md.push(`| ${r.key} | ${LABEL[r.status]} | ${pct(r.metrics?.mismatch)} | ${r.metrics ? r.metrics.ssim.toFixed(4) : ''} | ${where.replace(/\|/g, '/')} |`);
    }
    if (bad.length > 40) md.push(`\n…and ${bad.length - 40} more in report.json / index.html.`);
  }
  const weak = cov.filter((c) => c.pass < c.total);
  if (weak.length) {
    md.push('');
    md.push(`Features with differences: ${weak.slice(0, 30).map((c) => `${c.tag} (${c.pass}/${c.total})`).join(', ')}`);
  }
  fs.writeFileSync(path.join(dir, 'summary.md'), md.join('\n') + '\n');

  // ---------------------------------------------------------------- junit.xml (CI test views)
  const junit = [`<?xml version="1.0" encoding="UTF-8"?>`, `<testsuite name="card-parity" tests="${counts.total}" failures="${counts.fail}" errors="${counts.error + counts.noReference}">`];
  for (const r of rows) {
    junit.push(`  <testcase classname="${esc(r.category)}" name="${esc(r.key)}">`);
    if (r.status === 'fail') junit.push(`    <failure message="${esc((r.reasons || []).join('; '))}"/>`);
    else if (r.status !== 'pass') junit.push(`    <error message="${esc((r.reasons || []).join('; '))}"/>`);
    junit.push('  </testcase>');
  }
  junit.push('</testsuite>');
  fs.writeFileSync(path.join(dir, 'junit.xml'), junit.join('\n') + '\n');

  // ---------------------------------------------------------------- index.html (to look at)
  const card = (r) => {
    const m = r.metrics;
    const regs = topRegions(r, 6);
    const pics = r.pics?.diff
      ? `<div class="pics"><figure><img loading="lazy" src="${esc(r.pics.ref)}"><figcaption>Today's app</figcaption></figure><figure><img loading="lazy" src="${esc(r.pics.cand)}"><figcaption>New engine</figcaption></figure><figure><img loading="lazy" src="${esc(r.pics.diff)}"><figcaption>Differences: <b class="red">red</b> = different, <b class="amber">amber</b> = 1px edge shift</figcaption></figure></div>`
      : '';
    return `<section class="card ${r.status}" id="${esc(r.key)}">
<header><span class="badge ${r.status}">${LABEL[r.status]}</span> <b>${esc(r.name)}</b> <code>${esc(r.key)}</code> <span class="muted">${esc(r.category)}</span></header>
${m ? `<div class="metrics"><span>Differs <b>${pct(m.mismatch)}</b></span><span>Edge shifts ${pct(m.shift)}</span><span>Similarity ${m.ssim.toFixed(4)}</span><span>PSNR ${Number.isFinite(m.psnr) ? m.psnr.toFixed(1) + ' dB' : '∞'}</span>${patchText(m) ? `<span>${esc(patchText(m).replace(/^l/, 'L'))}</span>` : ''}${m.sizeMatch ? '' : `<span class="red">Size ${m.candidateWidth}×${m.candidateHeight} (expected ${m.width}×${m.height})</span>`}</div>` : ''}
${(r.reasons || []).length ? `<ul class="reasons">${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
${r.referenceNote ? `<p class="note">Reference: ${esc(r.referenceNote)}</p>` : ''}
${regs.length ? `<table class="regions"><tr><th>Area</th><th>Differs</th><th>Pixels</th><th>Largest patch</th></tr>${regs.map((g) => `<tr><td>${esc(g.name)}</td><td>${pct(g.mismatch)}</td><td>${g.mismatchPixels.toLocaleString('en')}</td><td>${g.largestBlob != null ? g.largestBlob.toLocaleString('en') : ''}</td></tr>`).join('')}</table>` : ''}
${pics}
<p class="muted small">Tests: ${esc((r.covers || []).join(', '))}</p>
</section>`;
  };
  const passing = rows.filter((r) => r.status === 'pass');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Card parity report</title>
<style>
:root{--bg:#f6f5f2;--fg:#1d1d1f;--muted:#6b6b70;--line:#dddad3;--pass:#1f7a3a;--fail:#b3261e;--warn:#9a6700;--panel:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#141416;--fg:#ececef;--muted:#9a9aa2;--line:#2c2c31;--panel:#1c1c20;--pass:#5bc47c;--fail:#ff7b72;--warn:#e3b341}}
body{margin:0;font:15px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:1320px;margin:0 auto;padding:24px}
h1{font-size:24px;margin:0 0 4px}.muted{color:var(--muted)}.small{font-size:12px}
.totals{display:flex;gap:12px;flex-wrap:wrap;margin:16px 0}.totals div{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:10px 16px}.totals b{font-size:22px;display:block}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:12px 0}
.card header{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
.badge{font-size:12px;font-weight:600;border-radius:999px;padding:2px 10px;color:#fff}.badge.pass{background:var(--pass)}.badge.fail{background:var(--fail)}.badge.error,.badge.no-reference{background:var(--warn)}
.metrics{display:flex;gap:16px;flex-wrap:wrap;margin:8px 0;font-size:14px}
.reasons{margin:6px 0;padding-left:20px;color:var(--fail)}.note{color:var(--warn);margin:6px 0}
.regions{border-collapse:collapse;font-size:13px;margin:8px 0}.regions td,.regions th{border-bottom:1px solid var(--line);padding:3px 12px 3px 0;text-align:left}
.pics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:10px}.pics img{width:100%;border-radius:8px;border:1px solid var(--line);background:#fff}
figure{margin:0}figcaption{font-size:12px;color:var(--muted);margin-top:4px}.red{color:#e0142a}.amber{color:#e8a01e}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px}.grid a{color:inherit;text-decoration:none;font-size:11px;word-break:break-all}.grid img{width:100%;border-radius:6px;border:1px solid var(--line)}
table.cov{border-collapse:collapse;font-size:13px}table.cov td,table.cov th{padding:3px 14px 3px 0;border-bottom:1px solid var(--line);text-align:left}
details{margin:16px 0}summary{cursor:pointer;font-weight:600}
</style></head><body><main>
<h1>Card parity report</h1>
<p class="muted">${esc(title)}. Engine: ${esc(ctx.engine?.engine || 'unknown')}. Card Conjurer ${esc(String(ctx.ccRef || '').slice(0, 7))}, references drawn ${esc(ctx.reference?.created || '')}.</p>
<div class="totals"><div><b>${counts.pass}/${counts.total}</b>match</div><div><b style="color:var(--fail)">${counts.fail}</b>differ</div><div><b style="color:var(--warn)">${counts.error}</b>failed to render</div><div><b style="color:var(--warn)">${counts.noReference}</b>no reference</div><div><b>${ctx.renderSeconds}s</b>rendering</div><div><b>${ctx.compareSeconds}s</b>comparing</div></div>
<p class="small muted">A card passes when at most ${pct(ctx.thresholds.maxMismatch)} of its pixels differ, no named area (title, rules text, art…) differs by more than ${pct(ctx.thresholds.maxRegionMismatch)}, similarity is at least ${ctx.thresholds.minSsim}, no connected patch of differing pixels is bigger than ${esc(ctx.thresholds.maxBlobPixels ?? '–')} pixels or has more than ${esc(ctx.thresholds.maxBlobCore ?? '–')} solid pixels (all four neighbours differ too, as in a wrong letter), and it is the same size. Pixels that only moved by one pixel at an edge are counted separately (limit ${pct(ctx.thresholds.maxShift)}).</p>
${rows.filter((r) => r.status !== 'pass').map(card).join('\n')}
<details${counts.pass === counts.total ? ' open' : ''}><summary>${counts.pass} matching cards</summary><div class="grid">${passing.map((r) => `<a href="#${esc(r.key)}" title="${esc(r.name)}">${r.pics?.small ? `<img loading="lazy" src="${esc(r.pics.small)}">` : ''}${esc(r.key)}<br>${pct(r.metrics?.mismatch)} · ${r.metrics?.ssim.toFixed(4)}</a>`).join('')}</div></details>
<details><summary>Coverage by feature</summary><table class="cov"><tr><th>Feature</th><th>Match</th><th>Cards that differ</th></tr>${cov.map((c) => `<tr><td>${esc(c.tag)}</td><td>${c.pass}/${c.total}</td><td class="small">${esc(c.keys.join(', '))}</td></tr>`).join('')}</table></details>
<details><summary>Details of matching cards</summary>${passing.map(card).join('\n')}</details>
</main></body></html>`;
  fs.writeFileSync(path.join(dir, 'index.html'), html);

  const text = [`card parity: ${counts.pass}/${counts.total} match, ${counts.fail} differ, ${counts.error} engine errors, ${counts.noReference} without reference`, ...bad.slice(0, 25).map((r) => `  ${LABEL[r.status].padEnd(12)} ${r.key}: ${(r.reasons || []).join('; ')}`)].join('\n');
  return { ok, counts, text };
}

module.exports = { writeReport };
