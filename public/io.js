/**
 * Veladura — Entrada/salida: almacén de proyectos, archivos y PBR
 *
 * Nada de aquí sabe si detrás hay un servidor Node, el sistema de archivos de
 * Neutralino o IndexedDB: todo pasa por `platform`, que se resuelve una vez al
 * arrancar. Ver `platform.js`.
 *
 * Secciones (en orden):
 *   project
 *   files
 *   pbr
 */

import { Doc, LAYER_TYPES, app, baseName, canvasToBlob, createCanvas, createLayer, ctx2d, drawScaled, formatBytes, loadImage, readFileAsDataUrl, readFileAsText } from './core.js';
import { ambientOcclusion, curvatureMap, heightMap, metallicMask, normalMap, roughnessMap } from './filters.js';
import { platform } from './platform.js';
import { checkbox, el, err, formRow, ok, openDialog, select as selectCtl, slider, toast } from './ui.js';

/* ================================================================ ALMACÉN */

/**
 * El almacén de proyectos de la plataforma activa.
 *
 * Sólo falta cuando el navegador no deja abrir IndexedDB (modo privado), y en
 * ese caso el editor sigue siendo usable con archivos sueltos: por eso esto
 * avisa con un mensaje que dice qué hacer, en lugar de dar un error opaco.
 */
function requireStore() {
  const s = platform.store;
  if (!s) {
    throw Object.assign(
      new Error('Este navegador no permite guardar proyectos; usa "Guardar archivo .veladura…".'),
      { status: 501 },
    );
  }
  return s;
}

/* =================================================================== PROJECT */

/**
 * Project serialisation (.veladura).
 *
 * A project is JSON: document metadata plus every layer's bitmap as a base64
 * PNG data URL. PNG keeps alpha and is lossless, and base64 means the whole
 * thing survives a round trip through `fetch` and the filesystem with no
 * binary handling anywhere.
 */

const PROJECT_VERSION = 2;

function serializeLayer(layer) {
  return {
    id: layer.id,
    name: layer.name,
    type: layer.type,
    visible: layer.visible,
    opacity: layer.opacity,
    blend: layer.blend,
    locked: layer.locked,
    lockAlpha: layer.lockAlpha,
    clipping: layer.clipping,
    collapsed: layer.collapsed,
    maskEnabled: layer.maskEnabled,
    text: layer.text ? { ...layer.text } : null,
    canvas: layer.canvas ? layer.canvas.toDataURL('image/png') : null,
    mask: layer.mask ? layer.mask.toDataURL('image/png') : null,
    children: layer.children ? layer.children.map(serializeLayer) : null,
  };
}

function serializeDoc(doc, extra = {}) {
  doc.render(true);
  return {
    format: 'veladura-project',
    version: PROJECT_VERSION,
    name: doc.name,
    width: doc.width,
    height: doc.height,
    dpi: doc.dpi,
    activeLayerId: doc.activeLayerId,
    guides: { h: [...doc.guides.h], v: [...doc.guides.v] },
    grid: { ...doc.grid },
    selection: doc.selection.active ? doc.selection.canvas.toDataURL('image/png') : null,
    layers: doc.layers.map(serializeLayer),
    thumb: doc.thumbnail(180, 140).toDataURL('image/png'),
    ...extra,
  };
}

async function deserializeLayer(data, w, h) {
  const layer = createLayer({
    width: w,
    height: h,
    name: data.name,
    type: data.type || LAYER_TYPES.RASTER,
  });
  layer.id = data.id || layer.id;
  layer.visible = data.visible !== false;
  layer.opacity = typeof data.opacity === 'number' ? data.opacity : 1;
  layer.blend = data.blend || 'source-over';
  layer.locked = !!data.locked;
  layer.lockAlpha = !!data.lockAlpha;
  layer.clipping = !!data.clipping;
  layer.collapsed = !!data.collapsed;
  layer.maskEnabled = data.maskEnabled !== false;
  layer.text = data.text ? { ...data.text } : null;

  if (data.type === LAYER_TYPES.GROUP) {
    layer.canvas = null;
    layer.children = [];
    for (const child of data.children || []) {
      layer.children.push(await deserializeLayer(child, w, h));
    }
  } else if (data.canvas) {
    const img = await loadImage(data.canvas);
    layer.canvas = createCanvas(w, h);
    ctx2d(layer.canvas).drawImage(img, 0, 0);
  }

  if (data.mask) {
    const img = await loadImage(data.mask);
    layer.mask = createCanvas(w, h);
    ctx2d(layer.mask).drawImage(img, 0, 0);
  }
  layer.thumbDirty = true;
  return layer;
}

