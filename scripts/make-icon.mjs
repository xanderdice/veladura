#!/usr/bin/env node
/**
 * GIMPX — generador del icono de la aplicación
 *
 * El escritorio (Neutralino) y la instalación como PWA necesitan un PNG, y el
 * proyecto no tiene dependencias: en lugar de meter un binario en el
 * repositorio, aquí se dibuja el mismo símbolo que el favicon SVG de
 * `index.html` con un rasterizador mínimo y se codifica el PNG a mano. `zlib`
 * viene con Node, así que esto funciona en un clon recién hecho y sin red.
 *
 *   node scripts/make-icon.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ================================================================== DIBUJO */

/** El símbolo, en el mismo espacio de 32 unidades que el favicon. */
const BG = [0x0b, 0x12, 0x18];
const PEAK = [0x8f, 0xd8, 0xe8];
const SUN = [0xff, 0xc4, 0x78];

const MOUNTAIN = [[8, 22], [15, 9], [20, 18], [23, 14], [26, 22]];
const SUN_POS = { x: 11, y: 10, r: 2.5 };
const RADIUS = 6; // esquinas del cuadrado de fondo

/** Cruce de rayo horizontal: punto dentro de un polígono cerrado. */
function inPolygon(px, py, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Cuadrado de esquinas redondeadas en el espacio de 32 unidades. */
function inRoundedRect(px, py, size = 32, r = RADIUS) {
  if (px < 0 || py < 0 || px > size || py > size) return false;
  const cx = Math.min(Math.max(px, r), size - r);
  const cy = Math.min(Math.max(py, r), size - r);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

/**
 * Rasteriza a RGBA con supermuestreo: sin él los diagonales del pico y el
 * borde redondeado quedan a escalones, que es justo lo que se nota en un
 * icono de barra de tareas.
 */
function renderRgba(size, samples = 4) {
  const data = Buffer.alloc(size * size * 4);
  const step = 32 / size;
  const sub = 1 / samples;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const ux = (x + (sx + 0.5) * sub) * step;
          const uy = (y + (sy + 0.5) * sub) * step;
          if (!inRoundedRect(ux, uy)) continue;

          let colour = BG;
          if (inPolygon(ux, uy, MOUNTAIN)) colour = PEAK;
          const dx = ux - SUN_POS.x;
          const dy = uy - SUN_POS.y;
          if (dx * dx + dy * dy <= SUN_POS.r * SUN_POS.r) colour = SUN;

          r += colour[0];
          g += colour[1];
          b += colour[2];
          a += 255;
        }
      }

      const total = samples * samples;
      const i = (y * size + x) * 4;
      // Los canales de color se promedian sólo sobre las muestras opacas; si
      // se promediaran sobre todas, el borde tiraría a negro.
      const covered = a / 255;
      data[i] = covered ? Math.round(r / covered) : 0;
      data[i + 1] = covered ? Math.round(g / covered) : 0;
      data[i + 2] = covered ? Math.round(b / covered) : 0;
      data[i + 3] = Math.round(a / total);
    }
  }
  return data;
}

/* ==================================================================== PNG */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, payload) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), payload]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // 8 bits por canal
  ihdr[9] = 6;   // RGBA
  ihdr[10] = 0;  // deflate
  ihdr[11] = 0;  // filtro adaptativo
  ihdr[12] = 0;  // sin entrelazado

  // Una línea de filtro (0 = ninguno) por fila, tal como manda el formato.
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** @returns {Buffer} un PNG cuadrado de `size` píxeles con el símbolo GIMPX. */
export function iconPng(size) {
  return encodePng(renderRgba(size), size);
}

/* ================================================================ ARRANQUE */

const TARGETS = [
  ['public/icon.png', 512],
  ['public/icon-192.png', 192],
];

function main() {
  for (const [rel, size] of TARGETS) {
    const abs = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const png = iconPng(size);
    fs.writeFileSync(abs, png);
    console.log(`  ${rel}  ${size}×${size}  ${png.length} B`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
