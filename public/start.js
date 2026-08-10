#!/usr/bin/env node
/**
 * Veladura — `npm start`
 *
 * Un solo comando deja Veladura funcionando de las dos formas a la vez: compila
 * el release de escritorio, abre la aplicación ya compilada y levanta el
 * servidor de localhost.
 *
 *   node public/start.js [--port 5173] [--host 127.0.0.1] [--open]
 *                       [--no-build] [--no-desktop] [--no-server]
 *
 * Para el bucle rápido de desarrollo está `npm run dev`, que arranca sólo el
 * servidor y no compila nada.
 *
 * Secciones (en orden):
 *   argumentos · objetivos · procesos · apagado · fases · arranque
 *
 * Sobre la supervisión de procesos, que es donde está la dificultad real:
 *
 *   - En Windows `child.kill()` es siempre `TerminateProcess`: no existe el
 *     cierre ordenado por señal. Por eso el servidor se cierra pidiéndoselo por
 *     IPC y sólo se recurre a `taskkill` si no obedece.
 *   - `detached` va al revés en cada sistema. En POSIX hace falta (`setsid`)
 *     para poder matar el grupo entero; en Windows hay que evitarlo, porque
 *     saca al hijo del Job Object de libuv, que es justo lo que garantiza que
 *     no queden procesos huérfanos si este lanzador muere de golpe.
 *   - La ventana nativa es un binario de subsistema GUI: no tiene consola, no
 *     recibe Ctrl+C y no escribe en stdout. Nunca se espera nada de su salida.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(__dirname, 'server.js');
const BUILD = path.join(__dirname, 'build.js');
const NEU = path.join(ROOT, 'node_modules', '@neutralinojs', 'neu', 'bin', 'neu.js');

const IS_WINDOWS = process.platform === 'win32';

/* ================================================================ ARGUMENTOS */

function parseArgs(argv) {
  const out = {
    port: Number(process.env.PORT) || 5173,
    host: process.env.HOST || '127.0.0.1',
    open: false,
    build: true,
    desktop: true,
    server: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') out.port = readPort(argv[++i]);
    else if (arg === '--host') out.host = argv[++i] || out.host;
    else if (arg === '--open' || arg === '-o') out.open = true;
    else if (arg === '--no-build') out.build = false;
    else if (arg === '--no-desktop') out.desktop = false;
    else if (arg === '--no-server') out.server = false;
    else if (arg.startsWith('--port=')) out.port = readPort(arg.slice(7));
    else if (arg.startsWith('--host=')) out.host = arg.slice(7) || out.host;
  }
  return out;
}

/** Un puerto ilegible es un error del usuario, no algo que ignorar en silencio. */
function readPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`puerto no válido: ${value === undefined ? '(vacío)' : value}`);
  }
  return port;
}

/* ================================================================= OBJETIVOS */

/**
 * Binario que corresponde a esta máquina.
 *
 * El mapa es explícito a propósito: Node nunca dice `armhf`, y `universal`
 * no es un valor de `process.arch`, así que derivar el sufijo de `process.arch`
 * falla justo en los casos raros.
 */
const HOST_TARGET = {
  'win32:x64': 'win_x64',
  'darwin:x64': 'mac_x64',
  'darwin:arm64': 'mac_arm64',
  'linux:x64': 'linux_x64',
  'linux:arm64': 'linux_arm64',
  'linux:arm': 'linux_armhf',
};

function readConfig() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'neutralino.config.json'), 'utf8'));
}

/** @returns {{exe:string, resources:string, dir:string, name:string}|null} */
function desktopBinary(binaryName) {
  const suffix = HOST_TARGET[`${process.platform}:${process.arch}`];
  if (!suffix) return null;
  const dir = path.join(ROOT, 'dist', binaryName);
  const name = `${binaryName}-${suffix}${suffix.startsWith('win') ? '.exe' : ''}`;
  return { exe: path.join(dir, name), resources: path.join(dir, 'resources.neu'), dir, name };
}

/* ================================================================= PROCESOS */

/** Todo lo que hay que apagar al salir, en orden de creación. */
const running = [];

function alive(child) {
  return child && child.exitCode === null && child.signalCode === null;
}

/**
 * Mata un proceso y todo lo que haya lanzado.
 *
 * En Windows hace falta `taskkill /T` porque los procesos que abre la ventana
 * nativa (el webview y sus ayudantes) no están en el Job Object de libuv y
 * sobrevivirían a un kill del pid suelto.
 */
