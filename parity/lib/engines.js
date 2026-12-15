'use strict';
/**
 * Ways to get the new engine's pictures of the fixtures. See ENGINE-INTERFACE.md.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const fixtures = require('./fixtures');

const FORMAT = 'spellforge-render-jobs';

/** Canvas size Card Conjurer exports for a card (margins included). */
function expectedSize(card) {
  return { width: Math.round((card.width || 2010) * (1 + 2 * (card.marginX || 0))), height: Math.round((card.height || 2814) * (1 + 2 * (card.marginY || 0))) };
}

function jobsFor(list, ccRef) {
  return {
    format: FORMAT,
    version: 1,
    ccRef,
    notes: 'card is a Card Conjurer card object as Spellforge saves it. Paths starting with / are Card Conjurer asset paths at ccRef (e.g. /img/frames/...). side "back" means draw card.sfDFC.other (the back face) the way the app shows it. Write each picture as PNG to <out>/<out field>.',
    jobs: list.filter((f) => f.card).map((f) => ({ key: f.key, id: f.id, name: f.name, side: f.side, autoFrame: f.autoFrame, ...expectedSize(fixtures.faceCard(f) || f.card), out: `${f.key}.png`, card: f.card })),
  };
}

function writeJobs(file, { only } = {}) {
  const { ccRef, fixtures: list } = fixtures.load({ only });
  const jobs = jobsFor(list, ccRef);
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(jobs));
  return jobs.jobs.length;
}

function sh(command, { timeoutMs, log }) {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (d) => {
      const s = d.toString();
      tail = (tail + s).slice(-4000);
      log(s.replace(/\n$/, ''));
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, tail });
    });
  });
}

/**
 * Renders the fixtures with an engine. Returns { results: { key: { file } | { error } }, info }.
 */
async function render(engine, list, { work, golden, ccRef, jobs = 3, log = console.log }) {
  if (!engine) throw new Error('no engine given (use --engine dir:<folder> | cmd:<command> | module:<file> | cardconjurer | golden)');
  const out = path.join(work, 'renders');
  const results = {};
  const collect = (dir) => {
    for (const f of list) {
      if (results[f.key]) continue;
      const file = path.join(dir, `${f.key}.png`);
      const err = path.join(dir, `${f.key}.error.txt`);
      if (fs.existsSync(file)) results[f.key] = { file };
      else if (fs.existsSync(err)) results[f.key] = { error: fs.readFileSync(err, 'utf8').trim().slice(0, 500) || 'engine reported an error' };
      else results[f.key] = { error: 'the engine produced no picture for this card' };
    }
  };
  const [kind, ...rest] = engine.split(':');
  const arg = rest.join(':');
  if (kind === 'dir') {
    collect(path.resolve(arg));
    return { results, info: { engine: `pictures in ${arg}` } };
  }
  if (kind === 'golden') {
    collect(golden);
    return { results, info: { engine: 'the reference images themselves' } };
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  if (kind === 'cardconjurer') {
    const { capture } = require('./capture');
    const m = await capture({ out, only: list.map((f) => f.key), jobs, log });
    for (const c of m.cards) if (c.error) results[c.key] = { error: `today's app failed: ${c.error}` };
    collect(out);
    return { results, info: { engine: "today's app (second, independent drawing)", capture: m } };
  }
  if (kind === 'cmd') {
    const jobsFile = path.join(work, 'jobs.json');
    fs.writeFileSync(jobsFile, JSON.stringify(jobsFor(list, ccRef)));
    let command = arg;
    if (!command.includes('{jobs}')) command += ' {jobs}';
    if (!command.includes('{out}')) command += ' {out}';
    const q = (p) => `'${p.replace(/'/g, `'\\''`)}'`;
    command = command.replaceAll('{jobs}', q(jobsFile)).replaceAll('{out}', q(out));
    log(`running engine: ${command}`);
    const t = Date.now();
    const r = await sh(command, { timeoutMs: Number(process.env.PARITY_ENGINE_TIMEOUT_MS || 60 * 60 * 1000), log: (s) => log(`  engine | ${s.split('\n').join('\n  engine | ')}`) });
    if (r.code !== 0) log(`engine exited with ${r.signal || r.code}; checking which pictures it wrote`);
    collect(out);
    return { results, info: { engine: arg, exitCode: r.code, signal: r.signal, seconds: Math.round((Date.now() - t) / 1000) } };
  }
  if (kind === 'module') {
    const mod = require(path.resolve(arg));
    const fn = mod.render || mod.default?.render || mod.default;
    if (typeof fn !== 'function') throw new Error(`${arg} has no render(job) export`);
    const png = require('./png');
    const all = jobsFor(list, ccRef).jobs;
    const t = Date.now();
    for (const job of all) {
      try {
        let r = await fn(job);
        if (r && r.data && r.width) r = png.encode(r);
        if (!r || !r.length) throw new Error('render returned nothing');
        fs.writeFileSync(path.join(out, job.out), Buffer.from(r));
      } catch (e) {
        fs.writeFileSync(path.join(out, `${job.key}.error.txt`), String(e.stack || e.message));
      }
    }
    collect(out);
    return { results, info: { engine: `module ${arg}`, seconds: Math.round((Date.now() - t) / 1000) } };
  }
  throw new Error(`unknown engine "${engine}"`);
}

module.exports = { render, writeJobs, jobsFor, expectedSize, FORMAT };
