const $ = id => document.getElementById(id);
const printer = new PeripagePrinter();
const canvas = $('preview');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('pp.' + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('pp.' + k, JSON.stringify(v)),
};

let mode = 'text';
let lastTab = 'text';
let loadedImage = null;
let renderToken = 0;
// Print jobs can be split into bands, each printed at its own darkness (used by the test grid).
// null = one band at the darkness chosen in Printer settings.
let segments = null;

// ============ printer from a scanned QR (?printer=NAME) ============
const params = new URLSearchParams(location.search);
let targetPrinter = params.get('printer') || store.get('printerName', null);
if (params.get('printer')) {
  store.set('printerName', targetPrinter);
  const inv = $('invite');
  inv.hidden = false;
  inv.textContent = `Tap Connect, then pick "${targetPrinter}" to link this phone to the printer.`;
}

// ============ capability check ============
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// Inside the iPhone app, Bluetooth comes from the native bridge (native-ble.js).
const isNativeApp = !!window.nativeBluetooth;
const hasBluetooth = isNativeApp || 'bluetooth' in navigator;
if (!hasBluetooth) {
  const s = $('support');
  s.hidden = false;
  s.textContent = isIOS
    ? 'iPhone browsers (Safari, Chrome, home-screen apps) cannot use Bluetooth. Use the Pocket Print iPhone app to print. You can still design and preview here.'
    : 'This browser cannot use Bluetooth. Use Chrome or Edge on Android, Mac or Windows.';
  $('connectBtn').disabled = true;
}

function setStatus(msg, kind = '') {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status ' + kind;
}

function setConnected(on, name) {
  $('connectBtn').classList.toggle('on', on);
  $('connectLabel').textContent = on ? 'Disconnect' : 'Connect';
  $('printBtn').disabled = !on && !printer.device;
  if (on) { setStatus(`Connected to ${name}`, 'ok'); $('invite').hidden = true; }
}

// ============ tabs ============
function showTab(name) {
  mode = name;
  if (name !== 'test') { lastTab = name; store.set('tab', name); }
  $('tabs').hidden = name === 'test';
  document.querySelectorAll('.tab').forEach(x => {
    x.classList.toggle('active', x.dataset.tab === name);
    x.setAttribute('aria-selected', x.dataset.tab === name);
  });
  document.querySelectorAll('.controls > .pane').forEach(p => p.hidden = p.dataset.pane !== name);
  document.body.classList.toggle('picking', name === 'template' && !currentTpl);
  $('printBtn').textContent = name === 'test' ? 'Print test grid' : 'Print';
  render();
}
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)));

// ============ drawing helpers (all take a 2D context) ============
const paperWidth = () => parseInt($('paperWidth').value, 10);

function newCanvas(w, h) {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  resetCtx(c, w, h);
  return c;
}
function resetCtx(c, w, h) {
  c.canvas.width = Math.max(1, Math.round(w));
  c.canvas.height = Math.max(1, Math.round(h));
  c.fillStyle = '#fff';
  c.fillRect(0, 0, c.canvas.width, c.canvas.height);
}

const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
const CLUSTER = [[12, 5, 6, 13], [4, 0, 1, 7], [11, 3, 2, 8], [15, 10, 9, 14]];

// Textures: how greys become black/white dots. One list, used by every Texture menu and the test grid.
const TEXTURES = [
  ['threshold', 'Sharp', 'pure black and white'],
  ['diffusion', 'Smooth', 'fine grain, best for photos'],
  ['ordered', 'Pattern', 'even crosshatch'],
  ['atkinson', 'Crisp', 'punchy, lighter grain'],
  ['dots', 'Dots', 'newspaper-style halftone'],
];
const textureName = v => (TEXTURES.find(t => t[0] === v) || TEXTURES[0])[1];
document.querySelectorAll('select[data-texture]').forEach(sel => {
  TEXTURES.forEach(([v, name, desc]) => sel.append(new Option(`${name} (${desc})`, v)));
  sel.value = sel.dataset.texture;
});