async function deserializeDoc(data) {
  if (!data || data.format !== 'veladura-project') {
    throw new Error('Este archivo no es un proyecto Veladura válido.');
  }
  if (!Array.isArray(data.layers)) {
    throw new Error('El proyecto no contiene una lista de capas legible.');
  }
  const w = Math.max(1, Math.round(data.width));
  const h = Math.max(1, Math.round(data.height));
  const doc = new Doc({ width: w, height: h, name: data.name || 'Proyecto', withBackground: false });
  doc.dpi = data.dpi || 72;
  doc.layers = [];
  for (const layerData of data.layers || []) {
    doc.layers.push(await deserializeLayer(layerData, w, h));
  }
  if (!doc.layers.length) {
    doc.layers.push(createLayer({ width: w, height: h, name: 'Fondo', fill: '#ffffff' }));
  }
  doc.activeLayerId = doc.findLayer(data.activeLayerId) ? data.activeLayerId : doc.layers[0].id;

  if (data.guides) doc.guides = { h: [...(data.guides.h || [])], v: [...(data.guides.v || [])] };
  if (data.grid) doc.grid = { ...doc.grid, ...data.grid };

  if (data.selection) {
    const img = await loadImage(data.selection);
    doc.selection.ctx.drawImage(img, 0, 0);
    doc.selection.active = true;
    doc.selection.invalidate();
  }

  doc.savedId = data.id || null;
  doc.modified = false;
  doc.invalidate();
  return doc;
}

function projectFileName(doc) {
  const base = (doc.name || 'proyecto').replace(/[^\w\-. ]+/g, '_').trim() || 'proyecto';
  return `${base}.veladura`;
}

/* ===================================================================== FILES */

/**
 * Opening images and exporting them — clipboard, drag & drop, file input,
 * PNG/JPEG/WebP export and the PBR map set export.
 */

/* --------------------------------------------------------------- import -- */

async function openImageFile(file) {
  if (/\.veladura$/i.test(file.name) || file.type === 'application/json') {
    const text = await readFileAsText(file);
    const doc = await deserializeDoc(JSON.parse(text));
    doc.name = baseName(file.name);
    app.addDoc(doc);
    ok(`Proyecto "${doc.name}" abierto`);
    return doc;
  }

  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImage(dataUrl);
  const doc = new Doc({
    width: img.naturalWidth,
    height: img.naturalHeight,
    name: baseName(file.name),
    withBackground: false,
  });
  const layer = createLayer({ width: doc.width, height: doc.height, name: baseName(file.name) });
  ctx2d(layer.canvas).drawImage(img, 0, 0);
  doc.layers.push(layer);
  doc.activeLayerId = layer.id;
  doc.modified = false;
  doc.invalidate();
  app.addDoc(doc);
  app.status(`${file.name} — ${img.naturalWidth} × ${img.naturalHeight} px, ${formatBytes(file.size)}`);
  return doc;
}

async function openFiles(fileList) {
  const files = [...fileList];
  let last = null;
  for (const file of files) {
    try {
      last = await openImageFile(file);
    } catch (error) {
      console.error(error);
      err(`No se pudo abrir ${file.name}: ${error.message}`);
    }
  }
  return last;
}

