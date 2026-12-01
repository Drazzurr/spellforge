import type { Ctx, RenderEnv, CanvasLike } from '../env.ts';
import type { BorderColor, FrameColor } from '../spec.ts';
import { M15, CARD_W, CARD_H, type Box } from '../layout.ts';

/**
 * The built-in "Modern" frame: an original, procedurally drawn frame that follows
 * the modern card layout. No external images are needed, so it works offline and
 * can be redistributed freely.
 */

type C = Exclude<FrameColor, 'auto'>;

interface Palette {
  frame: string; // main frame colour
  frameDark: string; // shading
  frameLight: string; // highlight
  bar: string; // title/type bar fill
  barDark: string;
  box: string; // text box parchment
  pin: string; // pinline
}

export const PALETTES: Record<C, Palette> = {
  W: { frame: '#e8e1c6', frameDark: '#b3a57c', frameLight: '#fbf8ea', bar: '#f6f2e3', barDark: '#d6cdb2', box: '#f4efe0', pin: '#cbbd8f' },
  U: { frame: '#1a74bd', frameDark: '#0b3f6d', frameLight: '#5db3ea', bar: '#dbe8f2', barDark: '#a8bfd2', box: '#e0ebf4', pin: '#0a68b2' },
  B: { frame: '#3a3534', frameDark: '#141212', frameLight: '#6b6362', bar: '#d6cfcb', barDark: '#a39893', box: '#dcd6d3', pin: '#5b524f' },
  R: { frame: '#d6452a', frameDark: '#86200f', frameLight: '#f58a64', bar: '#f4ddd1', barDark: '#d6a995', box: '#f5e2d8', pin: '#c63a20' },
  G: { frame: '#1c7a49', frameDark: '#0b3f24', frameLight: '#57b37d', bar: '#dbe6d6', barDark: '#a9c0a0', box: '#e0eadb', pin: '#16693d' },
  M: { frame: '#dcb54b', frameDark: '#8d6a18', frameLight: '#f6e08d', bar: '#f5ebc8', barDark: '#d9c48a', box: '#f6eed5', pin: '#c49b30' },
  A: { frame: '#a2adb4', frameDark: '#5b666d', frameLight: '#d9e1e5', bar: '#e4e8ea', barDark: '#b6bfc4', box: '#e8ecee', pin: '#7e8b93' },
  L: { frame: '#8f7a62', frameDark: '#4f4031', frameLight: '#c4ad8f', bar: '#e9e1d4', barDark: '#bfb09b', box: '#eee7dc', pin: '#6f5d48' },
  C: { frame: '#bdb7b2', frameDark: '#7a746f', frameLight: '#e4e0dc', bar: '#ebe8e5', barDark: '#c3beb9', box: '#efedea', pin: '#9d9690' },
  V: { frame: '#8d6a48', frameDark: '#4a321c', frameLight: '#c39b70', bar: '#eadfd1', barDark: '#c3ae95', box: '#f0e7dc', pin: '#6d4e31' },
};

const BORDER: Record<BorderColor, string> = { black: '#090909', white: '#f2f0ea', silver: '#a9adb1', gold: '#b8953f' };

let noiseCanvas: CanvasLike | null = null;
function noise(env: RenderEnv): CanvasLike {
  if (noiseCanvas) return noiseCanvas;
  const size = 256;
  const c = env.createCanvas(size, size);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  let seed = 1337;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < size * size; i++) {
    const v = Math.floor(rnd() * 255);
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  noiseCanvas = c;
  return c;
}

function texture(ctx: Ctx, env: RenderEnv, path: () => void, alpha: number) {
  const pat = ctx.createPattern(noise(env) as unknown as CanvasImageSource, 'repeat');
  if (!pat) return;
  ctx.save();
  path();
  ctx.clip();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = 'overlay';
  ctx.fillStyle = pat;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.restore();
}

