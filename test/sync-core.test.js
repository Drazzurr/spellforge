'use strict';
const test = require('node:test');
const assert = require('node:assert');
const core = require('../src/ui/sync-core.js');
const { startFakeGitHub } = require('./helpers/fake-github.js');

/** A pretend device: a map of items per kind, with the provider interface sync.js gives. */
function device(name) {
  const data = { card: new Map(), set: new Map() }; // id -> { payload, at }
  const trash = [];
  let clock = 1000;
  const prov = (kind) => ({
    list: async () => [...data[kind]].map(([id, v]) => ({ id, h: core.hash(v.payload), at: v.at })),
    read: async (id) => data[kind].get(id)?.payload ?? null,
    write: async (id, payload, e) => void data[kind].set(id, { payload, at: e?.at || ++clock }),
    remove: async (id) => (trash.push(id), void data[kind].delete(id)),
    copy: async (id, payload, label) => {
      let nid = `${id} (${label})`;
      for (let i = 2; data[kind].has(nid); i++) nid = `${id} (${label} ${i})`;
      data[kind].set(nid, { payload, at: ++clock });
      return nid;
    },
  });
  const d = {
    name,
    data,
    trash,
    state: {},
    providers: { card: prov('card'), set: prov('set') },
    put(id, payload, at = Date.now(), kind = 'card') {
      data[kind].set(id, { payload, at });
    },
    get: (id, kind = 'card') => data[kind].get(id)?.payload,
    keys: (kind = 'card') => [...data[kind].keys()].sort(),
    async sync(fake, gh) {
      gh ||= core.github({ token: fake.token, owner: 'jacob', name: 'spellforge-sync', api: fake.url });
      const res = await core.sync({ gh, providers: d.providers, state: d.state, device: name });
      d.state = res.state;
      return res.summary;
    },
  };
  return d;
}

test('plan covers every case', () => {
  const L = new Map([
    ['a', { h: '1', at: 5 }], // same
    ['b', { h: '1', at: 5 }], // remote changed -> pull
    ['c', { h: '2', at: 5 }], // local changed -> push
    ['d', { h: '2', at: 9 }], // both changed, local newer
    ['e', { h: '2', at: 1 }], // both changed, remote newer
    ['f', { h: '1', at: 5 }], // remote deleted, unchanged here -> removeLocal
    ['g', { h: '3', at: 5 }], // remote deleted, edited here -> push back
    ['h', { h: '1', at: 5 }], // new here -> push
  ]);
  const R = { a: { h: '1' }, b: { h: '2' }, c: { h: '1' }, d: { h: '3', at: 5 }, e: { h: '3', at: 5 }, f: { h: '1', del: 1 }, g: { h: '1', del: 1 }, i: { h: '1' }, j: { h: '1' }, k: { h: '2' }, l: { h: '1', del: 1 } };
  const B = { a: '1', b: '1', c: '1', d: '1', e: '1', f: '1', g: '1', j: '1', k: '1', l: '1', m: '1' };
  const ops = Object.fromEntries(core.plan(L, R, B).map((s) => [s.id, s.op]));
  assert.deepStrictEqual(ops, { a: 'same', b: 'pull', c: 'push', d: 'conflictPush', e: 'conflictPull', f: 'removeLocal', g: 'push', h: 'push', i: 'pull', j: 'pushDelete', k: 'pull', l: 'forget', m: 'forget' });
});

test('hash and paths are stable and safe', () => {
  assert.strictEqual(core.hash('abc'), core.hash('abc'));
  assert.notStrictEqual(core.hash('abc'), core.hash('abd'));
  assert.match(core.pathFor('card', 'Lightning Bolt / "2"?'), /^card\/Lightning-Bolt-2-[0-9a-f]{10}\.json$/);
  assert.deepStrictEqual(core.parseRepo('https://github.com/Drazzurr/spellforge-sync.git'), { owner: 'Drazzurr', name: 'spellforge-sync' });
  assert.deepStrictEqual(core.parseRepo('spellforge-sync'), { owner: '', name: 'spellforge-sync' });
  assert.strictEqual(core.parseRepo('a b'), null);
});

