/**
 * Veladura — Modelo de imagen y matemáticas de píxel
 *
 * Secciones (en orden):
 *   util
 *   color
 *   core
 *   layer
 *   selection
 *   history
 *   compositor
 *   doc
 *   state
 */

/* ====================================================================== UTIL */

/**
 * Small shared helpers. No imports — everything else may depend on this.
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const round = (v, digits = 0) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
/** Round to the precision implied by a slider's step ("0.05" -> 2 decimals). */
function roundToStep(v, step) {
  const decimals = String(step).includes('.') ? String(step).split('.')[1].length : 0;
  return +Number(v).toFixed(decimals);
}

const deg2rad = (d) => (d * Math.PI) / 180;
const rad2deg = (r) => (r * 180) / Math.PI;

let idCounter = 0;
function uid(prefix = 'id') {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

/* ------------------------------------------------------------- canvas --- */

/** Every offscreen bitmap in the app goes through here. */
function createCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** 2D context with alpha and non-smoothed reads where it matters. */
function ctx2d(canvas, opts) {
  const c = canvas.getContext('2d', { willReadFrequently: false, ...opts });
  if (!c) throw new Error('Canvas 2D context unavailable');
  return c;
}

function cloneCanvas(src) {
  const c = createCanvas(src.width, src.height);
  const g = ctx2d(c);
  g.drawImage(src, 0, 0);
  return c;
}

function clearCanvas(canvas) {
  canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
}

function resizeCanvas(canvas, w, h) {
  const nw = Math.max(1, Math.round(w));
  const nh = Math.max(1, Math.round(h));
  if (canvas.width !== nw || canvas.height !== nh) {
    canvas.width = nw;
    canvas.height = nh;
    return true;
  }
  return false;
}

/**
 * Downscale in halving steps. Canvas' one-shot drawImage aliases badly past
 * ~2x reduction, which is very visible on thumbnails and PBR maps.
 */
function drawScaled(dstCtx, src, dw, dh) {
  let sw = src.width;
  let sh = src.height;
  let cur = src;
  while (sw > dw * 2 && sh > dh * 2 && sw > 2 && sh > 2) {
    const nw = Math.max(dw, Math.floor(sw / 2));
    const nh = Math.max(dh, Math.floor(sh / 2));
    const tmp = createCanvas(nw, nh);
    const g = ctx2d(tmp);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(cur, 0, 0, nw, nh);
    cur = tmp;
    sw = nw;
    sh = nh;
  }
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'high';
  dstCtx.drawImage(cur, 0, 0, dw, dh);
}

/* -------------------------------------------------------------- rects --- */

const rect = (x, y, w, h) => ({ x, y, w, h });

function rectFromPoints(x0, y0, x1, y1) {
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  };
}

function rectUnion(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const r = Math.max(a.x + a.w, b.x + b.w);
  const bo = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: r - x, h: bo - y };
}

/** Snap to integer pixels, growing outwards, then clamp into [0,0,w,h]. */
function rectAlign(r, w, h, pad = 0) {
  if (!r) return null;
  const x = Math.max(0, Math.floor(r.x - pad));
  const y = Math.max(0, Math.floor(r.y - pad));
  const x2 = Math.min(w, Math.ceil(r.x + r.w + pad));
  const y2 = Math.min(h, Math.ceil(r.y + r.h + pad));
  if (x2 <= x || y2 <= y) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

/* ------------------------------------------------------------ timing ---- */

function raf(fn) {
  let queued = false;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fn(...lastArgs);
    });
  };
}

function debounce(fn, ms = 120) {
  let t = 0;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/* ------------------------------------------------------------ format ---- */

function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}

/* ------------------------------------------------------------- files ---- */

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function downloadDataUrl(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Encoding failed'))),
      type,
      quality,
    );
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image'));
    img.crossOrigin = 'anonymous';
    img.src = src;
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error(`Could not read ${file.name}`));
    fr.readAsDataURL(file);
  });
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error(`Could not read ${file.name}`));
    fr.readAsText(file);
  });
}

function baseName(name) {
  return String(name || '').replace(/\.[^.]+$/, '') || 'untitled';
}

/* --------------------------------------------------------------- misc --- */

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);

/** "Ctrl" on Windows/Linux, "⌘" on macOS — used in menu accelerators. */
const modKey = isMac ? '⌘' : 'Ctrl';

function hasMod(e) {
  return isMac ? e.metaKey : e.ctrlKey;
}

/* ===================================================================== COLOR */

/**
 * Colour model conversions and parsing.
 *
 * Internal colour objects are plain `{r,g,b,a}` with r/g/b in 0..255 and a in
 * 0..1 — the same shape canvas wants, so nothing has to convert at draw time.
 */

const rgb = (r, g, b, a = 1) => ({
  r: clamp(Math.round(r), 0, 255),
  g: clamp(Math.round(g), 0, 255),
  b: clamp(Math.round(b), 0, 255),
  a: clamp01(a),
});

const BLACK = rgb(0, 0, 0);
const WHITE = rgb(255, 255, 255);
const TRANSPARENT = rgb(0, 0, 0, 0);

/* ---------------------------------------------------------------- hex --- */

