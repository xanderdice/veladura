#!/usr/bin/env node
/**
 * Veladura — servidor local completo
 *
 * Sirve esta misma carpeta y expone la API JSON respaldada por `workspace/`.
 * Sin dependencias a propósito: este archivo funciona en un clon recién hecho
 * aunque no haya red, y se puede arrancar solo con `npm run dev`.
 *
 * Con `--root` sirve cualquier otra carpeta sin API, que es como se comprueba
 * en local el build de la web estática antes de subirlo.
 *
 *   node public/server.js [--port 5173] [--host 127.0.0.1] [--open]
 *                         [--root dist/web] [--no-api]
 *
 * Secciones (en orden):
 *   ayudantes HTTP · tipos MIME · estáticos · proyectos · exportaciones ·
 *   rutas · arranque
 *
 * Las paletas y los degradados ya no viven aquí: están en `presets.js`, que
 * también carga el navegador. Este servidor es una de las tres plataformas
 * (localhost, web estática y escritorio), no la fuente de los datos.
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

// The same module the browser loads: one source of truth for the three
// platforms (servidor local, página estática y aplicación de escritorio).
import { GRADIENTS, PALETTES } from './presets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ============================================================== HTTP HELPERS */

/** Hard cap on a request body. Project saves carry base64 layer bitmaps, so
 *  this has to be generous — but not unbounded, or a bad client can OOM us. */
const MAX_BODY = 256 * 1024 * 1024; // 256 MB

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  const body = Buffer.from(String(text), 'utf8');
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, message, extra) {
  sendJson(res, status, { error: message, status, ...(extra || {}) });
}

/** Collect a request body, reject early once it exceeds MAX_BODY. */
function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;

    const fail = (err) => {
      if (done) return;
      done = true;
      req.destroy();
      reject(err);
    };

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        fail(Object.assign(new Error('Payload too large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', fail);
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
  });
}

async function readJson(req, limit = MAX_BODY) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Malformed JSON body'), { status: 400 });
  }
}

/** Filesystem-safe slug for user-supplied names. Never returns ''. */
function slugify(name, fallback = 'untitled') {
  const s = String(name || '')
    .normalize('NFKD')
    // strip combining marks left behind by NFKD (café -> cafe)
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64);
  return s || fallback;
}

function nowIso() {
  return new Date().toISOString();
}

/* ====================================================================== MIME */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function mimeFor(ext) {
  return TYPES[String(ext).toLowerCase()] || 'application/octet-stream';
}

/* ============================================================== STATIC FILES */

function contain(root, requestPath) {
  // Decode, drop query/hash, normalise separators, then resolve against root.
  let rel;
  try {
    rel = decodeURIComponent(requestPath.split('?')[0].split('#')[0]);
  } catch {
    return null; // malformed percent-encoding
  }
  rel = rel.replace(/\\/g, '/');
  if (rel.endsWith('/')) rel += 'index.html';
  const abs = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (abs !== root && !abs.startsWith(rootWithSep)) return null;
  return abs;
}

/**
 * Las herramientas viven en la misma carpeta que sirve el servidor, así que su
 * código sería descargable. No forman parte de la aplicación que corre el
 * navegador, de modo que sencillamente no se sirven.
 *
 * Es un filtro por nombre de archivo, y por eso sólo se aplica a la carpeta
 * propia: con `--root` apuntando a otro sitio no hay nada que ocultar y el
 * filtro sería un 404 arbitrario.
 */
const NOT_SERVED = new Set(['server.js', 'selftest.js', 'build.js', 'start.js']);

/**
 * @returns {Promise<boolean>} true cuando la petición ya está contestada.
 */
async function serveStatic(req, res, root, { hideOwnSource = true } = {}) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;

  const abs = contain(root, req.url || '/');
  if (!abs) return false;

  // El filtro va sobre la ruta ya resuelta, no sobre la URL cruda: `contain`
  // decodifica el porcentaje, así que comprobarlo antes dejaría pasar
  // `/server%2Ejs`. En minúsculas porque Windows abriría igual `/SERVER.JS`.
  if (hideOwnSource && NOT_SERVED.has(path.basename(abs).toLowerCase())) return false;

  let stat;
  try {
    stat = await fsp.stat(abs);
  } catch {
    return false;
  }
  if (stat.isDirectory()) {
    try {
      const indexPath = path.join(abs, 'index.html');
      stat = await fsp.stat(indexPath);
      return sendFile(req, res, indexPath, stat);
    } catch {
      return false;
    }
  }
  return sendFile(req, res, abs, stat);
}

