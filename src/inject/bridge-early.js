/*
 * Spellforge early bridge. Runs in Card Conjurer's page BEFORE any of its scripts.
 *  1. Redirects saved cards from localStorage (5 MB cap) to the file library.
 *  2. Gives Card Conjurer a working window.prompt() inside Electron.
 *  3. Tracks image loads so automation knows when a card has finished drawing.
 * Card Conjurer's own files are never modified.
 */
(() => {
  const host = window.spellforgeHost;
  if (!host) return; // opened in a normal browser: do nothing

  const real = window.localStorage;
  const looksLikeCard = (v) => {
    if (typeof v !== 'string' || v.length < 20 || v[0] !== '{') return false;
    try {
      const o = JSON.parse(v);
      return !!o && typeof o === 'object' && Array.isArray(o.frames) && typeof o.text === 'object';
    } catch {
      return false;
    }
  };
  // Which keys are library cards, kept here so reading a setting never waits on the host
  // (on the desktop every host call is a synchronous round trip to the main process).
  let cardKeySet = null;
  const isCard = (k) => (cardKeySet || (cardKeySet = new Set(host.libraryKeys()))).has(k);
  const shim = {
    getItem(k) {
      k = String(k);
      if (k === 'cardKeys') {
        const keys = host.libraryKeys();
        cardKeySet = new Set(keys);
        return JSON.stringify(keys);
      }
      if (isCard(k)) {
        const v = host.libraryGet(k);
        if (v != null) return v;
      }
      return real.getItem(k);
    },
    setItem(k, v) {
      k = String(k);
      v = String(v);
      if (k === 'cardKeys') return; // derived from the library folder
      if (isCard(k) || looksLikeCard(v)) {
        host.librarySet(k, v);
        cardKeySet.add(k);
        return;
      }
      real.setItem(k, v);
    },
    removeItem(k) {
      k = String(k);
      if (isCard(k)) {
        host.libraryRemove(k);
        cardKeySet.delete(k);
        // On the phone, other apps on the same site share this storage. A card's name could
        // match one of their keys, so only clear a leftover copy here if it really is a card.
        if (looksLikeCard(real.getItem(k))) real.removeItem(k);
        return;
      }
      real.removeItem(k);
    },
    clear() {
      // Never wipe the whole site's storage: on the phone it is shared with other apps.
      // Only Spellforge's library cards are cleared (into the library's trash).
      for (const k of host.libraryKeys()) this.removeItem(k);
    },
    key(i) {
      return real.key(i);
    },
    get length() {
      return real.length;
    },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, get: () => shim });

  // Electron has no prompt(); browsers do, so only replace it when the host offers one.
  if (host.promptSync) window.prompt = (message, defaultValue) => host.promptSync(String(message ?? ''), defaultValue == null ? '' : String(defaultValue));

  // Image-load tracking for "is the card finished drawing?"
  const pending = new Set();
  const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    enumerable: desc.enumerable,
    get() {
      return desc.get.call(this);
    },
    set(value) {
      pending.add(this);
      const done = () => pending.delete(this);
      this.addEventListener('load', done, { once: true });
      this.addEventListener('error', done, { once: true });
      desc.set.call(this, value);
      if (this.complete) done();
    },
  });
  window.__spellforgePendingImages = () => {
    for (const img of pending) if (img.complete) pending.delete(img);
    return pending.size;
  };
})();
