/**
 * Veladura — Los 66 filtros, su registro y su diálogo
 *
 * Secciones (en orden):
 *   adjust
 *   effects
 *   render
 *   texture
 *   index
 */

import { app, applyLUT, bilinear, boxBlur, clamp, clamp01, cloneImageData, convolve, createCanvas, ctx2d, curveLUT, debounce, gaussianBlur, grayscaleData, histogram, hslToRgb, luma, makeLUT, makeNoise, mixColors, parseColor, rectAlign, rgb, rgbToHsl, rgbToHsv, roundToStep } from './core.js';
import { button, checkbox, createCurveWidget, el, err, formRow, openDialog, select as selectCtl, slider, toast } from './ui.js';

/* ==================================================================== ADJUST */

/**
 * Tonal and colour adjustments.
 *
 * Anything expressible as a per-channel curve goes through a 256-entry LUT,
 * which makes a full-resolution preview cheap enough to update on every
 * slider frame.
 */

/* -------------------------------------------------- brightness/contrast -- */

const brightnessContrast = {
  id: 'brightness-contrast',
  name: 'Brillo y contraste',
  group: 'adjust',
  params: [
    { key: 'brightness', label: 'Brillo', type: 'slider', min: -150, max: 150, step: 1, default: 0 },
    { key: 'contrast', label: 'Contraste', type: 'slider', min: -100, max: 100, step: 1, default: 0 },
    { key: 'legacy', label: 'Modo clásico', type: 'check', default: false },
  ],
  apply(img, p) {
    const b = p.brightness / 255;
    const c = p.contrast / 100;
    // The classic formula clips hard; the default one rolls off smoothly.
    const factor = p.legacy ? (259 * (c * 255 + 255)) / (255 * (259 - c * 255)) : Math.tan((c + 1) * Math.PI / 4);
    const lut = makeLUT((v) => (v + b - 0.5) * factor + 0.5);
    return applyLUT(img, lut);
  },
};

/* --------------------------------------------------------------- levels -- */

const levels = {
  id: 'levels',
  name: 'Niveles',
  group: 'adjust',
  widget: 'levels',
  params: [
    { key: 'channel', label: 'Canal', type: 'select', default: 'rgb', options: [
      { value: 'rgb', label: 'RGB' }, { value: 'r', label: 'Rojo' },
      { value: 'g', label: 'Verde' }, { value: 'b', label: 'Azul' },
    ] },
    { key: 'inBlack', label: 'Entrada negro', type: 'slider', min: 0, max: 254, step: 1, default: 0 },
    { key: 'gamma', label: 'Gamma', type: 'slider', min: 0.1, max: 5, step: 0.01, default: 1 },
    { key: 'inWhite', label: 'Entrada blanco', type: 'slider', min: 1, max: 255, step: 1, default: 255 },
    { key: 'outBlack', label: 'Salida negro', type: 'slider', min: 0, max: 255, step: 1, default: 0 },
    { key: 'outWhite', label: 'Salida blanco', type: 'slider', min: 0, max: 255, step: 1, default: 255 },
  ],
  apply(img, p) {
    const lut = levelsLUT(p);
    const identity = makeLUT((v) => v);
    if (p.channel === 'r') return applyLUT(img, lut, identity, identity);
    if (p.channel === 'g') return applyLUT(img, identity, lut, identity);
    if (p.channel === 'b') return applyLUT(img, identity, identity, lut);
    return applyLUT(img, lut);
  },
};

function levelsLUT(p) {
  const inB = p.inBlack / 255;
  const inW = Math.max(p.inWhite / 255, inB + 1e-4);
  const outB = p.outBlack / 255;
  const outW = p.outWhite / 255;
  const gamma = Math.max(0.01, p.gamma);
  return makeLUT((v) => {
    const n = clamp01((v - inB) / (inW - inB));
    return outB + (outW - outB) * n ** (1 / gamma);
  });
}

/* --------------------------------------------------------------- curves -- */

const curves = {
  id: 'curves',
  name: 'Curvas',
  group: 'adjust',
  widget: 'curves',
  params: [
    { key: 'channel', label: 'Canal', type: 'select', default: 'rgb', options: [
      { value: 'rgb', label: 'RGB' }, { value: 'r', label: 'Rojo' },
      { value: 'g', label: 'Verde' }, { value: 'b', label: 'Azul' },
    ] },
    { key: 'points', type: 'hidden', default: { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] } },
  ],
  apply(img, p) {
    const pts = p.points || {};
    const lutRGB = curveLUT(pts.rgb);
    const lutR = curveLUT(pts.r);
    const lutG = curveLUT(pts.g);
    const lutB = curveLUT(pts.b);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = lutRGB[lutR[d[i]]];
      d[i + 1] = lutRGB[lutG[d[i + 1]]];
      d[i + 2] = lutRGB[lutB[d[i + 2]]];
    }
    return img;
  },
};

/* ------------------------------------------------------ hue/saturation --- */

const hueSaturation = {
  id: 'hue-saturation',
  name: 'Tono y saturación',
  group: 'adjust',
  params: [
    { key: 'hue', label: 'Tono', type: 'slider', min: -180, max: 180, step: 1, default: 0, unit: '°' },
    { key: 'saturation', label: 'Saturación', type: 'slider', min: -100, max: 100, step: 1, default: 0 },
    { key: 'lightness', label: 'Luminosidad', type: 'slider', min: -100, max: 100, step: 1, default: 0 },
    { key: 'colorize', label: 'Colorear', type: 'check', default: false },
    { key: 'colorizeHue', label: 'Tono base', type: 'slider', min: 0, max: 360, step: 1, default: 200 },
  ],
  apply(img, p) {
    const dHue = p.hue;
    const sMul = p.saturation >= 0 ? 1 + p.saturation / 100 * 2 : 1 + p.saturation / 100;
    const lAdd = p.lightness / 100;
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      const hsl = rgbToHsl({ r: d[i], g: d[i + 1], b: d[i + 2] });
      let h = p.colorize ? p.colorizeHue : hsl.h + dHue;
      let s = p.colorize ? clamp01(0.5 * sMul) : clamp01(hsl.s * sMul);
      let l = clamp01(hsl.l + lAdd * (lAdd > 0 ? 1 - hsl.l : hsl.l) * 2);
      const out = hslToRgb(h, s, l);
      d[i] = out.r; d[i + 1] = out.g; d[i + 2] = out.b;
    }
    return img;
  },
};

/* ------------------------------------------------------- color balance -- */

const colorBalance = {
  id: 'color-balance',
  name: 'Balance de color',
  group: 'adjust',
  params: [
    { key: 'range', label: 'Rango', type: 'select', default: 'mid', options: [
      { value: 'shadow', label: 'Sombras' }, { value: 'mid', label: 'Medios tonos' }, { value: 'high', label: 'Luces' },
    ] },
    { key: 'cyanRed', label: 'Cian ↔ Rojo', type: 'slider', min: -100, max: 100, step: 1, default: 0 },
    { key: 'magentaGreen', label: 'Magenta ↔ Verde', type: 'slider', min: -100, max: 100, step: 1, default: 0 },
    { key: 'yellowBlue', label: 'Amarillo ↔ Azul', type: 'slider', min: -100, max: 100, step: 1, default: 0 },
    { key: 'preserveLuminosity', label: 'Preservar luminosidad', type: 'check', default: true },
  ],
  apply(img, p) {
    const amt = [p.cyanRed / 100, p.magentaGreen / 100, p.yellowBlue / 100];
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      const before = luma(d[i], d[i + 1], d[i + 2]);
      const l = before / 255;
      // Weight by tonal range so shadows/mids/highlights stay independent.
      let w;
      if (p.range === 'shadow') w = Math.max(0, 1 - l * 1.8);
      else if (p.range === 'high') w = Math.max(0, (l - 0.45) * 1.8);
      else w = 1 - Math.abs(l - 0.5) * 1.8;
      w = clamp01(w);
      for (let k = 0; k < 3; k++) d[i + k] = clamp(d[i + k] + amt[k] * w * 90, 0, 255);
      if (p.preserveLuminosity) {
        const after = luma(d[i], d[i + 1], d[i + 2]);
        if (after > 0) {
          const f = before / after;
          for (let k = 0; k < 3; k++) d[i + k] = clamp(d[i + k] * f, 0, 255);
        }
      }
    }
    return img;
  },
};

/* ------------------------------------------------------------- exposure -- */

const exposure = {
  id: 'exposure',
  name: 'Exposición',
  group: 'adjust',
  params: [
    { key: 'exposure', label: 'Exposición', type: 'slider', min: -4, max: 4, step: 0.05, default: 0, unit: 'EV' },
    { key: 'offset', label: 'Desplazamiento', type: 'slider', min: -0.5, max: 0.5, step: 0.005, default: 0 },
    { key: 'gamma', label: 'Corrección gamma', type: 'slider', min: 0.1, max: 3, step: 0.01, default: 1 },
  ],
  apply(img, p) {
    const mul = 2 ** p.exposure;
    const lut = makeLUT((v) => clamp01((v * mul + p.offset)) ** (1 / Math.max(0.01, p.gamma)));
    return applyLUT(img, lut);
  },
};

/* ------------------------------------------------------------- vibrance -- */

const vibrance = {
  id: 'vibrance',
  name: 'Vibración',
  group: 'adjust',
  params: [
    { key: 'vibrance', label: 'Vibración', type: 'slider', min: -100, max: 100, step: 1, default: 25 },
    { key: 'saturation', label: 'Saturación', type: 'slider', min: -100, max: 100, step: 1, default: 0 },
  ],
  apply(img, p) {
    const vib = p.vibrance / 100;
    const sat = p.saturation / 100;
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      const max = Math.max(d[i], d[i + 1], d[i + 2]);
      const min = Math.min(d[i], d[i + 1], d[i + 2]);
      const s = max === 0 ? 0 : (max - min) / max;
      // Vibrance boosts muted colours the most and leaves saturated ones alone.
      const boost = vib * (1 - s) + sat;
      const l = luma(d[i], d[i + 1], d[i + 2]);
      for (let k = 0; k < 3; k++) d[i + k] = clamp(l + (d[i + k] - l) * (1 + boost), 0, 255);
    }
    return img;
  },
};

/* ---------------------------------------------------------- desaturate --- */

const desaturate = {
  id: 'desaturate',
  name: 'Desaturar',
  group: 'adjust',
  params: [
    { key: 'mode', label: 'Basado en', type: 'select', default: 'luminosity', options: [
      { value: 'luminosity', label: 'Luminosidad (Rec.709)' },
      { value: 'luminance', label: 'Luminancia (Rec.601)' },
      { value: 'average', label: 'Promedio' },
      { value: 'lightness', label: 'Claridad (HSL)' },
      { value: 'max', label: 'Valor máximo' },
    ] },
  ],
  apply(img, p) {
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]; const g = d[i + 1]; const b = d[i + 2];
      let v;
      switch (p.mode) {
        case 'luminance': v = 0.299 * r + 0.587 * g + 0.114 * b; break;
        case 'average': v = (r + g + b) / 3; break;
        case 'lightness': v = (Math.max(r, g, b) + Math.min(r, g, b)) / 2; break;
        case 'max': v = Math.max(r, g, b); break;
        default: v = luma(r, g, b);
      }
      d[i] = v; d[i + 1] = v; d[i + 2] = v;
    }
    return img;
  },
};

/* -------------------------------------------------------------- invert --- */

const invert = {
  id: 'invert',
  name: 'Invertir',
  group: 'adjust',
  params: [],
  instant: true,
  apply(img) {
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = 255 - d[i];
      d[i + 1] = 255 - d[i + 1];
      d[i + 2] = 255 - d[i + 2];
    }
    return img;
  },
};

/* ----------------------------------------------------------- threshold --- */

const threshold = {
  id: 'threshold',
  name: 'Umbral',
  group: 'adjust',
  params: [
    { key: 'level', label: 'Umbral', type: 'slider', min: 0, max: 255, step: 1, default: 128 },
    { key: 'dither', label: 'Tramado Floyd–Steinberg', type: 'check', default: false },
  ],
  apply(img, p) {
    const { width: w, height: h, data: d } = img;
    if (!p.dither) {
      for (let i = 0; i < d.length; i += 4) {
        const v = luma(d[i], d[i + 1], d[i + 2]) >= p.level ? 255 : 0;
        d[i] = v; d[i + 1] = v; d[i + 2] = v;
      }
      return img;
    }
    const gray = new Float32Array(w * h);
    for (let i = 0, k = 0; i < d.length; i += 4, k++) gray[k] = luma(d[i], d[i + 1], d[i + 2]);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const k = y * w + x;
        const old = gray[k];
        const nv = old >= p.level ? 255 : 0;
        const err = old - nv;
        gray[k] = nv;
        if (x + 1 < w) gray[k + 1] += (err * 7) / 16;
        if (y + 1 < h) {
          if (x > 0) gray[k + w - 1] += (err * 3) / 16;
          gray[k + w] += (err * 5) / 16;
          if (x + 1 < w) gray[k + w + 1] += err / 16;
        }
      }
    }
    for (let i = 0, k = 0; i < d.length; i += 4, k++) {
      const v = gray[k] >= 128 ? 255 : 0;
      d[i] = v; d[i + 1] = v; d[i + 2] = v;
    }
    return img;
  },
};

/* ----------------------------------------------------------- posterize --- */

const posterize = {
  id: 'posterize',
  name: 'Posterizar',
  group: 'adjust',
  params: [
    { key: 'levels', label: 'Niveles', type: 'slider', min: 2, max: 64, step: 1, default: 6 },
  ],
  apply(img, p) {
    const n = Math.max(2, p.levels);
    const lut = makeLUT((v) => Math.round(v * (n - 1)) / (n - 1));
    return applyLUT(img, lut);
  },
};

/* ------------------------------------------------------- channel mixer -- */

