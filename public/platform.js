/**
 * Veladura — capa de plataforma
 *
 * El editor corre en tres sitios y el código de la aplicación no debería
 * enterarse de en cuál está:
 *
 *   servidor   `npm start` — API JSON en /api, proyectos en workspace/
 *   escritorio Neutralino  — sistema de archivos nativo, diálogos nativos
 *   web        hosting estático — IndexedDB y descargas del navegador
 *
 * Este módulo detecta el anfitrión una sola vez al arrancar y deja en
 * `platform` un almacén de proyectos, un escritor de exportaciones y un
 * "guardar archivo" con la misma forma en los tres casos. Todo lo que no se
 * puede hacer en una plataforma se anuncia con una bandera (`supported`) en
 * lugar de fallar a mitad de camino.
 *
 * Secciones (en orden):
 *   ayudantes · almacén base · servidor · escritorio · web · detección
 */

import { downloadBlob } from './core.js';

/* ================================================================ HELPERS */

/** Mismo slug que usa el servidor: los tres almacenes generan los mismos ids. */
function slugify(name, fallback = 'untitled') {
  const s = String(name || '')
    .normalize('NFKD')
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

const DATA_URL = /^data:image\/(png|jpeg|webp);base64,(.+)$/;

const EXT_FOR = { png: '.png', jpeg: '.jpg', webp: '.webp' };

/** data URL → bytes, sin pasar por fetch (que no está disponible en file://). */
function dataUrlToBytes(dataUrl) {
  const match = DATA_URL.exec(String(dataUrl || ''));
  if (!match) return null;
  const binary = atob(match[2].replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, kind: match[1], ext: EXT_FOR[match[1]] };
}

function exportFileName(name, ext) {
  const base = slugify(String(name || 'image').replace(/\.[a-z0-9]+$/i, ''), 'image');
  return base + ext;
}

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

/**
 * Una promesa que no puede colgar el arranque.
 *
 * Las llamadas nativas de Neutralino viajan por un WebSocket: si la conexión
 * no llega a establecerse, la promesa no se resuelve ni se rechaza nunca. Sin
 * este límite, el editor se quedaría en una ventana en blanco para siempre en
 * lugar de caer a la plataforma web, que es peor pero funciona.
 */
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} no respondió en ${ms} ms`)), ms);
    }),
  ]);
}

/* ============================================================ BASE STORE */

/**
 * Lógica compartida de proyectos. Las subclases sólo aportan las primitivas
 * de lectura y escritura; el índice, los ids únicos y el registro que ve la
 * interfaz se calculan aquí para que servidor, escritorio y web coincidan.
 */
class ProjectStore {
  /* --- primitivas que implementa cada plataforma --- */
  async _readIndex() { return []; }
  async _writeIndex(_list) {}
  async _readProject(_id) { return null; }
  async _writeProject(_id, _json) {}
  async _deleteProject(_id) {}

  async list() {
    const list = await this._readIndex();
    return list.slice().sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  }

  async get(id) {
    const safe = slugify(id, '');
    if (!safe) throw fail('Identificador de proyecto no válido');
    const data = await this._readProject(safe);
    if (!data) throw fail('El proyecto no existe', 404);
    return data;
  }

  async save(project, id) {
    if (!project || typeof project !== 'object') throw fail('Se esperaba un proyecto');
    const name = String(project.name || 'Sin título').slice(0, 120);
    let key = slugify(id || project.id || name, 'project');

    const index = await this._readIndex();
    if (!id && !project.id) {
      const taken = new Set(index.map((e) => e.id));
      let candidate = key;
      let n = 2;
      while (taken.has(candidate)) candidate = `${key}-${n++}`;
      key = candidate;
    }

    const created = project.created || nowIso();
    const updated = nowIso();
    const payload = { ...project, id: key, name, created, updated };
    const json = JSON.stringify(payload);
    await this._writeProject(key, json, payload);

    // `layers` es un recuento en el índice: fusionarlo con el proyecto
    // sustituiría el array de capas por un número.
    const record = {
      id: key,
      name,
      width: Number(project.width) || 0,
      height: Number(project.height) || 0,
      layers: Array.isArray(project.layers) ? project.layers.length : 0,
      thumb: typeof project.thumb === 'string' ? project.thumb : '',
      created,
      updated,
      bytes: json.length,
    };

    const at = index.findIndex((e) => e.id === key);
    if (at >= 0) index[at] = { ...index[at], ...record };
    else index.push(record);
    await this._writeIndex(index);

    return record;
  }

  async remove(id) {
    const safe = slugify(id, '');
    if (!safe) throw fail('Identificador de proyecto no válido');
    await this._deleteProject(safe);
    const index = await this._readIndex();
    await this._writeIndex(index.filter((e) => e.id !== safe));
    return { id: safe, deleted: true };
  }
}

/* =============================================================== SERVIDOR */

const API = '/api';

async function request(path, options = {}) {
  const res = await fetch(API + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const text = await res.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: text.slice(0, 200) };
    }
  }
  if (!res.ok) {
    const message = (payload && payload.error) || `HTTP ${res.status}`;
    throw Object.assign(new Error(message), { status: res.status, payload });
  }
  return payload;
}

/** El servidor ya mantiene su propio índice, así que no usamos ProjectStore. */
const serverStore = {
  list: () => request('/projects').then((r) => r.projects || []),
  get: (id) => request(`/projects/${encodeURIComponent(id)}`),
  save: (project, id) =>
    (id
      ? request(`/projects/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(project) })
      : request('/projects', { method: 'POST', body: JSON.stringify(project) })),
  remove: (id) => request(`/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

const serverExports = {
  supported: true,
  label: 'workspace/exports',
  async write(files, folder) {
    const res = await request('/exports', {
      method: 'POST',
      body: JSON.stringify({ files: files.map((f) => ({ name: f.name, dataUrl: f.dataUrl })), folder }),
    });
    return res.written || [];
  },
};

/* ============================================================== ESCRITORIO */

/**
 * Neutralino no inyecta nada en el HTML: sirve sus globales en la ruta virtual
 * `/__neutralino_globals.js`, que `index.html` pide siempre (ver el hueco del
 * mismo nombre en esta carpeta). Cuando esa petición trae algo, estamos en el
 * escritorio; cuando trae el hueco vacío, no. Así la detección no necesita
 * cargar la biblioteca cliente ni arriesgar una petición que falle.
 */
function neutralinoDetected() {
  return typeof window !== 'undefined'
    && (window.NL_PORT !== undefined || window.NL_APPID !== undefined || window.NL_TOKEN !== undefined);
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = src;
    tag.onload = () => resolve();
    tag.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
    document.head.appendChild(tag);
  });
}

/** Carga neutralino.js, arranca el cliente y espera al evento `ready`. */
async function initNeutralino() {
  if (typeof window.Neutralino === 'undefined') await loadScript('neutralino.js');
  const NL = window.Neutralino;
  if (!NL) throw new Error('La biblioteca cliente de Neutralino no está disponible');

  const ready = new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    try { NL.events.on('ready', finish); } catch { /* versión sin eventos */ }
    // `ready` ya puede haberse disparado antes de que lleguemos aquí; el
    // arranque no puede quedarse colgado esperándolo.
    setTimeout(finish, 1500);
  });

  NL.init();
  await ready;
  return NL;
}

/**
 * Traza al registro nativo. Una aplicación de escritorio empaquetada no tiene
 * consola a la vista, así que lo que pase durante el arranque de la plataforma
 * tiene que quedar en algún sitio que se pueda leer después.
 */
function nativeLog(message, level = 'INFO') {
  try {
    window.Neutralino.debug.log(`[veladura] ${message}`, level);
  } catch { /* sin cliente nativo todavía: la consola del navegador ya lo tiene */ }
}

/** Envoltorios tolerantes: la API de archivos cambió de nombre entre versiones. */
const nlfs = {
  async mkdir(NL, path) {
    try { await NL.filesystem.createDirectory(path); } catch { /* ya existe */ }
  },
  async readText(NL, path) {
    return NL.filesystem.readFile(path);
  },
  async writeText(NL, path, text) {
    return NL.filesystem.writeFile(path, text);
  },
  async writeBinary(NL, path, bytes) {
    return NL.filesystem.writeBinaryFile(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  },
  async remove(NL, path) {
    if (typeof NL.filesystem.remove === 'function') return NL.filesystem.remove(path);
    return NL.filesystem.removeFile(path);
  },
  async readDir(NL, path) {
    try { return await NL.filesystem.readDirectory(path); } catch { return []; }
  },
  async stats(NL, path) {
    try { return await NL.filesystem.getStats(path); } catch { return null; }
  },
};

const INDEX_FILE = '_index.json';

class DesktopStore extends ProjectStore {
  constructor(NL, dir) {
    super();
    this.NL = NL;
    this.dir = dir;
  }

  _path(id) { return `${this.dir}/${id}.json`; }

  async _readIndex() {
    try {
      const raw = await nlfs.readText(this.NL, `${this.dir}/${INDEX_FILE}`);
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async _writeIndex(list) {
    await nlfs.writeText(this.NL, `${this.dir}/${INDEX_FILE}`, JSON.stringify(list, null, 2));
  }

  async _readProject(id) {
    try {
      return JSON.parse(await nlfs.readText(this.NL, this._path(id)));
    } catch {
      return null;
    }
  }

  async _writeProject(id, json) {
    await nlfs.writeText(this.NL, this._path(id), json);
  }

  async _deleteProject(id) {
    try { await nlfs.remove(this.NL, this._path(id)); } catch { /* ya no estaba */ }
  }
}

function desktopExports(NL, dir) {
  return {
    supported: true,
    label: dir,
    async write(files, folder) {
      const target = folder ? `${dir}/${slugify(folder, 'set')}` : dir;
      await nlfs.mkdir(NL, target);
      const written = [];
      for (const file of files) {
        const decoded = dataUrlToBytes(file.dataUrl);
        if (!decoded) throw fail(`Formato de imagen no admitido en "${file.name}"`);
        const filename = exportFileName(file.name, decoded.ext);
        const abs = `${target}/${filename}`;
        await nlfs.writeBinary(NL, abs, decoded.bytes);
        written.push({ name: filename, bytes: decoded.bytes.length, path: abs });
      }
      return written;
    },
  };
}

/* ===================================================================== WEB */

const DB_NAME = 'veladura';
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('No se pudo abrir IndexedDB'));
  });
}

/** Corre `run` dentro de una transacción y resuelve cuando ésta se confirma. */
function tx(db, stores, mode, run) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transacción cancelada'));
    try {
      run(...stores.map((s) => t.objectStore(s)));
    } catch (error) {
      try { t.abort(); } catch { /* ya abortada */ }
      reject(error);
    }
  });
}

function reqValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

class WebStore extends ProjectStore {
  constructor(db) {
    super();
    this.db = db;
  }

  async _readIndex() {
    const t = this.db.transaction('meta', 'readonly');
    const list = await reqValue(t.objectStore('meta').getAll());
    return Array.isArray(list) ? list : [];
  }

  async _writeIndex(list) {
    return tx(this.db, ['meta'], 'readwrite', (meta) => {
      meta.clear();
      for (const record of list) meta.put(record);
    });
  }

  async _readProject(id) {
    const t = this.db.transaction('projects', 'readonly');
    const row = await reqValue(t.objectStore('projects').get(id));
    return row ? row.data : null;
  }

  async _writeProject(id, json, payload) {
    return tx(this.db, ['projects'], 'readwrite', (projects) => {
      projects.put({ id, data: payload, bytes: json.length });
    });
  }

  async _deleteProject(id) {
    return tx(this.db, ['projects'], 'readwrite', (projects) => {
      projects.delete(id);
    });
  }
}

/**
 * Exportar a una carpeta desde una página web sólo es posible con la API de
 * acceso al sistema de archivos. Cuando existe, guardamos el permiso para no
 * volver a preguntar en cada exportación; cuando no, `supported` es falso y
 * el editor se limita a descargar los archivos.
 */
function webExports(db) {
  const available = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

  const readHandle = async () => {
    const t = db.transaction('handles', 'readonly');
    return reqValue(t.objectStore('handles').get('exports'));
  };
  const storeHandle = (handle) => tx(db, ['handles'], 'readwrite', (h) => { h.put(handle, 'exports'); });

  async function ensureDirectory() {
    let handle = null;
    try { handle = await readHandle(); } catch { handle = null; }
    if (handle) {
      const opts = { mode: 'readwrite' };
      let state = 'prompt';
      try { state = await handle.queryPermission(opts); } catch { state = 'prompt'; }
      if (state !== 'granted') {
        try { state = await handle.requestPermission(opts); } catch { state = 'denied'; }
      }
      if (state === 'granted') return handle;
    }
    handle = await window.showDirectoryPicker({ id: 'veladura-exports', mode: 'readwrite' });
    await storeHandle(handle);
    return handle;
  }

  return {
    supported: available,
    label: 'una carpeta que elijas',
    async chooseFolder() {
      const handle = await window.showDirectoryPicker({ id: 'veladura-exports', mode: 'readwrite' });
      await storeHandle(handle);
      return handle.name;
    },
    async write(files, folder) {
      if (!available) throw fail('Este navegador no permite escribir en una carpeta');
      let dir = await ensureDirectory();
      if (folder) dir = await dir.getDirectoryHandle(slugify(folder, 'set'), { create: true });
      const written = [];
      for (const file of files) {
        const decoded = dataUrlToBytes(file.dataUrl);
        if (!decoded) throw fail(`Formato de imagen no admitido en "${file.name}"`);
        const filename = exportFileName(file.name, decoded.ext);
        const fileHandle = await dir.getFileHandle(filename, { create: true });
        const stream = await fileHandle.createWritable();
        await stream.write(decoded.bytes);
        await stream.close();
        written.push({ name: filename, bytes: decoded.bytes.length, path: `${dir.name}/${filename}` });
      }
      return written;
    },
  };
}

/* ================================================================ SAVE FILE */

/**
 * Guardar un archivo suelto (un .veladura, un PNG exportado).
 *
 * En el navegador es una descarga. En el escritorio una descarga es poco
 * fiable —cada webview la trata a su manera—, así que ahí se abre el diálogo
 * nativo y se escribe el archivo directamente.
 */
function makeSaver(NL) {
  if (!NL) {
    return async (filename, blob) => {
      downloadBlob(blob, filename);
      return { path: filename, native: false };
    };
  }
  return async (filename, blob) => {
    const dot = filename.lastIndexOf('.');
    const ext = dot > 0 ? filename.slice(dot + 1) : '';
    const filters = ext
      ? [{ name: ext.toUpperCase(), extensions: [ext] }, { name: 'Todos', extensions: ['*'] }]
      : [{ name: 'Todos', extensions: ['*'] }];
    const path = await NL.os.showSaveDialog('Guardar', { defaultPath: filename, filters });
    if (!path) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await nlfs.writeBinary(NL, path, bytes);
    return { path, native: true };
  };
}

/* ================================================================ PLATAFORMA */

/**
 * Singleton que rellena `initPlatform()`. Se lee siempre en el momento de
 * usarlo, nunca se desestructura al importar: durante el arranque todavía es
 * la plataforma web por defecto.
 */
export const platform = {
  id: 'web',
  label: 'Navegador',
  /** Dónde viven los proyectos, tal cual se le enseña al usuario. */
  storageLabel: 'este navegador',
  /** false cuando no hay un almacén de proyectos con nombre (nunca, hoy). */
  hasProjects: true,
  store: null,
  exports: { supported: false, label: '', write: async () => [] },
  saveFile: async (filename, blob) => { downloadBlob(blob, filename); return { path: filename, native: false }; },
  ready: false,
  /** Motivo por el que se degradó, si se degradó. */
  note: '',
};

/** ¿Responde el servidor local? Con límite de tiempo: no bloquea el arranque. */
async function serverReachable(timeout = 2500) {
  // El build estático se marca a sí mismo: allí no hay API que buscar y la
  // petición sólo dejaría un 404 en la consola de cada visitante.
  if (window.VELADURA_STATIC) return false;
  if (typeof fetch !== 'function' || location.protocol === 'file:') return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${API}/health`, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) return false;
    const body = await res.json();
    return !!(body && body.ok);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function initDesktop() {
  const NL = await initNeutralino();
  nativeLog(`cliente nativo listo (Neutralino ${window.NL_VERSION || '?'} en ${window.NL_OS || '?'})`);

  // El directorio de la aplicación puede ser de sólo lectura una vez
  // instalada, así que el trabajo del usuario vive en Documentos.
  let base;
  try {
    base = `${await NL.os.getPath('documents')}/Veladura`;
  } catch (error) {
    nativeLog(`os.getPath('documents') falló (${error.message}); se usa el directorio de la aplicación`, 'WARNING');
    base = `${window.NL_PATH || '.'}/workspace`;
  }
  const projectsDir = `${base}/projects`;
  const exportsDir = `${base}/exports`;
  await nlfs.mkdir(NL, base);
  await nlfs.mkdir(NL, projectsDir);
  await nlfs.mkdir(NL, exportsDir);

  Object.assign(platform, {
    id: 'desktop',
    label: `Escritorio (Neutralino ${window.NL_VERSION || ''})`.trim(),
    storageLabel: projectsDir,
    store: new DesktopStore(NL, projectsDir),
    exports: desktopExports(NL, exportsDir),
    saveFile: makeSaver(NL),
    native: NL,
  });
  nativeLog(`almacén de proyectos en ${projectsDir}`);
}

