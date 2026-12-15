/**
 * QR code layout (cards made with versionQRCode.js, e.g. the custom deck cover).
 *
 * The old engine never saves the address typed into its QR tab, and on opening a saved card it resets
 * card.qrCode to its placeholder (https://cardconjurer.com/) without drawing anything. So with
 * `mode: 'load'` nothing is drawn, as there. With `mode: 'saved'` a code is drawn when card.qrCode.url
 * holds a real address (not the placeholder), placed and styled the way the old QR tab draws it: the
 * code is drawn at `size` (fraction of card height) with `padding`, trimmed to its visible pixels, and
 * stretched into a size x size square at (x * width, y * height) (the old tab ignores margins here).
 */
import { geometry, makeCanvas, layerCache } from './common.js';
import { encodeQR } from './qr-encode.js';

export const PLACEHOLDER_URL = 'https://cardconjurer.com/';
const cache = layerCache(1);

function num(v, d) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : d;
}

export function qrState(card, mode = 'load') {
  const version = card.version == null ? '' : String(card.version);
  if (mode !== 'saved') return null;
  const q = card.qrCode;
  if (!q || typeof q.url !== 'string' || !q.url.trim() || q.url === PLACEHOLDER_URL) return null;
  if (!version.toLowerCase().includes('qrcode')) return null;
  const g = geometry(card);
  return {
    url: q.url,
    level: typeof q.level === 'string' ? q.level.toUpperCase() : 'L',
    size: g.h(num(q.size, 0.2)),
    padding: g.h(num(q.padding, 0)),
    x: g.w(num(q.x, 0.36)),
    y: g.h(num(q.y, 0.73)),
    fg: q.fgColor || '#fff',
    fgAlpha: num(q.fgAlpha, 1),
    bg: q.bgColor || '#000',
    bgAlpha: num(q.bgAlpha, 0),
  };
}

/** Renders the code the way QRious lays it out, then trims it to its visible pixels. */
function renderCode(env, s) {
  const code = encodeQR(s.url, s.level);
  if (!code || s.size <= 0) return null;
  const n = code.size;
  const module = Math.max(1, Math.floor((s.size - 2 * s.padding) / n));
  const off = s.padding;
  const full = makeCanvas(env, s.size, s.size);
  const c = full.getContext('2d');
  if (s.bgAlpha > 0) {
    c.globalAlpha = s.bgAlpha;
    c.fillStyle = s.bg;
    c.fillRect(0, 0, s.size, s.size);
  }
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  if (s.fgAlpha > 0) {
    c.globalAlpha = s.fgAlpha;
    c.fillStyle = s.fg;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (!code.modules[y * n + x]) continue;
        c.fillRect(off + x * module, off + y * module, module, module);
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  // Visible area: the whole canvas when there is a background, else the dark modules.
  let box;
  if (s.bgAlpha > 0) box = [0, 0, s.size, s.size];
  else if (maxX >= 0) {
    const x0 = Math.max(0, off + minX * module);
    const y0 = Math.max(0, off + minY * module);
    const x1 = Math.min(s.size, off + (maxX + 1) * module);
    const y1 = Math.min(s.size, off + (maxY + 1) * module);
    if (x1 <= x0 || y1 <= y0) return null;
    box = [x0, y0, x1 - x0, y1 - y0];
  } else return null;
  const cropped = makeCanvas(env, box[2], box[3]);
  cropped.getContext('2d').drawImage(full, box[0], box[1], box[2], box[3], 0, 0, box[2], box[3]);
  return cropped;
}

async function drawQR(ctx, env, s) {
  const key = JSON.stringify([env.W, env.H, s]);
  let layer = cache.get(env, key);
  if (layer === undefined) {
    const code = renderCode(env, s);
    if (code) {
      layer = makeCanvas(env, env.W, env.H);
      layer.getContext('2d').drawImage(code, s.x, s.y, s.size, s.size);
    } else layer = null;
    cache.set(env, key, layer);
  }
  if (layer) ctx.drawImage(layer, 0, 0, env.W, env.H);
}

export function qrLayout(card, mode) {
  const s = qrState(card, mode);
  if (!s) return null;
  return { state: s, afterFrames: (ctx, env) => drawQR(ctx, env, s) };
}