const channelMixer = {
  id: 'channel-mixer',
  name: 'Mezclador de canales',
  group: 'adjust',
  params: [
    { key: 'output', label: 'Canal de salida', type: 'select', default: 'r', options: [
      { value: 'r', label: 'Rojo' }, { value: 'g', label: 'Verde' }, { value: 'b', label: 'Azul' },
    ] },
    { key: 'fromR', label: 'Rojo', type: 'slider', min: -200, max: 200, step: 1, default: 100, unit: '%' },
    { key: 'fromG', label: 'Verde', type: 'slider', min: -200, max: 200, step: 1, default: 0, unit: '%' },
    { key: 'fromB', label: 'Azul', type: 'slider', min: -200, max: 200, step: 1, default: 0, unit: '%' },
    { key: 'constant', label: 'Constante', type: 'slider', min: -100, max: 100, step: 1, default: 0, unit: '%' },
  ],
  apply(img, p) {
    const k = { r: 0, g: 1, b: 2 }[p.output];
    const fr = p.fromR / 100;
    const fg = p.fromG / 100;
    const fb = p.fromB / 100;
    const c = (p.constant / 100) * 255;
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i + k] = clamp(d[i] * fr + d[i + 1] * fg + d[i + 2] * fb + c, 0, 255);
    }
    return img;
  },
};

/* -------------------------------------------------------- black & white -- */

const blackWhite = {
  id: 'black-white',
  name: 'Blanco y negro',
  group: 'adjust',
  params: [
    { key: 'reds', label: 'Rojos', type: 'slider', min: -200, max: 300, step: 1, default: 40 },
    { key: 'yellows', label: 'Amarillos', type: 'slider', min: -200, max: 300, step: 1, default: 60 },
    { key: 'greens', label: 'Verdes', type: 'slider', min: -200, max: 300, step: 1, default: 40 },
    { key: 'cyans', label: 'Cianes', type: 'slider', min: -200, max: 300, step: 1, default: 60 },
    { key: 'blues', label: 'Azules', type: 'slider', min: -200, max: 300, step: 1, default: 20 },
    { key: 'magentas', label: 'Magentas', type: 'slider', min: -200, max: 300, step: 1, default: 80 },
    { key: 'tint', label: 'Tintar', type: 'check', default: false },
    { key: 'tintColor', label: 'Color del tinte', type: 'color', default: '#c8a165' },
  ],
  apply(img, p) {
    const tint = p.tint ? parseColor(p.tintColor) : null;
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i] / 255; const g = d[i + 1] / 255; const b = d[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const { h } = rgbToHsv({ r: d[i], g: d[i + 1], b: d[i + 2] });
      const chroma = max - min;
      // Split the chroma between the two nearest primaries/secondaries.
      const weights = hueWeights(h);
      const mix =
        (weights.r * p.reds + weights.y * p.yellows + weights.g * p.greens +
         weights.c * p.cyans + weights.b * p.blues + weights.m * p.magentas) / 100;
      let v = (min + chroma * mix) * 255;
      v = clamp(v, 0, 255);
      if (tint) {
        d[i] = clamp((v / 255) * tint.r + (1 - v / 255) * 0, 0, 255);
        d[i + 1] = clamp((v / 255) * tint.g, 0, 255);
        d[i + 2] = clamp((v / 255) * tint.b, 0, 255);
      } else {
        d[i] = v; d[i + 1] = v; d[i + 2] = v;
      }
    }
    return img;
  },
};

function hueWeights(h) {
  const bands = [
    ['r', 0], ['y', 60], ['g', 120], ['c', 180], ['b', 240], ['m', 300],
  ];
  const out = { r: 0, y: 0, g: 0, c: 0, b: 0, m: 0 };
  for (let i = 0; i < bands.length; i++) {
    const [key, centre] = bands[i];
    let diff = Math.abs(((h - centre + 540) % 360) - 180);
    diff = 180 - diff;
    if (diff < 60) out[key] = (60 - diff) / 60;
  }
  const sum = Object.values(out).reduce((a, b) => a + b, 0) || 1;
  for (const key of Object.keys(out)) out[key] /= sum;
  return out;
}

/* ----------------------------------------------------------- photo tint -- */

const photoFilter = {
  id: 'photo-filter',
  name: 'Filtro fotográfico',
  group: 'adjust',
  params: [
    { key: 'color', label: 'Color', type: 'color', default: '#ec8a00' },
    { key: 'density', label: 'Densidad', type: 'slider', min: 0, max: 100, step: 1, default: 25, unit: '%' },
    { key: 'preserveLuminosity', label: 'Preservar luminosidad', type: 'check', default: true },
  ],
  apply(img, p) {
    const c = parseColor(p.color) || { r: 255, g: 140, b: 0 };
    const t = p.density / 100;
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      const before = luma(d[i], d[i + 1], d[i + 2]);
      d[i] = d[i] * (1 - t) + (d[i] * c.r) / 255 * t;
      d[i + 1] = d[i + 1] * (1 - t) + (d[i + 1] * c.g) / 255 * t;
      d[i + 2] = d[i + 2] * (1 - t) + (d[i + 2] * c.b) / 255 * t;
      if (p.preserveLuminosity) {
        const after = luma(d[i], d[i + 1], d[i + 2]);
        if (after > 0) {
          const f = before / after;
          d[i] = clamp(d[i] * f, 0, 255);
          d[i + 1] = clamp(d[i + 1] * f, 0, 255);
          d[i + 2] = clamp(d[i + 2] * f, 0, 255);
        }
      }
    }
    return img;
  },
};

/* --------------------------------------------------------- gradient map -- */

const gradientMap = {
  id: 'gradient-map',
  name: 'Mapa de degradado',
  group: 'adjust',
  params: [
    { key: 'colorA', label: 'Sombras', type: 'color', default: '#0d1b3a' },
    { key: 'colorB', label: 'Medios', type: 'color', default: '#b5563a' },
    { key: 'colorC', label: 'Luces', type: 'color', default: '#ffe6b0' },
    { key: 'reverse', label: 'Invertir', type: 'check', default: false },
  ],
  apply(img, p) {
    const a = parseColor(p.colorA);
    const b = parseColor(p.colorB);
    const c = parseColor(p.colorC);
    const ramp = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      const [from, to, tt] = t < 0.5 ? [a, b, t * 2] : [b, c, (t - 0.5) * 2];
      ramp[i * 3] = from.r + (to.r - from.r) * tt;
      ramp[i * 3 + 1] = from.g + (to.g - from.g) * tt;
      ramp[i * 3 + 2] = from.b + (to.b - from.b) * tt;
    }
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      let l = Math.round(luma(d[i], d[i + 1], d[i + 2]));
      if (p.reverse) l = 255 - l;
      d[i] = ramp[l * 3];
      d[i + 1] = ramp[l * 3 + 1];
      d[i + 2] = ramp[l * 3 + 2];
    }
    return img;
  },
};

/* --------------------------------------------------- shadows/highlights -- */

const shadowsHighlights = {
  id: 'shadows-highlights',
  name: 'Sombras y luces',
  group: 'adjust',
  params: [
    { key: 'shadows', label: 'Recuperar sombras', type: 'slider', min: 0, max: 100, step: 1, default: 30 },
    { key: 'highlights', label: 'Recuperar luces', type: 'slider', min: 0, max: 100, step: 1, default: 20 },
    { key: 'midtone', label: 'Contraste de medios', type: 'slider', min: -50, max: 50, step: 1, default: 0 },
  ],
  apply(img, p) {
    const s = p.shadows / 100;
    const hgl = p.highlights / 100;
    const mid = p.midtone / 100;
    const lut = makeLUT((v) => {
      let out = v;
      if (s > 0) out += s * (1 - v) * (1 - v) * v * 3.2;
      if (hgl > 0) out -= hgl * v * v * (1 - v) * 3.2;
      if (mid !== 0) out += mid * Math.sin(Math.PI * clamp01(out)) * 0.35;
      return out;
    });
    return applyLUT(img, lut);
  },
};

/* ---------------------------------------------------------- temperature -- */

const colorTemperature = {
  id: 'color-temperature',
  name: 'Temperatura de color',
  group: 'adjust',
  params: [
    { key: 'temp', label: 'Temperatura', type: 'slider', min: -100, max: 100, step: 1, default: 0 },
    { key: 'tintGM', label: 'Matiz (verde ↔ magenta)', type: 'slider', min: -100, max: 100, step: 1, default: 0 },
  ],
  apply(img, p) {
    const t = p.temp / 100;
    const g = p.tintGM / 100;
    const lutR = makeLUT((v) => v * (1 + t * 0.28));
    const lutB = makeLUT((v) => v * (1 - t * 0.28));
    const lutG = makeLUT((v) => v * (1 - g * 0.18));
    return applyLUT(img, lutR, lutG, lutB);
  },
};

/* ------------------------------------------------------------- auto ops -- */

const autoLevels = {
  id: 'auto-levels',
  name: 'Niveles automáticos',
  group: 'adjust',
  instant: true,
  params: [],
  apply(img) {
    const h = histogram(img);
    const total = h.count || 1;
    const clip = total * 0.001;
    const luts = [];
    for (const channel of [h.r, h.g, h.b]) {
      let lo = 0;
      let hi = 255;
      let acc = 0;
      for (let i = 0; i < 256; i++) { acc += channel[i]; if (acc > clip) { lo = i; break; } }
      acc = 0;
      for (let i = 255; i >= 0; i--) { acc += channel[i]; if (acc > clip) { hi = i; break; } }
      if (hi <= lo) { lo = 0; hi = 255; }
      luts.push(makeLUT((v) => clamp01((v * 255 - lo) / (hi - lo))));
    }
    return applyLUT(img, luts[0], luts[1], luts[2]);
  },
};

const autoContrast = {
  id: 'auto-contrast',
  name: 'Contraste automático',
  group: 'adjust',
  instant: true,
  params: [],
  apply(img) {
    const h = histogram(img);
    const total = h.count || 1;
    const clip = total * 0.002;
    let lo = 0;
    let hi = 255;
    let acc = 0;
    for (let i = 0; i < 256; i++) { acc += h.l[i]; if (acc > clip) { lo = i; break; } }
    acc = 0;
    for (let i = 255; i >= 0; i--) { acc += h.l[i]; if (acc > clip) { hi = i; break; } }
    if (hi <= lo) return img;
    const lut = makeLUT((v) => clamp01((v * 255 - lo) / (hi - lo)));
    return applyLUT(img, lut);
  },
};

const autoWhiteBalance = {
  id: 'auto-white-balance',
  name: 'Balance de blancos automático',
  group: 'adjust',
  instant: true,
  params: [],
  apply(img) {
    const d = img.data;
    let sr = 0; let sg = 0; let sb = 0; let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; n += 1;
    }
    if (!n) return img;
    // Grey-world assumption: the scene average should be neutral.
    const avg = (sr + sg + sb) / (3 * n);
    const fr = avg / (sr / n || 1);
    const fg = avg / (sg / n || 1);
    const fb = avg / (sb / n || 1);
    for (let i = 0; i < d.length; i += 4) {
      d[i] = clamp(d[i] * fr, 0, 255);
      d[i + 1] = clamp(d[i + 1] * fg, 0, 255);
      d[i + 2] = clamp(d[i + 2] * fb, 0, 255);
    }
    return img;
  },
};

const equalize = {
  id: 'equalize',
  name: 'Ecualizar',
  group: 'adjust',
  instant: true,
  params: [],
  apply(img) {
    const h = histogram(img);
    const total = h.count || 1;
    const cdf = new Float32Array(256);
    let acc = 0;
    for (let i = 0; i < 256; i++) { acc += h.l[i]; cdf[i] = acc / total; }
    const lut = makeLUT((v) => cdf[Math.round(v * 255)]);
    return applyLUT(img, lut);
  },
};

const ADJUST_FILTERS = [
  brightnessContrast, levels, curves, exposure, shadowsHighlights,
  hueSaturation, vibrance, colorBalance, colorTemperature, channelMixer,
  blackWhite, desaturate, photoFilter, gradientMap,
  invert, threshold, posterize,
  autoLevels, autoContrast, autoWhiteBalance, equalize,
];

/* =================================================================== EFFECTS */

/**
 * Blur, sharpen, stylize, distort and noise.
 *
 * Distortions all sample through `bilinear` with an optional `wrap` flag —
 * that flag is what lets the same code produce a seamless, tileable result for
 * texture work instead of smearing the edges.
 */

/* =============================================================== BLUR === */

const gaussianBlurFilter = {
  id: 'gaussian-blur',
  name: 'Desenfoque gaussiano',
  group: 'blur',
  params: [
    { key: 'radius', label: 'Radio', type: 'slider', min: 0, max: 200, step: 0.5, default: 5, unit: 'px' },
  ],
  apply(img, p) {
    if (p.radius < 1) return p.radius > 0 ? gaussianBlur(img, p.radius) : img;
    return boxBlur(img, p.radius * 0.62, 3);
  },
};

const boxBlurFilter = {
  id: 'box-blur',
  name: 'Desenfoque de caja',
  group: 'blur',
  params: [
    { key: 'radius', label: 'Radio', type: 'slider', min: 1, max: 200, step: 1, default: 6, unit: 'px' },
    { key: 'passes', label: 'Pasadas', type: 'slider', min: 1, max: 5, step: 1, default: 1 },
  ],
  apply(img, p) { return boxBlur(img, p.radius, p.passes); },
};

const motionBlurFilter = {
  id: 'motion-blur',
  name: 'Desenfoque de movimiento',
  group: 'blur',
  params: [
    { key: 'distance', label: 'Distancia', type: 'slider', min: 1, max: 200, step: 1, default: 20, unit: 'px' },
    { key: 'angle', label: 'Ángulo', type: 'slider', min: 0, max: 360, step: 1, default: 0, unit: '°' },
    { key: 'wrap', label: 'Envolver bordes', type: 'check', default: false },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    const rad = (p.angle * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    const n = Math.max(1, Math.round(p.distance));
    const samples = [];
    for (let i = 0; i < n; i++) {
      const t = i - (n - 1) / 2;
      samples.push([dx * t, dy * t]);
    }
    const probe = { width: w, height: h, data: src };
    const px = [0, 0, 0, 0];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0; let g = 0; let b = 0; let a = 0;
        for (const [ox, oy] of samples) {
          bilinear(probe, x + ox, y + oy, p.wrap, px);
          r += px[0]; g += px[1]; b += px[2]; a += px[3];
        }
        const o = (y * w + x) * 4;
        d[o] = r / n; d[o + 1] = g / n; d[o + 2] = b / n; d[o + 3] = a / n;
      }
    }
    return img;
  },
};

