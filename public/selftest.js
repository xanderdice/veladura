#!/usr/bin/env node
/**
 * Headless check for the server half of Veladura: `npm run check`.
 *
 * Boots a real server on an ephemeral port, exercises every route, and cleans
 * up after itself. No browser and no dependencies involved, so this is the
 * check that can run anywhere.
 *
 *   node public/selftest.js
 */

import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function ok(name) {
  passed += 1;
  console.log(`  [32m✓[0m ${name}`);
}
function bad(name, detail) {
  failed += 1;
  console.log(`  [31m✗[0m ${name}\n      ${detail}`);
}
function check(name, condition, detail = '') {
  if (condition) ok(name);
  else bad(name, detail || 'condición falsa');
}

function request(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: urlPath,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* not every route returns JSON */ }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Corre un script de Node hasta el final y devuelve su salida. */
function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ code: -1, out, err: String(e.message) }));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

/**
 * Arranca el servidor como lo hace `npm start` —con canal IPC— y recoge lo que
 * dice por él. Con `keepBusy`, ocupa antes el puerto para provocar EADDRINUSE.
 */
async function serverOverIpc(port, { keepBusy = false } = {}) {
  let blocker = null;
  if (keepBusy) {
    blocker = net.createServer(() => {});
    await new Promise((resolve) => blocker.listen(port, '127.0.0.1', resolve));
  }

  const child = spawn(process.execPath, [path.join(__dirname, 'server.js'), '--port', String(port)], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });

  const result = { port, ready: null, error: null, code: null, signal: null, closedByRequest: false };
  try {
    await new Promise((resolve) => {
      const done = () => resolve();
      child.on('message', (message) => {
        if (!message) return;
        if (message.type === 'ready') {
          result.ready = message;
          // Y ahora la otra mitad del contrato: pedirle que se cierre.
          child.send({ type: 'shutdown' });
        } else if (message.type === 'error') {
          result.error = message;
        }
      });
      child.on('exit', (code, signal) => {
        result.code = code;
        result.signal = signal;
        result.closedByRequest = !!result.ready && code === 0 && !signal;
        done();
      });
      setTimeout(() => { try { child.kill(); } catch { /* ya salió */ } }, 15000).unref();
    });
  } finally {
    if (blocker) await new Promise((resolve) => blocker.close(resolve));
  }
  return result;
}

/**
 * Arranca el servidor con los argumentos dados, espera a que confirme por IPC
 * y deja correr `fn` contra él antes de pedirle el cierre.
 */