function toHex(c) {
  const h = (n) => n.toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

function toHexA(c) {
  const h = (n) => n.toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}${h(Math.round(clamp01(c.a) * 255))}`;
}

function fromHex(hex) {
  let s = String(hex).trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((ch) => ch + ch).join('');
  if (/^[0-9a-f]{4}$/i.test(s)) s = s.split('').map((ch) => ch + ch).join('');
  if (/^[0-9a-f]{6}$/i.test(s)) {
    return rgb(parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16), 1);
  }
  if (/^[0-9a-f]{8}$/i.test(s)) {
    return rgb(
      parseInt(s.slice(0, 2), 16),
      parseInt(s.slice(2, 4), 16),
      parseInt(s.slice(4, 6), 16),
      parseInt(s.slice(6, 8), 16) / 255,
    );
  }
  return null;
}

function toCss(c) {
  return c.a >= 1 ? toHex(c) : `rgba(${c.r},${c.g},${c.b},${round(c.a, 4)})`;
}

function parseColor(input) {
  if (!input) return null;
  if (typeof input === 'object' && 'r' in input) return rgb(input.r, input.g, input.b, input.a ?? 1);
  const s = String(input).trim();
  const hex = fromHex(s);
  if (hex) return hex;
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.%]+))?\s*\)$/i.exec(s);
  if (m) {
    let a = 1;
    if (m[4] != null) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return rgb(+m[1], +m[2], +m[3], a);
  }
  return null;
}

/* ---------------------------------------------------------------- hsv --- */

/** @returns {{h:number, s:number, v:number}} h 0..360, s/v 0..1 */
function rgbToHsv(c) {
  const r = c.r / 255;
  const g = c.g / 255;
  const b = c.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToRgb(h, s, v, a = 1) {
  const hh = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) [r, g, b] = [c, x, 0];
  else if (hh < 120) [r, g, b] = [x, c, 0];
  else if (hh < 180) [r, g, b] = [0, c, x];
  else if (hh < 240) [r, g, b] = [0, x, c];
  else if (hh < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return rgb((r + m) * 255, (g + m) * 255, (b + m) * 255, a);
}

/* ---------------------------------------------------------------- hsl --- */

function rgbToHsl(c) {
  const r = c.r / 255;
  const g = c.g / 255;
  const b = c.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s, l };
}

function hslToRgb(h, s, l, a = 1) {
  const hh = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) [r, g, b] = [c, x, 0];
  else if (hh < 120) [r, g, b] = [x, c, 0];
  else if (hh < 180) [r, g, b] = [0, c, x];
  else if (hh < 240) [r, g, b] = [0, x, c];
  else if (hh < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return rgb((r + m) * 255, (g + m) * 255, (b + m) * 255, a);
}

/* -------------------------------------------------------------- other --- */

/** Rec.709 luma — what "desaturate / luminosity" should use. */
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Rec.601 luma — closer to how the eye weighs a swatch for readability. */
const luma601 = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

function mixColors(a, b, t) {
  return rgb(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t, a.a + (b.a - a.a) * t);
}

/** Readable foreground for a swatch background. */
function contrastText(c) {
  return luma601(c.r, c.g, c.b) > 140 ? '#0b0f13' : '#eef6fa';
}

/* ------------------------------------------------------- blend modes ---- */

/**
 * Canvas composite operations we expose as layer blend modes. `normal` maps to
 * source-over. Everything listed here is supported by Chrome/Firefox/Safari.
 */
const BLEND_MODES = [
  { id: 'source-over', name: 'Normal', group: 'Normal' },
  { id: 'darken', name: 'Oscurecer', group: 'Darken' },
  { id: 'multiply', name: 'Multiplicar', group: 'Darken' },
  { id: 'color-burn', name: 'Subexponer color', group: 'Darken' },
  { id: 'lighten', name: 'Aclarar', group: 'Lighten' },
  { id: 'screen', name: 'Trama (Screen)', group: 'Lighten' },
  { id: 'color-dodge', name: 'Sobreexponer color', group: 'Lighten' },
  { id: 'lighter', name: 'Suma (Linear Dodge)', group: 'Lighten' },
  { id: 'overlay', name: 'Superponer', group: 'Contrast' },
  { id: 'soft-light', name: 'Luz suave', group: 'Contrast' },
  { id: 'hard-light', name: 'Luz fuerte', group: 'Contrast' },
  { id: 'difference', name: 'Diferencia', group: 'Comparative' },
  { id: 'exclusion', name: 'Exclusión', group: 'Comparative' },
  { id: 'hue', name: 'Tono', group: 'Component' },
  { id: 'saturation', name: 'Saturación', group: 'Component' },
  { id: 'color', name: 'Color', group: 'Component' },
  { id: 'luminosity', name: 'Luminosidad', group: 'Component' },
];

function blendName(id) {
  const m = BLEND_MODES.find((b) => b.id === id);
  return m ? m.name : 'Normal';
}

/* ====================================================================== CORE */

/**
 * Pixel-level primitives shared by every filter.
 *
 * Filters operate on ImageData so they stay pure and testable: in, out, no
 * canvas state. Anything that benefits from GPU compositing (large blurs,
 * masking) goes through canvas in filters/index.js instead.
 */

const cloneImageData = (img) =>
  new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);

/* ------------------------------------------------------------ per-pixel -- */

/** Apply three 256-entry lookup tables. The fastest way to do tonal work. */
function applyLUT(img, lutR, lutG = lutR, lutB = lutR) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = lutR[d[i]];
    d[i + 1] = lutG[d[i + 1]];
    d[i + 2] = lutB[d[i + 2]];
  }
  return img;
}

function makeLUT(fn) {
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = clamp(Math.round(fn(i / 255) * 255), 0, 255);
  return lut;
}

/** Monotone cubic interpolation through the control points. */
function curveLUT(points) {
  const pts = (points && points.length >= 2 ? points : [[0, 0], [1, 1]])
    .slice()
    .sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);

  // Fritsch–Carlson tangents: prevents the overshoot a plain spline produces,
  // which on a tone curve shows up as posterised halos.
  const d = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const h = xs[i + 1] - xs[i];
    d[i] = h === 0 ? 0 : (ys[i + 1] - ys[i]) / h;
  }
  const m = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else m[i] = (d[i - 1] + d[i]) / 2;
  }
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }

  const evalAt = (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * ys[i] +
      (t3 - 2 * t2 + t) * h * m[i] +
      (-2 * t3 + 3 * t2) * ys[i + 1] +
      (t3 - t2) * h * m[i + 1]
    );
  };

  return makeLUT(evalAt);
}

/* ----------------------------------------------------------------- blur -- */

/**
 * Separable box blur, run three times — a well-known and very close
 * approximation of a Gaussian at a fraction of the cost, and unlike a real
 * Gaussian it is O(1) per pixel in the radius.
 */
function boxBlur(img, radius, passes = 3) {
  const r = Math.max(0, Math.round(radius));
  if (r < 1) return img;
  const { width: w, height: h, data } = img;
  const tmp = new Uint8ClampedArray(data.length);

  // Each pass blurs along x and writes transposed, so running it twice covers
  // both axes and the inner loop only ever walks memory in row order.
  for (let p = 0; p < passes; p++) {
    blurPass(data, tmp, w, h, r);
    blurPass(tmp, data, h, w, r);
  }
  return img;
}

function blurPass(src, dst, w, h, r) {
  const win = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    let sumR = 0; let sumG = 0; let sumB = 0; let sumA = 0;
    const rowOff = y * w;

    // Seed the running sum with the clamped left edge.
    for (let k = -r; k <= r; k++) {
      const x = clamp(k, 0, w - 1);
      const i = (rowOff + x) * 4;
      sumR += src[i]; sumG += src[i + 1]; sumB += src[i + 2]; sumA += src[i + 3];
    }

    for (let x = 0; x < w; x++) {
      const o = (x * h + y) * 4;
      dst[o] = sumR / win;
      dst[o + 1] = sumG / win;
      dst[o + 2] = sumB / win;
      dst[o + 3] = sumA / win;

      const outX = clamp(x - r, 0, w - 1);
      const inX = clamp(x + r + 1, 0, w - 1);
      const oi = (rowOff + outX) * 4;
      const ii = (rowOff + inX) * 4;
      sumR += src[ii] - src[oi];
      sumG += src[ii + 1] - src[oi + 1];
      sumB += src[ii + 2] - src[oi + 2];
      sumA += src[ii + 3] - src[oi + 3];
    }
  }
}

/** True Gaussian for small radii where exactness matters (normal maps). */
function gaussianBlur(img, sigma) {
  if (sigma <= 0) return img;
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  const { width: w, height: h, data } = img;
  const tmp = new Float32Array(data.length);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let k = -radius; k <= radius; k++) {
        const sx = clamp(x + k, 0, w - 1);
        const i = (y * w + sx) * 4;
        const wt = kernel[k + radius];
        r += data[i] * wt; g += data[i + 1] * wt; b += data[i + 2] * wt; a += data[i + 3] * wt;
      }
      const o = (y * w + x) * 4;
      tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b; tmp[o + 3] = a;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let k = -radius; k <= radius; k++) {
        const sy = clamp(y + k, 0, h - 1);
        const i = (sy * w + x) * 4;
        const wt = kernel[k + radius];
        r += tmp[i] * wt; g += tmp[i + 1] * wt; b += tmp[i + 2] * wt; a += tmp[i + 3] * wt;
      }
      const o = (y * w + x) * 4;
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = a;
    }
  }
  return img;
}

/* ---------------------------------------------------------- convolution -- */

/**
 * @param {number[]} kernel row-major, square, odd side
 * @param {object} opts { divisor, bias, alpha:false, wrap:false }
 */
function convolve(img, kernel, opts = {}) {
  const side = Math.round(Math.sqrt(kernel.length));
  const half = (side - 1) / 2;
  const { width: w, height: h } = img;
  const src = new Uint8ClampedArray(img.data);
  const dst = img.data;
  let divisor = opts.divisor;
  if (divisor === undefined) {
    divisor = kernel.reduce((a, b) => a + b, 0);
    if (divisor === 0) divisor = 1;
  }
  const bias = opts.bias || 0;
  const wrap = !!opts.wrap;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let ky = 0; ky < side; ky++) {
        for (let kx = 0; kx < side; kx++) {
          const wt = kernel[ky * side + kx];
          if (wt === 0) continue;
          let sx = x + kx - half;
          let sy = y + ky - half;
          if (wrap) {
            sx = ((sx % w) + w) % w;
            sy = ((sy % h) + h) % h;
          } else {
            sx = clamp(sx, 0, w - 1);
            sy = clamp(sy, 0, h - 1);
          }
          const i = (sy * w + sx) * 4;
          r += src[i] * wt;
          g += src[i + 1] * wt;
          b += src[i + 2] * wt;
          if (opts.alpha) a += src[i + 3] * wt;
        }
      }
      const o = (y * w + x) * 4;
      dst[o] = clamp(r / divisor + bias, 0, 255);
      dst[o + 1] = clamp(g / divisor + bias, 0, 255);
      dst[o + 2] = clamp(b / divisor + bias, 0, 255);
      dst[o + 3] = opts.alpha ? clamp(a / divisor + bias, 0, 255) : src[o + 3];
    }
  }
  return img;
}

/* -------------------------------------------------------------- sampling -- */

/** Bilinear sample; `out` is filled to avoid allocating per pixel. */
function bilinear(img, fx, fy, wrap, out = [0, 0, 0, 0]) {
  const { width: w, height: h, data } = img;
  let x0 = Math.floor(fx);
  let y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;

  const idx = (x, y) => {
    let cx = x;
    let cy = y;
    if (wrap) {
      cx = ((cx % w) + w) % w;
      cy = ((cy % h) + h) % h;
    } else {
      cx = clamp(cx, 0, w - 1);
      cy = clamp(cy, 0, h - 1);
    }
    return (cy * w + cx) * 4;
  };

  const i00 = idx(x0, y0);
  const i10 = idx(x0 + 1, y0);
  const i01 = idx(x0, y0 + 1);
  const i11 = idx(x0 + 1, y0 + 1);

  for (let k = 0; k < 4; k++) {
    const top = data[i00 + k] * (1 - tx) + data[i10 + k] * tx;
    const bot = data[i01 + k] * (1 - tx) + data[i11 + k] * tx;
    out[k] = top * (1 - ty) + bot * ty;
  }
  return out;
}

/* ------------------------------------------------------------- histogram -- */

function histogram(img) {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const l = new Uint32Array(256);
  const d = img.data;
  let count = 0;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    r[d[i]] += 1;
    g[d[i + 1]] += 1;
    b[d[i + 2]] += 1;
    const lum = Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
    l[lum] += 1;
    sum += lum;
    count += 1;
  }
  return { r, g, b, l, count, mean: count ? sum / count : 0 };
}

/* ----------------------------------------------------------------- noise -- */

/** Deterministic value noise with a seeded permutation table. */
function makeNoise(seed = 1) {
  const perm = new Uint8Array(512);
  let s = seed >>> 0 || 1;
  const rand = () => {
    // xorshift32 — small, fast, and reproducible across runs.
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = p[i]; p[i] = p[j]; p[j] = t;
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];

  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

  /**
   * 16 evenly spaced unit gradients.
   *
   * The textbook 2D reduction of Perlin's 3D gradient set only yields four
   * axis-biased directions, which stamps a visible grid onto the result —
   * invisible in the noise itself, glaring once a normal or AO map
   * differentiates it. Evenly distributed unit vectors remove that bias.
   */
  const GRAD_N = 16;
  const gradX = new Float32Array(GRAD_N);
  const gradY = new Float32Array(GRAD_N);
  for (let i = 0; i < GRAD_N; i++) {
    const a = (i / GRAD_N) * Math.PI * 2;
    gradX[i] = Math.cos(a);
    gradY[i] = Math.sin(a);
  }
  // Unit gradients cap 2D Perlin at √2/2, so normalise back to roughly ±1.
  const NORM = Math.SQRT2;
  const grad = (hash, x, y) => {
    const g = hash & (GRAD_N - 1);
    return (gradX[g] * x + gradY[g] * y) * NORM;
  };

  /** Perlin noise, tileable on a `period` grid when a period is given. */
  const noise2 = (x, y, period = 0) => {
    let xi = Math.floor(x);
    let yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    if (period) {
      xi = ((xi % period) + period) % period;
      yi = ((yi % period) + period) % period;
    }
    const wrap = (v) => (period ? ((v % period) + period) % period : v);
    const X = xi & 255;
    const Y = yi & 255;
    const X1 = wrap(xi + 1) & 255;
    const Y1 = wrap(yi + 1) & 255;
    const u = fade(xf);
    const v = fade(yf);
    const aa = perm[perm[X] + Y];
    const ab = perm[perm[X] + Y1];
    const ba = perm[perm[X1] + Y];
    const bb = perm[perm[X1] + Y1];
    const x1 = lerpN(grad(aa, xf, yf), grad(ba, xf - 1, yf), u);
    const x2 = lerpN(grad(ab, xf, yf - 1), grad(bb, xf - 1, yf - 1), u);
    return lerpN(x1, x2, v);
  };

  /** Fractal Brownian motion — the "clouds" everyone actually wants. */
  const fbm = (x, y, octaves = 5, persistence = 0.5, period = 0) => {
    let total = 0;
    let amp = 1;
    let freq = 1;
    let max = 0;
    for (let i = 0; i < octaves; i++) {
      total += noise2(x * freq, y * freq, period ? period * freq : 0) * amp;
      max += amp;
      amp *= persistence;
      freq *= 2;
    }
    return total / max;
  };

  return { rand, noise2, fbm };
}

const lerpN = (a, b, t) => a + (b - a) * t;

/* --------------------------------------------------------------- helpers -- */

function grayscaleData(img) {
  const { width: w, height: h, data } = img;
  const out = new Float32Array(w * h);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    out[p] = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
  }
  return out;
}

/* ===================================================================== LAYER */

/**
 * Layers.
 *
 * Every raster layer owns a canvas the full size of the document. That costs
 * memory but removes a whole class of bugs (offset bookkeeping on every paint,
 * filter, mask and transform) and makes compositing a plain drawImage. Groups
 * hold children and are composited recursively.
 */

const LAYER_TYPES = { RASTER: 'raster', GROUP: 'group', TEXT: 'text' };

let untitledCount = 0;

function createLayer(opts = {}) {
  const {
    width = 1,
    height = 1,
    name,
    type = LAYER_TYPES.RASTER,
    fill = null,
  } = opts;

  untitledCount += 1;
  const layer = {
    id: uid('layer'),
    name: name || `Capa ${untitledCount}`,
    type,
    visible: true,
    opacity: 1,
    blend: 'source-over',
    locked: false,          // no edits at all
    lockAlpha: false,       // paint only where pixels already exist
    clipping: false,        // clip to the layer below
    collapsed: false,       // groups only
    children: type === LAYER_TYPES.GROUP ? [] : null,
    canvas: type === LAYER_TYPES.GROUP ? null : createCanvas(width, height),
    mask: null,             // grayscale canvas; white = visible
    maskEnabled: true,
    maskLinked: true,
    editingMask: false,     // which of canvas/mask paint tools target
    text: null,             // text layer parameters
    thumb: null,            // dataURL cache
    thumbDirty: true,
  };

  if (layer.canvas && fill) {
    const g = ctx2d(layer.canvas);
    g.fillStyle = fill;
    g.fillRect(0, 0, width, height);
  }
  return layer;
}

function createGroup(name = 'Grupo') {
  return createLayer({ type: LAYER_TYPES.GROUP, name });
}

function isGroup(layer) {
  return !!layer && layer.type === LAYER_TYPES.GROUP;
}

/** The canvas paint operations should write into, honouring mask editing. */
function targetCanvas(layer) {
  if (!layer) return null;
  if (layer.editingMask && layer.mask) return layer.mask;
  return layer.canvas;
}

/* --------------------------------------------------------------- masks -- */

function addMask(layer, mode = 'white') {
  if (!layer || isGroup(layer) === false && !layer.canvas) return null;
  const w = layer.canvas ? layer.canvas.width : 1;
  const h = layer.canvas ? layer.canvas.height : 1;
  const mask = createCanvas(w, h);
  const g = ctx2d(mask);
  if (mode === 'black') {
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
  } else if (mode === 'alpha' && layer.canvas) {
    // Layer's own alpha becomes the mask (GIMP "Layer's alpha channel").
    const src = ctx2d(layer.canvas).getImageData(0, 0, w, h);
    const out = g.createImageData(w, h);
    for (let i = 0; i < src.data.length; i += 4) {
      const a = src.data[i + 3];
      out.data[i] = a;
      out.data[i + 1] = a;
      out.data[i + 2] = a;
      out.data[i + 3] = 255;
    }
    g.putImageData(out, 0, 0);
  } else {
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
  }
  layer.mask = mask;
  layer.maskEnabled = true;
  layer.editingMask = true;
  layer.thumbDirty = true;
  layer._maskAlpha = null;
  return mask;
}

function removeMask(layer, apply) {
  if (!layer || !layer.mask) return;
  if (apply && layer.canvas) applyMaskToPixels(layer);
  layer.mask = null;
  layer.editingMask = false;
  layer.thumbDirty = true;
  layer._maskAlpha = null;
}

/** Bake the mask into the layer's alpha and drop the mask. */
function applyMaskToPixels(layer) {
  if (!layer.canvas || !layer.mask) return;
  const { width: w, height: h } = layer.canvas;
  const g = ctx2d(layer.canvas);
  const img = g.getImageData(0, 0, w, h);
  const m = ctx2d(layer.mask).getImageData(0, 0, w, h);
  const d = img.data;
  const md = m.data;
  for (let i = 0; i < d.length; i += 4) {
    // Mask luminance drives alpha; masks are authored as greyscale.
    const lum = (md[i] * 0.2126 + md[i + 1] * 0.7152 + md[i + 2] * 0.0722) / 255;
    d[i + 3] = Math.round(d[i + 3] * lum);
  }
  g.putImageData(img, 0, 0);
  layer.thumbDirty = true;
}

/* ------------------------------------------------ mask luminance→alpha -- */

/**
 * Masks are authored the way every editor draws them — greyscale pixels where
 * black hides and white reveals — but canvas clips with `destination-in`,
 * which keys off *alpha*. So an opaque black mask would hide nothing.
 *
 * This converts luminance into alpha. Only `area` is converted, and the result
 * is cached per layer, so a brush dab on a mask costs a 40px box, not a full
 * pass over a 4K channel.
 *
 * @returns {HTMLCanvasElement} white pixels whose alpha is the mask coverage
 */
function luminanceToAlpha(src, dst, area) {
  const w = src.width;
  const h = src.height;
  const a = area
    ? {
        x: Math.max(0, Math.floor(area.x)),
        y: Math.max(0, Math.floor(area.y)),
        w: Math.min(w, Math.ceil(area.x + area.w)) - Math.max(0, Math.floor(area.x)),
        h: Math.min(h, Math.ceil(area.y + area.h)) - Math.max(0, Math.floor(area.y)),
      }
    : { x: 0, y: 0, w, h };
  if (a.w <= 0 || a.h <= 0) return dst;

  const img = ctx2d(src).getImageData(a.x, a.y, a.w, a.h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = (lum * d[i + 3]) / 255;
  }
  ctx2d(dst).putImageData(img, a.x, a.y);
  return dst;
}

/** Cached alpha version of a layer's mask, refreshed over `area`. */
function maskAlphaCanvas(layer, area) {
  const mask = layer.mask;
  if (!mask) return null;
  let cache = layer._maskAlpha;
  let region = area;
  if (!cache || cache.width !== mask.width || cache.height !== mask.height) {
    cache = createCanvas(mask.width, mask.height);
    layer._maskAlpha = cache;
    region = null; // full rebuild on first use or after a resize
  }
  luminanceToAlpha(mask, cache, region);
  return cache;
}

/* --------------------------------------------------------- thumbnails --- */

const THUMB_W = 68;
const THUMB_H = 60;

function layerThumbnail(layer, docW, docH) {
  if (!layer.thumbDirty && layer.thumb) return layer.thumb;
  const ratio = docW / docH || 1;
  let tw = THUMB_W;
  let th = Math.round(THUMB_W / ratio);
  if (th > THUMB_H) {
    th = THUMB_H;
    tw = Math.round(THUMB_H * ratio);
  }
  const c = createCanvas(Math.max(1, tw), Math.max(1, th));
  const g = ctx2d(c);
  if (layer.canvas) {
    drawScaled(g, layer.canvas, c.width, c.height);
    if (layer.mask && layer.maskEnabled) {
      g.globalCompositeOperation = 'destination-in';
      drawScaled(g, maskAlphaCanvas(layer), c.width, c.height);
    }
  }
  layer.thumb = c.toDataURL('image/png');
  layer.thumbDirty = false;
  return layer.thumb;
}

function maskThumbnail(layer, docW, docH) {
  if (!layer.mask) return null;
  const ratio = docW / docH || 1;
  let tw = 52;
  let th = Math.round(52 / ratio);
  if (th > 46) {
    th = 46;
    tw = Math.round(46 * ratio);
  }
  const c = createCanvas(Math.max(1, tw), Math.max(1, th));
  drawScaled(ctx2d(c), layer.mask, c.width, c.height);
  return c.toDataURL('image/png');
}

/* ------------------------------------------------------------- clone ---- */

function duplicateLayer(layer, nameSuffix = ' copia') {
  const copy = {
    ...layer,
    id: uid('layer'),
    name: layer.name + nameSuffix,
    canvas: layer.canvas ? cloneCanvas(layer.canvas) : null,
    mask: layer.mask ? cloneCanvas(layer.mask) : null,
    text: layer.text ? { ...layer.text } : null,
    children: layer.children ? layer.children.map((c) => duplicateLayer(c, '')) : null,
    thumb: null,
    thumbDirty: true,
    // The mask->alpha cache is per-canvas; sharing it would let one layer
    // overwrite the other's clip.
    _maskAlpha: null,
  };
  return copy;
}

/** Deep copy that preserves ids — used by history snapshots. */
function snapshotLayer(layer) {
  return {
    ...layer,
    canvas: layer.canvas ? cloneCanvas(layer.canvas) : null,
    mask: layer.mask ? cloneCanvas(layer.mask) : null,
    text: layer.text ? { ...layer.text } : null,
    children: layer.children ? layer.children.map(snapshotLayer) : null,
    thumb: layer.thumb,
    thumbDirty: layer.thumbDirty,
    _maskAlpha: null,
  };
}

function resizeLayerCanvas(layer, w, h, offsetX = 0, offsetY = 0, scale = false) {
  if (layer.canvas) {
    const next = createCanvas(w, h);
    const g = ctx2d(next);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    if (scale) g.drawImage(layer.canvas, 0, 0, w, h);
    else g.drawImage(layer.canvas, offsetX, offsetY);
    layer.canvas = next;
  }
  if (layer.mask) {
    const next = createCanvas(w, h);
    const g = ctx2d(next);
    // Areas revealed by a canvas grow must default to visible, not black.
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    if (scale) g.drawImage(layer.mask, 0, 0, w, h);
    else g.drawImage(layer.mask, offsetX, offsetY);
    layer.mask = next;
    layer._maskAlpha = null;
  }
  if (layer.children) {
    for (const child of layer.children) resizeLayerCanvas(child, w, h, offsetX, offsetY, scale);
  }
  layer.thumbDirty = true;
}

function setOpacity(layer, value) {
  layer.opacity = clamp01(value);
}

/* ================================================================= SELECTION */

/**
 * Selections.
 *
 * A selection is a full-document greyscale mask stored in the *alpha* channel
 * of a canvas (RGB is left white). Alpha is the natural choice: clipping a
 * bitmap to the selection is then a single `destination-in` drawImage, which
 * keeps feathered and antialiased edges correct for free.
 *
 * The marching-ants outline is extracted once per change as edge segments
 * between selected and unselected pixels, cached as a Path2D in document
 * space, and re-stroked every frame by the view under its own transform.
 */

const SELECT_MODE = {
  REPLACE: 'replace',
  ADD: 'add',
  SUBTRACT: 'subtract',
  INTERSECT: 'intersect',
};

class Selection {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.canvas = createCanvas(width, height);
    this.ctx = ctx2d(this.canvas);
    this.active = false;      // false == "everything is selected"
    this.bounds = null;       // tight integer rect around non-zero alpha
    this._path = null;        // cached Path2D outline
    this._pathDirty = true;
  }

  clone() {
    const s = new Selection(this.width, this.height);
    s.ctx.drawImage(this.canvas, 0, 0);
    s.active = this.active;
    s.bounds = this.bounds ? { ...this.bounds } : null;
    return s;
  }

  copyFrom(other) {
    this.resize(other.width, other.height);
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.ctx.drawImage(other.canvas, 0, 0);
    this.active = other.active;
    this.bounds = other.bounds ? { ...other.bounds } : null;
    this._pathDirty = true;
    this._alpha = null;
  }

  resize(w, h) {
    if (this.width === w && this.height === h) return;
    const old = this.canvas;
    this.width = w;
    this.height = h;
    this.canvas = createCanvas(w, h);
    this.ctx = ctx2d(this.canvas);
    this.ctx.drawImage(old, 0, 0);
    this.invalidate();
  }

  invalidate() {
    this._pathDirty = true;
    this.bounds = null;
    this._alpha = null;
  }

  /**
   * The alpha channel as a flat array, read back once per change.
   *
   * Every query below used to call `getImageData` on the canvas — including
   * `coverageAt`, which retouch tools hit once per brush dab. Each of those is
   * a GPU→CPU sync; caching turns thousands of readbacks per stroke into one
   * per selection edit.
   */
  alphaData() {
    if (this._alpha) return this._alpha;
    const { width: w, height: h } = this.canvas;
    const src = this.ctx.getImageData(0, 0, w, h).data;
    const out = new Uint8ClampedArray(w * h);
    for (let i = 0, p = 3; i < out.length; i++, p += 4) out[i] = src[p];
    this._alpha = out;
    return out;
  }

  clear() {
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.active = false;
    this.bounds = null;
    this._path = null;
    this._pathDirty = false;
    this._alpha = null;
  }

  selectAll() {
    this.ctx.globalCompositeOperation = 'source-over';
    this.ctx.fillStyle = '#fff';
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.ctx.fillRect(0, 0, this.width, this.height);
    this.active = true;
    this.bounds = { x: 0, y: 0, w: this.width, h: this.height };
    this._pathDirty = true;
    this._alpha = null;
  }

  isEmpty() {
    return !this.active || !this.getBounds();
  }

  /* ------------------------------------------------------- composition -- */

  /**
   * Merge a shape into the selection.
   * @param {(ctx:CanvasRenderingContext2D)=>void} draw paints white where selected
   */
  applyShape(draw, mode = SELECT_MODE.REPLACE, feather = 0) {
    const shape = createCanvas(this.width, this.height);
    const sg = ctx2d(shape);
    sg.fillStyle = '#fff';
    sg.strokeStyle = '#fff';
    draw(sg);

    if (feather > 0) featherCanvas(shape, feather);
    this.applyMaskCanvas(shape, mode);
  }

  applyMaskCanvas(shape, mode = SELECT_MODE.REPLACE) {
    const g = this.ctx;
    switch (mode) {
      case SELECT_MODE.ADD:
        g.globalCompositeOperation = 'source-over';
        g.drawImage(shape, 0, 0);
        break;
      case SELECT_MODE.SUBTRACT:
        g.globalCompositeOperation = 'destination-out';
        g.drawImage(shape, 0, 0);
        break;
      case SELECT_MODE.INTERSECT:
        g.globalCompositeOperation = 'destination-in';
        g.drawImage(shape, 0, 0);
        break;
      default:
        g.globalCompositeOperation = 'copy';
        g.drawImage(shape, 0, 0);
        break;
    }
    g.globalCompositeOperation = 'source-over';
    this.active = true;
    this.invalidate();
  }

  invert() {
    const inv = createCanvas(this.width, this.height);
    const g = ctx2d(inv);
    g.fillStyle = '#fff';
    g.fillRect(0, 0, this.width, this.height);
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(this.canvas, 0, 0);
    this.ctx.globalCompositeOperation = 'copy';
    this.ctx.drawImage(inv, 0, 0);
    this.ctx.globalCompositeOperation = 'source-over';
    this.active = true;
    this.invalidate();
  }

  feather(radius) {
    if (radius <= 0) return;
    featherCanvas(this.canvas, radius);
    this.invalidate();
  }

  /** Positive grows, negative shrinks. Exact separable dilate/erode on alpha. */
  grow(amount) {
    const n = Math.round(Math.abs(amount));
    if (!n) return;
    morphAlpha(this.canvas, n, amount > 0 ? 'dilate' : 'erode');
    this.invalidate();
  }

  /** Keep only a band of `width` px around the current edge (GIMP "Border"). */
  border(width) {
    const n = Math.max(1, Math.round(width));
    const outer = createCanvas(this.width, this.height);
    ctx2d(outer).drawImage(this.canvas, 0, 0);
    morphAlpha(outer, n, 'dilate');

    const inner = createCanvas(this.width, this.height);
    ctx2d(inner).drawImage(this.canvas, 0, 0);
    morphAlpha(inner, n, 'erode');

    const og = ctx2d(outer);
    og.globalCompositeOperation = 'destination-out';
    og.drawImage(inner, 0, 0);
    og.globalCompositeOperation = 'source-over';

    this.ctx.globalCompositeOperation = 'copy';
    this.ctx.drawImage(outer, 0, 0);
    this.ctx.globalCompositeOperation = 'source-over';
    this.invalidate();
  }

  translate(dx, dy) {
    const tmp = createCanvas(this.width, this.height);
    ctx2d(tmp).drawImage(this.canvas, Math.round(dx), Math.round(dy));
    this.ctx.globalCompositeOperation = 'copy';
    this.ctx.drawImage(tmp, 0, 0);
    this.ctx.globalCompositeOperation = 'source-over';
    this.invalidate();
  }

  /* ------------------------------------------------------------ queries -- */

  /** Tight integer bounds of non-zero alpha, or null when nothing is selected. */
  getBounds() {
    if (this.bounds) return this.bounds;
    if (!this.active) return null;
    const { width: w, height: h } = this.canvas;
    const data = this.alphaData();
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (data[row + x] !== 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) {
      this.bounds = null;
      return null;
    }
    this.bounds = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
    return this.bounds;
  }

  /** Coverage at a pixel, 0..1. */
  coverageAt(x, y) {
    if (!this.active) return 1;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.width || iy >= this.height) return 0;
    return this.alphaData()[iy * this.width + ix] / 255;
  }

  contains(x, y) {
    return this.coverageAt(x, y) > 0.5;
  }

  /** Path2D of the selection boundary in document coordinates. */
  outlinePath() {
    if (!this._pathDirty && this._path) return this._path;
    this._path = buildOutline(this.alphaData(), this.width, this.height);
    this._pathDirty = false;
    return this._path;
  }

  /**
   * Clip a document-sized canvas to this selection, in place.
   * A no-op when nothing is selected — "no selection" means "the whole canvas".
   */
  clip(canvas) {
    if (!this.active) return canvas;
    const g = ctx2d(canvas);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(this.canvas, 0, 0);
    g.globalCompositeOperation = 'source-over';
    return canvas;
  }

  /** Rect that operations should touch: selection bounds, or the whole doc. */
  opBounds() {
    const b = this.active ? this.getBounds() : null;
    return b || { x: 0, y: 0, w: this.width, h: this.height };
  }
}

/* ======================================================== free helpers === */

/** Gaussian-ish feather via the canvas blur filter (hardware accelerated). */
function featherCanvas(canvas, radius) {
  const r = Math.max(0.1, radius);
  const tmp = createCanvas(canvas.width, canvas.height);
  const tg = ctx2d(tmp);
  tg.filter = `blur(${r}px)`;
  tg.drawImage(canvas, 0, 0);
  tg.filter = 'none';
  const g = ctx2d(canvas);
  g.globalCompositeOperation = 'copy';
  g.drawImage(tmp, 0, 0);
  g.globalCompositeOperation = 'source-over';
}

/**
 * Separable morphological dilate/erode on the alpha channel.
 * Two 1D passes with a running window — O(w*h), independent of radius.
 */
function morphAlpha(canvas, radius, op = 'dilate') {
  const w = canvas.width;
  const h = canvas.height;
  const g = ctx2d(canvas);
  const img = g.getImageData(0, 0, w, h);
  const src = new Uint8ClampedArray(w * h);
  for (let i = 0, p = 3; i < w * h; i++, p += 4) src[i] = img.data[p];

  const mid = new Uint8ClampedArray(w * h);
  const out = new Uint8ClampedArray(w * h);
  const pick = op === 'dilate' ? Math.max : Math.min;
  const seed = op === 'dilate' ? 0 : 255;

  // horizontal
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = seed;
      const from = Math.max(0, x - radius);
      const to = Math.min(w - 1, x + radius);
      for (let k = from; k <= to; k++) acc = pick(acc, src[row + k]);
      mid[row + x] = acc;
    }
  }
  // vertical
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let acc = seed;
      const from = Math.max(0, y - radius);
      const to = Math.min(h - 1, y + radius);
      for (let k = from; k <= to; k++) acc = pick(acc, mid[k * w + x]);
      out[y * w + x] = acc;
    }
  }

  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    img.data[p] = 255;
    img.data[p + 1] = 255;
    img.data[p + 2] = 255;
    img.data[p + 3] = out[i];
  }
  g.putImageData(img, 0, 0);
}

/**
 * Boundary extraction: emit unit segments wherever a selected pixel touches an
 * unselected one. Cheap, exact, and produces the classic crisp GIMP ants.
 */
function buildOutline(alpha, w, h) {
  const path = new Path2D();
  const sel = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : alpha[y * w + x] >= 128 ? 1 : 0);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!sel(x, y)) continue;
      if (!sel(x, y - 1)) { path.moveTo(x, y); path.lineTo(x + 1, y); }
      if (!sel(x, y + 1)) { path.moveTo(x, y + 1); path.lineTo(x + 1, y + 1); }
      if (!sel(x - 1, y)) { path.moveTo(x, y); path.lineTo(x, y + 1); }
      if (!sel(x + 1, y)) { path.moveTo(x + 1, y); path.lineTo(x + 1, y + 1); }
    }
  }
  return path;
}

/**
 * Flood-fill / global colour match producing a selection mask.
 *
 * @param {ImageData} img source pixels
 * @param {number} sx seed x (ignored when `global`)
 * @param {number} sy seed y
 * @param {object} opts { tolerance 0..255, contiguous, sampleAlpha, antialias }
 * @returns {HTMLCanvasElement} mask canvas (white, alpha = coverage)
 */
function magicWandMask(img, sx, sy, opts = {}) {
  const { width: w, height: h, data } = img;
  const tolerance = clamp(opts.tolerance ?? 32, 0, 255);
  const contiguous = opts.contiguous !== false;
  const antialias = opts.antialias !== false;

  const si = (Math.floor(sy) * w + Math.floor(sx)) * 4;
  const sr = data[si];
  const sg = data[si + 1];
  const sb = data[si + 2];
  const sa = data[si + 3];

  const out = createCanvas(w, h);
  const og = ctx2d(out);
  const dst = og.createImageData(w, h);
  const dd = dst.data;

  // Squared-distance in RGBA, normalised so `tolerance` behaves like GIMP's.
  const maxDist = tolerance * tolerance * 4;
  const diff = (i) => {
    const dr = data[i] - sr;
    const dg = data[i + 1] - sg;
    const db = data[i + 2] - sb;
    const da = data[i + 3] - sa;
    return dr * dr + dg * dg + db * db + da * da;
  };

  const coverage = (i) => {
    const d = diff(i);
    if (d > maxDist) return 0;
    if (!antialias || maxDist === 0) return 255;
    // Soft ramp over the last 25% of the tolerance band.
    const t = Math.sqrt(d / maxDist);
    return t < 0.75 ? 255 : Math.round(255 * (1 - (t - 0.75) / 0.25));
  };

  if (!contiguous) {
    for (let p = 0, i = 0; p < w * h; p++, i += 4) {
      const c = coverage(i);
      if (c) {
        dd[i] = 255; dd[i + 1] = 255; dd[i + 2] = 255; dd[i + 3] = c;
      }
    }
  } else {
    const seen = new Uint8Array(w * h);
    // Explicit stack instead of recursion: a full-image fill is ~1e6 deep.
    const stack = new Int32Array(w * h);
    let top = 0;
    const start = Math.floor(sy) * w + Math.floor(sx);
    stack[top++] = start;
    seen[start] = 1;
    while (top > 0) {
      const p = stack[--top];
      const i = p * 4;
      const c = coverage(i);
      if (!c) continue;
      dd[i] = 255; dd[i + 1] = 255; dd[i + 2] = 255; dd[i + 3] = c;
      const x = p % w;
      const y = (p - x) / w;
      if (x > 0 && !seen[p - 1]) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < w - 1 && !seen[p + 1]) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && !seen[p - w]) { seen[p - w] = 1; stack[top++] = p - w; }
      if (y < h - 1 && !seen[p + w]) { seen[p + w] = 1; stack[top++] = p + w; }
    }
  }

  og.putImageData(dst, 0, 0);
  return out;
}

/* =================================================================== HISTORY */

/**
 * Undo / redo.
 *
 * Two kinds of entries, chosen by cost:
 *
 *  - "pixels" — the common case. Stores only the ImageData of the dirty
 *    rectangle, before and after. A brush stroke in one corner of a 4K canvas
 *    costs a few KB, not 32 MB.
 *  - "state" — structural changes (add/delete/reorder/merge, canvas resize).
 *    Stores a full clone of the layer stack, because there is no small diff.
 *
 * Entries carry a `bytes` estimate so the stack can be trimmed against a
 * budget instead of a naive step count; one 4K state snapshot is worth
 * hundreds of brush strokes.
 */

const DEFAULT_BUDGET = 320 * 1024 * 1024; // 320 MB of undo data
const MAX_ENTRIES = 120;

class History {
  constructor(doc, opts = {}) {
    this.doc = doc;
    this.entries = [];
    this.index = -1;              // index of the last *applied* entry
    this.budget = opts.budget || DEFAULT_BUDGET;
    this.bytes = 0;
    this.listeners = new Set();
    this._stroke = null;
    this._scratch = null;
    this.baseLabel = 'Imagen original';
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn(this);
  }

  get canUndo() { return this.index >= 0; }
  get canRedo() { return this.index < this.entries.length - 1; }
  get undoLabel() { return this.canUndo ? this.entries[this.index].label : null; }
  get redoLabel() { return this.canRedo ? this.entries[this.index + 1].label : null; }

  clear() {
    this.entries = [];
    this.index = -1;
    this.bytes = 0;
    this._stroke = null;
    this.emit();
  }

  /* --------------------------------------------------------- push/apply -- */

  push(entry) {
    // Anything that was undone is now unreachable.
    if (this.index < this.entries.length - 1) {
      const dropped = this.entries.splice(this.index + 1);
      for (const e of dropped) this.bytes -= e.bytes || 0;
    }
    entry.id = entry.id || uid('h');
    entry.bytes = entry.bytes || 0;
    this.entries.push(entry);
    this.bytes += entry.bytes;
    this.index = this.entries.length - 1;
    this.trim();
    this.emit();
    return entry;
  }

  trim() {
    while (
      this.entries.length > 1 &&
      (this.bytes > this.budget || this.entries.length > MAX_ENTRIES) &&
      this.index > 0
    ) {
      const gone = this.entries.shift();
      this.bytes -= gone.bytes || 0;
      this.index -= 1;
    }
  }

  undo() {
    if (!this.canUndo) return false;
    const entry = this.entries[this.index];
    entry.undo();
    this.index -= 1;
    this.emit();
    return true;
  }

  redo() {
    if (!this.canRedo) return false;
    const entry = this.entries[this.index + 1];
    entry.redo();
    this.index += 1;
    this.emit();
    return true;
  }

  /** Jump to an arbitrary point; `target` is -1 for "original image". */
  goto(target) {
    const clamped = Math.max(-1, Math.min(this.entries.length - 1, target));
    while (this.index > clamped) {
      this.entries[this.index].undo();
      this.index -= 1;
    }
    while (this.index < clamped) {
      this.entries[this.index + 1].redo();
      this.index += 1;
    }
    this.emit();
    return true;
  }

  /* ------------------------------------------------------ pixel entries -- */

  /** Read a rect out of a canvas as ImageData (or null when the rect is empty). */
  grab(canvas, r) {
    const rr = rectAlign(r, canvas.width, canvas.height);
    if (!rr) return null;
    return { rect: rr, data: ctx2d(canvas).getImageData(rr.x, rr.y, rr.w, rr.h) };
  }

  /**
   * Record a pixel change whose rect is known up front.
   * @param {object} p { layer, targetKey:'canvas'|'mask', before: grab(), label }
   */
  pushPixels({ layer, targetKey = 'canvas', before, label = 'Editar píxeles', icon = 'i-brush' }) {
    if (!before) return null;
    const { rect } = before;
    const target = layer[targetKey];
    if (!target) return null;
    const after = ctx2d(target).getImageData(rect.x, rect.y, rect.w, rect.h);

    const doc = this.doc;
    const apply = (img) => {
      const lay = doc.findLayer(layer.id) || layer;
      const canvas = lay[targetKey];
      if (!canvas) return;
      ctx2d(canvas).putImageData(img, rect.x, rect.y);
      lay.thumbDirty = true;
      doc.invalidate(rect);
    };

    return this.push({
      label,
      icon,
      kind: 'pixels',
      bytes: before.data.data.length + after.data.length,
      undo: () => apply(before.data),
      redo: () => apply(after),
    });
  }

  /* ----------------------------------------------------- stroke helpers -- */

  /**
   * Snapshot a paint target before a freehand stroke, when the dirty rect is
   * not known until the pointer comes up.
   */
  beginStroke(layer, targetKey = 'canvas') {
    const target = layer[targetKey];
    if (!target) return null;
    if (!this._scratch || this._scratch.width !== target.width || this._scratch.height !== target.height) {
      this._scratch = createCanvas(target.width, target.height);
    }
    const g = ctx2d(this._scratch);
    g.globalCompositeOperation = 'copy';
    g.drawImage(target, 0, 0);
    g.globalCompositeOperation = 'source-over';
    this._stroke = { layer, targetKey };
    return this._stroke;
  }

  endStroke(dirtyRect, label = 'Trazo', icon = 'i-brush') {
    const stroke = this._stroke;
    this._stroke = null;
    if (!stroke || !dirtyRect) return null;
    const { layer, targetKey } = stroke;
    const target = layer[targetKey];
    if (!target) return null;
    const rr = rectAlign(dirtyRect, target.width, target.height, 1);
    if (!rr) return null;

    const before = { rect: rr, data: ctx2d(this._scratch).getImageData(rr.x, rr.y, rr.w, rr.h) };
    return this.pushPixels({ layer, targetKey, before, label, icon });
  }

  cancelStroke() {
    this._stroke = null;
  }

  /* ------------------------------------------------------ state entries -- */

  /**
   * Record a structural change. Call `captureState()` before mutating, then
   * pass the result in.
   */
  pushState(label, beforeState, icon = 'i-layers') {
    const doc = this.doc;
    const afterState = doc.captureState();
    const bytes = estimateState(beforeState) + estimateState(afterState);
    return this.push({
      label,
      icon,
      kind: 'state',
      bytes,
      undo: () => doc.restoreState(beforeState),
      redo: () => doc.restoreState(afterState),
    });
  }

  /** Selection-only change (cheap: one alpha canvas each way). */
  pushSelection(label, beforeSel, icon = 'i-marquee') {
    const doc = this.doc;
    const afterSel = { canvas: cloneCanvas(doc.selection.canvas), active: doc.selection.active };
    const bytes = (beforeSel.canvas.width * beforeSel.canvas.height + afterSel.canvas.width * afterSel.canvas.height) * 4;
    const apply = (snap) => {
      const g = doc.selection.ctx;
      g.globalCompositeOperation = 'copy';
      g.drawImage(snap.canvas, 0, 0);
      g.globalCompositeOperation = 'source-over';
      doc.selection.active = snap.active;
      doc.selection.invalidate();
      doc.emit('selection');
      doc.invalidate();
    };
    return this.push({
      label,
      icon,
      kind: 'selection',
      bytes,
      undo: () => apply(beforeSel),
      redo: () => apply(afterSel),
    });
  }

  captureSelection() {
    return { canvas: cloneCanvas(this.doc.selection.canvas), active: this.doc.selection.active };
  }
}

function estimateState(state) {
  if (!state || !state.layers) return 0;
  let bytes = 0;
  const walk = (list) => {
    for (const l of list) {
      if (l.canvas) bytes += l.canvas.width * l.canvas.height * 4;
      if (l.mask) bytes += l.mask.width * l.mask.height * 4;
      if (l.children) walk(l.children);
    }
  };
  walk(state.layers);
  return bytes;
}

/* ================================================================ COMPOSITOR */

/**
 * Layer compositing.
 *
 * Turns a layer tree into one RGBA bitmap. Three things make this non-trivial
 * and all three are implemented here:
 *
 *   masks       — destination-in with the layer's greyscale mask
 *   clipping    — a run of layers above a base is drawn into a scratch buffer
 *                 and then cut to the base's alpha (Photoshop semantics)
 *   groups      — composited recursively, then treated as a single layer so
 *                 group opacity/blend apply to the flattened result
 *
 * Every draw is clipped to `area`, so a brush dab repaints a 40px box rather
 * than the whole document.
 */

/* ------------------------------------------------------------ scratch --- */

const pool = [];

function acquire(w, h) {
  for (let i = 0; i < pool.length; i++) {
    if (pool[i].width === w && pool[i].height === h) {
      const c = pool.splice(i, 1)[0];
      return c;
    }
  }
  return createCanvas(w, h);
}

function release(c) {
  if (c && pool.length < 10) pool.push(c);
}

function clearArea(g, area) {
  g.clearRect(area.x, area.y, area.w, area.h);
}

function clipTo(g, area) {
  g.save();
  g.beginPath();
  g.rect(area.x, area.y, area.w, area.h);
  g.clip();
}

/* ------------------------------------------------------------- public --- */

/**
 * @param {object[]} layers top-first layer list
 * @param {CanvasRenderingContext2D} out destination context (document sized)
 * @param {{x,y,w,h}} area region to recompute
 * @param {object} [overlay] live paint preview:
 *        { layerId, canvas, mode: 'source-over'|'destination-out', alpha, targetKey }
 */
function composite(layers, out, area, overlay) {
  const w = out.canvas.width;
  const h = out.canvas.height;
  const region = area || { x: 0, y: 0, w, h };

  clipTo(out, region);
  out.globalCompositeOperation = 'source-over';
  out.globalAlpha = 1;
  clearArea(out, region);
  renderList(layers, out, region, overlay, w, h);
  out.restore();
  out.globalAlpha = 1;
  out.globalCompositeOperation = 'source-over';
}

function renderList(list, g, area, ov, w, h) {
  // Walk bottom-to-top: a clipping layer attaches to the base *below* it.
  const order = [];
  for (let i = list.length - 1; i >= 0; i--) order.push(list[i]);

  let i = 0;
  while (i < order.length) {
    const base = order[i];
    const clipped = [];
    let j = i + 1;
    while (j < order.length && order[j].clipping) {
      clipped.push(order[j]);
      j += 1;
    }
    if (base.visible && base.opacity > 0) {
      drawUnit(base, clipped, g, area, ov, w, h);
    }
    i = j;
  }
}

/** One base layer plus the clipping run stacked on it. */
function drawUnit(base, clipped, g, area, ov, w, h) {
  const baseContent = contentOf(base, area, ov, w, h);
  if (!baseContent) return;

  const visibleClipped = clipped.filter((l) => l.visible && l.opacity > 0);

  if (!visibleClipped.length) {
    g.globalAlpha = base.opacity;
    g.globalCompositeOperation = base.blend || 'source-over';
    g.drawImage(baseContent.canvas, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    baseContent.dispose();
    return;
  }

  const unit = acquire(w, h);
  const ug = ctx2d(unit);
  clipTo(ug, area);
  ug.globalCompositeOperation = 'source-over';
  ug.globalAlpha = 1;
  clearArea(ug, area);
  ug.drawImage(baseContent.canvas, 0, 0);

  for (const layer of visibleClipped) {
    const content = contentOf(layer, area, ov, w, h);
    if (!content) continue;
    ug.globalAlpha = layer.opacity;
    ug.globalCompositeOperation = layer.blend || 'source-over';
    ug.drawImage(content.canvas, 0, 0);
    content.dispose();
  }

  // Cut the whole stack to the base's own alpha.
  ug.globalAlpha = 1;
  ug.globalCompositeOperation = 'destination-in';
  ug.drawImage(baseContent.canvas, 0, 0);
  ug.restore();
  ug.globalCompositeOperation = 'source-over';
  ug.globalAlpha = 1;

  g.globalAlpha = base.opacity;
  g.globalCompositeOperation = base.blend || 'source-over';
  g.drawImage(unit, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';

  baseContent.dispose();
  release(unit);
}

/**
 * The layer's pixels with mask and live overlay resolved.
 * @returns {{canvas: HTMLCanvasElement, dispose: () => void}|null}
 */
function contentOf(layer, area, ov, w, h) {
  const overlay = ov && ov.layerId === layer.id ? ov : null;
  const hasMask = !!(layer.mask && layer.maskEnabled);

  if (isGroup(layer)) {
    if (!layer.children || !layer.children.length) return null;
    const c = acquire(w, h);
    const cg = ctx2d(c);
    clipTo(cg, area);
    clearArea(cg, area);
    renderList(layer.children, cg, area, ov, w, h);
    cg.restore();
    if (hasMask) applyMask(cg, layer, area, overlay);
    return { canvas: c, dispose: () => release(c) };
  }

  if (!layer.canvas) return null;

  const overlayPaintsPixels = overlay && overlay.targetKey !== 'mask';
  const overlayPaintsMask = overlay && overlay.targetKey === 'mask';

  if (!hasMask && !overlayPaintsPixels) {
    return { canvas: layer.canvas, dispose: () => {} };
  }

  const c = acquire(w, h);
  const cg = ctx2d(c);
  clipTo(cg, area);
  clearArea(cg, area);
  cg.drawImage(layer.canvas, 0, 0);

  if (overlayPaintsPixels) {
    cg.globalAlpha = overlay.alpha ?? 1;
    cg.globalCompositeOperation = overlay.mode || 'source-over';
    cg.drawImage(overlay.canvas, 0, 0);
    cg.globalAlpha = 1;
    cg.globalCompositeOperation = 'source-over';
  }
  cg.restore();

  if (hasMask) applyMask(cg, layer, area, overlayPaintsMask ? overlay : null);

  return { canvas: c, dispose: () => release(c) };
}

/**
 * Clip the content to the layer's mask.
 *
 * The mask is greyscale, so it is converted to alpha first (see
 * `luminanceToAlpha`) — clipping with the raw mask would key off its alpha
 * channel, which is opaque everywhere and would therefore hide nothing.
 */
function applyMask(cg, layer, area, overlay) {
  clipTo(cg, area);
  cg.globalCompositeOperation = 'destination-in';

  if (overlay) {
    // A live mask stroke has to be merged in greyscale space *before* the
    // luminance conversion, or a black dab would read as "fully opaque".
    const w = cg.canvas.width;
    const h = cg.canvas.height;
    const grey = acquire(w, h);
    const gg = ctx2d(grey);
    clipTo(gg, area);
    clearArea(gg, area);
    gg.drawImage(layer.mask, 0, 0);
    gg.globalAlpha = overlay.alpha ?? 1;
    gg.globalCompositeOperation = overlay.mode || 'source-over';
    gg.drawImage(overlay.canvas, 0, 0);
    gg.restore();
    gg.globalAlpha = 1;
    gg.globalCompositeOperation = 'source-over';

    const alpha = acquire(w, h);
    luminanceToAlpha(grey, alpha, area);
    cg.drawImage(alpha, 0, 0);
    release(grey);
    release(alpha);
  } else {
    cg.drawImage(maskAlphaCanvas(layer, area), 0, 0);
  }

  cg.restore();
  cg.globalCompositeOperation = 'source-over';
}

/** Flatten a layer tree into a fresh canvas (export, merge, thumbnails). */
function flattenToCanvas(layers, w, h, background) {
  const c = createCanvas(w, h);
  const g = ctx2d(c);
  if (background) {
    g.fillStyle = background;
    g.fillRect(0, 0, w, h);
  }
  composite(layers, g, { x: 0, y: 0, w, h }, null);
  return c;
}

/* ======================================================================= DOC */

/**
 * A document: size, layer tree, selection, history, view state.
 *
 * Layers are stored **top-first** so the array order matches what the Layers
 * panel shows; the compositor walks it in reverse. Groups nest through
 * `children`, which are also top-first.
 */

class Doc {
  constructor(opts = {}) {
    const width = Math.max(1, Math.round(opts.width || 1024));
    const height = Math.max(1, Math.round(opts.height || 1024));

    this.id = uid('doc');
    this.name = opts.name || 'Sin título';
    this.width = width;
    this.height = height;
    this.dpi = opts.dpi || 72;

    this.layers = [];
    this.activeLayerId = null;

    this.selection = new Selection(width, height);
    this.history = new History(this);

    this.canvas = createCanvas(width, height);   // flattened composite
    this.ctx = ctx2d(this.canvas);

    this.view = { zoom: 1, panX: 0, panY: 0, rotation: 0, flipH: false, flipV: false, fitted: false };
    this.guides = { h: [], v: [] };
    this.grid = { size: 32, subdiv: 4, show: false, snap: false };

    this.dirty = null;              // pending composite region
    this.savedId = opts.savedId || null;
    this.modified = false;
    this.overlay = null;            // live paint preview from the active tool

    this._listeners = new Map();

    if (opts.withBackground !== false) {
      const bg = createLayer({
        width, height,
        name: 'Fondo',
        fill: opts.background === 'transparent' ? null : (opts.background || '#ffffff'),
      });
      this.layers.push(bg);
      this.activeLayerId = bg.id;
    }
    this.invalidate();
  }

  /* -------------------------------------------------------------- events -- */

  on(event, fn) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(fn);
    return () => this.off(event, fn);
  }

  off(event, fn) {
    const set = this._listeners.get(event);
    if (set) set.delete(fn);
  }

  emit(event, payload) {
    const set = this._listeners.get(event);
    if (set) for (const fn of [...set]) fn(payload, this);
    const all = this._listeners.get('*');
    if (all) for (const fn of [...all]) fn(event, payload, this);
  }

  /* ------------------------------------------------------- layer lookup -- */

  get activeLayer() {
    return this.findLayer(this.activeLayerId);
  }

  findLayer(id, list = this.layers) {
    for (const layer of list) {
      if (layer.id === id) return layer;
      if (layer.children) {
        const hit = this.findLayer(id, layer.children);
        if (hit) return hit;
      }
    }
    return null;
  }

  /** @returns {{list: object[], index: number, parent: object|null}|null} */
  findSlot(id, list = this.layers, parent = null) {
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return { list, index: i, parent };
      if (list[i].children) {
        const hit = this.findSlot(id, list[i].children, list[i]);
        if (hit) return hit;
      }
    }
    return null;
  }

  /** Flat, display-ordered list. Collapsed groups hide their children. */
  flatLayers(opts = {}) {
    const out = [];
    const walk = (list, depth, parent) => {
      for (const layer of list) {
        out.push({ layer, depth, parent });
        if (layer.children && (opts.all || !layer.collapsed)) {
          walk(layer.children, depth + 1, layer);
        }
      }
    };
    walk(this.layers, 0, null);
    return out;
  }

  /** Every raster layer in the tree, ignoring collapse state. */
  allLayers(list = this.layers, out = []) {
    for (const layer of list) {
      out.push(layer);
      if (layer.children) this.allLayers(layer.children, out);
    }
    return out;
  }

  setActive(id) {
    if (this.activeLayerId === id) return;
    this.activeLayerId = id;
    this.emit('layers');
    this.emit('active');
  }

  /* ------------------------------------------------------ layer editing -- */

  /** Insert above the active layer, inside the same parent. */
  addLayer(layer, opts = {}) {
    const slot = this.activeLayerId ? this.findSlot(this.activeLayerId) : null;
    if (opts.intoGroup && slot && isGroup(slot.list[slot.index])) {
      slot.list[slot.index].children.unshift(layer);
    } else if (slot) {
      slot.list.splice(opts.below ? slot.index + 1 : slot.index, 0, layer);
    } else {
      this.layers.unshift(layer);
    }
    if (opts.activate !== false) this.activeLayerId = layer.id;
    this.emit('layers');
    this.invalidate();
    this.touch();
    return layer;
  }

  newLayer(name, opts = {}) {
    const layer = createLayer({ width: this.width, height: this.height, name, ...opts });
    return this.addLayer(layer, opts);
  }

  newGroup(name = 'Grupo') {
    return this.addLayer(createGroup(name));
  }

  removeLayer(id) {
    const slot = this.findSlot(id);
    if (!slot) return false;
    // Never leave a document with zero layers.
    if (this.layers.length === 1 && slot.list === this.layers) return false;
    slot.list.splice(slot.index, 1);
    if (this.activeLayerId === id) {
      const next = slot.list[Math.min(slot.index, slot.list.length - 1)] || slot.parent || this.layers[0];
      this.activeLayerId = next ? next.id : null;
    }
    this.emit('layers');
    this.invalidate();
    this.touch();
    return true;
  }

  duplicateLayer(id) {
    const slot = this.findSlot(id);
    if (!slot) return null;
    const copy = duplicateLayer(slot.list[slot.index]);
    slot.list.splice(slot.index, 0, copy);
    this.activeLayerId = copy.id;
    this.emit('layers');
    this.invalidate();
    this.touch();
    return copy;
  }

  /** dir: -1 up (towards the front), +1 down. */
  moveLayer(id, dir) {
    const slot = this.findSlot(id);
    if (!slot) return false;
    const to = slot.index + dir;
    if (to < 0 || to >= slot.list.length) return false;
    const [layer] = slot.list.splice(slot.index, 1);
    slot.list.splice(to, 0, layer);
    this.emit('layers');
    this.invalidate();
    this.touch();
    return true;
  }

  /** Drag-and-drop reorder: move `id` to `index` inside `targetParent`. */
  reorderLayer(id, targetParent, index) {
    const slot = this.findSlot(id);
    if (!slot) return false;
    const layer = slot.list[slot.index];
    // Refuse to drop a group inside itself.
    if (isGroup(layer) && targetParent && this.findLayer(targetParent.id, layer.children || [])) return false;
    if (layer === targetParent) return false;

    slot.list.splice(slot.index, 1);
    const destList = targetParent ? targetParent.children : this.layers;
    let at = clamp(index, 0, destList.length);
    if (slot.list === destList && slot.index < at) at -= 1;
    destList.splice(at, 0, layer);
    this.emit('layers');
    this.invalidate();
    this.touch();
    return true;
  }

  mergeDown(id) {
    const slot = this.findSlot(id);
    if (!slot || slot.index >= slot.list.length - 1) return false;
    const top = slot.list[slot.index];
    const bottom = slot.list[slot.index + 1];

    const merged = flattenToCanvas([top, bottom], this.width, this.height);
    const target = bottom.canvas ? bottom : createLayer({ width: this.width, height: this.height });
    target.canvas = merged;
    target.mask = null;
    target.opacity = 1;
    target.blend = 'source-over';
    target.visible = true;
    target.children = null;
    target.type = LAYER_TYPES.RASTER;
    target.text = null;
    target.thumbDirty = true;

    slot.list.splice(slot.index, 2, target);
    this.activeLayerId = target.id;
    this.emit('layers');
    this.invalidate();
    this.touch();
    return true;
  }

  mergeVisible() {
    const visible = this.layers.filter((l) => l.visible);
    if (visible.length < 2) return false;
    const merged = flattenToCanvas(visible, this.width, this.height);
    const layer = createLayer({ width: this.width, height: this.height, name: 'Visible fusionado' });
    layer.canvas = merged;
    const rest = this.layers.filter((l) => !l.visible);
    this.layers = [layer, ...rest];
    this.activeLayerId = layer.id;
    this.emit('layers');
    this.invalidate();
    this.touch();
    return true;
  }

  flattenImage(background = '#ffffff') {
    const merged = flattenToCanvas(this.layers, this.width, this.height, background);
    const layer = createLayer({ width: this.width, height: this.height, name: 'Fondo' });
    layer.canvas = merged;
    this.layers = [layer];
    this.activeLayerId = layer.id;
    this.emit('layers');
    this.invalidate();
    this.touch();
    return true;
  }

  /** Wrap the given layers (default: active) into a new group. */
  groupLayers(ids) {
    const list = ids && ids.length ? ids : [this.activeLayerId];
    const slots = list.map((id) => this.findSlot(id)).filter(Boolean);
    if (!slots.length) return null;
    const parentList = slots[0].list;
    const layers = slots.filter((s) => s.list === parentList).map((s) => s.list[s.index]);
    const at = Math.min(...slots.filter((s) => s.list === parentList).map((s) => s.index));
    for (const layer of layers) {
      const i = parentList.indexOf(layer);
      if (i >= 0) parentList.splice(i, 1);
    }
    const group = createGroup('Grupo');
    group.children = layers;
    parentList.splice(Math.min(at, parentList.length), 0, group);
    this.activeLayerId = group.id;
    this.emit('layers');
    this.invalidate();
    this.touch();
    return group;
  }

  ungroup(id) {
    const slot = this.findSlot(id);
    if (!slot) return false;
    const group = slot.list[slot.index];
    if (!isGroup(group)) return false;
    slot.list.splice(slot.index, 1, ...(group.children || []));
    this.activeLayerId = (group.children && group.children[0] && group.children[0].id) || this.layers[0]?.id;
    this.emit('layers');
    this.invalidate();
    this.touch();
    return true;
  }

  /* ------------------------------------------------------------- canvas -- */

  /** Change the canvas size without scaling pixels. */
  resizeCanvas(w, h, anchor = 'center') {
    const nw = Math.max(1, Math.round(w));
    const nh = Math.max(1, Math.round(h));
    const dx = anchorOffset(anchor, 'x', nw - this.width);
    const dy = anchorOffset(anchor, 'y', nh - this.height);
    for (const layer of this.layers) resizeLayerCanvas(layer, nw, nh, dx, dy, false);
    this.width = nw;
    this.height = nh;
    this.canvas = createCanvas(nw, nh);
    this.ctx = ctx2d(this.canvas);
    this.selection.resize(nw, nh);
    this.view.fitted = false;
    this.emit('resize');
    this.emit('layers');
    this.invalidate();
    this.touch();
  }

  /** Scale the whole image. */
  scaleImage(w, h, smooth = true) {
    const nw = Math.max(1, Math.round(w));
    const nh = Math.max(1, Math.round(h));
    const scaleOne = (layer) => {
      if (layer.canvas) {
        const next = createCanvas(nw, nh);
        const g = ctx2d(next);
        g.imageSmoothingEnabled = smooth;
        g.imageSmoothingQuality = 'high';
        if (smooth) drawScaled(g, layer.canvas, nw, nh);
        else g.drawImage(layer.canvas, 0, 0, nw, nh);
        layer.canvas = next;
      }
      if (layer.mask) {
        const next = createCanvas(nw, nh);
        const g = ctx2d(next);
        g.imageSmoothingEnabled = smooth;
        g.drawImage(layer.mask, 0, 0, nw, nh);
        layer.mask = next;
      }
      layer.thumbDirty = true;
      if (layer.children) layer.children.forEach(scaleOne);
    };
    this.layers.forEach(scaleOne);

    const selNext = createCanvas(nw, nh);
    ctx2d(selNext).drawImage(this.selection.canvas, 0, 0, nw, nh);
    this.width = nw;
    this.height = nh;
    this.canvas = createCanvas(nw, nh);
    this.ctx = ctx2d(this.canvas);
    this.selection.width = nw;
    this.selection.height = nh;
    this.selection.canvas = selNext;
    this.selection.ctx = ctx2d(selNext);
    this.selection.invalidate();
    this.view.fitted = false;
    this.emit('resize');
    this.emit('layers');
    this.invalidate();
    this.touch();
  }

  crop(r) {
    const rr = rectAlign(r, this.width, this.height);
    if (!rr) return false;
    const cropOne = (layer) => {
      if (layer.canvas) {
        const next = createCanvas(rr.w, rr.h);
        ctx2d(next).drawImage(layer.canvas, -rr.x, -rr.y);
        layer.canvas = next;
      }
      if (layer.mask) {
        const next = createCanvas(rr.w, rr.h);
        ctx2d(next).drawImage(layer.mask, -rr.x, -rr.y);
        layer.mask = next;
      }
      layer.thumbDirty = true;
      if (layer.children) layer.children.forEach(cropOne);
    };
    this.layers.forEach(cropOne);
    this.width = rr.w;
    this.height = rr.h;
    this.canvas = createCanvas(rr.w, rr.h);
    this.ctx = ctx2d(this.canvas);
    this.selection.resize(rr.w, rr.h);
    this.selection.clear();
    this.view.fitted = false;
    this.emit('resize');
    this.emit('layers');
    this.invalidate();
    this.touch();
    return true;
  }

  /** angle: 90 | 180 | 270 (clockwise degrees) */
  rotateImage(angle) {
    const swap = angle === 90 || angle === 270;
    const nw = swap ? this.height : this.width;
    const nh = swap ? this.width : this.height;
    const rotateOne = (canvas) => {
      const next = createCanvas(nw, nh);
      const g = ctx2d(next);
      g.save();
      if (angle === 90) { g.translate(nw, 0); g.rotate(Math.PI / 2); }
      else if (angle === 180) { g.translate(nw, nh); g.rotate(Math.PI); }
      else if (angle === 270) { g.translate(0, nh); g.rotate(-Math.PI / 2); }
      g.drawImage(canvas, 0, 0);
      g.restore();
      return next;
    };
    const walk = (layer) => {
      if (layer.canvas) layer.canvas = rotateOne(layer.canvas);
      if (layer.mask) layer.mask = rotateOne(layer.mask);
      layer.thumbDirty = true;
      if (layer.children) layer.children.forEach(walk);
    };
    this.layers.forEach(walk);
    this.selection.canvas = rotateOne(this.selection.canvas);
    this.selection.ctx = ctx2d(this.selection.canvas);
    this.selection.width = nw;
    this.selection.height = nh;
    this.selection.invalidate();
    this.width = nw;
    this.height = nh;
    this.canvas = createCanvas(nw, nh);
    this.ctx = ctx2d(this.canvas);
    this.view.fitted = false;
    this.emit('resize');
    this.emit('layers');
    this.invalidate();
    this.touch();
  }

  flipImage(axis = 'h') {
    const flipOne = (canvas) => {
      const next = createCanvas(canvas.width, canvas.height);
      const g = ctx2d(next);
      g.save();
      if (axis === 'h') { g.translate(canvas.width, 0); g.scale(-1, 1); }
      else { g.translate(0, canvas.height); g.scale(1, -1); }
      g.drawImage(canvas, 0, 0);
      g.restore();
      return next;
    };
    const walk = (layer) => {
      if (layer.canvas) layer.canvas = flipOne(layer.canvas);
      if (layer.mask) layer.mask = flipOne(layer.mask);
      layer.thumbDirty = true;
      if (layer.children) layer.children.forEach(walk);
    };
    this.layers.forEach(walk);
    this.selection.canvas = flipOne(this.selection.canvas);
    this.selection.ctx = ctx2d(this.selection.canvas);
    this.selection.invalidate();
    this.emit('layers');
    this.invalidate();
    this.touch();
  }

  /* --------------------------------------------------------- rendering -- */

  invalidate(r) {
    if (!r) this.dirty = { x: 0, y: 0, w: this.width, h: this.height };
    else this.dirty = rectUnion(this.dirty, r);
    this.emit('dirty', this.dirty);
  }

  /** Recomposite the pending dirty region. Cheap when nothing changed. */
  render(force = false) {
    if (!force && !this.dirty) return false;
    const area = rectAlign(force ? null : this.dirty, this.width, this.height, 1)
      || { x: 0, y: 0, w: this.width, h: this.height };
    composite(this.layers, this.ctx, area, this.overlay);
    this.dirty = null;
    this.emit('render', area);
    return true;
  }

  /** Flattened copy for export / thumbnails. */
  flatten(background) {
    return flattenToCanvas(this.layers, this.width, this.height, background);
  }

  thumbnail(maxW = 160, maxH = 120) {
    const ratio = this.width / this.height;
    let w = maxW;
    let h = Math.round(maxW / ratio);
    if (h > maxH) { h = maxH; w = Math.round(maxH * ratio); }
    const c = createCanvas(Math.max(1, w), Math.max(1, h));
    this.render(true);
    drawScaled(ctx2d(c), this.canvas, c.width, c.height);
    return c;
  }

  /* ------------------------------------------------------------- state -- */

  captureState() {
    return {
      width: this.width,
      height: this.height,
      activeLayerId: this.activeLayerId,
      layers: this.layers.map(snapshotLayer),
    };
  }

  restoreState(state) {
    const sizeChanged = state.width !== this.width || state.height !== this.height;
    this.width = state.width;
    this.height = state.height;
    this.layers = state.layers.map(snapshotLayer);
    this.activeLayerId = state.activeLayerId;
    if (sizeChanged) {
      this.canvas = createCanvas(this.width, this.height);
      this.ctx = ctx2d(this.canvas);
      this.selection.resize(this.width, this.height);
      this.emit('resize');
    }
    this.emit('layers');
    this.invalidate();
    this.touch();
  }

  touch() {
    this.modified = true;
    this.emit('modified');
  }

  /* ------------------------------------------------------------ helpers -- */

  /** Rect that an operation should act on: the selection, else everything. */
  opBounds() {
    return this.selection.opBounds();
  }

  /** Guard used by every destructive tool. */
  canEditActive() {
    const layer = this.activeLayer;
    if (!layer) return { ok: false, reason: 'No hay ninguna capa activa.' };
    if (layer.locked) return { ok: false, reason: `La capa "${layer.name}" está bloqueada.` };
    if (isGroup(layer) && !layer.editingMask) {
      return { ok: false, reason: 'Los grupos no se pueden pintar. Selecciona una capa dentro del grupo.' };
    }
    if (!layer.visible) return { ok: false, reason: `La capa "${layer.name}" está oculta.` };
    return { ok: true, layer };
  }
}

function anchorOffset(anchor, axis, delta) {
  const map = {
    'top-left': [0, 0], top: [0.5, 0], 'top-right': [1, 0],
    left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
    'bottom-left': [0, 1], bottom: [0.5, 1], 'bottom-right': [1, 1],
  };
  const f = map[anchor] || map.center;
  return Math.round(delta * (axis === 'x' ? f[0] : f[1]));
}

/* ===================================================================== STATE */

/**
 * Application state.
 *
 * One mutable singleton (`app`) plus a tiny event bus. UI modules subscribe;
 * tools and commands mutate. Nothing here imports UI, so the dependency graph
 * stays one-directional: main.js wires UI onto state, never the other way.
 */

const STORAGE_KEY = 'veladura.settings.v1';

class Bus {
  constructor() { this.map = new Map(); }
  on(event, fn) {
    if (!this.map.has(event)) this.map.set(event, new Set());
    this.map.get(event).add(fn);
    return () => this.off(event, fn);
  }
  off(event, fn) { const s = this.map.get(event); if (s) s.delete(fn); }
  emit(event, payload) {
    const s = this.map.get(event);
    if (s) for (const fn of [...s]) {
      try { fn(payload); } catch (err) { console.error(`[bus:${event}]`, err); }
    }
  }
}

const app = {
  bus: new Bus(),

  docs: [],
  activeDocId: null,

  fg: BLACK,
  bg: WHITE,
  recentColors: [],

  toolId: 'brush',
  toolOptions: {},          // toolId -> option bag
  tools: new Map(),         // toolId -> tool definition (filled by tools/index.js)

  palettes: [],
  gradients: [],
  activeGradient: 'fg-bg',

  clipboard: null,          // { canvas, width, height }

  settings: {
    showRulers: true,
    showGrid: false,
    snapGrid: false,
    showGuides: true,
    snapGuides: true,
    brushCursor: true,
    highQualityZoom: true,
    checkerSize: 8,
    historyBudgetMB: 320,
    autosave: false,
    pixelGridAt: 900,       // zoom % above which the pixel grid appears
  },

  /* ------------------------------------------------------------ documents */

  get doc() {
    return this.docs.find((d) => d.id === this.activeDocId) || null;
  },

  addDoc(doc) {
    this.docs.push(doc);
    this.activeDocId = doc.id;
    doc.on('*', (event, payload) => this.bus.emit(`doc:${event}`, { doc, payload }));
    this.bus.emit('docs', this.docs);
    this.bus.emit('doc', doc);
    return doc;
  },

  newDoc(opts) {
    return this.addDoc(new Doc(opts));
  },

  setActiveDoc(id) {
    if (this.activeDocId === id) return;
    const doc = this.docs.find((d) => d.id === id);
    if (!doc) return;
    this.activeDocId = id;
    this.bus.emit('docs', this.docs);
    this.bus.emit('doc', doc);
  },

  closeDoc(id) {
    const i = this.docs.findIndex((d) => d.id === id);
    if (i < 0) return false;
    this.docs.splice(i, 1);
    if (this.activeDocId === id) {
      const next = this.docs[Math.min(i, this.docs.length - 1)];
      this.activeDocId = next ? next.id : null;
    }
    this.bus.emit('docs', this.docs);
    this.bus.emit('doc', this.doc);
    return true;
  },

  /* --------------------------------------------------------------- tools */

  registerTool(tool) {
    this.tools.set(tool.id, tool);
    if (!this.toolOptions[tool.id]) {
      this.toolOptions[tool.id] = { ...(tool.defaults || {}) };
    }
    return tool;
  },

  get tool() {
    return this.tools.get(this.toolId) || null;
  },

  setTool(id) {
    if (!this.tools.has(id) || this.toolId === id) return;
    const previous = this.tool;
    if (previous && previous.onDeactivate) previous.onDeactivate(this);
    this.toolId = id;
    const next = this.tool;
    if (next && next.onActivate) next.onActivate(this);
    this.bus.emit('tool', next);
  },

  /** Option bag for a tool (defaults to the active one). */
  opts(toolId = this.toolId) {
    if (!this.toolOptions[toolId]) {
      const tool = this.tools.get(toolId);
      this.toolOptions[toolId] = { ...(tool && tool.defaults ? tool.defaults : {}) };
    }
    return this.toolOptions[toolId];
  },

  setOpt(key, value, toolId = this.toolId) {
    this.opts(toolId)[key] = value;
    this.bus.emit('toolopt', { toolId, key, value });
    this.saveSettings();
  },

  /* -------------------------------------------------------------- colors */

  setFg(color) {
    const c = parseColor(color);
    if (!c) return;
    this.fg = c;
    this.pushRecent(c);
    this.bus.emit('color', { fg: this.fg, bg: this.bg });
  },

  setBg(color) {
    const c = parseColor(color);
    if (!c) return;
    this.bg = c;
    this.bus.emit('color', { fg: this.fg, bg: this.bg });
  },

  swapColors() {
    const t = this.fg;
    this.fg = this.bg;
    this.bg = t;
    this.bus.emit('color', { fg: this.fg, bg: this.bg });
  },

  resetColors() {
    this.fg = BLACK;
    this.bg = WHITE;
    this.bus.emit('color', { fg: this.fg, bg: this.bg });
  },

  pushRecent(c) {
    const hex = toHex(c);
    this.recentColors = [hex, ...this.recentColors.filter((h) => h !== hex)].slice(0, 24);
  },

  /* ------------------------------------------------------------ settings */

  set(key, value) {
    this.settings[key] = value;
    this.bus.emit('settings', this.settings);
    this.bus.emit(`settings:${key}`, value);
    this.saveSettings();
  },

  saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        settings: this.settings,
        toolOptions: this.toolOptions,
        fg: toHex(this.fg),
        bg: toHex(this.bg),
        toolId: this.toolId,
        recentColors: this.recentColors,
        activeGradient: this.activeGradient,
      }));
    } catch { /* private mode / quota — settings are a convenience, not state */ }
  },

  loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      Object.assign(this.settings, saved.settings || {});
      // Tool options are merged per tool so new options keep their defaults.
      for (const [id, bag] of Object.entries(saved.toolOptions || {})) {
        this.toolOptions[id] = { ...(this.toolOptions[id] || {}), ...bag };
      }
      if (saved.fg) this.fg = parseColor(saved.fg) || this.fg;
      if (saved.bg) this.bg = parseColor(saved.bg) || this.bg;
      if (Array.isArray(saved.recentColors)) this.recentColors = saved.recentColors.slice(0, 24);
      if (saved.activeGradient) this.activeGradient = saved.activeGradient;
      if (saved.toolId) this._restoreToolId = saved.toolId;
    } catch { /* corrupt settings must never block startup */ }
  },

  /* ------------------------------------------------------------- status */

  status(message, kind = '') {
    this.bus.emit('status', { message, kind });
  },
};

/**
 * Snap a point to guides and the grid, honouring the user's snap settings.
 * Lives here rather than in the view because tools need it and the view sits
 * above them in the dependency order.
 */
function snapToGuides(doc, x, y, threshold = 6) {
  let sx = x;
  let sy = y;
  const t = threshold / doc.view.zoom;
  if (app.settings.snapGuides) {
    for (const gy of doc.guides.h) if (Math.abs(y - gy) < t) sy = gy;
    for (const gx of doc.guides.v) if (Math.abs(x - gx) < t) sx = gx;
  }
  if (app.settings.snapGrid && doc.grid.size) {
    const s = doc.grid.size;
    if (Math.abs(x - Math.round(x / s) * s) < t) sx = Math.round(x / s) * s;
    if (Math.abs(y - Math.round(y / s) * s) < t) sy = Math.round(y / s) * s;
  }
  return { x: clamp(sx, -1e6, 1e6), y: clamp(sy, -1e6, 1e6) };
}

function zoomClamp(z) {
  return clamp(z, 0.01, 64);
}

/* ================================================================== EXPORTS */

export {
  BLEND_MODES,
  Doc,
  LAYER_TYPES,
  SELECT_MODE,
  addMask,
  app,
  applyLUT,
  baseName,
  bilinear,
  boxBlur,
  canvasToBlob,
  clamp,
  clamp01,
  cloneCanvas,
  cloneImageData,
  convolve,
  createCanvas,
  createLayer,
  ctx2d,
  curveLUT,
  debounce,
  deg2rad,
  downloadBlob,
  drawScaled,
  formatBytes,
  fromHex,
  gaussianBlur,
  grayscaleData,
  histogram,
  hslToRgb,
  hsvToRgb,
  isGroup,
  layerThumbnail,
  loadImage,
  luma,
  magicWandMask,
  makeLUT,
  makeNoise,
  maskThumbnail,
  mixColors,
  modKey,
  parseColor,
  raf,
  readFileAsDataUrl,
  readFileAsText,
  rectAlign,
  rectFromPoints,
  rectUnion,
  removeMask,
  rgb,
  rgbToHsl,
  rgbToHsv,
  roundToStep,
  snapToGuides,
  targetCanvas,
  toCss,
  toHex,
  zoomClamp,
};