const radialBlurFilter = {
  id: 'radial-blur',
  name: 'Desenfoque radial',
  group: 'blur',
  params: [
    { key: 'mode', label: 'Tipo', type: 'select', default: 'zoom', options: [
      { value: 'zoom', label: 'Zoom' }, { value: 'spin', label: 'Giro' },
    ] },
    { key: 'amount', label: 'Cantidad', type: 'slider', min: 1, max: 100, step: 1, default: 20 },
    { key: 'steps', label: 'Calidad', type: 'slider', min: 4, max: 48, step: 1, default: 16 },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const probe = { width: w, height: h, data: src };
    const d = img.data;
    const cx = w / 2;
    const cy = h / 2;
    const n = Math.max(2, Math.round(p.steps));
    const amount = p.amount / 100;
    const px = [0, 0, 0, 0];

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const vx = x - cx;
        const vy = y - cy;
        let r = 0; let g = 0; let b = 0; let a = 0;
        for (let i = 0; i < n; i++) {
          const t = i / (n - 1) - 0.5;
          let sx;
          let sy;
          if (p.mode === 'spin') {
            const ang = t * amount * 0.6;
            const cos = Math.cos(ang);
            const sin = Math.sin(ang);
            sx = cx + vx * cos - vy * sin;
            sy = cy + vx * sin + vy * cos;
          } else {
            const s = 1 + t * amount * 0.5;
            sx = cx + vx * s;
            sy = cy + vy * s;
          }
          bilinear(probe, sx, sy, false, px);
          r += px[0]; g += px[1]; b += px[2]; a += px[3];
        }
        const o = (y * w + x) * 4;
        d[o] = r / n; d[o + 1] = g / n; d[o + 2] = b / n; d[o + 3] = a / n;
      }
    }
    return img;
  },
};

const lensBlurFilter = {
  id: 'lens-blur',
  name: 'Desenfoque de lente',
  group: 'blur',
  params: [
    { key: 'radius', label: 'Radio', type: 'slider', min: 1, max: 40, step: 1, default: 8, unit: 'px' },
    { key: 'brightness', label: 'Realce de luces', type: 'slider', min: 0, max: 100, step: 1, default: 30 },
  ],
  apply(img, p) {
    const r = Math.round(p.radius);
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    const boost = 1 + p.brightness / 40;

    // Disc kernel — a circular aperture is what makes bokeh read as bokeh.
    const offsets = [];
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy <= r * r) offsets.push([dx, dy]);
      }
    }
    const n = offsets.length;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let rr = 0; let gg = 0; let bb = 0; let aa = 0;
        for (const [dx, dy] of offsets) {
          const sx = clamp(x + dx, 0, w - 1);
          const sy = clamp(y + dy, 0, h - 1);
          const i = (sy * w + sx) * 4;
          // Weight bright samples more so highlights bloom into discs.
          const wgt = 1 + (luma(src[i], src[i + 1], src[i + 2]) / 255) ** 3 * (boost - 1);
          rr += src[i] * wgt; gg += src[i + 1] * wgt; bb += src[i + 2] * wgt; aa += src[i + 3] * wgt;
        }
        const o = (y * w + x) * 4;
        const total = n * ((1 + boost) / 2);
        d[o] = clamp(rr / total, 0, 255);
        d[o + 1] = clamp(gg / total, 0, 255);
        d[o + 2] = clamp(bb / total, 0, 255);
        d[o + 3] = clamp(aa / n, 0, 255);
      }
    }
    return img;
  },
};

/* ============================================================ SHARPEN === */

const sharpenFilter = {
  id: 'sharpen',
  name: 'Enfocar',
  group: 'sharpen',
  params: [
    { key: 'amount', label: 'Cantidad', type: 'slider', min: 0, max: 300, step: 1, default: 100, unit: '%' },
  ],
  apply(img, p) {
    const a = p.amount / 100;
    const k = [0, -a, 0, -a, 1 + 4 * a, -a, 0, -a, 0];
    return convolve(img, k, { divisor: 1 });
  },
};

const unsharpMask = {
  id: 'unsharp-mask',
  name: 'Máscara de enfoque',
  group: 'sharpen',
  params: [
    { key: 'radius', label: 'Radio', type: 'slider', min: 0.3, max: 50, step: 0.1, default: 2, unit: 'px' },
    { key: 'amount', label: 'Cantidad', type: 'slider', min: 0, max: 500, step: 1, default: 120, unit: '%' },
    { key: 'threshold', label: 'Umbral', type: 'slider', min: 0, max: 128, step: 1, default: 3 },
  ],
  apply(img, p) {
    const blurred = cloneImageData(img);
    if (p.radius < 2) gaussianBlur(blurred, p.radius);
    else boxBlur(blurred, p.radius * 0.62, 3);
    const amount = p.amount / 100;
    const d = img.data;
    const b = blurred.data;
    for (let i = 0; i < d.length; i += 4) {
      for (let k = 0; k < 3; k++) {
        const diff = d[i + k] - b[i + k];
        // The threshold is what keeps grain and skin from being sharpened.
        if (Math.abs(diff) > p.threshold) d[i + k] = clamp(d[i + k] + diff * amount, 0, 255);
      }
    }
    return img;
  },
};

/* ============================================================ STYLIZE === */

const findEdges = {
  id: 'find-edges',
  name: 'Detectar bordes',
  group: 'stylize',
  params: [
    { key: 'amount', label: 'Intensidad', type: 'slider', min: 10, max: 400, step: 5, default: 100, unit: '%' },
    { key: 'invert', label: 'Invertir', type: 'check', default: false },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    const amt = p.amount / 100;
    const at = (x, y) => {
      const i = (clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)) * 4;
      return luma(src[i], src[i + 1], src[i + 2]);
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const gx = -at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1)
                 + at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1);
        const gy = -at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1)
                 + at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1);
        let v = clamp(Math.hypot(gx, gy) * amt, 0, 255);
        if (p.invert) v = 255 - v;
        const o = (y * w + x) * 4;
        d[o] = v; d[o + 1] = v; d[o + 2] = v;
      }
    }
    return img;
  },
};

const embossFilter = {
  id: 'emboss',
  name: 'Repujado',
  group: 'stylize',
  params: [
    { key: 'angle', label: 'Ángulo', type: 'slider', min: 0, max: 360, step: 1, default: 135, unit: '°' },
    { key: 'depth', label: 'Profundidad', type: 'slider', min: 1, max: 20, step: 1, default: 3 },
    { key: 'gray', label: 'Escala de grises', type: 'check', default: true },
  ],
  apply(img, p) {
    const rad = (p.angle * Math.PI) / 180;
    const dx = Math.round(Math.cos(rad) * p.depth);
    const dy = Math.round(Math.sin(rad) * p.depth);
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const sx = clamp(x + dx, 0, w - 1);
        const sy = clamp(y + dy, 0, h - 1);
        const j = (sy * w + sx) * 4;
        if (p.gray) {
          const v = clamp(128 + luma(src[i], src[i + 1], src[i + 2]) - luma(src[j], src[j + 1], src[j + 2]), 0, 255);
          d[i] = v; d[i + 1] = v; d[i + 2] = v;
        } else {
          for (let k = 0; k < 3; k++) d[i + k] = clamp(128 + src[i + k] - src[j + k], 0, 255);
        }
      }
    }
    return img;
  },
};

const oilPaint = {
  id: 'oil-paint',
  name: 'Pintura al óleo',
  group: 'stylize',
  params: [
    { key: 'radius', label: 'Radio del pincel', type: 'slider', min: 1, max: 12, step: 1, default: 4 },
    { key: 'levels', label: 'Niveles de intensidad', type: 'slider', min: 4, max: 64, step: 1, default: 20 },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    const r = p.radius;
    const levels = p.levels;
    const count = new Int32Array(levels);
    const sumR = new Int32Array(levels);
    const sumG = new Int32Array(levels);
    const sumB = new Int32Array(levels);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        count.fill(0); sumR.fill(0); sumG.fill(0); sumB.fill(0);
        for (let dy = -r; dy <= r; dy++) {
          const sy = clamp(y + dy, 0, h - 1);
          for (let dx = -r; dx <= r; dx++) {
            const sx = clamp(x + dx, 0, w - 1);
            const i = (sy * w + sx) * 4;
            // Bucket by intensity; the most common bucket wins.
            const bin = Math.min(levels - 1, Math.floor((luma(src[i], src[i + 1], src[i + 2]) * levels) / 256));
            count[bin] += 1;
            sumR[bin] += src[i];
            sumG[bin] += src[i + 1];
            sumB[bin] += src[i + 2];
          }
        }
        let best = 0;
        for (let k = 1; k < levels; k++) if (count[k] > count[best]) best = k;
        const n = count[best] || 1;
        const o = (y * w + x) * 4;
        d[o] = sumR[best] / n;
        d[o + 1] = sumG[best] / n;
        d[o + 2] = sumB[best] / n;
      }
    }
    return img;
  },
};

const pixelate = {
  id: 'pixelate',
  name: 'Pixelar',
  group: 'stylize',
  params: [
    { key: 'size', label: 'Tamaño de celda', type: 'slider', min: 2, max: 128, step: 1, default: 10, unit: 'px' },
  ],
  apply(img, p) {
    const { width: w, height: h, data: d } = img;
    const s = Math.max(2, Math.round(p.size));
    for (let by = 0; by < h; by += s) {
      for (let bx = 0; bx < w; bx += s) {
        let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
        const ey = Math.min(h, by + s);
        const ex = Math.min(w, bx + s);
        for (let y = by; y < ey; y++) {
          for (let x = bx; x < ex; x++) {
            const i = (y * w + x) * 4;
            r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3]; n += 1;
          }
        }
        r /= n; g /= n; b /= n; a /= n;
        for (let y = by; y < ey; y++) {
          for (let x = bx; x < ex; x++) {
            const i = (y * w + x) * 4;
            d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a;
          }
        }
      }
    }
    return img;
  },
};

const crystallize = {
  id: 'crystallize',
  name: 'Cristalizar',
  group: 'stylize',
  params: [
    { key: 'size', label: 'Tamaño de celda', type: 'slider', min: 4, max: 120, step: 1, default: 20 },
    { key: 'seed', label: 'Semilla', type: 'slider', min: 1, max: 999, step: 1, default: 7 },
  ],
  apply(img, p) {
    const { width: w, height: h, data: d } = img;
    const src = new Uint8ClampedArray(d);
    const cell = Math.max(4, p.size);
    const cols = Math.ceil(w / cell) + 1;
    const rows = Math.ceil(h / cell) + 1;
    const rnd = makeNoise(p.seed).rand;
    const sites = [];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        sites.push({ x: (i + rnd()) * cell, y: (j + rnd()) * cell, r: 0, g: 0, b: 0, a: 0, n: 0 });
      }
    }
    const owner = new Int32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Only the 3x3 neighbourhood of cells can own this pixel.
        const ci = Math.floor(x / cell);
        const cj = Math.floor(y / cell);
        let best = -1;
        let bestD = Infinity;
        for (let j = cj - 1; j <= cj + 1; j++) {
          for (let i = ci - 1; i <= ci + 1; i++) {
            if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
            const k = j * cols + i;
            const s = sites[k];
            const dd = (s.x - x) ** 2 + (s.y - y) ** 2;
            if (dd < bestD) { bestD = dd; best = k; }
          }
        }
        owner[y * w + x] = best;
        const s = sites[best];
        const idx = (y * w + x) * 4;
        s.r += src[idx]; s.g += src[idx + 1]; s.b += src[idx + 2]; s.a += src[idx + 3]; s.n += 1;
      }
    }
    for (let pI = 0; pI < w * h; pI++) {
      const s = sites[owner[pI]];
      const n = s.n || 1;
      const i = pI * 4;
      d[i] = s.r / n; d[i + 1] = s.g / n; d[i + 2] = s.b / n; d[i + 3] = s.a / n;
    }
    return img;
  },
};

const halftone = {
  id: 'halftone',
  name: 'Semitono',
  group: 'stylize',
  params: [
    { key: 'size', label: 'Tamaño de punto', type: 'slider', min: 3, max: 40, step: 1, default: 8 },
    { key: 'angle', label: 'Ángulo', type: 'slider', min: 0, max: 90, step: 1, default: 45, unit: '°' },
    { key: 'color', label: 'Conservar color', type: 'check', default: false },
  ],
  apply(img, p) {
    const { width: w, height: h, data: d } = img;
    const src = new Uint8ClampedArray(d);
    const cell = Math.max(3, p.size);
    const rad = (p.angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const rx = x * cos + y * sin;
        const ry = -x * sin + y * cos;
        const cxi = Math.round(rx / cell) * cell;
        const cyi = Math.round(ry / cell) * cell;
        const bx = cxi * cos - cyi * sin;
        const by = cxi * sin + cyi * cos;
        const si = (clamp(Math.round(by), 0, h - 1) * w + clamp(Math.round(bx), 0, w - 1)) * 4;
        const l = luma(src[si], src[si + 1], src[si + 2]) / 255;
        const radius = (1 - l) * cell * 0.72;
        const dist = Math.hypot(rx - cxi, ry - cyi);
        const on = dist <= radius;
        const i = (y * w + x) * 4;
        if (p.color) {
          d[i] = on ? src[si] : 255;
          d[i + 1] = on ? src[si + 1] : 255;
          d[i + 2] = on ? src[si + 2] : 255;
        } else {
          const v = on ? 0 : 255;
          d[i] = v; d[i + 1] = v; d[i + 2] = v;
        }
      }
    }
    return img;
  },
};

