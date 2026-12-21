/*
 * Spellforge Sync, the part without a screen: talks to a private GitHub repository that the
 * person owns and merges this device's cards, collections, decks, templates, frame styles and
 * favourites with what their other devices put there. Used by src/ui/sync.js in both apps and
 * by test/sync-core.test.js (in Node, against a pretend GitHub).
 *
 * Remote layout (one commit per sync, so GitHub keeps every earlier version too):
 *   spellforge-sync.json   manifest: { format, version, items: { "<kind>:<id>": entry } }
 *     entry = { h: content hash, at: changed (ms), by: device name,
 *               v: payload (small items) | p: file path + b: blob sha (big ones),
 *               del: deleted (ms) when it was deleted on some device }
 *   <kind>/<name>.json     payloads too big for the manifest (cards with art, frames...)
 *
 * Merging uses a three-way compare per item: this device, the repository, and what both
 * agreed on after this device's last sync ("base"). Rules:
 *   - changed on one side only: that side wins.
 *   - changed on both: the newer one keeps the name, the other is kept as a copy
 *     ("Name (Phone copy)"), on both devices. Nothing is lost.
 *   - deleted on one side, unchanged on the other: deleted on both (a card goes to the trash).
 *   - deleted on one side, edited on the other: the edit wins and the item comes back.
 *   - an item from the repository that this device's safety check refuses (a provider's
 *     accept() says no) is kept out: nothing here changes and nothing is deleted anywhere, it
 *     stays in the repository, and the next sync looks at it again.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SpellforgeSyncCore = api;
})(typeof self !== 'undefined' ? self : this, () => {
  const MANIFEST = 'spellforge-sync.json';
  const INLINE_MAX = 4096; // payloads up to this many characters live inside the manifest

  /** 64-bit-ish string hash (cyrb53, twice), as 16 hex characters. Fast on multi-MB cards. */
  function hash(str) {
    str = String(str);
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }

  /** A file name for an item: readable part + hash, so any card name is safe. */
  function pathFor(kind, id) {
    const slug = String(id).normalize('NFKD').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'item';
    return `${kind}/${slug}-${hash(id).slice(0, 10)}.json`;
  }

  /** "owner/name", "name", or a github.com URL -> { owner, name } (owner may be ''). */
  function parseRepo(text) {
    const s = String(text || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    const m = /^(?:([\w.-]+)\/)?([\w.-]+)$/.exec(s);
    return m ? { owner: m[1] || '', name: m[2] } : null;
  }

  class SyncError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  // ------------------------------------------------------------------ GitHub
  const b64utf8 = (s) => {
    if (typeof Buffer !== 'undefined') return Buffer.from(s, 'utf8').toString('base64');
    const bytes = new TextEncoder().encode(s);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };

  function github({ token, owner, name, api = 'https://api.github.com', fetch: f = fetch }) {
    const base = `${api.replace(/\/$/, '')}`;
    const repoPath = () => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    async function call(method, path, body, { raw = false, ok = [] } = {}) {
      let res;
      try {
        res = await f(base + path, {
          method,
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        throw new SyncError('offline', "Couldn't reach GitHub. Check the connection and try again.");
      }
      if (ok.includes(res.status)) return { status: res.status, data: null };
      if (res.status === 401) throw new SyncError('auth', 'GitHub did not accept the key. It may have expired or been deleted: make a new one and connect again.');
      if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') throw new SyncError('rate', 'GitHub asked Spellforge to slow down. Sync will try again later.');
      if (res.status === 403) throw new SyncError('forbidden', 'The key is not allowed to change this repository. Make the key again with Contents set to "Read and write" and the sync repository selected.');
      if (res.status === 404) throw new SyncError('notfound', 'Spellforge could not find the repository with this key. Check its name, and that the key was given access to it.');
      if (!res.ok) {
        let msg = '';
        try {
          msg = (await res.json()).message || '';
        } catch {}
        throw new SyncError(`http${res.status}`, `GitHub answered ${res.status}${msg ? `: ${msg}` : ''}`);
      }
      return { status: res.status, data: raw ? await res.text() : await res.json() };
    }
    return {
      get owner() {
        return owner;
      },
      async user() {
        return (await call('GET', '/user')).data;
      },
      async setOwnerFromToken() {
        if (!owner) owner = (await this.user()).login;
        return owner;
      },
      async repo() {
        return (await call('GET', repoPath())).data;
      },
      /** The branch's commit sha, or null while the repository has no commits yet. */
      async head(branch) {
        const r = await call('GET', `${repoPath()}/git/ref/heads/${encodeURIComponent(branch)}`, null, { ok: [409] });
        if (r.status === 409) return null;
        return r.data.object.sha;
      },
      /** First commit for a brand-new, empty repository (the Git data API needs one to exist). */
      async init(branch) {
        const text = '# Spellforge sync\n\nThis private repository holds the cards, collections, decks, templates and frame styles that Spellforge keeps in step between your devices.\nSpellforge manages these files: change cards in the app, not here. Every sync is a commit, so older versions stay in the history.\n';
        const r = await call('PUT', `${repoPath()}/contents/README.md`, { message: 'Start Spellforge sync', content: b64utf8(text), branch }, { ok: [422] });
        if (r.status === 422) {
          // Another device made the first commit at the same moment: fine.
        }
        return this.head(branch);
      },
      async treeOf(commitSha) {
        return (await call('GET', `${repoPath()}/git/commits/${commitSha}`)).data.tree.sha;
      },
      /** A file's text at a commit, or null when it isn't there. */
      async readFile(path, ref) {
        const r = await call('GET', `${repoPath()}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`, null, { raw: true, ok: [404] });
        return r.status === 404 ? null : r.data;
      },
      async readBlob(sha) {
        return (await call('GET', `${repoPath()}/git/blobs/${sha}`, null, { raw: true })).data;
      },
      async createBlob(text) {
        return (await call('POST', `${repoPath()}/git/blobs`, { content: text, encoding: 'utf-8' })).data.sha;
      },
      async createTree(baseTree, entries) {
        return (await call('POST', `${repoPath()}/git/trees`, { base_tree: baseTree, tree: entries })).data.sha;
      },
      async createCommit(message, tree, parents) {
        return (await call('POST', `${repoPath()}/git/commits`, { message, tree, parents })).data.sha;
      },
      /** Moves the branch to a new commit. False when another device pushed first. */
      async updateRef(branch, sha) {
        const r = await call('PATCH', `${repoPath()}/git/refs/heads/${encodeURIComponent(branch)}`, { sha, force: false }, { ok: [409, 422] });
        return r.status !== 409 && r.status !== 422;
      },
    };
  }

  // ------------------------------------------------------------------ plan
  /**
   * Decides what happens to every item. Pure: no network, no storage.
   *   local:  Map id -> { h, at }    (what this device has now)
   *   remote: { id: entry }          (manifest items, deleted ones included)
   *   base:   { id: h }              (agreed after this device's last sync)
   * Returns [{ id, op, ... }] with op one of:
   *   same, pull, push, removeLocal, pushDelete, conflictPull, conflictPush, forget
   */
  function plan(local, remote, base) {
    const ids = new Set([...local.keys(), ...Object.keys(remote), ...Object.keys(base)]);
    const out = [];
    for (const id of ids) {
      const L = local.get(id) || null;
      const R = remote[id] || null;
      const live = R && !R.del ? R : null;
      const B = Object.hasOwn(base, id) ? base[id] : null;
      if (L && live) {
        if (L.h === live.h) out.push({ id, op: 'same', h: L.h });
        else if (B != null && L.h === B) out.push({ id, op: 'pull', h: live.h });
        else if (B != null && live.h === B) out.push({ id, op: 'push', h: L.h });
        else if ((L.at || 0) >= (live.at || 0)) out.push({ id, op: 'conflictPush', h: L.h, other: live.h });
        else out.push({ id, op: 'conflictPull', h: live.h, other: L.h });
      } else if (L && !live) {
        if (R && R.del && B != null && L.h === B) out.push({ id, op: 'removeLocal' });
        else out.push({ id, op: 'push', h: L.h });
      } else if (!L && live) {
        if (B != null && live.h === B) out.push({ id, op: 'pushDelete' });
        else out.push({ id, op: 'pull', h: live.h });
      } else out.push({ id, op: 'forget' });
    }
    return out;
  }

  // ------------------------------------------------------------------ one sync
  const kindOf = (id) => id.slice(0, id.indexOf(':'));
  const idOf = (id) => id.slice(id.indexOf(':') + 1);

  async function pool(items, n, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(n, items.length) }, async () => {
        while (next < items.length) {
          const i = next++;
          out[i] = await fn(items[i], i);
        }
      }),
    );
    return out;
  }

  /**
   * Runs one sync. providers: { kind: { list() -> [{ id, h, at }], read(id) -> payload string,
   * write(id, payload, entry), remove(id), copy(id, payload, label) -> new id | null,
   * accept?(id, payload) -> false to keep an item from the repository out } }.
   * state: { base, head, manifest } from the last sync on this device (or {}).
   * Returns { state, summary }. Throws SyncError.
   */
  async function syncOnce({ gh, providers, state = {}, device = 'device', now = Date.now, onProgress = () => {} }) {
    const repo = await gh.repo();
    if (!repo.private) throw new SyncError('public', `"${repo.full_name}" is public, so anyone could see your cards. Sync only uses a private repository: make it private on GitHub (Settings > Danger zone > Change visibility), or pick another one.`);
    if (repo.permissions && !repo.permissions.push) throw new SyncError('forbidden', 'The key can read the repository but not change it. Make the key again with Contents set to "Read and write".');
    const branch = repo.default_branch || 'main';
    let head = await gh.head(branch);
    if (!head) head = await gh.init(branch);

    // The manifest: reuse this device's copy when nothing was pushed since the last sync.
    let manifest = null;
    if (state.head === head && state.manifest) manifest = state.manifest;
    else {
      const text = await gh.readFile(MANIFEST, head);
      manifest = text ? JSON.parse(text) : null;
    }
    if (!manifest || manifest.format !== 'spellforge-sync') manifest = { format: 'spellforge-sync', version: 1, items: {} };
    if ((manifest.version || 1) > 1) throw new SyncError('version', 'Another device synced with a newer Spellforge. Update this app, then sync again.');
    const remote = manifest.items || {};
    const base = { ...(state.base || {}) };

    onProgress('Checking this device');
    const local = new Map();
    for (const [kind, p] of Object.entries(providers)) for (const it of await p.list()) local.set(`${kind}:${it.id}`, it);

    const steps = plan(local, remote, base);
    const summary = { pulled: 0, pushed: 0, removed: 0, deleted: 0, conflicts: [], held: [], cards: { pulled: 0, pushed: 0 } };
    const pushes = []; // { id, h, at }
    const tombstones = [];
    const prov = (id) => providers[kindOf(id)];
    const remotePayload = async (e) => (e.v != null ? e.v : gh.readBlob(e.b));
    const label = (by) => `${by || 'other device'} copy`;

    // 1. Changes that land on this device.
    const pullish = steps.filter((s) => s.op === 'pull' || s.op === 'conflictPull' || s.op === 'conflictPush');
    let done = 0;
    for (const s of pullish) {
      const p = prov(s.id);
      if (!p) continue;
      onProgress(`Getting changes ${++done}/${pullish.length}`);
      const e = remote[s.id];
      const payload = await remotePayload(e);
      if (p.accept && !(await p.accept(idOf(s.id), payload))) {
        // Kept out by the safety check. Its agreed state isn't moved, so it is never read as
        // deleted here (no tombstone) and the next sync looks at it again. Where this device has
        // its own newer version (conflictPush), that one is still sent, without a copy of theirs.
        summary.held.push({ kind: kindOf(s.id), id: idOf(s.id) });
        if (s.op === 'conflictPush') pushes.push({ ...local.get(s.id), id: s.id });
        continue;
      }
      if (s.op === 'pull') {
        await p.write(idOf(s.id), payload, e);
        base[s.id] = e.h;
        summary.pulled++;
        if (kindOf(s.id) === 'card') summary.cards.pulled++;
      } else if (s.op === 'conflictPull') {
        // The other device's version is newer: keep ours as a copy, then take theirs.
        const mine = await p.read(idOf(s.id));
        const copyId = mine != null ? await p.copy(idOf(s.id), mine, label(device)) : null;
        await p.write(idOf(s.id), payload, e);
        base[s.id] = e.h;
        if (copyId != null) summary.conflicts.push({ kind: kindOf(s.id), id: idOf(s.id), copy: copyId });
        summary.pulled++;
      } else {
        // Ours is newer: keep theirs as a copy here (and it syncs out as a new item).
        const copyId = await p.copy(idOf(s.id), payload, label(e.by));
        base[s.id] = e.h; // their version is accounted for (as the copy); ours replaces it
        if (copyId != null) summary.conflicts.push({ kind: kindOf(s.id), id: idOf(s.id), copy: copyId });
        pushes.push({ ...local.get(s.id), id: s.id });
      }
    }
    for (const s of steps) {
      if (s.op === 'removeLocal' && prov(s.id)) {
        await prov(s.id).remove(idOf(s.id));
        delete base[s.id];
        summary.removed++;
      } else if (s.op === 'push') pushes.push({ ...local.get(s.id), id: s.id });
      else if (s.op === 'pushDelete') tombstones.push(s.id);
      else if (s.op === 'same') base[s.id] = s.h;
      else if (s.op === 'forget') delete base[s.id];
    }
    // Copies made above are new items on this device: send them too.
    if (summary.conflicts.length) {
      for (const c of summary.conflicts) {
        const full = `${c.kind}:${c.copy}`;
        if (pushes.some((x) => x.id === full)) continue;
        const it = (await providers[c.kind].list()).find((x) => x.id === c.copy);
        if (it) pushes.push({ ...it, id: full });
      }
    }

    // What a retry starts from if another device pushes first: changes already made here count.
    const localState = { base: { ...base }, head: state.head, manifest: state.manifest };

    // 2. Changes that go to the repository, as one commit.
    let newHead = head;
    if (pushes.length || tombstones.length) {
      const items = { ...remote };
      const tree = [];
      const t = now();
      let sent = 0;
      await pool(pushes, 4, async (x) => {
        const payload = await prov(x.id).read(idOf(x.id));
        if (payload == null) return;
        onProgress(`Sending changes ${++sent}/${pushes.length}`);
        const old = remote[x.id];
        const entry = { h: x.h, at: x.at || t, by: device };
        if (payload.length <= INLINE_MAX) {
          entry.v = payload;
          if (old && old.p) tree.push({ path: old.p, mode: '100644', type: 'blob', sha: null });
        } else {
          entry.p = (old && old.p) || pathFor(kindOf(x.id), idOf(x.id));
          entry.b = await gh.createBlob(payload);
          tree.push({ path: entry.p, mode: '100644', type: 'blob', sha: entry.b });
        }
        items[x.id] = entry;
        base[x.id] = x.h;
        summary.pushed++;
        if (kindOf(x.id) === 'card') summary.cards.pushed++;
      });
      for (const id of tombstones) {
        const old = remote[id];
        if (old && old.p) tree.push({ path: old.p, mode: '100644', type: 'blob', sha: null });
        items[id] = { h: old ? old.h : '', at: t, by: device, del: t };
        delete base[id];
        summary.deleted++;
      }
      const next = { format: 'spellforge-sync', version: 1, items };
      const mBlob = await gh.createBlob(JSON.stringify(next));
      tree.push({ path: MANIFEST, mode: '100644', type: 'blob', sha: mBlob });
      const treeSha = await gh.createTree(await gh.treeOf(head), tree);
      const parts = [];
      if (summary.cards.pushed) parts.push(`${summary.cards.pushed} card${summary.cards.pushed === 1 ? '' : 's'}`);
      if (summary.pushed - summary.cards.pushed) parts.push(`${summary.pushed - summary.cards.pushed} other`);
      if (summary.deleted) parts.push(`${summary.deleted} deleted`);
      const commit = await gh.createCommit(`Sync from ${device}: ${parts.join(', ') || 'changes'}`, treeSha, [head]);
      if (!(await gh.updateRef(branch, commit))) {
        const err = new SyncError('race', 'Another device synced at the same moment.');
        err.state = localState;
        err.summary = summary;
        throw err;
      }
      newHead = commit;
      manifest = next;
    }
    return { state: { base, head: newHead, manifest }, summary };
  }

  /** syncOnce, tried again when another device pushed at the same moment. */
  async function sync(opts) {
    let state = opts.state || {};
    let earlier = null; // what earlier, raced tries already changed on this device
    for (let i = 0; ; i++) {
      try {
        const res = await syncOnce({ ...opts, state });
        if (earlier) {
          res.summary.pulled += earlier.pulled;
          res.summary.removed += earlier.removed;
          res.summary.cards.pulled += earlier.cards.pulled;
          res.summary.conflicts.unshift(...earlier.conflicts);
          for (const x of earlier.held) if (!res.summary.held.some((y) => y.kind === x.kind && y.id === x.id)) res.summary.held.push(x);
        }
        return res;
      } catch (err) {
        if (err.code !== 'race' || i >= 3) throw err;
        state = err.state;
        const s = err.summary;
        earlier = earlier ? { pulled: earlier.pulled + s.pulled, removed: earlier.removed + s.removed, cards: { pulled: earlier.cards.pulled + s.cards.pulled }, conflicts: [...earlier.conflicts, ...s.conflicts], held: [...earlier.held, ...s.held] } : s;
        await new Promise((r) => setTimeout(r, 400 + i * 600));
      }
    }
  }

  return { hash, pathFor, parseRepo, plan, github, syncOnce, sync, SyncError, MANIFEST, INLINE_MAX };
});