function killTree(child) {
  if (!alive(child)) return;
  if (IS_WINDOWS) {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    // Cualquier código de salida vale: 128 es «ya no estaba» y 1 «acceso
    // denegado»; ninguno de los dos debe interrumpir el apagado.
    spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  // Lanzados con `detached`, así que el hijo lidera su propio grupo y el pid
  // negado alcanza también a sus descendientes. El respaldo importa: matar un
  // grupo que no existe es ESRCH, y quedarse ahí dejaría el hijo vivo.
  const signal = (sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      try { child.kill(sig); } catch { /* ya no está */ }
    }
  };
  signal('SIGTERM');
  setTimeout(() => { if (alive(child)) signal('SIGKILL'); }, 3000).unref();
}

/** Reenvía la salida de un hijo línea a línea, etiquetada para no confundirlas. */
function pipeLines(stream, label, out) {
  if (!stream) return;
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    rest += chunk;
    let at;
    while ((at = rest.indexOf('\n')) >= 0) {
      out.write(`  ${label} ${rest.slice(0, at).replace(/\r$/, '')}\n`);
      rest = rest.slice(at + 1);
    }
  });
  stream.on('end', () => { if (rest.trim()) out.write(`  ${label} ${rest}\n`); });
}

/** Corre un proceso hasta el final, con su salida en la consola. */
function runToEnd(command, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      stdio: 'inherit',
      // Mismo criterio que el resto: en POSIX su propio grupo, para poder
      // pararlo entero; en Windows dentro del Job Object de libuv.
      detached: !IS_WINDOWS,
      windowsHide: true,
    });
    running.push(child);
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      // Ya terminó: fuera de la lista de apagado, que sólo vigila lo vivo.
      const at = running.indexOf(child);
      if (at >= 0) running.splice(at, 1);
      if (code === 0) resolve();
      else reject(new Error(`${label} terminó con ${signal ? `la señal ${signal}` : `código ${code}`}`));
    });
  });
}

/* =================================================================== APAGADO */

let shuttingDown = false;

/** El servidor, cuando ya está en marcha: se le pide el cierre antes de matarlo. */
let serverChild = null;

/**
 * Apagado con pestillo: todas las vías (Ctrl+C, cierre de la ventana, caída
 * del servidor) llaman aquí, y sólo la primera decide el motivo y el código de
 * salida. Sin eso, el Ctrl+C de Windows —que llega a la vez a este proceso y
 * al servidor, porque comparten consola— ejecutaría el apagado dos veces y el
 * segundo pisaría el código de salida del primero.
 */
function shutdown(reason, code) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`\n  Parando Veladura (${reason})…`);

  // Al servidor se le pide el cierre por IPC antes de matarlo: así termina de
  // escribir lo que tenga entre manos. Es la única forma en Windows, donde un
  // `kill` es siempre `TerminateProcess`.
  if (alive(serverChild) && serverChild.connected) {
    try { serverChild.send({ type: 'shutdown' }); } catch { /* canal ya cerrado */ }
  }

  const finish = () => {
    for (const child of running) killTree(child);
    process.exitCode = code;
    // `process.exit()` corta las escrituras pendientes en consola, así que se
    // deja terminar el bucle de eventos y sólo se fuerza si algo se resiste.
    setTimeout(() => process.exit(code), 5000).unref();
  };

  // Un margen corto para el cierre ordenado; pasado eso, se mata sin más.
  if (alive(serverChild)) setTimeout(finish, 1200).unref();
  else finish();
}

process.on('SIGINT', () => shutdown('Ctrl+C', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));
// Cerrar la terminal manda SIGHUP. Sin esto, en Linux y macOS el lanzador
// moriría sin ejecutar nada y dejaría vivos al servidor y a la ventana, que
// están en su propio grupo de procesos justamente para no recibirla.
process.on('SIGHUP', () => shutdown('se cerró la terminal', 0));

// Última red de seguridad: si este proceso se va por una excepción, aquí sólo
// se puede correr código síncrono.
process.on('exit', () => {
  for (const child of running) {
    if (!alive(child)) continue;
    if (IS_WINDOWS) {
      const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
      spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ya no está */ }
    }
  }
});

/* ===================================================================== FASES */

/**
 * El framework de escritorio se descarga aparte y no está en el repositorio.
 * Si falta, se intenta traer; y si no hay red, `npm start` sigue adelante sin
 * escritorio en lugar de dejar al usuario sin nada.
 */
