/*
 * Spellforge migration: the safety check every imported record passes before the new app can
 * load it.
 *
 * Everything that comes from the old app (its IndexedDB and localStorage, the desktop library,
 * a backup file or zip) is treated as data that may have been tampered with. A record is
 * checked here before it is written to the new app's stores. A record that fails is not lost:
 * the migration keeps it whole in the 'quarantine' store, which the new app never lists or
 * loads, with a plain reason for each problem (see README, "Import safety").
 *
 * The check never changes a card's text: the original bytes are what make "nothing lost" and
 * the old-vs-new picture check possible. It only decides whether the record may be used.
 *
 * What fails a record:
 *  - card text that isn't JSON, isn't a card, nests too deep, or is far too big
 *  - keys named __proto__, constructor or prototype (they can change how objects behave)
 *  - HTML that can run code anywhere in a string (script, iframe, svg, img, on...= handlers...)
 *  - javascript:, vbscript:, file: and similar addresses, also when hidden with entities or tabs
 *  - data: addresses other than pictures, fonts or plain text, and pictures or fonts whose bytes
 *    aren't a picture or font file
 *  - SVG pictures with scripts, event handlers, foreign content, entities or outside links
 *  - card sizes or counts no real card has (a canvas that size would stop the app)
 *  - settings the new app uses that don't have the expected kind of value
 *
 * No DOM, no eval: plain string and byte checks, so it runs the same in the browser and Node.
 * Exposes SpellforgeMigrate.guard.
 */
