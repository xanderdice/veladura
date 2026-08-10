#!/usr/bin/env node
/**
 * Veladura — todo lo que produce artefactos
 *
 * Tres cosas que no son la aplicación pero se derivan de ella: los iconos, el
 * paquete de la web estática y el release de escritorio. Van juntas porque
 * comparten la mitad del código —resolver rutas, vaciar una carpeta, contar
 * bytes, imprimir el resumen— y porque así hay un solo archivo que abrir
 * cuando algo sale mal en un build.
 *
 *   node public/build.js icons              iconos PNG (sin dependencias)
 *   node public/build.js web [--out dir]    dist/web para hosting estático
 *   node public/build.js desktop            binarios de las siete plataformas
 *   node public/build.js                    los tres
 *
 * Secciones (en orden):
 *   ayudantes · iconos · web · escritorio · arranque
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SOURCE = __dirname; // la aplicación vive junto a este archivo
const NEU = path.join(ROOT, 'node_modules', '@neutralinojs', 'neu', 'bin', 'neu.js');

/* ================================================================ AYUDANTES */

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function here(abs) {
  return path.relative(process.cwd(), abs).replace(/\\/g, '/') || '.';
}

function title(text) {
  console.log('');
  console.log(`  ${text}`);
  console.log('  ─────────────────────────────────────────');
}

/** Rutas relativas de todos los archivos bajo `dir`, en orden estable. */
async function walk(dir, prefix = '') {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await walk(path.join(dir, entry.name), rel));
    else files.push(rel);
  }
  return files;
}

/** Ejecuta un programa hasta el final con su salida en la consola. */
function run(command, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0
      ? resolve()
      : reject(new Error(`${label} terminó con código ${code}`))));
  });
}

function fail(message, hint) {
  console.error(`\n  ${message}`);
  if (hint) console.error(`  ${hint}`);
  console.error('');
  process.exit(1);
}

/* =================================================================== ICONOS */

/**
 * El escritorio y la instalación como PWA necesitan un PNG, y el proyecto no
 * tiene dependencias: en lugar de meter un binario opaco en el repositorio, se
 * dibuja aquí el mismo símbolo que el favicon SVG de `index.html` con un
 * rasterizador mínimo y se codifica el PNG a mano. `zlib` viene con Node, así
 * que esto funciona en un clon recién hecho y sin red.
 */

/** El símbolo, en el mismo espacio de 32 unidades que el favicon. */
const BG = [0x0b, 0x12, 0x18];
const PEAK = [0x8f, 0xd8, 0xe8];
const SUN = [0xff, 0xc4, 0x78];

