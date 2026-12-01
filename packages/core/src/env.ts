/**
 * The renderer runs in the browser (HTMLCanvasElement) and in Node (@napi-rs/canvas).
 * Both expose the standard 2D canvas API, so the core only depends on this small
 * environment interface that each host fills in.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Ctx = CanvasRenderingContext2D;

export interface CanvasLike {
  width: number;
  height: number;
  getContext(type: '2d'): Ctx | null;
}

export interface ImageLike {
  width: number;
  height: number;
}

export interface FontFaceSpec {
  family: string;
  weight?: number | string;
  style?: 'normal' | 'italic';
}

export interface FontSet {
  title: FontFaceSpec;
  type: FontFaceSpec;
  rules: FontFaceSpec;
  rulesItalic: FontFaceSpec;
  rulesBold: FontFaceSpec;
  pt: FontFaceSpec;
  info: FontFaceSpec;
  artist: FontFaceSpec;
}

/** Font family names the hosts register for the bundled OFL fonts. */
export const DEFAULT_FONTS: FontSet = {
  title: { family: 'SF Title', weight: 700 },
  type: { family: 'SF Title', weight: 700 },
  rules: { family: 'SF Rules', weight: 400 },
  rulesItalic: { family: 'SF Rules Italic', weight: 400, style: 'italic' },
  rulesBold: { family: 'SF Rules', weight: 700 },
  pt: { family: 'SF Title', weight: 800 },
  info: { family: 'SF Info', weight: 600 },
  artist: { family: 'SF Title', weight: 700, style: 'italic' },
};

/** Bundled font files (in packages/core/fonts) and the family each registers as. */
export const BUNDLED_FONT_FILES: { file: string; family: string; style?: 'italic' }[] = [
  { file: 'Alegreya-VF.ttf', family: 'SF Title' },
  { file: 'EBGaramond-VF.ttf', family: 'SF Rules' },
  { file: 'EBGaramond-Italic-VF.ttf', family: 'SF Rules Italic', style: 'italic' },
  { file: 'Montserrat-VF.ttf', family: 'SF Info' },
];

export interface RenderEnv {
  createCanvas(width: number, height: number): CanvasLike;
  /** Resolve an image source (data URL, URL, file path) to something drawImage accepts. */
  loadImage(src: string): Promise<ImageLike>;
  Path2D: { new (d?: string): Path2D };
}

export function fontString(f: FontFaceSpec, size: number): string {
  return `${f.style === 'italic' ? 'italic ' : ''}${f.weight ?? 400} ${Math.max(1, size).toFixed(2)}px "${f.family}"`;
}

/** Small LRU-free image cache so re-renders (every keystroke) don't reload art. */
export class ImageCache {
  private map = new Map<string, Promise<ImageLike | null>>();
  constructor(private env: RenderEnv) {}
  get(src: string | undefined | null): Promise<ImageLike | null> {
    if (!src) return Promise.resolve(null);
    let p = this.map.get(src);
    if (!p) {
      p = this.env.loadImage(src).catch(() => null);
      this.map.set(src, p);
      if (this.map.size > 200) this.map.delete(this.map.keys().next().value as string);
    }
    return p;
  }
}