// Turn a canvas into pure black/white.
//  threshold: sharp cut at mid-grey (best for text and line art)
//  diffusion: Floyd–Steinberg error diffusion (smooth, best for photos)
//  ordered:   4×4 Bayer pattern (regular crosshatch shading)
//  atkinson:  Atkinson diffusion (spreads only 3/4 of the error: higher contrast, lighter)
//  dots:      clustered-dot screen (round dots that grow, like newspaper print)
function mono(c, { effect = 'threshold', brightness = 0, invert = false } = {}) {
  const W = c.canvas.width, H = c.canvas.height;
  const img = c.getImageData(0, 0, W, H), d = img.data;
  const g = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const a = d[i * 4 + 3] / 255;
    let v = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) * a + 255 * (1 - a) + brightness;
    if (invert) v = 255 - v;
    g[i] = Math.max(0, Math.min(255, v));
  }
  if (effect === 'atkinson') {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, old = g[i], nw = old < 128 ? 0 : 255, e = (old - nw) / 8;
      g[i] = nw;
      if (x + 1 < W) g[i + 1] += e;
      if (x + 2 < W) g[i + 2] += e;
      if (y + 1 < H) {
        if (x > 0) g[i + W - 1] += e;
        g[i + W] += e;
        if (x + 1 < W) g[i + W + 1] += e;
      }
      if (y + 2 < H) g[i + 2 * W] += e;
    }
  }
  if (effect === 'diffusion') {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, old = g[i], nw = old < 128 ? 0 : 255, e = old - nw;
      g[i] = nw;
      if (x + 1 < W) g[i + 1] += e * 7 / 16;
      if (y + 1 < H) {
        if (x > 0) g[i + W - 1] += e * 3 / 16;
        g[i + W] += e * 5 / 16;
        if (x + 1 < W) g[i + W + 1] += e / 16;
      }
    }
  }
  for (let i = 0; i < W * H; i++) {
    const t = effect === 'ordered' ? (BAYER[((i / W) | 0) & 3][(i % W) & 3] + 0.5) * 16
      : effect === 'dots' ? (CLUSTER[((i / W) | 0) & 3][(i % W) & 3] + 0.5) * 16
      : 128;
    const v = g[i] < t ? 0 : 255;
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
  }
  c.putImageData(img, 0, 0);
}

function makeQr(text) {
  const qr = qrcode(0, 'M');
  qr.addData(unescape(encodeURIComponent(text)), 'Byte'); // UTF-8 safe
  qr.make();
  return qr;
}

// Draw a QR with crisp, whole-pixel modules, centred in a square box.
function drawQr(c, text, x, y, size) {
  if (!text) return;
  const qr = makeQr(text);
  const n = qr.getModuleCount();
  const cell = Math.max(1, Math.floor(size / (n + 2)));  // +2 = quiet zone
  const total = cell * n;
  const ox = Math.round(x + (size - total) / 2), oy = Math.round(y + (size - total) / 2);
  c.fillStyle = '#fff'; c.fillRect(x, y, size, size);
  c.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) {
    if (qr.isDark(r, col)) c.fillRect(ox + col * cell, oy + r * cell, cell, cell);
  }
}

function wrapLines(c, text, maxWidth) {
  const out = [];
  for (const para of text.split('\n')) {
    if (para === '') { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const test = line + word;
      if (c.measureText(test).width > maxWidth && line.trim() !== '') {
        out.push(line.trimEnd());
        line = word.trimStart();
        while (c.measureText(line).width > maxWidth) {
          let i = line.length;
          while (i > 1 && c.measureText(line.slice(0, i)).width > maxWidth) i--;
          out.push(line.slice(0, i));
          line = line.slice(i);
        }
      } else line = test;
    }
    out.push(line.trimEnd());
  }
  return out;
}

function placeholder(msg) {
  const W = paperWidth();
  resetCtx(ctx, W, 120);
  Object.assign(ctx, { fillStyle: '#999', font: '16px system-ui', textAlign: 'center', textBaseline: 'middle' });
  ctx.fillText(msg, W / 2, 60);
}

// ============ TEXT ============
function renderText() {
  const W = paperWidth(), size = +$('fontSize').value, pad = 8;
  const shadow = $('shadow').checked;
  const strength = +$('shadowStrength').value / 100;           // 0.1 – 1
  const off = shadow ? Math.max(2, Math.round(size * 0.08)) : 0; // shadow distance grows with text size
  const blur = shadow ? Math.round(size * 0.12) : 0;
  const font = `${$('bold').checked ? 700 : 400} ${size}px ${$('font').value}`;
  ctx.font = font;
  const lines = wrapLines(ctx, $('textInput').value, W - pad * 2 - off);
  const lh = Math.round(size * 1.25);
  resetCtx(ctx, W, Math.max(lh, lines.length * lh) + pad * 2 + off + blur);
  const align = $('align').value;
  Object.assign(ctx, { font, fillStyle: '#000', textBaseline: 'top', textAlign: align });
  const x = align === 'left' ? pad : align === 'center' ? (W - off) / 2 : W - pad - off;
  if (shadow) {
    // Shadow first (grey, offset, soft), then crisp black text on top.
    ctx.save();
    Object.assign(ctx, { shadowColor: `rgba(0,0,0,${strength})`, shadowOffsetX: off, shadowOffsetY: off, shadowBlur: blur });
    lines.forEach((l, i) => ctx.fillText(l, x, pad + i * lh + Math.round(size * 0.1)));
    ctx.restore();
  }
  lines.forEach((l, i) => ctx.fillText(l, x, pad + i * lh + Math.round(size * 0.1)));
  mono(ctx, { effect: $('textEffect').value });
}

$('shadow').addEventListener('input', () => {
  $('shadowStrengthRow').hidden = !$('shadow').checked;
  // A grey shadow vanishes with Sharp, so switch to a texture that shows it.
  if ($('shadow').checked && $('textEffect').value === 'threshold') {
    $('textEffect').value = 'ordered';
    setStatus('Texture set to Pattern so the shadow shows. Change it under Texture.');
  }
  render();
});