const MOUNTAIN = [[8, 22], [15, 9], [20, 18], [23, 14], [26, 22]];
const SUN_POS = { x: 11, y: 10, r: 2.5 };
const CORNER = 6;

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
function inRoundedRect(px, py, size = 32, r = CORNER) {
  if (px < 0 || py < 0 || px > size || py > size) return false;
  const cx = Math.min(Math.max(px, r), size - r);
  const cy = Math.min(Math.max(py, r), size - r);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

/**
 * Rasteriza a RGBA con supermuestreo: sin él los diagonales del pico y el
 * borde redondeado quedan a escalones, que es justo lo que se nota en un icono
 * de barra de tareas.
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

/** @returns {Buffer} un PNG cuadrado de `size` píxeles con el símbolo Veladura. */
function iconPng(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // 8 bits por canal
  ihdr[9] = 6;   // RGBA
  ihdr[10] = 0;  // deflate
  ihdr[11] = 0;  // filtro adaptativo
  ihdr[12] = 0;  // sin entrelazado

  // Una línea de filtro (0 = ninguno) por fila, tal como manda el formato.
  const rgba = renderRgba(size);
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

const ICONS = [
  ['icon.png', 512],
  ['icon-192.png', 192],
];

function buildIcons({ quiet = false } = {}) {
  title('Veladura iconos');
  for (const [name, size] of ICONS) {
    const abs = path.join(SOURCE, name);
    const png = iconPng(size);
    fs.writeFileSync(abs, png);
    if (!quiet) console.log(`  ${String(size + '×' + size).padEnd(12)} ${here(abs)}  ${formatBytes(png.length)}`);
  }
  console.log('');
}

/* ====================================================================== WEB */

/**
 * Copia la aplicación a una carpeta que se pueda subir tal cual a cualquier
 * hosting estático, con rutas relativas para que funcione igual en la raíz de
 * un dominio que en un subdirectorio.
 */

/** Sólo sirven en localhost o en el escritorio: no van al build web. */
const EXCLUDE = new Set([
  'server.js',        // el servidor Node
  'selftest.js',      // la autocomprobación
  'build.js',         // este mismo archivo
  'start.js',         // el lanzador de `npm start`
  'neutralino.js',    // la biblioteca cliente del escritorio
  'neutralino.d.ts',  // sus tipos
]);

/**
 * Service worker generado, no escrito a mano: la lista de precache y la
 * versión salen del propio build, así que un despliegue nuevo invalida la
 * caché vieja sin que nadie tenga que acordarse de subir un número.
 */
function serviceWorker(version, assets) {
  return `/**
 * Veladura — service worker (generado por public/build.js)
 *
 * La versión es el hash del contenido del build: al desplegar cambia sola y la
 * caché anterior se borra en 'activate'.
 */

const VERSION = ${JSON.stringify(version)};
const CACHE = \`veladura-\${VERSION}\`;
const ASSETS = ${JSON.stringify(assets, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;

  // Una navegación a cualquier ruta tiene que devolver la aplicación, esté o
  // no la red disponible.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch {
        const cache = await caches.open(CACHE);
        return (await cache.match('index.html')) || Response.error();
      }
    })());
    return;
  }

  // El resto es caché primero: el precache está versionado por contenido, así
  // que servir desde él nunca deja el editor a medio actualizar.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(request);
    if (res.ok && res.type === 'basic') cache.put(request, res.clone());
    return res;
  })());
});
`;
}

/** Lo que se inyecta en el HTML del build, y sólo ahí. */
const REGISTER = `
<script>
  // Esta copia se sirve sin Node detrás, así que el editor puede ahorrarse la
  // petición a /api/health que hace para detectar el servidor local: en un
  // hosting estático sólo produciría un 404 en cada carga.
  window.VELADURA_STATIC = true;

  // Sólo en el build estático: en el servidor local y en el escritorio no hay
  // service worker que registrar, y una caché ahí sólo serviría archivos viejos.
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch((error) => {
        console.warn('No se pudo registrar el service worker:', error.message);
      });
    });
  }
</script>
`;

async function buildWeb(outDir) {
  // Lo primero que se hace con esta ruta es borrarla entera, así que tiene que
  // ser una carpeta de salida y no, por ejemplo, la raíz del proyecto: basta
  // un `--out .` distraído para perderlo todo.
  const rel = path.relative(ROOT, outDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)
      || outDir === SOURCE || outDir === path.join(ROOT, 'dist')) {
    fail(`--out no es una carpeta de salida válida: "${here(outDir)}"`,
      'Usa una ruta dentro del proyecto, por ejemplo  --out dist/web');
  }

  await fsp.rm(outDir, { recursive: true, force: true });
  await fsp.mkdir(outDir, { recursive: true });

  const all = await walk(SOURCE);
  const files = all.filter((rel) => !EXCLUDE.has(rel));

  let total = 0;
  for (const rel of files) {
    const to = path.join(outDir, rel);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(path.join(SOURCE, rel), to);
    total += (await fsp.stat(to)).size;
  }

  // El registro del SW va en el HTML del build, no en el fuente.
  const indexPath = path.join(outDir, 'index.html');
  const html = await fsp.readFile(indexPath, 'utf8');
  await fsp.writeFile(indexPath, html.replace('</body>', `${REGISTER}</body>`), 'utf8');

  // Hash del contenido ya copiado: dos builds idénticos dan la misma versión.
  const hash = crypto.createHash('sha256');
  for (const rel of files) {
    hash.update(rel);
    hash.update(await fsp.readFile(path.join(outDir, rel)));
  }
  const version = hash.digest('hex').slice(0, 12);

  await fsp.writeFile(path.join(outDir, 'sw.js'), serviceWorker(version, ['./', ...files]), 'utf8');

  // GitHub Pages y compañía: 404.html cubre las rutas que no son archivos, y
  // .nojekyll evita que se ignoren los archivos que empiezan por guion bajo.
  await fsp.copyFile(indexPath, path.join(outDir, '404.html'));
  await fsp.writeFile(path.join(outDir, '.nojekyll'), '', 'utf8');

  title(`Veladura web  ${version}`);
  console.log(`  Salida      ${here(outDir)}`);
  console.log(`  Archivos    ${files.length + 3} (${formatBytes(total)})`);
  console.log(`  Excluidos   ${all.filter((f) => EXCLUDE.has(f)).join(', ') || '—'}`);
  console.log('');
  console.log('  Sube esa carpeta a cualquier hosting estático.');
  console.log('  Para verla en local:  npm run web:serve');
  console.log('');
}

/* =============================================================== ESCRITORIO */

/** Nombre legible para cada sufijo que produce Neutralino. */
const TARGETS = [
  ['win_x64', 'Windows · x64'],
  ['linux_x64', 'Linux · x64'],
  ['linux_arm64', 'Linux · arm64'],
  ['linux_armhf', 'Linux · armhf'],
  ['mac_x64', 'macOS · Intel'],
  ['mac_arm64', 'macOS · Apple Silicon'],
  ['mac_universal', 'macOS · universal'],
];

/**
 * Lo que sobrevive a la limpieza previa de la carpeta de salida.
 *
 * Neutralino guarda ahí el tamaño y la posición de la ventana. Borrarlo en
 * cada build —y `npm start` compila siempre— haría que la ventana se
 * recolocara sola cada vez que se abre.
 */
const KEEP = new Set(['.storage']);

/**
 * Vacía la carpeta de salida antes de compilar.
 *
 * Hace falta porque `neu build` no la limpia y luego comprime lo que haya
 * dentro: sin esto, un binario de una versión anterior o un `neutralinojs.log`
 * suelto acaban dentro del zip que se publica.
 */
function cleanOutput(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir)) {
    if (KEEP.has(entry)) continue;
    try {
      fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
    } catch (error) {
      // En Windows un ejecutable en marcha no se puede borrar. Decirlo así es
      // mucho más útil que un EPERM con una ruta.
      if (['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) {
        fail(`No se pudo borrar ${entry}: parece que Veladura está abierto.`,
          'Cierra la ventana y vuelve a intentarlo.');
      }
      throw error;
    }
  }
}

