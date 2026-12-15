'use strict';
/**
 * Development comparison: old engine (Card Conjurer) vs the new engine, card by card.
 * Usage: node engine/dev/compare.js --cc-dir <cc folder> --cards <file> --out <dir> [--only id,id] [--new-only] [--ref-cache <dir>]
 * <file>: a presets.json ({presets:[{id,card}]}), an array of card objects, an array of {key,data},
 *         or a folder of .json/.sfcard files.
 * Prints one line per card: id, % of pixels that differ by more than 8/255 in any channel, max delta.
 */
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('./server');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : def;
}

function loadCards(file) {
  const out = [];
  const add = (id, card) => {
    if (card && card.card && card.format) card = card.card;
    if (card && typeof card === 'object' && Array.isArray(card.frames)) {
      out.push({ id, card });
      if (card.sfDFC && card.sfDFC.other && Array.isArray(card.sfDFC.other.frames)) out.push({ id: id + '#back', card: card.sfDFC.other });
    }
  };
  if (fs.statSync(file).isDirectory()) {
    for (const f of fs.readdirSync(file).sort()) if (/\.(json|sfcard)$/.test(f)) add(f.replace(/\.(json|sfcard)$/, ''), JSON.parse(fs.readFileSync(path.join(file, f), 'utf8')));
    return out;
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data && Array.isArray(data.presets)) data.presets.forEach((p) => add(p.id, p.card));
  else if (Array.isArray(data)) data.forEach((c, i) => (c && c.key && c.data ? add(c.key, c.data) : add(String(i), c)));
  else add(path.basename(file), data);
  return out;
}

async function main() {
  const { chromium } = require(require.resolve('playwright', { paths: [process.cwd(), '/opt/node22/lib/node_modules'] }));
  const ccDir = path.resolve(arg('--cc-dir'));
  const outDir = path.resolve(arg('--out', 'out/compare'));
  const only = arg('--only') ? new Set(arg('--only').split(',')) : null;
  const refCache = arg('--ref-cache') ? path.resolve(arg('--ref-cache')) : null;
  const newOnly = process.argv.includes('--new-only');
  const refOnly = process.argv.includes('--ref-only');
  fs.mkdirSync(outDir, { recursive: true });
  const cards = loadCards(path.resolve(arg('--cards'))).filter((c) => !only || only.has(c.id));

  const server = createServer(ccDir);
  await new Promise((r) => server.listen(0, r));
  const origin = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });

  const fresh = async (url, readyExpr) => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => process.env.DEBUG && console.error('[page]', url, e.message));
    await p.goto(url);
    await p.waitForFunction(readyExpr, null, { timeout: 120000 });
    return p;
  };
  let ref = newOnly ? null : await fresh(`${origin}/__ref/`, 'typeof loadCard === "function" && typeof drawCard === "function" && document.readyState === "complete"');
  let neu = refOnly ? null : await fresh(`${origin}/__sf/engine/dev/render.html`, 'window.__engineReady === true');

  const results = [];
  for (const { id, card } of cards) {
    const safe = id.replace(/[^\w.#-]+/g, '_');
    let refPng = refCache && fs.existsSync(path.join(refCache, `${safe}.png`)) ? fs.readFileSync(path.join(refCache, `${safe}.png`)).toString('base64') : null;
    if (!refPng && ref) {
      try {
        refPng = await ref.evaluate(async (json) => {
          localStorage.setItem('__devref__', json);
          await loadCard('__devref__');
          const sig = () => { const c = document.getElementById('cardCanvas') || window.cardCanvas; return c.toDataURL('image/png'); };
          await (document.fonts ? document.fonts.ready : Promise.resolve());
          let last = '', same = 0;
          for (let i = 0; i < 120 && same < 4; i++) {
            await new Promise((r) => setTimeout(r, 250));
            const s = sig();
            same = s === last ? same + 1 : 0;
            last = s;
          }
          return last.split(',')[1];
        }, JSON.stringify(card));
        if (refCache) { fs.mkdirSync(refCache, { recursive: true }); fs.writeFileSync(path.join(refCache, `${safe}.png`), Buffer.from(refPng, 'base64')); }
      } catch (e) {
        console.error(`${id}: old engine failed: ${e.message}`);
        ref = await fresh(`${origin}/__ref/`, 'typeof loadCard === "function" && document.readyState === "complete"');
      }
    }
    let newPng = null, warnings = [];
    if (neu) try {
      const r = await neu.evaluate((json) => window.renderCard(json), JSON.stringify(card));
      newPng = r.png.split(',')[1];
      warnings = r.warnings;
    } catch (e) {
      console.error(`${id}: new engine failed: ${e.message.split('\n')[0]}`);
      neu = await fresh(`${origin}/__sf/engine/dev/render.html`, 'window.__engineReady === true');
    }
    if (newPng) fs.writeFileSync(path.join(outDir, `${safe}.new.png`), Buffer.from(newPng, 'base64'));
    if (refPng) fs.writeFileSync(path.join(outDir, `${safe}.ref.png`), Buffer.from(refPng, 'base64'));
    if (refPng && newPng && neu) {
      const d = await neu.evaluate(async ([a, b]) => {
        const load = (s) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + s; });
        const [ia, ib] = await Promise.all([load(a), load(b)]);
        const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
        const ca = new OffscreenCanvas(w, h).getContext('2d'); ca.drawImage(ia, 0, 0);
        const cb = new OffscreenCanvas(w, h).getContext('2d'); cb.drawImage(ib, 0, 0);
        const da = ca.getImageData(0, 0, w, h).data, db = cb.getImageData(0, 0, w, h).data;
        const out = new OffscreenCanvas(w, h); const co = out.getContext('2d'); const od = co.createImageData(w, h);
        let diff = 0, max = 0;
        for (let i = 0; i < da.length; i += 4) {
          const m = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
          if (m > max) max = m;
          if (m > 8) { diff++; od.data[i] = 255; od.data[i + 3] = 255; } else { od.data[i] = od.data[i + 1] = od.data[i + 2] = (da[i] + da[i + 1] + da[i + 2]) / 9; od.data[i + 3] = 255; }
        }
        co.putImageData(od, 0, 0);
        const blob = await out.convertToBlob({ type: 'image/png' });
        const buf = new Uint8Array(await blob.arrayBuffer());
        let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        return { pct: (100 * diff) / (w * h), max, size: [ia.width, ia.height, ib.width, ib.height], png: btoa(bin) };
      }, [refPng, newPng]);
      fs.writeFileSync(path.join(outDir, `${safe}.diff.png`), Buffer.from(d.png, 'base64'));
      results.push({ id, pct: +d.pct.toFixed(3), max: d.max, size: d.size, warnings });
      console.log(`${id.padEnd(40)} ${d.pct.toFixed(3).padStart(8)}%  max ${String(d.max).padStart(3)}${d.size[0] !== d.size[2] || d.size[1] !== d.size[3] ? '  SIZE ' + d.size.join('x') : ''}${warnings.length ? '  warn ' + warnings.length : ''}`);
    } else results.push({ id, pct: null, error: !newPng ? 'new failed' : 'ref failed' });
  }
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  const ok = results.filter((r) => r.pct != null);
  if (ok.length) console.log(`\n${ok.length} compared; mean ${(ok.reduce((a, r) => a + r.pct, 0) / ok.length).toFixed(3)}%; under 0.5%: ${ok.filter((r) => r.pct < 0.5).length}`);
  await browser.close();
  server.close();
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { loadCards };