test('two devices: first sync, edits both ways, deletes, big cards in files', async () => {
  const fake = await startFakeGitHub();
  try {
    const pc = device('PC');
    const phone = device('Phone');
    const art = 'x'.repeat(10000);
    pc.put('Bolt', '{"bolt":1}');
    pc.put('Dragon', `{"art":"${art}"}`);
    pc.put('s1', '{"name":"My set"}', 1, 'set');
    phone.put('Elf', '{"elf":1}');

    let s = await pc.sync(fake);
    assert.strictEqual(s.pushed, 3);
    const m = fake.manifest();
    assert.ok(m.items['card:Bolt'].v, 'small card inline');
    assert.ok(m.items['card:Dragon'].p.startsWith('card/'), 'big card in a file');
    assert.strictEqual(fake.files()[m.items['card:Dragon'].p], `{"art":"${art}"}`);

    s = await phone.sync(fake);
    assert.strictEqual(s.pulled, 3);
    assert.strictEqual(s.pushed, 1);
    assert.deepStrictEqual(phone.keys(), ['Bolt', 'Dragon', 'Elf']);
    assert.strictEqual(phone.get('Dragon'), `{"art":"${art}"}`);

    s = await pc.sync(fake);
    assert.deepStrictEqual(pc.keys(), ['Bolt', 'Dragon', 'Elf']);

    // Nothing changed: no new commit.
    const commits = fake.commitCount();
    await pc.sync(fake);
    await phone.sync(fake);
    assert.strictEqual(fake.commitCount(), commits);

    // Edit on phone, delete on PC.
    phone.put('Bolt', '{"bolt":2}');
    pc.data.card.delete('Elf');
    await phone.sync(fake);
    s = await pc.sync(fake);
    assert.strictEqual(pc.get('Bolt'), '{"bolt":2}');
    assert.strictEqual(fake.manifest().items['card:Elf'].del > 0, true);
    s = await phone.sync(fake);
    assert.deepStrictEqual(phone.keys(), ['Bolt', 'Dragon']);
    assert.deepStrictEqual(phone.trash, ['Elf'], 'deleted card goes to the trash on the other device');

    // Big card deleted: its file leaves the repo (history keeps it).
    phone.data.card.delete('Dragon');
    await phone.sync(fake);
    assert.ok(!Object.keys(fake.files()).some((p) => p.startsWith('card/')));
    await pc.sync(fake);
    assert.deepStrictEqual(pc.keys(), ['Bolt']);
  } finally {
    await fake.close();
  }
});

test('changed on both: newer wins, the other is kept as a copy on both devices', async () => {
  const fake = await startFakeGitHub();
  try {
    const pc = device('PC');
    const phone = device('Phone');
    pc.put('Bolt', '{"v":0}', 100);
    await pc.sync(fake);
    await phone.sync(fake);
    pc.put('Bolt', '{"v":"pc"}', 200);
    phone.put('Bolt', '{"v":"phone"}', 300); // newer
    await pc.sync(fake);
    const s = await phone.sync(fake); // phone is newer: keeps its own, PC's becomes a copy
    assert.strictEqual(s.conflicts.length, 1);
    assert.strictEqual(phone.get('Bolt'), '{"v":"phone"}');
    assert.strictEqual(phone.get('Bolt (PC copy)'), '{"v":"pc"}');
    await pc.sync(fake);
    assert.strictEqual(pc.get('Bolt'), '{"v":"phone"}');
    assert.strictEqual(pc.get('Bolt (PC copy)'), '{"v":"pc"}');
    assert.deepStrictEqual(pc.keys(), ['Bolt', 'Bolt (PC copy)']);

    // Other order: the older side syncs second.
    pc.put('Bolt', '{"v":"pc2"}', 500); // newer
    phone.put('Bolt', '{"v":"phone2"}', 400);
    await pc.sync(fake);
    const s2 = await phone.sync(fake);
    assert.strictEqual(s2.conflicts.length, 1);
    assert.strictEqual(phone.get('Bolt'), '{"v":"pc2"}');
    assert.strictEqual(phone.get('Bolt (Phone copy)'), '{"v":"phone2"}');
    await pc.sync(fake);
    assert.strictEqual(pc.get('Bolt (Phone copy)'), '{"v":"phone2"}');
    // Settled: another round changes nothing.
    const n = fake.commitCount();
    await pc.sync(fake);
    await phone.sync(fake);
    assert.strictEqual(fake.commitCount(), n);
  } finally {
    await fake.close();
  }
});

test('deleted on one device but edited on the other: the edit wins', async () => {
  const fake = await startFakeGitHub();
  try {
    const pc = device('PC');
    const phone = device('Phone');
    pc.put('Bolt', '{"v":0}');
    await pc.sync(fake);
    await phone.sync(fake);
    pc.data.card.delete('Bolt');
    phone.put('Bolt', '{"v":1}');
    await pc.sync(fake); // tombstone
    await phone.sync(fake); // edit beats delete: pushed back
    assert.strictEqual(phone.get('Bolt'), '{"v":1}');
    await pc.sync(fake);
    assert.strictEqual(pc.get('Bolt'), '{"v":1}');
    // And the other order: phone deletes after PC edited and synced.
    pc.put('Bolt', '{"v":2}');
    phone.data.card.delete('Bolt');
    await pc.sync(fake);
    await phone.sync(fake);
    assert.strictEqual(phone.get('Bolt'), '{"v":2}');
  } finally {
    await fake.close();
  }
});

