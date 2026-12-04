'use strict';
/**
 * Headless rendering: turns card specs (JSON) into PNGs using the real Card
 * Conjurer engine in a hidden window, so automated output is pixel-identical
 * to what the app shows. This is what lets Claude (or a script) make cards.
 *
 *   spellforge --render cards.json --out out/ [--frame M15Regular-1] [--cards-out out/]
 *
 * cards.json is one spec or an array of specs (see docs/card-spec.md), or
 * Card Conjurer card objects (anything with "frames" and "text").
 */
const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow } = require('electron');
const { parseArgs } = require('./args');

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };

/** Local art paths become data: URLs so the page can load them. */
function resolveArt(src, baseDir) {
  if (!src || /^(data:|https?:)/.test(src)) return src;
  const file = path.resolve(baseDir, src);
  const mime = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

function safeName(s) {
  return String(s || 'card').replace(/[<>:"/\\|?*\x00-\x1f{}]+/g, '').trim().slice(0, 100) || 'card';
}

async function runRender(args, { ccDir, origin, preload }) {
  const log = (...m) => process.stdout.write(m.join(' ') + '\n');
  if (!ccDir()) {
    log('error: Card Conjurer folder not found. Pass --cc-dir <folder> or set it up in the app first.');
    return 2;
  }
  const inputPath = path.resolve(args.render);
  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const items = Array.isArray(raw) ? raw : [raw];
  const many = items.length > 1;
  const outBase = path.resolve(args.out || (many ? 'rendered' : `${safeName(items[0].name)}.png`));
  if (many) fs.mkdirSync(outBase, { recursive: true });
  if (args.cardsOut) fs.mkdirSync(path.resolve(args.cardsOut), { recursive: true });

  const win = new BrowserWindow({
    show: false,
    width: 1400,
    height: 1000,
    webPreferences: { preload, contextIsolation: true, sandbox: false, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (e) => {
    if (process.env.SPELLFORGE_DEBUG) log('[page]', e.message);
  });
  await win.loadURL(`${origin}/creator/?automation`);
  await waitFor(win, 'window.__spellforgeReady === true', 60000);

  let failures = 0;
  for (const [i, item] of items.entries()) {
    const isCcCard = item && Array.isArray(item.frames) && item.text;
    const name = isCcCard ? item.text?.title?.text : item.name;
    try {
      let result;
      if (isCcCard) {
        result = await win.webContents.executeJavaScript(
          `spellforge.loadCard(${JSON.stringify(JSON.stringify(item))}).then(() => spellforge.exportPNG(${args.jpeg ? "{type:'image/jpeg',quality:0.92}" : ''})).then(png => ({ png, card: spellforge.getCard() }))`,
        );
      } else {
        const spec = { ...item, art: resolveArt(item.art?.src || item.art, path.dirname(inputPath)) };
        const frame = item.frame || args.frame || 'M15Regular-1';
        result = await win.webContents.executeJavaScript(
          `spellforge.importSpec(${JSON.stringify(spec)}, { frame: ${JSON.stringify(frame)} }).then(card => spellforge.exportPNG(${args.jpeg ? "{type:'image/jpeg',quality:0.92}" : ''}).then(png => ({ png, card })))`,
        );
      }
      if (process.env.SPELLFORGE_DEBUG) log('[debug]', await win.webContents.executeJavaScript(`JSON.stringify({src: art.src.slice(0, 40), w: art.naturalWidth, zoom: card.artZoom, x: card.artX, y: card.artY, artSource: String(card.artSource).slice(0, 40)})`));
      const ext = args.jpeg ? '.jpg' : '.png';
      const file = many ? path.join(outBase, `${String(i + 1).padStart(3, '0')}-${safeName(name)}${ext}`) : outBase;
      fs.writeFileSync(file, Buffer.from(result.png.split(',')[1], 'base64'));
      if (args.cardsOut) {
        const cardFile = path.join(path.resolve(args.cardsOut), `${safeName(name)}.sfcard`);
        fs.writeFileSync(cardFile, JSON.stringify({ format: 'spellforge-card', version: 1, savedAt: new Date().toISOString(), engine: { name: 'cardconjurer' }, card: result.card }, null, 2));
      }
      log(`ok  ${file}`);
    } catch (err) {
      failures++;
      log(`err ${name || `#${i + 1}`}: ${err.message || err}`);
    }
  }
  win.destroy();
  return failures ? 1 : 0;
}

async function waitFor(win, expr, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await win.webContents.executeJavaScript(`Boolean(${expr})`).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for: ${expr}`);
}

module.exports = { parseArgs, runRender, resolveArt };

/**
 * End-to-end self test (npm run selftest): drives the real app in a hidden window
 * and checks the bridge, the file-backed library, undo, and PNG export.
 */
async function runSelfTest({ ccDir, origin, preload, libraryDir }) {
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}\n`);
  };
  if (!ccDir()) {
    process.stdout.write('FAIL Card Conjurer folder not found (pass --cc-dir)\n');
    return 2;
  }
  const win = new BrowserWindow({ show: false, width: 1400, height: 1000, webPreferences: { preload, contextIsolation: true, sandbox: false, backgroundThrottling: false } });
  await win.loadURL(`${origin}/creator/?automation`);
  await waitFor(win, 'window.__spellforgeReady === true', 60000);
  const js = (code) => win.webContents.executeJavaScript(code);
  check('bridge loaded', await js('typeof spellforge === "object" && spellforge.version === 1'));

  await js(`spellforge.importSpec({ name: 'Selftest Golem', manaCost: '{3}', typeLine: 'Artifact Creature — Golem', rules: 'Vigilance', power: '3', toughness: '3' }, { frame: 'M15Regular-1' })`);
  check('import spec sets title', (await js('card.text.title.text')) === 'Selftest Golem');
  check('auto frame added frames', (await js('card.frames.length')) > 0);

  // Card Conjurer's own save path, redirected to the library folder.
  await js(`saveCard({ key: 'Selftest Golem', data: spellforge.getCard() })`);
  const file = path.join(libraryDir, 'cards', 'Selftest-Golem.json');
  check('saveCard writes a library file', fs.existsSync(file), file);
  check('cardKeys lists the card', (await js(`JSON.parse(localStorage.getItem('cardKeys')).includes('Selftest Golem')`)) === true);
  check('settings stay in real localStorage', (await js(`localStorage.setItem('sf-test-setting','1'); localStorage.getItem('sf-test-setting') === '1'`)) === true);

  await js(`card.text.title.text = 'Changed Name'; textEdited && textEdited();`);
  await js(`spellforge.loadCard(localStorage.getItem('Selftest Golem'))`);
  check('reload from library restores card', (await js('card.text.title.text')) === 'Selftest Golem');

  const presetIds = await js('spellforge.presets().then(p => p.map(x => x.id))');
  check('card-type presets load', Array.isArray(presetIds) && presetIds.length >= 25, `${presetIds.length} types`);
  await js(`spellforge.applyPreset('planeswalker')`);
  check('planeswalker preset applies', (await js('card.version')) === 'planeswalkerRegular' && (await js('card.text.title.text')) === 'Kaela, Storm Herald');
  await js(`spellforge.loadCard(localStorage.getItem('Selftest Golem'))`);

  const png = await js('spellforge.exportPNG()');
  check('export PNG', typeof png === 'string' && png.startsWith('data:image/png') && png.length > 100000, `${Math.round(png.length / 1024)} KB`);

  // Library pictures (gallery) and the Tabletop Simulator exporter.
  await js(`spellforge.thumbnail().then((t) => spellforgeHost.librarySetThumb('Selftest Golem', t))`);
  check('library picture saved', fs.existsSync(path.join(libraryDir, 'thumbs', 'Selftest-Golem.jpg')));
  check('library list has the picture', (await js(`spellforge.libraryList().then((r) => r.some((x) => x.key === 'Selftest Golem' && String(x.thumb).startsWith('data:image/jpeg')))`)) === true);
  check('Tabletop Simulator exporter loaded', (await js(`typeof spellforgeTTS === 'object' && JSON.stringify(spellforgeTTS.grid(69))`)) === '{"cols":10,"rows":7}');
  check('sets loaded', (await js(`typeof spellforgeSets === 'object' && spellforgeSets.numberText({ showTotal: true }, 7, 120)`)) === '007/120');
  check('print PDF writer', (await js(`new TextDecoder().decode(spellforgeTTS.buildPdf([], [], [215.9, 279.4], true).slice(0, 8))`)) === '%PDF-1.4');
  check('deck list parser', (await js(`typeof spellforgeDecks === 'object' && JSON.stringify(spellforgeDecks.parse('4 Lightning Bolt\\n1 Sol Ring (CMR) 263').map((e) => [e.count, e.set]))`)) === '[[4,""],[1,"cmr"]]');
  check('TTS saved objects available', (await js(`typeof spellforgeHost.ttsSaveObject === 'function'`)) === true);
  await js(`spellforge.importScryfall([{ object: 'card', layout: 'normal', lang: 'en', name: 'Selftest Bolt', mana_cost: '{R}', type_line: 'Instant', oracle_text: 'Selftest Bolt deals 3 damage to any target.', colors: ['R'], color_identity: ['R'], set: 'm11', rarity: 'common', collector_number: '149', artist: 'Nobody' }])`);
  check('real card import builds a card', (await js(`[card.text.title.text, card.text.type.text, card.frames.some((f) => /Red/.test(f.name))].join('|')`)) === 'Selftest Bolt|Instant|true');
  await js(`spellforge.applyPreset('battle')`);
  check('battle preview is landscape', (await js('previewCanvas.width > previewCanvas.height && cardCanvas.width > cardCanvas.height')) === true);
  await js(`spellforge.loadCard(localStorage.getItem('Selftest Golem'))`);

  // A second save of the same key (what File > Save does; CC's own button would ask to confirm first).
  await js(`localStorage.setItem('Selftest Golem', JSON.stringify(spellforge.getCard()))`);
  check('re-save keeps a history copy', fs.readdirSync(path.join(libraryDir, 'history', 'Selftest-Golem')).length >= 1);
  await js(`localStorage.removeItem('Selftest Golem')`);
  check('delete moves card to trash', !fs.existsSync(file) && fs.readdirSync(path.join(libraryDir, 'trash')).length >= 1);

  win.destroy();
  return results.every((r) => r.ok) ? 0 : 1;
}

module.exports.runSelfTest = runSelfTest;