// ============ IMAGE ============
function renderImage() {
  if (!loadedImage) return placeholder('Choose an image');
  const W = paperWidth();
  resetCtx(ctx, W, loadedImage.height * (W / loadedImage.width));
  ctx.drawImage(loadedImage, 0, 0, ctx.canvas.width, ctx.canvas.height);
  mono(ctx, { effect: $('imgEffect').value, brightness: +$('brightness').value * 1.28, invert: $('invert').checked });
}

// ============ QR ============
function renderQrTab() {
  const W = paperWidth(), text = $('qrText').value.trim(), caption = $('qrCaption').value.trim();
  if (!text) return placeholder('Type a link or text');
  const size = Math.round(W * (+$('qrSize').value / 100));
  ctx.font = '600 22px system-ui, sans-serif';
  const capLines = caption ? wrapLines(ctx, caption, W - 16) : [];
  resetCtx(ctx, W, size + (capLines.length ? capLines.length * 28 + 8 : 0) + 8);
  try { drawQr(ctx, text, Math.round((W - size) / 2), 4, size); }
  catch { return placeholder('Too much text for one QR code'); }
  Object.assign(ctx, { font: '600 22px system-ui, sans-serif', fillStyle: '#000', textAlign: 'center', textBaseline: 'top' });
  capLines.forEach((l, i) => ctx.fillText(l, W / 2, size + 8 + i * 28));
  mono(ctx);
}

function defaultAppUrl() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
function isLocalUrl(u) { return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(u); }
function updateAppUrlWarn() { $('appUrlWarn').hidden = !isLocalUrl($('appUrl').value); }

$('appUrl').value = store.get('appUrl', defaultAppUrl());
updateAppUrlWarn();
$('appUrl').addEventListener('input', () => { store.set('appUrl', $('appUrl').value.trim()); updateAppUrlWarn(); });

$('phoneQrBtn').addEventListener('click', () => {
  const name = (printer.device && printer.device.name) || targetPrinter;
  const url = new URL($('appUrl').value.trim() || defaultAppUrl());
  if (name) url.searchParams.set('printer', name);
  $('qrText').value = url.toString();
  $('qrCaption').value = name ? `Scan to print on ${name}` : 'Scan to open Pocket Print';
  if (!name) setStatus('Connect the printer first so the QR includes its name.', 'err');
  render();
});

// ============ TEST PRINT GRID ============
// Columns (2 or 3) hold the chosen textures; each darkness level is a band of rows.
// Darkness is a printer command, so each band is sent with its own darkness.
const DARKNESS = ['Light', 'Normal', 'Dark'];
{
  const box = $('testTextures');
  const picked = store.get('testTextures', ['threshold', 'diffusion', 'ordered']);
  TEXTURES.forEach(([v, name]) => {
    const l = document.createElement('label');
    l.className = 'check';
    const cb = Object.assign(document.createElement('input'), { type: 'checkbox', value: v, checked: picked.includes(v) });
    cb.addEventListener('input', () => {
      store.set('testTextures', [...box.querySelectorAll('input:checked')].map(x => x.value));
      render();
    });
    l.append(cb, ' ' + name);
    box.append(l);
  });
  $('testCols').value = String(store.get('testCols', 3));
  $('testCols').addEventListener('change', () => store.set('testCols', +$('testCols').value));
}

function makeSwatch(w, h) {
  const c = newCanvas(w, h);
  const ramp = c.createLinearGradient(0, 0, w, 0);
  ramp.addColorStop(0, '#000'); ramp.addColorStop(1, '#fff');
  c.fillStyle = ramp; c.fillRect(0, 0, w, Math.round(h * 0.15));
  const sy = Math.round(h * 0.19), sh = Math.round(h * 0.12);
  for (let i = 0; i < 5; i++) {
    const v = Math.round(i * 255 / 4);
    c.fillStyle = `rgb(${v},${v},${v})`;
    c.fillRect(Math.round(i * w / 5), sy, Math.ceil(w / 5), sh);
  }
  const r = Math.round(h * 0.2), cx = Math.round(w * 0.3), cy = Math.round(h * 0.6);
  const sphere = c.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.1, cx, cy, r);
  sphere.addColorStop(0, '#fff'); sphere.addColorStop(1, '#222');
  c.fillStyle = sphere; c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.fill();
  Object.assign(c, { fillStyle: '#000', textBaseline: 'middle', textAlign: 'left' });
  c.font = '700 24px system-ui, sans-serif'; c.fillText('Aa', Math.round(w * 0.58), cy - 10);
  c.font = '11px system-ui, sans-serif'; c.fillText('small text', Math.round(w * 0.56), cy + 14);
  c.fillRect(4, h - 12, w - 8, 1);  // hairline
  c.fillRect(4, h - 6, w - 8, 2);   // 2px line
  return c;
}

