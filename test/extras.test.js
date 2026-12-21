'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const extras = require('../src/assets/extras');
const { extraFile } = require('../src/main/protocol');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1z"/></svg>');
const answer = (status, body) => async () => new Response(body, { status });

test('every extra watermark points at a pinned upstream file', () => {
  for (const { items } of extras.WATERMARKS) {
    for (const [name, src] of items) {
      assert.ok(name && src.startsWith('/sfx/vectors/svg/optimized/watermark/'), name);
      const urls = extras.urlsFor(src.slice(1));
      assert.ok(urls.length >= 2 && urls.every((u) => /[0-9a-f]{40}/.test(u)), src);
    }
  }
});

test('unknown sources and path tricks are refused', () => {
  assert.deepStrictEqual(extras.urlsFor('sfx/nope/a.svg'), []);
  assert.deepStrictEqual(extras.urlsFor('sfx/vectors/../x.svg'), []);
  assert.deepStrictEqual(extras.urlsFor('sfx/back/other.png'), []);
  assert.ok(extras.KEYRUNE_CDN.test('https://cdn.jsdelivr.net/npm/keyrune/svg/neo.svg'));
  assert.strictEqual(extras.KEYRUNE_CDN.exec('https://cdn.jsdelivr.net/npm/keyrune/svg/neo.svg')[1], 'svg/neo.svg');
});

test('extraFile downloads once, caches to disk, then works offline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfx-'));
  let calls = 0;
  const fetchImpl = async (u) => (calls++, new Response(SVG));
  const rel = 'sfx/vectors/svg/optimized/watermark/plains.svg';
  const a = await extraFile(rel, dir, fetchImpl);
  assert.strictEqual(a.status, 200);
  assert.strictEqual(a.headers.get('content-type'), 'image/svg+xml');
  assert.ok(fs.existsSync(path.join(dir, 'vectors', 'svg', 'optimized', 'watermark', 'plains.svg')));
  const b = await extraFile(rel, dir, async () => {
    throw new Error('offline');
  });
  assert.strictEqual(b.status, 200);
  assert.strictEqual(Buffer.from(await b.arrayBuffer()).toString(), SVG.toString());
  assert.strictEqual(calls, 1);
});

test('card back falls back to the JPEG copy and skips error pages', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfx-'));
  const seen = [];
  const fetchImpl = async (u) => {
    seen.push(u);
    return u.endsWith('.png') ? new Response('<html>busy</html>', { status: 200 }) : new Response(JPG);
  };
  const res = await extraFile('sfx/back/magic.png', dir, fetchImpl);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'image/jpeg');
  assert.strictEqual(seen.length, 2);
});

test('offline with nothing downloaded answers 504, unknown files 404', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfx-'));
  const off = await extraFile('sfx/back/magic.png', dir, async () => {
    throw new Error('offline');
  });
  assert.strictEqual(off.status, 504);
  assert.strictEqual((await extraFile('sfx/vectors/x.svg', dir, answer(404, 'no'))).status, 404);
  assert.strictEqual((await extraFile('sfx/what/x.svg', dir, answer(200, SVG))).status, 404);
  const cat = await extraFile('sfx/catalog.json', dir);
  assert.ok((await cat.json()).watermarks.length > 3);
  assert.ok(PNG.length);
});