/** Place an image file into the current document as a new layer. */
async function placeAsLayer(file, doc = app.doc) {
  if (!doc) return openImageFile(file);
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImage(dataUrl);
  const before = doc.captureState();
  const layer = createLayer({ width: doc.width, height: doc.height, name: baseName(file.name) });
  const g = ctx2d(layer.canvas);
  // Fit inside the canvas, centred, without upscaling past 1:1.
  const scale = Math.min(1, doc.width / img.naturalWidth, doc.height / img.naturalHeight);
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, (doc.width - w) / 2, (doc.height - h) / 2, w, h);
  doc.addLayer(layer);
  doc.history.pushState(`Colocar ${file.name}`, before, 'i-open');
  ok(`"${file.name}" colocado como capa`);
  return layer;
}

function initFileDrop(view) {
  const viewport = document.getElementById('viewport');
  const hint = document.getElementById('drop-hint');
  let depth = 0;

  const show = (on) => { hint.hidden = !on; };

  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    depth += 1;
    show(true);
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) show(false);
  });
  window.addEventListener('drop', async (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    depth = 0;
    show(false);
    const files = [...e.dataTransfer.files];
    // Alt-drop places into the current document instead of opening new ones.
    if (e.altKey && app.doc) {
      for (const f of files) await placeAsLayer(f);
    } else {
      await openFiles(files);
    }
  });

  // Paste an image from the clipboard.
  window.addEventListener('paste', async (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const imageItem = items.find((i) => i.type.startsWith('image/'));
    if (!imageItem) return;
    e.preventDefault();
    const file = imageItem.getAsFile();
    if (!file) return;
    if (app.doc) await placeAsLayer(file);
    else await openImageFile(file);
  });
}

/* --------------------------------------------------------------- export -- */

const FORMATS = [
  { value: 'image/png', label: 'PNG (sin pérdida, con alfa)', ext: 'png' },
  { value: 'image/jpeg', label: 'JPEG (con pérdida, sin alfa)', ext: 'jpg' },
  { value: 'image/webp', label: 'WebP (con pérdida o sin ella)', ext: 'webp' },
];

function openExportDialog(doc = app.doc) {
  if (!doc) { err('No hay ningún documento abierto.'); return; }

  let format = 'image/png';
  let quality = 0.92;
  let scale = 100;
  let onlySelection = false;
  // En el escritorio y en el servidor hay una carpeta de salida de verdad, así
  // que ésa es la opción por defecto; en el navegador, guardar el archivo.
  let toFolder = platform.exports.supported && platform.id !== 'web';
  let saveAs = !toFolder;
  let name = doc.name || 'imagen';
  const sizeNote = el('div.form-note', { text: '' });

  const updateNote = () => {
    const w = Math.max(1, Math.round(doc.width * (scale / 100)));
    const h = Math.max(1, Math.round(doc.height * (scale / 100)));
    sizeNote.textContent = `Salida: ${w} × ${h} px · ${FORMATS.find((f) => f.value === format).label}`;
  };

  const build = () => {
    const body = el('div', {}, [
      formRow('Nombre', el('input', { type: 'text', value: name, oninput: (e) => { name = e.target.value; } })),
      formRow('Formato', selectCtl({
        options: FORMATS.map((f) => ({ value: f.value, label: f.label })),
        value: format,
        onChange: (v) => { format = v; updateNote(); qualityRow.style.display = v === 'image/png' ? 'none' : ''; },
      })),
      null,
      formRow('Escala', slider({
        min: 5, max: 400, step: 1, value: scale, unit: '%',
        onInput: (v) => { scale = v; updateNote(); },
      })),
      el('div.form-row', {}, [
        el('label', { text: 'Recorte' }),
        el('div.ctl', {}, [checkbox({
          label: 'Exportar sólo el área seleccionada',
          checked: onlySelection,
          onChange: (v) => { onlySelection = v; },
        })]),
      ]),
      el('div.form-row', {}, [
        el('label', { text: 'Destino' }),
        el('div.ctl', {}, [
          checkbox({
            label: `Guardar como archivo${platform.id === 'desktop' ? '…' : ' (descarga)'}`,
            checked: saveAs,
            onChange: (v) => { saveAs = v; },
          }),
          platform.exports.supported ? checkbox({
            label: `Escribir en ${platform.exports.label}`,
            checked: toFolder,
            onChange: (v) => { toFolder = v; },
          }) : null,
        ]),
      ]),
      sizeNote,
    ]);
    return body;
  };

  const qualityRow = formRow('Calidad', slider({
    min: 10, max: 100, step: 1, value: Math.round(quality * 100), unit: '%',
    onInput: (v) => { quality = v / 100; },
  }));
  qualityRow.style.display = 'none';

  const body = build();
  body.insertBefore(qualityRow, body.children[2]);
  updateNote();

  openDialog({
    title: 'Exportar imagen',
    body,
    buttons: [
      { label: 'Cancelar', value: null },
      {
        label: 'Exportar',
        variant: 'primary',
        action: async () => {
          if (!saveAs && !toFolder) { err('Elige al menos un destino.'); return false; }
          await runExport(doc, { format, quality, scale, onlySelection, name, toFolder, saveAs });
          return true;
        },
      },
    ],
  });
}

