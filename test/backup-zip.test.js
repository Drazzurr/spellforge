'use strict';
/**
 * Settings > Backup: the zip export and the add-only import, run in a pretend browser against
 * the same page code the apps use (studio-store.js, studio-core.js, backup-zip.js and the
 * migration's backup reader).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fresh, idb } = require('./helpers/browser-env');

const FILES = ['studio-core.js', 'studio-store.js', 'sfm-codec.js', 'sfm-guard.js', 'sfm-legacy-web.js', 'sfm-zip.js', 'sfm-backup.js', 'backup-zip.js'];
const PNG = Buffer.from('89504e470d0a1a0a', 'hex'); // real picture bytes: the import's safety check refuses fakes
const card = (title, extra = {}) => JSON.stringify({ text: { title: { text: title }, rules: { text: `${title} rules` } }, frames: [{ src: '/img/frames/m15.png' }], art: `data:image/png;base64,${Buffer.concat([PNG, Buffer.from(`art of ${title}`)]).toString('base64')}`, ...extra });

function ctxFor(platform = 'web', answers = []) {
  const asked = [];
  const toasts = [];
  return {
    asked,
    toasts,
    A: { platform, autoSave: async () => null },
    h: (tag, attrs = {}) => ({ tag, textContent: attrs.text || '' }),
    overlay: () => ({ close() {} }),
    ask: async (text, options, detail) => {
      asked.push({ text, detail });
      if (answers.length) return answers.shift();
      return (options.find((o) => o.primary) || options[0]).id;
    },
    toast: (t, err) => toasts.push({ t, err }),
    refresh: async () => {},
  };
}

/** A phone with a bit of everything, written the way the app writes it. */
async function seedPhone() {
  const D = idb();
  const db = await D.app();
  await D.put(db, 'cards', { key: 'Fire Drake', json: card('Fire Drake', { sfKey: 'Fire Drake', sfSet: { id: 'set1' } }), savedAt: 2000, createdAt: 1000 }, { key: 'Ice Wall', json: card('Ice Wall', { sfKey: 'Ice Wall' }), savedAt: 3000, createdAt: 1500 });
  await D.add(db, 'history', { key: 'Fire Drake', json: card('Fire Drake v1', { sfKey: 'Fire Drake' }), savedAt: 1100 }, { key: 'Fire Drake', json: card('Fire Drake v2', { sfKey: 'Fire Drake' }), savedAt: 1200 });
  await D.add(db, 'trash', { key: 'Old Goblin', json: card('Old Goblin', { sfKey: 'Old Goblin' }), deletedAt: 1700 });
  await D.put(db, 'state', { key: 'thumb:Fire Drake', dataUrl: 'data:image/jpeg;base64,/9j/4EFBQUE=' }, { key: 'autosave', json: card('Half-made Angel'), name: 'Half-made Angel', savedAt: 3500 });
  db.close();
  const f = await D.byId('spellforge-frames', 'styles');
  await D.put(f, 'styles', { id: 's1', name: 'Gold border', layers: [{ src: 'data:image/png;base64,iVBORw0KGgpBQkM=' }] });
  f.close();
  const fo = await D.byId('spellforge-fonts', 'fonts');
  await D.put(fo, 'fonts', { id: 'beleren', name: 'Beleren', faces: [{ weight: 400, italic: false, data: 'data:font/ttf;base64,AAEAAEFBQQ==' }, { weight: 700, italic: false, data: 'data:font/ttf;base64,AAEAAEJCQg==' }], createdAt: 5 });
  fo.close();
  const t = await D.byId('spellforge-studio', 'templates');
  await D.put(t, 'templates', { id: 't1', name: 'Red creature', createdAt: 7, thumb: null, card: JSON.parse(card('Template')) });
  t.close();
  localStorage.setItem('sf-decks', JSON.stringify([{ id: 'd1', name: 'Dragons', cards: [{ key: 'Fire Drake', count: 4 }] }]));
  localStorage.setItem('sf-sets', JSON.stringify([{ id: 'set1', name: 'My Set', code: 'MYS' }]));
  localStorage.setItem('sf-favorites', JSON.stringify(['Fire Drake']));
  localStorage.setItem('sf-favorite-frames', JSON.stringify(['s1']));
  localStorage.setItem('sf-sync', JSON.stringify({ token: 'ghp_SECRET', owner: 'me', name: 'spellforge-sync' }));
  localStorage.setItem('autoFrame', 'true');
}