function sendFile(req, res, abs, stat, status = 200) {
  const etag = `W/"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
  const type = mimeFor(path.extname(abs));

  // Source files change constantly while working on the editor, so revalidate
  // every time rather than trusting a max-age the user then has to fight.
  const headers = {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Last-Modified': stat.mtime.toUTCString(),
    ETag: etag,
    'Cache-Control': 'no-cache',
  };

  // Una página de error no se revalida: siempre se envía entera.
  if (status === 200 && req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    res.end();
    return true;
  }

  res.writeHead(status, headers);
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }

  const stream = fs.createReadStream(abs);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
  return true;
}

/* ============================================================= PROJECT STORE */

const INDEX = '_index.json';

class ProjectStore {
  constructor(dir) {
    this.dir = dir;
    this.indexPath = path.join(dir, INDEX);
    this.writeLock = Promise.resolve();
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
    try {
      await fsp.access(this.indexPath);
    } catch {
      await fsp.writeFile(this.indexPath, '[]', 'utf8');
    }
  }

  fileFor(id) {
    return path.join(this.dir, `${id}.json`);
  }

  async readIndex() {
    try {
      const raw = await fsp.readFile(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /** Serialise index writes: two concurrent saves must not clobber each other. */
  async updateIndex(mutate) {
    const run = this.writeLock.then(async () => {
      const list = await this.readIndex();
      const next = mutate(list) || list;
      await fsp.writeFile(this.indexPath, JSON.stringify(next, null, 2), 'utf8');
      return next;
    });
    // Keep the chain alive even if this link rejects.
    this.writeLock = run.catch(() => {});
    return run;
  }

  async list() {
    const list = await this.readIndex();
    return list.slice().sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  }

  async get(id) {
    const safe = slugify(id, '');
    if (!safe) throw Object.assign(new Error('Invalid project id'), { status: 400 });
    try {
      const raw = await fsp.readFile(this.fileFor(safe), 'utf8');
      return JSON.parse(raw);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        throw Object.assign(new Error('Project not found'), { status: 404 });
      }
      throw Object.assign(new Error('Project file is corrupt'), { status: 500 });
    }
  }

  /**
   * Create or overwrite. `id` is optional; when absent it is derived from the
   * project name and de-duplicated against the index.
   */
  async save(project, id) {
    if (!project || typeof project !== 'object') {
      throw Object.assign(new Error('Body must be a project object'), { status: 400 });
    }
    const name = String(project.name || 'Untitled').slice(0, 120);
    let key = slugify(id || project.id || name, 'project');

    const index = await this.readIndex();
    if (!id && !project.id) {
      const taken = new Set(index.map((e) => e.id));
      let candidate = key;
      let n = 2;
      while (taken.has(candidate)) candidate = `${key}-${n++}`;
      key = candidate;
    }

    const created = project.created || nowIso();
    const updated = nowIso();

    // The stored file is the project verbatim plus identity/timestamps. Note
    // that the index's `layers` is a *count*: merging it into the payload would
    // replace the project's layer array with a number.
    const payload = { ...project, id: key, name, created, updated };
    const json = JSON.stringify(payload);
    await fsp.writeFile(this.fileFor(key), json, 'utf8');

    const record = {
      id: key,
      name,
      width: Number(project.width) || 0,
      height: Number(project.height) || 0,
      layers: Array.isArray(project.layers) ? project.layers.length : 0,
      thumb: typeof project.thumb === 'string' ? project.thumb : '',
      created,
      updated,
      bytes: Buffer.byteLength(json),
    };

    await this.updateIndex((list) => {
      const at = list.findIndex((e) => e.id === key);
      if (at >= 0) list[at] = { ...list[at], ...record };
      else list.push(record);
      return list;
    });

    return record;
  }

  async remove(id) {
    const safe = slugify(id, '');
    if (!safe) throw Object.assign(new Error('Invalid project id'), { status: 400 });
    let existed = true;
    try {
      await fsp.unlink(this.fileFor(safe));
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
      existed = false;
    }
    await this.updateIndex((list) => list.filter((e) => e.id !== safe));
    if (!existed) throw Object.assign(new Error('Project not found'), { status: 404 });
    return { id: safe, deleted: true };
  }
}

/* ============================================================== EXPORT STORE */

const DATA_URL = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/;

const EXT_FOR = { png: '.png', jpeg: '.jpg', webp: '.webp' };

class ExportStore {
  constructor(dir) {
    this.dir = dir;
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
  }

  /**
   * @param {{name:string, dataUrl:string}[]} files
   * @param {string} [folder] optional sub-folder, e.g. a texture set name
   */
  async writeAll(files, folder) {
    if (!Array.isArray(files) || !files.length) {
      throw Object.assign(new Error('No files supplied'), { status: 400 });
    }
    const sub = folder ? slugify(folder, 'set') : '';
    const target = sub ? path.join(this.dir, sub) : this.dir;
    await fsp.mkdir(target, { recursive: true });

    const written = [];
    for (const file of files) {
      const match = DATA_URL.exec(String(file && file.dataUrl ? file.dataUrl : ''));
      if (!match) {
        throw Object.assign(new Error(`Unsupported image data for "${file && file.name}"`), {
          status: 400,
        });
      }
      const [, kind, b64] = match;
      const buf = Buffer.from(b64.replace(/\s+/g, ''), 'base64');
      const base = slugify(String(file.name || 'image').replace(/\.[a-z0-9]+$/i, ''), 'image');
      const filename = base + EXT_FOR[kind];
      const abs = path.join(target, filename);
      await fsp.writeFile(abs, buf);
      written.push({
        name: filename,
        bytes: buf.length,
        path: path.relative(process.cwd(), abs).replace(/\\/g, '/'),
      });
    }
    return written;
  }

  async list() {
    const out = [];
    const walk = async (dir, prefix) => {
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const abs = path.join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await walk(abs, rel);
        } else if (/\.(png|jpe?g|webp)$/i.test(entry.name)) {
          const stat = await fsp.stat(abs);
          out.push({ name: rel, bytes: stat.size, updated: stat.mtime.toISOString() });
        }
      }
    };
    await walk(this.dir, '');
    return out.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  }
}

/* ==================================================================== SERVER */

// Este archivo vive dentro de la carpeta que sirve. `--root` lo cambia, y por
// eso no es una constante: el manejador la lee en cada petición.
let PUBLIC_DIR = __dirname;
const ROOT = path.resolve(__dirname, '..');
const WORKSPACE = path.join(ROOT, 'workspace');

const VERSION = '1.0.0';

/* ---------------------------------------------------------------- args --- */

function parseArgs(argv) {
  const out = {
    port: Number(process.env.PORT) || 5173,
    host: process.env.HOST || '127.0.0.1',
    open: false,
    // Sirviendo otra carpeta y sin API, esto es un hosting estático de mentira:
    // es como se comprueba en local lo que se va a subir a producción.
    root: '',
    api: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') out.port = Number(argv[++i]) || out.port;
    else if (arg === '--host' || arg === '-h') out.host = argv[++i] || out.host;
    else if (arg === '--open' || arg === '-o') out.open = true;
    else if (arg === '--root' || arg === '-r') out.root = argv[++i] || out.root;
    else if (arg === '--no-api') out.api = false;
    else if (arg.startsWith('--port=')) out.port = Number(arg.slice(7)) || out.port;
    else if (arg.startsWith('--host=')) out.host = arg.slice(7) || out.host;
    else if (arg.startsWith('--root=')) out.root = arg.slice(7) || out.root;
  }
  return out;
}

const projects = new ProjectStore(path.join(WORKSPACE, 'projects'));
const exportsStore = new ExportStore(path.join(WORKSPACE, 'exports'));

/* ---------------------------------------------------------------- routes -- */

/** Route table: [method, RegExp, handler(req, res, match)] */
const routes = [
  ['GET', /^\/api\/health$/, async (req, res) => {
    sendJson(res, 200, {
      ok: true,
      app: 'Veladura',
      version: VERSION,
      node: process.version,
      platform: process.platform,
      workspace: path.relative(ROOT, WORKSPACE).replace(/\\/g, '/'),
      uptime: Math.round(process.uptime()),
    });
  }],

  ['GET', /^\/api\/projects$/, async (req, res) => {
    sendJson(res, 200, { projects: await projects.list() });
  }],

  ['POST', /^\/api\/projects$/, async (req, res) => {
    const body = await readJson(req);
    sendJson(res, 201, await projects.save(body, body.id));
  }],

  ['GET', /^\/api\/projects\/([^/]+)$/, async (req, res, m) => {
    sendJson(res, 200, await projects.get(decodeURIComponent(m[1])));
  }],

  ['PUT', /^\/api\/projects\/([^/]+)$/, async (req, res, m) => {
    const body = await readJson(req);
    sendJson(res, 200, await projects.save(body, decodeURIComponent(m[1])));
  }],

  ['DELETE', /^\/api\/projects\/([^/]+)$/, async (req, res, m) => {
    sendJson(res, 200, await projects.remove(decodeURIComponent(m[1])));
  }],

  ['GET', /^\/api\/exports$/, async (req, res) => {
    sendJson(res, 200, { files: await exportsStore.list() });
  }],

  ['POST', /^\/api\/exports$/, async (req, res) => {
    const body = await readJson(req);
    const files = Array.isArray(body.files) ? body.files : [body];
    const written = await exportsStore.writeAll(files, body.folder);
    sendJson(res, 201, { written, folder: body.folder || '' });
  }],

  ['GET', /^\/api\/palettes$/, async (req, res) => {
    sendJson(res, 200, { palettes: PALETTES });
  }],

  ['GET', /^\/api\/gradients$/, async (req, res) => {
    sendJson(res, 200, { gradients: GRADIENTS });
  }],
];

async function handleApi(req, res, pathname) {
  // Several routes share a path and differ only by method, so the path has to
  // be matched across the whole table before deciding it is a 405.
  const allowed = [];
  let hit = null;

  for (const [method, pattern, handler] of routes) {
    const match = pattern.exec(pathname);
    if (!match) continue;
    allowed.push(method);
    if (req.method === method && !hit) hit = { handler, match };
  }

  if (!allowed.length) return false;

  if (!hit) {
    res.setHeader('Allow', allowed.join(', '));
    sendError(res, 405, `${req.method} not allowed on ${pathname}`, { allow: allowed });
    return true;
  }

  try {
    await hit.handler(req, res, hit.match);
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    if (status >= 500) console.error(`[api] ${pathname}:`, err);
    sendError(res, status, (err && err.message) || 'Internal error');
  }
  return true;
}

/* --------------------------------------------------------------- server --- */

/** Modo estático: sin API y sirviendo otra carpeta. Lo fija `main()`. */
let staticOnly = false;

const server = http.createServer(async (req, res) => {
  const url = req.url || '/';
  const pathname = url.split('?')[0];

  res.setHeader('X-Content-Type-Options', 'nosniff');

  // Ocultar el código propio depende de qué carpeta se sirve, no del modo:
  // sirviendo otra carpeta no hay nada que ocultar y el filtro sería un 404
  // arbitrario, pero sirviendo la propia hay que ocultarlo siempre.
  const opts = { hideOwnSource: PUBLIC_DIR === __dirname };

  try {
    if (!staticOnly && pathname.startsWith('/api/')) {
      if (await handleApi(req, res, pathname)) return;
      sendError(res, 404, `No API route for ${pathname}`);
      return;
    }

    // Un hosting estático no acepta más que lecturas, y decirlo con 405 es
    // más honesto que un 404 que sugiere que la ruta no existe.
    if (staticOnly && req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end();
      return;
    }

    if (await serveStatic(req, res, PUBLIC_DIR, opts)) return;

    // Single-page app: unknown non-file GETs fall back to the editor shell.
    if ((req.method === 'GET' || req.method === 'HEAD') && !path.extname(pathname)) {
      req.url = '/index.html';
      if (await serveStatic(req, res, PUBLIC_DIR, opts)) return;
    }

    // Los hostings estáticos sirven su propio 404.html; el build web genera uno
    // y comprobarlo en local sólo tiene sentido si aquí se usa igual.
    if (staticOnly && (req.method === 'GET' || req.method === 'HEAD')) {
      const custom = contain(PUBLIC_DIR, '/404.html');
      const stat = custom ? await fsp.stat(custom).catch(() => null) : null;
      if (stat && sendFile(req, res, custom, stat, 404)) return;
    }

    sendError(res, 404, `Not found: ${pathname}`);
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) sendError(res, 500, 'Internal server error');
    else res.destroy();
  }
});

function openBrowser(url) {
  const cmd =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]];
  try {
    spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    /* opening a browser is a nicety, never a failure */
  }
}

/* ------------------------------------------------------------- lanzador -- */

/**
 * Cuando `npm start` nos arranca como proceso hijo, hablamos con él por IPC.
 *
 * No es un lujo: en Windows un padre no puede entregar señales a un hijo
 * —`child.kill()` es siempre `TerminateProcess`— así que sin este canal no hay
 * forma de avisar de que estamos escuchando, ni de que el puerto está ocupado,
 * ni de pedir un cierre ordenado. Lanzado a mano, `process.send` no existe y
 * todo esto no hace nada.
 */
function tellLauncher(message, afterSend) {
  if (typeof process.send !== 'function') {
    if (afterSend) afterSend();
    return;
  }
  try {
    // El callback es lo que garantiza que el mensaje salió: en Windows el
    // envío es asíncrono, así que salir justo después lo perdería.
    process.send(message, afterSend);
  } catch {
    if (afterSend) afterSend();
  }
}

/** Cierra escuchando primero, para no cortar una escritura de proyecto a medias. */
function gracefulExit() {
  server.close(() => process.exit(0));
  // Una conexión abierta no puede retrasar el cierre indefinidamente.
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('message', (message) => {
  if (message && message.type === 'shutdown') gracefulExit();
});

// Si el lanzador muere de golpe, el canal se cae. En Windows el Job Object de
// libuv ya nos llevaría por delante, pero en Linux y macOS este proceso está
// en su propio grupo y sobreviviría reteniendo el puerto: esto es lo que evita
// dejar un servidor huérfano.
process.on('disconnect', gracefulExit);

async function main() {
  const args = parseArgs(process.argv.slice(2));

  // Servir otra carpeta implica no tener API: el `workspace/` y sus rutas
  // pertenecen a esta aplicación, no a lo que sea que haya en esa carpeta.
  if (args.root) {
    PUBLIC_DIR = path.resolve(ROOT, args.root);
    staticOnly = true;
    if (!fs.existsSync(path.join(PUBLIC_DIR, 'index.html'))) {
      console.error(`\n  No hay ningún index.html en ${path.relative(process.cwd(), PUBLIC_DIR).replace(/\\/g, '/')}.`);
      console.error('  Si esperabas el build de la web:  npm run build:web\n');
      process.exit(1);
    }
  } else if (!args.api) {
    staticOnly = true;
  }

  // Sin API no hay nada que guardar, y crear `workspace/` daría a entender
  // que sí.
  if (!staticOnly) {
    await projects.init();
    await exportsStore.init();
  }

  server.on('error', (err) => {
    const code = (err && err.code) || 'UNKNOWN';
    if (code === 'EADDRINUSE') {
      console.error(`\n  Port ${args.port} is already in use.`);
      console.error(`  Try:  --port ${args.port + 1}\n`);
      // Salir sólo cuando el aviso haya salido de verdad; si no hay lanzador
      // el callback se llama igualmente.
      tellLauncher({ type: 'error', code, port: args.port }, () => process.exit(1));
      setTimeout(() => process.exit(1), 500).unref();
      return;
    }
    tellLauncher({ type: 'error', code, port: args.port });
    throw err;
  });

  server.listen(args.port, args.host, () => {
    const url = `http://${args.host === '0.0.0.0' ? 'localhost' : args.host}:${args.port}/`;
    tellLauncher({ type: 'ready', port: args.port, url });
    // Bajo `npm start` el resumen lo imprime el lanzador, que además sabe de
    // la ventana de escritorio: repetirlo aquí sólo duplicaría la pantalla.
    if (typeof process.send !== 'function') {
      const here = (dir) => path.relative(process.cwd(), dir).replace(/\\/g, '/') || '.';
      console.log('');
      console.log(`  Veladura  ${VERSION}${staticOnly ? '  (estático, sin API)' : ''}`);
      console.log('  ─────────────────────────────────────────');
      console.log(`  Editor      ${url}`);
      if (staticOnly) {
        console.log(`  Carpeta     ${here(PUBLIC_DIR)}`);
      } else {
        console.log(`  API         ${url}api/health`);
        console.log(`  Workspace   ${here(WORKSPACE)}`);
      }
      console.log('');
      console.log('  Ctrl+C to stop.');
      console.log('');
    }
    if (args.open) openBrowser(url);
  });
}

main().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});