function renderTest() {
  const W = paperWidth(), pad = 8, gap = 8;
  const cols = +$('testCols').value;
  const textures = [...$('testTextures').querySelectorAll('input:checked')].map(x => x.value);
  if (!textures.length) return placeholder('Pick at least one texture');
  const cw = Math.floor((W - pad * 2 - gap * (cols - 1)) / cols), ch = Math.round(cw * (cols === 2 ? 0.8 : 1.05));
  const bright = $('testBrightness').checked ? [-40, 0, 40] : [0];
  const bands = [];
  DARKNESS.forEach((_, d) => bright.forEach(b => bands.push({ d, b })));
  const subRows = Math.ceil(textures.length / cols);
  const headH = 44, bandLabelH = 26, cellLabelH = 20, cellRowH = cellLabelH + ch + 10;
  const bandH = bandLabelH + subRows * cellRowH + 6;
  resetCtx(ctx, W, headH + bands.length * bandH + 4);

  Object.assign(ctx, { fillStyle: '#000', textBaseline: 'top', textAlign: 'left' });
  ctx.font = '700 22px system-ui, sans-serif'; ctx.fillText('PRINT TEST', pad, 6);
  ctx.font = '13px system-ui, sans-serif';
  ctx.textAlign = 'right'; ctx.fillText(new Date().toLocaleDateString(), W - pad, 12);
  ctx.fillRect(pad, headH - 6, W - pad * 2, 2);

  const swatch = makeSwatch(cw, ch);
  const segs = [{ y0: 0, y1: headH, darkness: +$('darkness').value }];
  bands.forEach((r, bi) => {
    const y = headH + bi * bandH;
    Object.assign(ctx, { fillStyle: '#000', textAlign: 'left', textBaseline: 'top', font: '700 15px system-ui, sans-serif' });
    ctx.fillText(`Darkness: ${DARKNESS[r.d]}` + (bright.length > 1 ? `  ·  Brightness ${r.b > 0 ? '+' : ''}${r.b}` : ''), pad, y + 6);
    textures.forEach((t, k) => {
      const cx = pad + (k % cols) * (cw + gap), cy = y + bandLabelH + Math.floor(k / cols) * cellRowH;
      Object.assign(ctx, { fillStyle: '#000', textAlign: 'center', textBaseline: 'top', font: '600 13px system-ui, sans-serif' });
      ctx.fillText(textureName(t), cx + cw / 2, cy + 2);
      const cell = newCanvas(cw, ch);
      cell.drawImage(swatch.canvas, 0, 0);
      mono(cell, { effect: t, brightness: r.b });
      ctx.drawImage(cell.canvas, cx, cy + cellLabelH);
    });
    segs.push({ y0: y, y1: bi === bands.length - 1 ? ctx.canvas.height : y + bandH, darkness: r.d });
  });
  mono(ctx); // crisp labels; cells are already black/white
  segments = segs;
}

$('testBtn').addEventListener('click', () => showTab('test'));
$('testBack').addEventListener('click', () => showTab(lastTab));
$('testBrightness').addEventListener('input', render);

// ============ TEMPLATES ============
// A template is an SVG exported from Figma. Layer conventions:
//  {{field}}        text layer content → a text box ({{date}}/{{time}} pre-filled)
//  qr_<field>       a rectangle → replaced by a QR code of that field
//  repeat_<name>    a group/frame → a slider for how many copies (e.g. tasks); fields inside get numbered
//  opt_<name>       a group/frame → an on/off switch
const FIELD_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const DEFAULT_REPEAT = 3, MAX_REPEAT = 20;
const PREFIX = { repeat: /^repeat[_-]/, opt: /^opt[_-]/, qr: /^qr[_-]/ };
const keyOf = (id, re) => id.replace(re, '').replace(/_\d+$/, '').replace(/[_-]+/g, ' ').trim();

let templates = [];          // { id, name, svg, source: 'site' | 'device' }
let currentTpl = null;

// Off-screen mount so the browser can measure SVG layout (row heights, positions).
const mount = document.createElement('div');
mount.setAttribute('aria-hidden', 'true');
mount.style.cssText = 'position:absolute;left:-10000px;top:0;width:0;height:0;overflow:hidden;visibility:hidden';
document.body.append(mount);

function svgSize(root) {
  const vb = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2] > 0) return { x: vb[0], y: vb[1], w: vb[2], h: vb[3] };
  return { x: 0, y: 0, w: parseFloat(root.getAttribute('width')) || 384, h: parseFloat(root.getAttribute('height')) || 200 };
}

function parseSvg(svg) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (doc.querySelector('parsererror') || root.nodeName.toLowerCase() !== 'svg') throw new Error('Not a valid SVG');
  return root;
}

function templateOptions(tpl) {
  const root = parseSvg(tpl.svg), repeats = [], toggles = [];
  root.querySelectorAll('[id]').forEach(el => {
    if (PREFIX.repeat.test(el.id)) { const k = keyOf(el.id, PREFIX.repeat); if (k && !repeats.includes(k)) repeats.push(k); }
    if (PREFIX.opt.test(el.id)) { const k = keyOf(el.id, PREFIX.opt); if (k && !toggles.includes(k)) toggles.push(k); }
  });
  return { repeats, toggles };
}

function autoValue(key) {
  const now = new Date();
  if (/^date$/i.test(key)) return now.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  if (/^time$/i.test(key)) return now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return '';
}

function replaceText(el, fn) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) n.nodeValue = n.nodeValue.replace(FIELD_RE, (m, k) => fn(k));
}