async function runExport(doc, opts) {
  const ext = FORMATS.find((f) => f.value === opts.format).ext;
  const canvas = renderExportCanvas(doc, opts);
  const filename = `${(opts.name || doc.name || 'imagen').replace(/[^\w\-. ]+/g, '_')}.${ext}`;

  try {
    if (opts.toFolder) {
      const dataUrl = canvas.toDataURL(opts.format, opts.quality);
      const written = await platform.exports.write([{ name: filename, dataUrl }]);
      ok(`Guardado en ${written[0].path}`);
    }
    if (opts.saveAs) {
      const blob = await canvasToBlob(canvas, opts.format, opts.quality);
      const saved = await platform.saveFile(filename, blob);
      // `null` significa que el usuario cerró el diálogo nativo.
      if (saved) app.status(`Exportado ${saved.path} (${formatBytes(blob.size)})`);
      else app.status('Exportación cancelada');
    }
  } catch (error) {
    console.error(error);
    err(`La exportación falló: ${error.message}`);
  }
}

function renderExportCanvas(doc, opts = {}) {
  doc.render(true);
  let source = doc.canvas;
  let cropRect = { x: 0, y: 0, w: doc.width, h: doc.height };

  if (opts.onlySelection && doc.selection.active) {
    const b = doc.selection.getBounds();
    if (b) cropRect = b;
  }

  const scale = (opts.scale ?? 100) / 100;
  const outW = Math.max(1, Math.round(cropRect.w * scale));
  const outH = Math.max(1, Math.round(cropRect.h * scale));
  const out = createCanvas(outW, outH);
  const g = ctx2d(out);

  // JPEG has no alpha: composite onto white instead of producing black.
  if (opts.format === 'image/jpeg') {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, outW, outH);
  }
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, cropRect.x, cropRect.y, cropRect.w, cropRect.h, 0, 0, outW, outH);
  return out;
}

/* ------------------------------------------------------ project save/load */

/** Guarda en el almacén de la plataforma (servidor, disco o IndexedDB). */
async function saveProject(doc = app.doc, { rename = false } = {}) {
  if (!doc) { err('No hay ningún documento abierto.'); return null; }
  try {
    const target = requireStore();
    const payload = serializeDoc(doc, doc.savedId && !rename ? { id: doc.savedId } : {});
    const record = await target.save(payload, doc.savedId && !rename ? doc.savedId : undefined);
    doc.savedId = record.id;
    doc.modified = false;
    app.bus.emit('docs', app.docs);
    ok(`Proyecto guardado en ${platform.storageLabel} como "${record.id}"`);
    return record;
  } catch (error) {
    console.error(error);
    err(`No se pudo guardar: ${error.message}`);
    return null;
  }
}

