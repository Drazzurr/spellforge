'use strict';
/**
 * A pretend GitHub for the sync tests: just the REST calls Spellforge Sync makes, with a real
 * (in-memory) commit history, fast-forward-only branch updates and CORS like the real API.
 *   const gh = await startFakeGitHub({ private: true }); gh.url; gh.files(); await gh.close();
 */
const http = require('node:http');
const crypto = require('node:crypto');

function startFakeGitHub({ owner = 'jacob', name = 'spellforge-sync', private: priv = true, token = 'good-token', empty = true } = {}) {
  const blobs = new Map(); // sha -> string
  const trees = new Map(); // sha -> Map(path -> blobSha)
  const commits = new Map(); // sha -> { tree, parents, message }
  let head = null;
  const stats = { calls: 0, writes: 0 };
  const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
  const putBlob = (text) => {
    const s = sha(`blob:${text}`);
    blobs.set(s, text);
    return s;
  };
  const putTree = (map) => {
    const s = sha(`tree:${JSON.stringify([...map].sort())}`);
    trees.set(s, new Map(map));
    return s;
  };
  const putCommit = (tree, parents, message) => {
    const s = sha(`commit:${tree}:${parents.join(',')}:${message}:${Math.random()}`);
    commits.set(s, { tree, parents, message });
    return s;
  };
  if (!empty) {
    const t = putTree(new Map([['README.md', putBlob('hi')]]));
    head = putCommit(t, [], 'init');
  }
  const filesAt = (c) => (c ? trees.get(commits.get(c).tree) : new Map());

  const server = http.createServer((req, res) => {
    stats.calls++;
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, X-GitHub-Api-Version', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE' };
    const send = (status, data, raw = false) => {
      res.writeHead(status, { ...cors, 'Content-Type': raw ? 'text/plain; charset=utf-8' : 'application/json' });
      res.end(raw ? data : JSON.stringify(data));
    };
    if (req.method === 'OPTIONS') return send(204, '', true);
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { message: 'Bad credentials' });
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const p = decodeURIComponent(url.pathname);
      const raw = /raw/.test(req.headers.accept || '');
      const json = body ? JSON.parse(body) : null;
      const rp = `/repos/${owner}/${name}`;
      if (req.method !== 'GET') stats.writes++;
      if (p === '/user') return send(200, { login: owner });
      if (p === rp) return send(200, { full_name: `${owner}/${name}`, private: priv, default_branch: 'main', permissions: { push: true } });
      if (!p.startsWith(rp)) return send(404, { message: 'Not Found' });
      const r = p.slice(rp.length);
      if (r === '/git/ref/heads/main' && req.method === 'GET') return head ? send(200, { object: { sha: head } }) : send(409, { message: 'Git Repository is empty.' });
      if (r.startsWith('/contents/') && req.method === 'PUT') {
        if (head) return send(422, { message: 'exists' });
        const t = putTree(new Map([[r.slice(10), putBlob(Buffer.from(json.content, 'base64').toString('utf8'))]]));
        head = putCommit(t, [], json.message);
        return send(201, { commit: { sha: head } });
      }
      if (r.startsWith('/contents/') && req.method === 'GET') {
        const ref = url.searchParams.get('ref') || head;
        const b = filesAt(ref).get(r.slice(10));
        if (!b) return send(404, { message: 'Not Found' });
        return raw ? send(200, blobs.get(b), true) : send(200, { content: Buffer.from(blobs.get(b)).toString('base64') });
      }
      let m;
      if ((m = /^\/git\/commits\/(\w+)$/.exec(r)) && req.method === 'GET') return commits.has(m[1]) ? send(200, { sha: m[1], tree: { sha: commits.get(m[1]).tree } }) : send(404, {});
      if ((m = /^\/git\/blobs\/(\w+)$/.exec(r))) return blobs.has(m[1]) ? (raw ? send(200, blobs.get(m[1]), true) : send(200, { content: Buffer.from(blobs.get(m[1])).toString('base64'), encoding: 'base64' })) : send(404, {});
      if (r === '/git/blobs' && req.method === 'POST') return send(201, { sha: putBlob(json.encoding === 'base64' ? Buffer.from(json.content, 'base64').toString('utf8') : json.content) });
      if (r === '/git/trees' && req.method === 'POST') {
        const map = new Map(trees.get(json.base_tree) || []);
        for (const e of json.tree) {
          if (e.sha === null) {
            if (!map.has(e.path)) return send(422, { message: `GitRPC::BadObjectState ${e.path}` });
            map.delete(e.path);
          } else map.set(e.path, e.sha);
        }
        return send(201, { sha: putTree(map) });
      }
      if (r === '/git/commits' && req.method === 'POST') return send(201, { sha: putCommit(json.tree, json.parents, json.message) });
      if (r === '/git/refs/heads/main' && req.method === 'PATCH') {
        if (!commits.get(json.sha)?.parents.includes(head) && !json.force) return send(422, { message: 'Update is not a fast forward' });
        head = json.sha;
        return send(200, { object: { sha: head } });
      }
      send(404, { message: `no route ${req.method} ${r}` });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const api = {
        url: `http://127.0.0.1:${server.address().port}`,
        token,
        stats,
        get head() {
          return head;
        },
        /** path -> text at the current head */
        files() {
          const out = {};
          for (const [path, b] of filesAt(head)) out[path] = blobs.get(b);
          return out;
        },
        manifest() {
          const t = this.files()['spellforge-sync.json'];
          return t ? JSON.parse(t) : null;
        },
        commitCount() {
          let n = 0;
          for (let c = head; c; c = commits.get(c).parents[0]) n++;
          return n;
        },
        /** Simulates another device pushing between our read and our write. */
        bumpHead() {
          const t = commits.get(head).tree;
          head = putCommit(t, [head], 'someone else');
        },
        setPrivate(v) {
          priv = v;
        },
        close: () => new Promise((r) => server.close(r)),
      };
      resolve(api);
    });
  });
}

module.exports = { startFakeGitHub };
