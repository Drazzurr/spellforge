/**
 * Spellforge's chiseled-text effect (card.sfEngraved): each filled run of letters is drawn as
 * if carved into the frame. The letter in its own colour without shadow, a slightly lighter
 * lower part (so a thin dark strip remains along the top edge), and a pale lip just below the
 * letter, behind it. Outlines (strokes) and mana symbols are not carved.
 */
export function fillCarved(ctx, text, x, y) {
  const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
  const size = m ? parseFloat(m[1]) : 40;
  const depth = Math.max(1, size * 0.05);
  ctx.save();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillText(text, x, y);
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.fillText(text, x, y + depth * 1.1);
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.fillText(text, x, y + depth);
  ctx.restore();
}

/** How far the carved lip reaches below a letter, in px, for a font string. */
export function carvedDepth(font) {
  const m = /(\d+(?:\.\d+)?)px/.exec(font || '');
  const size = m ? parseFloat(m[1]) : 40;
  return Math.max(1, size * 0.05) * 1.1;
}