/** Escribe el documento como un archivo .veladura suelto, portable entre plataformas. */
async function saveProjectFile(doc = app.doc) {
  if (!doc) { err('No hay ningún documento abierto.'); return; }
  const payload = serializeDoc(doc);
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  try {
    const saved = await platform.saveFile(projectFileName(doc), blob);
    if (!saved) { app.status('Guardado cancelado'); return; }
    doc.modified = false;
    app.bus.emit('docs', app.docs);
    app.status(`Proyecto guardado en ${saved.path} (${formatBytes(blob.size)})`);
  } catch (error) {
    console.error(error);
    err(`No se pudo guardar el archivo: ${error.message}`);
  }
}

async function openProjectBrowser() {
  let projects = [];
  try {
    projects = await requireStore().list();
  } catch (error) {
    err(`No se pudo leer el almacén de proyectos: ${error.message}`);
    return;
  }

  const list = el('div.list');
  if (!projects.length) {
    list.appendChild(el('div.list-empty', { text: `Todavía no hay proyectos guardados en ${platform.storageLabel}.` }));
  }
  let selected = null;

  for (const p of projects) {
    const row = el('div.list-row', {
      onclick: () => {
        selected = p.id;
        list.querySelectorAll('.list-row').forEach((r) => r.classList.remove('active'));
        row.classList.add('active');
      },
      ondblclick: () => { selected = p.id; handle.close('open'); },
    }, [
      p.thumb ? el('img', { src: p.thumb, alt: '' }) : el('div', { style: { width: '40px' } }),
      el('div', {}, [
        el('div', { text: p.name }),
        el('div.dim', { text: `${p.width} × ${p.height} · ${p.layers} capas` }),
      ]),
      el('div.sub', { text: new Date(p.updated).toLocaleString() }),
      el('button.icon-btn', {
        title: 'Eliminar',
        onclick: async (e) => {
          e.stopPropagation();
          try {
            await requireStore().remove(p.id);
            row.remove();
            toast(`"${p.name}" eliminado`);
          } catch (error) {
            err(error.message);
          }
        },
      }, ['✕']),
    ]);
    list.appendChild(row);
  }

  const handle = openDialog({
    title: 'Abrir proyecto guardado',
    body: el('div', {}, [
      list,
      el('div.form-note', { text: `Los proyectos viven en ${platform.storageLabel}.` }),
    ]),
    buttons: [
      { label: 'Cancelar', value: null },
      { label: 'Abrir', variant: 'primary', action: () => 'open' },
    ],
  });

  const result = await handle.promise;
  if (result !== 'open' || !selected) return;
  try {
    const data = await requireStore().get(selected);
    const doc = await deserializeDoc(data);
    doc.savedId = selected;
    app.addDoc(doc);
    ok(`"${doc.name}" abierto`);
  } catch (error) {
    console.error(error);
    err(`No se pudo abrir el proyecto: ${error.message}`);
  }
}

/* ======================================================================= PBR */

/**
 * PBR texture-set export.
 *
 * Derives the standard material maps from the flattened document and writes
 * them out as a named set. This is the payoff for the texture filters: one
 * dialog turns a painted surface into something a renderer can consume.
 */

const MAPS = [
  { id: 'albedo', label: 'Albedo / Base Color', suffix: '_albedo', always: true },
  { id: 'normal', label: 'Normal', suffix: '_normal', filter: normalMap },
  { id: 'height', label: 'Altura / Displacement', suffix: '_height', filter: heightMap },
  { id: 'ao', label: 'Oclusión ambiental', suffix: '_ao', filter: ambientOcclusion },
  { id: 'roughness', label: 'Rugosidad', suffix: '_roughness', filter: roughnessMap },
  { id: 'metallic', label: 'Metálico', suffix: '_metallic', filter: metallicMask },
  { id: 'curvature', label: 'Curvatura', suffix: '_curvature', filter: curvatureMap },
];

