'use strict';
// End-to-end test of compare: fake references for three cards, engines that match and that don't.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const png = require('../lib/png');
const { runCompare } = require('../lib/run');
const { jobsFor } = require('../lib/engines');
const fixtures = require('../lib/fixtures');

const KEYS = ['creature', 'planeswalker', 'transform-front--back'];
const W = 201, H = 281; // a tenth of full size keeps the test fast

function picture(key, broken) {
  const data = new Uint8Array(W * H * 4);
  const seed = [...key].reduce((s, c) => s + c.charCodeAt(0), 0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    data[i] = (x * 3 + seed) & 255; data[i + 1] = (y * 2) & 255; data[i + 2] = seed & 255; data[i + 3] = 255;
    if (broken && y > 10 && y < 30 && x > 20 && x < 150) data[i] = data[i + 1] = data[i + 2] = 0;
  }
  return png.encode({ width: W, height: H, data });
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-test-'));
  const golden = path.join(dir, 'golden');
  fs.mkdirSync(golden);
  for (const k of KEYS) fs.writeFileSync(path.join(golden, `${k}.png`), picture(k));
  fs.writeFileSync(path.join(golden, 'capture.json'), JSON.stringify({ created: 'test', cards: KEYS.map((key) => ({ key, sha256: 'x', dhash: 'y', stable: true })) }));
  return { dir, golden };
}

test('golden engine matches itself and writes every report file', async () => {
  const { dir, golden } = setup();
  const report = path.join(dir, 'report');
  const code = await runCompare({ engine: 'golden', golden, report, only: KEYS.join(','), log: () => {} });
  assert.equal(code, 0);
  const r = JSON.parse(fs.readFileSync(path.join(report, 'report.json'), 'utf8'));
  assert.equal(r.counts.pass, 3);
  for (const f of ['index.html', 'summary.md', 'junit.xml']) assert.ok(fs.existsSync(path.join(report, f)), f);
});

test('a module engine that breaks one card fails that card only, with pictures', async () => {
  const { dir, golden } = setup();
  const mod = path.join(dir, 'engine.js');
  fs.writeFileSync(mod, `const fs=require('fs');const path=require('path');
module.exports.render = async (job) => {
  if (!job.card || !job.out) throw new Error('bad job');
  if (job.key === 'planeswalker') throw new Error('planeswalkers not done yet');
  const b = fs.readFileSync(path.join(${JSON.stringify(golden)}, job.key + '.png'));
  return job.key === 'creature' ? require(${JSON.stringify(path.join(__dirname, 'helpers', 'broken.js'))})(b) : b;
};`);
  const report = path.join(dir, 'report');
  const code = await runCompare({ engine: `module:${mod}`, golden, report, only: KEYS.join(','), pictures: true, log: () => {} });
  assert.equal(code, 1);
  const r = JSON.parse(fs.readFileSync(path.join(report, 'report.json'), 'utf8'));
  const by = Object.fromEntries(r.cards.map((c) => [c.key, c]));
  assert.equal(by.creature.status, 'fail');
  assert.ok(by.creature.reasons.length);
  assert.ok(fs.existsSync(path.join(report, by.creature.pics.diff)));
  assert.equal(by.planeswalker.status, 'error');
  assert.match(by.planeswalker.reasons[0], /planeswalkers not done/);
  assert.equal(by['transform-front--back'].status, 'pass');
  assert.match(fs.readFileSync(path.join(report, 'junit.xml'), 'utf8'), /<failure/);
});

test('a command engine gets a jobs file and an output folder', async () => {
  const { dir, golden } = setup();
  const script = path.join(dir, 'engine.sh');
  fs.writeFileSync(script, `#!/bin/sh\nset -e\nnode -e "const j=require(process.argv[1]);if(j.format!=='spellforge-render-jobs')process.exit(3);for(const x of j.jobs)require('fs').copyFileSync(process.argv[3]+'/'+x.key+'.png',process.argv[2]+'/'+x.out)" "$1" "$2" ${JSON.stringify(golden)}\n`);
  fs.chmodSync(script, 0o755);
  const code = await runCompare({ engine: `cmd:${script} {jobs} {out}`, golden, report: path.join(dir, 'r'), only: KEYS.join(','), log: () => {} });
  assert.equal(code, 0);
});

test('jobs carry the card, the side and the expected size', () => {
  const { fixtures: list, ccRef } = fixtures.load({ only: 'transform-front--back,creature' });
  const j = jobsFor(list, ccRef);
  assert.equal(j.format, 'spellforge-render-jobs');
  const back = j.jobs.find((x) => x.key === 'transform-front--back');
  assert.equal(back.side, 'back');
  assert.ok(back.card.sfDFC.other);
  assert.equal(back.width, 2010);
  assert.equal(back.height, 2814);
  assert.equal(back.out, 'transform-front--back.png');
});

test('regions are inside the card and include the text fields', () => {
  const { fixtures: list } = fixtures.load();
  for (const f of list.filter((x) => x.card)) {
    const regs = fixtures.regionsFor(fixtures.faceCard(f));
    for (const r of regs) {
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= 1.0000001 && r.y + r.height <= 1.0000001, `${f.key} ${r.name}`);
    }
    assert.ok(regs.some((r) => r.kind === 'text'), `${f.key} has no text regions`);
  }
});

test('every sample definition is well formed and keys are unique', () => {
  const samples = require('../fixtures/samples');
  const ids = new Set();
  for (const s of samples) {
    assert.ok(/^[a-z0-9-]+$/.test(s.id), s.id);
    assert.ok(!ids.has(s.id), `duplicate ${s.id}`);
    ids.add(s.id);
    assert.ok(s.build && (s.build.spec || s.build.preset || s.build.pack), s.id);
    assert.ok(s.covers?.length, s.id);
    if (s.art) assert.ok(fs.existsSync(path.join(__dirname, '..', 'fixtures', 'assets', 'art', s.art.file)), s.art.file);
  }
  const presetIds = new Set(JSON.parse(fs.readFileSync(fixtures.PRESETS_FILE, 'utf8')).presets.map((p) => p.id));
  for (const s of samples) if (s.build.preset) assert.ok(presetIds.has(s.build.preset), s.build.preset);
  assert.equal(fixtures.load().fixtures.length, presetIds.size + 7 + samples.length);
});

test('with pictures off (CI in a public repository) the report has no images at all', async () => {
  const { dir, golden } = setup();
  const report = path.join(dir, 'report');
  await runCompare({ engine: 'golden', golden, report, only: KEYS.join(','), pictures: false, log: () => {} });
  const files = fs.readdirSync(report, { recursive: true }).map(String);
  assert.deepEqual(files.filter((f) => f.endsWith('.png')), []);
});
