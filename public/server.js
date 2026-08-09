#!/usr/bin/env node
/**
 * GIMPX — servidor local completo
 *
 * Sirve esta misma carpeta y expone la API JSON respaldada por `workspace/`.
 * Sin dependencias a propósito: `npm start` funciona en un clon recién hecho
 * aunque no haya red.
 *
 *   node public/server.js [--port 5173] [--host 127.0.0.1] [--open]
 *
 * Secciones (en orden):
 *   ayudantes HTTP · tipos MIME · estáticos · proyectos · exportaciones ·
 *   datos integrados · rutas · arranque
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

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
 * @returns {Promise<boolean>} true when the request was answered.
 */
/**
 * The server now lives inside the directory it serves, so its own source and
 * the self-test would otherwise be downloadable. They are not part of the app
 * the browser runs, so they are simply not served.
 */
const NOT_SERVED = new Set(['server.js', 'selftest.js']);

async function serveStatic(req, res, root) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (NOT_SERVED.has(path.basename((req.url || '').split('?')[0]))) return false;

  const abs = contain(root, req.url || '/');
  if (!abs) return false;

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

function sendFile(req, res, abs, stat) {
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

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    res.end();
    return true;
  }

  res.writeHead(200, headers);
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

/* ============================================================= BUILT-IN DATA */

/** Built-in swatch palettes, served at /api/palettes. */
const PALETTES = [
  {
    "id": "gimpx-default",
    "name": "GIMPX Default",
    "colors": [
      "#000000",
      "#404040",
      "#808080",
      "#c0c0c0",
      "#ffffff",
      "#7f0000",
      "#ff0000",
      "#ff7f00",
      "#ffff00",
      "#7fff00",
      "#00ff00",
      "#00ff7f",
      "#00ffff",
      "#007fff",
      "#0000ff",
      "#7f00ff",
      "#ff00ff",
      "#ff007f",
      "#8b5a2b",
      "#c8a165"
    ]
  },
  {
    "id": "grayscale",
    "name": "Grayscale 16",
    "colors": [
      "#000000",
      "#111111",
      "#222222",
      "#333333",
      "#444444",
      "#555555",
      "#666666",
      "#777777",
      "#888888",
      "#999999",
      "#aaaaaa",
      "#bbbbbb",
      "#cccccc",
      "#dddddd",
      "#eeeeee",
      "#ffffff"
    ]
  },
  {
    "id": "skin-tones",
    "name": "Skin Tones",
    "colors": [
      "#3b2219",
      "#5c3a2e",
      "#7a4f3a",
      "#95674a",
      "#b07d5c",
      "#c69373",
      "#d9a88a",
      "#e8bfa0",
      "#f2d3ba",
      "#f8e5d4"
    ]
  },
  {
    "id": "pico-8",
    "name": "PICO-8",
    "colors": [
      "#000000",
      "#1d2b53",
      "#7e2553",
      "#008751",
      "#ab5236",
      "#5f574f",
      "#c2c3c7",
      "#fff1e8",
      "#ff004d",
      "#ffa300",
      "#ffec27",
      "#00e436",
      "#29adff",
      "#83769c",
      "#ff77a8",
      "#ffccaa"
    ]
  },
  {
    "id": "endesga-32",
    "name": "Endesga 32",
    "colors": [
      "#be4a2f",
      "#d77643",
      "#ead4aa",
      "#e4a672",
      "#b86f50",
      "#733e39",
      "#3e2731",
      "#a22633",
      "#e43b44",
      "#f77622",
      "#feae34",
      "#fee761",
      "#63c74d",
      "#3e8948",
      "#265c42",
      "#193c3e",
      "#124e89",
      "#0099db",
      "#2ce8f5",
      "#ffffff",
      "#c0cbdc",
      "#8b9bb4",
      "#5a6988",
      "#3a4466",
      "#262b44",
      "#181425",
      "#ff0044",
      "#68386c",
      "#b55088",
      "#f6757a",
      "#e8b796",
      "#c28569"
    ]
  },
  {
    "id": "terrain",
    "name": "Terrain / Landscape",
    "colors": [
      "#1b3b1a",
      "#2d5a27",
      "#4a7c3f",
      "#6b9b5c",
      "#8fb87c",
      "#b8ad7d",
      "#c9a86a",
      "#a58252",
      "#7d6244",
      "#5c4a38",
      "#8a8577",
      "#b3b0a5",
      "#d9d7d0",
      "#f0efeb",
      "#3d5a80",
      "#5e8bb5"
    ]
  },
  {
    "id": "metal",
    "name": "Metal & Rust",
    "colors": [
      "#0f0f10",
      "#1f2124",
      "#35383d",
      "#4d5157",
      "#6a6f76",
      "#8d949c",
      "#b3bac2",
      "#dfe4ea",
      "#5a3821",
      "#7a4a26",
      "#9c5f2c",
      "#b8763a",
      "#c98c4d",
      "#8c5b3f",
      "#6d4530",
      "#3f2a1e"
    ]
  },
  {
    "id": "pastel",
    "name": "Soft Pastel",
    "colors": [
      "#ffd6e0",
      "#ffefcf",
      "#fdffb6",
      "#caffbf",
      "#9bf6ff",
      "#a0c4ff",
      "#bdb2ff",
      "#ffc6ff",
      "#f1faee",
      "#e9ecef"
    ]
  }
];

