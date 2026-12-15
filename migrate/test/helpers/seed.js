'use strict';
/*
 * Fills the pretend browser the way people actually use the live app, through the app's
 * own code (spellforgeHost and SpellforgeStudio), with real Card Conjurer cards from the
 * app's presets, art included.
 */
const path = require('node:path');
const { REPO, loadLive, sleep } = require('./env');

const presets = require(path.join(REPO, 'src', 'presets', 'presets.json')).presets;
// A real (tiny) PNG, used as uploaded art: the app keeps uploaded art inside the card.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8Dwn4GBgYGJAQoAACMDAf+3cMQAAAAASUVORK5CYII=';

function cardFrom(preset, title, extra = {}) {
  const c = JSON.parse(JSON.stringify(preset.card));
  c.text.title.text = title;
  c.artSource = PNG;
  return Object.assign(c, extra);
}

// The editor storage code friends run today (deployed at the live web address, before the
// speed update), and the speed update's (claude/speed: per-card summaries, versions kept as
// 'hist:' rows in the state store).
const HOSTS = { 'before-speed': 'migrate/test/fixtures/live-host-before-speed.js', speed: 'web/src/inject/host.js' };

/** Loads the live editor's storage host with whatever the library already holds. */
async function openEditor(layout = 'before-speed') {
  // The service worker hands the editor a snapshot of the library; do the same.
  const cards = await new Promise((res) => {
    const r = indexedDB.open('spellforge', 1);
    r.onupgradeneeded = () => {
      for (const s of ['cards', 'history', 'trash', 'state']) r.result.createObjectStore(s, s === 'history' || s === 'trash' ? { autoIncrement: true } : { keyPath: 'key' });
    };
    r.onsuccess = () => {
      const q = r.result.transaction('cards').objectStore('cards').getAll();
      q.onsuccess = () => {
        r.result.close();
        res(q.result);
      };
    };
  });
  globalThis.__sfLibrary = cards.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).map((c) => [c.key, c.json]);
  delete globalThis.spellforgeHost;
  loadLive(HOSTS[layout]);
  return globalThis.spellforgeHost;
}

/**
 * A realistic library: several cards (one saved 3 times, so it has history), a deleted card,
 * a double-faced card, an unsaved auto-save, templates, favorites, a collection, decks,
 * My frames, My fonts, Card Conjurer settings, and a card saved by plain Card Conjurer.
 */
async function seedLibrary({ cards = 6, layout = 'before-speed' } = {}) {
  const host = await openEditor(layout);
  const names = [];
  for (let i = 0; i < cards; i++) {
    const name = i === 0 ? 'Shadow Monarch' : i === 1 ? 'Igris, Blood-Red Commander' : `Test Card ${i}`;
    names.push(name);
    host.librarySet(name, JSON.stringify(cardFrom(presets[i % presets.length], name, { sfKey: name })));
  }
  await host.flush();
  // Edit the first card twice: two older versions go to history.
  for (const n of [2, 3]) {
    await sleep(2);
    host.librarySet(names[0], JSON.stringify(cardFrom(presets[0], names[0], { sfKey: names[0], infoNote: `edit ${n}` })));
  }
  // A double-faced card (the back face rides inside the front).
  const dfc = cardFrom(presets[1], 'Moonlit Twin', { sfKey: 'Moonlit Twin' });
  dfc.sfDFC = { other: cardFrom(presets[2], 'Sunlit Twin') };
  host.librarySet('Moonlit Twin', JSON.stringify(dfc));
  // A card and its deletion (goes to the trash).
  host.librarySet('Doomed Card', JSON.stringify(cardFrom(presets[3], 'Doomed Card')));
  await host.flush();
  host.libraryRemove('Doomed Card');
  await host.flush();
  await host.librarySetThumb(names[1], 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==');
  host.autosave(JSON.stringify(cardFrom(presets[4], 'Unsaved Work In Progress')));
  await host.flush();

  // Studio: templates, favorites, a collection (live studio-store.js).
  loadLive('src/ui/studio-store.js');
  const studio = globalThis.SpellforgeStudio;
  await studio.saveTemplate({ name: 'My Creature Template', card: cardFrom(presets[5], 'Template') });
  studio.setFavorite(names[0], true);
  studio.setFrameFavorite('m15-regular', true);
  if (typeof studio.putSet === 'function') {
    try {
      studio.putSet({ id: 'sl', name: 'Solo Leveling', code: 'SLV', cards: [names[0], names[1]] });
    } catch {}
  }
  localStorage.setItem('sf-sets', localStorage.getItem('sf-sets') || JSON.stringify([{ id: 'sl', name: 'Solo Leveling' }]));
  // Decks (src/ui/decks.js keeps them in localStorage 'sf-decks' in this shape).
  localStorage.setItem('sf-decks', JSON.stringify([{ id: 'd1', name: 'Shadow Army', cards: [{ key: names[0], count: 1 }, { key: names[1], count: 4 }] }]));

  // My frames and My fonts, in the records myframes.js / fonts.js write.
  await putRaw('spellforge-frames', 'styles', { id: 'sabc123', name: 'Shadow Showcase', createdAt: Date.now(), frame: PNG, pt: PNG, crown: null, thumb: PNG });
  await putRaw('spellforge-fonts', 'fonts', { id: 'cinzel', name: 'Cinzel', createdAt: Date.now(), faces: [{ weight: 400, italic: false, file: 'Cinzel.ttf', data: 'data:font/ttf;base64,AAEAAAALAIAAAwAwT1MvMg==' }] });

  // Card Conjurer's own settings, plus another app's key on the same site.
  localStorage.setItem('autoFrame', 'M15Regular-1');
  localStorage.setItem('high-res', 'true');
  localStorage.setItem('ledger-character-1', '{"name":"not ours"}');
  // A card saved by Card Conjurer without Spellforge's shim (lives only in localStorage).
  const loose = cardFrom(presets[6], 'Old Loose Card');
  localStorage.setItem('Old Loose Card', JSON.stringify(loose));
  localStorage.setItem('cardKeys', JSON.stringify(['Old Loose Card']));
  // Sync settings with a GitHub key in them (must never leave the device in a backup).
  localStorage.setItem('sf-sync', JSON.stringify({ token: 'ghp_SECRETSECRET', owner: 'someone', name: 'spellforge-sync', device: 'pc', auto: true }));
  return { names };
}

function putRaw(dbName, store, rec) {
  return new Promise((res, rej) => {
    const r = indexedDB.open(dbName, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(store, { keyPath: 'id' });
    r.onsuccess = () => {
      const t = r.result.transaction(store, 'readwrite');
      t.objectStore(store).put(rec);
      t.oncomplete = () => (r.result.close(), res());
      t.onerror = () => rej(t.error);
    };
    r.onerror = () => rej(r.error);
  });
}

module.exports = { seedLibrary, openEditor, cardFrom, presets, PNG, putRaw };