async function buildDesktop() {
  const config = JSON.parse(await fsp.readFile(path.join(ROOT, 'neutralino.config.json'), 'utf8'));
  const binaryName = config.cli.binaryName;

  if (!fs.existsSync(NEU)) fail('Falta el CLI de Neutralino.', 'Ejecuta primero:  npm install');

  // Los binarios del framework y la biblioteca cliente se descargan aparte y
  // no están en el repositorio: sin ellos `neu build` produce un paquete roto.
  const missing = [];
  if (!fs.existsSync(path.join(ROOT, 'bin'))) missing.push('bin/ (binarios del framework)');
  if (!fs.existsSync(path.join(SOURCE, 'neutralino.js'))) missing.push('public/neutralino.js (biblioteca cliente)');
  if (missing.length) fail(`Falta ${missing.join(' y ')}.`, 'Ejecuta primero:  npm run desktop:setup');

  // La carpeta de salida sale de la configuración y luego se borra su
  // contenido: conviene comprobar que es un nombre y no una ruta.
  if (!/^[\w.-]+$/.test(binaryName) || binaryName === '.' || binaryName === '..') {
    fail(`cli.binaryName no es un nombre de archivo válido: "${binaryName}"`);
  }

  if (!fs.existsSync(path.join(SOURCE, 'icon.png'))) buildIcons({ quiet: true });

  const outDir = path.join(ROOT, 'dist', binaryName);
  cleanOutput(outDir);
  fs.rmSync(path.join(ROOT, 'dist', `${binaryName}-release.zip`), { force: true });

  await run(process.execPath, [NEU, 'build', '--release'], 'neu build');

  /* --------------------------------------------------------- verificar -- */

  // Si falta `bin/`, `neu build` se salta cada objetivo en silencio y termina
  // con éxito dejando sólo resources.neu. Un build vacío tiene que fallar.
  const produced = [];
  const absent = [];
  for (const [suffix, label] of TARGETS) {
    const exe = path.join(outDir, `${binaryName}-${suffix}${suffix.startsWith('win') ? '.exe' : ''}`);
    if (fs.existsSync(exe)) produced.push([label, exe]);
    else absent.push(`${binaryName}-${suffix}`);
  }

  const resources = path.join(outDir, 'resources.neu');
  if (!fs.existsSync(resources)) absent.push('resources.neu');
  if (absent.length) {
    fail(`El build no produjo: ${absent.join(', ')}.`,
      'Comprueba que bin/ tiene los siete binarios:  npm run desktop:setup');
  }

  // Los binarios de Linux y macOS salen sin permiso de ejecución cuando se
  // compilan desde Windows —el CLI se salta el chmod si el anfitrión es
  // win32—, así que se corrige aquí siempre que el sistema tenga permisos
  // POSIX que corregir.
  if (process.platform !== 'win32') {
    for (const [, exe] of produced) fs.chmodSync(exe, 0o755);
  }

  title(`Veladura escritorio  ${config.version}`);
  for (const [label, exe] of produced) {
    console.log(`  ${label.padEnd(24)} ${path.basename(exe)}  ${formatBytes(fs.statSync(exe).size)}`);
  }
  console.log(`  ${'recursos'.padEnd(24)} resources.neu  ${formatBytes(fs.statSync(resources).size)}`);
  console.log('');
  console.log('  Cada binario necesita resources.neu al lado. Todo está en');
  console.log(`  ${here(outDir)}/ y también empaquetado en ${binaryName}-release.zip`);
  if (process.platform === 'win32') {
    console.log('');
    console.log('  Compilado desde Windows: los binarios de Linux y macOS van sin');
    console.log('  permiso de ejecución. Quien los reciba necesita  chmod +x <binario>');
  }
  console.log('');
}