function roundRect(ctx: Ctx, b: Box, r: number) {
  const { x, y, w, h } = b;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** A title/type bar: slightly bevelled capsule with dark outline and pinline. */
function bar(ctx: Ctx, env: RenderEnv, b: Box, p: Palette) {
  const r = b.h * 0.22;
  // outer pinline
  ctx.fillStyle = p.pin;
  roundRect(ctx, { x: b.x - 4, y: b.y - 4, w: b.w + 8, h: b.h + 8 }, r + 4);
  ctx.fill();
  ctx.fillStyle = '#0b0b0b';
  roundRect(ctx, b, r);
  ctx.fill();
  const inner = { x: b.x + 4, y: b.y + 4, w: b.w - 8, h: b.h - 9 };
  const g = ctx.createLinearGradient(0, inner.y, 0, inner.y + inner.h);
  g.addColorStop(0, p.bar);
  g.addColorStop(0.55, p.bar);
  g.addColorStop(1, p.barDark);
  ctx.fillStyle = g;
  roundRect(ctx, inner, r * 0.8);
  ctx.fill();
  // top highlight
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(inner.x + r, inner.y + 2);
  ctx.lineTo(inner.x + inner.w - r, inner.y + 2);
  ctx.stroke();
  texture(ctx, env, () => roundRect(ctx, inner, r * 0.8), 0.12);
}

function panelPath(ctx: Ctx) {
  const b = M15.panel;
  const r = 26;
  ctx.beginPath();
  ctx.moveTo(b.x + r, b.y);
  ctx.lineTo(b.x + b.w - r, b.y);
  ctx.quadraticCurveTo(b.x + b.w, b.y, b.x + b.w, b.y + r);
  ctx.lineTo(b.x + b.w, b.y + b.h - r * 1.6);
  ctx.quadraticCurveTo(b.x + b.w, b.y + b.h, b.x + b.w - r * 1.6, b.y + b.h);
  ctx.lineTo(b.x + r * 1.6, b.y + b.h);
  ctx.quadraticCurveTo(b.x, b.y + b.h, b.x, b.y + b.h - r * 1.6);
  ctx.lineTo(b.x, b.y + r);
  ctx.quadraticCurveTo(b.x, b.y, b.x + r, b.y);
  ctx.closePath();
}

export interface ModernLayerOptions {
  color: C;
  legendary: boolean;
  showPT: boolean;
  ptColor: C;
}

/** Draws the border (black etc). Separate so split frames share one border. */
export function drawBorder(ctx: Ctx, border: BorderColor) {
  ctx.fillStyle = BORDER[border];
  ctx.fillRect(0, 0, CARD_W, CARD_H);
}

/** Draws one colour layer of the frame (everything except art, text and border). */
export function drawModernLayer(ctx: Ctx, env: RenderEnv, o: ModernLayerOptions) {
  const p = PALETTES[o.color];

  // Frame panel with metallic vertical shading and texture.
  const pg = ctx.createLinearGradient(M15.panel.x, 0, M15.panel.x + M15.panel.w, 0);
  pg.addColorStop(0, p.frameDark);
  pg.addColorStop(0.025, p.frameLight);
  pg.addColorStop(0.07, p.frame);
  pg.addColorStop(0.5, p.frame);
  pg.addColorStop(0.93, p.frame);
  pg.addColorStop(0.975, p.frameLight);
  pg.addColorStop(1, p.frameDark);
  ctx.fillStyle = pg;
  panelPath(ctx);
  ctx.fill();
  // Soft large-scale mottling so the frame isn't flat.
  ctx.save();
  panelPath(ctx);
  ctx.clip();
  const blots: [number, number, number, number][] = [
    [0.2, 0.15, 0.5, 0.14], [0.8, 0.35, 0.45, 0.1], [0.3, 0.7, 0.55, 0.12], [0.75, 0.9, 0.4, 0.1], [0.5, 0.5, 0.7, 0.08],
  ];
  for (const [bx, by, br, a] of blots) {
    const rg = ctx.createRadialGradient(bx * CARD_W, by * CARD_H, 0, bx * CARD_W, by * CARD_H, br * CARD_W);
    rg.addColorStop(0, `rgba(255,255,255,${a})`);
    rg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, CARD_W, CARD_H);
  }
  // Darken toward the bottom like printed frames.
  const vg = ctx.createLinearGradient(0, M15.panel.y, 0, M15.panel.y + M15.panel.h);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(0.85, 'rgba(0,0,0,0.05)');
  vg.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.restore();
  texture(ctx, env, () => panelPath(ctx), 0.28);
  // inner edge line
  ctx.strokeStyle = 'rgba(0,0,0,0.55)';
  ctx.lineWidth = 3;
  panelPath(ctx);
  ctx.stroke();

  // Art window: pinline + black keyline. Interior is filled black; art is drawn over it later.
  const a = M15.artWindow;
  ctx.fillStyle = p.pin;
  ctx.fillRect(a.x - 10, a.y - 4, a.w + 20, a.h + 8);
  ctx.fillStyle = '#060606';
  ctx.fillRect(a.x - 4, a.y, a.w + 8, a.h);

  // Text box.
  const t = M15.textBox;
  ctx.fillStyle = p.pin;
  ctx.fillRect(t.x - 10, t.y - 10, t.w + 20, t.h + 20);
  ctx.fillStyle = '#0b0b0b';
  ctx.fillRect(t.x - 4, t.y - 4, t.w + 8, t.h + 8);
  const tg = ctx.createLinearGradient(0, t.y, 0, t.y + t.h);
  tg.addColorStop(0, p.box);
  tg.addColorStop(1, p.box);
  ctx.fillStyle = tg;
  ctx.fillRect(t.x, t.y, t.w, t.h);
  // subtle vignette inside the text box
  ctx.save();
  const tv = ctx.createRadialGradient(t.x + t.w / 2, t.y + t.h / 2, t.h * 0.3, t.x + t.w / 2, t.y + t.h / 2, t.w * 0.75);
  tv.addColorStop(0, 'rgba(255,255,255,0.18)');
  tv.addColorStop(1, 'rgba(0,0,0,0.10)');
  ctx.fillStyle = tv;
  ctx.fillRect(t.x, t.y, t.w, t.h);
  ctx.restore();
  texture(ctx, env, () => { ctx.beginPath(); ctx.rect(t.x, t.y, t.w, t.h); }, 0.1);

  if (o.legendary) drawCrown(ctx, env, p);

  bar(ctx, env, M15.titleBar, p);
  bar(ctx, env, M15.typeBar, p);

  if (o.showPT) drawPTBox(ctx, env, PALETTES[o.ptColor]);
}