test('a device that already has the same cards (from a zip) does not duplicate them', async () => {
  const fake = await startFakeGitHub();
  try {
    const pc = device('PC');
    const phone = device('Phone');
    pc.put('Bolt', '{"v":0}');
    phone.put('Bolt', '{"v":0}');
    await pc.sync(fake);
    const s = await phone.sync(fake);
    assert.strictEqual(s.conflicts.length, 0);
    assert.deepStrictEqual(phone.keys(), ['Bolt']);
  } finally {
    await fake.close();
  }
});

test('another device pushing at the same moment: retried, nothing lost or doubled', async () => {
  const fake = await startFakeGitHub();
  try {
    const pc = device('PC');
    const phone = device('Phone');
    pc.put('Bolt', '{"v":0}', 100);
    await pc.sync(fake);
    await phone.sync(fake);
    pc.put('Bolt', '{"v":"pc"}', 200);
    phone.put('Bolt', '{"v":"phone"}', 300);
    phone.put('New', '{"n":1}');
    await pc.sync(fake);
    const gh = core.github({ token: fake.token, owner: 'jacob', name: 'spellforge-sync', api: fake.url });
    let bumped = false;
    const racy = Object.create(gh);
    racy.createCommit = async (...a) => {
      const c = await gh.createCommit(...a);
      if (!bumped) (bumped = true), fake.bumpHead();
      return c;
    };
    const s = await phone.sync(fake, racy);
    assert.ok(bumped);
    assert.strictEqual(s.conflicts.length, 1, 'one copy, not two');
    assert.deepStrictEqual(phone.keys(), ['Bolt', 'Bolt (PC copy)', 'New']);
    await pc.sync(fake);
    assert.deepStrictEqual(pc.keys(), ['Bolt', 'Bolt (PC copy)', 'New']);
    assert.strictEqual(pc.get('Bolt'), '{"v":"phone"}');
  } finally {
    await fake.close();
  }
});

test('refuses a public repository and reports a bad key', async () => {
  const fake = await startFakeGitHub();
  try {
    const pc = device('PC');
    pc.put('Bolt', '{}');
    fake.setPrivate(false);
    await assert.rejects(pc.sync(fake), (e) => e.code === 'public');
    assert.strictEqual(fake.stats.writes, 0, 'nothing written to a public repository');
    fake.setPrivate(true);
    const bad = core.github({ token: 'nope', owner: 'jacob', name: 'spellforge-sync', api: fake.url });
    await assert.rejects(pc.sync(fake, bad), (e) => e.code === 'auth');
    const gh = core.github({ token: fake.token, owner: '', name: 'spellforge-sync', api: fake.url });
    assert.strictEqual(await gh.setOwnerFromToken(), 'jacob');
  } finally {
    await fake.close();
  }
});

test("an item this device's safety check refuses is kept out, never deleted anywhere, and looked at again", async () => {
  const fake = await startFakeGitHub();
  try {
    const pc = device('PC');
    const phone = device('Phone');
    const bad = (payload) => /<script/.test(payload);
    phone.providers.card.accept = async (id, payload) => !bad(payload);
    pc.put('Bolt', '{"bolt":1}', 10);
    pc.put('Evil', '{"x":"<script>1</script>"}', 10);
    pc.put('Both', '{"both":"pc <script>2</script>"}', 10);
    phone.put('Both', '{"both":"phone"}', 20); // the phone's own, newer: it still goes out
    await pc.sync(fake);

    let s = await phone.sync(fake);
    assert.deepStrictEqual(s.held.map((x) => x.id).sort(), ['Both', 'Evil']);
    assert.deepStrictEqual(phone.keys(), ['Bolt', 'Both'], 'Evil kept out, no copy of the refused version');
    assert.strictEqual(phone.get('Both'), '{"both":"phone"}');
    assert.ok(!fake.manifest().items['card:Evil'].del, 'not deleted in the repository');
    assert.strictEqual(fake.manifest().items["card:Both"].v, '{"both":"phone"}');

    s = await phone.sync(fake); // again: still kept out, still nothing deleted
    assert.deepStrictEqual(s.held.map((x) => x.id), ['Evil']);
    assert.strictEqual(s.deleted, 0);
    assert.strictEqual(s.removed, 0);
    assert.ok(!fake.manifest().items['card:Evil'].del);

    s = await pc.sync(fake);
    assert.deepStrictEqual(pc.keys(), ['Bolt', 'Both', 'Evil'], "the PC's cards are all still there");
    assert.strictEqual(s.removed, 0);
  } finally {
    await fake.close();
  }
});
