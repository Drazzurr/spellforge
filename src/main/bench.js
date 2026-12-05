'use strict';
/**
 * Performance benchmark (npm run bench -- --cc-dir <folder>): drives the real
 * creator in a hidden window and reports how much drawing work common actions
 * cause and how long they take. Used to check that changes make the app faster.
 *
 * Counts real work, not calls: a full frame-layer redraw is counted when
 * Card Conjurer clears its frame canvas, a card redraw when it clears the card canvas.
 */
const zlib = require('node:zlib');
const { BrowserWindow } = require('electron');

/** A noisy RGB PNG (incompressible, like a real art scan) as a data: URL. */
function noisePng(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let seed = 12345;
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let i = 1; i <= w * 3; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      raw[row + i] = (seed >>> 16) & 0xff;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

// Installed in the page: counters for real drawing work and main-thread stalls.
const PROBE = `(() => {
  const c = { frames: 0, card: 0, text: 0, longTasks: 0, longMs: 0 };
  const wrap = (ctx, key) => { const f = ctx.clearRect.bind(ctx); ctx.clearRect = (...a) => { if (a[0] === 0 && a[1] === 0) c[key]++; return f(...a); }; };
  wrap(frameContext, 'frames');
  wrap(cardContext, 'card');
  wrap(textContext, 'text');
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) { c.longTasks++; c.longMs += e.duration; } }).observe({ type: 'longtask', buffered: false });
  } catch {}
  window.__bench = {
    reset() { for (const k in c) c[k] = 0; },
    read() { return { ...c, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null }; },
  };
})()`;

async function runBench({ ccDir, origin, preload }) {
  const out = (s) => process.stdout.write(`${s}\n`);
  if (!ccDir()) {
    out('Card Conjurer folder not found (pass --cc-dir)');
    return 2;
  }
  const win = new BrowserWindow({ show: false, width: 1400, height: 1000, webPreferences: { preload, contextIsolation: true, sandbox: false, backgroundThrottling: false } });
  const js = (code) => win.webContents.executeJavaScript(code);
  const t0 = Date.now();
  await win.loadURL(`${origin}/creator/?automation`);
  const deadline = Date.now() + 90000;
  while (!(await js('window.__spellforgeReady === true').catch(() => false))) {
    if (Date.now() > deadline) throw new Error('creator did not become ready');
    await new Promise((r) => setTimeout(r, 50));
  }
  const rows = [['startup (load to ready)', Date.now() - t0, null]];
  await js(PROBE);

  const step = async (label, code) => {
    await js('__bench.reset()');
    const start = Date.now();
    await js(code);
    await js('spellforge.whenIdle()');
    rows.push([label, Date.now() - start, await js('__bench.read()')]);
  };

  await step('apply preset: creature', `spellforge.applyPreset('creature')`);
  await step('apply preset: planeswalker', `spellforge.applyPreset('planeswalker')`);
  await step('apply preset: saga', `spellforge.applyPreset('saga')`);
  await step('apply preset: creature again', `spellforge.applyPreset('creature')`);
  await step(
    'type 12 characters into rules text',
    `(async () => {
      const ta = document.querySelector('#text-editor');
      for (const ch of 'Flying, haste') { ta.value += ch; ta.dispatchEvent(new Event('input', { bubbles: true })); textEdited(); await new Promise(r => setTimeout(r, 60)); }
    })()`,
  );
  const art = noisePng(1600, 1200);
  await step('upload 1600x1200 art', `new Promise(r => { uploadArt(${JSON.stringify(art)}, 'autoFit'); art.addEventListener('load', () => setTimeout(r, 50), { once: true }); })`);
  await step(
    '25 art nudges + undo snapshots',
    `(async () => {
      for (let i = 0; i < 25; i++) {
        const x = document.querySelector('#art-x'); x.value = Number(x.value) + 3; x.dispatchEvent(new Event('input', { bubbles: true })); artEdited();
        await new Promise(r => setTimeout(r, 750));
      }
    })()`,
  );
  await step('load saved card from library', `spellforge.loadCard(spellforge.getCard())`);
  await step('export PNG', `spellforge.exportPNG().then(u => u.length)`);

  out('');
  out('action                                   ms   frame-redraws  card-redraws  text-redraws  long-tasks(ms)  heap MB');
  for (const [label, ms, c] of rows) {
    out(`${label.padEnd(38)} ${String(ms).padStart(6)}   ${c ? String(c.frames).padStart(13) : ''.padStart(13)}  ${c ? String(c.card).padStart(12) : ''.padStart(12)}  ${c ? String(c.text).padStart(12) : ''.padStart(12)}  ${c ? `${c.longTasks} (${Math.round(c.longMs)})`.padStart(14) : ''.padStart(14)}  ${c?.heapMB ?? ''}`);
  }
  win.destroy();
  return 0;
}

module.exports = { runBench, noisePng };