async function withServer(extraArgs, fn) {
  const port = 5800 + Math.floor(Math.random() * 500);
  const child = spawn(
    process.execPath,
    [path.join(__dirname, 'server.js'), '--port', String(port), ...extraArgs],
    { cwd: ROOT, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
  );
  try {
    const up = await new Promise((resolve) => {
      child.on('message', (m) => { if (m && m.type === 'ready') resolve(true); });
      child.on('exit', () => resolve(false));
      setTimeout(() => resolve(false), 15000).unref();
    });
    if (!up) throw new Error(`el servidor no arrancó con ${extraArgs.join(' ')}`);
    await fn(port);
  } finally {
    try { child.send({ type: 'shutdown' }); } catch { /* ya salió */ }
    await new Promise((resolve) => {
      if (child.exitCode !== null) { resolve(); return; }
      child.on('exit', resolve);
      setTimeout(() => { try { child.kill(); } catch { /* ya salió */ } resolve(); }, 5000).unref();
    });
  }
}

async function waitForServer(port, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await request(port, 'GET', '/api/health');
      if (res.status === 200) return true;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/** A 1x1 transparent PNG, enough to exercise the export writer. */
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function main() {
  const port = 5100 + Math.floor(Math.random() * 700);
  console.log(`\n  Veladura — autocomprobación del servidor (puerto ${port})\n`);

  const child = spawn(process.execPath, [path.join(__dirname, 'server.js'), '--port', String(port)], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  const stop = () => { try { child.kill(); } catch { /* already gone */ } };
  process.on('exit', stop);

  try {
    if (!(await waitForServer(port))) {
      bad('el servidor arranca', 'no respondió en /api/health');
      throw new Error('servidor no disponible');
    }
    ok('el servidor arranca');

    /* ---------------------------------------------------------- health --- */
    const health = await request(port, 'GET', '/api/health');
    check('GET /api/health', health.status === 200 && health.json && health.json.ok === true, health.text);

    /* ---------------------------------------------------------- static --- */
    const index = await request(port, 'GET', '/');
    check('GET / sirve el editor',
      index.status === 200 && index.text.includes('Veladura'), `status ${index.status}`);
    check('index.html se sirve como HTML',
      String(index.headers['content-type']).includes('text/html'), index.headers['content-type']);

    for (const bundle of ['app.js', 'core.js', 'ui.js', 'tools.js', 'filters.js', 'io.js', 'commands.js',
      'platform.js', 'presets.js']) {
      const res = await request(port, 'GET', `/${bundle}`);
      check(`GET /${bundle} con MIME de módulo`,
        res.status === 200 && String(res.headers['content-type']).includes('text/javascript'),
        `${res.status} ${res.headers['content-type']}`);
    }

    const css = await request(port, 'GET', '/style.css');
    check('GET /style.css', css.status === 200 && String(css.headers['content-type']).includes('text/css'),
      `${css.status}`);

    const missing = await request(port, 'GET', '/no-existe.js');
    check('un archivo inexistente da 404', missing.status === 404, `status ${missing.status}`);

    // Las herramientas viven dentro de la carpeta que sirve el servidor: su
    // código no forma parte de la aplicación y no debe descargarse.
    for (const own of ['/server.js', '/selftest.js', '/build.js', '/start.js']) {
      const res = await request(port, 'GET', own);
      check(`${own} no se sirve`, res.status === 404, `status ${res.status}`);
    }

    // Y las variantes escapadas, que es por donde se colaría: el filtro mira
    // la ruta ya resuelta, no el texto de la URL. Sin un punto literal la
    // petición acaba en el respaldo a la aplicación, así que lo que se
    // comprueba aquí no es el código de estado sino que no salga código.
    for (const escaped of ['/server%2Ejs', '/SERVER.JS', '/start%2Ejs', '/Build.JS']) {
      const res = await request(port, 'GET', escaped);
      check(`${escaped} no filtra código`, !res.text.includes('#!/usr/bin/env node'),
        res.text.slice(0, 60));
    }

    /* -------------------------------------------------------- security --- */
    for (const attack of [
      '/../package.json',
      '/../../package.json',
      '/%2e%2e/package.json',
      '/js/../../package.json',
      '/..%2fpackage.json',
    ]) {
      const res = await request(port, 'GET', attack);
      const leaked = res.status === 200 && res.text.includes('"name": "veladura"');
      check(`traversal bloqueado: ${attack}`, !leaked, `status ${res.status}`);
    }

    /* ---------------------------------------------------------- assets --- */
    const palettes = await request(port, 'GET', '/api/palettes');
    check('GET /api/palettes',
      palettes.status === 200 && Array.isArray(palettes.json.palettes) && palettes.json.palettes.length > 0,
      palettes.text.slice(0, 120));

    const gradients = await request(port, 'GET', '/api/gradients');
    check('GET /api/gradients',
      gradients.status === 200 && Array.isArray(gradients.json.gradients) && gradients.json.gradients.length > 0,
      gradients.text.slice(0, 120));

    // La API y el navegador tienen que ver exactamente los mismos datos: en la
    // web estática y en el escritorio no hay API, y el editor carga presets.js
    // directamente. Si divergen, las paletas cambian según dónde se abra.
    const presets = await import('./presets.js');
    check('las paletas de la API salen de presets.js',
      palettes.json.palettes.length === presets.PALETTES.length
      && palettes.json.palettes[0].id === presets.PALETTES[0].id,
      `${palettes.json.palettes.length} vs ${presets.PALETTES.length}`);
    check('los degradados de la API salen de presets.js',
      gradients.json.gradients.length === presets.GRADIENTS.length
      && gradients.json.gradients[0].id === presets.GRADIENTS[0].id,
      `${gradients.json.gradients.length} vs ${presets.GRADIENTS.length}`);

    /* ------------------------------------------------------ plataformas -- */
    // El hueco de las globales de Neutralino tiene que responder 200 también
    // aquí: si diera 404, la detección de plataforma dejaría un error en la
    // consola cada vez que se abre el editor fuera del escritorio.
    const globals = await request(port, 'GET', '/__neutralino_globals.js');
    check('el hueco de las globales de Neutralino se sirve',
      globals.status === 200 && !globals.text.includes('NL_TOKEN='), `status ${globals.status}`);

    const manifest = await request(port, 'GET', '/manifest.webmanifest');
    check('GET /manifest.webmanifest instalable',
      manifest.status === 200
      && String(manifest.headers['content-type']).includes('application/manifest+json')
      && manifest.json && Array.isArray(manifest.json.icons) && manifest.json.icons.length > 0,
      `${manifest.status} ${manifest.headers['content-type']}`);

    for (const icon of ['/icon.png', '/icon-192.png']) {
      const res = await request(port, 'GET', icon);
      check(`GET ${icon}`,
        res.status === 200 && String(res.headers['content-type']).includes('image/png'),
        `${res.status} ${res.headers['content-type']}`);
    }

    /* -------------------------------------------------------- projects --- */
    const project = {
      format: 'veladura-project',
      version: 2,
      name: 'Autocomprobación',
      width: 64,
      height: 48,
      layers: [{ name: 'Fondo', canvas: TINY_PNG }, { name: 'Capa 2', canvas: null }],
      thumb: TINY_PNG,
    };

    const created = await request(port, 'POST', '/api/projects', project);
    check('POST /api/projects crea', created.status === 201 && !!created.json.id, created.text.slice(0, 160));
    const id = created.json && created.json.id;

    const fetched = await request(port, 'GET', `/api/projects/${id}`);
    check('GET /api/projects/:id devuelve el proyecto', fetched.status === 200 && !!fetched.json, `status ${fetched.status}`);
    check('las capas siguen siendo un array (no el recuento)',
      Array.isArray(fetched.json && fetched.json.layers) && fetched.json.layers.length === 2,
      `layers = ${JSON.stringify(fetched.json && fetched.json.layers)}`.slice(0, 120));
    check('los datos de la capa sobreviven',
      fetched.json.layers[0].canvas === TINY_PNG, 'el bitmap cambió');

    const listed = await request(port, 'GET', '/api/projects');
    const entry = listed.json.projects.find((p) => p.id === id);
    check('GET /api/projects lista el proyecto', !!entry, listed.text.slice(0, 160));
    check('el índice guarda el recuento de capas', entry && entry.layers === 2, JSON.stringify(entry));

    const updated = await request(port, 'PUT', `/api/projects/${id}`, { ...project, name: 'Renombrado' });
    check('PUT /api/projects/:id actualiza', updated.status === 200 && updated.json.name === 'Renombrado', updated.text.slice(0, 160));

    const notFound = await request(port, 'GET', '/api/projects/no-existe-jamas');
    check('un proyecto inexistente da 404', notFound.status === 404, `status ${notFound.status}`);

    const wrongMethod = await request(port, 'PATCH', '/api/projects');
    check('un método no permitido da 405 con Allow',
      wrongMethod.status === 405 && String(wrongMethod.headers.allow || '').includes('POST'),
      `${wrongMethod.status} allow=${wrongMethod.headers.allow}`);

    const removed = await request(port, 'DELETE', `/api/projects/${id}`);
    check('DELETE /api/projects/:id', removed.status === 200 && removed.json.deleted === true, removed.text);

    const goneList = await request(port, 'GET', '/api/projects');
    check('el proyecto desaparece del índice',
      !goneList.json.projects.some((p) => p.id === id), 'sigue listado');

    /* --------------------------------------------------------- exports --- */
    const written = await request(port, 'POST', '/api/exports', {
      folder: 'autocomprobacion',
      files: [{ name: 'prueba.png', dataUrl: TINY_PNG }],
    });
    check('POST /api/exports escribe archivos',
      written.status === 201 && written.json.written.length === 1, written.text.slice(0, 200));

    const exportPath = path.join(ROOT, 'workspace', 'exports', 'autocomprobacion', 'prueba.png');
    let onDisk = false;
    try { onDisk = (await fsp.stat(exportPath)).size > 0; } catch { onDisk = false; }
    check('el archivo exportado existe en disco', onDisk, exportPath);

    const badExport = await request(port, 'POST', '/api/exports', {
      files: [{ name: 'malo.png', dataUrl: 'no-es-una-imagen' }],
    });
    check('se rechaza un dataURL inválido', badExport.status === 400, `status ${badExport.status}`);

    const exportList = await request(port, 'GET', '/api/exports');
    check('GET /api/exports lista archivos',
      exportList.status === 200 && Array.isArray(exportList.json.files), exportList.text.slice(0, 120));

    /* ------------------------------------------------------- build web --- */
    // El build estático es la plataforma "online": lo que sale de aquí se sube
    // tal cual a un hosting sin Node, así que se comprueba de verdad en lugar
    // de confiar en que el script siga haciendo lo mismo.
    const webOut = path.join(ROOT, 'dist', '.selftest-web');
    const built = await run(process.execPath, [path.join(__dirname, 'build.js'), 'web', '--out', webOut]);
    check('public/build.js web termina bien', built.code === 0, built.err.slice(0, 200));

    const webFiles = await fsp.readdir(webOut).catch(() => []);
    for (const needed of ['index.html', '404.html', 'sw.js', 'app.js', 'presets.js', 'platform.js',
      'manifest.webmanifest', 'icon.png', '__neutralino_globals.js']) {
      check(`el build web incluye ${needed}`, webFiles.includes(needed), webFiles.join(', ').slice(0, 160));
    }
    // Las herramientas viven junto a la aplicación, así que hay que impedir
    // expresamente que se suban a un hosting público: son código de Node.
    for (const excluded of ['server.js', 'selftest.js', 'build.js', 'start.js',
      'neutralino.js', 'neutralino.d.ts']) {
      check(`el build web excluye ${excluded}`, !webFiles.includes(excluded), 'sigue estando');
    }

    const webIndex = await fsp.readFile(path.join(webOut, 'index.html'), 'utf8').catch(() => '');
    check('el build web registra el service worker', webIndex.includes("serviceWorker.register('sw.js')"));
    check('el build web se marca como estático', webIndex.includes('VELADURA_STATIC'));

    const sw = await fsp.readFile(path.join(webOut, 'sw.js'), 'utf8').catch(() => '');
    check('el service worker precachea la aplicación',
      sw.includes('"app.js"') && sw.includes('"core.js"') && /const VERSION = "[0-9a-f]{12}"/.test(sw),
      sw.slice(0, 120));

    /* ---------------------------------------------------- servir estático -- */
    // `--root` convierte al servidor en un hosting estático de mentira, que es
    // como se comprueba en local lo que se va a publicar. Sin API: si la
    // dejara puesta, la página se creería en localhost y guardaría en
    // workspace/ en lugar de en el navegador.
    await withServer(['--root', path.relative(ROOT, webOut).replace(/\\/g, '/'), '--no-api'], async (port) => {
      const home = await request(port, 'GET', '/');
      check('con --root sirve el build en lugar de public/',
        home.status === 200 && home.text.includes('VELADURA_STATIC'), `status ${home.status}`);

      const api = await request(port, 'GET', '/api/health');
      check('con --no-api no queda ninguna API viva',
        api.status === 200 && !(api.json && api.json.ok === true) && api.text.includes('<!DOCTYPE html>'),
        api.text.slice(0, 80));

      const written = await request(port, 'POST', '/api/projects', { name: 'no' });
      check('un hosting estático rechaza escribir con 405',
        written.status === 405 && String(written.headers.allow || '').includes('GET'),
        `status ${written.status}`);

      const gone = await request(port, 'GET', '/no-existe.png');
      check('las rutas perdidas usan el 404.html del build',
        gone.status === 404 && gone.text.includes('Veladura'), `status ${gone.status}`);
    });

    // Quitar la API no debe destapar el código de las herramientas: lo que
    // decide si se ocultan es qué carpeta se sirve, no en qué modo se está.
    await withServer(['--no-api'], async (port) => {
      for (const own of ['/server.js', '/build.js', '/start.js', '/selftest.js']) {
        const res = await request(port, 'GET', own);
        check(`con --no-api ${own} sigue sin servirse`, res.status === 404, `status ${res.status}`);
      }
    });

    /* -------------------------------------------------------- escritorio -- */
    // No se puede arrancar una ventana sin pantalla, pero sí comprobar que la
    // configuración apunta a donde vive la aplicación: un `documentRoot` mal
    // puesto sólo se nota al abrir la ventana y verla en blanco.
    const neuConfig = JSON.parse(await fsp.readFile(path.join(ROOT, 'neutralino.config.json'), 'utf8'));
    check('neutralino.config.json sirve public/',
      neuConfig.documentRoot === '/public/' && neuConfig.cli.resourcesPath === '/public/',
      `${neuConfig.documentRoot} · ${neuConfig.cli.resourcesPath}`);
    check('el escritorio permite el sistema de archivos y los diálogos',
      neuConfig.nativeAllowList.includes('filesystem.*') && neuConfig.nativeAllowList.includes('os.*'),
      neuConfig.nativeAllowList.join(', '));
    check('el token nativo se guarda antes de usarse',
      (await fsp.readFile(path.join(__dirname, 'index.html'), 'utf8'))
        .includes("sessionStorage.setItem('NL_TOKEN'"),
      'index.html ya no guarda NL_TOKEN: el escritorio perdería la API nativa');

    /* ----------------------------------------------------------- lanzador -- */
    // `npm start` no lee la salida del servidor: se entiende con él por IPC.
    // Ese contrato no se ve desde fuera, así que si nadie lo prueba se puede
    // romper sin que nada avise hasta que la ventana no arranque.
    const ipc = await serverOverIpc(5100 + Math.floor(Math.random() * 700));
    check('el servidor avisa por IPC de que está escuchando',
      ipc.ready && typeof ipc.ready.url === 'string' && ipc.ready.url.includes('http://'),
      JSON.stringify(ipc.ready));
    check('el servidor se cierra cuando el lanzador se lo pide',
      ipc.closedByRequest, `salió con código ${ipc.code} / señal ${ipc.signal}`);

    const busy = await serverOverIpc(ipc.port, { keepBusy: true });
    check('el puerto ocupado se anuncia por IPC, no por el texto de la consola',
      busy.error && busy.error.code === 'EADDRINUSE' && busy.error.port === ipc.port,
      JSON.stringify(busy.error));

    /* ---------------------------------------------------------- limpiar -- */
    await fsp.rm(path.join(ROOT, 'workspace', 'exports', 'autocomprobacion'), { recursive: true, force: true });
    await fsp.rm(webOut, { recursive: true, force: true });
    ok('limpieza de artefactos temporales');
  } catch (err) {
    bad('la comprobación se interrumpió', err && err.message);
  } finally {
    stop();
  }

  console.log(`\n  ${passed} correctas, ${failed} fallidas\n`);
  process.exit(failed ? 1 : 0);
}

main();