// Build the final SVG for a template and its options. Synchronous (uses the shared mount).
function buildTemplate(tpl, state) {
  const root = document.importNode(parseSvg(tpl.svg), true);
  mount.replaceChildren(root);
  try {
    const size = svgSize(root);
    root.setAttribute('width', size.w);
    root.setAttribute('height', size.h);
    // Box of an element in the SVG's own coordinates (includes transforms).
    const toRoot = el => {
      const b = el.getBBox();
      const m = root.getScreenCTM().inverse().multiply(el.getScreenCTM());
      return { x: m.a * b.x + m.e, y: m.d * b.y + m.f, w: m.a * b.width, h: m.d * b.height };
    };
    const shift = (el, dy) => el.setAttribute('transform', `translate(0 ${dy}) ${el.getAttribute('transform') || ''}`.trim());

    // On/off sections
    root.querySelectorAll('[id]').forEach(el => {
      if (PREFIX.opt.test(el.id) && state.opt && state.opt[keyOf(el.id, PREFIX.opt)] === false) el.setAttribute('display', 'none');
    });

    // Repeated rows
    let extra = 0;
    for (const g of [...root.querySelectorAll('[id]')].filter(el => PREFIX.repeat.test(el.id))) {
      if (g.closest('[display="none"]')) continue;
      const key = keyOf(g.id, PREFIX.repeat);
      const n = Math.min(MAX_REPEAT, Math.max(1, parseInt((state.repeat || {})[key] ?? DEFAULT_REPEAT, 10) || 1));
      const box = toRoot(g), pitch = box.h, bottom = box.y + box.h;
      const dy = (n - 1) * pitch;
      // Push everything below the row group down (measure before adding copies).
      if (dy) {
        let node = g;
        while (node && node !== root) {
          const parent = node.parentNode;
          for (const sib of [...parent.children]) {
            if (sib === node || sib.dataset.clone || /^(defs|clipPath|mask|style|title)$/i.test(sib.tagName)) continue;
            let b; try { b = toRoot(sib); } catch { continue; }
            if (b.h && b.y >= bottom - 0.5) shift(sib, dy);
          }
          if (parent !== root) { parent.removeAttribute('clip-path'); parent.removeAttribute('mask'); }
          node = parent;
        }
      }
      const proto = g.cloneNode(true);
      let prev = g;
      for (let i = 2; i <= n; i++) {
        const copy = proto.cloneNode(true);
        copy.removeAttribute('id');
        copy.querySelectorAll('[id]').forEach(e => e.removeAttribute('id'));
        copy.dataset.clone = '1';
        replaceText(copy, k => `{{${k} ${i}}}`);
        shift(copy, (i - 1) * pitch);
        prev.after(copy);
        prev = copy;
      }
      replaceText(g, k => `{{${k} 1}}`);
      extra += dy;
    }

    // Fields that exist after expansion
    const textKeys = [];
    root.querySelectorAll('text').forEach(t => {
      if (t.closest('[display="none"]')) return;
      for (const m of t.textContent.matchAll(FIELD_RE)) if (!textKeys.includes(m[1])) textKeys.push(m[1]);
    });

    // QR boxes: measure, then hide the stand-in rectangle
    const qr = [];
    root.querySelectorAll('[id]').forEach(el => {
      if (!PREFIX.qr.test(el.id) || el.closest('[display="none"]')) return;
      const b = toRoot(el);
      qr.push({ key: keyOf(el.id, PREFIX.qr), ...b });
      el.setAttribute('opacity', '0');
    });

    // Fill in values
    const values = state.values || {};
    replaceText(root, k => values[k] ?? (state.sample ? (autoValue(k) || k) : ''));

    const h = size.h + extra;
    root.setAttribute('height', h);
    root.setAttribute('viewBox', `${size.x} ${size.y} ${size.w} ${h}`);
    root.querySelectorAll('[data-clone]').forEach(e => e.removeAttribute('data-clone'));
    return { svgText: new XMLSerializer().serializeToString(root), x: size.x, y: size.y, w: size.w, h, qr, textKeys };
  } finally {
    mount.replaceChildren();
  }
}

function loadSvgImage(svgText) {
  const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); ok(img); };
    img.onerror = () => { URL.revokeObjectURL(url); fail(new Error('Could not draw template')); };
    img.src = url;
  });
}

async function drawTemplate(c, tpl, state, W) {
  const b = buildTemplate(tpl, state);
  const img = await loadSvgImage(b.svgText);
  const k = W / b.w;
  resetCtx(c, W, b.h * k);
  c.drawImage(img, 0, 0, c.canvas.width, c.canvas.height);
  mono(c, { effect: state.effect || 'threshold' });
  for (const q of b.qr) {
    const text = (state.values || {})['qr:' + q.key] || (state.sample ? 'https://example.com' : '');
    try { drawQr(c, text, Math.round((q.x - b.x) * k), Math.round((q.y - b.y) * k), Math.round(Math.min(q.w, q.h) * k)); } catch {}
  }
  return b;
}

const tplState = t => store.get('tplState:' + t.id, {});
const saveTplState = (t, s) => store.set('tplState:' + t.id, s);