const vignette = {
  id: 'vignette',
  name: 'Viñeteado',
  group: 'stylize',
  params: [
    { key: 'amount', label: 'Cantidad', type: 'slider', min: -100, max: 100, step: 1, default: 45 },
    { key: 'size', label: 'Tamaño', type: 'slider', min: 10, max: 150, step: 1, default: 70, unit: '%' },
    { key: 'feather', label: 'Suavidad', type: 'slider', min: 1, max: 100, step: 1, default: 55, unit: '%' },
    { key: 'roundness', label: 'Redondez', type: 'slider', min: 0, max: 100, step: 1, default: 100, unit: '%' },
  ],
  apply(img, p) {
    const { width: w, height: h, data: d } = img;
    const cx = w / 2;
    const cy = h / 2;
    const round = p.roundness / 100;
    const rx = (w / 2) * (p.size / 100);
    const ry = (h / 2) * (p.size / 100);
    const feather = Math.max(0.01, p.feather / 100);
    const amount = p.amount / 100;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        // Blend between an ellipse and a superellipse for "roundness".
        const dist = Math.hypot(nx, ny) * round + Math.max(Math.abs(nx), Math.abs(ny)) * (1 - round);
        const t = clamp01((dist - (1 - feather)) / feather);
        const f = 1 - t * t * amount;
        const i = (y * w + x) * 4;
        d[i] = clamp(d[i] * f, 0, 255);
        d[i + 1] = clamp(d[i + 1] * f, 0, 255);
        d[i + 2] = clamp(d[i + 2] * f, 0, 255);
      }
    }
    return img;
  },
};

const glowFilter = {
  id: 'glow',
  name: 'Resplandor (Bloom)',
  group: 'stylize',
  params: [
    { key: 'threshold', label: 'Umbral', type: 'slider', min: 0, max: 255, step: 1, default: 170 },
    { key: 'radius', label: 'Radio', type: 'slider', min: 1, max: 100, step: 1, default: 18, unit: 'px' },
    { key: 'intensity', label: 'Intensidad', type: 'slider', min: 0, max: 300, step: 5, default: 90, unit: '%' },
  ],
  apply(img, p) {
    const bright = cloneImageData(img);
    const bd = bright.data;
    for (let i = 0; i < bd.length; i += 4) {
      const l = luma(bd[i], bd[i + 1], bd[i + 2]);
      const k = l > p.threshold ? (l - p.threshold) / (255 - p.threshold + 1e-6) : 0;
      bd[i] *= k; bd[i + 1] *= k; bd[i + 2] *= k;
    }
    boxBlur(bright, p.radius * 0.62, 3);
    const amt = p.intensity / 100;
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      // Screen blend: 1-(1-a)(1-b), the standard way to add light.
      for (let k = 0; k < 3; k++) {
        const a = d[i + k] / 255;
        const b = (bd[i + k] / 255) * amt;
        d[i + k] = clamp((1 - (1 - a) * (1 - clamp01(b))) * 255, 0, 255);
      }
    }
    return img;
  },
};

const chromaticAberration = {
  id: 'chromatic-aberration',
  name: 'Aberración cromática',
  group: 'stylize',
  params: [
    { key: 'amount', label: 'Cantidad', type: 'slider', min: -20, max: 20, step: 0.5, default: 3, unit: 'px' },
    { key: 'radial', label: 'Radial', type: 'check', default: true },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const probe = { width: w, height: h, data: src };
    const d = img.data;
    const cx = w / 2;
    const cy = h / 2;
    const px = [0, 0, 0, 0];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        let ox = p.amount;
        let oy = 0;
        if (p.radial) {
          const vx = (x - cx) / cx;
          const vy = (y - cy) / cy;
          ox = vx * p.amount;
          oy = vy * p.amount;
        }
        bilinear(probe, x - ox, y - oy, false, px);
        d[o] = px[0];
        bilinear(probe, x + ox, y + oy, false, px);
        d[o + 2] = px[2];
      }
    }
    return img;
  },
};

/* ============================================================ DISTORT === */

function distort(img, p, mapFn) {
  const { width: w, height: h } = img;
  const src = new Uint8ClampedArray(img.data);
  const probe = { width: w, height: h, data: src };
  const d = img.data;
  const px = [0, 0, 0, 0];
  const wrap = !!p.wrap;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [sx, sy] = mapFn(x, y, w, h);
      bilinear(probe, sx, sy, wrap, px);
      const o = (y * w + x) * 4;
      d[o] = px[0]; d[o + 1] = px[1]; d[o + 2] = px[2]; d[o + 3] = px[3];
    }
  }
  return img;
}

const waveFilter = {
  id: 'wave',
  name: 'Onda',
  group: 'distort',
  params: [
    { key: 'amplitude', label: 'Amplitud', type: 'slider', min: 0, max: 100, step: 1, default: 12, unit: 'px' },
    { key: 'wavelength', label: 'Longitud de onda', type: 'slider', min: 4, max: 400, step: 1, default: 60, unit: 'px' },
    { key: 'phase', label: 'Fase', type: 'slider', min: 0, max: 360, step: 1, default: 0, unit: '°' },
    { key: 'direction', label: 'Dirección', type: 'select', default: 'both', options: [
      { value: 'h', label: 'Horizontal' }, { value: 'v', label: 'Vertical' }, { value: 'both', label: 'Ambas' },
    ] },
    { key: 'wrap', label: 'Envolver (mosaico)', type: 'check', default: true },
  ],
  apply(img, p) {
    const k = (2 * Math.PI) / Math.max(1, p.wavelength);
    const ph = (p.phase * Math.PI) / 180;
    return distort(img, p, (x, y) => {
      const dy = p.direction === 'h' ? 0 : Math.sin(x * k + ph) * p.amplitude;
      const dx = p.direction === 'v' ? 0 : Math.sin(y * k + ph) * p.amplitude;
      return [x + dx, y + dy];
    });
  },
};

const rippleFilter = {
  id: 'ripple',
  name: 'Ondas concéntricas',
  group: 'distort',
  params: [
    { key: 'amplitude', label: 'Amplitud', type: 'slider', min: 0, max: 80, step: 1, default: 10, unit: 'px' },
    { key: 'wavelength', label: 'Longitud de onda', type: 'slider', min: 4, max: 200, step: 1, default: 30, unit: 'px' },
    { key: 'phase', label: 'Fase', type: 'slider', min: 0, max: 360, step: 1, default: 0, unit: '°' },
  ],
  apply(img, p) {
    const k = (2 * Math.PI) / Math.max(1, p.wavelength);
    const ph = (p.phase * Math.PI) / 180;
    return distort(img, p, (x, y, w, h) => {
      const dx = x - w / 2;
      const dy = y - h / 2;
      const r = Math.hypot(dx, dy) || 1;
      const shift = Math.sin(r * k + ph) * p.amplitude;
      return [x + (dx / r) * shift, y + (dy / r) * shift];
    });
  },
};

const twirlFilter = {
  id: 'twirl',
  name: 'Remolino',
  group: 'distort',
  params: [
    { key: 'angle', label: 'Ángulo', type: 'slider', min: -720, max: 720, step: 5, default: 180, unit: '°' },
    { key: 'radius', label: 'Radio', type: 'slider', min: 5, max: 100, step: 1, default: 60, unit: '%' },
  ],
  apply(img, p) {
    const maxAngle = (p.angle * Math.PI) / 180;
    return distort(img, p, (x, y, w, h) => {
      const cx = w / 2;
      const cy = h / 2;
      const radius = (Math.min(w, h) / 2) * (p.radius / 100);
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      if (dist >= radius) return [x, y];
      const t = (1 - dist / radius) ** 2 * maxAngle;
      const cos = Math.cos(t);
      const sin = Math.sin(t);
      return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
    });
  },
};

const spherizeFilter = {
  id: 'spherize',
  name: 'Esferizar',
  group: 'distort',
  params: [
    { key: 'amount', label: 'Cantidad', type: 'slider', min: -100, max: 100, step: 1, default: 50, unit: '%' },
    { key: 'radius', label: 'Radio', type: 'slider', min: 10, max: 100, step: 1, default: 90, unit: '%' },
  ],
  apply(img, p) {
    const amount = p.amount / 100;
    return distort(img, p, (x, y, w, h) => {
      const cx = w / 2;
      const cy = h / 2;
      const radius = (Math.min(w, h) / 2) * (p.radius / 100);
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      if (dist >= radius || dist === 0) return [x, y];
      const nd = dist / radius;
      const factor = amount >= 0
        ? Math.sin(nd * Math.PI * 0.5) ** (1 - amount * 0.85) / nd
        : nd ** (1 + Math.abs(amount)) / nd;
      return [cx + dx * factor, cy + dy * factor];
    });
  },
};

const polarFilter = {
  id: 'polar',
  name: 'Coordenadas polares',
  group: 'distort',
  params: [
    { key: 'mode', label: 'Conversión', type: 'select', default: 'toPolar', options: [
      { value: 'toPolar', label: 'Rectangular → polar' },
      { value: 'toRect', label: 'Polar → rectangular' },
    ] },
  ],
  apply(img, p) {
    return distort(img, { wrap: false }, (x, y, w, h) => {
      const cx = w / 2;
      const cy = h / 2;
      if (p.mode === 'toPolar') {
        const dx = x - cx;
        const dy = y - cy;
        const r = Math.hypot(dx, dy);
        let a = Math.atan2(dy, dx) + Math.PI / 2;
        if (a < 0) a += Math.PI * 2;
        return [(a / (Math.PI * 2)) * w, (r / (Math.min(w, h) / 2)) * h];
      }
      const a = (x / w) * Math.PI * 2 - Math.PI / 2;
      const r = (y / h) * (Math.min(w, h) / 2);
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
    });
  },
};

/* ============================================================== NOISE === */

const addNoise = {
  id: 'add-noise',
  name: 'Añadir ruido',
  group: 'noise',
  params: [
    { key: 'amount', label: 'Cantidad', type: 'slider', min: 0, max: 100, step: 1, default: 12, unit: '%' },
    { key: 'monochrome', label: 'Monocromo', type: 'check', default: true },
    { key: 'gaussian', label: 'Distribución gaussiana', type: 'check', default: true },
  ],
  apply(img, p) {
    const amt = (p.amount / 100) * 255;
    const d = img.data;
    const rand = () => {
      if (!p.gaussian) return Math.random() * 2 - 1;
      // Box–Muller: real gaussian noise looks like film grain, uniform doesn't.
      const u = Math.max(1e-9, Math.random());
      const v = Math.random();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * 0.35;
    };
    for (let i = 0; i < d.length; i += 4) {
      if (p.monochrome) {
        const n = rand() * amt;
        d[i] = clamp(d[i] + n, 0, 255);
        d[i + 1] = clamp(d[i + 1] + n, 0, 255);
        d[i + 2] = clamp(d[i + 2] + n, 0, 255);
      } else {
        d[i] = clamp(d[i] + rand() * amt, 0, 255);
        d[i + 1] = clamp(d[i + 1] + rand() * amt, 0, 255);
        d[i + 2] = clamp(d[i + 2] + rand() * amt, 0, 255);
      }
    }
    return img;
  },
};

const medianFilter = {
  id: 'median',
  name: 'Mediana (quitar ruido)',
  group: 'noise',
  params: [
    { key: 'radius', label: 'Radio', type: 'slider', min: 1, max: 8, step: 1, default: 1, unit: 'px' },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    const r = p.radius;
    const bufR = []; const bufG = []; const bufB = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        bufR.length = 0; bufG.length = 0; bufB.length = 0;
        for (let dy = -r; dy <= r; dy++) {
          const sy = clamp(y + dy, 0, h - 1);
          for (let dx = -r; dx <= r; dx++) {
            const sx = clamp(x + dx, 0, w - 1);
            const i = (sy * w + sx) * 4;
            bufR.push(src[i]); bufG.push(src[i + 1]); bufB.push(src[i + 2]);
          }
        }
        bufR.sort((a, b) => a - b);
        bufG.sort((a, b) => a - b);
        bufB.sort((a, b) => a - b);
        const mid = bufR.length >> 1;
        const o = (y * w + x) * 4;
        d[o] = bufR[mid]; d[o + 1] = bufG[mid]; d[o + 2] = bufB[mid];
      }
    }
    return img;
  },
};

const despeckle = {
  id: 'despeckle',
  name: 'Desparasitar',
  group: 'noise',
  instant: true,
  params: [],
  apply(img) { return medianFilter.apply(img, { radius: 1 }); },
};

const EFFECT_FILTERS = [
  gaussianBlurFilter, boxBlurFilter, motionBlurFilter, radialBlurFilter, lensBlurFilter,
  sharpenFilter, unsharpMask,
  findEdges, embossFilter, oilPaint, pixelate, crystallize, halftone, vignette, glowFilter, chromaticAberration,
  waveFilter, rippleFilter, twirlFilter, spherizeFilter, polarFilter,
  addNoise, medianFilter, despeckle,
];

/* ==================================================================== RENDER */

/**
 * Procedural generators.
 *
 * Every one of these is written to be *tileable* when asked: the noise uses a
 * periodic lattice and the patterns wrap on the region's own width/height.
 * Non-tileable procedural texture is close to useless for a texture artist.
 */

function ramp(colorA, colorB) {
  const a = parseColor(colorA) || rgb(0, 0, 0);
  const b = parseColor(colorB) || rgb(255, 255, 255);
  const table = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const c = mixColors(a, b, i / 255);
    table[i * 3] = c.r;
    table[i * 3 + 1] = c.g;
    table[i * 3 + 2] = c.b;
  }
  return table;
}

function paint(img, fn, table) {
  const { width: w, height: h, data: d } = img;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = clamp(Math.round(clamp01(fn(x, y)) * 255), 0, 255);
      const i = (y * w + x) * 4;
      d[i] = table[v * 3];
      d[i + 1] = table[v * 3 + 1];
      d[i + 2] = table[v * 3 + 2];
      d[i + 3] = 255;
    }
  }
  return img;
}

/* --------------------------------------------------------------- clouds -- */

const cloudsFilter = {
  id: 'clouds',
  name: 'Nubes / Plasma',
  group: 'render',
  generator: true,
  params: [
    { key: 'scale', label: 'Escala', type: 'slider', min: 1, max: 64, step: 1, default: 6 },
    { key: 'octaves', label: 'Octavas', type: 'slider', min: 1, max: 9, step: 1, default: 6 },
    { key: 'persistence', label: 'Persistencia', type: 'slider', min: 0.1, max: 0.9, step: 0.05, default: 0.5 },
    { key: 'contrast', label: 'Contraste', type: 'slider', min: 0.2, max: 4, step: 0.05, default: 1 },
    { key: 'seed', label: 'Semilla', type: 'slider', min: 1, max: 9999, step: 1, default: 42 },
    { key: 'tileable', label: 'Sin costuras (tileable)', type: 'check', default: true },
    { key: 'colorA', label: 'Color oscuro', type: 'color', default: '#000000' },
    { key: 'colorB', label: 'Color claro', type: 'color', default: '#ffffff' },
  ],
  apply(img, p) {
    const { fbm } = makeNoise(p.seed);
    const table = ramp(p.colorA, p.colorB);
    const period = p.tileable ? Math.max(1, Math.round(p.scale)) : 0;
    const sx = p.scale / img.width;
    const sy = p.scale / img.height;
    return paint(img, (x, y) => {
      const v = fbm(x * sx, y * sy, p.octaves, p.persistence, period);
      return clamp01((v * 0.5 + 0.5 - 0.5) * p.contrast + 0.5);
    }, table);
  },
};

