/*
 * Spellforge: a small streaming ZIP writer and reader for backup files.
 *
 * Writes one entry at a time without holding the whole file in memory: data is compressed
 * with the browser's own CompressionStream ('deflate-raw') as it arrives and handed to a
 * sink (a file on disk, or Blob parts). Sizes and checksums come after each entry's data
 * (a "data descriptor"), and ZIP64 records are used for entries and files past 4 GB, so a
 * library of any size fits. The result opens in Windows Explorer, 7-Zip and JSZip.
 *
 * Reads the same files back (and ordinary ZIP files made by other tools, stored or
 * deflated) as a stream, checking each entry's CRC-32 at the end.
 *
 * Shared by the current Spellforge app (Settings > Export backup / Import backup) and the
 * new Spellforge's migration code, which reads these files with SpellforgeMigrate.backup.
 */
(function (root) {
  const NS = (root.SpellforgeMigrate = root.SpellforgeMigrate || {});
  if (NS.zip) return;

  // ------------------------------------------------------------------ CRC-32
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  /** Continues a CRC-32 (pass the previous result, or 0 to start). */
  function crc32(bytes, crc = 0) {
    let c = ~crc >>> 0;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return ~c >>> 0;
  }

  const enc = new TextEncoder();
  const U32 = 0xffffffff;

  /** Little-endian byte writer. */
  function bytes(size) {
    const b = new Uint8Array(size);
    const v = new DataView(b.buffer);
    let p = 0;
    return {
      b,
      u16: (x) => (v.setUint16(p, x, true), (p += 2)),
      u32: (x) => (v.setUint32(p, x >>> 0, true), (p += 4)),
      u64: (x) => (v.setUint32(p, x % 0x100000000, true), v.setUint32(p + 4, Math.floor(x / 0x100000000), true), (p += 8)),
      raw: (a) => (b.set(a, p), (p += a.length)),
    };
  }
  function dosTime(d) {
    const year = Math.max(1980, d.getFullYear());
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
      date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    };
  }
  const canDeflate = () => typeof root.CompressionStream === 'function' && (() => {
    try {
      new root.CompressionStream('deflate-raw');
      return true;
    } catch {
      return false;
    }
  })();

  // ------------------------------------------------------------------ sinks
  /** Collects the file into Blob parts (a few MB each). finish() gives the Blob. */
  function blobSink(type = 'application/zip') {
    const parts = [];
    let pending = [];
    let size = 0;
    return {
      async write(chunk) {
        pending.push(chunk);
        size += chunk.length;
        if (size >= 4 * 1024 * 1024) {
          parts.push(new Blob(pending));
          pending = [];
          size = 0;
        }
      },
      async close() {
        if (pending.length) parts.push(new Blob(pending));
        pending = [];
      },
      blob: () => new Blob(parts, { type }),
    };
  }
  /** Writes to a FileSystemWritableFileStream (showSaveFilePicker), in chunks of a few MB. */
  function writableSink(writable) {
    let pending = [];
    let size = 0;
    const flush = async () => {
      if (!pending.length) return;
      const out = new Uint8Array(size);
      let p = 0;
      for (const c of pending) out.set(c, p), (p += c.length);
      pending = [];
      size = 0;
      await writable.write(out);
    };
    return {
      async write(chunk) {
        pending.push(chunk);
        size += chunk.length;
        if (size >= 4 * 1024 * 1024) await flush();
      },
      async close() {
        await flush();
        await writable.close();
      },
      async abort() {
        pending = [];
        try {
          await writable.abort();
        } catch {}
      },
    };
  }

  // ------------------------------------------------------------------ writer
  /**
   * createWriter(sink) -> { add(name, data, opts), finish() }.
   * `data` is a string, a Uint8Array, or an (async) iterable of strings / Uint8Arrays.
   * opts.compress (default true) deflates when the browser can. Entries are written in order.
   */
  function createWriter(sink, { now = new Date() } = {}) {
    let offset = 0;
    const central = [];
    const { time, date } = dosTime(now);
    const out = async (chunk) => {
      offset += chunk.length;
      await sink.write(chunk);
    };

    async function add(name, data, { compress = true } = {}) {
      const nameBytes = enc.encode(name);
      const deflate = compress && canDeflate();
      const method = deflate ? 8 : 0;
      const start = offset;
      // Local header: sizes and CRC follow the data (flag bit 3). The ZIP64 extra field says
      // the descriptor's sizes are 8 bytes, so any size fits.
      const h = bytes(30 + nameBytes.length + 20);
      h.u32(0x04034b50);
      h.u16(45); // version needed: ZIP64
      h.u16(0x0808); // bit 3: data descriptor; bit 11: UTF-8 name
      h.u16(method);
      h.u16(time);
      h.u16(date);
      h.u32(0);
      h.u32(U32);
      h.u32(U32);
      h.u16(nameBytes.length);
      h.u16(20);
      h.raw(nameBytes);
      h.u16(0x0001);
      h.u16(16);
      h.u64(0);
      h.u64(0);
      await out(h.b);

      let crc = 0;
      let size = 0;
      let csize = 0;
      const chunks = (async function* () {
        if (typeof data === 'string') yield enc.encode(data);
        else if (data instanceof Uint8Array) yield data;
        else
          for await (const c of data) {
            const b = typeof c === 'string' ? enc.encode(c) : c;
            if (b.length) yield b;
          }
      })();

      if (!deflate) {
        for await (const b of chunks) {
          crc = crc32(b, crc);
          size += b.length;
          csize += b.length;
          await out(b);
        }
      } else {
        const cs = new root.CompressionStream('deflate-raw');
        const w = cs.writable.getWriter();
        const r = cs.readable.getReader();
        const pump = (async () => {
          for (;;) {
            const { value, done } = await r.read();
            if (done) break;
            csize += value.length;
            await out(value);
          }
        })();
        let failed = null;
        pump.catch((err) => (failed = err));
        try {
          for await (const b of chunks) {
            if (failed) throw failed;
            crc = crc32(b, crc);
            size += b.length;
            await w.ready;
            // Waits until the compressor has taken this chunk, so it never runs ahead of the file being written.
            await w.write(b);
          }
          await w.close();
        } catch (err) {
          try {
            await w.abort(err);
          } catch {}
          throw err;
        }
        await pump;
      }

      // Data descriptor with 8-byte sizes (ZIP64).
      const d = bytes(24);
      d.u32(0x08074b50);
      d.u32(crc);
      d.u64(csize);
      d.u64(size);
      await out(d.b);
      central.push({ nameBytes, method, crc, size, csize, start });
      return { name, size, compressedSize: csize, crc };
    }

    async function finish() {
      const cdStart = offset;
      for (const e of central) {
        const big = e.size >= U32 || e.csize >= U32 || e.start >= U32;
        const extra = big ? 28 : 0;
        const c = bytes(46 + e.nameBytes.length + extra);
        c.u32(0x02014b50);
        c.u16(45 | (3 << 8)); // made by: ZIP64-aware, Unix (keeps names as given)
        c.u16(45);
        c.u16(0x0808);
        c.u16(e.method);
        c.u16(time);
        c.u16(date);
        c.u32(e.crc);
        c.u32(big ? U32 : e.csize);
        c.u32(big ? U32 : e.size);
        c.u16(e.nameBytes.length);
        c.u16(extra);
        c.u16(0); // comment
        c.u16(0); // disk
        c.u16(0); // internal attributes
        c.u32(0o100644 << 16); // external attributes: a normal file
        c.u32(big ? U32 : e.start);
        c.raw(e.nameBytes);
        if (big) {
          c.u16(0x0001);
          c.u16(24);
          c.u64(e.size);
          c.u64(e.csize);
          c.u64(e.start);
        }
        await out(c.b);
      }
      const cdSize = offset - cdStart;
      const zip64 = cdStart >= U32 || cdSize >= U32 || central.length >= 0xffff;
      if (zip64) {
        const z = bytes(56 + 20);
        const z64At = offset;
        z.u32(0x06064b50);
        z.u64(44);
        z.u16(45);
        z.u16(45);
        z.u32(0);
        z.u32(0);
        z.u64(central.length);
        z.u64(central.length);
        z.u64(cdSize);
        z.u64(cdStart);
        z.u32(0x07064b50); // locator
        z.u32(0);
        z.u64(z64At);
        z.u32(1);
        await out(z.b);
      }
      const e = bytes(22);
      e.u32(0x06054b50);
      e.u16(0);
      e.u16(0);
      e.u16(zip64 ? 0xffff : central.length);
      e.u16(zip64 ? 0xffff : central.length);
      e.u32(zip64 ? U32 : cdSize);
      e.u32(zip64 ? U32 : cdStart);
      e.u16(0);
      await out(e.b);
      await sink.close();
      return { bytes: offset, entries: central.length };
    }

    return { add, finish };
  }

  // ------------------------------------------------------------------ reader
  const readAt = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());
  const dv = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u64 = (v, p) => v.getUint32(p, true) + v.getUint32(p + 4, true) * 0x100000000;

  /** True when a Blob/File starts like a ZIP file. */
  async function isZip(blob) {
    if (!blob || typeof blob.slice !== 'function' || blob.size < 22) return false;
    const b = await readAt(blob, 0, 4);
    return b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && (b[3] === 4 || b[3] === 6);
  }

  /** The entries of a ZIP file: [{ name, method, size, compressedSize, crc, offset }]. */
  async function entries(blob) {
    const tailLen = Math.min(blob.size, 22 + 0xffff + 20);
    const tail = await readAt(blob, blob.size - tailLen, blob.size);
    const tv = dv(tail);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--)
      if (tv.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    if (eocd < 0) throw new Error('This zip file is damaged or cut short (its table of contents is missing).');
    let count = tv.getUint16(eocd + 10, true);
    let cdSize = tv.getUint32(eocd + 12, true);
    let cdStart = tv.getUint32(eocd + 16, true);
    if (count === 0xffff || cdSize === U32 || cdStart === U32) {
      const loc = eocd - 20;
      if (loc < 0 || tv.getUint32(loc, true) !== 0x07064b50) throw new Error('This zip file is damaged (its large-file record is missing).');
      const z64At = u64(tv, loc + 8);
      const z = dv(await readAt(blob, z64At, z64At + 56));
      if (z.getUint32(0, true) !== 0x06064b50) throw new Error('This zip file is damaged (its large-file record is wrong).');
      count = u64(z, 32);
      cdSize = u64(z, 40);
      cdStart = u64(z, 48);
    }
    if (cdStart + cdSize > blob.size) throw new Error('This zip file is cut short (it may not have finished downloading).');
    const cd = await readAt(blob, cdStart, cdStart + cdSize);
    const v = dv(cd);
    const out = [];
    const dec = new TextDecoder();
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (v.getUint32(p, true) !== 0x02014b50) throw new Error('This zip file is damaged (its table of contents is broken).');
      const flags = v.getUint16(p + 8, true);
      const method = v.getUint16(p + 10, true);
      const crc = v.getUint32(p + 16, true);
      let compressedSize = v.getUint32(p + 20, true);
      let size = v.getUint32(p + 24, true);
      const nameLen = v.getUint16(p + 28, true);
      const extraLen = v.getUint16(p + 30, true);
      const commentLen = v.getUint16(p + 32, true);
      let offset = v.getUint32(p + 42, true);
      const name = dec.decode(cd.subarray(p + 46, p + 46 + nameLen));
      // ZIP64 extra field: only the values marked 0xFFFFFFFF are in it, in this order.
      let x = p + 46 + nameLen;
      const xEnd = x + extraLen;
      while (x + 4 <= xEnd) {
        const id = v.getUint16(x, true);
        const len = v.getUint16(x + 2, true);
        if (id === 0x0001) {
          let q = x + 4;
          if (size === U32) (size = u64(v, q)), (q += 8);
          if (compressedSize === U32) (compressedSize = u64(v, q)), (q += 8);
          if (offset === U32) (offset = u64(v, q)), (q += 8);
        }
        x += 4 + len;
      }
      out.push({ name, method, flags, size, compressedSize, crc, offset });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
  }

  /** The data of one entry as a ReadableStream of bytes. Errors if its CRC-32 doesn't match. */
  async function openEntry(blob, entry) {
    if (entry.flags & 1) throw new Error('This zip file is password-protected, which Spellforge can\'t open.');
    if (entry.method !== 0 && entry.method !== 8) throw new Error('This zip file uses a kind of compression Spellforge can\'t read. Make the zip again with Windows ("Send to > Compressed folder") or open the .sfbackup file inside it.');
    const lh = dv(await readAt(blob, entry.offset, entry.offset + 30));
    if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('This zip file is damaged (an entry header is missing).');
    const dataStart = entry.offset + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    if (dataStart + entry.compressedSize > blob.size) throw new Error('This zip file is cut short (it may not have finished downloading).');
    let stream = blob.slice(dataStart, dataStart + entry.compressedSize).stream();
    if (entry.method === 8) {
      if (typeof root.DecompressionStream !== 'function') throw new Error('This browser is too old to open zip backups. Update it, or open the .sfbackup file inside the zip instead.');
      stream = stream.pipeThrough(new root.DecompressionStream('deflate-raw'));
    }
    let crc = 0;
    let size = 0;
    return stream.pipeThrough(
      new TransformStream({
        transform(chunk, ctl) {
          crc = crc32(chunk, crc);
          size += chunk.length;
          ctl.enqueue(chunk);
        },
        flush() {
          if (crc !== entry.crc >>> 0 || size !== entry.size) throw new Error('This backup file is damaged (its check numbers don\'t match). Try copying or downloading it again.');
        },
      }),
    );
  }

  /** The entry's data as a Blob (small entries, e.g. a README). */
  async function readEntry(blob, entry) {
    return new Response(await openEntry(blob, entry)).blob();
  }

  /** The backup entry of a Spellforge backup zip (the first *.sfbackup file), or null. */
  async function findBackup(blob) {
    const list = await entries(blob);
    return list.find((e) => /\.sfbackup$/i.test(e.name) && !/(^|\/)(__MACOSX|\.)/.test(e.name)) || null;
  }

  NS.zip = { crc32, createWriter, blobSink, writableSink, isZip, entries, openEntry, readEntry, findBackup, canDeflate };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS.zip;
})(typeof globalThis !== 'undefined' ? globalThis : this);