async function loadTemplates() {
  const site = [];
  try {
    const list = await (await fetch('templates/index.json', { cache: 'no-cache' })).json();
    for (const t of list) {
      try {
        const svg = await (await fetch('templates/' + t.file, { cache: 'no-cache' })).text();
        site.push({ id: 'site:' + t.file, name: t.name, svg, source: 'site' });
      } catch {}
    }
  } catch {}
  templates = [...site, ...store.get('deviceTemplates', []).map(t => ({ ...t, source: 'device' }))];
  renderGrid();
}

async function renderGrid() {
  const grid = $('tplGrid');
  grid.innerHTML = '';
  if (!templates.length) {
    grid.innerHTML = '<p class="empty">No templates yet. Tap <strong>Import from Figma</strong> to add one.</p>';
    return;
  }
  const jobs = [];
  for (const src of ['site', 'device']) {
    const items = templates.filter(t => t.source === src);
    if (!items.length) continue;
    if (store.get('deviceTemplates', []).length) {
      const h = document.createElement('p');
      h.className = 'group-label';
      h.style.gridColumn = '1 / -1';
      h.textContent = src === 'site' ? 'On the site' : 'On this device';
      grid.append(h);
    }
    for (const t of items) {
      const card = document.createElement('button');
      card.className = 'tpl-card';
      card.type = 'button';
      const thumb = newCanvas(384, 200);
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = t.name;
      card.append(thumb.canvas, name);
      card.addEventListener('click', () => openTemplate(t.id));
      grid.append(card);
      jobs.push([thumb, t]);
    }
  }
  // Draw thumbnails one by one, with sample text in the fields.
  for (const [thumb, t] of jobs) {
    try { await drawTemplate(thumb, t, { ...tplState(t), values: {}, sample: true }, 384); }
    catch { resetCtx(thumb, 384, 200); Object.assign(thumb, { fillStyle: '#999', font: '20px system-ui', textAlign: 'center' }); thumb.fillText('Cannot preview', 192, 100); }
  }
}

function openTemplate(id) {
  currentTpl = templates.find(t => t.id === id) || null;
  if (!currentTpl) return closeTemplate();
  store.set('templateId', id);
  $('tplPick').hidden = true;
  $('tplEdit').hidden = false;
  $('tplName').textContent = currentTpl.name;
  $('templateDelete').hidden = currentTpl.source !== 'device';
  document.body.classList.remove('picking');
  buildOptionsUI();
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function closeTemplate() {
  currentTpl = null;
  store.set('templateId', null);
  $('tplPick').hidden = false;
  $('tplEdit').hidden = true;
  document.body.classList.toggle('picking', mode === 'template');
  renderGrid();
  render();
}

const plural = w => /s$/i.test(w) ? w : w + 's';

function buildOptionsUI() {
  const t = currentTpl, s = tplState(t), box = $('tplOptions');
  box.innerHTML = '';
  let opts;
  try { opts = templateOptions(t); } catch { box.innerHTML = '<p class="hint">Could not read this template.</p>'; return; }
  for (const k of opts.repeats) {
    const v = (s.repeat || {})[k] ?? DEFAULT_REPEAT;
    const label = document.createElement('label');
    label.className = 'field';
    label.innerHTML = `<span>Number of ${plural(k)} <output>${v}</output></span>`;
    const input = Object.assign(document.createElement('input'), { type: 'range', min: 1, max: MAX_REPEAT, value: v });
    input.addEventListener('input', () => {
      const st = tplState(t);
      st.repeat = { ...(st.repeat || {}), [k]: +input.value };
      saveTplState(t, st);
      label.querySelector('output').textContent = input.value;
      buildFieldsUI();
      render();
    });
    label.append(input);
    box.append(label);
  }
  for (const k of opts.toggles) {
    const label = document.createElement('label');
    label.className = 'check';
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked: (s.opt || {})[k] !== false });
    input.addEventListener('input', () => {
      const st = tplState(t);
      st.opt = { ...(st.opt || {}), [k]: input.checked };
      saveTplState(t, st);
      buildFieldsUI();
      render();
    });
    label.append(input, ` Show ${k}`);
    box.append(label);
  }
  $('tplEffect').value = s.effect || 'threshold';
  buildFieldsUI();
}

function buildFieldsUI() {
  const t = currentTpl, s = tplState(t), box = $('tplFields');
  box.innerHTML = '';
  let b;
  try { b = buildTemplate(t, { ...s, values: {} }); }
  catch { box.innerHTML = '<p class="hint">Could not read this template.</p>'; return; }
  const values = s.values || {};
  const add = (key, isQr) => {
    const label = document.createElement('label');
    label.className = 'field';
    label.textContent = isQr ? `${key} (QR code link)` : key.charAt(0).toUpperCase() + key.slice(1);
    const input = document.createElement('input');
    input.type = isQr ? 'url' : 'text';
    input.dataset.key = (isQr ? 'qr:' : '') + key;
    input.value = values[input.dataset.key] ?? (isQr ? '' : autoValue(key));
    input.addEventListener('input', () => {
      const st = tplState(t);
      st.values = { ...(st.values || {}), [input.dataset.key]: input.value };
      saveTplState(t, st);
      render();
    });
    label.append(input);
    box.append(label);
  };
  b.textKeys.forEach(k => add(k, false));
  [...new Set(b.qr.map(q => q.key))].forEach(k => add(k, true));
  if (!b.textKeys.length && !b.qr.length) {
    box.innerHTML = '<p class="hint">This template has no fill-in fields. It prints as designed.</p>';
  }
}

