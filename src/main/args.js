'use strict';
/** Command line flags shared by the app, the renderer CLI and the self test. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--render') out.render = next();
    else if (a === '--out' || a === '-o') out.out = next();
    else if (a === '--frame') out.frame = next();
    else if (a === '--cc-dir') out.ccDir = next();
    else if (a === '--user-data') out.userData = next();
    else if (a === '--cards-out') out.cardsOut = next();
    else if (a === '--jpeg') out.jpeg = true;
    else if (a === '--screenshot') out.screenshot = next();
    else if (a === '--selftest') out.selftest = true;
    else if (a === '--bench') out.bench = true;
    else if (a === '--library-dir') out.libraryDir = next();
  }
  return out;
}

module.exports = { parseArgs };