function drawCrown(ctx: Ctx, env: RenderEnv, p: Palette) {
  const L = M15.panel.x + 6;
  const R = M15.panel.x + M15.panel.w - 6;
  const top = M15.crown.y + 2;
  const base = M15.titleBar.y + M15.titleBar.h * 0.6;
  const mid = CARD_W / 2;
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(L, base);
    ctx.lineTo(L, top + 40);
    ctx.quadraticCurveTo(L, top + 14, L + 40, top + 14);
    ctx.lineTo(mid - 230, top + 14);
    ctx.bezierCurveTo(mid - 140, top + 14, mid - 90, top - 22, mid, top - 26);
    ctx.bezierCurveTo(mid + 90, top - 22, mid + 140, top + 14, mid + 230, top + 14);
    ctx.lineTo(R - 40, top + 14);
    ctx.quadraticCurveTo(R, top + 14, R, top + 40);
    ctx.lineTo(R, base);
    ctx.closePath();
  };
  ctx.save();
  // Black backing that reaches into the border, like real crowns.
  ctx.fillStyle = '#080808';
  ctx.beginPath();
  ctx.moveTo(L - 12, base);
  ctx.lineTo(L - 12, top + 30);
  ctx.quadraticCurveTo(L - 12, top + 2, L + 30, top + 2);
  ctx.lineTo(mid - 230, top + 2);
  ctx.bezierCurveTo(mid - 140, top + 2, mid - 90, top - 36, mid, top - 40);
  ctx.bezierCurveTo(mid + 90, top - 36, mid + 140, top + 2, mid + 230, top + 2);
  ctx.lineTo(R - 30, top + 2);
  ctx.quadraticCurveTo(R + 12, top + 2, R + 12, top + 30);
  ctx.lineTo(R + 12, base);
  ctx.closePath();
  ctx.fill();
  const g = ctx.createLinearGradient(0, top - 26, 0, base);
  g.addColorStop(0, p.frameLight);
  g.addColorStop(0.35, p.frame);
  g.addColorStop(0.7, p.frameDark);
  g.addColorStop(1, p.frame);
  ctx.fillStyle = g;
  path();
  ctx.fill();
  texture(ctx, env, path, 0.3);
  // engraved filigree lines
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(L + 30, top + 30);
  ctx.lineTo(mid - 220, top + 30);
  ctx.bezierCurveTo(mid - 130, top + 30, mid - 80, top - 6, mid, top - 10);
  ctx.bezierCurveTo(mid + 80, top - 6, mid + 130, top + 30, mid + 220, top + 30);
  ctx.lineTo(R - 30, top + 30);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.lineWidth = 3;
  path();
  ctx.stroke();
  ctx.restore();
}