function currentValues() {
  const v = {};
  $('tplFields').querySelectorAll('input').forEach(i => v[i.dataset.key] = i.value);
  return v;
}

async function renderTemplate(token) {
  if (!currentTpl) return placeholder('Pick a template');
  const off = newCanvas(1, 1);
  try {
    await drawTemplate(off, currentTpl, { ...tplState(currentTpl), effect: $('tplEffect').value, values: currentValues() }, paperWidth());
  } catch { if (token === renderToken) placeholder('Could not draw this template'); return; }
  if (token !== renderToken) return;  // a newer render started meanwhile
  resetCtx(ctx, off.canvas.width, off.canvas.height);
  ctx.drawImage(off.canvas, 0, 0);
}

$('tplBack').addEventListener('click', closeTemplate);
$('tplEffect').addEventListener('input', () => {
  const st = tplState(currentTpl);
  st.effect = $('tplEffect').value;
  saveTplState(currentTpl, st);
  render();
});

$('templateImport').addEventListener('change', async e => {
  const device = store.get('deviceTemplates', []);
  let lastId = null;
  for (const f of e.target.files) {
    const svg = await f.text();
    try { parseSvg(svg); } catch { setStatus(`${f.name} is not a valid SVG file.`, 'err'); continue; }
    const t = { id: 'device:' + Date.now() + ':' + f.name, name: f.name.replace(/\.svg$/i, ''), svg };
    device.push(t);
    lastId = t.id;
  }
  e.target.value = '';
  try { store.set('deviceTemplates', device); }
  catch { setStatus('Not enough space on this device to save that template.', 'err'); return; }
  await loadTemplates();
  if (lastId) { openTemplate(lastId); setStatus('Template imported', 'ok'); }
});

$('templateDelete').addEventListener('click', () => {
  if (!currentTpl || currentTpl.source !== 'device') return;
  if (!confirm(`Remove "${currentTpl.name}" from this device?`)) return;
  const id = currentTpl.id;
  store.set('deviceTemplates', store.get('deviceTemplates', []).filter(t => t.id !== id));
  localStorage.removeItem('pp.tplState:' + id);
  templates = templates.filter(t => t.id !== id);
  closeTemplate();
});

// ============ render dispatcher ============
async function render() {
  const token = ++renderToken;
  segments = null;
  if (mode === 'text') renderText();
  else if (mode === 'image') renderImage();
  else if (mode === 'qr') renderQrTab();
  else if (mode === 'test') renderTest();
  else await renderTemplate(token);
  canvas.style.maxWidth = paperWidth() + 'px';
}

function packCanvas() {
  // The printer reads whole bytes per row: a width that isn't a multiple of 8 dots would shift
  // every row and print garbage, so round up (the extra dots stay white).
  const W = canvas.width, H = canvas.height, wb = Math.ceil(W / 8);
  const d = ctx.getImageData(0, 0, W, H).data;
  const bits = new Uint8Array(wb * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (d[(y * W + x) * 4] < 128 && d[(y * W + x) * 4 + 3] > 0) bits[y * wb + (x >> 3)] |= 0x80 >> (x & 7);
  }
  return { bits, wb, H };
}

// ============ events ============
['textInput', 'fontSize', 'align', 'bold', 'font', 'textEffect', 'shadowStrength', 'brightness', 'imgEffect', 'invert', 'paperWidth', 'qrText', 'qrCaption', 'qrSize', 'testCols']
  .forEach(id => $(id).addEventListener('input', () => {
    $('fontSizeOut').textContent = $('fontSize').value;
    $('qrSizeOut').textContent = $('qrSize').value + '%';
    $('shadowOut').textContent = $('shadowStrength').value + '%';
    render();
  }));

// Settings version 3: reset chunk/delay (the sender paces on one schedule; a 12 ms gap only causes
// stutter, and 180-byte chunks made the printer drop the link) and the old 80 rows/s default speed.
if (store.get('set.version', 1) < 3) {
  localStorage.removeItem('pp.set.chunk'); localStorage.removeItem('pp.set.delay');
  // Old default speed (80 rows/s) outran this printer's head on long prints: move to the new default.
  if (String(store.get('set.speed', '')) === '80') localStorage.removeItem('pp.set.speed');
  store.set('set.version', 3);
}

['darkness', 'paperWidth', 'speed', 'feed', 'chunk', 'delay'].forEach(id => {
  const saved = store.get('set.' + id, null);
  if (saved !== null) $(id).value = saved;
  // A saved choice that no longer exists (e.g. an old speed) falls back to the default.
  if ($(id).tagName === 'SELECT' && $(id).selectedIndex < 0) {
    $(id).value = [...$(id).options].find(o => o.defaultSelected)?.value ?? $(id).options[0].value;
  }
  $(id).addEventListener('change', () => { store.set('set.' + id, $(id).value); if (id === 'paperWidth' && mode === 'template') renderGrid(); });
});

