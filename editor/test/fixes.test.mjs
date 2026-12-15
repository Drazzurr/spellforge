// Editor tests for the engine-fixes round: stylesheet order, pack picker after a version is applied,
// the core facade wiring. Run: node --test 'editor/test/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../creator.html', import.meta.url), 'utf8');

/** A tiny <head> with link elements, enough for creator.html's stylesheet script. */
function fakeHead(hrefs) {
  const head = { children: [] };
  const mk = (href, id) => {
    const el = { id, href, getAttribute: (n) => (n === 'href' ? href : n === 'rel' ? 'stylesheet' : null), parentNode: null };
    return el;
  };
  head.querySelectorAll = () => head.children.slice();
  head.insertBefore = (el, ref) => {
    const at = head.children.indexOf(el);
    if (at >= 0) head.children.splice(at, 1);
    head.children.splice(head.children.indexOf(ref), 0, el);
    el.parentNode = head;
  };
  head.removeChild = (el) => {
    head.children.splice(head.children.indexOf(el), 1);
    el.parentNode = null;
  };
  for (const h of hrefs) {
    const el = mk(h);
    el.parentNode = head;
    head.children.push(el);
  }
  return { head, mk };
}

function runStyleScript(hrefs) {
  const m = /<link rel="stylesheet" id="sf-editor-css" href="([^"]+)">\s*<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'creator.html links editor.css with its ordering script');
  const { head, mk } = fakeHead(hrefs);
  const mine = mk(m[1], 'sf-editor-css'); // in the body, outside <head>
  const document = { head, getElementById: (id) => (id === 'sf-editor-css' ? mine : null) };
  vm.runInNewContext(m[2], { document });
  return head.children.map((e) => e.href);
}

test('creator.html puts editor.css just before ui.css (ui.css wins), dropping a later copy', () => {
  assert.deepEqual(runStyleScript(['/__spellforge/cc-fonts.css', '/__spellforge/theme.css', '/__spellforge/ui.css']), [
    '/__spellforge/cc-fonts.css',
    '/__spellforge/theme.css',
    '/__spellforge/editor/editor.css',
    '/__spellforge/ui.css',
  ]);
  // a host that already put a copy after ui.css: that copy goes, ours sits before ui.css
  assert.deepEqual(runStyleScript(['/__spellforge/theme.css', '/__spellforge/ui.css', '/__spellforge/editor/editor.css']), [
    '/__spellforge/theme.css',
    '/__spellforge/editor/editor.css',
    '/__spellforge/ui.css',
  ]);
  // on its own (no ui.css) nothing moves
  assert.deepEqual(runStyleScript([]), []);
  assert.ok(html.indexOf('sf-editor-css') < html.indexOf('editor/main.js'));
});
