/*
 * Deck lists -> proxies (an idea from MTG Print / Proxxied).
 *
 * Paste a deck list ("4 Lightning Bolt", "1 Sol Ring (CMR) 263", Arena / Moxfield / MTGO
 * exports). Spellforge looks every card up on Scryfall and builds it as a normal, editable
 * card in your library through Card Conjurer's own import, with the real text, frame
 * colours and art, so you can swap the art (the tile menu's "Replace art…") or change
 * anything, then print it or send it to Tabletop Simulator with the right number of copies.
 *
 * Decks live in this app's settings (localStorage "sf-decks"): { id, name, cards: [{ key, count }] }.
 */
(() => {
  'use strict';
  const KEY = 'sf-decks';
  const sf = () => window.spellforge;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // ------------------------------------------------------------------ parsing
  const HEADER = /^(deck|main ?deck|mainboard|sideboard|side|commanders?|companion|maybeboard|maybe|considering|tokens?|about|name .*)\s*:?\s*(\(\d+\))?\s*$/i;
  /** Which deck section a header starts: 'commander', 'side', 'maybe', or '' (main deck). */
  function boardOfHeader(word) {
    const w = word.toLowerCase();
    if (/^(commanders?|companion)$/.test(w)) return 'commander';
    if (/^side/.test(w)) return 'side';
    if (/^(maybe|considering)/.test(w)) return 'maybe';
    return '';
  }
  /**
   * Deck list text -> [{ name, count, set, number, line, board }], same card lines merged.
   * Commander / Sideboard / Maybeboard headers (Moxfield, Arena) and MTGO "SB:" lines set board.
   */
  function parse(text) {
    const out = [];
    const seen = new Map();
    let section = '';
    for (let raw of String(text || '').split(/\r?\n/)) {
      let line = raw.trim();
      if (!line || /^(\/\/|#)/.test(line)) continue;
      const hd = HEADER.exec(line);
      if (hd) {
        section = boardOfHeader(hd[1]);
        continue;
      }
      const board = /^SB:/i.test(line) ? 'side' : section;
      line = line.replace(/^SB:\s*/i, '').replace(/\s+\*[A-Z]+\*\s*$/, '').replace(/\s+#\S.*$/, '').trim(); // MTGO sideboard, *F* foil, #tags
      const m = line.match(/^(?:(\d+)\s*x?\s+)?(.+?)(?:\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([A-Za-z0-9★†-]+))?)?\s*$/);
      if (!m) continue;
      const count = Math.max(1, Math.min(99, Number(m[1] || 1)));
      const name = m[2].replace(/\s+\/{1,2}\s+/, ' // ').trim();
      if (!name || /^\d+$/.test(name)) continue;
      const set = m[3] ? m[3].toLowerCase() : '';
      const number = m[4] || '';
      const id = `${name.toLowerCase()}|${set}|${number}|${board}`;
      if (seen.has(id)) seen.get(id).count = Math.min(99, seen.get(id).count + count);
      else {
        const e = { name, count, set, number, line: raw.trim(), board };
        seen.set(id, e);
        out.push(e);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ Scryfall
  const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'").trim();
  function matches(card, e) {
    if (e.set && e.number) return card.set === e.set && String(card.collector_number) === String(e.number);
    const n = norm(e.name);
    if (e.set && card.set !== e.set) return false;
    if (norm(card.name) === n || norm(card.name).split(' // ')[0] === n.split(' // ')[0]) return true;
    return (card.card_faces || []).some((f) => norm(f.name) === n);
  }
  /** Looks the entries up, 75 at a time. Returns [{ entry, card|null }]. */
  async function lookUp(entries, onProgress) {
    const found = new Map();
    for (let i = 0; i < entries.length; i += 75) {
      const part = entries.slice(i, i + 75);
      onProgress?.(`Looking up cards on Scryfall… ${Math.min(i + 75, entries.length)} of ${entries.length}`);
      const identifiers = part.map((e) => (e.set && e.number ? { set: e.set, collector_number: e.number } : e.set ? { name: e.name.split(' // ')[0], set: e.set } : { name: e.name.split(' // ')[0] }));
      let res;
      try {
        res = await fetch('https://api.scryfall.com/cards/collection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ identifiers }),
        });
      } catch {
        throw new Error("Couldn't reach Scryfall. Looking up real cards needs the internet.");
      }
      if (!res.ok) throw new Error(`Scryfall said no (HTTP ${res.status}). Try again in a minute.`);
      const data = (await res.json()).data || [];
      for (const e of part) {
        const card = data.find((c) => matches(c, e));
        if (card) found.set(e, card);
      }
      if (i + 75 < entries.length) await new Promise((r) => setTimeout(r, 120)); // Scryfall asks for gaps between calls
    }
    return entries.map((entry) => ({ entry, card: found.get(entry) || null }));
  }

  // ------------------------------------------------------------------ building cards
  const LAYOUT_PRESET = { saga: 'saga', class: 'class', case: 'case', adventure: 'adventure', flip: 'flip', leveler: 'leveler', mutate: 'mutate', token: 'token', double_faced_token: 'token', emblem: 'emblem', prepare: 'adventure' };
  function kindOf(card) {
    const type = card.type_line || card.card_faces?.[0]?.type_line || '';
    if (/\bBattle\b/.test(type)) return 'battle';
    if (card.layout === 'transform' || card.layout === 'modal_dfc') return 'dfc';
    if (card.layout === 'split') return /Aftermath/.test((card.keywords || []).join(' ')) ? 'aftermath' : /\bRoom\b/.test(type) ? 'room' : 'split';
    if (LAYOUT_PRESET[card.layout]) return LAYOUT_PRESET[card.layout];
    if (/\bPlaneswalker\b/.test(type)) return 'planeswalker';
    return 'creature'; // a normal card: auto-frame picks colour and type
  }
  function facesOf(card) {
    const faces = [];
    if (typeof window.processScryfallCard === 'function') window.processScryfallCard(JSON.parse(JSON.stringify(card)), faces);
    else faces.push(card);
    return faces;
  }
  /** The real collector line: number, rarity letter, set code (the frame keeps its own language). */
  async function collectorLine(card) {
    const setVal = (sel, v) => {
      const el = document.querySelector(sel);
      if (el && v) el.value = v;
    };
    setVal('#info-number', String(card.collector_number || '').replace(/^(\d{1,2})$/, (m) => m.padStart(3, '0')));
    setVal('#info-rarity', card.rarity ? (card.rarity === 'mythic' ? 'M' : card.rarity[0].toUpperCase()) : '');
    setVal('#info-set', String(card.set || '').toUpperCase());
    if (card.artist) setVal('#info-artist', card.artist);
    if (typeof window.bottomInfoEdited === 'function') await window.bottomInfoEdited();
    await sf().whenIdle();
  }
  async function build(card, frame) {
    const faces = facesOf(card);
    const kind = kindOf(card);
    const Faces = window.spellforgeFaces;
    if (kind === 'dfc' && faces.length > 1 && Faces) {
      // Back face first, to get its text in Card Conjurer's codes; then the front, made two-sided.
      await sf().importScryfall([faces[1]], { frame });
      const t = window.card.text || {};
      const backText = {};
      for (const k of ['mana', 'title', 'type', 'rules', 'pt']) backText[k] = t[k]?.text || '';
      await sf().importScryfall([faces[0]], { frame });
      await collectorLine(card);
      await Faces.makeTwoSided({ backText });
      const backArt = faces[1].image_uris?.art_crop;
      if (backArt && backArt !== faces[0].image_uris?.art_crop) {
        await Faces.showSide('back');
        window.uploadArt(backArt, 'autoFit');
        await sf().artLoaded(backArt);
        if (faces[1].artist) window.artistEdited?.(faces[1].artist);
        await Faces.showSide('front');
      }
    } else {
      await sf().importScryfall(kind === 'dfc' ? [faces[0]] : faces, { preset: kind === 'dfc' ? 'creature' : kind, frame });
      await collectorLine(card);
    }
    window.card.sfProxy = { scryfallId: card.id, set: card.set, number: card.collector_number };
  }

  // ------------------------------------------------------------------ storage
  function list() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  function save(decks) {
    localStorage.setItem(KEY, JSON.stringify(decks));
    document.dispatchEvent(new CustomEvent('spellforge:decks-changed'));
    document.dispatchEvent(new CustomEvent('spellforge:studio-changed', { detail: { what: 'decks' } }));
  }
  /**
   * Copies of each card to print or send to Tabletop Simulator: [{ key, count }], one entry per
   * card. Commander and main deck always; the sideboard when asked; the maybeboard never.
   */
  function countsOf(deck, { sideboard = false } = {}) {
    const m = new Map();
    for (const c of (deck && deck.cards) || []) {
      const b = c.board || 'main';
      if (b === 'maybe' || (b === 'side' && !sideboard)) continue;
      m.set(c.key, (m.get(c.key) || 0) + Math.max(0, Number(c.count) || 0));
    }
    return [...m].filter(([, n]) => n > 0).map(([key, count]) => ({ key, count }));
  }
  const get = (id) => list().find((d) => d.id === id) || null;
  function put(deck) {
    const decks = list();
    const i = decks.findIndex((d) => d.id === deck.id);
    if (i >= 0) decks[i] = deck;
    else decks.push(deck);
    save(decks);
    return deck;
  }
  const remove = (id) => save(list().filter((d) => d.id !== id));
  const newId = () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  // ------------------------------------------------------------------ dialog
  function modal(html) {
    const el = document.createElement('div');
    el.className = 'sf-picker sf-choose sf-set-dialog sf-deck-dialog';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Import a deck list');
    el.innerHTML = `<div class="sf-picker-panel sf-choose-panel">${html}</div>`;
    document.body.appendChild(el);
    return el;
  }
  const FRAMES = [
    ['M15Regular-1', 'Regular'],
    ['M15BoxTopper', 'Extended art'],
    ['Borderless', 'Borderless'],
    ['FullArtNew', 'Full art'],
    ['M15RegularNew', 'Regular (accurate)'],
    ['8th', 'Eighth Edition (old border)'],
    ['Seventh', 'Seventh Edition (old border)'],
    ['Etched', 'Etched'],
    ['UB', 'Universes Beyond'],
  ];
  let open = null;
  /** Paste a deck list; builds the cards. Resolves with the deck, or null. */
  function importDialog() {
    if (open) return open;
    open = new Promise((resolve) => {
      const have = new Set([...document.querySelectorAll('#autoFrame option')].map((o) => o.value));
      const frames = FRAMES.filter(([v]) => !have.size || have.has(v));
      let lastFrame = 'M15Regular-1';
      try {
        lastFrame = localStorage.getItem('sf-deck-frame') || lastFrame;
      } catch {}
      const el = modal(`<h2>Import a deck list</h2>
        <p class="sf-deck-note">Paste a list from Arena, Moxfield, Archidekt, MTGO or by hand, one card per line ("4 Lightning Bolt", "1 Sol Ring (CMR) 263"). From Moxfield: open the deck, More &gt; Export, then Copy for Moxfield (or MTGA); the Commander and Sideboard sections are kept. Every card becomes an editable card in your library with its real text and art, ready for new art, printing or Tabletop Simulator.</p>
        <label class="sf-set-f"><span>Deck name</span><input data-k="name" maxlength="60" placeholder="My deck"></label>
        <label class="sf-set-f"><span>Deck list</span><textarea data-k="list" rows="9" spellcheck="false" placeholder="4 Lightning Bolt&#10;4 Llanowar Elves&#10;1 Delver of Secrets (MID) 47&#10;20 Mountain"></textarea></label>
        <label class="sf-set-f"><span>Frame style</span><select data-k="frame">${frames.map(([v, l]) => `<option value="${v}"${v === lastFrame ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="sf-set-check"><input type="checkbox" data-k="keep" checked> Keep cards I already have (same name), with my art and edits</label>
        <p class="sf-deck-status" aria-live="polite"></p>
        <div class="sf-set-actions"><span></span>
          <button type="button" class="sf-choose-btn" data-cancel>Cancel</button>
          <button type="button" class="sf-choose-btn sf-choose-primary" data-ok>Make cards</button>
        </div>`);
      const q = (s) => el.querySelector(s);
      const status = q('.sf-deck-status');
      const say = (t, bad) => {
        status.textContent = t;
        status.classList.toggle('sf-bad', !!bad);
      };
      let busy = false;
      let stop = false;
      const finish = (v) => {
        el.remove();
        open = null;
        resolve(v);
      };
      q('[data-cancel]').onclick = () => (busy ? (stop = true, say('Stopping after this card…')) : finish(null));
      el.addEventListener('keydown', (e) => e.key === 'Escape' && !busy && finish(null));
      q('[data-k=list]').addEventListener('input', () => {
        const n = parse(q('[data-k=list]').value);
        const copies = n.reduce((a, e) => a + e.count, 0);
        say(n.length ? `${n.length} different card${n.length === 1 ? '' : 's'}, ${copies} in all.` : '');
      });
      setTimeout(() => q('[data-k=list]').focus(), 30);
      q('[data-ok]').onclick = async () => {
        if (busy) return;
        const entries = parse(q('[data-k=list]').value);
        if (!entries.length) return say('Paste a deck list first: one card per line, like "4 Lightning Bolt".', true);
        const name = q('[data-k=name]').value.trim() || `Deck ${new Date().toLocaleDateString()}`;
        const frame = q('[data-k=frame]').value;
        const keep = q('[data-k=keep]').checked;
        try {
          localStorage.setItem('sf-deck-frame', frame);
        } catch {}
        busy = true;
        el.classList.add('sf-busy');
        q('[data-ok]').disabled = true;
        q('[data-cancel]').textContent = 'Stop';
        try {
          const looked = await lookUp(entries, say);
          const missing = looked.filter((x) => !x.card).map((x) => x.entry.name);
          const cards = [];
          const failed = [];
          const builtKey = new Map(); // Scryfall id -> library key (a card in two sections is made once)
          const withBoard = (key, entry) => (entry.board ? { key, count: entry.count, board: entry.board } : { key, count: entry.count });
          await sf().inBatch(async () => {
            const todo = looked.filter((x) => x.card);
            for (const [i, { entry, card }] of todo.entries()) {
              if (stop) break;
              const cardName = (card.card_faces?.[0]?.name || card.name).split(' // ')[0];
              say(`Making card ${i + 1} of ${todo.length}: ${cardName}`);
              if (builtKey.has(card.id)) {
                cards.push(withBoard(builtKey.get(card.id), entry));
                continue;
              }
              if (keep && sf().libraryHas(cardName)) {
                builtKey.set(card.id, cardName);
                cards.push(withBoard(cardName, entry));
                continue;
              }
              try {
                await build(card, frame);
                const key = await sf().storeCurrent(window.getCardName?.() || cardName);
                builtKey.set(card.id, key);
                cards.push(withBoard(key, entry));
              } catch (err) {
                console.error('Spellforge: deck import', cardName, err);
                failed.push(cardName);
              }
            }
          });
          // The same card listed twice in one section (different printings) adds up.
          const merged = [];
          for (const c of cards) {
            const had = merged.find((m) => m.key === c.key && (m.board || '') === (c.board || ''));
            if (had) had.count += c.count;
            else merged.push({ ...c });
          }
          const deck = merged.length ? put({ id: newId(), name, cards: merged, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }) : null;
          const copies = merged.reduce((a, c) => a + c.count, 0);
          const notes = [];
          if (missing.length) notes.push(`Not found on Scryfall: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ` and ${missing.length - 8} more` : ''}.`);
          if (failed.length) notes.push(`Couldn't build: ${failed.slice(0, 8).join(', ')}.`);
          if (stop) notes.push('Stopped early.');
          busy = false;
          if (notes.length) {
            say(`${deck ? `Made "${name}": ${merged.length} cards, ${copies} copies. ` : ''}${notes.join(' ')}`, true);
            q('[data-ok]').hidden = true;
            q('[data-cancel]').textContent = 'Done';
            q('[data-cancel]').onclick = () => finish(deck);
            el.classList.remove('sf-busy');
            return;
          }
          sf().toast(`Made "${name}": ${merged.length} cards, ${copies} copies. Open one to swap its art, or use Replace art in the Library.`);
          finish(deck);
        } catch (err) {
          busy = false;
          el.classList.remove('sf-busy');
          q('[data-ok]').disabled = false;
          q('[data-cancel]').textContent = 'Cancel';
          say(err.message || String(err), true);
        }
      };
    });
    return open;
  }

  // ------------------------------------------------------------------ replace art
  /** Picks a picture and puts it on a library card as its art (fitted), keeping everything else. */
  function replaceArt(key) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = () => {
        const f = input.files[0];
        if (!f) return resolve(false);
        const r = new FileReader();
        r.onload = async () => {
          const src = r.result;
          const { failed } = await sf().editLibraryCards([key], async () => {
            window.uploadArt(src, 'autoFit');
            await sf().artLoaded(src);
            window.artistEdited?.('');
          });
          if (failed) sf().toast(`Couldn't change the art on "${key}".`, true);
          else sf().toast(`New art on "${key}". Open it to move or zoom the art.`);
          resolve(!failed);
        };
        r.readAsDataURL(f);
      };
      input.click();
    });
  }

  // ------------------------------------------------------------------ Import tab
  const section = typeof document !== 'undefined' && document.getElementById('creator-menu-import');
  if (section && typeof window.card !== 'undefined') {
    const box = document.createElement('div');
    box.className = 'readable-background sf-set-box';
    box.innerHTML = `<h5 class="input-description">Deck list to proxies</h5>
      <p class="sf-note">Paste a whole deck list. Every card becomes an editable card in your library with its real text and art, so you can put your own art on it, then print it or make a Tabletop Simulator deck.</p>
      <button type="button" class="input sf-deck-open">Import deck list…</button>`;
    section.prepend(box);
    box.querySelector('.sf-deck-open').onclick = () => importDialog();
  }

  /** Deck page > Tabletop Simulator or Print: opens that export for the deck (main deck + commander). */
  async function exportDeck(id, mode = 'tts') {
    const deck = get(id);
    const T = window.spellforgeTTS;
    if (!deck || !T) return;
    if (mode !== 'print' && typeof T.exportDeck === 'function') return T.exportDeck(deck);
    return T.open(mode === 'print' ? 'print' : 'tts', { counts: countsOf(deck), name: deck.name, deckId: deck.id });
  }
  if (typeof window !== 'undefined') window.spellforgeDeckExport = exportDeck;

  const api = { parse, lookUp, kindOf, list, get, put, remove, countsOf, exportDeck, importDialog, replaceArt };
  if (typeof window !== 'undefined') window.spellforgeDecks = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
