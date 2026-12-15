/**
 * Spellforge frame catalog (browser entry).
 *
 *  - buildCatalog / loadOrBuildCatalog: Spellforge's own frame catalog, built on the device from
 *    the downloaded Card Conjurer data files (evaluated as data in an isolated Worker);
 *  - applyFrameVersion: a pack's "Load Frame Version" applied to a card;
 *  - buildAutoFrame / autoFrameCard / frameStyleConfig: the 21 auto-frame styles;
 *  - cardFromScryfall / cardFromSpec / specToScryfall: card import.
 *
 * Node (tests, build scripts) uses ./node.js for the vm-sandbox evaluator.
 */
export { CATALOG_FORMAT, CATALOG_VERSION, BUILDER_VERSION, buildCatalog, frameThumb, parseGroupSelect } from './build.js';
export { createWorkerEvaluator } from './worker-host.js';
export {
  validateCatalog,
  catalogCacheKey,
  memoryStore,
  indexedDBStore,
  loadOrBuildCatalog,
  getPack,
  listGroups,
  packsForVersion,
  manaSymbolsFor,
  versionScriptDefaults,
  layersForFrame,
  inheritStretch,
} from './catalog.js';
export { applyFrameVersion, applyFrameVersionDetailed, fitArt, fitSetSymbol, fitWatermark, collectorInfoBoxes, lowerDefaultPT } from './frame-version.js';
export {
  autoFrameStyles,
  frameStyleConfig,
  frameProperties,
  buildAutoFrame,
  familyLayer,
  detectColors,
  autoFrameInputs,
  autoFrameCard,
  keptByStyle,
  isHandLayer,
} from './auto-frame.js';
export { settleLayoutData, applyPlaneswalkerInputs, applySagaInputs, sizeSagaChapters, applyClassInputs } from './layout-data.js';
export {
  curlyQuotes,
  colorsOf,
  specToScryfall,
  scryfallCardFromText,
  scryfallFaces,
  firstImportIndex,
  setSymbolPath,
  applyScryfallText,
  importRulesText,
  importFlavorText,
  newCard,
  cardFromScryfall,
  cardFromScryfallDetailed,
  cardFromSpec,
  cardFromSpecDetailed,
} from './scryfall.js';
