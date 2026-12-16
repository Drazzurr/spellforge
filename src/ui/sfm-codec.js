/*
 * Spellforge migration: lossless JSON encoding for anything browser storage can hold.
 *
 * IndexedDB keeps structured-clone values (strings, numbers, objects, ArrayBuffers, typed
 * arrays, Blobs, Dates, Maps, Sets). Backups and test fixtures are JSON, so values that JSON
 * can't hold are wrapped as { "$sf": "<type>", ... } and turned back on the way in. Strings,
 * including card JSON, are never touched, so a card's original text comes back byte for byte.
 */
(function (root) {
  const NS = (root.SpellforgeMigrate = root.SpellforgeMigrate || {});
  if (NS.codec) return;

  const TAG = '$sf';
  const b64 = {
    encode(bytes) {
      if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(s);
    },
    decode(str) {
      if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(str, 'base64'));
      const s = atob(str);
      const out = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
      return out;
    },
  };
  const TYPED = ['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'];

  /** Encodes a value for JSON. Async because Blobs can only be read asynchronously. */
  async function encode(v) {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : { [TAG]: 'num', v: String(v) };
    if (typeof v === 'undefined') return { [TAG]: 'undef' };
    if (typeof v === 'bigint') return { [TAG]: 'bigint', v: v.toString() };
    if (v instanceof Date) return { [TAG]: 'date', v: v.getTime() };
    if (typeof ArrayBuffer !== 'undefined' && v instanceof ArrayBuffer) return { [TAG]: 'ab', b: b64.encode(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) {
      const name = v.constructor && v.constructor.name;
      return { [TAG]: 'view', t: TYPED.includes(name) ? name : 'Uint8Array', b: b64.encode(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    }
    if (typeof Blob !== 'undefined' && v instanceof Blob) {
      const out = { [TAG]: 'blob', type: v.type || '', b: b64.encode(new Uint8Array(await v.arrayBuffer())) };
      if (typeof File !== 'undefined' && v instanceof File) Object.assign(out, { [TAG]: 'file', name: v.name, lastModified: v.lastModified });
      return out;
    }
    if (v instanceof Map) return { [TAG]: 'map', v: await Promise.all([...v].map(async ([k, x]) => [await encode(k), await encode(x)])) };
    if (v instanceof Set) return { [TAG]: 'set', v: await Promise.all([...v].map(encode)) };
    if (Array.isArray(v)) return Promise.all(v.map(encode));
    if (typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v)) out[k] = await encode(v[k]);
      // A stored object that happens to have our tag key is escaped so it isn't misread.
      if (Object.hasOwn(out, TAG)) return { [TAG]: 'obj', v: out };
      return out;
    }
    return { [TAG]: 'unknown', v: String(v) };
  }

  // Field names are copied as plain data: a field called "__proto__" stays a field and never
  // becomes the object's prototype (backups are files anyone could have edited).
  function setOwn(out, k, val) {
    if (k === '__proto__') Object.defineProperty(out, k, { value: val, enumerable: true, writable: true, configurable: true });
    else out[k] = val;
  }
  const MAX_DEPTH = 200;
  /** Decodes a value read from JSON. Never calls anything the file names; nesting is limited. */
  function decode(v, depth = 0) {
    if (v === null || typeof v !== 'object') return v;
    if (depth > MAX_DEPTH) throw new Error('This data is nested far deeper than anything Spellforge saves.');
    if (Array.isArray(v)) return v.map((x) => decode(x, depth + 1));
    const t = Object.prototype.hasOwnProperty.call(v, TAG) ? v[TAG] : undefined;
    if (t === undefined) {
      const out = {};
      for (const k of Object.keys(v)) setOwn(out, k, decode(v[k], depth + 1));
      return out;
    }
    const str = (x) => (typeof x === 'string' ? x : '');
    try {
      return decodeTagged(v, t, depth, str);
    } catch (err) {
      if (err && /nested far deeper/.test(err.message)) throw err;
      return v; // a damaged tagged value is kept as it is rather than guessed at
    }
  }
  function decodeTagged(v, t, depth, str) {
    switch (t) {
      case 'num':
        return Number(str(v.v));
      case 'undef':
        return undefined;
      case 'bigint':
        return /^-?\d{1,5000}$/.test(str(v.v)) ? BigInt(v.v) : v;
      case 'date':
        return new Date(typeof v.v === 'number' ? v.v : NaN);
      case 'ab':
        return b64.decode(str(v.b)).buffer;
      case 'view': {
        // Only the typed-array kinds browser storage holds; never a constructor the file names.
        const bytes = b64.decode(str(v.b));
        const name = TYPED.includes(v.t) ? v.t : 'Uint8Array';
        const C = (typeof globalThis !== 'undefined' && typeof globalThis[name] === 'function' && globalThis[name]) || Uint8Array;
        const per = C.BYTES_PER_ELEMENT || 1;
        if (bytes.byteLength % per) return new Uint8Array(bytes.buffer, 0, bytes.byteLength);
        return new C(bytes.buffer, 0, bytes.byteLength / per);
      }
      case 'blob':
        return typeof Blob !== 'undefined' ? new Blob([b64.decode(str(v.b))], { type: str(v.type).slice(0, 200) }) : b64.decode(str(v.b));
      case 'file':
        return typeof File !== 'undefined' ? new File([b64.decode(str(v.b))], str(v.name).slice(0, 1000), { type: str(v.type).slice(0, 200), lastModified: typeof v.lastModified === 'number' ? v.lastModified : 0 }) : b64.decode(str(v.b));
      case 'map':
        return Array.isArray(v.v) ? new Map(v.v.filter(Array.isArray).map(([k, x]) => [decode(k, depth + 1), decode(x, depth + 1)])) : v;
      case 'set':
        return Array.isArray(v.v) ? new Set(v.v.map((x) => decode(x, depth + 1))) : v;
      case 'obj': {
        if (!v.v || typeof v.v !== 'object' || Array.isArray(v.v)) return v;
        const out = {};
        for (const k of Object.keys(v.v)) setOwn(out, k, decode(v.v[k], depth + 1));
        return out;
      }
      default:
        return v; // unknown tag from a newer version: keep it as it is
    }
  }

  /** Stable 64-bit-ish fingerprint of a string (two FNV-1a passes), for "has this changed?". */
  function fingerprint(str) {
    str = String(str);
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + i), 0x5bd1e995) >>> 0;
    }
    return `${str.length.toString(36)}-${h1.toString(36)}-${h2.toString(36)}`;
  }

  /** True when a string is a saved Card Conjurer card (same test the app's storage shim uses). */
  function looksLikeCard(value) {
    if (typeof value !== 'string' || value.length < 20 || value[0] !== '{') return false;
    try {
      const o = JSON.parse(value);
      return !!o && typeof o === 'object' && Array.isArray(o.frames) && typeof o.text === 'object';
    } catch {
      return false;
    }
  }

  NS.codec = { encode, decode, fingerprint, looksLikeCard, TAG };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS.codec;
})(typeof globalThis !== 'undefined' ? globalThis : this);