async function exportFromPhone() {
  const env = fresh(FILES);
  await seedPhone();
  const ctx = ctxFor('web');
  const summary = await window.SpellforgeBackupZip.exportBackup(ctx);
  assert.equal(ctx.toasts.filter((t) => t.err).length, 0, JSON.stringify(ctx.toasts));
  assert.equal(env.downloads.length, 1);
  return { summary, blob: env.downloads[0].blob, name: env.downloads[0].name, ctx };
}

test('export makes a zip that standard zip tools open, with the backup and a README inside', async () => {
  const { summary, blob, name } = await exportFromPhone();
  assert.match(name, /^Spellforge backup \d{4}-\d\d-\d\d\.zip$/);
  assert.equal(summary.cards, 2);
  assert.equal(summary.versions, 2);
  assert.equal(summary.deleted, 1);
  assert.equal(summary.frames, 1);
  assert.equal(summary.fonts, 1);
  assert.equal(summary.templates, 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfzip-'));
  const file = path.join(dir, 'b.zip');
  fs.writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
  // Python's zipfile checks every entry's check numbers.
  const out = execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print("\\n".join(z.namelist()))', file], { encoding: 'utf8' });
  assert.match(out, /^Spellforge backup \d{4}-\d\d-\d\d\.sfbackup$/m);
  assert.match(out, /^README\.txt$/m);
  // The .sfbackup inside is a plain backup file: one record per line, the end line last.
  const text = execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); n=[x for x in z.namelist() if x.endswith(".sfbackup")][0]; sys.stdout.write(z.read(n).decode())', file], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const lines = text.trim().split('\n');
  assert.equal(JSON.parse(lines[0]).format, 'spellforge-backup');
  assert.equal(JSON.parse(lines[0]).version, 2);
  assert.equal(JSON.parse(lines.at(-1)).t, 'end');
  assert.equal(JSON.parse(lines.at(-1)).lines, lines.length);
  // The Sync key never leaves the device.
  assert.ok(!text.includes('ghp_SECRET'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('export only reads: the device storage is the same afterwards', async () => {
  fresh(FILES);
  await seedPhone();
  const D = idb();
  const before = { ls: localStorage.dump(), cards: await D.all(await D.app(), 'cards'), history: await D.all(await D.app(), 'history') };
  await window.SpellforgeBackupZip.exportBackup(ctxFor('web'));
  const after = { ls: localStorage.dump(), cards: await D.all(await D.app(), 'cards'), history: await D.all(await D.app(), 'history') };
  // The export history entry (Settings > Exports) is the one thing written.
  delete after.ls['sf-exports'];
  delete before.ls['sf-exports'];
  assert.deepEqual(after, before);
});

test('import into an empty phone brings everything back', async () => {
  const { blob } = await exportFromPhone();
  fresh(FILES);
  const ctx = ctxFor('web', ['go']);
  const counts = await window.SpellforgeBackupZip.importBackup(ctx, blob);
  assert.ok(counts, JSON.stringify(ctx.asked));
  const D = idb();
  const db = await D.app();
  const cards = await D.all(db, 'cards');
  const keys = cards.map((c) => c.key).sort();
  // The editor's unsaved card comes back as a card of its own.
  assert.deepEqual(keys, ['Fire Drake', 'Half-made Angel (unsaved, from backup)', 'Ice Wall']);
  assert.equal(cards.find((c) => c.key === 'Fire Drake').json, card('Fire Drake', { sfKey: 'Fire Drake', sfSet: { id: 'set1' } }));
  assert.equal((await D.all(db, 'history')).length, 2);
  const trash = await D.all(db, 'trash');
  assert.equal(trash.length, 1);
  assert.equal(trash[0].originalDeletedAt, 1700);
  assert.equal((await D.get(db, 'state', 'thumb:Fire Drake')).dataUrl, 'data:image/jpeg;base64,/9j/4EFBQUE=');
  assert.equal((await D.all(await D.byId('spellforge-frames', 'styles'), 'styles')).length, 1);
  assert.equal((await D.all(await D.byId('spellforge-fonts', 'fonts'), 'fonts'))[0].faces.length, 2);
  assert.equal((await D.all(await D.byId('spellforge-studio', 'templates'), 'templates'))[0].name, 'Red creature');
  assert.deepEqual(JSON.parse(localStorage.getItem('sf-decks')), [{ id: 'd1', name: 'Dragons', cards: [{ key: 'Fire Drake', count: 4 }] }]);
  assert.deepEqual(JSON.parse(localStorage.getItem('sf-sets')).map((s) => s.id), ['set1']);
  assert.deepEqual(JSON.parse(localStorage.getItem('sf-favorites')), ['Fire Drake']);
  assert.equal(localStorage.getItem('autoFrame'), 'true');
  assert.equal(localStorage.getItem('sf-sync'), null); // Sync settings are this device's own
  assert.match(ctx.asked.at(-1).detail, /^Added 3 cards, 2 earlier versions, 1 recently deleted, 1 template, 1 frame style, 1 font, 1 collection, 1 deck, 1 favorite/);
});

test('import never changes or removes what is already here, and keeps both when names clash', async () => {
  const { blob } = await exportFromPhone();
  fresh(FILES);
  const D = idb();
  const db = await D.app();
  // Here: the same Ice Wall, a different "Fire Drake", a font with only some styles, a different deck d1.
  const mine = card('Fire Drake', { sfKey: 'Fire Drake', mine: true });
  await D.put(db, 'cards', { key: 'Fire Drake', json: mine, savedAt: 9000, createdAt: 9000 }, { key: 'Ice Wall', json: card('Ice Wall', { sfKey: 'Ice Wall' }), savedAt: 3000, createdAt: 1500 });
  const fo = await D.byId('spellforge-fonts', 'fonts');
  await D.put(fo, 'fonts', { id: 'beleren', name: 'Beleren', faces: [{ weight: 400, italic: false, data: 'data:font/ttf;base64,MINE' }], createdAt: 5 });
  const fr = await D.byId('spellforge-frames', 'styles');
  await D.put(fr, 'styles', { id: 's1', name: 'Gold border', layers: [{ src: 'data:image/png;base64,TUlORQ==' }] });
  localStorage.setItem('sf-decks', JSON.stringify([{ id: 'd1', name: 'Dragons', cards: [{ key: 'Fire Drake', count: 2 }] }]));
  localStorage.setItem('autoFrame', 'false');
  localStorage.setItem('sf-favorites', JSON.stringify(['Ice Wall']));
  const ctx = ctxFor('web', ['go']);
  await window.SpellforgeBackupZip.importBackup(ctx, blob);

  const cards = await D.all(db, 'cards');
  assert.equal(cards.find((c) => c.key === 'Fire Drake').json, mine, 'my Fire Drake is untouched');
  const theirs = cards.find((c) => c.key === 'Fire Drake (2)');
  assert.ok(theirs, 'the backup copy is added as Fire Drake (2)');
  assert.equal(JSON.parse(theirs.json).sfKey, 'Fire Drake (2)');
  assert.equal(cards.filter((c) => c.key.startsWith('Ice Wall')).length, 1, 'the same Ice Wall is not added twice');
  // Versions of the backup's Fire Drake belong to Fire Drake (2), not to mine.
  const hist = await D.all(db, 'history');
  assert.deepEqual(hist.map((h) => h.key), ['Fire Drake (2)', 'Fire Drake (2)']);
  // The font keeps my Regular and gains the backup's Bold.
  const font = (await D.all(fo, 'fonts'))[0];
  assert.deepEqual(font.faces.map((f) => [f.weight, f.data]), [[400, 'data:font/ttf;base64,MINE'], [700, 'data:font/ttf;base64,AAEAAEJCQg==']]);
  // A different frame style with the same id is added beside mine.
  const frames = await D.all(fr, 'styles');
  assert.equal(frames.length, 2);
  assert.ok(frames.some((f) => f.id === 's1' && f.layers[0].src.endsWith('TUlORQ==')));
  assert.ok(frames.some((f) => f.name === 'Gold border (from backup)'));
  // My deck stays; the backup's deck comes in as a copy pointing at the backup's card.
  const decks = JSON.parse(localStorage.getItem('sf-decks'));
  assert.deepEqual(decks[0], { id: 'd1', name: 'Dragons', cards: [{ key: 'Fire Drake', count: 2 }] });
  assert.equal(decks[1].name, 'Dragons (from backup)');
  assert.deepEqual(decks[1].cards, [{ key: 'Fire Drake (2)', count: 4 }]);
  assert.equal(localStorage.getItem('autoFrame'), 'false', 'my setting stays');
  assert.deepEqual(JSON.parse(localStorage.getItem('sf-favorites')).sort(), ['Fire Drake (2)', 'Ice Wall']);
  assert.match(ctx.asked.at(-1).detail, /1 with a new name because the name was taken/);
  assert.match(ctx.asked.at(-1).detail, /Nothing that was already here was changed or removed\.$/);
});

test('importing the same backup twice adds nothing the second time', async () => {
  const { blob } = await exportFromPhone();
  fresh(FILES);
  await window.SpellforgeBackupZip.importBackup(ctxFor('web', ['go']), blob);
  const D = idb();
  const snap = async () => ({
    cards: (await D.all(await D.app(), 'cards')).length,
    history: (await D.all(await D.app(), 'history')).length,
    trash: (await D.all(await D.app(), 'trash')).length,
    frames: (await D.all(await D.byId('spellforge-frames', 'styles'), 'styles')).length,
    templates: (await D.all(await D.byId('spellforge-studio', 'templates'), 'templates')).length,
    decks: JSON.parse(localStorage.getItem('sf-decks')).length,
  });
  const first = await snap();
  const ctx = ctxFor('web', ['go']);
  await window.SpellforgeBackupZip.importBackup(ctx, blob);
  assert.deepEqual(await snap(), first);
  assert.match(ctx.asked.at(-1).detail, /^Everything in this backup was already here/);
});

test('versions are only added while the card has room, so the app never prunes versions that were here', async () => {
  const env = fresh(FILES);
  const D = idb();
  let db = await D.app();
  await D.put(db, 'cards', { key: 'Bolt', json: card('Bolt', { sfKey: 'Bolt' }), savedAt: 100, createdAt: 1 });
  for (let i = 0; i < 20; i++) await D.add(db, 'history', { key: 'Bolt', json: card(`Bolt v${i}`, { sfKey: 'Bolt' }), savedAt: 10 + i });
  await window.SpellforgeBackupZip.exportBackup(ctxFor('web'));
  const blob = env.downloads[0].blob;
  // Another phone has the same Bolt with 18 versions of its own.
  fresh(FILES);
  db = await D.app();
  await D.put(db, 'cards', { key: 'Bolt', json: card('Bolt', { sfKey: 'Bolt' }), savedAt: 100, createdAt: 1 });
  for (let i = 0; i < 18; i++) await D.add(db, 'history', { key: 'Bolt', json: card(`Mine ${i}`, { sfKey: 'Bolt' }), savedAt: 500 + i });
  const ctx = ctxFor('web', ['go']);
  await window.SpellforgeBackupZip.importBackup(ctx, blob);
  const hist = await D.all(db, 'history');
  assert.equal(hist.length, 20, 'fills up to the 20 the phone keeps, no more');
  assert.equal(hist.filter((h) => JSON.parse(h.json).text.title.text.startsWith('Mine')).length, 18, 'all 18 of mine are still there');
  // The two added are the newest of the backup's.
  assert.deepEqual(hist.slice(18).map((h) => h.savedAt).sort(), [28, 29]);
  assert.match(ctx.asked.at(-1).detail, /18 older versions were left out/);
});

test('a backup that was cut short is refused before anything is added', async () => {
  const { blob } = await exportFromPhone();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  fresh(FILES);
  const ctx = ctxFor('web', ['go']);
  const out = await window.SpellforgeBackupZip.importBackup(ctx, new Blob([bytes.slice(0, Math.floor(bytes.length / 2))]));
  assert.equal(out, null);
  const D = idb();
  assert.equal((await D.all(await D.app(), 'cards')).length, 0);
  assert.ok(ctx.asked.some((a) => /backup|zip/i.test(a.text + a.detail)), JSON.stringify(ctx.asked));
});

test('the bare .sfbackup file inside the zip imports the same way', async () => {
  const { blob } = await exportFromPhone();
  const Z = window.SpellforgeMigrate.zip;
  const entry = await Z.findBackup(blob);
  const text = await (await Z.readEntry(blob, entry)).text();
  fresh(FILES);
  await window.SpellforgeBackupZip.importBackup(ctxFor('web', ['go']), new Blob([text]));
  const D = idb();
  assert.equal((await D.all(await D.app(), 'cards')).length, 3);
});

test('import leaves out anything that fails the safety check and says how much', async () => {
  const E = fresh(FILES);
  await seedPhone();
  const D = idb();
  const db = await D.app();
  // A card with code in its text, one whose "picture" isn't a picture, and a bad setting.
  await D.put(db, 'cards', { key: 'Sneaky', json: card('Sneaky <img src=x onerror=alert(1)>', { sfKey: 'Sneaky' }), savedAt: 4000, createdAt: 4000 });
  await D.put(db, 'cards', { key: 'Fake art', json: JSON.stringify({ text: { title: { text: 'Fake art' } }, art: `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}` }), savedAt: 4100, createdAt: 4100 });
  localStorage.setItem('lockSetSymbolURL', 'javascript:alert(1)');
  // Ordinary rules text with a "<" sign is a card like any other.
  await D.put(db, 'cards', { key: 'Comparer', json: card('Comparer', { sfKey: 'Comparer', text: { title: { text: 'Comparer' }, rules: { text: 'If its power < base power, draw a card.' } } }), savedAt: 4200, createdAt: 4200 });
  const ctx0 = ctxFor('web');
  await window.SpellforgeBackupZip.exportBackup(ctx0);
  const blob = E.downloads.at(-1).blob;
  fresh(FILES);
  const ctx = ctxFor('web', ['go']);
  const counts = await window.SpellforgeBackupZip.importBackup(ctx, blob);
  assert.ok(counts, JSON.stringify(ctx.asked));
  const keys = (await idb().all(await idb().app(), 'cards')).map((c) => c.key).sort();
  assert.deepEqual(keys, ['Comparer', 'Fire Drake', 'Half-made Angel (unsaved, from backup)', 'Ice Wall']);
  assert.equal(localStorage.getItem('lockSetSymbolURL'), null);
  assert.equal(counts.held, 3);
  assert.match(ctx.asked.at(-1).detail, /3 items in the backup were left out because they didn't pass the safety check/);
});