/* ---------------------------------------------------------------- noise -- */

const solidNoise = {
  id: 'solid-noise',
  name: 'Ruido sólido',
  group: 'render',
  generator: true,
  params: [
    { key: 'monochrome', label: 'Monocromo', type: 'check', default: true },
    { key: 'seed', label: 'Semilla', type: 'slider', min: 1, max: 9999, step: 1, default: 7 },
  ],
  apply(img, p) {
    const { rand } = makeNoise(p.seed);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (p.monochrome) {
        const v = rand() * 255;
        d[i] = v; d[i + 1] = v; d[i + 2] = v;
      } else {
        d[i] = rand() * 255; d[i + 1] = rand() * 255; d[i + 2] = rand() * 255;
      }
      d[i + 3] = 255;
    }
    return img;
  },
};

/* ----------------------------------------------------------- checkboard -- */

const checkerboard = {
  id: 'checkerboard',
  name: 'Tablero de ajedrez',
  group: 'render',
  generator: true,
  params: [
    { key: 'size', label: 'Tamaño', type: 'slider', min: 2, max: 256, step: 1, default: 32, unit: 'px' },
    { key: 'colorA', label: 'Color 1', type: 'color', default: '#1a1a1a' },
    { key: 'colorB', label: 'Color 2', type: 'color', default: '#e6e6e6' },
  ],
  apply(img, p) {
    const a = parseColor(p.colorA);
    const b = parseColor(p.colorB);
    const { width: w, height: h, data: d } = img;
    const s = Math.max(1, p.size);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const on = ((Math.floor(x / s) + Math.floor(y / s)) & 1) === 0;
        const c = on ? a : b;
        const i = (y * w + x) * 4;
        d[i] = c.r; d[i + 1] = c.g; d[i + 2] = c.b; d[i + 3] = 255;
      }
    }
    return img;
  },
};

/* ---------------------------------------------------------------- grid --- */

const gridPattern = {
  id: 'grid-pattern',
  name: 'Rejilla',
  group: 'render',
  generator: true,
  params: [
    { key: 'spacing', label: 'Separación', type: 'slider', min: 4, max: 256, step: 1, default: 32, unit: 'px' },
    { key: 'thickness', label: 'Grosor', type: 'slider', min: 1, max: 32, step: 1, default: 2, unit: 'px' },
    { key: 'colorA', label: 'Fondo', type: 'color', default: '#101418' },
    { key: 'colorB', label: 'Línea', type: 'color', default: '#8fd8e8' },
  ],
  apply(img, p) {
    const a = parseColor(p.colorA);
    const b = parseColor(p.colorB);
    const { width: w, height: h, data: d } = img;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const on = (x % p.spacing) < p.thickness || (y % p.spacing) < p.thickness;
        const c = on ? b : a;
        const i = (y * w + x) * 4;
        d[i] = c.r; d[i + 1] = c.g; d[i + 2] = c.b; d[i + 3] = 255;
      }
    }
    return img;
  },
};

/* -------------------------------------------------------------- bricks -- */

const bricksPattern = {
  id: 'bricks',
  name: 'Ladrillos',
  group: 'render',
  generator: true,
  params: [
    { key: 'brickW', label: 'Ancho de ladrillo', type: 'slider', min: 8, max: 512, step: 1, default: 128, unit: 'px' },
    { key: 'brickH', label: 'Alto de ladrillo', type: 'slider', min: 4, max: 256, step: 1, default: 56, unit: 'px' },
    { key: 'mortar', label: 'Junta', type: 'slider', min: 1, max: 40, step: 1, default: 8, unit: 'px' },
    { key: 'offset', label: 'Desfase de hilada', type: 'slider', min: 0, max: 100, step: 1, default: 50, unit: '%' },
    { key: 'variation', label: 'Variación de tono', type: 'slider', min: 0, max: 100, step: 1, default: 22, unit: '%' },
    { key: 'roughness', label: 'Rugosidad', type: 'slider', min: 0, max: 100, step: 1, default: 35, unit: '%' },
    { key: 'seed', label: 'Semilla', type: 'slider', min: 1, max: 999, step: 1, default: 3 },
    { key: 'tileable', label: 'Sin costuras (ajusta el tamaño)', type: 'check', default: true },
    { key: 'brickColor', label: 'Color de ladrillo', type: 'color', default: '#9c4a30' },
    { key: 'mortarColor', label: 'Color de junta', type: 'color', default: '#b8b3a8' },
  ],
  apply(img, p) {
    const brick = parseColor(p.brickColor);
    const mortar = parseColor(p.mortarColor);
    const { width: w, height: h, data: d } = img;
    const { rand, fbm } = makeNoise(p.seed);

    let rowH = p.brickH + p.mortar;
    let colW = p.brickW + p.mortar;
    let rows = Math.max(1, Math.round(h / rowH));
    let cols = Math.max(1, Math.round(w / colW));

    if (p.tileable) {
      // A brick wall only tiles when whole courses fit the canvas — and with a
      // staggered bond, only when the course count is even, or the offset rows
      // would not line up across the seam. Snap the sizes rather than let the
      // pattern get cut mid-brick at the edge.
      if (p.offset > 0 && rows % 2 === 1) rows += 1;
      rowH = h / rows;
      colW = w / cols;
    } else {
      rows = Math.ceil(h / rowH) + 1;
      cols = Math.ceil(w / colW) + 2;
    }

    const mortarY = rowH * (p.mortar / (p.brickH + p.mortar));
    const mortarX = colW * (p.mortar / (p.brickW + p.mortar));
    const brickHpx = rowH - mortarY;
    const brickWpx = colW - mortarX;

    const shade = new Float32Array(rows * cols);
    for (let i = 0; i < shade.length; i++) shade[i] = (rand() - 0.5) * (p.variation / 100);

    // Per-axis scale so the noise lattice spans a whole period on both axes,
    // which is what lets it wrap on a non-square canvas too.
    const noisePeriod = 8;
    const nsx = noisePeriod / w;
    const nsy = noisePeriod / h;
    for (let y = 0; y < h; y++) {
      const row = Math.floor(y / rowH);
      const shiftX = (row % 2) * colW * (p.offset / 100);
      const inRowMortar = (y - row * rowH) >= brickHpx;
      for (let x = 0; x < w; x++) {
        const xs = (x + shiftX) % w;
        const col = Math.floor(xs / colW);
        const inColMortar = (xs - col * colW) >= brickWpx;
        const isMortar = inRowMortar || inColMortar;
        const base = isMortar ? mortar : brick;
        let k = isMortar ? 0 : shade[(row % rows) * cols + (col % cols)];
        if (p.roughness) {
          k += (fbm(x * nsx, y * nsy, 4, 0.55, p.tileable ? noisePeriod : 0) * 0.5) * (p.roughness / 100);
        }
        const i = (y * w + x) * 4;
        d[i] = clamp(base.r * (1 + k), 0, 255);
        d[i + 1] = clamp(base.g * (1 + k), 0, 255);
        d[i + 2] = clamp(base.b * (1 + k), 0, 255);
        d[i + 3] = 255;
      }
    }
    return img;
  },
};

/* ---------------------------------------------------------------- wood -- */

const woodPattern = {
  id: 'wood',
  name: 'Madera',
  group: 'render',
  generator: true,
  params: [
    { key: 'rings', label: 'Anillos', type: 'slider', min: 1, max: 60, step: 1, default: 14 },
    { key: 'turbulence', label: 'Turbulencia', type: 'slider', min: 0, max: 100, step: 1, default: 30, unit: '%' },
    { key: 'grain', label: 'Veta fina', type: 'slider', min: 0, max: 100, step: 1, default: 40, unit: '%' },
    { key: 'angle', label: 'Ángulo', type: 'slider', min: 0, max: 180, step: 1, default: 90, unit: '°' },
    { key: 'seed', label: 'Semilla', type: 'slider', min: 1, max: 999, step: 1, default: 11 },
    { key: 'colorA', label: 'Color oscuro', type: 'color', default: '#4a2c17' },
    { key: 'colorB', label: 'Color claro', type: 'color', default: '#c8975a' },
  ],
  apply(img, p) {
    const { fbm } = makeNoise(p.seed);
    const table = ramp(p.colorA, p.colorB);
    const rad = (p.angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const turb = p.turbulence / 100;
    const grain = p.grain / 100;
    const scale = 6 / Math.max(img.width, img.height);

    return paint(img, (x, y) => {
      const u = (x * cos + y * sin) / img.width;
      const t = fbm(x * scale * 2, y * scale * 2, 4, 0.5, 0) * turb * 2;
      let v = Math.sin((u * p.rings + t) * Math.PI * 2) * 0.5 + 0.5;
      v = v ** 0.8;
      if (grain) v += (fbm(x * scale * 40, y * scale * 6, 3, 0.6, 0) * 0.5) * grain * 0.6;
      return clamp01(v);
    }, table);
  },
};

/* -------------------------------------------------------------- marble -- */

const marblePattern = {
  id: 'marble',
  name: 'Mármol',
  group: 'render',
  generator: true,
  params: [
    { key: 'scale', label: 'Escala', type: 'slider', min: 1, max: 32, step: 1, default: 5 },
    { key: 'veins', label: 'Vetas', type: 'slider', min: 1, max: 30, step: 1, default: 8 },
    { key: 'turbulence', label: 'Turbulencia', type: 'slider', min: 0, max: 200, step: 5, default: 70, unit: '%' },
    { key: 'sharpness', label: 'Nitidez', type: 'slider', min: 0.2, max: 6, step: 0.1, default: 2 },
    { key: 'seed', label: 'Semilla', type: 'slider', min: 1, max: 999, step: 1, default: 23 },
    { key: 'tileable', label: 'Sin costuras', type: 'check', default: true },
    { key: 'colorA', label: 'Fondo', type: 'color', default: '#e8e6e1' },
    { key: 'colorB', label: 'Veta', type: 'color', default: '#2f3436' },
  ],
  apply(img, p) {
    const { fbm } = makeNoise(p.seed);
    const table = ramp(p.colorA, p.colorB);
    const period = p.tileable ? Math.max(1, Math.round(p.scale)) : 0;
    const sx = p.scale / img.width;
    const sy = p.scale / img.height;
    const turb = p.turbulence / 100;
    return paint(img, (x, y) => {
      const n = fbm(x * sx, y * sy, 6, 0.55, period);
      const v = Math.sin((x / img.width) * p.veins * Math.PI * 2 + n * turb * 6) * 0.5 + 0.5;
      return clamp01(1 - v ** p.sharpness);
    }, table);
  },
};

/* ------------------------------------------------------------- voronoi -- */

const voronoiPattern = {
  id: 'voronoi',
  name: 'Celdas (Voronoi)',
  group: 'render',
  generator: true,
  params: [
    { key: 'cells', label: 'Celdas por lado', type: 'slider', min: 2, max: 64, step: 1, default: 10 },
    { key: 'jitter', label: 'Irregularidad', type: 'slider', min: 0, max: 100, step: 1, default: 85, unit: '%' },
    { key: 'mode', label: 'Salida', type: 'select', default: 'f1', options: [
      { value: 'f1', label: 'Distancia (F1)' },
      { value: 'f2f1', label: 'Bordes (F2−F1)' },
      { value: 'flat', label: 'Celdas planas' },
    ] },
    { key: 'invert', label: 'Invertir', type: 'check', default: false },
    { key: 'seed', label: 'Semilla', type: 'slider', min: 1, max: 999, step: 1, default: 5 },
    { key: 'colorA', label: 'Color oscuro', type: 'color', default: '#0a0d10' },
    { key: 'colorB', label: 'Color claro', type: 'color', default: '#ffffff' },
  ],
  apply(img, p) {
    const { rand } = makeNoise(p.seed);
    const table = ramp(p.colorA, p.colorB);
    const n = Math.max(2, Math.round(p.cells));
    const jit = p.jitter / 100;

    // Points live on a wrapped lattice, so the pattern tiles by construction.
    const px = new Float32Array(n * n);
    const py = new Float32Array(n * n);
    const pv = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        px[k] = (i + 0.5 + (rand() - 0.5) * jit) / n;
        py[k] = (j + 0.5 + (rand() - 0.5) * jit) / n;
        pv[k] = rand();
      }
    }

    const { width: w, height: h } = img;
    return paint(img, (x, y) => {
      const u = x / w;
      const v = y / h;
      const ci = Math.floor(u * n);
      const cj = Math.floor(v * n);
      let f1 = Infinity;
      let f2 = Infinity;
      let owner = 0;
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (let i = ci - 1; i <= ci + 1; i++) {
          const wi = ((i % n) + n) % n;
          const wj = ((j % n) + n) % n;
          const k = wj * n + wi;
          // (i - wi)/n shifts the wrapped point into the virtual neighbour tile
          // so cells match across the seam.
          const dx = u - (px[k] + (i - wi) / n);
          const dy = v - (py[k] + (j - wj) / n);
          const dd = Math.hypot(dx, dy);
          if (dd < f1) { f2 = f1; f1 = dd; owner = k; }
          else if (dd < f2) f2 = dd;
        }
      }
      let out;
      if (p.mode === 'f2f1') out = clamp01((f2 - f1) * n * 1.4);
      else if (p.mode === 'flat') out = pv[owner];
      else out = clamp01(f1 * n * 1.4);
      return p.invert ? 1 - out : out;
    }, table);
  },
};

/* --------------------------------------------------------------- flare -- */