async function initServer() {
  Object.assign(platform, {
    id: 'server',
    label: 'Servidor local',
    storageLabel: 'workspace/projects',
    store: serverStore,
    exports: serverExports,
    saveFile: makeSaver(null),
  });
}

async function initWeb(note = '') {
  let store = null;
  let exportsApi = { supported: false, label: '', write: async () => [] };
  try {
    const db = await openDb();
    store = new WebStore(db);
    exportsApi = webExports(db);
  } catch (error) {
    // Modo privado sin IndexedDB: el editor sigue funcionando con archivos.
    note = note || `Sin almacenamiento local: ${error.message}`;
  }
  Object.assign(platform, {
    id: 'web',
    label: 'Navegador',
    storageLabel: 'este navegador (IndexedDB)',
    hasProjects: !!store,
    store,
    exports: exportsApi,
    saveFile: makeSaver(null),
    note,
  });
}

/**
 * Decide la plataforma y monta el almacén correspondiente. Idempotente: sólo
 * el primer arranque hace trabajo.
 */
export async function initPlatform() {
  if (platform.ready) return platform;
  try {
    if (neutralinoDetected()) {
      await withTimeout(initDesktop(), 6000, 'la API nativa de Neutralino');
    } else if (await serverReachable()) {
      await initServer();
    } else {
      await initWeb();
    }
  } catch (error) {
    console.warn('[platform] la plataforma preferida falló, se usa el navegador:', error);
    nativeLog(`la plataforma nativa falló: ${error && error.stack ? error.stack : error}`, 'ERROR');
    await initWeb(`No se pudo iniciar la plataforma nativa: ${error.message}`);
  }

  platform.ready = true;
  return platform;
}

export { slugify, dataUrlToBytes };