/** Built-in gradient presets, served at /api/gradients. */
const GRADIENTS = [
  {
    "id": "fg-bg",
    "name": "FG to BG",
    "stops": null
  },
  {
    "id": "fg-transparent",
    "name": "FG to Transparent",
    "stops": null
  },
  {
    "id": "sunrise",
    "name": "Sunrise",
    "stops": [
      {
        "at": 0,
        "color": "#0b1a3a"
      },
      {
        "at": 0.45,
        "color": "#c94b4b"
      },
      {
        "at": 0.75,
        "color": "#f2994a"
      },
      {
        "at": 1,
        "color": "#ffe29f"
      }
    ]
  },
  {
    "id": "deep-sea",
    "name": "Deep Sea",
    "stops": [
      {
        "at": 0,
        "color": "#020d1a"
      },
      {
        "at": 0.5,
        "color": "#0f4c75"
      },
      {
        "at": 1,
        "color": "#7fe3ff"
      }
    ]
  },
  {
    "id": "copper",
    "name": "Copper",
    "stops": [
      {
        "at": 0,
        "color": "#2b1a10"
      },
      {
        "at": 0.4,
        "color": "#a8642c"
      },
      {
        "at": 0.7,
        "color": "#e2a35a"
      },
      {
        "at": 1,
        "color": "#fff0d0"
      }
    ]
  },
  {
    "id": "toxic",
    "name": "Toxic",
    "stops": [
      {
        "at": 0,
        "color": "#08130a"
      },
      {
        "at": 0.5,
        "color": "#2ecc40"
      },
      {
        "at": 1,
        "color": "#eaff6b"
      }
    ]
  },
  {
    "id": "spectrum",
    "name": "Full Spectrum",
    "stops": [
      {
        "at": 0,
        "color": "#ff0000"
      },
      {
        "at": 0.17,
        "color": "#ffff00"
      },
      {
        "at": 0.33,
        "color": "#00ff00"
      },
      {
        "at": 0.5,
        "color": "#00ffff"
      },
      {
        "at": 0.67,
        "color": "#0000ff"
      },
      {
        "at": 0.83,
        "color": "#ff00ff"
      },
      {
        "at": 1,
        "color": "#ff0000"
      }
    ]
  },
  {
    "id": "grayscale",
    "name": "Grayscale",
    "stops": [
      {
        "at": 0,
        "color": "#000000"
      },
      {
        "at": 1,
        "color": "#ffffff"
      }
    ]
  },
  {
    "id": "neon-night",
    "name": "Neon Night",
    "stops": [
      {
        "at": 0,
        "color": "#12002e"
      },
      {
        "at": 0.5,
        "color": "#8f00ff"
      },
      {
        "at": 1,
        "color": "#00e5ff"
      }
    ]
  }
];

/* ==================================================================== SERVER */

// This file sits inside the directory it serves.
const PUBLIC_DIR = __dirname;
const ROOT = path.resolve(__dirname, '..');
const WORKSPACE = path.join(ROOT, 'workspace');

const VERSION = '1.0.0';

/* ---------------------------------------------------------------- args --- */

function parseArgs(argv) {
  const out = { port: Number(process.env.PORT) || 5173, host: process.env.HOST || '127.0.0.1', open: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') out.port = Number(argv[++i]) || out.port;
    else if (arg === '--host' || arg === '-h') out.host = argv[++i] || out.host;
    else if (arg === '--open' || arg === '-o') out.open = true;
    else if (arg.startsWith('--port=')) out.port = Number(arg.slice(7)) || out.port;
    else if (arg.startsWith('--host=')) out.host = arg.slice(7) || out.host;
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
      app: 'GIMPX',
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

const server = http.createServer(async (req, res) => {
  const url = req.url || '/';
  const pathname = url.split('?')[0];

  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (pathname.startsWith('/api/')) {
      if (await handleApi(req, res, pathname)) return;
      sendError(res, 404, `No API route for ${pathname}`);
      return;
    }

    if (await serveStatic(req, res, PUBLIC_DIR)) return;

    // Single-page app: unknown non-file GETs fall back to the editor shell.
    if ((req.method === 'GET' || req.method === 'HEAD') && !path.extname(pathname)) {
      req.url = '/index.html';
      if (await serveStatic(req, res, PUBLIC_DIR)) return;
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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await projects.init();
  await exportsStore.init();

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`\n  Port ${args.port} is already in use.`);
      console.error(`  Try:  node server/index.js --port ${args.port + 1}\n`);
      process.exit(1);
    }
    throw err;
  });

  server.listen(args.port, args.host, () => {
    const url = `http://${args.host === '0.0.0.0' ? 'localhost' : args.host}:${args.port}/`;
    console.log('');
    console.log('  GIMPX  ' + VERSION);
    console.log('  ─────────────────────────────────────────');
    console.log(`  Editor      ${url}`);
    console.log(`  API         ${url}api/health`);
    console.log(`  Workspace   ${path.relative(process.cwd(), WORKSPACE) || '.'}`);
    console.log('');
    console.log('  Ctrl+C to stop.');
    console.log('');
    if (args.open) openBrowser(url);
  });
}

main().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});