function drawPTBox(ctx: Ctx, env: RenderEnv, p: Palette) {
  const b = M15.ptBox;
  const outer = { x: b.x + 6, y: b.y + 8, w: b.w - 12, h: b.h - 18 };
  ctx.save();
  ctx.fillStyle = '#080808';
  roundRect(ctx, { x: outer.x - 6, y: outer.y - 6, w: outer.w + 12, h: outer.h + 12 }, 24);
  ctx.fill();
  const g = ctx.createLinearGradient(0, outer.y, 0, outer.y + outer.h);
  g.addColorStop(0, p.frameLight);
  g.addColorStop(0.5, p.frame);
  g.addColorStop(1, p.frameDark);
  ctx.fillStyle = g;
  roundRect(ctx, outer, 20);
  ctx.fill();
  const inner = { x: outer.x + 14, y: outer.y + 12, w: outer.w - 28, h: outer.h - 24 };
  ctx.fillStyle = '#0b0b0b';
  roundRect(ctx, { x: inner.x - 3, y: inner.y - 3, w: inner.w + 6, h: inner.h + 6 }, 14);
  ctx.fill();
  const ig = ctx.createLinearGradient(0, inner.y, 0, inner.y + inner.h);
  ig.addColorStop(0, p.bar);
  ig.addColorStop(1, p.barDark);
  ctx.fillStyle = ig;
  roundRect(ctx, inner, 12);
  ctx.fill();
  texture(ctx, env, () => roundRect(ctx, outer, 20), 0.2);
  ctx.restore();
}

/** Default set-symbol emblem when the user hasn't supplied one: a faceted shield coloured by rarity. */
export function drawDefaultSetSymbol(ctx: Ctx, rarity: string) {
  const { right, cy, maxH } = M15.setSymbol;
  const h = maxH * 0.92;
  const w = h * 0.86;
  const x = right - w;
  const y = cy - h / 2;
  const fills: Record<string, [string, string, string]> = {
    common: ['#1a1a1a', '#1a1a1a', '#1a1a1a'],
    uncommon: ['#e8eef2', '#8f9ca6', '#4c5861'],
    rare: ['#f7e7a6', '#c9a144', '#7d5d17'],
    mythic: ['#ffd07a', '#e8641c', '#9c2a0b'],
    special: ['#e5c9f5', '#8b54b3', '#4a2066'],
  };
  const [a, b, c] = fills[rarity] ?? fills.common;
  const shape = () => {
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y);
    ctx.lineTo(x + w, y + h * 0.22);
    ctx.lineTo(x + w * 0.88, y + h * 0.72);
    ctx.lineTo(x + w / 2, y + h);
    ctx.lineTo(x + w * 0.12, y + h * 0.72);
    ctx.lineTo(x, y + h * 0.22);
    ctx.closePath();
  };
  ctx.save();
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, a);
  g.addColorStop(0.5, b);
  g.addColorStop(1, c);
  ctx.fillStyle = g;
  ctx.strokeStyle = rarity === 'common' ? '#e9e9e9' : '#0a0a0a';
  ctx.lineWidth = 5;
  ctx.lineJoin = 'round';
  shape();
  ctx.stroke();
  ctx.fill();
  // facet
  ctx.strokeStyle = rarity === 'common' ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x + w / 2, y + h * 0.12);
  ctx.lineTo(x + w / 2, y + h * 0.9);
  ctx.moveTo(x + w * 0.12, y + h * 0.28);
  ctx.lineTo(x + w / 2, y + h * 0.5);
  ctx.lineTo(x + w * 0.88, y + h * 0.28);
  ctx.stroke();
  ctx.restore();
  return w;
}
