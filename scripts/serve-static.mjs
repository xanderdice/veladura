#!/usr/bin/env node
/**
 * GIMPX — servidor estático de comprobación
 *
 * Sirve una carpeta y nada más: sin `/api`, sin escribir en disco. Es lo más
 * parecido a un hosting estático que se puede tener en local, y es la forma de
 * comprobar que el editor arranca de verdad sin servidor detrás (paletas
 * locales, proyectos en IndexedDB, exportar por descarga).
 *
 *   node scripts/serve-static.mjs [--root dist/web] [--port 5174] [--open]
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function parseArgs(argv) {
  const out = {
    root: path.join(ROOT, 'dist', 'web'),
    port: Number(process.env.PORT) || 5174,
    host: '127.0.0.1',
    open: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root' || arg === '-r') out.root = path.resolve(ROOT, argv[++i] || out.root);
    else if (arg === '--port' || arg === '-p') out.port = Number(argv[++i]) || out.port;
    else if (arg === '--host') out.host = argv[++i] || out.host;
    else if (arg === '--open' || arg === '-o') out.open = true;
    else if (arg.startsWith('--root=')) out.root = path.resolve(ROOT, arg.slice(7));
    else if (arg.startsWith('--port=')) out.port = Number(arg.slice(7)) || out.port;
  }
  return out;
}

/** Resuelve dentro de `root` o devuelve null: nada de subir con `..`. */
function contain(root, requestPath) {
  let rel;
  try {
    rel = decodeURIComponent(requestPath.split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  rel = rel.replace(/\\/g, '/');
  if (rel.endsWith('/')) rel += 'index.html';
  const abs = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (abs !== root && !abs.startsWith(rootWithSep)) return null;
  return abs;
}

function openBrowser(url) {
  const cmd =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]];
  try {
    spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* abrir el navegador es una comodidad, nunca un fallo */ }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(path.join(args.root, 'index.html'))) {
    console.error(`\n  No hay ningún build en ${path.relative(process.cwd(), args.root)}.`);
    console.error('  Ejecuta primero:  npm run build:web\n');
    process.exit(1);
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end();
      return;
    }

    let abs = contain(args.root, req.url || '/');
    let stat = abs ? await fsp.stat(abs).catch(() => null) : null;
    if (stat && stat.isDirectory()) {
      abs = path.join(abs, 'index.html');
      stat = await fsp.stat(abs).catch(() => null);
    }

    // Igual que un hosting estático con reescritura a la SPA.
    if (!stat && !path.extname((req.url || '/').split('?')[0])) {
      abs = path.join(args.root, 'index.html');
      stat = await fsp.stat(abs).catch(() => null);
    }

    if (!stat) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404');
      return;
    }

    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(abs).pipe(res).on('error', () => res.destroy());
  });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`\n  El puerto ${args.port} está ocupado. Prueba --port ${args.port + 1}\n`);
      process.exit(1);
    }
    throw err;
  });

  server.listen(args.port, args.host, () => {
    const url = `http://${args.host}:${args.port}/`;
    console.log('');
    console.log('  GIMPX  (build estático, sin API)');
    console.log('  ─────────────────────────────────────────');
    console.log(`  Editor      ${url}`);
    console.log(`  Carpeta     ${path.relative(process.cwd(), args.root).replace(/\\/g, '/')}`);
    console.log('');
    console.log('  Ctrl+C para parar.');
    console.log('');
    if (args.open) openBrowser(url);
  });
}

main().catch((err) => {
  console.error('No se pudo arrancar:', err);
  process.exit(1);
});
