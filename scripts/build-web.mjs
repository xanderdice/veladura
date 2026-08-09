#!/usr/bin/env node
/**
 * GIMPX — build para hosting estático
 *
 * Copia `public/` a `dist/web/` quitando lo que sólo tiene sentido en el
 * servidor local o en el escritorio, y añade lo que hace falta para que la
 * página funcione en cualquier hosting estático (GitHub Pages, Netlify, S3…):
 * un service worker con la lista de archivos precacheados, un `404.html` que
 * devuelve la aplicación y un `.nojekyll`.
 *
 * El resultado es completamente relativo: sirve igual en la raíz de un dominio
 * que en un subdirectorio tipo `usuario.github.io/gimpx/`.
 *
 *   node scripts/build-web.mjs [--out dist/web]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'public');

/** Sólo sirven en localhost o en el escritorio: no van al build web. */
const EXCLUDE = new Set([
  'server.js',      // el servidor Node
  'selftest.js',    // la autocomprobación del servidor
  'neutralino.js',  // la biblioteca cliente del escritorio
]);

function parseArgs(argv) {
  const out = { outDir: path.join(ROOT, 'dist', 'web') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' || argv[i] === '-o') out.outDir = path.resolve(ROOT, argv[++i] || out.outDir);
    else if (argv[i].startsWith('--out=')) out.outDir = path.resolve(ROOT, argv[i].slice(6));
  }
  return out;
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

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Service worker generado, no escrito a mano: la lista de precache y la
 * versión salen del propio build, así que un despliegue nuevo invalida la
 * caché vieja sin que nadie tenga que acordarse de subir un número.
 */
function serviceWorker(version, assets) {
  return `/**
 * GIMPX — service worker (generado por scripts/build-web.mjs)
 *
 * La versión es el hash del contenido del build: al desplegar cambia sola y la
 * caché anterior se borra en 'activate'.
 */

const VERSION = ${JSON.stringify(version)};
const CACHE = \`gimpx-\${VERSION}\`;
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

/** Registro del service worker, inyectado sólo en el build estático. */
const REGISTER = `
<script>
  // Esta copia se sirve sin Node detrás, así que el editor puede ahorrarse la
  // petición a /api/health que hace para detectar el servidor local: en un
  // hosting estático sólo produciría un 404 en cada carga.
  window.GIMPX_STATIC = true;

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

async function main() {
  const { outDir } = parseArgs(process.argv.slice(2));

  await fsp.rm(outDir, { recursive: true, force: true });
  await fsp.mkdir(outDir, { recursive: true });

  const all = await walk(SOURCE);
  const files = all.filter((rel) => !EXCLUDE.has(rel));

  let total = 0;
  for (const rel of files) {
    const from = path.join(SOURCE, rel);
    const to = path.join(outDir, rel);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(from, to);
    total += (await fsp.stat(to)).size;
  }

  // El registro del SW va en el HTML del build, no en el fuente.
  const indexPath = path.join(outDir, 'index.html');
  let html = await fsp.readFile(indexPath, 'utf8');
  html = html.replace('</body>', `${REGISTER}</body>`);
  await fsp.writeFile(indexPath, html, 'utf8');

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

  const rel = path.relative(process.cwd(), outDir) || '.';
  console.log('');
  console.log(`  GIMPX web  ${version}`);
  console.log('  ─────────────────────────────────────────');
  console.log(`  Salida      ${rel.replace(/\\/g, '/')}`);
  console.log(`  Archivos    ${files.length + 3} (${formatBytes(total)})`);
  console.log(`  Excluidos   ${all.filter((f) => EXCLUDE.has(f)).join(', ') || '—'}`);
  console.log('');
  console.log('  Sube esa carpeta a cualquier hosting estático.');
  console.log('  Para verla en local:  npm run web:serve');
  console.log('');
}

main().catch((err) => {
  console.error('El build web falló:', err);
  process.exitCode = 1;
});
