/*
 * Chiseled text: draws a card's words as if they were carved into the frame (a dark top
 * edge inside each letter, a light lip under it), for stone frames and the like.
 * Per card (card.sfEngraved, saved with the card). Mana symbols and the collector line
 * are left as they are. Works by wrapping Card Conjurer's writeText() and the fillText()
 * of its line canvas, so every font, size and colour still applies.
 */
(() => {
  // Spellforge's own editor (window.spellforgeEditor) draws chiseled text itself from
  // card.sfEngraved; only the switch below is needed there.
  const ownEditor = !!window.spellforgeEditor;
  if (!ownEditor && typeof window.writeText !== 'function') return;

  let active = false; // true while a card text box (not mana cost, not collector info) is drawn

  const rawWriteText = window.writeText;
  if (!ownEditor) window.writeText = function writeText(textObject, targetContext) {
    const on =
      !!window.card?.sfEngraved &&
      !!textObject &&
      !textObject.manaCost &&
      Object.values(window.card.text || {}).includes(textObject);
    if (!on) return rawWriteText.apply(this, arguments);
    active = true;
    try {
      const out = rawWriteText.apply(this, arguments);
      // writeText is synchronous today; stay correct if it ever returns a promise.
      if (out && typeof out.then === 'function') return out.finally(() => (active = false));
      active = false;
      return out;
    } catch (err) {
      active = false;
      throw err;
    }
  };

  /** One carved word: base colour, lighter lower part (so the top edge reads as shadow), light lip below. */
  function carve(fill, ctx, text, x, y, rest) {
    const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
    const size = m ? parseFloat(m[1]) : 40;
    const d = Math.max(1, size * 0.05);
    ctx.save();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    fill.call(ctx, text, x, y, ...rest); // the letter itself, in the chosen colour
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
    fill.call(ctx, text, x, y + d * 1.1, ...rest); // lighter floor: the strip left at the top is the shadow
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    fill.call(ctx, text, x, y + d, ...rest); // light lip along the bottom edges, behind the letter
    ctx.restore();
  }

  function wrapContext(ctx) {
    if (!ctx || ctx.__sfEngrave) return;
    ctx.__sfEngrave = true;
    const fill = ctx.fillText;
    ctx.fillText = function fillText(text, x, y, ...rest) {
      if (!active) return fill.call(this, text, x, y, ...rest);
      carve(fill, this, text, x, y, rest);
    };
  }
  if (!ownEditor) wrapContext(window.lineContext);

  // ------------------------------------------------------------------ Text tab switch
  const box = document.createElement('div');
  box.className = 'readable-background padding margin-bottom sf-engrave';
  box.innerHTML = `
    <label class="checkbox-container input">Chiseled text (carved into the frame)
      <input id="sf-engrave" type="checkbox">
      <span class="checkmark"></span>
    </label>`;
  const input = box.querySelector('input');
  input.addEventListener('change', () => {
    if (!window.card) return;
    if (input.checked) window.card.sfEngraved = true;
    else delete window.card.sfEngraved;
    window.drawTextBuffer?.();
    document.dispatchEvent(new Event('change')); // undo snapshot + auto-save
  });
  const sync = () => {
    input.checked = !!window.card?.sfEngraved;
  };
  document.addEventListener('spellforge:drawn', sync);

  const anchor = document.querySelector('#italicize-reminder-text')?.closest('.readable-background');
  if (anchor) anchor.after(box);
  else document.querySelector('#text-editor')?.closest('.readable-background')?.after(box);
  sync();

  window.spellforgeEngrave = { carve };
})();
