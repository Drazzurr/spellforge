'use strict';
/** Worker thread: decodes one reference/candidate pair, compares, writes the report's pictures. */
const fs = require('node:fs');
const { parentPort } = require('node:worker_threads');
const png = require('./png');
const { compare, thumbnail } = require('./diff');
const { judge } = require('./verdict');

parentPort.on('message', (task) => {
  try {
    const t = Date.now();
    const ref = png.decode(fs.readFileSync(task.ref));
    const cand = png.decode(fs.readFileSync(task.cand));
    const r = compare(ref, cand, { threshold: task.th.threshold, blobMinPixels: task.th.blobMinPixels, regions: task.regions, diffScale: task.pictures === false ? 0 : 5 });
    const verdict = judge(r, task.th);
    const pics = {};
    if (task.pictures !== false && (!verdict.pass || task.allPictures)) {
      fs.writeFileSync(task.pics.diff, png.encode(r.diffImage, { alpha: false }));
      fs.writeFileSync(task.pics.ref, png.encode(thumbnail(ref, 402), { alpha: false }));
      fs.writeFileSync(task.pics.cand, png.encode(thumbnail(cand, 402), { alpha: false }));
      pics.diff = task.pics.diff;
      pics.ref = task.pics.ref;
      pics.cand = task.pics.cand;
    }
    if (task.pictures !== false) {
      fs.writeFileSync(task.pics.small, png.encode(thumbnail(cand, 120), { alpha: false }));
      pics.small = task.pics.small;
    }
    delete r.diffImage;
    parentPort.postMessage({ key: task.key, result: r, verdict, pics, ms: Date.now() - t });
  } catch (e) {
    parentPort.postMessage({ key: task.key, error: e.message });
  }
});