const lensFlare = {
  id: 'lens-flare',
  name: 'Destello de lente',
  group: 'render',
  params: [
    { key: 'x', label: 'Posición X', type: 'slider', min: 0, max: 100, step: 1, default: 30, unit: '%' },
    { key: 'y', label: 'Posición Y', type: 'slider', min: 0, max: 100, step: 1, default: 30, unit: '%' },
    { key: 'size', label: 'Tamaño', type: 'slider', min: 5, max: 200, step: 1, default: 60, unit: '%' },
    { key: 'intensity', label: 'Intensidad', type: 'slider', min: 0, max: 200, step: 5, default: 100, unit: '%' },
    { key: 'color', label: 'Color', type: 'color', default: '#ffe6b0' },
  ],
  apply(img, p) {
    const { width: w, height: h, data: d } = img;
    const cx = (p.x / 100) * w;
    const cy = (p.y / 100) * h;
    const radius = (p.size / 100) * Math.min(w, h) * 0.5;
    const c = parseColor(p.color);
    const amt = p.intensity / 100;
    const ghosts = [-0.45, -0.2, 0.35, 0.7, 1.25];

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let add = 0;
        const dist = Math.hypot(x - cx, y - cy);
        add += Math.exp(-(dist * dist) / (2 * (radius * 0.32) ** 2)) * 1.4;
        // Streaks along the two axes plus diagonal spikes.
        add += Math.exp(-(Math.abs(y - cy) ** 2) / (2 * (radius * 0.045) ** 2)) * Math.exp(-dist / (radius * 2.4)) * 0.7;
        add += Math.exp(-(Math.abs(x - cx) ** 2) / (2 * (radius * 0.045) ** 2)) * Math.exp(-dist / (radius * 2.4)) * 0.5;
        for (const g of ghosts) {
          const gx = w / 2 + (cx - w / 2) * g;
          const gy = h / 2 + (cy - h / 2) * g;
          const gd = Math.hypot(x - gx, y - gy);
          add += Math.exp(-(gd * gd) / (2 * (radius * 0.14) ** 2)) * 0.16;
        }
        add *= amt;
        if (add <= 0.002) continue;
        const i = (y * w + x) * 4;
        d[i] = clamp(d[i] + c.r * add, 0, 255);
        d[i + 1] = clamp(d[i + 1] + c.g * add, 0, 255);
        d[i + 2] = clamp(d[i + 2] + c.b * add, 0, 255);
        d[i + 3] = Math.max(d[i + 3], clamp(add * 255, 0, 255));
      }
    }
    return img;
  },
};

const RENDER_FILTERS = [
  cloudsFilter, marblePattern, woodPattern, bricksPattern, voronoiPattern,
  checkerboard, gridPattern, solidNoise, lensFlare,
];

/* =================================================================== TEXTURE */

/**
 * Texture / PBR authoring.
 *
 * This is the part a plain image editor does not give you: turning a flat
 * image into a tiling material and deriving the maps a renderer wants —
 * normal, height, ambient occlusion, roughness, curvature — plus the seam
 * surgery that makes any of it usable as a repeating texture.
 *
 * Everything here honours `wrap`, because a normal map whose edges were
 * clamped will show a visible seam the moment the texture repeats.
 */

const wrapIdx = (v, n) => ((v % n) + n) % n;

function sampleHeight(hmap, w, h, x, y, wrap) {
  let sx = x;
  let sy = y;
  if (wrap) {
    sx = wrapIdx(sx, w);
    sy = wrapIdx(sy, h);
  } else {
    sx = clamp(sx, 0, w - 1);
    sy = clamp(sy, 0, h - 1);
  }
  return hmap[sy * w + sx];
}

/** Height field from an ImageData, with optional pre-blur and contrast. */
function heightFrom(img, { blur = 0, contrast = 1, invert = false } = {}) {
  const src = blur > 0 ? cloneImageData(img) : img;
  if (blur > 0) {
    if (blur < 2) gaussianBlur(src, blur);
    else boxBlur(src, blur * 0.62, 3);
  }
  const hmap = grayscaleData(src);
  if (contrast !== 1 || invert) {
    for (let i = 0; i < hmap.length; i++) {
      let v = clamp01((hmap[i] - 0.5) * contrast + 0.5);
      if (invert) v = 1 - v;
      hmap[i] = v;
    }
  }
  return hmap;
}

/* ---------------------------------------------------------- normal map -- */

const normalMap = {
  id: 'normal-map',
  name: 'Mapa de normales',
  group: 'texture',
  params: [
    { key: 'strength', label: 'Intensidad', type: 'slider', min: 0.1, max: 60, step: 0.1, default: 8 },
    { key: 'blur', label: 'Suavizado previo', type: 'slider', min: 0, max: 20, step: 0.5, default: 0.5, unit: 'px' },
    { key: 'detail', label: 'Detalle fino', type: 'slider', min: 0, max: 200, step: 5, default: 100, unit: '%' },
    { key: 'invertHeight', label: 'Invertir altura', type: 'check', default: false },
    { key: 'invertR', label: 'Invertir X (rojo)', type: 'check', default: false },
    { key: 'invertG', label: 'Invertir Y — DirectX', type: 'check', default: false },
    { key: 'wrap', label: 'Bordes envolventes (tileable)', type: 'check', default: true },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    let hf = heightFrom(img, { blur: p.blur, invert: p.invertHeight });

    // A second, coarser height field lets "detail" trade high-frequency bumps
    // against overall form. Blend the two fields up front so the Sobel loop
    // below stays a flat array read.
    if (p.detail < 100) {
      const soft = cloneImageData(img);
      boxBlur(soft, 3, 2);
      const coarse = grayscaleData(soft);
      const mix = p.detail / 100;
      const merged = new Float32Array(w * h);
      for (let i = 0; i < merged.length; i++) {
        const c = p.invertHeight ? 1 - coarse[i] : coarse[i];
        merged[i] = c + (hf[i] - c) * mix;
      }
      hf = merged;
    }

    const d = img.data;
    const s = p.strength;
    const sx = p.invertR ? -1 : 1;
    const sy = p.invertG ? -1 : 1;
    const wrap = p.wrap;

    for (let y = 0; y < h; y++) {
      const yUp = y > 0 ? y - 1 : (wrap ? h - 1 : 0);
      const yDn = y < h - 1 ? y + 1 : (wrap ? 0 : h - 1);
      const rowT = yUp * w;
      const rowC = y * w;
      const rowB = yDn * w;

      for (let x = 0; x < w; x++) {
        const xL = x > 0 ? x - 1 : (wrap ? w - 1 : 0);
        const xR = x < w - 1 ? x + 1 : (wrap ? 0 : w - 1);

        const tl = hf[rowT + xL]; const t = hf[rowT + x]; const tr = hf[rowT + xR];
        const l = hf[rowC + xL]; const r = hf[rowC + xR];
        const bl = hf[rowB + xL]; const b = hf[rowB + x]; const br = hf[rowB + xR];

        // Sobel: less noisy than a two-tap difference on photographic input.
        // Divided by 8 (the operator's one-sided weight sum times its 2px
        // span) so the result is a real per-pixel slope — without that, a
        // "strength" of 4 already drives every normal to full saturation.
        const gx = ((tl + 2 * l + bl) - (tr + 2 * r + br)) / 8;
        const gy = ((tl + 2 * t + tr) - (bl + 2 * b + br)) / 8;

        const nx = gx * s * sx;
        const ny = gy * s * sy;
        const len = Math.sqrt(nx * nx + ny * ny + 1) || 1;

        const i = (rowC + x) * 4;
        d[i] = clamp(((nx / len) * 0.5 + 0.5) * 255, 0, 255);
        d[i + 1] = clamp(((ny / len) * 0.5 + 0.5) * 255, 0, 255);
        d[i + 2] = clamp(((1 / len) * 0.5 + 0.5) * 255, 0, 255);
        d[i + 3] = 255;
      }
    }
    return img;
  },
};

const flipNormalGreen = {
  id: 'flip-normal-green',
  name: 'Cambiar OpenGL ↔ DirectX',
  group: 'texture',
  instant: true,
  params: [],
  apply(img) {
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) d[i + 1] = 255 - d[i + 1];
    return img;
  },
};

/* --------------------------------------------------------- height map --- */

const heightMap = {
  id: 'height-map',
  name: 'Mapa de altura',
  group: 'texture',
  params: [
    { key: 'blur', label: 'Suavizado', type: 'slider', min: 0, max: 40, step: 0.5, default: 1, unit: 'px' },
    { key: 'contrast', label: 'Contraste', type: 'slider', min: 0.2, max: 4, step: 0.05, default: 1.2 },
    { key: 'invert', label: 'Invertir', type: 'check', default: false },
  ],
  apply(img, p) {
    const hmap = heightFrom(img, { blur: p.blur, contrast: p.contrast, invert: p.invert });
    const d = img.data;
    for (let i = 0, k = 0; i < d.length; i += 4, k++) {
      const v = clamp(hmap[k] * 255, 0, 255);
      d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
    }
    return img;
  },
};

/* ------------------------------------------------------ ambient occl. --- */

const ambientOcclusion = {
  id: 'ambient-occlusion',
  name: 'Oclusión ambiental (AO)',
  group: 'texture',
  params: [
    { key: 'radius', label: 'Radio', type: 'slider', min: 1, max: 64, step: 1, default: 12, unit: 'px' },
    { key: 'strength', label: 'Intensidad', type: 'slider', min: 0.1, max: 6, step: 0.1, default: 2 },
    { key: 'samples', label: 'Direcciones', type: 'slider', min: 4, max: 32, step: 4, default: 12 },
    { key: 'height', label: 'Escala de altura', type: 'slider', min: 1, max: 200, step: 1, default: 40 },
    { key: 'blur', label: 'Suavizado', type: 'slider', min: 0, max: 20, step: 0.5, default: 2, unit: 'px' },
    { key: 'wrap', label: 'Bordes envolventes', type: 'check', default: true },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const hmapFull = heightFrom(img, { blur: 0.8 });

    // The horizon search costs pixels × directions × steps, which at 4K is
    // hundreds of millions of samples. Occlusion is a low-frequency signal, so
    // it is computed on a bounded working resolution and scaled back up —
    // visually equivalent, and up to two orders of magnitude cheaper.
    const WORK = 512;
    const scale = Math.min(1, WORK / Math.max(w, h));
    const ww = Math.max(8, Math.round(w * scale));
    const hh = Math.max(8, Math.round(h * scale));
    const hmap = scale < 1 ? boxDownsample(hmapFull, w, h, ww, hh) : hmapFull;
    const radius = Math.max(2, p.radius * (scale < 1 ? scale : 1));

    const dirs = [];
    for (let i = 0; i < p.samples; i++) {
      const a = (i / p.samples) * Math.PI * 2;
      dirs.push(Math.cos(a), Math.sin(a));
    }
    const dirCount = p.samples;
    const steps = Math.max(3, Math.round(radius / 2));
    const heightScale = p.height;
    const wrap = p.wrap;
    const small = new Float32Array(ww * hh);

    for (let y = 0; y < hh; y++) {
      for (let x = 0; x < ww; x++) {
        const base = hmap[y * ww + x] * heightScale;
        // Rounding the ray samples to integers puts every pixel's taps on the
        // same lattice, which shows up as a regular grid across the map. A
        // per-pixel hash offsets each ray so the sampling decorrelates.
        const jitter = (((x * 73856093) ^ (y * 19349663)) & 1023) / 1024;
        let occ = 0;
        for (let dI = 0; dI < dirCount; dI++) {
          const dx = dirs[dI * 2];
          const dy = dirs[dI * 2 + 1];
          // Horizon search: the steepest slope along this direction is how much
          // of the hemisphere the surrounding geometry blocks.
          let maxSlope = 0;
          for (let s = 1; s <= steps; s++) {
            const dist = ((s - jitter) / steps) * radius;
            let sxp = Math.round(x + dx * dist);
            let syp = Math.round(y + dy * dist);
            if (wrap) {
              if (sxp < 0) sxp += ww; else if (sxp >= ww) sxp -= ww;
              if (syp < 0) syp += hh; else if (syp >= hh) syp -= hh;
            }
            if (sxp < 0) sxp = 0; else if (sxp >= ww) sxp = ww - 1;
            if (syp < 0) syp = 0; else if (syp >= hh) syp = hh - 1;
            const slope = (hmap[syp * ww + sxp] * heightScale - base) / dist;
            if (slope > maxSlope) maxSlope = slope;
          }
          occ += Math.atan(maxSlope) / (Math.PI / 2);
        }
        small[y * ww + x] = clamp01(1 - (occ / dirCount) * p.strength);
      }
    }

    const out = scale < 1 ? bilinearUpsample(small, ww, hh, w, h) : small;
    const d = img.data;
    for (let i = 0, k = 0; i < d.length; i += 4, k++) {
      const v = clamp(out[k] * 255, 0, 255);
      d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
    }
    if (p.blur > 0) {
      if (p.blur < 2) gaussianBlur(img, p.blur); else boxBlur(img, p.blur * 0.62, 2);
    }
    return img;
  },
};

/** Box-average a float field down to ww×hh. */
function boxDownsample(src, w, h, ww, hh) {
  const out = new Float32Array(ww * hh);
  const sx = w / ww;
  const sy = h / hh;
  for (let y = 0; y < hh; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.min(h, Math.ceil((y + 1) * sy)));
    for (let x = 0; x < ww; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.min(w, Math.ceil((x + 1) * sx)));
      let sum = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx < x1; xx++) { sum += src[row + xx]; n += 1; }
      }
      out[y * ww + x] = n ? sum / n : 0;
    }
  }
  return out;
}

