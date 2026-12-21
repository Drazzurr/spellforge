/*
 * Tabletop Simulator "Saved Object" for a deck (Windows app only).
 *
 * The deck sheets and back go to Documents/Spellforge/Tabletop Simulator/<deck>/, and a
 * saved-object file that points at them goes to TTS's own Saves/Saved Objects/Spellforge/
 * folder, so the deck shows up in TTS under Objects > Saved Objects with every card named
 * (Nickname) and two-sided cards as one card with two states. File names carry a stamp so
 * TTS's image cache never shows an older version of a re-made deck.
 *
 * Format: https://kb.tabletopsimulator.com/custom-content/save-file-format
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function safeName(s) {
  return String(s || 'Deck').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').trim().slice(0, 80) || 'Deck';
}

/** TTS reads plain file paths written as file:/// URLs (spaces left as they are). */
function fileUrl(p) {
  const s = String(p).replace(/\\/g, '/');
  return s.startsWith('/') ? `file://${s}` : `file:///${s}`;
}

const guid = () => crypto.randomBytes(3).toString('hex');

/**
 * sheets: [{ url, cols, rows }] (deck key = index + 1), backUrl, cards: [{ name, id, back?: { name, id } }]
 * Card ids are deckKey * 100 + cell index, as TTS expects.
 */
function buildSavedObject({ name, sheets, backUrl, cards }) {
  const custom = {};
  sheets.forEach((s, i) => {
    custom[i + 1] = { FaceURL: s.url, BackURL: backUrl, NumWidth: s.cols, NumHeight: s.rows, BackIsHidden: true, UniqueBack: false, Type: 0 };
  });
  const transform = (y = 1) => ({ posX: 0, posY: y, posZ: 0, rotX: 0, rotY: 180, rotZ: 180, scaleX: 1, scaleY: 1, scaleZ: 1 });
  const card = (c) => {
    const key = Math.floor(c.id / 100);
    return {
      GUID: guid(),
      Name: 'Card',
      Transform: transform(),
      Nickname: c.name,
      Description: '',
      ColorDiffuse: { r: 0.713, g: 0.713, b: 0.713 },
      CardID: c.id,
      SidewaysCard: false,
      HideWhenFaceDown: true,
      CustomDeck: { [key]: custom[key] },
    };
  };
  const objects = cards.map((c) => {
    const o = card(c);
    if (c.back) o.States = { 2: card(c.back) };
    return o;
  });
  let state;
  if (objects.length === 1) state = { ...objects[0], Nickname: objects[0].Nickname };
  else {
    const used = {};
    for (const c of cards) {
      for (const id of [c.id, c.back?.id].filter((x) => x != null)) used[Math.floor(id / 100)] = custom[Math.floor(id / 100)];
    }
    state = {
      GUID: guid(),
      Name: 'DeckCustom',
      Transform: transform(),
      Nickname: name,
      Description: 'Made with Spellforge',
      ColorDiffuse: { r: 0.713, g: 0.713, b: 0.713 },
      HideWhenFaceDown: true,
      DeckIDs: cards.map((c) => c.id),
      CustomDeck: used,
      ContainedObjects: objects,
    };
  }
  return { SaveName: '', Date: '', VersionNumber: '', GameMode: '', GameType: '', GameComplexity: '', Tags: [], Gravity: 0.5, PlayArea: 0.5, Table: '', Sky: '', Note: '', TabStates: {}, LuaScript: '', LuaScriptState: '', XmlUI: '', ObjectStates: [state] };
}

/**
 * Writes the pictures and the saved object.
 * payload: { name, sheets: [{ bytes, cols, rows }], back: bytes, thumb: bytes|null, cards } or, for a whole
 * deck, { ..., object } (a saved object with sf-img:// placeholders) instead of cards.
 */
/** Swaps sf-img:// placeholders in a ready-made saved object for real addresses. */
function fillImages(object, urlOf) {
  return JSON.parse(JSON.stringify(object).replace(/"sf-img:\/\/(sheet\/(\d+)|back)"/g, (_, what, n) => JSON.stringify(n ? urlOf('sheet', Number(n)) : urlOf('back'))));
}

function writeSavedObject(documentsDir, payload) {
  const name = safeName(payload.name);
  const stamp = Date.now().toString(36);
  const imgDir = path.join(documentsDir, 'Spellforge', 'Tabletop Simulator', name);
  fs.mkdirSync(imgDir, { recursive: true });
  for (const f of fs.readdirSync(imgDir)) if (/\.(jpe?g|png)$/i.test(f)) fs.rmSync(path.join(imgDir, f), { force: true });
  const sheets = payload.sheets.map((s, i) => {
    const file = path.join(imgDir, `sheet ${i + 1} ${stamp}.jpg`);
    fs.writeFileSync(file, Buffer.from(s.bytes));
    return { url: fileUrl(file), cols: s.cols, rows: s.rows };
  });
  const backFile = path.join(imgDir, `back ${stamp}.jpg`);
  fs.writeFileSync(backFile, Buffer.from(payload.back));
  const ttsRoot = path.join(documentsDir, 'My Games', 'Tabletop Simulator');
  const ttsFound = fs.existsSync(ttsRoot);
  const objDir = path.join(ttsRoot, 'Saves', 'Saved Objects', 'Spellforge');
  fs.mkdirSync(objDir, { recursive: true });
  // A whole deck (piles for commander / deck / sideboard) comes ready-made from the page, with
  // sf-img://sheet/N and sf-img://back where the pictures go.
  const json = payload.object
    ? fillImages(payload.object, (what, n) => (what === 'back' ? fileUrl(backFile) : sheets[n - 1]?.url || ''))
    : buildSavedObject({ name: payload.name || name, sheets, backUrl: fileUrl(backFile), cards: payload.cards });
  const jsonPath = path.join(objDir, `${name}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(json, null, 2));
  if (payload.thumb) fs.writeFileSync(path.join(objDir, `${name}.png`), Buffer.from(payload.thumb));
  return { jsonPath, imgDir, ttsFound };
}

module.exports = { buildSavedObject, writeSavedObject, fillImages, fileUrl, safeName };
