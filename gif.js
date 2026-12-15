/* Small GIF89a writer for the viewer's "Save GIF" tool.
 *
 * Why the files stay small without losing quality:
 *   - one palette for the whole animation, with every temperature color stored exactly (the map is flat colors, so nothing needs dithering)
 *   - after the first frame only the rectangle that changed is stored, and unchanged pixels inside it are transparent, which LZW squeezes to almost nothing
 *   - identical neighbouring frames are merged into one longer frame
 * Works in the browser (window.Gif) and in Node (module.exports), so the tests can decode what it writes. */
(function (root) {
'use strict';

// ---------------------------------------------------------------- LZW, the variable-code-length kind GIF uses
const KEYS = 1 << 20;                                   // (prefix code << 8) | next pixel
let stamp = null, value = null, gen = 0;
function lzw(px, minCode) {
  if (!stamp) { stamp = new Int32Array(KEYS); value = new Int32Array(KEYS); }
  const clear = 1 << minCode, eoi = clear + 1;
  let out = new Uint8Array(Math.max(4096, px.length >> 2)), op = 0, acc = 0, have = 0;
  let bits = minCode + 1, maxcode = (1 << bits) - 1, free = eoi + 1, resetting = false;
  gen++;
  const put = (code) => {
    acc |= code << have; have += bits;
    while (have >= 8) {
      if (op === out.length) { const g = new Uint8Array(out.length * 2); g.set(out); out = g; }
      out[op++] = acc & 255; acc >>>= 8; have -= 8;
    }
    if (free > maxcode || resetting) {
      if (resetting) { bits = minCode + 1; maxcode = (1 << bits) - 1; resetting = false; }
      else { bits++; maxcode = bits === 12 ? 4096 : (1 << bits) - 1; }
    }
  };
  put(clear);
  let prefix = px[0];
  for (let i = 1; i < px.length; i++) {
    const k = px[i], key = (prefix << 8) | k;
    if (stamp[key] === gen) { prefix = value[key]; continue; }
    put(prefix);
    if (free < 4096) { stamp[key] = gen; value[key] = free++; }
    else { gen++; free = clear + 2; resetting = true; put(clear); }
    prefix = k;
  }
  put(prefix); put(eoi);
  if (have > 0) { if (op === out.length) { const g = new Uint8Array(out.length + 1); g.set(out); out = g; } out[op++] = acc & 255; }
  return out.subarray(0, op);
}

// ---------------------------------------------------------------- the file
class GifWriter {
  /** palette: Uint8Array(768); every frame may use transparent index `transparent` (255 by default) */
  constructor(width, height, palette, transparent = 255) {
    this.parts = []; this.bytes = 0; this.transparent = transparent;
    const head = new Uint8Array(13 + 768 + 19);
    head.set([71, 73, 70, 56, 57, 97]);                                        // GIF89a
    head.set([width & 255, width >> 8, height & 255, height >> 8, 0xF7, 0, 0], 6);   // global palette of 256
    head.set(palette, 13);
    head.set([0x21, 0xFF, 0x0B, 78, 69, 84, 83, 67, 65, 80, 69, 50, 46, 48, 3, 1, 0, 0, 0], 13 + 768);   // NETSCAPE2.0, loop forever
    this.add(head);
  }
  add(a) { this.parts.push(a); this.bytes += a.length; }
  /** indices: the pixels of the w x h rectangle at (x, y); delay in 1/100 s */
  frame(x, y, w, h, indices, delay) {
    const head = new Uint8Array(8 + 10 + 1);
    head.set([0x21, 0xF9, 4, (1 << 2) | 1, delay & 255, (delay >> 8) & 255, this.transparent, 0]);   // leave in place, one transparent color
    head.set([0x2C, x & 255, x >> 8, y & 255, y >> 8, w & 255, w >> 8, h & 255, h >> 8, 0], 8);
    head[18] = 8;                                                              // minimum code size
    this.add(head);
    const data = lzw(indices, 8), blocks = new Uint8Array(data.length + Math.ceil(data.length / 255) + 1);
    let p = 0;
    for (let i = 0; i < data.length; i += 255) {
      const n = Math.min(255, data.length - i);
      blocks[p++] = n; blocks.set(data.subarray(i, i + n), p); p += n;
    }
    this.add(blocks.subarray(0, p + 1));                                       // the last byte is the 0 block terminator
  }
  finish() {
    this.add(new Uint8Array([0x3B]));
    const out = new Uint8Array(this.bytes);
    let p = 0;
    for (const a of this.parts) { out.set(a, p); p += a.length; }
    return out;
  }
}

// ---------------------------------------------------------------- palette
/** counts: Map of 0xRRGGBB -> number of pixels. Returns up to n colors (median cut: split the box with the widest range, at the weighted middle). */
function medianCut(counts, n) {
  const items = [];
  for (const [c, k] of counts) items.push([(c >> 16) & 255, (c >> 8) & 255, c & 255, k]);
  if (items.length <= n) return items.map((t) => (t[0] << 16) | (t[1] << 8) | t[2]);
  const range = (list) => {
    const lo = [255, 255, 255], hi = [0, 0, 0];
    for (const t of list) for (let c = 0; c < 3; c++) { if (t[c] < lo[c]) lo[c] = t[c]; if (t[c] > hi[c]) hi[c] = t[c]; }
    let ch = 0, w = 0;
    for (let c = 0; c < 3; c++) { const r = (hi[c] - lo[c]) * [2, 4, 3][c]; if (r > w) { w = r; ch = c; } }
    return { ch, w };
  };
  const boxes = [{ list: items, ...range(items) }];
  while (boxes.length < n) {
    let b = 0;
    for (let i = 1; i < boxes.length; i++) if (boxes[i].w > boxes[b].w) b = i;
    if (boxes[b].w === 0) break;
    const { list, ch } = boxes[b];
    list.sort((a, c) => a[ch] - c[ch]);
    let total = 0; for (const t of list) total += t[3];
    let run = 0, cut = 1;
    for (let i = 0; i < list.length - 1; i++) { run += list[i][3]; cut = i + 1; if (run >= total / 2) break; }
    const a = list.slice(0, cut), c = list.slice(cut);
    boxes.splice(b, 1, { list: a, ...range(a) }, { list: c, ...range(c) });
  }
  return boxes.map(({ list }) => {
    let r = 0, g = 0, b = 0, w = 0;
    for (const t of list) { r += t[0] * t[3]; g += t[1] * t[3]; b += t[2] * t[3]; w += t[3]; }
    return (Math.round(r / w) << 16) | (Math.round(g / w) << 8) | Math.round(b / w);
  });
}

/** Maps any color to its palette index: exact when it is in the palette, else the nearest (cached). */
class Palette {
  constructor(colors) {
    this.colors = colors; this.cache = new Map();
    colors.forEach((c, i) => { if (!this.cache.has(c)) this.cache.set(c, i); });
  }
  bytes(transparent = 255) {
    const out = new Uint8Array(768);
    this.colors.forEach((c, i) => { out[3 * i] = c >> 16; out[3 * i + 1] = (c >> 8) & 255; out[3 * i + 2] = c & 255; });
    return out;
  }
  index(c) {
    let i = this.cache.get(c);
    if (i !== undefined) return i;
    const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
    let best = 1e18;
    i = 0;
    for (let k = 0; k < this.colors.length; k++) {
      const p = this.colors[k], dr = r - (p >> 16), dg = g - ((p >> 8) & 255), db = b - (p & 255);
      const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (d < best) { best = d; i = k; }
    }
    this.cache.set(c, i);
    return i;
  }
}

root.Gif = { GifWriter, Palette, medianCut, lzw };
if (typeof module !== 'undefined') module.exports = root.Gif;
})(typeof window !== 'undefined' ? window : globalThis);
