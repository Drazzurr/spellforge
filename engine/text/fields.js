/**
 * Values for {elemid<id>} codes. Card Conjurer reads these from its collector-line form
 * fields, which it fills from the saved card (card.infoNumber, ...). Number fields drop
 * anything that is not a number, as a browser number input does.
 */

const asText = (v) => (v == null ? '' : String(v));

/** What a browser number input keeps of a value: a valid floating-point number string, else ''. */
export function numberFieldValue(v) {
  if (v == null) return '';
  const s = String(v);
  return /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(s) ? s : '';
}

/**
 * Field ids a card's text can name with {elemid…}, and their values. Ids not listed here
 * are form elements without a value: they insert nothing.
 */
export function fieldValues(card) {
  const c = card || {};
  const year = c.infoYear || new Date().getFullYear();
  return {
    'info-number': asText(c.infoNumber),
    'info-rarity': asText(c.infoRarity),
    'info-set': asText(c.infoSet),
    'info-language': asText(c.infoLanguage),
    'info-artist': asText(c.infoArtist),
    'info-note': asText(c.infoNote),
    'info-year': numberFieldValue(year),
    'art-artist': asText(c.infoArtist),
    'serial-number': numberFieldValue(c.serialNumber),
    'serial-total': numberFieldValue(c.serialTotal),
    'serial-x': numberFieldValue(c.serialX),
    'serial-y': numberFieldValue(c.serialY),
    'serial-scale': numberFieldValue(c.serialScale),
  };
}