(function (root) {
  const NS = (root.SpellforgeMigrate = root.SpellforgeMigrate || {});
  if (NS.guard) return;

  const MiB = 1024 * 1024;
  const LIMITS = Object.freeze({
    cardText: 256 * MiB, // one card's JSON, art included as data URLs
    dataUrl: 128 * MiB, // one picture as a data URL
    fontBytes: 32 * MiB, // one font file
    plainString: 4 * MiB, // any other string
    svgText: 8 * MiB, // an SVG picture's own text
    depth: 64, // objects inside objects
    nodes: 500000, // values in one record
    keysPerObject: 20000,
    cardSide: 8192, // card width or height in pixels
    frames: 2000, // frame layers on one card
    masks: 500, // masks on one frame layer
    textBoxes: 1000,
    keyLength: 1024, // a card name or record id
    setting: 8 * MiB, // one localStorage value
    settingKey: 512,
  });

  // ------------------------------------------------------------------ reasons
  /** Plain words for each problem, shown in the report. */
  const WORDS = {
    'not-json': "its card text can't be read (it isn't valid card data)",
    'not-card': "it isn't a card",
    'not-text': "it isn't stored as text",
    'too-big': 'it is far bigger than any real card or file',
    'too-deep': 'its data is nested far deeper than any real card',
    'too-many': 'it has far more parts than any real card',
    'bad-key': 'it has a hidden field name (__proto__, constructor or prototype) that can change how the app behaves',
    html: 'it has web-page code (HTML that can run a script) in its text',
    'bad-address': 'it has a link that runs code or opens files on the device (javascript:, file: and similar)',
    'bad-data-type': 'it has embedded data of a kind Spellforge never stores (for example a web page or a script)',
    'bad-picture': "a picture in it isn't really a picture file",
    'bad-svg': 'an SVG picture in it has scripts or links in it',
    'bad-font': "a font in it isn't really a font file",
    'bad-size': 'its card size is far bigger than any real card',
    'bad-shape': "its parts aren't the kind a card has (for example the frame list isn't a list)",
    'bad-setting': "this setting doesn't have the kind of value Spellforge uses",
    unreadable: "this line of the backup file couldn't be read",
  };
  const reason = (code, where, detail) => {
    const r = { code, where: where || '' };
    if (detail) r.detail = String(detail).slice(0, 120);
    return r;
  };
  /** One sentence for a list of reasons (the first three kinds). */
  function describe(reasons) {
    const kinds = [];
    for (const r of reasons || []) if (!kinds.includes(r.code)) kinds.push(r.code);
    if (!kinds.length) return '';
    const parts = kinds.slice(0, 3).map((k) => WORDS[k] || k);
    return parts.join('; ') + (kinds.length > 3 ? `; and ${kinds.length - 3} more` : '');
  }

  // ------------------------------------------------------------------ text checks
  // Tags that run code or load other content when text reaches a page as HTML. A browser only
  // reads "<" as a tag when a letter (or "/" and a letter) follows straight away, so rules text
  // like "power < base power" is plain text.
  const DANGER_TAG = /<\/?(script|iframe|frame|frameset|object|embed|applet|svg|math|img|image|video|audio|source|track|picture|link|meta|style|base|form|input|button|textarea|select|template|portal|noscript|marquee|isindex|body|html|head|xml|xss)(?=[\s/>]|$)/i;
  // Any tag with an event handler or another attribute that runs code. ([^<>] keeps it linear.)
  const HANDLER = /<[a-z!?\/][^<>]*?[\s"'\/](on[a-z]+|formaction|srcdoc|xlink:href|href|src|action|style)\s*=/i;
  const SCRIPT_SCHEME = /(?:^|[^a-z0-9+.\-])(?:java|vb|live|j)script\s*:|(?:^|[^a-z0-9+.\-])mocha\s*:/i;
  const FILE_SCHEME = /(?:^|[^a-z0-9+.\-])(?:file|filesystem|jar|view-source|chrome|chrome-extension|moz-extension|ms-appx|ms-appx-web|res|resource|ms-settings|ms-msdt|search-ms)\s*:\s*(?:\/|\\)/i;
  const DATA_URL = /(?:^|[^a-z0-9+.\-])data\s*:\s*([a-z][a-z0-9!#$&^_.+-]*\/[a-z0-9!#$&^_.+-]+)?((?:\s*;\s*[a-z0-9_.-]+(?:\s*=\s*[^;,]*)?)*)\s*,/gi;

  const IMAGE_TYPES = /^image\/(png|apng|jpeg|jpg|pjpeg|gif|webp|avif|bmp|x-ms-bmp|x-bmp|x-icon|vnd\.microsoft\.icon|heic|heif|tiff)$/;
  const FONT_TYPES = /^(font\/(ttf|otf|woff|woff2|sfnt|collection)|application\/(font-woff|font-woff2|x-font-woff|x-font-ttf|x-font-otf|x-font-truetype|x-font-opentype|vnd\.ms-opentype|font-sfnt|x-font|font|octet-stream))$/;

  const NAMED = { colon: ':', tab: '', newline: '', lpar: '(', rpar: ')', sol: '/', bsol: '\\', semi: ';', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  /** What a browser would see in an address: entities decoded, tabs and line breaks removed. */
  function urlView(s) {
    let t = s;
    if (t.includes('&'))
      t = t.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));?/gi, (m, hex, dec, name) => {
        if (hex || dec) {
          const c = parseInt(hex || dec, hex ? 16 : 10);
          return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : '';
        }
        const v = NAMED[name.toLowerCase()];
        return v === undefined ? m : v;
      });
    if (t.includes('%')) {
      // Percent-encoded schemes ("javascript%3A") work in some places.
      t = t.replace(/%(?:3a|3A)/g, ':').replace(/%(?:09|0a|0A|0d|0D)/g, '');
    }
    return t.replace(/[\u0000\t\n\r]/g, '');
  }

  // ------------------------------------------------------------------ bytes
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64V = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) B64V[B64.charCodeAt(i)] = i;
  B64V[45] = 62; // '-' (URL-safe)
  B64V[95] = 63; // '_'
  /** The first `n` bytes of base64 text (skips spaces). */
  function b64Head(text, start, n) {
    const out = [];
    let acc = 0;
    let bits = 0;
    for (let i = start; i < text.length && out.length < n; i++) {
      const c = text.charCodeAt(i);
      if (c === 61) break; // '='
      const v = c < 128 ? B64V[c] : -1;
      if (v < 0) {
        if (c === 32 || c === 9 || c === 10 || c === 13) continue;
        break;
      }
      acc = (acc << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push((acc >> bits) & 0xff);
      }
    }
    return Uint8Array.from(out);
  }
  /** Percent-encoded text (the payload of a data URL without ;base64) as a string. */
  function pctText(text) {
    try {
      return decodeURIComponent(text.replace(/%(?![0-9a-f]{2})/gi, '%25'));
    } catch {
      return text;
    }
  }
  const at = (b, i, ...vals) => vals.every((v, j) => b[i + j] === v);
  const ascii = (b, i, s) => at(b, i, ...[...s].map((c) => c.charCodeAt(0)));
  /** The kind of picture these first bytes start, or null. */
  function pictureKind(b) {
    if (b.length < 4) return null;
    if (at(b, 0, 0x89, 0x50, 0x4e, 0x47)) return 'png';
    if (at(b, 0, 0xff, 0xd8, 0xff)) return 'jpeg';
    if (ascii(b, 0, 'GIF8')) return 'gif';
    if (ascii(b, 0, 'RIFF') && b.length >= 12 && ascii(b, 8, 'WEBP')) return 'webp';
    if (ascii(b, 0, 'BM')) return 'bmp';
    if (at(b, 0, 0, 0, 1, 0) || at(b, 0, 0, 0, 2, 0)) return 'ico';
    if (at(b, 0, 0x49, 0x49, 0x2a, 0) || at(b, 0, 0x4d, 0x4d, 0, 0x2a)) return 'tiff';
    if (b.length >= 12 && ascii(b, 4, 'ftyp') && /^(avif|avis|heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(String.fromCharCode(...b.subarray(8, 12)))) return 'heif';
    return null;
  }
  /** The kind of font these first bytes start, or null. */
  function fontKind(b) {
    if (b.length < 4) return null;
    if (at(b, 0, 0, 1, 0, 0)) return 'ttf';
    if (ascii(b, 0, 'true') || ascii(b, 0, 'typ1')) return 'ttf';
    if (ascii(b, 0, 'OTTO')) return 'otf';
    if (ascii(b, 0, 'wOFF')) return 'woff';
    if (ascii(b, 0, 'wOF2')) return 'woff2';
    if (ascii(b, 0, 'ttcf')) return 'ttc';
    return null;
  }

  // ------------------------------------------------------------------ SVG
  const SVG_BAD = [
    /<\s*(script|foreignObject|iframe|embed|object|audio|video|handler|listener|a)(?=[\s/>]|$)/i,
    /<!\s*ENTITY/i,
    /<!\s*DOCTYPE[^>]*\[/i, // a plain DOCTYPE line is fine; one with its own definitions isn't
    /[\s"'\/]on[a-z]+\s*=/i,
    /(?:^|[\s"'])(?:xlink:)?href\s*=\s*["']?\s*(?!#|data:image\/(?:png|jpe?g|gif|webp)[;,])/i,
    /<\s*(set|animate|animateTransform|animateMotion)\b[^>]*attributeName\s*=\s*["']?\s*(?:xlink:)?href/i,
    /url\(\s*["']?\s*(?!#|data:image\/(?:png|jpe?g|gif|webp)[;,])/i,
    /@import/i,
    /<\?xml-stylesheet/i,
  ];
  function svgProblems(svg) {
    if (svg.length > LIMITS.svgText) return true;
    if (SCRIPT_SCHEME.test(urlView(svg))) return true;
    return SVG_BAD.some((re) => re.test(svg));
  }

  // ------------------------------------------------------------------ data: addresses
  /** Checks every data: address in a string. `font`: fonts are expected here. */
  const STOP = /["')\s]/g;
  const B64_ONLY = /^[A-Za-z0-9+\/_\-\s]*=*\s*$/;
  function checkDataUrls(s, where, out, ctx) {
    DATA_URL.lastIndex = 0;
    let m;
    let n = 0;
    while ((m = DATA_URL.exec(s)) && n++ < 1000) {
      const mime = (m[1] || 'text/plain').toLowerCase();
      const isB64 = /;\s*base64\s*$/i.test(m[2] || '') || /;\s*base64\s*(;|$)/i.test(m[2] || '');
      const start = m.index + m[0].length;
      const whole = m.index === 0 || (m.index === 1 && /^\s/.test(s));
      // Inside CSS or other text the address ends at a quote, bracket or space.
      let end = s.length;
      if (!whole) {
        STOP.lastIndex = start;
        const sm = STOP.exec(s);
        if (sm) end = sm.index;
      }
      if (end - start > LIMITS.dataUrl) {
        out.push(reason('too-big', where, 'embedded file'));
        continue;
      }
      // A whole base64 address is only base64 after the comma: nothing can hide behind it.
      if (whole && isB64 && !B64_ONLY.test(s.slice(start, end))) {
        out.push(reason('bad-data-type', where, 'not base64'));
        continue;
      }
      // A picture or font written out as text: tag or quote characters don't belong in it.
      if (whole && !isB64 && mime !== 'text/plain' && mime !== 'image/svg+xml' && /[<>"'`]/.test(s.slice(start, end))) {
        out.push(reason('bad-data-type', where, mime));
        continue;
      }
      if (mime === 'text/plain') {
        // Plain text is never run, but it can reach a page as text: the same checks as any text.
        const text = isB64 ? decodeB64Text(s, start, end) : whole ? pctText(s.slice(start, end)) : null;
        if (text == null) {
          if (isB64) out.push(reason('too-big', where, 'embedded file'));
          continue;
        }
        if (text.indexOf('<') >= 0 && (DANGER_TAG.test(text) || HANDLER.test(text))) out.push(reason('html', where));
        if (SCRIPT_SCHEME.test(urlView(text))) out.push(reason('bad-address', where, 'script'));
        continue;
      }
      if (mime === 'image/svg+xml') {
        const text = isB64 ? decodeB64Text(s, start, end) : pctText(s.slice(start, end));
        if (text == null || svgProblems(text)) out.push(reason('bad-svg', where));
        continue;
      }
      if (IMAGE_TYPES.test(mime)) {
        const head = isB64 ? b64Head(s, start, 16) : bytesOf(pctText(s.slice(start, Math.min(end, start + 96))).slice(0, 16));
        if (!pictureKind(head) && !(ctx.font && fontKind(head))) out.push(reason('bad-picture', where, mime));
        continue;
      }
      if (FONT_TYPES.test(mime)) {
        const head = isB64 ? b64Head(s, start, 16) : bytesOf(pctText(s.slice(start, Math.min(end, start + 96))).slice(0, 16));
        if (!fontKind(head) && !pictureKind(head)) out.push(reason('bad-font', where, mime));
        else if (fontKind(head) && (end - start) * 0.75 > LIMITS.fontBytes) out.push(reason('too-big', where, 'font'));
        continue;
      }
      out.push(reason('bad-data-type', where, mime));
    }
  }
  function bytesOf(str) {
    const out = new Uint8Array(Math.min(str.length, 64));
    for (let i = 0; i < out.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }
  function decodeB64Text(s, start, end) {
    if ((end - start) * 0.75 > LIMITS.svgText) return null;
    const bytes = b64Head(s, start, Math.ceil((end - start) * 0.75) + 3);
    try {
      return new TextDecoder().decode(bytes);
    } catch {
      return String.fromCharCode(...bytes.subarray(0, 100000));
    }
  }

  /** Checks one string (a value or a field name). */
  function checkString(s, where, out, ctx) {
    const isData = /^\s*data\s*:/i.test(s);
    if (s.length > (isData ? LIMITS.dataUrl + 512 : ctx.cardText ? LIMITS.cardText : LIMITS.plainString)) {
      out.push(reason('too-big', where));
      return;
    }
    // Fast path: most strings have none of the characters these checks look for.
    if (s.indexOf('<') < 0 && s.indexOf(':') < 0 && s.indexOf('&') < 0 && s.indexOf('%') < 0) return;
    if (isData) {
      // A whole data URL: its type and contents are checked there (an SVG's own tags included).
      checkDataUrls(s, where, out, ctx);
      return;
    }
    if (s.indexOf('<') >= 0 && (DANGER_TAG.test(s) || HANDLER.test(s))) out.push(reason('html', where));
    const view = urlView(s);
    if (SCRIPT_SCHEME.test(view)) out.push(reason('bad-address', where, 'script'));
    else if (FILE_SCHEME.test(view)) out.push(reason('bad-address', where, 'file'));
    if (/data\s*:/i.test(view)) checkDataUrls(view, where, out, ctx);
  }

  // ------------------------------------------------------------------ binary values
  const isView = (v) => typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(v);
  const isBlob = (v) => typeof Blob !== 'undefined' && v instanceof Blob;
  async function headOf(v, n = 16) {
    if (isBlob(v)) return new Uint8Array(await v.slice(0, n).arrayBuffer());
    if (v instanceof ArrayBuffer) return new Uint8Array(v, 0, Math.min(n, v.byteLength));
    return new Uint8Array(v.buffer, v.byteOffset, Math.min(n, v.byteLength));
  }
  const sizeOf = (v) => (isBlob(v) ? v.size : v.byteLength);

  // ------------------------------------------------------------------ walking a value
  const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  /**
   * Walks a stored value without recursion (so a deeply nested file can't overflow the stack).
   * Checks every string and field name; returns the binary values found (checked afterwards).
   */
  function walk(value, base, out, ctx) {
    const binaries = [];
    const stack = [[value, base, 0]];
    let nodes = 0;
    let deepReported = false;
    while (stack.length) {
      const [v, where, depth] = stack.pop();
      if (++nodes > LIMITS.nodes) {
        out.push(reason('too-many', base));
        break;
      }
      if (typeof v === 'string') {
        checkString(v, where, out, ctx);
        continue;
      }
      if (v === null || typeof v !== 'object') continue;
      if (depth >= LIMITS.depth) {
        if (!deepReported) out.push(reason('too-deep', where));
        deepReported = true;
        continue;
      }
      if (v instanceof ArrayBuffer || isView(v) || isBlob(v)) {
        binaries.push([v, where]);
        continue;
      }
      if (v instanceof Date) continue;
      if (v instanceof Map || v instanceof Set) {
        for (const e of v) stack.push([e, where, depth + 1]);
        continue;
      }
      // Own keys only, including a "__proto__" key that JSON.parse makes an own field.
      const keys = Object.keys(v);
      if (keys.length > LIMITS.keysPerObject) {
        out.push(reason('too-many', where));
        continue;
      }
      for (const k of keys) {
        const at2 = Array.isArray(v) ? `${where}[${k}]` : where ? `${where}.${k.slice(0, 40)}` : k.slice(0, 40);
        if (BAD_KEYS.has(k)) out.push(reason('bad-key', at2));
        else if (!Array.isArray(v)) checkString(k, at2, out, ctx);
        stack.push([v[k], at2, depth + 1]);
      }
    }
    return binaries;
  }
  async function checkBinaries(binaries, out, ctx) {
    for (const [v, where] of binaries) {
      const size = sizeOf(v);
      const head = await headOf(v);
      const font = fontKind(head);
      const pic = pictureKind(head);
      if (ctx.font && font) {
        if (size > LIMITS.fontBytes) out.push(reason('too-big', where, 'font'));
      } else if (pic) {
        if (size > LIMITS.dataUrl) out.push(reason('too-big', where, 'picture'));
      } else if (size > 0) out.push(reason(ctx.font ? 'bad-font' : 'bad-picture', where, isBlob(v) ? v.type : 'bytes'));
    }
  }

  // ------------------------------------------------------------------ cards
  const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const NUM = /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i;
  const toNum = (v) => (typeof v === 'number' ? v : typeof v === 'string' && NUM.test(v) ? Number(v) : undefined);
  /** The card object inside any saved shape (a bare card or a .sfcard envelope). */
  function cardOf(obj) {
    if (isPlain(obj) && obj.format === 'spellforge-card' && isPlain(obj.card)) return obj.card;
    return obj;
  }
  /** Checks a parsed card's shape (types, sizes, counts). */
  function checkCardShape(obj, where, out) {
    const card = cardOf(obj);
    if (!isPlain(card)) return out.push(reason('not-card', where));
    const looks = Array.isArray(card.frames) || isPlain(card.text) || typeof card.artSource === 'string';
    if (!looks) out.push(reason('not-card', where));
    for (const side of ['width', 'height']) {
      if (card[side] == null || card[side] === '') continue;
      const n = toNum(card[side]);
      if (n === undefined && typeof card[side] !== 'string') out.push(reason('bad-shape', `${where}.${side}`));
      else if (n !== undefined && (!Number.isFinite(n) || n > LIMITS.cardSide)) out.push(reason('bad-size', `${where}.${side}`, String(card[side]).slice(0, 20)));
    }
    if (card.frames !== undefined) {
      if (!Array.isArray(card.frames)) out.push(reason('bad-shape', `${where}.frames`));
      else {
        if (card.frames.length > LIMITS.frames) out.push(reason('too-many', `${where}.frames`));
        card.frames.slice(0, LIMITS.frames).forEach((f, i) => {
          if (!isPlain(f)) return out.push(reason('bad-shape', `${where}.frames[${i}]`));
          if (f.src != null && typeof f.src !== 'string') out.push(reason('bad-shape', `${where}.frames[${i}].src`));
          if (f.masks != null) {
            if (!Array.isArray(f.masks)) out.push(reason('bad-shape', `${where}.frames[${i}].masks`));
            else if (f.masks.length > LIMITS.masks) out.push(reason('too-many', `${where}.frames[${i}].masks`));
            else f.masks.forEach((mk, j) => (!isPlain(mk) || (mk.src != null && typeof mk.src !== 'string')) && out.push(reason('bad-shape', `${where}.frames[${i}].masks[${j}]`)));
          }
        });
      }
    }
    if (card.text !== undefined && card.text !== null) {
      if (!isPlain(card.text)) out.push(reason('bad-shape', `${where}.text`));
      else {
        const boxes = Object.keys(card.text);
        if (boxes.length > LIMITS.textBoxes) out.push(reason('too-many', `${where}.text`));
        for (const k of boxes.slice(0, LIMITS.textBoxes)) {
          const b = card.text[k];
          if (b == null) continue;
          if (!isPlain(b) || (b.text != null && typeof b.text !== 'string' && typeof b.text !== 'number')) out.push(reason('bad-shape', `${where}.text.${k.slice(0, 40)}`));
        }
      }
    }
    for (const k of ['artSource', 'setSymbolSource', 'watermarkSource']) if (card[k] != null && typeof card[k] !== 'string') out.push(reason('bad-shape', `${where}.${k}`));
  }

  /**
   * Checks a card's saved text. Returns the reasons it fails (empty when it is fine).
   * The text itself is never changed.
   */
  function checkCardText(text, where = 'card') {
    const out = [];
    if (typeof text !== 'string') return [reason('not-text', where)];
    if (text.length > LIMITS.cardText) return [reason('too-big', where)];
    let obj;
    try {
      obj = JSON.parse(text.replace(/^﻿/, ''));
    } catch {
      return [reason('not-json', where)];
    }
    checkCardShape(obj, where, out);
    const bins = walk(obj, where, out, { cardText: false });
    if (bins.length) out.push(reason('bad-shape', where, 'binary in card text'));
    return out;
  }
  /** Same, for a card already parsed (a template's card object). */
  function checkCardObject(obj, where = 'card') {
    const out = [];
    checkCardShape(obj, where, out);
    return { out, bins: walk(obj, where, out, {}) };
  }

  // ------------------------------------------------------------------ settings
  const token = (v) => typeof v === 'string' && v.length <= 256 && !/[<>"'`]/.test(v);
  const jsonOf = (v) => {
    try {
      const o = JSON.parse(v);
      return o !== null && typeof o === 'object' ? o : undefined;
    } catch {
      return undefined;
    }
  };
  const jsonList = (v) => Array.isArray(jsonOf(v));
  const jsonAny = (v) => jsonOf(v) !== undefined;
  const httpOrPath = (v) => typeof v === 'string' && v.length <= 4096 && (v === '' || /^(https?:\/\/|\/|\.{0,2}\/|[\w-]+\/)[^\s<>"'`]*$/i.test(v.trim()) || /^data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,]/i.test(v)); // what's inside is checked like any picture
  /**
   * The settings the new app picks up from the old one (app.js SEED_KEYS), each with the kind of
   * value it must have. Any other key is kept as data but never applied.
   */
  const SAFE_SETTINGS = Object.freeze({
    'sf-decks': jsonList,
    'sf-sets': jsonAny,
    'sf-favorites': jsonList,
    'sf-favorite-frames': jsonList,
    'sf-exports': jsonAny,
    'sf-card-meta': jsonAny,
    'sf-dash-prefs': jsonAny,
    'sf-deck-frame': token,
    'sf-section': token,
    'sf-lib-sort': token,
    autoFrame: token,
    autoFit: token,
    autoLoadFrameVersion: token,
    'autoframe-always-nyx': token,
    defaultCollector: (v) => token(v) || jsonAny(v),
    enableCollectorInfo: token,
    enableImportCollectorInfo: token,
    enableNewCollectorStyle: token,
    'high-res': token,
    lockSetSymbolCode: token,
    lockSetSymbolURL: httpOrPath,
    preserveArtPosition: token,
    'set-symbol-source': token,
  });
  /** Checks one localStorage setting. Returns the reasons it fails (empty when fine). */
  function checkSetting(key, value) {
    const out = [];
    const where = `setting ${String(key).slice(0, 60)}`;
    if (typeof key !== 'string' || key.length > LIMITS.settingKey) return [reason('bad-setting', where, 'name')];
    if (BAD_KEYS.has(key)) return [reason('bad-key', where)];
    checkString(key, where, out, {});
    if (typeof value !== 'string') return out.concat(reason('not-text', where));
    if (value.length > LIMITS.setting) return out.concat(reason('too-big', where));
    const rule = Object.prototype.hasOwnProperty.call(SAFE_SETTINGS, key) ? SAFE_SETTINGS[key] : null;
    if (rule && !rule(value)) out.push(reason('bad-setting', where));
    const parsed = value.length > 1 && (value[0] === '{' || value[0] === '[') ? jsonOf(value) : undefined;
    if (parsed !== undefined) {
      // A journal of unfinished saves holds whole cards: check those as cards.
      if (key === 'sf-pending-writes' && Array.isArray(parsed)) {
        parsed.slice(0, 10000).forEach((o, i) => {
          if (o && typeof o.json === 'string') out.push(...checkCardText(o.json, `${where}[${i}]`));
          else if (o && o.value && typeof o.value.json === 'string') out.push(...checkCardText(o.value.json, `${where}[${i}]`));
        });
        walk(parsed.map((o) => (o && typeof o === 'object' ? { ...o, json: undefined, value: o.value && typeof o.value === 'object' ? { ...o.value, json: undefined } : o.value } : o)), where, out, {});
      } else walk(parsed, where, out, {});
    } else checkString(value, where, out, {});
    return out;
  }

  // ------------------------------------------------------------------ records
  /**
   * Checks a record about to be written to the new app's store `store`. Returns the reasons it
   * fails (empty when it may be used). Async: pictures and fonts kept as files are read.
   */
  async function checkRecord(store, rec) {
    const out = [];
    if (!isPlain(rec)) return [reason('bad-shape', store)];
    const idField = store === 'cards' || store === 'settings' || store === 'state' ? 'key' : 'id';
    const id = rec[idField];
    if (id != null) {
      if (typeof id !== 'string' && typeof id !== 'number') out.push(reason('bad-shape', `${store} id`));
      else if (String(id).length > LIMITS.keyLength * 2) out.push(reason('too-big', `${store} id`));
    }
    if (store === 'cards' || store === 'history' || store === 'trash') {
      if (rec.key != null) {
        if (typeof rec.key !== 'string') out.push(reason('bad-shape', 'card name'));
        else if (rec.key.length > LIMITS.keyLength) out.push(reason('too-big', 'card name'));
        else checkString(rec.key, 'card name', out, {});
      }
      if (typeof rec.raw === 'string') out.push(...checkCardText(rec.raw, 'card'));
      else if (rec.raw != null) out.push(reason('not-text', 'card'));
      else if (store === 'cards') out.push(reason('not-card', 'card'));
      if (rec.rawRecord !== undefined) await checkBinaries(walk(rec.rawRecord, 'record', out, {}), out, {});
      return out;
    }
    if (store === 'settings') return checkSetting(rec.key, rec.value);
    if (store === 'state') {
      const r = rec.rawRecord;
      if (isPlain(r) && typeof r.json === 'string') {
        out.push(...checkCardText(r.json, 'saved card'));
        await checkBinaries(walk({ ...r, json: undefined }, 'saved state', out, {}), out, {});
      } else if (typeof r === 'string' && /^\s*\{/.test(r)) {
        // A Card Conjurer scratch copy kept as text.
        out.push(...checkCardText(r, 'saved card'));
      } else await checkBinaries(walk(r, 'saved state', out, {}), out, {});
      return out;
    }
    if (store === 'templates') {
      const r = rec.rawRecord;
      const card = isPlain(r) ? r.card : undefined;
      if (typeof card === 'string') out.push(...checkCardText(card, 'template card'));
      else if (card !== undefined && card !== null) {
        const r = checkCardObject(card, 'template card');
        out.push(...r.out);
        await checkBinaries(r.bins, out, {});
      }
      const rest = isPlain(r) ? { ...r, card: undefined } : r;
      await checkBinaries(walk(rest, 'template', out, {}), out, {});
      if (rec.thumb !== undefined && (!isPlain(r) || rec.thumb !== r.thumb)) await checkBinaries(walk(rec.thumb, 'template preview', out, {}), out, {});
      if (rec.name !== undefined && (!isPlain(r) || rec.name !== r.name)) walk(rec.name, 'template name', out, {});
      return out;
    }
    if (store === 'fonts') {
      await checkBinaries(walk(rec.rawRecord, 'font', out, { font: true }), out, { font: true });
      return out;
    }
    if (store === 'frames') {
      await checkBinaries(walk(rec.rawRecord, 'frame', out, {}), out, {});
      return out;
    }
    if (store === 'superseded') {
      // Never listed or loaded, but its copy is checked like the store it came from.
      if (!(rec.store in STORE_FIELDS) || rec.store === 'superseded' || rec.store === 'quarantine') return [reason('bad-shape', 'superseded copy')];
      return checkRecord(rec.store, rec.record);
    }
    await checkBinaries(walk(rec, store, out, {}), out, {});
    return out;
  }

  // ------------------------------------------------------------------ records from a backup file
  /** The fields each store's records have; anything else in a backup file's row is dropped. */
  const STORE_FIELDS = {
    cards: ['key', 'raw', 'format', 'status', 'error', 'createdAt', 'savedAt', 'editedAt', 'migratedAt', 'source'],
    history: ['id', 'key', 'raw', 'rawRecord', 'savedAt', 'source', 'editedAt', 'migratedAt'],
    trash: ['id', 'key', 'raw', 'rawRecord', 'deletedAt', 'source', 'editedAt', 'migratedAt'],
    templates: ['id', 'name', 'createdAt', 'thumb', 'rawRecord', 'format', 'status', 'error', 'source', 'editedAt', 'migratedAt'],
    frames: ['id', 'rawRecord', 'source', 'editedAt', 'migratedAt'],
    fonts: ['id', 'rawRecord', 'source', 'editedAt', 'migratedAt'],
    settings: ['key', 'value', 'source', 'editedAt', 'migratedAt'],
    state: ['key', 'rawRecord', 'source', 'editedAt', 'migratedAt'],
    superseded: ['id', 'store', 'itemId', 'record', 'note', 'at'],
    quarantine: ['id', 'store', 'itemId', 'record', 'reasons', 'at', 'source'],
  };
  const TIME_FIELDS = ['createdAt', 'savedAt', 'editedAt', 'migratedAt', 'deletedAt', 'at'];
  const SHORT_TEXT = ['status', 'error', 'note', 'store'];
  /** A plain JSON copy of small bookkeeping data (`source`, `format`), or undefined if it isn't. */
  function smallJson(v, max = 64 * 1024) {
    if (v === undefined || v === null) return v;
    try {
      const text = JSON.stringify(v);
      if (text === undefined || text.length > max) return undefined;
      const out = [];
      walk(JSON.parse(text), '', out, {});
      return out.length ? undefined : JSON.parse(text);
    } catch {
      return undefined;
    }
  }
  /**
   * A record from the new-app part of a backup file, reduced to the fields its store has, each
   * of the expected kind. Returns { rec, dropped } (dropped: names of fields left out), or null
   * when the store isn't one a backup may write (meta and unknown stores).
   */
  function cleanNextRecord(store, rec) {
    const fields = Object.prototype.hasOwnProperty.call(STORE_FIELDS, store) ? STORE_FIELDS[store] : null;
    if (!fields || !isPlain(rec)) return null;
    const out = {};
    const dropped = [];
    for (const k of Object.keys(rec)) if (!fields.includes(k)) dropped.push(k.slice(0, 40));
    for (const k of fields) {
      if (!Object.prototype.hasOwnProperty.call(rec, k)) continue;
      let v = rec[k];
      if (TIME_FIELDS.includes(k)) {
        if (v === null) out[k] = null;
        else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
        else if (typeof v === 'string' && Number.isFinite(Date.parse(v))) out[k] = v;
        else dropped.push(k);
        continue;
      }
      if (SHORT_TEXT.includes(k)) {
        if (typeof v === 'string' && v.length <= 2000) out[k] = v;
        else if (v != null) dropped.push(k);
        continue;
      }
      if (k === 'source' || k === 'format') {
        v = smallJson(v);
        if (v === undefined) dropped.push(k);
        else out[k] = v;
        continue;
      }
      if (k === 'reasons') {
        out[k] = Array.isArray(v) ? v.slice(0, 200).map((r) => (isPlain(r) ? reason(String(r.code || '').slice(0, 40), String(r.where || '').slice(0, 200), r.detail) : reason('unknown'))) : [];
        continue;
      }
      out[k] = v; // ids, card text and stored records: checked by checkRecord, never changed
    }
    if (store === 'superseded' || store === 'quarantine') {
      const inner = out.record;
      if (store === 'superseded') {
        const c = isPlain(inner) && out.store !== 'superseded' && out.store !== 'quarantine' ? cleanNextRecord(out.store, inner) : null;
        if (!c) return null;
        out.record = c.rec;
      }
    }
    return { rec: out, dropped };
  }

  // ------------------------------------------------------------------ quarantine
  /** The quarantine row for a record that failed. Kept whole; never listed or loaded. */
  function quarantineRow(store, itemId, record, reasons, now, fingerprint, source) {
    // The id comes from the content only (not from when it was copied), so a rerun finds the same row.
    const content = !isPlain(record) ? record : typeof record.raw === 'string' ? record.raw : record.rawRecord !== undefined ? record.rawRecord : record.value !== undefined ? record.value : record.line !== undefined ? record.line : record;
    const text = typeof content === 'string' ? content : safeText(content);
    const fp = fingerprint(text);
    return {
      id: `${store}\u0000${String(itemId ?? '').slice(0, 2048)}\u0000${fp}`,
      store,
      itemId: itemId == null ? null : String(itemId).slice(0, 2048),
      record,
      reasons: reasons.slice(0, 50),
      at: now,
      source: source || (record && record.source) || null,
    };
  }
  function safeText(v) {
    try {
      return JSON.stringify(v ?? null) ?? 'null';
    } catch {
      return String(v);
    }
  }

  // ------------------------------------------------------------------ zip entries
  const ZIP = Object.freeze({ entries: 10000, backupBytes: 8 * 1024 * MiB, ratio: 1100 });
  /** Problems with a zip entry before it is read (bad name, size, or compression ratio). */
  function zipEntryProblem(entry, listLength) {
    if (listLength > ZIP.entries) return 'This zip file has far more files in it than a Spellforge backup.';
    const name = String(entry.name || '');
    if (!name || name.length > 1024 || /[\u0000-\u001f]/.test(name) || /(^|[\\/])\.\.([\\/]|$)/.test(name) || /^([\\/]|[a-z]:)/i.test(name)) return 'This zip file has a file with an unsafe name in it, so it was not opened.';
    if (!(entry.size >= 0) || entry.size > ZIP.backupBytes) return 'The backup inside this zip file is far bigger than any Spellforge backup, so it was not opened.';
    if (entry.method === 8 && entry.size > 1024 * 1024 && entry.size / Math.max(1, entry.compressedSize) > ZIP.ratio) return "This zip file is packed in a way no real backup is (it would grow far too big when opened), so it was not opened.";
    return null;
  }
  /**
   * Passes the bytes of a zip entry through, stopping as soon as more come out than the entry
   * says it holds (a zip made to grow without end is stopped early, not at its end).
   */
  function capStream(stream, max) {
    let n = 0;
    return stream.pipeThrough(
      new TransformStream({
        transform(chunk, ctl) {
          n += chunk.length;
          if (n > max) throw new Error('This backup file holds more than it says it does, so reading it was stopped. Nothing was added from it.');
          ctl.enqueue(chunk);
        },
      }),
    );
  }

  NS.guard = { LIMITS, ZIP, WORDS, SAFE_SETTINGS, STORE_FIELDS, describe, checkCardText, checkSetting, checkRecord, cleanNextRecord, quarantineRow, zipEntryProblem, capStream, pictureKind, fontKind };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS.guard;
})(typeof globalThis !== 'undefined' ? globalThis : this);
