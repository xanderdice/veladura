#!/usr/bin/env node
/**
 * GIMPX — build de escritorio (Neutralino)
 *
 * Envuelve `neu build --release` con lo que hace falta alrededor: comprobar
 * que el framework está descargado, generar los iconos si faltan y enseñar al
 * final qué binario corresponde a cada sistema. Un `neu build` produce las
 * siete variantes de una vez, así que desde Windows salen también los binarios
 * de Linux y macOS.
 *
 *   node scripts/build-desktop.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NEU = path.join(ROOT, 'node_modules', '@neutralinojs', 'neu', 'bin', 'neu.js');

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

function formatBytes(n) {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} kB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Ejecuta el CLI de Neutralino con el mismo Node que corre este script. */
function runNeu(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [NEU, ...args], { cwd: ROOT, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`neu ${args.join(' ')} salió con código ${code}`))));
  });
}

async function main() {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'neutralino.config.json'), 'utf8'));
  const binaryName = config.cli.binaryName;

  if (!fs.existsSync(NEU)) {
    console.error('\n  Falta el CLI de Neutralino. Ejecuta primero:  npm install\n');
    process.exit(1);
  }

  // Los binarios del framework y la biblioteca cliente se descargan aparte y
  // no están en el repositorio: sin ellos `neu build` produce un paquete roto.
  const missing = [];
  if (!fs.existsSync(path.join(ROOT, 'bin'))) missing.push('bin/ (binarios del framework)');
  if (!fs.existsSync(path.join(ROOT, 'public', 'neutralino.js'))) missing.push('public/neutralino.js (biblioteca cliente)');
  if (missing.length) {
    console.error(`\n  Falta ${missing.join(' y ')}.`);
    console.error('  Ejecuta primero:  npm run desktop:setup\n');
    process.exit(1);
  }

  if (!fs.existsSync(path.join(ROOT, 'public', 'icon.png'))) {
    console.log('  Generando iconos…');
    await import('./make-icon.mjs').then((m) => {
      fs.writeFileSync(path.join(ROOT, 'public', 'icon.png'), m.iconPng(512));
      fs.writeFileSync(path.join(ROOT, 'public', 'icon-192.png'), m.iconPng(192));
    });
  }

  await runNeu(['build', '--release']);

  const outDir = path.join(ROOT, 'dist', binaryName);
  console.log('');
  console.log(`  GIMPX escritorio  ${config.version}`);
  console.log('  ─────────────────────────────────────────');
  for (const [suffix, label] of TARGETS) {
    const exe = path.join(outDir, `${binaryName}-${suffix}${suffix.startsWith('win') ? '.exe' : ''}`);
    if (!fs.existsSync(exe)) continue;
    console.log(`  ${label.padEnd(24)} ${path.basename(exe)}  ${formatBytes(fs.statSync(exe).size)}`);
  }

  const resources = path.join(outDir, 'resources.neu');
  if (fs.existsSync(resources)) {
    console.log(`  ${'recursos'.padEnd(24)} resources.neu  ${formatBytes(fs.statSync(resources).size)}`);
  }
  console.log('');
  console.log(`  Cada binario necesita resources.neu al lado. Todo está en`);
  console.log(`  ${path.relative(process.cwd(), outDir).replace(/\\/g, '/')}/ y también empaquetado en ${binaryName}-release.zip`);
  console.log('');
}

main().catch((err) => {
  console.error('El build de escritorio falló:', err.message);
  process.exitCode = 1;
});
