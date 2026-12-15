/**
 * Dungeon layout (cards made with versionDungeon.js): room walls built from wall tiles, doorways with
 * arrows, a coloured wall texture, and one centred text box per room.
 *
 * The room plan lives only in the old engine's text area and is never saved with the card. When it
 * opens a saved dungeon it builds its built-in nine-room plan with black walls and replaces the card's
 * text boxes with the title plus one box per room (keeping the saved words of boxes with the same key).
 * `mode: 'load'` does exactly that. `mode: 'saved'` rebuilds the rooms from the saved room boxes
 * (doorways only when the plan is the built-in one) and keeps the saved text boxes.
 */
import { geometry, makeLayer, loadImages, usable, allUsable, layerCache } from './common.js';

const cache = layerCache(1);
const DIR = '/img/frames/dungeon/walls';
const DEFAULT_PLAN = '0,0,16,2,3,11\n0,2,8,4,1.5,5.5\n8,2,8,4,0.5,4.5\n0,6,5,5,1.5\n5,6,6,5,0.5,3.5\n11,6,5,5,1.5\n0,11,8,4,3\n8,11,8,4,3\n0,15,16,4,7';
const TITLE_BOX = { name: 'Title', text: '', x: 0.0854, y: 0.0522, width: 0.8292, height: 0.0543, oneLine: true, font: 'belerenbsc', size: 0.0381, color: 'white', align: 'center' };

/** Parses the room plan text the way the old engine does: x,y,width,height,door... (sizes minus one). */
export function parsePlan(plan) {
  return plan.replace(/ /g, '').split('\n').map((line) => line.split(',').map((v, i) => {
    let n = i >= 4 ? parseFloat(v) : parseInt(v, 10);
    if (i === 2 || i === 3) n -= 1;
    return n;
  }));
}

function roomBoxes(rooms, g) {
  const cell = g.h(0.0381);
  const ox = g.x(0.0734);
  const oy = g.y(0.1377);
  const out = {};
  rooms.forEach((r, idx) => {
    const n = idx + 1;
    let words = `Room ${n}{lns}{fontmplantin}{fontsize-8}Effect.`;
    if (r[3] < 3) words = words.replace('{lns}', '   ');
    out['dungeonRoom' + n] = {
      name: `Dungeon Room ${n}`, text: words,
      x: (ox + cell * (r[0] + 0.5)) / g.width, y: (oy + cell * (r[1] + 0.5)) / g.height,
      width: (cell * r[2]) / g.width, height: (cell * r[3]) / g.height,
      font: 'belerenb', size: 0.0324, align: 'center',
    };
  });
  return out;
}

/** Rooms read back from saved room boxes (inverse of roomBoxes), without doorways. */
function roomsFromBoxes(text, g) {
  const cell = g.h(0.0381);
  const ox = g.x(0.0734);
  const oy = g.y(0.1377);
  const rooms = [];
  for (let n = 1; text['dungeonRoom' + n]; n++) {
    const b = text['dungeonRoom' + n];
    rooms.push([
      Math.round((b.x * g.width - ox) / cell - 0.5), Math.round((b.y * g.height - oy) / cell - 0.5),
      Math.round((b.width * g.width) / cell), Math.round((b.height * g.height) / cell),
    ]);
  }
  return rooms;
}