async function ensureFramework() {
  const haveBin = fs.existsSync(path.join(ROOT, 'bin'));
  const haveClient = fs.existsSync(path.join(__dirname, 'neutralino.js'));
  if (haveBin && haveClient) return true;

  if (!fs.existsSync(NEU)) {
    console.error('  Falta el CLI de Neutralino. Ejecuta:  npm install');
    return false;
  }

  console.log('  Falta el framework de escritorio; descargándolo (sólo la primera vez)…\n');
  try {
    await runToEnd(process.execPath, [NEU, 'update'], 'neu update');
  } catch (error) {
    console.error(`  No se pudo descargar el framework: ${error.message}`);
    return false;
  }
  return fs.existsSync(path.join(ROOT, 'bin')) && fs.existsSync(path.join(__dirname, 'neutralino.js'));
}

/**
 * Arranca el servidor y espera a que confirme que está escuchando.
 *
 * La confirmación llega por IPC, no leyendo su salida: el texto del banner
 * cambia y se traduce, y un `código 1` a secas no distingue «puerto ocupado»
 * de cualquier otro fallo de arranque.
 */
function startServer(args) {
  const child = spawn(
    process.execPath,
    [SERVER, '--port', String(args.port), '--host', args.host, ...(args.open ? ['--open'] : [])],
    {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      detached: !IS_WINDOWS,
      windowsHide: true,
    },
  );
  running.push(child);
  pipeLines(child.stdout, '│', process.stdout);
  pipeLines(child.stderr, '│', process.stderr);

  return new Promise((resolve, reject) => {
    let ready = false;
    let settled = false;
    const finish = (fn, value) => { if (!settled) { settled = true; fn(value); } };

    child.on('message', (message) => {
      if (!message) return;
      if (message.type === 'ready') {
        ready = true;
        serverChild = child;
        finish(resolve, { child, url: message.url });
      } else if (message.type === 'error') {
        finish(reject, new Error(message.code === 'EADDRINUSE'
          ? `el puerto ${message.port} está ocupado — prueba  npm start -- --port ${message.port + 1}`
          : `el servidor falló al arrancar (${message.code})`));
      }
    });
    child.on('error', (error) => finish(reject, error));
    setTimeout(() => finish(reject, new Error('el servidor no confirmó el arranque en 20 s')), 20000).unref();

    child.on('exit', (code, signal) => {
      // Morir antes de confirmar es un fallo de arranque; morir después, una
      // caída. Son cosas distintas y se informan distinto.
      if (!ready) {
        finish(reject, new Error(`terminó con código ${code} antes de escuchar`));
        return;
      }
      if (shuttingDown) return;
      // En Windows el Ctrl+C de la consola llega también al servidor y lo mata
      // con STATUS_CONTROL_C_EXIT, que es un código de salida y no una señal:
      // sin reconocerlo, parar a mano se reportaría como una caída.
      const userStopped = signal === 'SIGINT' || signal === 'SIGTERM'
        || code === 0xc000013a;
      shutdown('el servidor se detuvo', userStopped ? 0 : (code === null ? 1 : code));
    });
  });
}

/** Abre el binario ya compilado. Cerrar su ventana termina `npm start`. */
function startDesktop(binaryName) {
  const target = desktopBinary(binaryName);
  if (!target) {
    throw new Error(`no hay binario de escritorio para ${process.platform}/${process.arch}`);
  }
  if (!fs.existsSync(target.exe)) {
    throw new Error(`falta ${path.relative(ROOT, target.exe).replace(/\\/g, '/')} — compila con  npm run desktop:build`);
  }
  // Los recursos no van embebidos en el ejecutable: sin este archivo al lado,
  // la ventana abre en blanco.
  if (!fs.existsSync(target.resources)) {
    throw new Error('falta resources.neu junto al binario — vuelve a compilar');
  }
  if (!IS_WINDOWS) {
    // Compilado desde Windows, el binario llega sin permiso de ejecución.
    try {
      fs.accessSync(target.exe, fs.constants.X_OK);
    } catch {
      try {
        fs.chmodSync(target.exe, 0o755);
      } catch (error) {
        throw new Error(`${path.basename(target.exe)} no es ejecutable y no se pudo corregir `
          + `(${error.code || error.message}) — prueba  chmod +x ${target.exe}`);
      }
    }
  }

  const child = spawn(target.exe, [], {
    cwd: target.dir,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !IS_WINDOWS,
  });
  running.push(child);
  pipeLines(child.stdout, '▸', process.stdout);
  pipeLines(child.stderr, '▸', process.stderr);

  const openedAt = Date.now();
  child.on('error', (error) => shutdown(`no se pudo abrir la ventana: ${error.message}`, 1));
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    // En macOS un binario descargado y sin firmar lo bloquea Gatekeeper. No se
    // manifiesta como un error de permisos sino como una muerte inmediata, así
    // que el aviso se da sólo si murió nada más abrirse: un SIGKILL al cabo de
    // media hora es otra cosa y merece el mensaje genérico.
    if (process.platform === 'darwin' && signal === 'SIGKILL' && Date.now() - openedAt < 5000) {
      console.error('\n  macOS bloqueó la aplicación (Gatekeeper). Prueba:');
      console.error(`  xattr -dr com.apple.quarantine ${path.relative(ROOT, target.dir).replace(/\\/g, '/')}\n`);
      shutdown('la ventana no pudo abrirse', 1);
      return;
    }
    // Morir por una señal ajena no es cerrar la ventana: eso es un fallo.
    if (signal) {
      shutdown(`la ventana terminó por ${signal}`, signal === 'SIGINT' || signal === 'SIGTERM' ? 0 : 1);
      return;
    }
    shutdown('se cerró la ventana', code || 0);
  });

  return target;
}

