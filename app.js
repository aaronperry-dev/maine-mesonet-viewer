/* Maine Mesonet 2.5 km temperature viewer.  Each frame is a gzip file of one uint8 plane, the best estimate, on
 * RTMA's own Lambert conformal cells; 0 = outside Maine (see build.py encode()).
 * The page finds the cell under every screen pixel once per view, so changing frames is a table lookup. */
'use strict';
(function () {
const $ = (s) => document.querySelector(s);
const S = { man: null, i: 0, playing: false, opacity: 1, cur: null, loop: 24, speed: 120, stations: true, shade: 1, numbers: true };
const rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const pack = (c) => (0xff000000 | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
const binOf = (ramp, v) => { let k = 0; while (k < ramp.levels.length && v >= ramp.levels[k]) k++; return k; };

// Fine shading: the same ramp, with each bin's color placed at the bin's middle and blended between.
function blend(ramp, v) {
  const L = ramp.levels, n = ramp.colors.length;
  const mid = (k) => (k === 0 ? L[0] - 2 : k === n - 1 ? L[L.length - 1] + 2 : (L[k - 1] + L[k]) / 2);
  let k = 0;
  while (k < n - 2 && v > mid(k + 1)) k++;
  const t = Math.max(0, Math.min(1, (v - mid(k)) / (mid(k + 1) - mid(k))));
  const a = rgb(ramp.colors[k]), b = rgb(ramp.colors[k + 1]);
  return a.map((c, i) => Math.round(c + (b[i] - c) * t));
}
const shadeRGB = (ramp, v) => (S.shade === 5 ? rgb(ramp.colors[binOf(ramp, v)]) : blend(ramp, (Math.floor(v / S.shade) + 0.5) * S.shade));
const fmt = (t, o) => t.toLocaleString('en-US', Object.assign({ timeZone: 'America/New_York' }, o));
const clock = (t) => fmt(t, { hour: 'numeric', minute: '2-digit' });
const signed = (v) => (Math.abs(v) < 0.05 ? '0.0' : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`);

// ---------------------------------------------------------------- map
legend();          // before the map is sized, so the first view fits under it
const map = L.map('map', { minZoom: 5, maxZoom: 12.5, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 90, zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false });
for (const [n, z] of [['base', 200], ['wx', 250], ['bnd', 300]]) { const p = map.createPane(n); p.style.zIndex = z; p.style.pointerEvents = 'none'; }
const REGIONS = {
  maine: [[42.95, -71.15], [47.5, -66.9]], southern: [[43.0, -71.1], [44.4, -69.6]], western: [[44.1, -71.1], [45.6, -69.9]],
  midcoast: [[43.7, -70.1], [44.6, -68.6]], downeast: [[44.2, -68.6], [45.3, -66.9]], central: [[44.5, -69.8], [45.9, -68.0]],
  aroostook: [[45.7, -70.1], [47.5, -67.7]],
};
const view = /^#(-?[\d.]+),(-?[\d.]+),([\d.]+)$/.exec(location.hash);
if (view) map.setView([+view[1], +view[2]], +view[3]); else map.fitBounds(REGIONS.maine);
map.setMaxBounds([[39.5, -78], [51, -60]]);
map.on('moveend', () => { const c = map.getCenter(); history.replaceState(null, '', `#${c.lat.toFixed(3)},${c.lng.toFixed(3)},${map.getZoom()}`); });
L.control.scale({ metric: false, position: 'bottomright' }).addTo(map);
map.attributionControl.addAttribution('Maine Mesonet / Maine Climate Office &middot; NOAA RTMA &middot; Natural Earth &middot; GeoNames &middot; search &copy; OpenStreetMap');
BM.init(map);
BM.load('basemap.json?v=__V__');

const canvas = document.createElement('canvas');
canvas.style.position = 'absolute';
canvas.style.imageRendering = 'pixelated';
map.getPane('wx').appendChild(canvas);

// ---------------------------------------------------------------- frame data
const packed = new Map();          // file -> Promise of the gzip bytes
function bytes(meta) {
  if (!packed.has(meta.file)) {
    const get = async () => {                       // GitHub Pages sometimes answers 429/503 under a burst or during an update: wait and try again
      for (let tries = 0; ; tries++) {
        try {
          const r = await fetch(`data/${meta.file}?v=${S.man.version}`);
          if (r.ok) return r.arrayBuffer();
          if (r.status < 429 || (r.status > 429 && r.status < 500) || tries >= 5) throw new Error(`The server answered ${r.status} for a data file. Wait a minute and try again.`);
        } catch (e) { if (tries >= 5 || /^The server/.test(e.message)) throw e; }
        await new Promise((ok) => setTimeout(ok, 400 * 2 ** tries));
      }
    };
    const p = get();
    p.catch(() => packed.delete(meta.file));
    packed.set(meta.file, p);
  }
  return packed.get(meta.file);
}
async function frame(meta) {
  const stream = new Response(await bytes(meta)).body.pipeThrough(new DecompressionStream('gzip'));
  return { meta, planes: new Uint8Array(await new Response(stream).arrayBuffer()) };
}

// ---------------------------------------------------------------- grid
const RAD = Math.PI / 180;
function project(lat, lon) {          // km, same constants as build.py lcc_constants()
  const g = S.man.grid, rho = g.rf / Math.tan(Math.PI / 4 + (lat * RAD) / 2) ** g.n, th = g.n * (lon - g.lon0) * RAD;
  return [rho * Math.sin(th), g.rho0 - rho * Math.cos(th)];
}
function unproject(x, y) {
  const g = S.man.grid, dy = g.rho0 - y, rho = Math.hypot(x, dy);
  return [(2 * Math.atan((g.rf / rho) ** (1 / g.n)) - Math.PI / 2) / RAD, g.lon0 + Math.atan2(x, dy) / g.n / RAD];
}
function cellAt(lat, lon) {
  const g = S.man.grid, [x, y] = project(lat, lon), i = Math.round((x - g.x0) / g.dx), j = Math.round((y - g.y0) / g.dy);
  return i >= 0 && i < g.nx && j >= 0 && j < g.ny ? j * g.nx + i : -1;
}
// temperature at grid cell k in deg F, or null outside Maine
function cellValue(f, k) {
  return k < 0 || !f.planes[k] ? null : f.meta.offset + (f.planes[k] - 1) * f.meta.step;
}

// ---------------------------------------------------------------- drawing
let pix = null;          // cell index under every screen pixel, rebuilt only when the map moves
function lookup(w, h) {
  const c = map.getCenter(), key = [w, h, map.getZoom(), c.lat, c.lng].join();
  if (pix && pix.key === key) return pix;
  const g = S.man.grid, idx = new Int32Array(w * h).fill(-1);
  const sin = new Float64Array(w), cos = new Float64Array(w);          // longitude depends on the column only
  for (let x = 0; x < w; x++) {
    const th = g.n * (map.containerPointToLatLng([x + 0.5, 0]).lng - g.lon0) * RAD;
    sin[x] = Math.sin(th); cos[x] = Math.cos(th);
  }
  for (let y = 0, p = 0; y < h; y++) {
    const rho = g.rf / Math.tan(Math.PI / 4 + (map.containerPointToLatLng([0, y + 0.5]).lat * RAD) / 2) ** g.n;
    for (let x = 0; x < w; x++, p++) {
      const i = Math.round((rho * sin[x] - g.x0) / g.dx), j = Math.round((g.rho0 - rho * cos[x] - g.y0) / g.dy);
      if (i >= 0 && i < g.nx && j >= 0 && j < g.ny) idx[p] = j * g.nx + i;
    }
  }
  canvas.width = w; canvas.height = h;
  pix = { key, idx, img: canvas.getContext('2d').createImageData(w, h) };
  return pix;
}
function draw() {
  const size = map.getSize(), w = size.x, h = size.y;
  L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
  canvas.style.opacity = S.opacity;
  const f = S.cur;
  if (!f) return;
  const g = S.man.grid, { idx, img } = lookup(w, h), ctx = canvas.getContext('2d'), out = new Uint32Array(img.data.buffer);
  const ramp = TEMP_RAMP, colors = new Map(), cell = new Uint32Array(g.nx * g.ny);
  for (let k = 0; k < cell.length; k++) {
    const v = cellValue(f, k);
    if (v === null) continue;
    const q = S.shade === 5 ? binOf(ramp, v) : Math.floor(v / S.shade);
    let c = colors.get(q);
    if (c === undefined) colors.set(q, (c = pack(shadeRGB(ramp, v))));
    cell[k] = c;
  }
  for (let p = 0; p < out.length; p++) out[p] = idx[p] < 0 ? 0 : cell[idx[p]];
  ctx.putImageData(img, 0, 0);
  if (S.numbers) numbers(ctx, f);
}
map.on('moveend resize zoomend', draw);
if (window.ResizeObserver) new ResizeObserver(() => map.invalidateSize()).observe($('#map'));          // the header can grow after load

let centers = null;          // lat, lon of every cell, made once
function numbers(ctx, f) {
  const g = S.man.grid;
  const px = (g.dx * 1000) / ((40075016.7 * Math.cos(map.getCenter().lat * RAD)) / (256 * 2 ** map.getZoom()));          // cell width on screen
  if (px < 26) return;
  if (!centers) {
    centers = new Float64Array(2 * g.nx * g.ny);
    for (let k = 0; k < g.nx * g.ny; k++) centers.set(unproject(g.x0 + (k % g.nx) * g.dx, g.y0 + Math.floor(k / g.nx) * g.dy), 2 * k);
  }
  const b = map.getBounds(), digits = px >= 42 ? 1 : 0;
  ctx.font = `600 ${px >= 42 ? 12 : 11}px system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.fillStyle = '#111';
  for (let k = 0; k < g.nx * g.ny; k++) {
    const lat = centers[2 * k], lon = centers[2 * k + 1];
    if (!f.planes[k] || lat < b.getSouth() || lat > b.getNorth() || lon < b.getWest() || lon > b.getEast()) continue;
    const at = map.latLngToContainerPoint([lat, lon]), text = cellValue(f, k).toFixed(digits);
    ctx.strokeText(text, at.x, at.y);
    ctx.fillText(text, at.x, at.y);
  }
}

// ---------------------------------------------------------------- stations
const markers = new Map();
let openStation = null;
function stationList() {
  S.man.stations.forEach((s, k) => {
    if (markers.has(s.sid)) return;
    const m = L.marker([s.lat, s.lon], { icon: L.divIcon({ className: 'stn', iconSize: [0, 0] }), keyboard: true, title: s.name, alt: s.name });
    m.bindPopup('', { maxWidth: 300, minWidth: 250 });
    m.on('popupopen', () => { openStation = s.sid; popup(s.sid); });
    m.on('popupclose', () => { if (openStation === s.sid) openStation = null; });
    markers.set(s.sid, m);
  });
}
function drawStations() {
  const meta = S.man.frames[S.i];
  S.man.stations.forEach((s, k) => {
    const m = markers.get(s.sid), ob = meta.obs[k];
    if (!S.stations) { m.remove(); return; }
    if (!map.hasLayer(m)) m.addTo(map);
    const el = m.getElement();
    if (!el) return;
    el.innerHTML = ob === null ? '<i class="dot"></i>' : `<span style="border-color:rgb(${shadeRGB(TEMP_RAMP, ob)})">${Math.round(ob)}°</span>`;
  });
  if (openStation) popup(openStation);
}
function spark(k) {
  const fr = S.man.frames, obs = fr.map((f) => f.obs[k]), have = obs.filter((v) => v !== null);
  if (!have.length) return '';
  const lo = Math.min(...have), hi = Math.max(...have), span = Math.max(1, hi - lo), W = 250, H = 62;
  const x = (i) => (i / Math.max(1, fr.length - 1)) * W, y = (v) => 4 + (1 - (v - lo) / span) * (H - 8);
  let d = '', pen = false;
  obs.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
  const at = obs[S.i] === null ? '' : `<circle cx="${x(S.i)}" cy="${y(obs[S.i])}" r="4"/>`;
  return `<svg viewBox="-5 0 ${W + 10} ${H}" width="100%" role="img" aria-label="Observed temperature, past 24 hours"><path d="${d}"/>${at}</svg>
    <div class="range"><span>24 h low ${lo.toFixed(1)}°</span><span>high ${hi.toFixed(1)}°</span></div>`;
}
function popup(sid) {
  const k = S.man.stations.findIndex((s) => s.sid === sid), meta = S.man.frames[S.i], ob = meta.obs[k], g = meta.best[k];
  const row = (a, b) => `<tr><td>${a}</td><td>${b}</td></tr>`;
  markers.get(sid).setPopupContent(`<b>${S.man.stations[k].name}</b> <small>${sid} · ${clock(new Date(meta.time))}</small>
    <table>${row('Observed', ob === null ? 'missing' : `${ob.toFixed(1)} °F`)}${g === undefined ? '' : row('Best estimate', `${g.toFixed(1)} °F`)}</table>${spark(k)}`);
}

// ---------------------------------------------------------------- time
function label(meta) {
  const t = new Date(meta.time);
  let text = `${fmt(t, { weekday: 'short' })} ${clock(t)} ET · ${meta.time.slice(11, 16)}Z`;
  text += ` · far-field offset ${signed(meta.shift)}°`;
  if (meta.held) text += ` · RTMA held from ${meta.rtma_time.slice(11, 16)}Z`;
  if (meta.ru_time) text += ` + Rapid Update ${meta.ru_time.slice(11, 16)}Z`;
  return text;
}
async function show(i) {
  const fr = S.man.frames;
  S.i = Math.max(0, Math.min(fr.length - 1, i));
  $('#rngTime').value = S.i;
  const meta = fr[S.i];
  $('#timeLabel').textContent = label(meta);
  try {
    const f = await frame(meta);
    if (S.man.frames[S.i].file !== meta.file) return;
    S.cur = f; draw(); drawStations();
  } catch (e) { console.warn(e); $('#status').textContent = 'Could not load that frame'; }
}
const loopStart = () => Math.max(0, S.man.frames.length - 1 - S.loop * 12);
let timer = 0;
function play(on) {
  S.playing = on && !!S.man;
  $('#btnPlay').textContent = S.playing ? 'Pause' : 'Play';
  clearTimeout(timer);
  if (!S.playing) return;
  S.man.frames.slice(loopStart()).forEach((m) => bytes(m).catch(() => {}));          // fetch the loop ahead of time
  const step = async () => {
    if (!S.playing) return;
    const last = S.man.frames.length - 1;
    await show(S.i >= last || S.i < loopStart() ? loopStart() : S.i + 1);
    if (S.playing) timer = setTimeout(step, S.i === last ? 1500 : S.speed);
  };
  step();
}

function status() {
  const fr = S.man.frames, last = new Date(fr[fr.length - 1].time), age = Math.round((Date.now() - last) / 60000);
  $('#status').textContent = `Latest obs ${clock(last)} ET (${Math.max(0, age)} min old)`;
  $('#status').classList.toggle('stale', age > 30);
}
async function refresh() {
  try {
    const r = await fetch('data/manifest.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const man = await r.json();
    if (!man.frames.length) throw new Error('no frames');
    const atEnd = !S.man || S.i === S.man.frames.length - 1, here = S.man && S.man.frames[S.i].time;
    if (S.man && man.version !== S.man.version) packed.clear();          // late obs can change any frame
    S.man = man;
    pix = null; centers = null;
    $('#rngTime').max = man.frames.length - 1;
    stationList(); status(); about();
    $('#nStations').textContent = man.stations.length;
    const j = man.frames.findIndex((f) => f.time === here);
    if (!S.playing) await show(atEnd || j < 0 ? man.frames.length - 1 : j);
  } catch (e) { console.warn(e); if (!S.man) $('#status').textContent = 'No data yet: run the "Update viewer" workflow'; else status(); }
}

// ---------------------------------------------------------------- legend, hover, sources
// One fixed scale: the whole ramp, the same colors for the same temperatures at every time step.
function legend() {
  const from = TEMP_RAMP.levels[0], to = TEMP_RAMP.levels[TEMP_RAMP.levels.length - 1];          // -40 to 100 F
  const bar = document.createElement('canvas');
  bar.width = to - from; bar.height = 1;          // one pixel per degree
  const ctx = bar.getContext('2d');
  for (let v = from; v < to; v++) {
    ctx.fillStyle = `rgb(${shadeRGB(TEMP_RAMP, v + 0.5)})`;
    ctx.fillRect(v - from, 0, 1, 1);
  }
  let ticks = '';
  for (let v = from; v <= to; v += 10) ticks += `<span${v % 20 ? ' class="minor"' : ''} style="left:${((v - from) / (to - from)) * 100}%">${v}</span>`;
  $('#legend').replaceChildren(bar);
  $('#legend').insertAdjacentHTML('afterbegin', '<b class="t">Temperature (°F)</b>');
  $('#legend').insertAdjacentHTML('beforeend', `<div class="ticks">${ticks}</div>`);
}
function hover(e) {
  const tip = $('#tip'), f = S.cur;
  const v = f ? cellValue(f, cellAt(e.latlng.lat, e.latlng.lng)) : null;
  if (v === null) { tip.hidden = true; return; }
  tip.textContent = `${v.toFixed(1)} °F`;
  tip.hidden = false;
  const W = map.getSize(), x = e.containerPoint.x, y = e.containerPoint.y;
  tip.style.left = `${x + 16 + tip.offsetWidth > W.x ? x - tip.offsetWidth - 14 : x + 16}px`;
  tip.style.top = `${y + 16 + tip.offsetHeight > W.y ? y - tip.offsetHeight - 14 : y + 16}px`;
}
map.on('mousemove click', hover);
map.on('mouseout movestart', () => { $('#tip').hidden = true; });

function about() {
  const skill = Object.entries((S.man && S.man.skill_mae_f) || {}).map(([k, v]) => `<tr><td>${k}</td><td>${v.toFixed(2)} °F</td></tr>`).join('');
  $('#about').innerHTML = `<b>Sources and method</b>
    <p>5-minute temperatures from the <a href="https://mco.umaine.edu/mesonet/" target="_blank" rel="noopener">Maine Mesonet</a> and hourly NOAA RTMA 2.5 km analyses.
    <b>Best estimate</b>: the station readings are interpolated to the 2.5 km grid, that grid is subtracted from RTMA, and the fine RTMA detail in the difference is added back to it. Far from stations it moves toward RTMA plus 60% of the average station difference. Frames newer than the latest RTMA hold it for the detail, use the current readings, and average the result with the newer 15-minute RTMA Rapid Update.</p>
    <p>Mean error at a station left out of the analysis, past 24 hours:</p><table>${skill}</table>
    <p>Experimental. Not an official analysis; not for safety decisions.</p>`;
}

// ---------------------------------------------------------------- location search
let places = null, pin = null;
const unpin = () => { if (pin) { pin.remove(); pin = null; } };
async function geocode(q) {
  const ll = /^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(q);
  if (ll) {
    const lat = +ll[1], lon = -Math.abs(+ll[2]);
    return lat > 40 && lat < 50 && lon > -75 && lon < -64 ? { lat, lon } : null;
  }
  try {
    const zip = /^\d{5}$/.test(q), p = new URLSearchParams({ format: 'jsonv2', limit: '1', countrycodes: 'us', [zip ? 'postalcode' : 'q']: zip ? q : `${q}, Maine` });
    const r = await fetch('https://nominatim.openstreetmap.org/search?' + p);
    if (!r.ok) throw new Error(r.status);
    const [hit] = await r.json();
    return hit ? { lat: +hit.lat, lon: +hit.lon } : null;
  } catch (e) {          // fallback: the basemap's own town names
    console.warn('search', e);
    places = places || (await (await fetch('basemap.json?v=__V__')).json()).places;
    const hit = places.find((p) => p[0].toLowerCase() === q.split(',')[0].trim().toLowerCase());
    return hit ? { lat: hit[1], lon: hit[2] } : null;
  }
}
$('#frmFind').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('#txtFind').value.trim();
  if (!q) return;
  $('#findMsg').textContent = 'Searching…';
  let hit = null;
  try { hit = await geocode(q); } catch (err) { console.warn(err); }
  $('#findMsg').textContent = hit ? '' : 'Not found';
  if (!hit) return;
  unpin(); map.closePopup();
  pin = L.circleMarker([hit.lat, hit.lon], { radius: 7, color: '#111', weight: 2.5, fillColor: '#fff', fillOpacity: 0.9, interactive: false }).addTo(map);
  map.setView([hit.lat, hit.lon], 9.5);
  $('#txtFind').blur();
};

// ---------------------------------------------------------------- controls
for (const [link, target] of [['#lnkMethod', '#method'], ['#lnkTop', '#app']])          // the URL hash holds the map view
  $(link).onclick = (e) => { e.preventDefault(); $(target).scrollIntoView({ behavior: 'smooth' }); };
$('#btnPlay').onclick = () => play(!S.playing);
$('#btnPrev').onclick = () => { play(false); if (S.man) show(S.i - 1); };
$('#btnNext').onclick = () => { play(false); if (S.man) show(S.i + 1); };
$('#rngTime').oninput = (e) => { play(false); if (S.man) show(+e.target.value); };
$('#selLoop').onchange = (e) => { S.loop = +e.target.value; if (S.playing) play(true); };
$('#selSpeed').onchange = (e) => { S.speed = +e.target.value; };
$('#selRegion').onchange = (e) => {
  if (!e.target.value) return;
  unpin(); map.closePopup();
  map.fitBounds(REGIONS[e.target.value]);
  e.target.value = '';
};
document.addEventListener('keydown', (e) => {
  if (!S.man || window.scrollY > 40 || /INPUT|SELECT|BUTTON|^A$/.test(e.target.tagName)) return;          // leave keys alone while reading
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { play(false); show(S.i + (e.key === 'ArrowLeft' ? -1 : 1)); e.preventDefault(); }
  if (e.key === ' ') { play(!S.playing); e.preventDefault(); }
}, true);
$('#rngOpacity').oninput = (e) => { S.opacity = e.target.value / 100; canvas.style.opacity = S.opacity; };
$('#chkNumbers').onchange = (e) => { S.numbers = e.target.checked; draw(); };
$('#selShade').onchange = (e) => { S.shade = +e.target.value; legend(); draw(); if (S.man) drawStations(); };
$('#chkStations').onchange = (e) => { S.stations = e.target.checked; if (S.man) drawStations(); };
for (const c of document.querySelectorAll('[data-bm]')) c.onchange = () => BM.set({ [c.dataset.bm]: c.checked });
$('#btnTheme').onclick = () => { const dark = document.body.classList.toggle('dark'); $('#btnTheme').textContent = dark ? 'Light' : 'Dark'; BM.set({ theme: dark ? 'dark' : 'light' }); };
$('#btnAbout').onclick = () => { $('#about').hidden = !$('#about').hidden; };

// ---------------------------------------------------------------- animated GIF (gif.js and gifexport.js do the work)
const gif = { busy: false, cancel: false, url: null, file: null };
function gifInfo() {
  const n = GifExport.pick(S.man.frames.length, +$('#gifHours').value, +$('#gifStep').value).length, d = GifExport.dims(+$('#gifWidth').value, n);
  $('#gifInfo').textContent = `${n} frames, ${d.w} \u00d7 ${d.h} px. Smaller files: a longer step, a smaller width, or 2 or 5 \u00b0F color steps under Layers.`;
}
function gifReset() {
  if (gif.url) { URL.revokeObjectURL(gif.url); gif.url = null; }
  $('#gifOut').hidden = true; $('#gifSave').hidden = true; $('#gifShare').hidden = true;
}
$('#btnGif').onclick = () => {
  if (!S.man) return;
  play(false); gifReset();
  const hours = [3, 6, 12, 24].includes(S.loop) ? S.loop : 24;
  $('#gifHours').value = hours; $('#gifStep').value = $('#gifStep').value || 15;
  $('#gif').hidden = false; gifInfo();
};
for (const id of ['#gifHours', '#gifStep', '#gifWidth']) $(id).onchange = () => { gifReset(); gifInfo(); };
$('#gifClose').onclick = () => { gif.cancel = true; gifReset(); $('#gif').hidden = true; };
$('#gifGo').onclick = async () => {
  if (gif.busy) { gif.cancel = true; return; }
  gifReset(); gif.busy = true; gif.cancel = false;
  $('#gifGo').textContent = 'Cancel'; $('#gifBusy').hidden = false;
  for (const id of ['#gifHours', '#gifStep', '#gifWidth', '#gifSpeed']) $(id).disabled = true;
  const began = performance.now();
  try {
    const delay = +$('#gifSpeed').value;
    const res = await GifExport.run({ hours: +$('#gifHours').value, step: +$('#gifStep').value, width: +$('#gifWidth').value, delay, hold: 150 },
      { BM, S, ramp: TEMP_RAMP, shadeRGB, frame },
      (msg, frac) => { $('#gifMsg').textContent = msg; $('#gifProg').value = frac; }, () => gif.cancel);
    if (res) {
      const last = new Date(S.man.frames[S.man.frames.length - 1].time);
      const name = `maine-temperature-${fmt(last, { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\D/g, '')}-${clock(last).replace(/\D/g, '').padStart(4, '0')}ET.gif`;
      const blob = new Blob([res.bytes], { type: 'image/gif' });
      gif.url = URL.createObjectURL(blob); gif.file = new File([blob], name, { type: 'image/gif' });
      $('#gifImg').src = gif.url; $('#gifOut').hidden = false;
      $('#gifSize').textContent = `${(blob.size / 1048576).toFixed(2)} MB, ${res.frames} frames, ${res.width} \u00d7 ${res.height} px, ${res.colors} colors, made in ${Math.round((performance.now() - began) / 1000)} s`;
      $('#gifSave').href = gif.url; $('#gifSave').download = name; $('#gifSave').hidden = false;
      $('#gifShare').hidden = !(navigator.canShare && navigator.canShare({ files: [gif.file] }));
    } else $('#gifMsg').textContent = 'Cancelled';
  } catch (e) { console.error(e); $('#gifMsg').textContent = 'Could not make the GIF: ' + e.message; }
  gif.busy = false; $('#gifGo').textContent = 'Make GIF';
  for (const id of ['#gifHours', '#gifStep', '#gifWidth', '#gifSpeed']) $(id).disabled = false;
  if (!$('#gifOut').hidden || $('#gifMsg').textContent === 'Cancelled') $('#gifBusy').hidden = true;
};
$('#gifShare').onclick = () => { if (gif.file) navigator.share({ files: [gif.file], title: 'Maine 2.5 km temperature' }).catch(() => {}); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#gif').hidden && !gif.busy) $('#gifClose').click(); });
refresh();
setInterval(refresh, 120e3);
})();
