/**
 * The Import / Save tab (#creator-menu-import): real cards from Scryfall (by name, every printing,
 * language), pasted card text, and the saved-card tools (save, open, delete, download every card
 * as a .cardconjurer file, download every card as pictures in a zip, upload a cards file, delete
 * all). The buttons call the legacy globals in compat.js (and Spellforge's bridge where it
 * replaces them), as the markup in creator.html says; this module keeps the saved-card list
 * current and handles dropping a cards file on the tab.
 */

/**
 * @param {object} store
 * @param {object} o
 * @param {Document} [o.doc]
 * @param {Window} [o.win]
 */
export function mountImportTab(store, o = {}) {
  const doc = o.doc || document;
  const win = o.win || window;
  const $ = (s) => doc.querySelector(s);
  const refresh = () => {
    if (typeof win.loadAvailableCards === 'function') win.loadAvailableCards();
  };
  for (const ev of ['spellforge:library-changed', 'spellforge:saved', 'spellforge:ready']) doc.addEventListener(ev, refresh);
  // The list is read when it is opened too, so a card saved elsewhere (Home, another tab) shows.
  const list = $('#load-card-options');
  if (list) list.addEventListener('focus', refresh);

  // A cards file dropped on the tab imports like the upload box.
  const section = $('#creator-menu-import');
  if (section) {
    section.addEventListener('dragover', (e) => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
    });
    section.addEventListener('drop', (e) => {
      const f = e.dataTransfer && [...e.dataTransfer.files].find((x) => /\.(cardconjurer|txt|json|sfcard)$/i.test(x.name));
      if (!f) return;
      e.preventDefault();
      if (typeof win.uploadSavedCards === 'function') win.uploadSavedCards(f);
    });
  }
  // Enter in the name box imports at once (the change event comes only when the box loses focus on some phones).
  const name = $('#import-name');
  if (name) {
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        name.blur();
      }
    });
  }
  refresh();
  return { refresh };
}