/** Bilinear upsample of a float field back to w×h. */
function bilinearUpsample(src, ww, hh, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = ((y + 0.5) * hh) / h - 0.5;
    let y0 = Math.floor(fy);
    const ty = Math.min(1, Math.max(0, fy - y0));
    y0 = Math.min(hh - 1, Math.max(0, y0));
    const y1 = Math.min(hh - 1, y0 + 1);
    for (let x = 0; x < w; x++) {
      const fx = ((x + 0.5) * ww) / w - 0.5;
      let x0 = Math.floor(fx);
      const tx = Math.min(1, Math.max(0, fx - x0));
      x0 = Math.min(ww - 1, Math.max(0, x0));
      const x1 = Math.min(ww - 1, x0 + 1);
      const a = src[y0 * ww + x0] * (1 - tx) + src[y0 * ww + x1] * tx;
      const b = src[y1 * ww + x0] * (1 - tx) + src[y1 * ww + x1] * tx;
      out[y * w + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

/* ---------------------------------------------------------- curvature --- */

const curvatureMap = {
  id: 'curvature',
  name: 'Mapa de curvatura',
  group: 'texture',
  params: [
    { key: 'radius', label: 'Radio', type: 'slider', min: 1, max: 24, step: 1, default: 3, unit: 'px' },
    { key: 'strength', label: 'Intensidad', type: 'slider', min: 0.5, max: 20, step: 0.5, default: 6 },
    { key: 'wrap', label: 'Bordes envolventes', type: 'check', default: true },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const hmap = heightFrom(img, { blur: 0.6 });
    const d = img.data;
    const r = p.radius;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = hmap[y * w + x];
        // Discrete Laplacian: positive on ridges, negative in cavities.
        const lap =
          sampleHeight(hmap, w, h, x - r, y, p.wrap) +
          sampleHeight(hmap, w, h, x + r, y, p.wrap) +
          sampleHeight(hmap, w, h, x, y - r, p.wrap) +
          sampleHeight(hmap, w, h, x, y + r, p.wrap) - 4 * c;
        const v = clamp(0.5 - lap * p.strength, 0, 1) * 255;
        const i = (y * w + x) * 4;
        d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
      }
    }
    return img;
  },
};

/* --------------------------------------------------------- roughness ---- */

const roughnessMap = {
  id: 'roughness-map',
  name: 'Mapa de rugosidad',
  group: 'texture',
  params: [
    { key: 'base', label: 'Rugosidad base', type: 'slider', min: 0, max: 100, step: 1, default: 60, unit: '%' },
    { key: 'variation', label: 'Variación por detalle', type: 'slider', min: 0, max: 200, step: 5, default: 80, unit: '%' },
    { key: 'detailRadius', label: 'Radio de detalle', type: 'slider', min: 1, max: 24, step: 1, default: 3, unit: 'px' },
    { key: 'invert', label: 'Invertir', type: 'check', default: false },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const soft = cloneImageData(img);
    boxBlur(soft, p.detailRadius, 2);
    const d = img.data;
    const sd = soft.data;
    const base = p.base / 100;
    const varAmt = p.variation / 100;

    for (let i = 0; i < d.length; i += 4) {
      // High-frequency energy = micro detail = rougher surface.
      const detail = Math.abs(luma(d[i], d[i + 1], d[i + 2]) - luma(sd[i], sd[i + 1], sd[i + 2])) / 255;
      let v = clamp01(base + detail * varAmt * 2.5 - 0.05);
      if (p.invert) v = 1 - v;
      const q = clamp(v * 255, 0, 255);
      d[i] = q; d[i + 1] = q; d[i + 2] = q; d[i + 3] = 255;
    }
    return img;
  },
};

const metallicMask = {
  id: 'metallic-mask',
  name: 'Máscara metálica',
  group: 'texture',
  params: [
    { key: 'threshold', label: 'Umbral de brillo', type: 'slider', min: 0, max: 255, step: 1, default: 150 },
    { key: 'saturation', label: 'Saturación máxima', type: 'slider', min: 0, max: 100, step: 1, default: 25, unit: '%' },
    { key: 'softness', label: 'Suavidad', type: 'slider', min: 0, max: 100, step: 1, default: 30 },
  ],
  apply(img, p) {
    const d = img.data;
    const satMax = p.saturation / 100;
    const soft = Math.max(1, p.softness);
    for (let i = 0; i < d.length; i += 4) {
      const max = Math.max(d[i], d[i + 1], d[i + 2]);
      const min = Math.min(d[i], d[i + 1], d[i + 2]);
      const sat = max === 0 ? 0 : (max - min) / max;
      const l = luma(d[i], d[i + 1], d[i + 2]);
      // Metal reads as bright and near-neutral; both tests have to pass.
      const bright = clamp01((l - p.threshold + soft) / (soft * 2));
      const neutral = clamp01((satMax - sat) / Math.max(0.01, satMax));
      const v = clamp(bright * neutral * 255, 0, 255);
      d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
    }
    return img;
  },
};

/* ------------------------------------------------------------- offset --- */

const offsetFilter = {
  id: 'offset',
  name: 'Desplazar (envolvente)',
  group: 'texture',
  wholeLayer: true,
  params: [
    { key: 'x', label: 'Desplazamiento X', type: 'slider', min: -100, max: 100, step: 1, default: 50, unit: '%' },
    { key: 'y', label: 'Desplazamiento Y', type: 'slider', min: -100, max: 100, step: 1, default: 50, unit: '%' },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    const ox = Math.round((p.x / 100) * w);
    const oy = Math.round((p.y / 100) * h);
    for (let y = 0; y < h; y++) {
      const sy = wrapIdx(y - oy, h);
      for (let x = 0; x < w; x++) {
        const sx = wrapIdx(x - ox, w);
        const si = (sy * w + sx) * 4;
        const di = (y * w + x) * 4;
        d[di] = src[si]; d[di + 1] = src[si + 1]; d[di + 2] = src[si + 2]; d[di + 3] = src[si + 3];
      }
    }
    return img;
  },
};

/* ------------------------------------------------------ make seamless --- */

const smoothstep = (t) => t * t * (3 - 2 * t);

/** 1 at the very edge, easing to 0 `band` pixels in. */
function edgeWeight(v, size, band) {
  if (band <= 0) return 0;
  const d = Math.min(v, size - 1 - v);
  return d >= band ? 0 : 1 - smoothstep(d / band);
}

const makeSeamless = {
  id: 'make-seamless',
  name: 'Hacer sin costuras',
  group: 'texture',
  wholeLayer: true,
  params: [
    { key: 'band', label: 'Ancho de mezcla', type: 'slider', min: 2, max: 50, step: 1, default: 25, unit: '%' },
    { key: 'mode', label: 'Método', type: 'select', default: 'blend', options: [
      { value: 'blend', label: 'Fundido envolvente (general)' },
      { value: 'mirror', label: 'Pliegue en espejo (bordes duros)' },
    ] },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    const bx = Math.max(1, Math.round((p.band / 100) * w));
    const by = Math.max(1, Math.round((p.band / 100) * h));

    if (p.mode === 'mirror') {
      // Fold each edge onto its opposite so the border columns (and rows) come
      // out identical. The two axes are done in sequence, not as one three-way
      // blend: blending both at once leaves a residual mismatch in the corners,
      // because the vertical term differs between the left and right columns.
      const pass = (horizontal) => {
        const base = new Uint8ClampedArray(d);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const wgt = 0.5 * (horizontal ? edgeWeight(x, w, bx) : edgeWeight(y, h, by));
            if (wgt === 0) continue;
            const i = (y * w + x) * 4;
            const j = horizontal
              ? (y * w + (w - 1 - x)) * 4
              : ((h - 1 - y) * w + x) * 4;
            for (let k = 0; k < 4; k++) {
              d[i + k] = clamp(base[i + k] * (1 - wgt) + base[j + k] * wgt, 0, 255);
            }
          }
        }
      };
      pass(true);
      pass(false);
      return img;
    }

    // Classic offset blend: near the borders, use a half-shifted copy of the
    // image. Its pixels there come from the middle of the original, which is
    // continuous across the wrap by construction — so the tile has no seam,
    // and the interior keeps the untouched original.
    const ox = Math.round(w / 2);
    const oy = Math.round(h / 2);
    for (let y = 0; y < h; y++) {
      const sy = wrapIdx(y - oy, h);
      for (let x = 0; x < w; x++) {
        const m = Math.max(edgeWeight(x, w, bx), edgeWeight(y, h, by));
        if (m === 0) continue;
        const i = (y * w + x) * 4;
        const j = (sy * w + wrapIdx(x - ox, w)) * 4;
        for (let k = 0; k < 4; k++) {
          d[i + k] = clamp(src[i + k] * (1 - m) + src[j + k] * m, 0, 255);
        }
      }
    }
    return img;
  },
};

/* -------------------------------------------------------- edge padding -- */

const edgePadding = {
  id: 'edge-padding',
  name: 'Relleno de bordes (dilatar)',
  group: 'texture',
  wholeLayer: true,
  params: [
    { key: 'passes', label: 'Píxeles', type: 'slider', min: 1, max: 64, step: 1, default: 8, unit: 'px' },
  ],
  apply(img, p) {
    const { width: w, height: h } = img;
    let src = new Uint8ClampedArray(img.data);
    const dst = img.data;
    const neighbours = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];

    for (let pass = 0; pass < p.passes; pass++) {
      let changed = false;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] > 8) {
            dst[i] = src[i]; dst[i + 1] = src[i + 1]; dst[i + 2] = src[i + 2]; dst[i + 3] = src[i + 3];
            continue;
          }
          // Average whatever opaque neighbours exist and inherit their colour.
          let r = 0; let g = 0; let b = 0; let n = 0;
          for (const [dx, dy] of neighbours) {
            const sx = clamp(x + dx, 0, w - 1);
            const sy = clamp(y + dy, 0, h - 1);
            const j = (sy * w + sx) * 4;
            if (src[j + 3] > 8) { r += src[j]; g += src[j + 1]; b += src[j + 2]; n += 1; }
          }
          if (n) {
            dst[i] = r / n; dst[i + 1] = g / n; dst[i + 2] = b / n; dst[i + 3] = 255;
            changed = true;
          } else {
            dst[i + 3] = 0;
          }
        }
      }
      if (!changed) break;
      src = new Uint8ClampedArray(dst);
    }
    return img;
  },
};

/* ------------------------------------------------------------ delight --- */

const delight = {
  id: 'delight',
  name: 'Quitar iluminación (delight)',
  group: 'texture',
  params: [
    { key: 'radius', label: 'Radio de iluminación', type: 'slider', min: 5, max: 300, step: 5, default: 60, unit: 'px' },
    { key: 'amount', label: 'Cantidad', type: 'slider', min: 0, max: 100, step: 1, default: 85, unit: '%' },
    { key: 'preserveContrast', label: 'Preservar contraste local', type: 'check', default: true },
  ],
  apply(img, p) {
    const low = cloneImageData(img);
    boxBlur(low, p.radius * 0.62, 3);
    const d = img.data;
    const ld = low.data;
    const amt = p.amount / 100;

    // Divide by the low-frequency component: that is the lighting, what is
    // left is albedo. Classic frequency separation.
    let meanL = 0;
    let n = 0;
    for (let i = 0; i < ld.length; i += 4) { meanL += luma(ld[i], ld[i + 1], ld[i + 2]); n += 1; }
    meanL = (meanL / Math.max(1, n)) || 128;

    for (let i = 0; i < d.length; i += 4) {
      for (let k = 0; k < 3; k++) {
        const base = Math.max(1, ld[i + k]);
        const flat = (d[i + k] / base) * meanL;
        d[i + k] = clamp(d[i + k] * (1 - amt) + flat * amt, 0, 255);
      }
      if (p.preserveContrast) {
        const l = luma(d[i], d[i + 1], d[i + 2]);
        const boost = 1 + (l - meanL) / 255 * 0.15;
        for (let k = 0; k < 3; k++) d[i + k] = clamp(d[i + k] * boost, 0, 255);
      }
    }
    return img;
  },
};

/* ------------------------------------------------------ surface detail -- */

const surfaceDetail = {
  id: 'surface-detail',
  name: 'Detalle de superficie',
  group: 'texture',
  params: [
    { key: 'scale', label: 'Escala', type: 'slider', min: 1, max: 80, step: 1, default: 24 },
    { key: 'amount', label: 'Cantidad', type: 'slider', min: 0, max: 100, step: 1, default: 22, unit: '%' },
    { key: 'octaves', label: 'Octavas', type: 'slider', min: 1, max: 8, step: 1, default: 5 },
    { key: 'seed', label: 'Semilla', type: 'slider', min: 1, max: 999, step: 1, default: 17 },
    { key: 'tileable', label: 'Sin costuras', type: 'check', default: true },
  ],
  apply(img, p) {
    const { width: w, height: h, data: d } = img;
    const { fbm } = makeNoise(p.seed);
    const period = p.tileable ? Math.max(1, Math.round(p.scale)) : 0;
    const sx = p.scale / w;
    const sy = p.scale / h;
    const amt = (p.amount / 100) * 255;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const n = fbm(x * sx, y * sy, p.octaves, 0.55, period);
        const i = (y * w + x) * 4;
        for (let k = 0; k < 3; k++) d[i + k] = clamp(d[i + k] + n * amt, 0, 255);
      }
    }
    return img;
  },
};

const TEXTURE_FILTERS = [
  normalMap, heightMap, ambientOcclusion, curvatureMap, roughnessMap, metallicMask,
  makeSeamless, offsetFilter, edgePadding, delight, surfaceDetail, flipNormalGreen,
];

/* ===================================================================== INDEX */

/**
 * Filter registry and runner.
 *
 * One code path applies every filter, which is what makes selection clipping,
 * undo and live preview behave identically across ~60 different effects:
 *
 *   grab region → run filter on ImageData → mask by selection → write back
 *
 * "Mask by selection" is the subtle part. Writing the filtered pixels straight
 * back would leak outside the marching ants on feathered selections, so the
 * region is rebuilt as: original with the selection punched out, then the
 * filtered result clipped to the selection drawn on top.
 */

const ALL_FILTERS = [
  ...ADJUST_FILTERS, ...EFFECT_FILTERS, ...RENDER_FILTERS, ...TEXTURE_FILTERS,
];

const FILTERS = new Map(ALL_FILTERS.map((f) => [f.id, f]));

/** Filters slow enough that previewing on every slider frame would stutter. */
const HEAVY = new Set([
  'oil-paint', 'crystallize', 'median', 'lens-blur', 'ambient-occlusion',
  'radial-blur', 'motion-blur', 'halftone', 'voronoi', 'polar', 'edge-padding',
  'despeckle', 'make-seamless',
]);

const FILTER_GROUPS = [
  { id: 'adjust', name: 'Color y tono' },
  { id: 'blur', name: 'Desenfoque' },
  { id: 'sharpen', name: 'Enfoque' },
  { id: 'stylize', name: 'Estilizar' },
  { id: 'distort', name: 'Distorsionar' },
  { id: 'noise', name: 'Ruido' },
  { id: 'render', name: 'Renderizar' },
  { id: 'texture', name: 'Textura / PBR' },
];

