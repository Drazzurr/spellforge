// The phone app shares its site (and so its browser storage) with other apps, such as
// Character Ledger. Spellforge's storage shim must never read as its own, change or remove their keys.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fakeStorage(init) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    map: m,
  };
}

function load(realInit, libInit) {
  const real = fakeStorage(realInit);
  const lib = new Map(Object.entries(libInit));
  const host = {
    libraryKeys: () => [...lib.keys()],
    libraryGet: (k) => lib.get(k) ?? null,
    librarySet: (k, v) => lib.set(k, v),
    libraryRemove: (k) => lib.delete(k),
  };
  class Img {}
  Object.defineProperty(Img.prototype, 'src', { configurable: true, enumerable: true, get() { return ''; }, set() {} });
  const window = { spellforgeHost: host, localStorage: real };
  const ctx = vm.createContext({ window, HTMLImageElement: Img });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/inject/bridge-early.js'), 'utf8'), ctx);
  return { ls: window.localStorage, real, lib };
}

const card = (title) => JSON.stringify({ frames: [], text: { title: { text: title } } });
const ledger = JSON.stringify({ characters: [{ name: 'Vex', cls: 'Rogue', level: 3, hp: 12, maxHp: 24 }] });

test('other apps’ keys pass through untouched', () => {
  const { ls, real } = load({ 'character-ledger-v1': ledger }, { Bolt: card('Bolt') });
  assert.strictEqual(ls.getItem('character-ledger-v1'), ledger);
  assert.deepStrictEqual(JSON.parse(ls.getItem('cardKeys')), ['Bolt']);
  assert.strictEqual(real.getItem('character-ledger-v1'), ledger);
});

test('deleting a card never removes another app’s key of the same name', () => {
  const { ls, real, lib } = load({ 'character-ledger-v1': ledger }, { 'character-ledger-v1': card('odd name') });
  ls.removeItem('character-ledger-v1');
  assert.ok(!lib.has('character-ledger-v1'));
  assert.strictEqual(real.getItem('character-ledger-v1'), ledger);
});

test('a leftover card copy in plain storage is still cleaned up', () => {
  const { ls, real } = load({ Bolt: card('Bolt') }, { Bolt: card('Bolt') });
  ls.removeItem('Bolt');
  assert.strictEqual(real.getItem('Bolt'), null);
});

test('clear() only clears Spellforge library cards, never the shared site storage', () => {
  const { ls, real, lib } = load({ 'character-ledger-v1': ledger, 'sf-sets': '[]' }, { Bolt: card('Bolt') });
  ls.clear();
  assert.strictEqual(lib.size, 0);
  assert.strictEqual(real.getItem('character-ledger-v1'), ledger);
  assert.strictEqual(real.getItem('sf-sets'), '[]');
});