const DEFAULT_PARAMS = {
  normal: { strength: 8, blur: 0.5, detail: 100, invertHeight: false, invertR: false, invertG: false, wrap: true },
  height: { blur: 1, contrast: 1.2, invert: false },
  ao: { radius: 12, strength: 2, samples: 12, height: 40, blur: 2, wrap: true },
  roughness: { base: 60, variation: 80, detailRadius: 3, invert: false },
  metallic: { threshold: 150, saturation: 25, softness: 30 },
  curvature: { radius: 3, strength: 6, wrap: true },
};

/** Render one map from the flattened document. */
function buildMap(doc, mapId, params = {}, size) {
  doc.render(true);
  const w = size ? size.w : doc.width;
  const h = size ? size.h : doc.height;

  const base = createCanvas(w, h);
  const g = ctx2d(base);
  if (w !== doc.width || h !== doc.height) drawScaled(g, doc.canvas, w, h);
  else g.drawImage(doc.canvas, 0, 0);

  const map = MAPS.find((m) => m.id === mapId);
  if (!map || !map.filter) return base;

  const img = g.getImageData(0, 0, w, h);
  const out = map.filter.apply(img, { ...DEFAULT_PARAMS[mapId], ...params }, { doc });
  g.putImageData(out || img, 0, 0);
  return base;
}

function openPbrDialog(doc = app.doc) {
  if (!doc) { err('No hay ningún documento abierto.'); return; }

  const enabled = new Set(['albedo', 'normal', 'height', 'ao', 'roughness']);
  const params = JSON.parse(JSON.stringify(DEFAULT_PARAMS));
  let setName = (doc.name || 'material').replace(/[^\w\-]+/g, '_').toLowerCase();
  let resolution = 0; // 0 = documento
  let toFolder = platform.exports.supported;
  // Un conjunto PBR son 5-7 archivos: guardarlos de uno en uno sólo tiene
  // sentido cuando no hay una carpeta de salida donde volcarlos de golpe.
  let saveAs = !toFolder;

  const previews = el('div.preset-grid');

  const refreshPreviews = () => {
    previews.innerHTML = '';
    for (const map of MAPS) {
      if (!enabled.has(map.id)) continue;
      const thumb = createCanvas(96, 96);
      const small = buildMap(doc, map.id, params[map.id], previewSize(doc, 128));
      drawScaled(ctx2d(thumb), small, 96, 96);
      const card = el('div.preset', {}, [
        el('b', { text: map.label }),
        el('span', { text: `${setName}${map.suffix}.png` }),
      ]);
      thumb.style.width = '100%';
      thumb.style.height = 'auto';
      thumb.style.borderRadius = '2px';
      thumb.style.marginTop = '5px';
      card.appendChild(thumb);
      previews.appendChild(card);
    }
  };

  const toggles = el('div', {});
  for (const map of MAPS) {
    toggles.appendChild(checkbox({
      label: map.label,
      checked: enabled.has(map.id),
      onChange: (v) => {
        if (v) enabled.add(map.id); else enabled.delete(map.id);
        refreshPreviews();
      },
    }));
    toggles.appendChild(el('span', { text: ' ' }));
  }

  const body = el('div', {}, [
    formRow('Nombre del material', el('input', {
      type: 'text', value: setName,
      oninput: (e) => { setName = e.target.value.replace(/[^\w\-]+/g, '_').toLowerCase(); },
    })),
    formRow('Resolución', selectCtl({
      options: [
        { value: '0', label: `Documento (${doc.width} × ${doc.height})` },
        { value: '512', label: '512 × 512' },
        { value: '1024', label: '1024 × 1024' },
        { value: '2048', label: '2048 × 2048' },
        { value: '4096', label: '4096 × 4096' },
      ],
      value: '0',
      onChange: (v) => { resolution = parseInt(v, 10); },
    })),
    el('div.form-title', { text: 'Mapas a generar' }),
    toggles,
    el('div.form-title', { text: 'Ajustes principales' }),
    formRow('Intensidad del normal', slider({
      min: 0.1, max: 60, step: 0.1, value: params.normal.strength,
      onInput: (v) => { params.normal.strength = v; refreshPreviews(); },
    })),
    formRow('Radio de AO', slider({
      min: 1, max: 64, step: 1, value: params.ao.radius, unit: 'px',
      onInput: (v) => { params.ao.radius = v; refreshPreviews(); },
    })),
    formRow('Rugosidad base', slider({
      min: 0, max: 100, step: 1, value: params.roughness.base, unit: '%',
      onInput: (v) => { params.roughness.base = v; refreshPreviews(); },
    })),
    el('div.form-title', { text: 'Vista previa' }),
    previews,
    el('div.form-title', { text: 'Destino' }),
    platform.exports.supported ? checkbox({
      label: `Escribir en ${platform.exports.label}`,
      checked: toFolder,
      onChange: (v) => { toFolder = v; },
    }) : null,
    checkbox({
      label: platform.id === 'desktop' ? 'Guardar cada mapa como archivo…' : 'Descargar los archivos',
      checked: saveAs,
      onChange: (v) => { saveAs = v; },
    }),
    el('div.form-note', {
      text: 'Los mapas se generan a partir de la imagen aplanada. Para texturas repetibles, aplica antes Textura ▸ Hacer sin costuras.',
    }),
  ]);

  refreshPreviews();

  openDialog({
    title: 'Exportar conjunto PBR',
    size: 'lg',
    body,
    buttons: [
      { label: 'Cancelar', value: null },
      {
        label: 'Generar y exportar',
        variant: 'primary',
        action: async () => {
          if (!saveAs && !toFolder) { err('Elige al menos un destino.'); return false; }
          await exportSet(doc, { enabled, params, setName, resolution, toFolder, saveAs });
          return true;
        },
      },
    ],
  });
}