/* ================================================================ ARRANQUE */

const USAGE = `
  node public/build.js [objetivo…] [--out <dir>]

  icons      los PNG del icono
  web        dist/web para hosting estático
  desktop    binarios de las siete plataformas
             sin objetivos, hace los tres
`;

function parseArgs(argv) {
  const out = { targets: [], outDir: path.join(ROOT, 'dist', 'web') };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { console.log(USAGE); process.exit(0); }
    else if (arg === '--out') out.outDir = path.resolve(ROOT, argv[++i] || '');
    else if (arg.startsWith('--out=')) out.outDir = path.resolve(ROOT, arg.slice(6));
    // Una opción desconocida no puede pasar por alto: sin esto, un `--help`
    // mal escrito lanzaría un release completo en silencio.
    else if (arg.startsWith('-')) fail(`Opción desconocida: ${arg}`, USAGE.trim());
    else out.targets.push(arg);
  }
  if (!out.targets.length) out.targets = ['icons', 'web', 'desktop'];
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  for (const target of args.targets) {
    if (target === 'icons') buildIcons();
    else if (target === 'web') await buildWeb(args.outDir);
    else if (target === 'desktop') await buildDesktop();
    else fail(`No sé construir "${target}".`, 'Objetivos:  icons · web · desktop');
  }
}

main().catch((err) => {
  console.error(`\n  El build falló: ${err.message}\n`);
  process.exitCode = 1;
});
