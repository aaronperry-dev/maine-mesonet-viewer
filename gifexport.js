/* "Save GIF": renders the map frame by frame and encodes it with gif.js.
 * The picture is always framed on Maine (a box just outside the state), whatever the screen shows. Layers, theme and color steps follow the page.
 * It draws at its own size (not a screenshot), so the text is sharp. */
'use strict';
window.GifExport = (function () {
const { GifWriter, Palette, medianCut } = window.Gif;
const pack = (r, g, b) => (r << 16) | (g << 8) | b;
const css = (n) => pack(parseInt(n.slice(1, 3), 16), parseInt(n.slice(3, 5), 16), parseInt(n.slice(5, 7), 16));
const RAD = Math.PI / 180;
const THEME = {
  light: { bg: '#ffffff', text: '#1a2230', muted: '#5b6676', panel: 'rgba(255,255,255,.94)' },
  dark: { bg: '#151b23', text: '#e6eaee', muted: '#9aa6b4', panel: 'rgba(24,31,40,.94)' },
};
const FONT = '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
const TITLE = 'Maine Mesonet 2.5 km Temperature';
const CREDIT = 'Data compiled and map created by Aaron Perry (aaronperry-dev.github.io). Not affiliated with the Maine Mesonet program or the University of Maine.';
const tick = () => new Promise((r) => setTimeout(r, 0));

/** frame indexes for the period and step, oldest first, always ending on the newest frame */
function pick(total, hours, stepMin) {
  const out = [], last = total - 1, first = Math.max(0, last - Math.round(hours * 12));
  for (let i = last; i >= first; i -= Math.max(1, Math.round(stepMin / 5))) out.unshift(i);
  return out;
}
// The frame: Maine's extent (43.06-47.46 N, 71.08-66.95 W) plus a little room, so station labels at the edge stay whole.
const BOX = { s: 42.94, n: 47.58, w: -71.28, e: -66.75 };
const CSS_W = 480;                                   // the map is laid out as if 480 CSS px wide, then scaled to the chosen width
const merc = (lat) => (1 - Math.log(Math.tan(lat * RAD) + 1 / Math.cos(lat * RAD)) / Math.PI) / 2;
/** a stand-in for the Leaflet map that shows BOX (Web Mercator); the height follows from Maine's shape */
function makeView() {
  const S = CSS_W * 360 / (BOX.e - BOX.w), x0 = S * (BOX.w + 180) / 360, y0 = S * merc(BOX.n);
  const size = { x: CSS_W, y: Math.round(S * merc(BOX.s) - y0) }, id = (p) => ({ x: p.x !== undefined ? p.x : p[0], y: p.y !== undefined ? p.y : p[1] });
  return {
    getSize: () => size, getZoom: () => Math.log2(S / 256), getPixelOrigin: () => ({ x: x0, y: y0 }),
    containerPointToLayerPoint: id, layerPointToContainerPoint: id,
    containerPointToLatLng(p) { p = id(p); return { lng: (x0 + p.x) / S * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * (y0 + p.y) / S))) / RAD }; },
    latLngToContainerPoint(q) { const lat = q.lat !== undefined ? q.lat : q[0], lng = q.lng !== undefined ? q.lng : q[1]; return { x: S * (lng + 180) / 360 - x0, y: S * merc(lat) - y0 }; },
  };
}
/** layout in output pixels */
function layout(map, width) {
  const size = map.getSize(), s = width / size.x, u = Math.max(0.8, width / 640);
  const W = Math.round(width), mapH = Math.round(size.y * s), pad = Math.round(10 * u);
  const head = Math.round(52 * u), legend = Math.round(46 * u), line = Math.round(13 * u);
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = `${Math.round(10.5 * u)}px ${FONT}`;
  const lines = [];
  let cur = '';
  for (const w of CREDIT.split(' ')) {
    if (cur && probe.measureText(cur + ' ' + w).width > W - 2 * pad) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  lines.push(cur);
  const foot = lines.length * line + Math.round(8 * u);
  return { s, u, W, mapH, pad, head, legend, foot, lines, line, H: head + mapH + legend + foot, mapY: head };
}
function dims(width, count) {
  const L = layout(makeView(), width);
  return { w: L.W, h: L.H, frames: count };
}

async function run(opt, api, progress, cancelled) {
  const { BM, S, ramp, shadeRGB, frame } = api, map = makeView();
  const man = S.man, theme = document.body.classList.contains('dark') ? THEME.dark : THEME.light;
  const ids = pick(man.frames.length, opt.hours, opt.step);
  const L = layout(map, opt.width), { s, u, W, H, mapH, mapY, pad } = L;

  // ---- 1. the data for every frame
  const planes = [];
  for (let i = 0; i < ids.length; i += 4) {
    progress(`Loading data ${i} of ${ids.length}`, i / ids.length * 0.15);
    const got = await Promise.all(ids.slice(i, i + 4).map((k) => frame(man.frames[k])));
    got.forEach((f) => planes.push(f));
    if (cancelled()) return null;
  }
  const grid = man.grid, ncell = grid.nx * grid.ny;
  const value = (f, k) => f.meta.offset + (f.planes[k] - 1) * f.meta.step;
  const stepKey = (v) => (S.shade === 5 ? ramp.levels.filter((l) => v >= l).length : Math.floor(v / S.shade));
  const colorOf = new Map();                                                // step -> 0xRRGGBB, the same colors the page draws
  const shade = (v) => { const q = stepKey(v); let c = colorOf.get(q); if (c === undefined) colorOf.set(q, (c = pack(...shadeRGB(ramp, v)))); return c; };
  let lo = 1e9, hi = -1e9;
  for (const f of planes) for (let k = 0; k < ncell; k++) if (f.planes[k]) { const v = value(f, k); if (v < lo) lo = v; if (v > hi) hi = v; }
  for (const k of ids) for (const v of man.frames[k].obs) if (v !== null) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const first = planes[0].planes, hasData = (k) => first[k] !== 0;

  // ---- 2. the map pictures, drawn at output size
  progress('Drawing the map', 0.17);
  const snap = BM.snapshot(s, map);
  const full = document.createElement('canvas'); full.width = W; full.height = H;
  const fx = full.getContext('2d', { willReadFrequently: true });
  fx.fillStyle = theme.bg; fx.fillRect(0, 0, W, H);
  const place = (cv, ctx) => ctx.drawImage(cv, cv.box.x * s, mapY + cv.box.y * s, cv.box.w * s, cv.box.h * s);
  fx.save(); fx.beginPath(); fx.rect(0, mapY, W, mapH); fx.clip();
  place(snap.base, fx);
  fx.restore();
  const baseImg = fx.getImageData(0, 0, W, H).data;                          // base map only, for the data's opacity
  const over = document.createElement('canvas'); over.width = W; over.height = H;
  const ox = over.getContext('2d', { willReadFrequently: true });
  ox.save(); ox.beginPath(); ox.rect(0, mapY, W, mapH); ox.clip(); place(snap.top, ox); ox.restore();
  const overImg = ox.getImageData(0, 0, W, H).data;
  fx.drawImage(over, 0, 0);

  // legend, title and credit: everything that does not change between frames
  const ink = theme.text, muted = theme.muted;
  fx.textBaseline = 'alphabetic';
  fx.fillStyle = ink; fx.font = `700 ${Math.round(15 * u)}px ${FONT}`; fx.fillText(TITLE, pad, Math.round(20 * u));
  const L0 = Math.floor((lo - 2) / 10) * 10, L1 = Math.max(L0 + 30, Math.ceil((hi + 2) / 10) * 10);
  const ly = mapY + mapH + Math.round(14 * u), barH = Math.round(10 * u), barW = W - 2 * pad;
  fx.fillStyle = ink; fx.font = `700 ${Math.round(10.5 * u)}px ${FONT}`; fx.fillText('Temperature (°F)', pad, ly);
  const legendColors = [];
  for (let x = 0; x < barW; x++) {
    const c = shade(L0 + ((x + 0.5) / barW) * (L1 - L0)); legendColors.push(c);
    fx.fillStyle = '#' + c.toString(16).padStart(6, '0'); fx.fillRect(pad + x, ly + Math.round(5 * u), 1, barH);
  }
  fx.fillStyle = muted; fx.font = `${Math.round(10 * u)}px ${FONT}`; fx.textAlign = 'center';
  const every = L1 - L0 <= 40 ? 5 : 10;
  for (let v = L0; v <= L1; v += every) {
    const x = pad + ((v - L0) / (L1 - L0)) * barW;
    fx.textAlign = v === L0 ? 'left' : v === L1 ? 'right' : 'center';
    fx.fillText(String(v), v === L0 ? pad : v === L1 ? pad + barW : x, ly + Math.round(5 * u) + barH + Math.round(12 * u));
  }
  fx.textAlign = 'left'; fx.fillStyle = muted; fx.font = `${Math.round(10.5 * u)}px ${FONT}`;
  L.lines.forEach((t, i) => fx.fillText(t, pad, mapY + mapH + L.legend + (i + 1) * L.line - Math.round(2 * u)));
  const staticRGB = new Uint32Array(W * H), img = fx.getImageData(0, 0, W, H).data;
  for (let p = 0; p < W * H; p++) staticRGB[p] = pack(img[4 * p], img[4 * p + 1], img[4 * p + 2]);

  // ---- 3. which output pixel shows which grid cell (once)
  const g = grid, cellOf = new Int32Array(W * mapH).fill(-1), rp = [];
  const sin = new Float64Array(W), cos = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    const th = g.n * (map.containerPointToLatLng([(x + 0.5) / s, 0]).lng - g.lon0) * RAD;
    sin[x] = Math.sin(th); cos[x] = Math.cos(th);
  }
  for (let y = 0, p = 0; y < mapH; y++) {
    const rho = g.rf / Math.tan(Math.PI / 4 + (map.containerPointToLatLng([0, (y + 0.5) / s]).lat * RAD) / 2) ** g.n;
    for (let x = 0; x < W; x++, p++) {
      const i = Math.round((rho * sin[x] - g.x0) / g.dx), j = Math.round((g.rho0 - rho * cos[x] - g.y0) / g.dy);
      if (i >= 0 && i < g.nx && j >= 0 && j < g.ny && hasData(j * g.nx + i)) { cellOf[p] = j * g.nx + i; rp.push(p + mapY * W); }
    }
  }
  const rpa = Int32Array.from(rp), rcell = new Int32Array(rpa.length);
  for (let n = 0; n < rpa.length; n++) rcell[n] = cellOf[rpa[n] - mapY * W];

  // ---- 4. the palette: every temperature color exactly, the rest by median cut
  progress('Choosing colors', 0.2);
  const exact = new Set(legendColors);
  const stationColor = (v) => pack(...shadeRGB(ramp, v));
  for (const k of ids) for (const v of man.frames[k].obs) if (v !== null && v >= L0 && v <= L1) exact.add(stationColor(v));
  const others = new Map();
  const isRaster = new Uint8Array(W * H); for (const p of rpa) isRaster[p] = 1;
  for (let p = 0; p < W * H; p++) if (!isRaster[p]) others.set(staticRGB[p], (others.get(staticRGB[p]) || 0) + 1);
  for (const c of [css(theme.bg), css(theme.text), css(theme.muted), 0xffffff, 0x111111]) others.set(c, (others.get(c) || 0) + 50);
  for (const c of exact) others.delete(c);
  const exactList = [...exact].slice(0, 200);
  const room = 255 - exactList.length;
  const palette = new Palette([...exactList, ...medianCut(others, Math.max(8, room))].slice(0, 255));          // index 255 is kept for "unchanged"
  const writer = new GifWriter(W, H, palette.bytes(), 255);

  // ---- 5. the frames
  const dyn = document.createElement('canvas'); dyn.width = W; dyn.height = H;
  const dx = dyn.getContext('2d', { willReadFrequently: true });
  const rgb = new Uint32Array(W * H), last = new Uint32Array(W * H).fill(0xffffffff), prev = new Uint8Array(W * H).fill(255), cur = new Uint8Array(W * H);
  const cellColor = new Uint32Array(ncell), opacity = S.opacity;
  const fmt = (t, o) => t.toLocaleString('en-US', Object.assign({ timeZone: 'America/New_York' }, o));
  const labelRect = [0, Math.round(26 * u), W, L.head - Math.round(26 * u)];
  let pending = null, bytesBefore = 0;
  for (let n = 0; n < planes.length; n++) {
    if (cancelled()) return null;
    const f = planes[n], meta = f.meta, t = new Date(meta.time);
    for (let k = 0; k < ncell; k++) if (f.planes[k]) cellColor[k] = shade(value(f, k));
    rgb.set(staticRGB);
    for (let q = 0; q < rpa.length; q++) {
      const p = rpa[q];
      let c = cellColor[rcell[q]];
      if (opacity < 1) {
        const b = pack(baseImg[4 * p], baseImg[4 * p + 1], baseImg[4 * p + 2]);
        c = pack(...[16, 8, 0].map((sh) => Math.round(((c >> sh) & 255) * opacity + ((b >> sh) & 255) * (1 - opacity))));
      }
      const a = overImg[4 * p + 3];
      if (a) {
        const r = Math.round((overImg[4 * p] * a + ((c >> 16) & 255) * (255 - a)) / 255), gg = Math.round((overImg[4 * p + 1] * a + ((c >> 8) & 255) * (255 - a)) / 255), b = Math.round((overImg[4 * p + 2] * a + (c & 255) * (255 - a)) / 255);
        c = pack(r, gg, b);
      }
      rgb[p] = c;
    }
    // what changes in the header and at the stations, drawn on a transparent layer and blended in
    dx.clearRect(0, 0, W, H);
    dx.fillStyle = theme.bg; dx.fillRect(labelRect[0], labelRect[1], labelRect[2], labelRect[3]);
    dx.fillStyle = theme.text; dx.font = `700 ${Math.round(17 * u)}px ${FONT}`; dx.textAlign = 'left'; dx.textBaseline = 'alphabetic';
    dx.fillText(`${fmt(t, { weekday: 'short' })} ${fmt(t, { hour: 'numeric', minute: '2-digit' })} ET`, pad, Math.round(44 * u));
    dx.fillStyle = theme.muted; dx.font = `${Math.round(11 * u)}px ${FONT}`; dx.textAlign = 'right';
    dx.fillText(`${meta.time.slice(11, 16)}Z${meta.held ? ' · newest, still updating' : ''}`, W - pad, Math.round(44 * u));
    const boxes = [labelRect.slice()];
    if (S.stations) {
      dx.textAlign = 'center'; dx.textBaseline = 'middle';
      man.stations.forEach((st, k) => {
        const at = map.latLngToContainerPoint([st.lat, st.lon]), ob = meta.obs[k], x = at.x * s, y = mapY + at.y * s;
        if (at.x < 0 || at.y < 0 || at.x > map.getSize().x || at.y > map.getSize().y) return;
        if (ob === null) {
          dx.beginPath(); dx.arc(x, y, 5.5 * s, 0, 6.2832); dx.fillStyle = '#fff'; dx.fill(); dx.lineWidth = 2 * s; dx.strokeStyle = '#111'; dx.stroke();
          boxes.push([Math.floor(x - 8 * s), Math.floor(y - 8 * s), Math.ceil(16 * s), Math.ceil(16 * s)]);
          return;
        }
        const text = `${Math.round(ob)}°`;
        dx.font = `700 ${12.5 * s}px ${FONT}`;
        const w = dx.measureText(text).width + 18 * s, h = 23.5 * s;
        dx.beginPath(); if (dx.roundRect) dx.roundRect(x - w / 2, y - h / 2, w, h, 10 * s); else dx.rect(x - w / 2, y - h / 2, w, h);
        dx.fillStyle = theme.panel; dx.fill(); dx.lineWidth = 3 * s; dx.strokeStyle = '#' + stationColor(ob).toString(16).padStart(6, '0'); dx.stroke();
        dx.fillStyle = theme.text; dx.fillText(text, x, y + 0.5 * s);
        boxes.push([Math.floor(x - w / 2 - 2), Math.floor(y - h / 2 - 2), Math.ceil(w + 4), Math.ceil(h + 4)]);
      });
    }
    for (const [bx, by, bw, bh] of boxes) {
      const x0 = Math.max(0, bx), y0 = Math.max(0, by), w = Math.min(W - x0, bw), h = Math.min(H - y0, bh);
      if (w <= 0 || h <= 0) continue;
      const d = dx.getImageData(x0, y0, w, h).data;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const a = d[4 * (j * w + i) + 3];
        if (!a) continue;
        const p = (y0 + j) * W + x0 + i, c = rgb[p], q = 4 * (j * w + i);
        rgb[p] = a === 255 ? pack(d[q], d[q + 1], d[q + 2])
          : pack(Math.round((d[q] * a + ((c >> 16) & 255) * (255 - a)) / 255), Math.round((d[q + 1] * a + ((c >> 8) & 255) * (255 - a)) / 255), Math.round((d[q + 2] * a + (c & 255) * (255 - a)) / 255));
      }
    }
    // to palette indexes, and the rectangle that changed since the last frame
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) {
      if (rgb[p] === last[p]) continue;          // same color as in the last frame: same index (cur still holds it)
      const i = palette.index(rgb[p]);
      cur[p] = i;
      if (i !== prev[p]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    last.set(rgb);
    if (x1 < 0) { if (pending) pending.delay += opt.delay; }          // nothing changed: show the last frame longer
    else {
      if (pending) writer.frame(pending.x, pending.y, pending.w, pending.h, pending.px, pending.delay);
      const w = x1 - x0 + 1, h = y1 - y0 + 1, px = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const p = (y0 + y) * W + x0 + x;
        px[y * w + x] = cur[p] === prev[p] ? 255 : cur[p];
      }
      pending = { x: x0, y: y0, w, h, px, delay: opt.delay };
      prev.set(cur);
    }
    progress(`Frame ${n + 1} of ${planes.length}`, 0.2 + 0.8 * ((n + 1) / planes.length));
    await tick();
  }
  pending.delay += opt.hold;
  writer.frame(pending.x, pending.y, pending.w, pending.h, pending.px, pending.delay);
  return { bytes: writer.finish(), width: W, height: H, frames: planes.length, colors: palette.colors.length - 1, range: [L0, L1] };
}
return { run, pick, dims };
})();
