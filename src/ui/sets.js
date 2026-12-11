/*
 * Sets (the idea Magic Set Editor is built around).
 *
 * A set is a name, a set code for the collector line, a set symbol (a Card Conjurer set
 * code such as MOM, or your own picture) and a numbering style. Cards join a set from the
 * library (card menu > Add to set) or the Collector tab. "Update cards" then gives every
 * card in the set the code, the symbol in the card's rarity colour, and collector numbers
 * in the order real sets use: white, blue, black, red, green, multicolour, colourless,
 * lands, basic lands, then tokens, each alphabetical ("001/120").
 *
 * Set definitions live in this app's settings (localStorage "sf-sets"); each card also
 * carries card.sfSet = { id, name, code }, so a set can be rebuilt from its cards and
 * travels with .sfcard files.
 */
(() => {
  if (typeof window.card === 'undefined' || !document.querySelector('#creator-menu-bottomInfo')) return;
  const sf = () => window.spellforge;
  const KEY = 'sf-sets';
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  // ------------------------------------------------------------------ storage
  function list() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  function store(sets) {
    localStorage.setItem(KEY, JSON.stringify(sets));
    document.dispatchEvent(new CustomEvent('spellforge:sets-changed'));
  }
  const get = (id) => list().find((s) => s.id === id) || null;
  function put(set) {
    const sets = list();
    const i = sets.findIndex((s) => s.id === set.id);
    if (i >= 0) sets[i] = set;
    else sets.push(set);
    store(sets);
    return set;
  }
  function remove(id) {
    store(list().filter((s) => s.id !== id));
  }
  const newId = () => `set-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  /** A card from another device can name a set this app has not seen: add it from the card. */
  function adopt(sfSet) {
    if (!sfSet?.id || get(sfSet.id)) return;
    put({ id: sfSet.id, name: sfSet.name || 'Set', code: sfSet.code || '', symbol: { kind: 'none' }, showTotal: true });
  }
  document.addEventListener('spellforge:card-loaded', () => adopt(window.card?.sfSet));

  // ------------------------------------------------------------------ symbols and numbers
  const rarityLetter = (r) => ({ m: 'm', r: 'r', u: 'u', c: 'c', s: 'm', t: 'c' })[String(r || 'c').trim()[0]?.toLowerCase()] || 'c';
  function symbolSrc(set, rarity) {
    if (set.symbol?.kind === 'code' && set.symbol.code) return `/img/setSymbols/official/${set.symbol.code.toLowerCase()}-${rarityLetter(rarity)}.svg`;
    if (set.symbol?.kind === 'image' && set.symbol.image) return set.symbol.image;
    return null;
  }
  const pad = (n, w = 3) => String(n).padStart(w, '0');
  const numberText = (set, n, total) => (set.showTotal ? `${pad(n)}/${pad(total)}` : pad(n));

  /** Where a card sits in a set's numbering (see the comment at the top). */
  function orderOf(cardObj) {
    const t = cardObj?.text || {};
    const mana = String(t.mana?.text || '');
    const type = String(t.type?.text || '');
    const colors = new Set();
    for (const m of mana.matchAll(/\{([^}]*)\}/g)) for (const c of 'WUBRG') if (m[1].toUpperCase().includes(c)) colors.add(c);
    let group;
    if (/\b(token|emblem)\b/i.test(type)) group = 9;
    else if (/\bbasic\b.*\bland\b/i.test(type)) group = 8;
    else if (/\bland\b/i.test(type) && !/\bcreature\b/i.test(type)) group = 7;
    else if (colors.size === 1) group = 'WUBRG'.indexOf([...colors][0]);
    else if (colors.size > 1) group = 5;
    else group = 6;
    const name = String(t.title?.text || '').replace(/\{[^}]*\}/g, '').trim().toLowerCase();
    return { group, name };
  }
  function orderKeys(keys) {
    const rows = keys.map((key) => {
      let obj = null;
      try {
        obj = JSON.parse(localStorage.getItem(key));
      } catch {}
      return { key, ...orderOf(obj) };
    });
    rows.sort((a, b) => a.group - b.group || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
    return rows.map((r) => r.key);
  }

  /** Puts the open card (both faces of a two-sided card) into a set, using the editor's own tools. */
  async function applyToOpenCard(set, { number = null, total = null } = {}) {
    const faces = window.spellforgeFaces;
    const sides = faces?.isTwoSided() ? ['front', 'back'] : [null];
    const start = faces?.side?.();
    for (const side of sides) {
      if (side) await faces.showSide(side);
      window.card.sfSet = { id: set.id, name: set.name, code: set.code };
      const setVal = (id, v) => {
        const el = document.getElementById(id);
        if (el && v != null) el.value = v;
      };
      setVal('info-set', set.code || '');
      if (number != null) setVal('info-number', numberText(set, number, total));
      if (typeof window.bottomInfoEdited === 'function') await window.bottomInfoEdited();
      const src = symbolSrc(set, document.getElementById('info-rarity')?.value || window.card.infoRarity);
      if (src && typeof window.uploadSetSymbol === 'function') {
        setVal('set-symbol-code', set.symbol?.kind === 'code' ? set.symbol.code : '');
        setVal('set-symbol-rarity', rarityLetter(window.card.infoRarity));
        window.uploadSetSymbol(src, 'resetSetSymbol');
      }
      await sf().whenIdle({ timeoutMs: 8000 });
    }
    if (start && faces?.isTwoSided() && faces.side() !== start) await faces.showSide(start);
  }

  /** Gives every card in the set its code, symbol and collector number, in set order. */
  async function updateSetCards(set, keys, onProgress) {
    await window.spellforge.libraryLoad?.(keys);
    const ordered = orderKeys(keys);
    const total = ordered.length;
    return sf().editLibraryCards(ordered, ({ index }) => applyToOpenCard(set, { number: index + 1, total }), { onProgress });
  }

  /** Adds (or with set = null, removes) library cards to a set without opening them. */
  async function setMembership(keys, set) {
    await window.spellforge.libraryLoad?.(keys);
    for (const key of keys) {
      const json = localStorage.getItem(key);
      if (!json) continue;
      const c = JSON.parse(json);
      if (set) c.sfSet = { id: set.id, name: set.name, code: set.code };
      else delete c.sfSet;
      if (c.sfDFC?.other) {
        if (set) c.sfDFC.other.sfSet = c.sfSet;
        else delete c.sfDFC.other.sfSet;
      }
      localStorage.setItem(key, JSON.stringify(c));
      if (window.card?.sfKey === key) {
        if (set) window.card.sfSet = c.sfSet;
        else delete window.card.sfSet;
      }
    }
    document.dispatchEvent(new CustomEvent('spellforge:library-changed'));
  }

  // ------------------------------------------------------------------ dialogs
  function modal(html) {
    const el = document.createElement('div');
    el.className = 'sf-picker sf-choose sf-set-dialog';
    el.setAttribute('role', 'dialog');
    el.innerHTML = `<div class="sf-picker-panel sf-choose-panel">${html}</div>`;
    document.body.appendChild(el);
    return el;
  }

  /** New set, or edit one. Resolves with the saved set, or null. */
  function editDialog(existing = null) {
    const set = existing ? JSON.parse(JSON.stringify(existing)) : { id: newId(), name: '', code: '', symbol: { kind: 'none' }, showTotal: true };
    return new Promise((resolve) => {
      const el = modal(`<h2>${existing ? 'Edit set' : 'New set'}</h2>
        <label class="sf-set-f"><span>Set name</span><input data-k="name" maxlength="60" placeholder="Shadows of the Old Wood"></label>
        <label class="sf-set-f"><span>Set code (collector line)</span><input data-k="code" maxlength="5" placeholder="SOW" style="text-transform:uppercase"></label>
        <div class="sf-set-f"><span>Set symbol</span>
          <div class="sf-set-sym">
            <label><input type="radio" name="sf-sym" value="none"> Keep each card's own symbol</label>
            <label><input type="radio" name="sf-sym" value="code"> Card Conjurer set code <input data-k="symcode" maxlength="6" placeholder="MOM" style="width:80px;text-transform:uppercase"></label>
            <label><input type="radio" name="sf-sym" value="image"> My own picture <button type="button" class="sf-tts-link" data-upload>Choose…</button></label>
          </div>
          <div class="sf-set-preview"></div>
        </div>
        <label class="sf-set-check"><input type="checkbox" data-k="total"> Show the set size in numbers (001/120)</label>
        <div class="sf-set-actions">
          ${existing ? '<button type="button" class="sf-choose-btn sf-set-del">Delete set</button>' : ''}
          <span></span>
          <button type="button" class="sf-choose-btn" data-cancel>Cancel</button>
          <button type="button" class="sf-choose-btn sf-choose-primary" data-ok>${existing ? 'Save' : 'Create set'}</button>
        </div>`);
      const q = (s) => el.querySelector(s);
      q('[data-k=name]').value = set.name;
      q('[data-k=code]').value = set.code;
      q('[data-k=symcode]').value = set.symbol.kind === 'code' ? set.symbol.code : '';
      q('[data-k=total]').checked = set.showTotal !== false;
      q(`input[name=sf-sym][value=${set.symbol.kind || 'none'}]`).checked = true;
      const preview = () => {
        const kind = q('input[name=sf-sym]:checked').value;
        const s = { symbol: { kind, code: q('[data-k=symcode]').value.trim(), image: set.symbol.image } };
        const box = q('.sf-set-preview');
        box.textContent = '';
        if (kind === 'none') return;
        for (const r of ['c', 'u', 'r', 'm']) {
          const src = symbolSrc(s, r);
          if (!src) continue;
          const img = document.createElement('img');
          img.alt = r;
          img.onerror = () => (box.dataset.bad = '1');
          img.src = src;
          box.appendChild(img);
          if (kind === 'image') break;
        }
      };
      el.addEventListener('input', (e) => {
        if (e.target.dataset.k === 'symcode') q('input[name=sf-sym][value=code]').checked = true;
        preview();
      });
      el.addEventListener('change', preview);
      q('[data-upload]').onclick = () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.onchange = () => {
          const f = input.files[0];
          if (!f) return;
          const r = new FileReader();
          r.onload = () => {
            set.symbol.image = r.result;
            q('input[name=sf-sym][value=image]').checked = true;
            preview();
          };
          r.readAsDataURL(f);
        };
        input.click();
      };
      preview();
      const done = (v) => {
        el.remove();
        resolve(v);
      };
      q('[data-cancel]').onclick = () => done(null);
      el.addEventListener('click', (e) => e.target === el && done(null));
      el.addEventListener('keydown', (e) => e.key === 'Escape' && done(null));
      q('.sf-set-del')?.addEventListener('click', async () => {
        const pick = await sf().choose(`Delete the set "${set.name}"? Its cards stay in your library; they just leave the set.`, [
          { id: 'del', label: 'Delete set', primary: true },
          { id: 'cancel', label: 'Cancel' },
        ]);
        if (pick !== 'del') return;
        done({ deleted: true, id: set.id });
      });
      q('[data-ok]').onclick = () => {
        set.name = q('[data-k=name]').value.trim();
        set.code = q('[data-k=code]').value.trim().toUpperCase();
        if (!set.name) return void q('[data-k=name]').focus();
        const kind = q('input[name=sf-sym]:checked').value;
        set.symbol = kind === 'code' ? { kind, code: q('[data-k=symcode]').value.trim().toUpperCase() } : kind === 'image' && set.symbol.image ? { kind, image: set.symbol.image } : { kind: 'none' };
        set.showTotal = q('[data-k=total]').checked;
        done(put(set));
      };
      setTimeout(() => q('[data-k=name]').focus(), 30);
    });
  }

  /** Pick a set (or make a new one). Resolves with the set, or null. */
  async function pickDialog(text = 'Add to which set?') {
    const sets = list();
    const options = sets.map((s) => ({ id: s.id, label: `${s.name}${s.code ? ` (${s.code})` : ''}` }));
    options.push({ id: '__new', label: 'New set…', primary: !sets.length }, { id: '__cancel', label: 'Cancel' });
    const pick = await sf().choose(text, options);
    if (!pick || pick === '__cancel') return null;
    if (pick === '__new') return editDialog();
    return get(pick);
  }

  // ------------------------------------------------------------------ Collector tab: this card's set
  const section = document.getElementById('creator-menu-bottomInfo');
  const box = document.createElement('div');
  box.className = 'readable-background sf-set-box';
  box.innerHTML = `<h5 class="input-description">Set</h5>
    <p class="sf-note">Put this card in one of your sets to give it the set's code and symbol. Number the whole set from the Library.</p>
    <div class="sf-set-row"><select aria-label="This card's set"></select><button type="button" class="sf-tts-link" data-new>New set…</button></div>`;
  section.prepend(box);
  const sel = box.querySelector('select');
  function fillSelect() {
    const cur = window.card?.sfSet?.id || '';
    sel.innerHTML = `<option value="">Not in a set</option>${list()
      .map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${s.code ? ` (${esc(s.code)})` : ''}</option>`)
      .join('')}`;
    sel.value = get(cur) ? cur : '';
  }
  sel.addEventListener('change', async () => {
    const set = get(sel.value);
    if (!set) {
      delete window.card.sfSet;
      return;
    }
    await applyToOpenCard(set);
    sf().toast(`Now in "${set.name}". Number the set from Library when it's ready.`);
  });
  box.querySelector('[data-new]').onclick = async () => {
    const set = await editDialog();
    if (set && !set.deleted) {
      fillSelect();
      sel.value = set.id;
      sel.dispatchEvent(new Event('change'));
    }
  };
  document.addEventListener('spellforge:card-loaded', fillSelect);
  document.addEventListener('spellforge:sets-changed', fillSelect);
  fillSelect();

  window.spellforgeSets = { list, get, put, remove, editDialog, pickDialog, setMembership, updateSetCards, applyToOpenCard, orderKeys, orderOf, numberText };
})();