$('imageInput').addEventListener('change', e => {
  const f = e.target.files[0];
  if (!f) return;
  const img = new Image();
  img.onload = () => { loadedImage = img; render(); URL.revokeObjectURL(img.src); };
  img.src = URL.createObjectURL(f);
});

printer.onLog = text => { $('connLog').textContent = text; };
$('copyLog').addEventListener('click', async () => {
  const text = `${navigator.userAgent}\n\n${$('connLog').textContent}`;
  try { await navigator.clipboard.writeText(text); setStatus('Connection details copied', 'ok'); }
  catch { setStatus('Could not copy. Select the text and copy it by hand.', 'err'); }
});

function onDisconnected() { setConnected(false); setStatus(printer.device ? 'Printer link dropped. It reconnects by itself when you print.' : 'Disconnected'); }

$('connectBtn').addEventListener('click', async () => {
  if (printer.connected) { printer.disconnect(); printer.device = null; setConnected(false); setStatus('Disconnected'); return; }
  try {
    setStatus('Looking for printer…');
    const name = await printer.connect(targetPrinter && params.get('printer') ? targetPrinter : undefined, $('showAll').checked);
    printer.device.addEventListener('gattserverdisconnected', onDisconnected);
    targetPrinter = name;
    store.set('printerName', name);
    setConnected(true, name);
  } catch (err) {
    // iPhone app (native Bluetooth plugin): its errors are plain messages.
    if (isNativeApp) {
      const m = String(err && err.message || err);
      setStatus(/cancel/i.test(m) ? 'No printer picked. Turn the printer on, keep it close, and tap Connect again.'
        : /not enabled|disabled|powered off|off/i.test(m) ? 'Bluetooth is off. Turn it on in Control Center or Settings, then tap Connect.'
        : /permission|unauthori[sz]ed|denied/i.test(m) ? 'Pocket Print is not allowed to use Bluetooth. Open Settings → Pocket Print → turn on Bluetooth.'
        : 'Could not connect: ' + m, 'err');
      return;
    }
    if (err.name === 'NotFoundError') {
      setStatus(/cancel/i.test(err.message)
        ? 'No printer picked. If it wasn\'t in the list: forget it in Bluetooth settings, restart it, or turn on "Show all nearby Bluetooth devices" in Printer settings.'
        : 'Bluetooth error: ' + err.message, 'err');
    } else if (err.name === 'NotAllowedError' || err.name === 'SecurityError') {
      setStatus('Chrome is not allowed to use Bluetooth. On a Mac: System Settings → Privacy & Security → Bluetooth → turn on Google Chrome.', 'err');
    } else setStatus('Could not connect: ' + err.message, 'err');
  }
});

$('printBtn').addEventListener('click', async () => {
  $('printBtn').disabled = true;
  try {
    await render();
    if (!printer.connected) {
      setStatus('Reconnecting to the printer…');
      if (!(await printer.ensureConnected())) throw new Error('could not reach the printer. Turn it on, keep it close, and tap Connect.');
      setConnected(true, printer.device.name || 'printer');
    }
    printer.chunkSize = parseInt($('chunk').value, 10) || 100;
    printer.delayMs = parseInt($('delay').value, 10) || 0;
    printer.rowsPerSec = parseInt($('speed').value, 10) || 80;
    const { bits, wb, H } = packCanvas();
    const bands = segments || [{ y0: 0, y1: H, darkness: +$('darkness').value }];
    setStatus('Printing…');
    await printer.reset();
    printer.beginJob();
    let done = 0;
    for (const s of bands) {
      const h = s.y1 - s.y0;
      await printer.setDarkness(s.darkness);
      await printer.printRaster(bits.subarray(s.y0 * wb, s.y1 * wb), wb, h,
        p => setStatus(`Printing… ${Math.round(((done + p * h) / H) * 100)}%`));
      done += h;
    }
    await printer.feed(parseInt($('feed').value, 10) || 0);
    setStatus('Printed', 'ok');
  } catch (err) {
    setStatus('Print failed: ' + err.message, 'err');
  } finally {
    printer.endJob();
    $('printBtn').disabled = !printer.connected && !printer.device;
  }
});

// ============ start ============
(async () => {
  await loadTemplates();
  const savedTpl = store.get('templateId', null);
  if (savedTpl && templates.some(t => t.id === savedTpl)) openTemplate(savedTpl);
  showTab(store.get('tab', 'text'));
  // Try a silent reconnect to the last printer (supported in some Chrome versions).
  if (hasBluetooth && targetPrinter) {
    try {
      const name = await printer.reconnect(targetPrinter);
      if (name) { printer.device.addEventListener('gattserverdisconnected', onDisconnected); setConnected(true, name); }
    } catch {}
  }
})();

if ('serviceWorker' in navigator && !isNativeApp) navigator.serviceWorker.register('sw.js').catch(() => {});