function filtersInGroup(groupId) {
  return ALL_FILTERS.filter((f) => f.group === groupId);
}

let lastRun = null; // { id, params }

/* ---------------------------------------------------------- application -- */

function defaultsFor(filter) {
  const out = {};
  for (const p of filter.params || []) {
    out[p.key] = typeof p.default === 'object' && p.default !== null
      ? JSON.parse(JSON.stringify(p.default))
      : p.default;
  }
  return out;
}

function targetInfo(doc) {
  const layer = doc.activeLayer;
  if (!layer) return { ok: false, reason: 'No hay ninguna capa activa.' };
  if (layer.locked) return { ok: false, reason: `La capa "${layer.name}" está bloqueada.` };
  const targetKey = layer.editingMask && layer.mask ? 'mask' : 'canvas';
  const canvas = layer[targetKey];
  if (!canvas) return { ok: false, reason: 'Los grupos no admiten filtros. Selecciona una capa de píxeles.' };
  return { ok: true, layer, targetKey, canvas };
}

function regionFor(doc, filter) {
  if (filter.wholeLayer || !doc.selection.active) {
    return { x: 0, y: 0, w: doc.width, h: doc.height };
  }
  const b = doc.selection.getBounds();
  return rectAlign(b, doc.width, doc.height, 1) || { x: 0, y: 0, w: doc.width, h: doc.height };
}

/**
 * Write a filtered region back, honouring the selection mask.
 */
function writeRegion(doc, canvas, region, filtered) {
  const g = ctx2d(canvas);
  if (!doc.selection.active) {
    g.putImageData(filtered, region.x, region.y);
    return;
  }

  const tmp = createCanvas(region.w, region.h);
  const tg = ctx2d(tmp);
  tg.putImageData(filtered, 0, 0);
  tg.globalCompositeOperation = 'destination-in';
  tg.drawImage(doc.selection.canvas, -region.x, -region.y);
  tg.globalCompositeOperation = 'source-over';

  g.save();
  g.beginPath();
  g.rect(region.x, region.y, region.w, region.h);
  g.clip();
  g.globalCompositeOperation = 'destination-out';
  g.drawImage(doc.selection.canvas, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.drawImage(tmp, region.x, region.y);
  g.restore();
}

/** Run a filter once, with history. */
function applyFilter(filterId, params, doc = app.doc) {
  const filter = FILTERS.get(filterId);
  if (!doc || !filter) return false;
  const info = targetInfo(doc);
  if (!info.ok) { err(info.reason); return false; }

  const region = regionFor(doc, filter);
  const before = doc.history.grab(info.canvas, region);
  if (!before) return false;

  const src = ctx2d(info.canvas).getImageData(region.x, region.y, region.w, region.h);
  let out;
  try {
    out = filter.apply(src, params, { doc, layer: info.layer, region });
  } catch (error) {
    console.error(`[filter:${filterId}]`, error);
    err(`El filtro "${filter.name}" falló: ${error.message}`);
    return false;
  }
  writeRegion(doc, info.canvas, region, out || src);

  info.layer.thumbDirty = true;
  doc.history.pushPixels({
    layer: info.layer,
    targetKey: info.targetKey,
    before,
    label: filter.name,
    icon: 'i-fx',
  });
  doc.touch();
  doc.invalidate(region);
  lastRun = { id: filterId, params: JSON.parse(JSON.stringify(params)) };
  app.bus.emit('filter', lastRun);
  return true;
}

/* --------------------------------------------------------------- dialog -- */

function openFilter(filterId, doc = app.doc) {
  const filter = FILTERS.get(filterId);
  if (!filter) { err(`Filtro desconocido: ${filterId}`); return; }
  if (!doc) { err('Abre o crea un documento primero.'); return; }

  const info = targetInfo(doc);
  if (!info.ok) { err(info.reason); return; }

  if (!filter.params || !filter.params.length || filter.instant) {
    applyFilter(filterId, defaultsFor(filter), doc);
    toast(`${filter.name} aplicado`, 'good');
    return;
  }

  const params = { ...defaultsFor(filter), ...(lastRun && lastRun.id === filterId ? lastRun.params : {}) };
  const region = regionFor(doc, filter);
  const original = ctx2d(info.canvas).getImageData(region.x, region.y, region.w, region.h);
  let previewOn = true;
  let curveWidget = null;

  const restore = () => {
    ctx2d(info.canvas).putImageData(original, region.x, region.y);
    info.layer.thumbDirty = true;
    doc.invalidate(region);
  };

  const renderPreview = () => {
    restore();
    if (!previewOn) return;
    const src = cloneImageData(original);
    try {
      const out = filter.apply(src, params, { doc, layer: info.layer, region, preview: true });
      writeRegion(doc, info.canvas, region, out || src);
      info.layer.thumbDirty = true;
      doc.invalidate(region);
    } catch (error) {
      console.error(`[filter:${filterId}]`, error);
    }
  };

  // Heaviness is per filter *and* per area: a blur that is instant on a 512px
  // selection is not instant on a 4K layer, and a preview that lags behind the
  // slider is worse than one that waits for you to stop dragging.
  const megapixels = (region.w * region.h) / 1e6;
  const heavy = HEAVY.has(filterId) || megapixels > 1.2;
  const schedule = debounce(renderPreview, heavy ? 320 : 40);

  const body = el('div');
  const hist = histogram(original);

  for (const p of filter.params) {
    if (p.type === 'hidden') continue;
    body.appendChild(buildControl(p, params, () => schedule(), { filter, hist, setCurveWidget: (w) => { curveWidget = w; } }));
  }

  if (filter.widget === 'curves') {
    const widget = createCurveWidget({
      points: params.points,
      channel: params.channel,
      histogram: hist,
      onChange: (pts) => { params.points = pts; schedule(); },
    });
    curveWidget = widget;
    const side = el('div.curve-side', {}, [
      el('div.dim', { text: 'Clic para añadir un punto · doble clic para quitarlo' }),
      button({ label: 'Restablecer canal', onClick: () => widget.reset() }),
      button({ label: 'Restablecer todo', onClick: () => widget.resetAll() }),
    ]);
    body.insertBefore(el('div.curve-box', {}, [widget.canvas, side]), body.firstChild);

    const chanSelect = body.querySelector('select');
    if (chanSelect) chanSelect.addEventListener('change', () => widget.setChannel(chanSelect.value));
  }

  if (filter.widget === 'levels') {
    const canvas = el('canvas.levels-canvas', { width: 512, height: 220 });
    drawLevels(canvas, hist, params);
    body.insertBefore(canvas, body.firstChild);
    const redraw = () => drawLevels(canvas, hist, params);
    body.addEventListener('input', redraw);
    body.addEventListener('change', redraw);
    body.appendChild(el('div.dialog-foot', { style: { background: 'transparent', border: '0', padding: '8px 0 0' } }, [
      button({
        label: 'Automático',
        onClick: () => {
          autoLevelParams(hist, params, body);
          redraw();
          schedule();
        },
      }),
    ]));
  }

  body.appendChild(el('div.form-sep'));
  body.appendChild(checkbox({
    label: 'Vista previa',
    checked: true,
    onChange: (v) => { previewOn = v; renderPreview(); },
  }));

  renderPreview();

  openDialog({
    title: filter.name,
    size: filter.widget === 'curves' || filter.widget === 'levels' ? 'lg' : '',
    passive: true,
    body,
    buttons: [
      {
        label: 'Restablecer',
        align: 'left',
        keepOpen: true,
        action: () => {
          Object.assign(params, defaultsFor(filter));
          rebuildInputs(body, filter, params);
          if (curveWidget) curveWidget.resetAll();
          renderPreview();
        },
      },
      { label: 'Cancelar', action: () => { restore(); return false; } },
      {
        label: 'Aplicar',
        variant: 'primary',
        action: () => {
          restore();
          applyFilter(filterId, params, doc);
          return true;
        },
      },
    ],
    onClose: (result) => {
      if (result !== true) restore();
    },
  });
}

function rebuildInputs(body, filter, params) {
  for (const p of filter.params) {
    const node = body.querySelector(`[data-param="${p.key}"]`);
    if (!node) continue;
    if (node.setValue) node.setValue(params[p.key]);
    else if (node.type === 'checkbox') node.checked = !!params[p.key];
    else node.value = params[p.key];
  }
}

function buildControl(p, params, onChange, ctx) {
  switch (p.type) {
    case 'slider': {
      const range = el('input', { type: 'range', min: p.min, max: p.max, step: p.step, value: params[p.key] });
      const num = el('input', { type: 'number', min: p.min, max: p.max, step: p.step, value: params[p.key] });
      const push = (v, fromRange) => {
        const n = Math.min(p.max, Math.max(p.min, Number(v)));
        params[p.key] = n;
        range.value = String(n);
        if (!fromRange) num.value = String(n);
        else if (document.activeElement !== num) num.value = String(round(n, p.step));
        onChange();
      };
      range.addEventListener('input', () => push(+range.value, true));
      num.addEventListener('input', () => {
        const v = parseFloat(num.value);
        if (Number.isFinite(v)) push(v, true);
      });
      const wrapper = el('div.form-row', {}, [
        el('label', { text: p.label }),
        el('div.ctl', {}, [range, num, p.unit ? el('span.lbl', { text: p.unit }) : null]),
      ]);
      wrapper.dataset.param = p.key;
      wrapper.setValue = (v) => { range.value = String(v); num.value = String(v); params[p.key] = v; };
      return wrapper;
    }
    case 'select': {
      const node = selectCtl({
        options: p.options,
        value: params[p.key],
        onChange: (v) => { params[p.key] = v; onChange(); },
      });
      node.dataset.param = p.key;
      return formRow(p.label, node);
    }
    case 'check': {
      const node = el('input', {
        type: 'checkbox',
        checked: !!params[p.key],
        onchange: (e) => { params[p.key] = e.target.checked; onChange(); },
      });
      node.dataset.param = p.key;
      return el('div.form-row', {}, [el('label', { text: p.label }), el('div.ctl', {}, [node])]);
    }
    case 'color': {
      const node = el('input', {
        type: 'color',
        value: params[p.key],
        oninput: (e) => { params[p.key] = e.target.value; onChange(); },
      });
      node.dataset.param = p.key;
      const hex = el('input', {
        type: 'text',
        value: params[p.key],
        style: { width: '90px', fontFamily: 'var(--mono)' },
        onchange: (e) => {
          params[p.key] = e.target.value;
          node.value = e.target.value;
          onChange();
        },
      });
      node.addEventListener('input', () => { hex.value = node.value; });
      return formRow(p.label, node, hex);
    }
    default:
      return el('div');
  }
}

/* ------------------------------------------------------- levels drawing -- */

function drawLevels(canvas, hist, params) {
  const g = canvas.getContext('2d');
  const { width: w, height: h } = canvas;
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#0a0d10';
  g.fillRect(0, 0, w, h);

  const channel = params.channel === 'r' ? hist.r
    : params.channel === 'g' ? hist.g
    : params.channel === 'b' ? hist.b
    : hist.l;
  let max = 0;
  for (let i = 0; i < 256; i++) if (channel[i] > max) max = channel[i];
  if (max > 0) {
    g.fillStyle = { r: 'rgba(255,123,110,.55)', g: 'rgba(126,214,154,.55)', b: 'rgba(143,176,255,.55)' }[params.channel] || 'rgba(200,215,225,.5)';
    for (let i = 0; i < 256; i++) {
      const v = Math.sqrt(channel[i] / max) * (h - 30);
      g.fillRect((i / 256) * w, h - 20 - v, w / 256 + 0.6, v);
    }
  }

  const lut = levelsLUT(params);
  g.strokeStyle = 'rgba(143,216,232,.95)';
  g.lineWidth = 1.4;
  g.beginPath();
  for (let i = 0; i < 256; i++) {
    const x = (i / 255) * w;
    const y = h - 20 - (lut[i] / 255) * (h - 30);
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();

  // Input black / gamma / white handles along the bottom strip.
  const marks = [
    [params.inBlack, '#000'],
    [params.inBlack + (params.inWhite - params.inBlack) * 0.5, '#808080'],
    [params.inWhite, '#fff'],
  ];
  g.fillStyle = '#1e242a';
  g.fillRect(0, h - 18, w, 18);
  for (const [value, color] of marks) {
    const x = (value / 255) * w;
    g.fillStyle = color;
    g.strokeStyle = '#c3ccd4';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x, h - 18);
    g.lineTo(x - 5, h - 4);
    g.lineTo(x + 5, h - 4);
    g.closePath();
    g.fill();
    g.stroke();
  }
}

function autoLevelParams(hist, params, body) {
  const channel = params.channel === 'r' ? hist.r
    : params.channel === 'g' ? hist.g
    : params.channel === 'b' ? hist.b
    : hist.l;
  const total = hist.count || 1;
  const clip = total * 0.002;
  let lo = 0;
  let hi = 255;
  let acc = 0;
  for (let i = 0; i < 256; i++) { acc += channel[i]; if (acc > clip) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += channel[i]; if (acc > clip) { hi = i; break; } }
  params.inBlack = lo;
  params.inWhite = Math.max(lo + 1, hi);
  params.gamma = 1;
  const rows = body.querySelectorAll('[data-param]');
  rows.forEach((row) => {
    if (row.setValue && row.dataset.param in params) row.setValue(params[row.dataset.param]);
  });
}

/* ---------------------------------------------------------------- repeat -- */

function repeatLastFilter(doc = app.doc, withDialog = false) {
  if (!lastRun) { toast('Todavía no has aplicado ningún filtro.', 'warn'); return; }
  if (withDialog) openFilter(lastRun.id, doc);
  else applyFilter(lastRun.id, lastRun.params, doc);
}

function lastFilterName() {
  if (!lastRun) return null;
  const f = FILTERS.get(lastRun.id);
  return f ? f.name : null;
}

/* ================================================================== EXPORTS */

export {
  FILTERS,
  FILTER_GROUPS,
  ambientOcclusion,
  applyFilter,
  curvatureMap,
  filtersInGroup,
  heightMap,
  lastFilterName,
  metallicMask,
  normalMap,
  openFilter,
  repeatLastFilter,
  roughnessMap,
};
