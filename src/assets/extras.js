'use strict';
/**
 * Extra card assets that Card Conjurer does not ship, gathered from openly licensed
 * community projects. Like Card Conjurer itself, none of these files are stored in this
 * repository or the installers: both apps download each file the first time it is used,
 * from the pinned upstream address below, and keep it for offline use.
 *
 * The apps serve them under /sfx/<source>/<path>:
 *   desktop: src/main/protocol.js (cached in <userData>/extras/)
 *   phone:   web/src/sw.js (cached in the "sf-extras" cache)
 *
 * Sources, licenses and what was checked are listed in docs/ASSETS.md.
 * This file runs in Node (main process, build script) and in the page (bridge.js reads
 * the watermark list from /sfx/catalog.json), so it has no dependencies.
 */
(function (root) {
  const VECTORS_REF = 'a20afbac45c947cb69b2fecf52b7c6dd32d0536f'; // Investigamer/mtg-vectors, 2026-12-04
  const KEYRUNE_VERSION = '3.19.0'; // andrewgioia/keyrune
  const KEYRUNE_REF = '256add455a043462f7b2bfa224ca71bfc66b62ab';
  // Scryfall's copy of the standard Magic card back (card_back_id used by almost every card).
  const BACK_ID = '0aeebaf5-8c7d-4636-9e82-8c27447861f7';

  const SOURCES = {
    vectors: {
      title: 'mtg-vectors (Investigamer)',
      license: 'MPL-2.0; the symbols themselves are Wizards of the Coast trademarks',
      home: 'https://github.com/Investigamer/mtg-vectors',
      mirrors: [`https://raw.githubusercontent.com/Investigamer/mtg-vectors/${VECTORS_REF}/`, `https://cdn.jsdelivr.net/gh/Investigamer/mtg-vectors@${VECTORS_REF}/`],
    },
    keyrune: {
      title: 'Keyrune (Andrew Gioia)',
      license: 'Icons GPL-3.0, font SIL OFL 1.1; the symbols are Wizards of the Coast trademarks',
      home: 'https://github.com/andrewgioia/keyrune',
      mirrors: [`https://cdn.jsdelivr.net/npm/keyrune@${KEYRUNE_VERSION}/`, `https://raw.githubusercontent.com/andrewgioia/keyrune/${KEYRUNE_REF}/`],
    },
    back: {
      title: 'Magic card back (Scryfall image CDN)',
      license: 'Wizards of the Coast; used under the WotC Fan Content Policy and Scryfall image guidelines, personal non-commercial use',
      home: 'https://scryfall.com/docs/api/images',
      files: {
        'magic.png': [`https://backs.scryfall.io/png/${BACK_ID[0]}/${BACK_ID[1]}/${BACK_ID}.png`, `https://backs.scryfall.io/large/${BACK_ID[0]}/${BACK_ID[1]}/${BACK_ID}.jpg`],
      },
    },
  };

  const WM = 'svg/optimized/watermark/';
  const wm = (name, file) => [name, `/sfx/vectors/${WM}${file}`];
  // Only watermarks Card Conjurer's own menu does not already have (guilds, clans, colleges,
  // families, factions, Avatar nations, Phyrexian, Mirran, planeswalker... are there already).
  const WATERMARKS = [
    { group: 'Basic lands', items: [wm('Plains', 'plains.svg'), wm('Island', 'island.svg'), wm('Swamp', 'swamp.svg'), wm('Mountain', 'mountain.svg'), wm('Forest', 'forest.svg'), wm('Wastes', 'wastes.svg')] },
    {
      group: 'Magic and Wizards',
      items: [wm('Color Pie', 'colorpie.svg'), wm('Magic', 'mtg.svg'), wm('Magic 10th Anniversary', 'mtg10.svg'), wm('Magic 15th Anniversary', 'mtg15.svg'), wm('Wizards of the Coast', 'wotc.svg'), wm('Tarkir', 'tarkir.svg'), wm('Conspiracy', 'conspiracy.svg')],
    },
    {
      group: 'Events and promos',
      items: [
        wm('MTG Arena', 'arena.svg'),
        wm('Friday Night Magic', 'fnm.svg'),
        wm('Pro Tour', 'protour.svg'),
        wm('Grand Prix (2011)', 'grandprix2011.svg'),
        wm('Grand Prix (2018)', 'grandprix2018.svg'),
        wm('Wizards Play Network', 'wpn.svg'),
        wm('Magic Players Rewards', 'mps.svg'),
        wm('Judge Academy', 'judgeacademy.svg'),
        wm('Junior Series', 'junior.svg'),
        wm('Junior Series APAC', 'juniorapac.svg'),
        wm('Junior Series Europe', 'junioreurope.svg'),
        wm('Japan Junior', 'japanjunior.svg'),
        wm('Scholarship Series', 'scholarship.svg'),
      ],
    },
    { group: "Hero's Path", items: ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'S'].map((n) => wm(`Hero's Path ${n}`, `herospath/${n}.svg`)) },
    { group: 'Crossovers', items: [wm('Dungeons & Dragons', 'd&d.svg'), wm('Transformers', 'transformers.svg'), wm('Nerf', 'nerf.svg'), wm('CoroCoro', 'corocoro.svg'), wm('Dengeki Maoh', 'dengekimaoh.svg')] },
    {
      group: 'Un-sets flavor',
      items: ['Aesthetic Consultation', 'Farewell to Arms', 'Monkey Monkey Monkey', 'Mox Lotus', 'My First Tome', 'Shoe Tree', 'Sorry', 'When Fluffy Bunnies Attack'].map((n) => wm(n, `flavor/${n}.svg`)),
    },
    {
      group: 'Cutie marks',
      items: [['Apples', 'apples'], ['Balloons', 'balloons'], ['Butterflies', 'butterflies'], ['Gems', 'gems'], ['Rainbow', 'rainbow'], ['Sparkle', 'sparkle'], ['Waning Moon', 'waningmoon'], ['Waxing Moon', 'waxingmoon']].map(([n, f]) => wm(n, `cutiemark/${f}.svg`)),
    },
  ];

  const MAGIC_BACK = '/sfx/back/magic.png';
  // Card Conjurer loads set-code watermarks from this unpinned CDN address; both apps serve
  // it from the pinned, cached copy instead (works offline after the first use).
  const KEYRUNE_CDN = /^https:\/\/cdn\.jsdelivr\.net\/npm\/keyrune(?:@[^/]+)?\/(svg\/[^?#]+\.svg)$/;

  /** Upstream addresses to try, in order, for "sfx/<source>/<path>" (no leading slash). Empty if unknown. */
  function urlsFor(rel) {
    const m = /^sfx\/([a-z]+)\/(.+)$/.exec(rel);
    if (!m || m[2].split('/').some((p) => p === '..' || p === '')) return [];
    const src = SOURCES[m[1]];
    if (!src) return [];
    if (src.files) return src.files[m[2]] || [];
    const enc = m[2].split('/').map(encodeURIComponent).join('/');
    return src.mirrors.map((base) => base + enc);
  }

  const catalog = () => ({ watermarks: WATERMARKS, magicBack: MAGIC_BACK });
  const api = { SOURCES, WATERMARKS, MAGIC_BACK, KEYRUNE_CDN, urlsFor, catalog };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SpellforgeExtras = api;
})(typeof self !== 'undefined' ? self : this);