function previewSize(doc, max) {
  const ratio = doc.width / doc.height;
  return ratio >= 1
    ? { w: max, h: Math.max(1, Math.round(max / ratio)) }
    : { w: Math.max(1, Math.round(max * ratio)), h: max };
}

async function exportSet(doc, { enabled, params, setName, resolution, toFolder, saveAs }) {
  const size = resolution ? { w: resolution, h: resolution } : null;
  const files = [];
  const name = setName || 'material';

  toast('Generando mapas…');
  for (const map of MAPS) {
    if (!enabled.has(map.id)) continue;
    const canvas = buildMap(doc, map.id, params[map.id], size);
    const filename = `${name}${map.suffix}.png`;
    files.push({ name: filename, dataUrl: canvas.toDataURL('image/png'), canvas });
    // Yield so the toast paints and the tab stays responsive between maps.
    await new Promise((r) => setTimeout(r, 0));
  }

  if (!files.length) { err('No hay ningún mapa seleccionado.'); return; }

  let totalBytes = 0;
  if (saveAs) {
    for (const file of files) {
      const blob = await canvasToBlob(file.canvas, 'image/png');
      const saved = await platform.saveFile(file.name, blob);
      if (!saved) break; // el usuario canceló: no seguimos abriendo diálogos
      totalBytes += blob.size;
      // Respiro entre descargas: los navegadores agrupan las seguidas.
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  if (toFolder) {
    try {
      const written = await platform.exports.write(
        files.map((f) => ({ name: f.name, dataUrl: f.dataUrl })),
        name,
      );
      ok(`${written.length} mapas escritos en ${written[0] ? written[0].path.replace(/\/[^/]+$/, '') : name}`);
      return;
    } catch (error) {
      err(`No se pudo escribir la carpeta: ${error.message}`);
    }
  }
  ok(`${files.length} mapas exportados${totalBytes ? ` (${formatBytes(totalBytes)})` : ''}`);
}

/* ================================================================== EXPORTS */

export {
  deserializeDoc,
  initFileDrop,
  openExportDialog,
  openFiles,
  openPbrDialog,
  openProjectBrowser,
  placeAsLayer,
  saveProject,
  saveProjectFile,
  serializeDoc,
};