/* ================================================================== ARRANQUE */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = readConfig();
  const binaryName = config.cli.binaryName;

  console.log('');
  console.log(`  Veladura  ${config.version}`);
  console.log('  ─────────────────────────────────────────');

  /* ------------------------------------------------------------ compilar -- */

  let desktop = args.desktop;
  if (desktop && !HOST_TARGET[`${process.platform}:${process.arch}`]) {
    console.log(`  Sin binario de escritorio para ${process.platform}/${process.arch}: sólo localhost.`);
    desktop = false;
  }
  if (desktop && !(await ensureFramework())) {
    if (shuttingDown) return;
    console.log('  Sin framework de escritorio: se arranca sólo localhost.');
    console.log('  Cuando tengas red:  npm run desktop:setup\n');
    desktop = false;
  }
  if (desktop && args.build) {
    console.log('  Compilando el release de escritorio…\n');
    try {
      await runToEnd(process.execPath, [BUILD, 'desktop'], 'el build de escritorio');
    } catch (error) {
      // Que falle el escritorio no debería dejar al usuario sin localhost,
      // que también ha pedido.
      console.error(`\n  No se pudo compilar el escritorio: ${error.message}`);
      console.error('  Se arranca sólo localhost.\n');
      desktop = false;
    }
  }

  /* ------------------------------------------------------------ arrancar -- */

  // Entre fase y fase se comprueba el pestillo: si el usuario ha pulsado
  // Ctrl+C durante la descarga o el build, no tiene ningún sentido arrancar
  // ahora un servidor y una ventana que habría que matar acto seguido.
  if (shuttingDown) return;

  let url = '';
  if (args.server) {
    const started = await startServer(args);
    url = started.url;
  }

  if (shuttingDown) return;

  let launched = null;
  if (desktop) launched = startDesktop(binaryName);

  if (!args.server && !desktop) {
    console.log('  No hay nada que arrancar (--no-server y --no-desktop).');
    return;
  }

  /* -------------------------------------------------------------- resumen -- */

  console.log('');
  console.log(`  Veladura  ${config.version}  en marcha`);
  console.log('  ─────────────────────────────────────────');
  if (launched) {
    console.log(`  Escritorio  ${launched.name}`);
    console.log(`              ${path.relative(process.cwd(), launched.dir).replace(/\\/g, '/')}/`);
  }
  if (url) console.log(`  Localhost   ${url}`);
  if (desktop && args.build) {
    const zip = path.join(ROOT, 'dist', `${binaryName}-release.zip`);
    if (fs.existsSync(zip)) {
      console.log(`  Release     ${path.relative(process.cwd(), zip).replace(/\\/g, '/')}`);
    }
  }
  console.log('');
  console.log(launched
    ? '  Cierra la ventana o pulsa Ctrl+C para parar todo.'
    : '  Ctrl+C para parar.');
  console.log('');
}

main().catch((error) => {
  // Si ya estábamos parando, el «fallo» es la consecuencia de haber matado
  // algo a propósito: anunciarlo como un error confundiría al usuario que
  // acaba de pulsar Ctrl+C.
  if (shuttingDown) return;
  console.error(`\n  No se pudo arrancar: ${error.message}\n`);
  shutdown('fallo al arrancar', 1);
});