export function dungeonState(card, mode = 'load') {
  const g = geometry(card);
  const saved = card.text || {};
  const defaults = parsePlan(DEFAULT_PLAN);
  let rooms = defaults;
  let text;
  if (mode === 'saved' && saved.dungeonRoom1) {
    const rebuilt = roomsFromBoxes(saved, g);
    const same = rebuilt.length === defaults.length && rebuilt.every((r, i) => r.every((v, k) => v === defaults[i][k]));
    rooms = same ? defaults : rebuilt;
    text = null; // keep the saved boxes
  } else {
    // The old engine's text-box replacement: title + one box per room, saved words kept by key.
    text = Object.assign({ title: Object.assign({}, TITLE_BOX) }, roomBoxes(rooms, g));
    for (const k of Object.keys(text)) {
      if (saved[k] && typeof saved[k] === 'object') text[k].text = saved[k].text;
    }
  }

  // Wall tiles: [tile name, x, y] in drawing order, then doorway cut-outs/tiles/arrows.
  const cell = g.h(0.0381);
  const ox = g.x(0.0734);
  const oy = g.y(0.1377);
  const tiles = [];
  for (const r of rooms) {
    tiles.push(['topleft', ox + cell * r[0], oy + cell * r[1]]);
    tiles.push(['topright', ox + cell * (r[0] + r[2]), oy + cell * r[1]]);
    tiles.push(['bottomleft', ox + cell * r[0], oy + cell * (r[1] + r[3])]);
    tiles.push(['bottomright', ox + cell * (r[0] + r[2]), oy + cell * (r[1] + r[3])]);
    for (let i = 1; i < r[2]; i++) {
      tiles.push(['top', ox + cell * (r[0] + i), oy + cell * r[1]]);
      tiles.push(['bottom', ox + cell * (r[0] + i), oy + cell * (r[1] + r[3])]);
    }
    for (let i = 1; i < r[3]; i++) {
      tiles.push(['left', ox + cell * r[0], oy + cell * (r[1] + i)]);
      tiles.push(['right', ox + cell * (r[0] + r[2]), oy + cell * (r[1] + i)]);
    }
  }
  const doors = [];
  const withEntrance = rooms.concat([[0, -2, 16, 1, 7]]);
  for (const r of withEntrance) {
    for (const d of r.slice(4)) {
      doors.push({
        x: ox + cell * (r[0] + d - 0.5), y: oy + cell * (r[1] + r[3]),
        arrow: r[1] !== -2 && r[1] + r[3] !== 18 ? [ox + cell * (r[0] + d + 0.5), oy + cell * (r[1] + r[3] + 0.5)] : null,
      });
    }
  }
  return {
    rooms, tiles, cell, doors, text, texture: 'B',
    draw: String(card.version == null ? '' : card.version).toLowerCase().includes('dungeon'),
  };
}

const TILE_NAMES = ['top', 'left', 'bottom', 'right', 'topright', 'topleft', 'bottomright', 'bottomleft', 'doorway', 'outer'];

async function drawDungeon(ctx, env, s) {
  const key = JSON.stringify([env.W, env.H, s.tiles, s.doors, s.cell, s.texture]);
  let layer = cache.get(env, key);
  if (!layer) {
    const paths = {};
    for (const t of TILE_NAMES) {
      paths['shape_' + t] = `${DIR}/shape/${t}.png`;
      paths['fx_' + t] = `${DIR}/fx/${t}.png`;
    }
    paths.arrow = `${DIR}/arrow.png`;
    paths.cutout = `${DIR}/doorway.png`;
    paths.texture = `${DIR}/textures/${s.texture.toLowerCase()}.png`;
    const img = await loadImages(env, paths);
    const draw = (c, im, ...args) => { if (usable(im)) c.drawImage(im, ...args); };

    layer = makeLayer(env);
    const fxLayer = makeLayer(env);
    const c = layer.getContext('2d');
    const f = fxLayer.getContext('2d');
    for (const [name, x, y] of s.tiles) {
      draw(c, img['shape_' + name], x, y, s.cell, s.cell);
      draw(f, img['fx_' + name], x, y, s.cell, s.cell);
    }
    draw(c, img.shape_outer, 0, 0, env.W, env.H);
    draw(f, img.fx_outer, 0, 0, env.W, env.H);
    for (const d of s.doors) {
      c.globalCompositeOperation = 'destination-out';
      f.globalCompositeOperation = 'destination-out';
      draw(c, img.cutout, d.x, d.y);
      draw(f, img.cutout, d.x, d.y);
      c.globalCompositeOperation = 'source-over';
      f.globalCompositeOperation = 'source-over';
      draw(c, img.shape_doorway, d.x, d.y);
      draw(f, img.fx_doorway, d.x, d.y);
      if (d.arrow) draw(f, img.arrow, d.arrow[0], d.arrow[1]);
    }
    c.globalCompositeOperation = 'source-in';
    draw(c, img.texture, 0, 0, env.W, env.H);
    c.globalCompositeOperation = 'source-over';
    c.drawImage(fxLayer, 0, 0, env.W, env.H);
    if (allUsable(img)) cache.set(env, key, layer);
  }
  ctx.drawImage(layer, 0, 0, env.W, env.H);
}

export function dungeonLayout(card, mode) {
  const s = dungeonState(card, mode);
  return {
    state: s,
    replaceText: s.text, // null: keep the saved text boxes
    afterWatermark: s.draw ? (ctx, env) => drawDungeon(ctx, env, s) : undefined,
  };
}

export const _test = { DEFAULT_PLAN, roomBoxes, roomsFromBoxes };
