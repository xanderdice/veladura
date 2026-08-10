/**
 * Veladura — Registro central de acciones y sus diálogos
 *
 * Secciones (en orden):
 *   commands
 */

import { Doc, addMask, app, createCanvas, createLayer, ctx2d, modKey, removeMask, toCss } from './core.js';
import { FILTERS, applyFilter, openFilter, repeatLastFilter } from './filters.js';
import { deserializeDoc, openExportDialog, openPbrDialog, openProjectBrowser, saveProject, saveProjectFile, serializeDoc } from './io.js';
import { platform } from './platform.js';
import { rasterizeText, selectionFromLayerAlpha } from './tools.js';
import { checkbox, confirmDialog, el, err, formRow, groupedBlendOptions, numberField, ok, openDialog, promptDialog, select as selectCtl, slider, toast } from './ui.js';

/* ================================================================== COMMANDS */

/**
 * Command registry.
 *
 * Every user-visible action lives here exactly once, so the menubar, the
 * keyboard shortcuts, the panel buttons and the context menus all trigger the
 * same code and stay in sync automatically.
 */

const NEW_PRESETS = [
  { name: 'Textura 512', w: 512, h: 512 },
  { name: 'Textura 1K', w: 1024, h: 1024 },
  { name: 'Textura 2K', w: 2048, h: 2048 },
  { name: 'Textura 4K', w: 4096, h: 4096 },
  { name: 'HD 1920×1080', w: 1920, h: 1080 },
  { name: '4K UHD', w: 3840, h: 2160 },
  { name: 'Cuadrado social', w: 1080, h: 1080 },
  { name: 'A4 300 ppp', w: 2480, h: 3508 },
  { name: 'Sprite 64', w: 64, h: 64 },
  { name: 'Icono 256', w: 256, h: 256 },
];

let view = null;
function bindView(v) { view = v; }

const need = () => {
  if (!app.doc) { err('Abre o crea un documento primero.'); return null; }
  return app.doc;
};

/* ============================================================== FILE === */

function newDocumentDialog() {
  let width = 1024;
  let height = 1024;
  let background = '#ffffff';
  let transparent = false;
  let name = 'Sin título';
  let linked = false;
  let ratio = 1;

  let wField;
  let hField;

  const presets = el('div.preset-grid');
  for (const preset of NEW_PRESETS) {
    presets.appendChild(el('button.preset', {
      onclick: () => {
        width = preset.w;
        height = preset.h;
        ratio = preset.w / preset.h;
        wField.input.value = String(width);
        hField.input.value = String(height);
      },
    }, [el('b', { text: preset.name }), el('span', { text: `${preset.w} × ${preset.h}` })]));
  }

  openDialog({
    title: 'Nueva imagen',
    body: () => {
      wField = numberField({
        label: '', value: width, min: 1, max: 16384, width: 90,
        onChange: (v) => {
          width = v;
          if (linked) { height = Math.round(v / ratio); hField.input.value = String(height); }
        },
      });
      hField = numberField({
        label: '', value: height, min: 1, max: 16384, width: 90,
        onChange: (v) => {
          height = v;
          if (linked) { width = Math.round(v * ratio); wField.input.value = String(width); }
        },
      });
      return el('div', {}, [
        formRow('Nombre', el('input', { type: 'text', value: name, oninput: (e) => { name = e.target.value; } })),
        formRow('Anchura', wField, el('span.lbl', { text: 'px' })),
        formRow('Altura', hField, el('span.lbl', { text: 'px' })),
        formRow('Proporción', checkbox({
          label: 'Mantener proporción',
          checked: linked,
          onChange: (v) => { linked = v; ratio = width / height; },
        })),
        formRow('Fondo', el('div.ctl', {}, [
          el('input', { type: 'color', value: background, oninput: (e) => { background = e.target.value; } }),
          checkbox({ label: 'Transparente', checked: transparent, onChange: (v) => { transparent = v; } }),
        ])),
        el('div.form-title', { text: 'Predefinidos' }),
        presets,
      ]);
    },
    buttons: [
      { label: 'Cancelar', value: null },
      {
        label: 'Crear',
        variant: 'primary',
        action: () => {
          const doc = new Doc({
            width, height, name,
            background: transparent ? 'transparent' : background,
          });
          app.addDoc(doc);
          app.status(`Nuevo documento ${width} × ${height}`);
          return true;
        },
      },
    ],
  });
}

/* ============================================================== EDIT === */

function copyRegion(doc, merged) {
  const source = merged ? (doc.render(true), doc.canvas) : (doc.activeLayer && doc.activeLayer.canvas);
  if (!source) { err('La capa activa no tiene píxeles.'); return null; }
  const b = doc.selection.active ? doc.selection.getBounds() : { x: 0, y: 0, w: doc.width, h: doc.height };
  if (!b) { err('La selección está vacía.'); return null; }

  const out = createCanvas(b.w, b.h);
  const g = ctx2d(out);
  g.drawImage(source, -b.x, -b.y);
  if (doc.selection.active) {
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(doc.selection.canvas, -b.x, -b.y);
    g.globalCompositeOperation = 'source-over';
  }
  return { canvas: out, x: b.x, y: b.y, width: b.w, height: b.h };
}

function clearSelection(doc, label = 'Borrar') {
  const check = doc.canEditActive();
  if (!check.ok) { err(check.reason); return false; }
  const layer = check.layer;
  const targetKey = layer.editingMask && layer.mask ? 'mask' : 'canvas';
  const target = layer[targetKey];
  const region = doc.selection.active
    ? doc.selection.getBounds()
    : { x: 0, y: 0, w: doc.width, h: doc.height };
  if (!region) return false;

  const before = doc.history.grab(target, region);
  const g = ctx2d(target);
  if (doc.selection.active) {
    g.save();
    g.beginPath();
    g.rect(region.x, region.y, region.w, region.h);
    g.clip();
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(doc.selection.canvas, 0, 0);
    g.restore();
    g.globalCompositeOperation = 'source-over';
  } else {
    g.clearRect(region.x, region.y, region.w, region.h);
  }
  layer.thumbDirty = true;
  doc.history.pushPixels({ layer, targetKey, before, label, icon: 'i-eraser' });
  doc.invalidate(region);
  doc.touch();
  return true;
}

function fillSelection(doc, color, label) {
  const check = doc.canEditActive();
  if (!check.ok) { err(check.reason); return false; }
  const layer = check.layer;
  const targetKey = layer.editingMask && layer.mask ? 'mask' : 'canvas';
  const target = layer[targetKey];
  const region = doc.selection.active
    ? doc.selection.getBounds()
    : { x: 0, y: 0, w: doc.width, h: doc.height };
  if (!region) return false;

  const before = doc.history.grab(target, region);
  const g = ctx2d(target);
  g.save();
  g.beginPath();
  g.rect(region.x, region.y, region.w, region.h);
  g.clip();
  if (doc.selection.active) {
    const tmp = createCanvas(doc.width, doc.height);
    const tg = ctx2d(tmp);
    tg.fillStyle = color;
    tg.fillRect(region.x, region.y, region.w, region.h);
    tg.globalCompositeOperation = 'destination-in';
    tg.drawImage(doc.selection.canvas, 0, 0);
    if (layer.lockAlpha && targetKey === 'canvas') g.globalCompositeOperation = 'source-atop';
    g.drawImage(tmp, 0, 0);
  } else {
    if (layer.lockAlpha && targetKey === 'canvas') g.globalCompositeOperation = 'source-atop';
    g.fillStyle = color;
    g.fillRect(region.x, region.y, region.w, region.h);
  }
  g.restore();
  g.globalCompositeOperation = 'source-over';

  layer.thumbDirty = true;
  doc.history.pushPixels({ layer, targetKey, before, label, icon: 'i-bucket' });
  doc.invalidate(region);
  doc.touch();
  return true;
}

function strokeSelectionDialog(doc) {
  if (!doc.selection.active) { err('No hay ninguna selección que trazar.'); return; }
  let width = 3;
  let colorSource = 'fg';
  let position = 'center';

  openDialog({
    title: 'Trazar selección',
    size: 'sm',
    body: () => el('div', {}, [
      formRow('Grosor', slider({ min: 1, max: 100, step: 1, value: width, unit: 'px', onInput: (v) => { width = v; } })),
      formRow('Color', selectCtl({
        options: [{ value: 'fg', label: 'Color frontal' }, { value: 'bg', label: 'Color de fondo' }],
        value: colorSource,
        onChange: (v) => { colorSource = v; },
      })),
      formRow('Posición', selectCtl({
        options: [
          { value: 'center', label: 'Centrada' },
          { value: 'inside', label: 'Interior' },
          { value: 'outside', label: 'Exterior' },
        ],
        value: position,
        onChange: (v) => { position = v; },
      })),
    ]),
    buttons: [
      { label: 'Cancelar', value: null },
      {
        label: 'Trazar',
        variant: 'primary',
        action: () => {
          const check = doc.canEditActive();
          if (!check.ok) { err(check.reason); return true; }
          const layer = check.layer;
          const targetKey = layer.editingMask && layer.mask ? 'mask' : 'canvas';
          const target = layer[targetKey];
          const region = { x: 0, y: 0, w: doc.width, h: doc.height };
          const before = doc.history.grab(target, region);

          // Build the band as (grown selection − shrunk selection), which gives
          // a stroke that follows feathered edges properly.
          const outer = doc.selection.clone();
          const inner = doc.selection.clone();
          const half = width / 2;
          if (position === 'center') { outer.grow(Math.ceil(half)); inner.grow(-Math.floor(half)); }
          else if (position === 'inside') { inner.grow(-width); }
          else { outer.grow(width); }

          const band = createCanvas(doc.width, doc.height);
          const bg = ctx2d(band);
          bg.drawImage(outer.canvas, 0, 0);
          bg.globalCompositeOperation = 'destination-out';
          bg.drawImage(inner.canvas, 0, 0);
          bg.globalCompositeOperation = 'source-in';
          bg.fillStyle = toCss(colorSource === 'fg' ? app.fg : app.bg);
          bg.fillRect(0, 0, doc.width, doc.height);

          const g = ctx2d(target);
          if (layer.lockAlpha && targetKey === 'canvas') g.globalCompositeOperation = 'source-atop';
          g.drawImage(band, 0, 0);
          g.globalCompositeOperation = 'source-over';

          layer.thumbDirty = true;
          doc.history.pushPixels({ layer, targetKey, before, label: 'Trazar selección', icon: 'i-shape' });
          doc.invalidate();
          doc.touch();
          return true;
        },
      },
    ],
  });
}

/* ============================================================= IMAGE === */

function canvasSizeDialog(doc) {
  let width = doc.width;
  let height = doc.height;
  let anchor = 'center';
  let wField;
  let hField;

  const anchorGrid = el('div', {
    style: {
      display: 'grid', gridTemplateColumns: 'repeat(3, 28px)', gap: '3px',
    },
  });
  const positions = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'];
  const arrows = ['↖', '↑', '↗', '←', '·', '→', '↙', '↓', '↘'];
  positions.forEach((pos, i) => {
    const btn = el('button.btn.btn--sm', {
      text: arrows[i],
      title: pos,
      style: { height: '28px', padding: '0' },
      onclick: () => {
        anchor = pos;
        anchorGrid.querySelectorAll('button').forEach((b) => b.classList.remove('btn--primary'));
        btn.classList.add('btn--primary');
      },
    });
    if (pos === anchor) btn.classList.add('btn--primary');
    anchorGrid.appendChild(btn);
  });

  openDialog({
    title: 'Tamaño del lienzo',
    body: () => {
      wField = numberField({ label: '', value: width, min: 1, max: 16384, width: 90, onChange: (v) => { width = v; } });
      hField = numberField({ label: '', value: height, min: 1, max: 16384, width: 90, onChange: (v) => { height = v; } });
      return el('div', {}, [
        el('div.form-note', { text: `Tamaño actual: ${doc.width} × ${doc.height} px` }),
        formRow('Anchura', wField, el('span.lbl', { text: 'px' })),
        formRow('Altura', hField, el('span.lbl', { text: 'px' })),
        formRow('Anclaje', anchorGrid),
      ]);
    },
    buttons: [
      { label: 'Cancelar', value: null },
      {
        label: 'Aplicar',
        variant: 'primary',
        action: () => {
          const before = doc.captureState();
          doc.resizeCanvas(width, height, anchor);
          doc.history.pushState('Tamaño del lienzo', before, 'i-crop');
          if (view) view.fit();
          return true;
        },
      },
    ],
  });
}

function imageSizeDialog(doc) {
  let width = doc.width;
  let height = doc.height;
  let linked = true;
  let smooth = true;
  const ratio = doc.width / doc.height;
  let wField;
  let hField;

  openDialog({
    title: 'Escalar imagen',
    body: () => {
      wField = numberField({
        label: '', value: width, min: 1, max: 16384, width: 90,
        onChange: (v) => { width = v; if (linked) { height = Math.round(v / ratio); hField.input.value = String(height); } },
      });
      hField = numberField({
        label: '', value: height, min: 1, max: 16384, width: 90,
        onChange: (v) => { height = v; if (linked) { width = Math.round(v * ratio); wField.input.value = String(width); } },
      });
      return el('div', {}, [
        el('div.form-note', { text: `Tamaño actual: ${doc.width} × ${doc.height} px` }),
        formRow('Anchura', wField, el('span.lbl', { text: 'px' })),
        formRow('Altura', hField, el('span.lbl', { text: 'px' })),
        formRow('Proporción', checkbox({ label: 'Mantener proporción', checked: linked, onChange: (v) => { linked = v; } })),
        formRow('Interpolación', checkbox({ label: 'Suavizado de alta calidad', checked: smooth, onChange: (v) => { smooth = v; } })),
        el('div.form-note', {
          text: 'Desactiva el suavizado para pixel art y sprites: conserva los bordes duros.',
        }),
      ]);
    },
    buttons: [
      { label: 'Cancelar', value: null },
      {
        label: 'Escalar',
        variant: 'primary',
        action: () => {
          const before = doc.captureState();
          doc.scaleImage(width, height, smooth);
          doc.history.pushState('Escalar imagen', before, 'i-transform');
          if (view) view.fit();
          return true;
        },
      },
    ],
  });
}

/** Crop away fully transparent borders. */
function trimTransparent(doc) {
  doc.render(true);
  const { width: w, height: h } = doc;
  const data = ctx2d(doc.canvas).getImageData(0, 0, w, h).data;
  let minX = w; let minY = h; let maxX = -1; let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) { toast('La imagen está completamente vacía.', 'warn'); return; }
  if (minX === 0 && minY === 0 && maxX === w - 1 && maxY === h - 1) {
    toast('No hay bordes transparentes que recortar.');
    return;
  }
  const before = doc.captureState();
  doc.crop({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 });
  doc.history.pushState('Recortar bordes', before, 'i-crop');
  if (view) view.fit();
  ok(`Recortado a ${doc.width} × ${doc.height}`);
}

/* ============================================================ SELECT === */

function selectModifyDialog(doc, kind) {
  const titles = { feather: 'Difuminar selección', grow: 'Agrandar selección', shrink: 'Encoger selección', border: 'Borde de selección' };
  let amount = kind === 'feather' ? 5 : 4;
  openDialog({
    title: titles[kind],
    size: 'sm',
    body: () => el('div', {}, [
      formRow('Cantidad', slider({ min: 1, max: 200, step: 1, value: amount, unit: 'px', onInput: (v) => { amount = v; } })),
    ]),
    buttons: [
      { label: 'Cancelar', value: null },
      {
        label: 'Aplicar',
        variant: 'primary',
        action: () => {
          const before = doc.history.captureSelection();
          if (kind === 'feather') doc.selection.feather(amount);
          else if (kind === 'grow') doc.selection.grow(amount);
          else if (kind === 'shrink') doc.selection.grow(-amount);
          else doc.selection.border(amount);
          doc.history.pushSelection(titles[kind], before);
          doc.emit('selection');
          doc.invalidate();
          return true;
        },
      },
    ],
  });
}

/* =============================================================== HELP === */

const SHORTCUT_HELP = [
  ['Archivo', [
    [`${modKey}+N`, 'Nueva imagen'],
    [`${modKey}+O`, 'Abrir archivo'],
    [`${modKey}+S`, 'Guardar proyecto'],
    [`${modKey}+Shift+S`, 'Guardar archivo .veladura'],
    [`${modKey}+E`, 'Exportar imagen'],
    [`${modKey}+W`, 'Cerrar documento'],
  ]],
  ['Edición', [
    [`${modKey}+Z`, 'Deshacer'],
    [`${modKey}+Shift+Z / ${modKey}+Y`, 'Rehacer'],
    [`${modKey}+X / C / V`, 'Cortar · Copiar · Pegar'],
    [`${modKey}+Shift+C`, 'Copiar combinado'],
    ['Supr', 'Borrar selección'],
    ['Alt+Retroceso', 'Rellenar con color frontal'],
    [`${modKey}+Retroceso`, 'Rellenar con color de fondo'],
  ]],
  ['Selección', [
    [`${modKey}+A`, 'Seleccionar todo'],
    [`${modKey}+D`, 'Deseleccionar'],
    [`${modKey}+Shift+I`, 'Invertir selección'],
    ['Shift / Alt al arrastrar', 'Añadir / restar a la selección'],
  ]],
  ['Capas', [
    [`${modKey}+Shift+N`, 'Nueva capa'],
    [`${modKey}+J`, 'Duplicar capa'],
    [`${modKey}+G`, 'Agrupar capas'],
    [`${modKey}+Shift+E`, 'Combinar hacia abajo'],
    [`${modKey}+[ / ${modKey}+]`, 'Bajar / subir capa'],
  ]],
  ['Vista', [
    [`${modKey}++ / ${modKey}+-`, 'Acercar / alejar'],
    [`${modKey}+0`, 'Ajustar a la ventana'],
    [`${modKey}+1`, 'Tamaño real (100 %)'],
    ['Espacio + arrastrar', 'Panorámica'],
    ['Rueda', 'Zoom en el cursor'],
    ['Shift/Alt + rueda', 'Desplazar horizontal / vertical'],
    ['Alt+R / Alt+Shift+R', 'Rotar vista / restablecer'],
    ["'", 'Rejilla · ; Ajustar a rejilla'],
    [`${modKey}+R`, 'Reglas'],
    ['Tab', 'Ocultar paneles'],
  ]],
  ['Herramientas', [
    ['V M L W', 'Mover · Marco · Lazo · Varita'],
    ['C I G Shift+G', 'Recortar · Cuentagotas · Degradado · Bote'],
    ['B N A E', 'Pincel · Lápiz · Aerógrafo · Goma'],
    ['S J K R O', 'Clonar · Sanear · Emborronar · Enfoque · Exposición'],
    ['U T Z H', 'Formas · Texto · Zoom · Mano'],
    ['[ / ]', 'Pincel más pequeño / más grande'],
    ['X · D', 'Intercambiar colores · restablecer'],
  ]],
  ['Filtros', [
    [`${modKey}+F`, 'Repetir el último filtro'],
    [`${modKey}+Shift+F`, 'Repetir el último filtro con diálogo'],
  ]],
];

function shortcutsDialog() {
  const grid = el('div');
  for (const [section, rows] of SHORTCUT_HELP) {
    grid.appendChild(el('div.form-title', { text: section }));
    const box = el('div.keys-grid');
    for (const [k, d] of rows) {
      box.appendChild(el('div.keys-row', {}, [el('span.k', { text: k }), el('span.d', { text: d })]));
    }
    grid.appendChild(box);
  }
  openDialog({ title: 'Atajos de teclado', size: 'lg', body: grid, buttons: [{ label: 'Cerrar', variant: 'primary', value: true }] });
}

function aboutDialog() {
  openDialog({
    title: 'Acerca de Veladura',
    body: el('div', {}, [
      el('div.about-hero', {}, [
        el('div', { html: '<svg class="ico ico--xl"><use href="#i-cube"></use></svg>' }),
        el('div', {}, [
          el('h2', { text: 'Veladura 1.0' }),
          el('p', { text: 'Editor de imágenes y texturas que corre en localhost. Sin dependencias, sin nube.' }),
        ]),
      ]),
      el('div.about-cols', {}, [
        el('div', {}, [
          el('h4', { text: 'De GIMP' }),
          el('ul', {}, [
            el('li', {}, [el('b', { text: 'Máscaras de capa' }), ' no destructivas']),
            el('li', {}, [el('b', { text: 'Selecciones' }), ' difuminadas con hormigas']),
            el('li', {}, [el('b', { text: 'Desplazar' }), ' envolvente para mosaicos']),
            el('li', {}, [el('b', { text: 'Niveles y curvas' }), ' con histograma']),
          ]),
        ]),
        el('div', {}, [
          el('h4', { text: 'De Photoshop' }),
          el('ul', {}, [
            el('li', {}, [el('b', { text: 'Opacidad + flujo' }), ' separados']),
            el('li', {}, [el('b', { text: 'Máscaras de recorte' }), ' y grupos']),
            el('li', {}, [el('b', { text: 'Historial' }), ' navegable']),
            el('li', {}, [el('b', { text: 'Texto editable' }), ' sobre el lienzo']),
          ]),
        ]),
        el('div', {}, [
          el('h4', { text: 'De Paint.NET' }),
          el('ul', {}, [
            el('li', {}, [el('b', { text: 'Arranque instantáneo' }), ' y UI directa']),
            el('li', {}, [el('b', { text: 'Efectos' }), ' con vista previa en vivo']),
            el('li', {}, [el('b', { text: 'Barra de opciones' }), ' siempre visible']),
          ]),
        ]),
        el('div', {}, [
          el('h4', { text: 'Propio: texturas' }),
          el('ul', {}, [
            el('li', {}, [el('b', { text: 'Hacer sin costuras' }), ' + vista 3×3']),
            el('li', {}, [el('b', { text: 'Mapas PBR' }), ': normal, altura, AO, rugosidad']),
            el('li', {}, [el('b', { text: 'Generadores' }), ' tileables: nubes, mármol, Voronoi']),
          ]),
        ]),
      ]),
      el('div.form-note', {
        text: `Corriendo en ${platform.label}. Los proyectos se guardan en ${platform.storageLabel}`
          + `${platform.exports.supported ? ` y las exportaciones en ${platform.exports.label}` : ''}.`,
      }),
    ]),
    buttons: [{ label: 'Cerrar', variant: 'primary', value: true }],
  });
}

function preferencesDialog() {
  const s = app.settings;
  openDialog({
    title: 'Preferencias',
    body: el('div', {}, [
      el('div.form-title', { text: 'Lienzo' }),
      formRow('Reglas', checkbox({
        label: 'Mostrar reglas', checked: s.showRulers,
        onChange: (v) => { app.set('showRulers', v); document.body.classList.toggle('no-rulers', !v); },
      })),
      formRow('Cuadrícula', checkbox({ label: 'Mostrar cuadrícula', checked: s.showGrid, onChange: (v) => app.set('showGrid', v) })),
      formRow('Ajuste', el('div.ctl', {}, [
        checkbox({ label: 'A la cuadrícula', checked: s.snapGrid, onChange: (v) => app.set('snapGrid', v) }),
        checkbox({ label: 'A las guías', checked: s.snapGuides, onChange: (v) => app.set('snapGuides', v) }),
      ])),
      formRow('Cursor', checkbox({ label: 'Contorno del pincel', checked: s.brushCursor, onChange: (v) => app.set('brushCursor', v) })),
      formRow('Zoom', checkbox({
        label: 'Suavizado de alta calidad al reducir', checked: s.highQualityZoom,
        onChange: (v) => app.set('highQualityZoom', v),
      })),
      formRow('Rejilla de píxeles', slider({
        min: 400, max: 3200, step: 100, value: s.pixelGridAt, unit: '%',
        onInput: (v) => app.set('pixelGridAt', v),
      })),
      el('div.form-title', { text: 'Rendimiento' }),
      formRow('Historial', slider({
        min: 32, max: 2048, step: 32, value: s.historyBudgetMB, unit: 'MB',
        onInput: (v) => {
          app.set('historyBudgetMB', v);
          for (const d of app.docs) { d.history.budget = v * 1024 * 1024; d.history.trim(); }
        },
      })),
      el('div.form-note', {
        text: 'El historial guarda sólo el rectángulo modificado por cada acción, así que este presupuesto rinde mucho más de lo que parece.',
      }),
    ]),
    buttons: [{ label: 'Cerrar', variant: 'primary', value: true }],
  });
}

/* ------------------------------------------------------ layer properties -- */

function openLayerProperties(doc) {
  const layer = doc && doc.activeLayer;
  if (!layer) { err('No hay ninguna capa activa.'); return; }
  const before = doc.captureState();
  let name = layer.name;
  let opacity = Math.round(layer.opacity * 100);
  let blend = layer.blend;

  openDialog({
    title: 'Propiedades de la capa',
    size: 'sm',
    body: () => el('div', {}, [
      el('div.form-row', {}, [
        el('label', { text: 'Nombre' }),
        el('div.ctl', {}, [el('input', { type: 'text', value: name, oninput: (e) => { name = e.target.value; } })]),
      ]),
      el('div.form-row', {}, [
        el('label', { text: 'Modo de fusión' }),
        el('div.ctl', {}, [selectCtl({
          options: groupedBlendOptions(), value: blend, onChange: (v) => { blend = v; },
        })]),
      ]),
      el('div.form-row', {}, [
        el('label', { text: 'Opacidad' }),
        el('div.ctl', {}, [slider({
          min: 0, max: 100, step: 1, value: opacity, unit: '%',
          onInput: (v) => { opacity = v; },
        })]),
      ]),
      el('div.form-note', { text: `Tipo: ${layer.type} · ${doc.width} × ${doc.height} px${layer.mask ? ' · con máscara' : ''}` }),
    ]),
    buttons: [
      { label: 'Cancelar', value: false },
      {
        label: 'Aceptar',
        variant: 'primary',
        action: () => {
          layer.name = name.trim() || layer.name;
          layer.blend = blend;
          layer.opacity = opacity / 100;
          doc.history.pushState('Propiedades de la capa', before);
          doc.emit('layers');
          doc.invalidate();
          doc.touch();
          return true;
        },
      },
    ],
  });
}

/* =========================================================== REGISTRY === */

const COMMANDS = {
  /* ---- file ---- */
  'file.new': { label: 'Nueva imagen…', icon: 'i-new', key: `${modKey}+N`, run: () => newDocumentDialog() },
  'file.open': {
    label: 'Abrir imagen…', icon: 'i-open', key: `${modKey}+O`,
    run: () => document.getElementById('file-input').click(),
  },
  'file.openProject': { label: 'Abrir proyecto guardado…', icon: 'i-cloud', run: () => openProjectBrowser() },
  'file.openProjectFile': {
    label: 'Abrir proyecto .veladura…', icon: 'i-open',
    run: () => document.getElementById('project-input').click(),
  },
  'file.place': {
    label: 'Colocar imagen como capa…', icon: 'i-layers',
    run: () => {
      const input = document.getElementById('file-input');
      input.dataset.mode = 'place';
      input.click();
    },
  },
  'file.save': {
    label: 'Guardar proyecto', icon: 'i-save', key: `${modKey}+S`,
    run: () => need() && saveProject(app.doc),
  },
  'file.saveAs': {
    label: 'Guardar como nuevo proyecto…', icon: 'i-save',
    run: async () => {
      const doc = need();
      if (!doc) return;
      const name = await promptDialog({ title: 'Guardar como', label: 'Nombre del proyecto', value: doc.name });
      if (!name) return;
      doc.name = name;
      await saveProject(doc, { rename: true });
    },
  },
  'file.download': {
    label: 'Guardar archivo .veladura…', icon: 'i-export', key: `${modKey}+Shift+S`,
    run: () => need() && saveProjectFile(app.doc),
  },
  'file.export': { label: 'Exportar imagen…', icon: 'i-export', key: `${modKey}+E`, run: () => need() && openExportDialog(app.doc) },
  'file.exportPbr': { label: 'Exportar conjunto PBR…', icon: 'i-cube', run: () => need() && openPbrDialog(app.doc) },
  'file.close': {
    label: 'Cerrar documento', icon: 'i-close', key: `${modKey}+W`,
    run: async () => {
      const doc = need();
      if (!doc) return;
      if (doc.modified) {
        const yes = await confirmDialog({
          title: 'Cerrar sin guardar',
          message: `"${doc.name}" tiene cambios sin guardar. ¿Cerrar de todos modos?`,
          confirmLabel: 'Cerrar',
          danger: true,
        });
        if (!yes) return;
      }
      app.closeDoc(doc.id);
    },
  },

  /* ---- edit ---- */
  'edit.undo': {
    label: 'Deshacer', icon: 'i-undo', key: `${modKey}+Z`,
    run: () => {
      const doc = need();
      if (!doc) return;
      if (doc.history.undo()) app.status(`Deshecho: ${doc.history.redoLabel || ''}`);
      else toast('No hay nada que deshacer.');
    },
  },
  'edit.redo': {
    label: 'Rehacer', icon: 'i-redo', key: `${modKey}+Shift+Z`,
    run: () => {
      const doc = need();
      if (!doc) return;
      if (doc.history.redo()) app.status(`Rehecho: ${doc.history.undoLabel || ''}`);
      else toast('No hay nada que rehacer.');
    },
  },
  'edit.cut': {
    label: 'Cortar', icon: 'i-close', key: `${modKey}+X`,
    run: () => {
      const doc = need();
      if (!doc) return;
      const clip = copyRegion(doc, false);
      if (!clip) return;
      app.clipboard = clip;
      clearSelection(doc, 'Cortar');
    },
  },
  'edit.copy': {
    label: 'Copiar', icon: 'i-copy', key: `${modKey}+C`,
    run: () => {
      const doc = need();
      if (!doc) return;
      const clip = copyRegion(doc, false);
      if (clip) { app.clipboard = clip; app.status(`Copiado ${clip.width} × ${clip.height} px`); }
    },
  },
  'edit.copyMerged': {
    label: 'Copiar combinado', icon: 'i-copy', key: `${modKey}+Shift+C`,
    run: () => {
      const doc = need();
      if (!doc) return;
      const clip = copyRegion(doc, true);
      if (clip) { app.clipboard = clip; app.status(`Copiado combinado ${clip.width} × ${clip.height} px`); }
    },
  },
  'edit.paste': {
    label: 'Pegar como capa nueva', icon: 'i-copy', key: `${modKey}+V`,
    run: () => {
      const doc = need();
      if (!doc) return;
      if (!app.clipboard) { toast('El portapapeles está vacío.', 'warn'); return; }
      const before = doc.captureState();
      const layer = createLayer({ width: doc.width, height: doc.height, name: 'Pegado' });
      const g = ctx2d(layer.canvas);
      const clip = app.clipboard;
      // Prefer the original position; centre it if it no longer fits.
      const x = clip.x + clip.width <= doc.width ? clip.x : Math.round((doc.width - clip.width) / 2);
      const y = clip.y + clip.height <= doc.height ? clip.y : Math.round((doc.height - clip.height) / 2);
      g.drawImage(clip.canvas, x, y);
      doc.addLayer(layer);
      doc.history.pushState('Pegar', before, 'i-copy');
      app.setTool('move');
    },
  },
  'edit.clear': {
    label: 'Borrar', icon: 'i-eraser', key: 'Supr',
    run: () => { const doc = need(); if (doc) clearSelection(doc); },
  },
  'edit.fillFg': {
    label: 'Rellenar con color frontal', icon: 'i-bucket', key: 'Alt+Retroceso',
    run: () => { const doc = need(); if (doc) fillSelection(doc, toCss(app.fg), 'Rellenar (frente)'); },
  },
  'edit.fillBg': {
    label: 'Rellenar con color de fondo', icon: 'i-bucket', key: `${modKey}+Retroceso`,
    run: () => { const doc = need(); if (doc) fillSelection(doc, toCss(app.bg), 'Rellenar (fondo)'); },
  },
  'edit.stroke': { label: 'Trazar selección…', icon: 'i-shape', run: () => { const doc = need(); if (doc) strokeSelectionDialog(doc); } },
  'edit.preferences': { label: 'Preferencias…', icon: 'i-fx', run: () => preferencesDialog() },

  /* ---- image ---- */
  'image.canvasSize': { label: 'Tamaño del lienzo…', icon: 'i-crop', run: () => { const d = need(); if (d) canvasSizeDialog(d); } },
  'image.scale': { label: 'Escalar imagen…', icon: 'i-transform', run: () => { const d = need(); if (d) imageSizeDialog(d); } },
  'image.cropToSelection': {
    label: 'Recortar a la selección', icon: 'i-crop',
    run: () => {
      const doc = need();
      if (!doc) return;
      const b = doc.selection.active && doc.selection.getBounds();
      if (!b) { err('No hay ninguna selección.'); return; }
      const before = doc.captureState();
      doc.crop(b);
      doc.history.pushState('Recortar a la selección', before, 'i-crop');
      if (view) view.fit();
    },
  },
  'image.trim': { label: 'Recortar bordes transparentes', icon: 'i-crop', run: () => { const d = need(); if (d) trimTransparent(d); } },
  'image.rotate90': { label: 'Rotar 90° a la derecha', icon: 'i-reset', run: () => rotateImage(90) },
  'image.rotate270': { label: 'Rotar 90° a la izquierda', icon: 'i-reset', run: () => rotateImage(270) },
  'image.rotate180': { label: 'Rotar 180°', icon: 'i-reset', run: () => rotateImage(180) },
  'image.flipH': { label: 'Voltear horizontalmente', icon: 'i-swap', run: () => flipImage('h') },
  'image.flipV': { label: 'Voltear verticalmente', icon: 'i-swap', run: () => flipImage('v') },
  'image.duplicate': {
    label: 'Duplicar imagen', icon: 'i-copy',
    run: async () => {
      const doc = need();
      if (!doc) return;
      const copy = await deserializeDoc(serializeDoc(doc));
      copy.name = `${doc.name} copia`;
      app.addDoc(copy);
    },
  },
  'image.flatten': {
    label: 'Aplanar imagen', icon: 'i-layers',
    run: () => {
      const doc = need();
      if (!doc) return;
      const before = doc.captureState();
      doc.flattenImage();
      doc.history.pushState('Aplanar imagen', before, 'i-layers');
    },
  },

  /* ---- layer ---- */
  'layer.new': {
    label: 'Nueva capa', icon: 'i-new', key: `${modKey}+Shift+N`,
    run: () => {
      const doc = need();
      if (!doc) return;
      const before = doc.captureState();
      doc.newLayer();
      doc.history.pushState('Nueva capa', before);
    },
  },
  'layer.duplicate': {
    label: 'Duplicar capa', icon: 'i-copy', key: `${modKey}+J`,
    run: () => {
      const doc = need();
      if (!doc) return;
      const before = doc.captureState();
      if (doc.duplicateLayer(doc.activeLayerId)) doc.history.pushState('Duplicar capa', before, 'i-copy');
    },
  },
  'layer.delete': {
    label: 'Eliminar capa', icon: 'i-trash',
    run: () => {
      const doc = need();
      if (!doc) return;
      const before = doc.captureState();
      if (doc.removeLayer(doc.activeLayerId)) doc.history.pushState('Eliminar capa', before, 'i-trash');
      else toast('No se puede eliminar la única capa.', 'warn');
    },
  },
  'layer.raise': {
    label: 'Subir capa', icon: 'i-up', key: `${modKey}+]`,
    run: () => { const d = need(); if (d) { const b = d.captureState(); if (d.moveLayer(d.activeLayerId, -1)) d.history.pushState('Subir capa', b); } },
  },
  'layer.lower': {
    label: 'Bajar capa', icon: 'i-down', key: `${modKey}+[`,
    run: () => { const d = need(); if (d) { const b = d.captureState(); if (d.moveLayer(d.activeLayerId, 1)) d.history.pushState('Bajar capa', b); } },
  },
  'layer.mergeDown': {
    label: 'Combinar hacia abajo', icon: 'i-merge', key: `${modKey}+Shift+E`,
    run: () => {
      const doc = need();
      if (!doc) return;
      const before = doc.captureState();
      if (doc.mergeDown(doc.activeLayerId)) doc.history.pushState('Combinar hacia abajo', before, 'i-merge');
      else toast('No hay ninguna capa debajo.', 'warn');
    },
  },
  'layer.mergeVisible': {
    label: 'Combinar visibles', icon: 'i-merge',
    run: () => {
      const doc = need();
      if (!doc) return;
      const before = doc.captureState();
      if (doc.mergeVisible()) doc.history.pushState('Combinar visibles', before, 'i-merge');
      else toast('Se necesitan al menos dos capas visibles.', 'warn');
    },
  },
  'layer.flatten': { label: 'Aplanar imagen', icon: 'i-layers', run: () => runCommand('image.flatten') },
  'layer.group': {
    label: 'Agrupar capas', icon: 'i-folder', key: `${modKey}+G`,
    run: () => { const d = need(); if (d) { const b = d.captureState(); if (d.groupLayers()) d.history.pushState('Agrupar capas', b, 'i-folder'); } },
  },
  'layer.ungroup': {
    label: 'Desagrupar', icon: 'i-folder',
    run: () => {
      const doc = need();
      if (!doc) return;
      const before = doc.captureState();
      if (doc.ungroup(doc.activeLayerId)) doc.history.pushState('Desagrupar', before, 'i-folder');
      else toast('La capa activa no es un grupo.', 'warn');
    },
  },
  'layer.mask.add': {
    label: 'Añadir máscara de capa', icon: 'i-mask',
    run: () => {
      const doc = need();
      if (!doc) return;
      const layer = doc.activeLayer;
      if (!layer) return;
      if (layer.mask) { toast('Esta capa ya tiene máscara.', 'warn'); return; }
      const before = doc.captureState();
      const mode = doc.selection.active ? 'black' : 'white';
      addMask(layer, mode);
      if (doc.selection.active) {
        // Seed the mask from the selection: the usual reason for adding one.
        const g = ctx2d(layer.mask);
        g.fillStyle = '#fff';
        const tmp = createCanvas(doc.width, doc.height);
        const tg = ctx2d(tmp);
        tg.fillStyle = '#fff';
        tg.fillRect(0, 0, doc.width, doc.height);
        tg.globalCompositeOperation = 'destination-in';
        tg.drawImage(doc.selection.canvas, 0, 0);
        g.drawImage(tmp, 0, 0);
      }
      doc.history.pushState('Añadir máscara', before, 'i-mask');
      doc.emit('layers');
      doc.invalidate();
    },
  },
  'layer.mask.apply': {
    label: 'Aplicar máscara', icon: 'i-mask',
    run: () => {
      const doc = need();
      const layer = doc && doc.activeLayer;
      if (!layer || !layer.mask) { toast('Esta capa no tiene máscara.', 'warn'); return; }
      const before = doc.captureState();
      removeMask(layer, true);
      doc.history.pushState('Aplicar máscara', before, 'i-mask');
      doc.emit('layers');
      doc.invalidate();
    },
  },
  'layer.mask.remove': {
    label: 'Eliminar máscara', icon: 'i-close',
    run: () => {
      const doc = need();
      const layer = doc && doc.activeLayer;
      if (!layer || !layer.mask) return;
      const before = doc.captureState();
      removeMask(layer, false);
      doc.history.pushState('Eliminar máscara', before, 'i-mask');
      doc.emit('layers');
      doc.invalidate();
    },
  },
  'layer.mask.toggle': {
    label: 'Activar/desactivar máscara', icon: 'i-eye',
    run: () => {
      const doc = need();
      const layer = doc && doc.activeLayer;
      if (!layer || !layer.mask) return;
      layer.maskEnabled = !layer.maskEnabled;
      doc.emit('layers');
      doc.invalidate();
      doc.touch();
    },
  },
  'layer.clip': {
    label: 'Máscara de recorte', icon: 'i-link',
    run: () => {
      const doc = need();
      const layer = doc && doc.activeLayer;
      if (!layer) return;
      const before = doc.captureState();
      layer.clipping = !layer.clipping;
      doc.history.pushState(layer.clipping ? 'Crear máscara de recorte' : 'Quitar máscara de recorte', before, 'i-link');
      doc.emit('layers');
      doc.invalidate();
    },
  },
  'layer.alphaToSelection': {
    label: 'Alfa a selección', icon: 'i-marquee',
    run: () => {
      const doc = need();
      if (!doc) return;
      if (selectionFromLayerAlpha(doc, doc.activeLayer)) ok('Selección creada a partir del alfa de la capa');
    },
  },
  'layer.rasterize': { label: 'Rasterizar texto', icon: 'i-text', run: () => { const d = need(); if (d) rasterizeText(d); } },
  'layer.properties': { label: 'Propiedades de la capa…', icon: 'i-fx', run: () => { const d = need(); if (d) openLayerProperties(d); } },

  /* ---- select ---- */
  'select.all': {
    label: 'Seleccionar todo', icon: 'i-marquee', key: `${modKey}+A`,
    run: () => {
      const doc = need();
      if (!doc) return;
      const before = doc.history.captureSelection();
      doc.selection.selectAll();
      doc.history.pushSelection('Seleccionar todo', before);
      doc.emit('selection');
      doc.invalidate();
    },
  },
  'select.none': {
    label: 'Deseleccionar', icon: 'i-close', key: `${modKey}+D`,
    run: () => {
      const doc = need();
      if (!doc || !doc.selection.active) return;
      const before = doc.history.captureSelection();
      doc.selection.clear();
      doc.history.pushSelection('Deseleccionar', before);
      doc.emit('selection');
      doc.invalidate();
    },
  },
  'select.invert': {
    label: 'Invertir selección', icon: 'i-swap', key: `${modKey}+Shift+I`,
    run: () => {
      const doc = need();
      if (!doc) return;
      const before = doc.history.captureSelection();
      if (!doc.selection.active) doc.selection.selectAll();
      else doc.selection.invert();
      doc.history.pushSelection('Invertir selección', before);
      doc.emit('selection');
      doc.invalidate();
    },
  },
  'select.feather': { label: 'Difuminar…', icon: 'i-blur', run: () => { const d = need(); if (d) selectModifyDialog(d, 'feather'); } },
  'select.grow': { label: 'Agrandar…', icon: 'i-plus', run: () => { const d = need(); if (d) selectModifyDialog(d, 'grow'); } },
  'select.shrink': { label: 'Encoger…', icon: 'i-minus', run: () => { const d = need(); if (d) selectModifyDialog(d, 'shrink'); } },
  'select.border': { label: 'Borde…', icon: 'i-marquee', run: () => { const d = need(); if (d) selectModifyDialog(d, 'border'); } },
  'select.fromAlpha': { label: 'Desde el alfa de la capa', icon: 'i-mask', run: () => runCommand('layer.alphaToSelection') },

  /* ---- view ---- */
  'view.zoomIn': { label: 'Acercar', icon: 'i-zoom', key: `${modKey}++`, run: () => view && view.zoomBy(1.25) },
  'view.zoomOut': { label: 'Alejar', icon: 'i-zoom', key: `${modKey}+-`, run: () => view && view.zoomBy(1 / 1.25) },
  'view.fit': { label: 'Ajustar a la ventana', icon: 'i-nav', key: `${modKey}+0`, run: () => view && view.fit() },
  'view.actual': { label: 'Tamaño real (100 %)', icon: 'i-nav', key: `${modKey}+1`, run: () => view && view.zoomTo100() },
  'view.fill': { label: 'Llenar la ventana', icon: 'i-nav', run: () => view && view.fillScreen() },
  'view.rotateCW': { label: 'Rotar vista 15°', icon: 'i-reset', key: 'Alt+R', run: () => view && view.rotate(15) },
  'view.rotateReset': { label: 'Restablecer rotación', icon: 'i-reset', key: 'Alt+Shift+R', run: () => view && view.resetRotation() },
  'view.rulers': {
    label: 'Reglas', icon: 'i-grid', key: `${modKey}+R`, checkable: () => app.settings.showRulers,
    run: () => {
      app.set('showRulers', !app.settings.showRulers);
      document.body.classList.toggle('no-rulers', !app.settings.showRulers);
      if (view) requestAnimationFrame(() => view._resize());
    },
  },
  'view.grid': {
    label: 'Cuadrícula', icon: 'i-grid', key: "'", checkable: () => app.settings.showGrid,
    run: () => { app.set('showGrid', !app.settings.showGrid); if (view) view.invalidate(); },
  },
  'view.snapGrid': {
    label: 'Ajustar a la cuadrícula', icon: 'i-grid', key: ';', checkable: () => app.settings.snapGrid,
    run: () => app.set('snapGrid', !app.settings.snapGrid),
  },
  'view.guides': {
    label: 'Guías', icon: 'i-grid', checkable: () => app.settings.showGuides,
    run: () => { app.set('showGuides', !app.settings.showGuides); if (view) view.invalidate(); },
  },
  'view.snapGuides': {
    label: 'Ajustar a las guías', icon: 'i-grid', checkable: () => app.settings.snapGuides,
    run: () => app.set('snapGuides', !app.settings.snapGuides),
  },
  'view.clearGuides': {
    label: 'Quitar todas las guías', icon: 'i-close',
    run: () => { const d = need(); if (d) { d.guides = { h: [], v: [] }; d.invalidate(); } },
  },
  'view.gridSettings': {
    label: 'Configurar cuadrícula…', icon: 'i-grid',
    run: () => {
      const doc = need();
      if (!doc) return;
      openDialog({
        title: 'Cuadrícula',
        size: 'sm',
        body: () => el('div', {}, [
          formRow('Separación', slider({
            min: 2, max: 512, step: 1, value: doc.grid.size, unit: 'px',
            onInput: (v) => { doc.grid.size = v; doc.invalidate(); },
          })),
          formRow('Subdivisiones', slider({
            min: 1, max: 16, step: 1, value: doc.grid.subdiv,
            onInput: (v) => { doc.grid.subdiv = v; doc.invalidate(); },
          })),
        ]),
        buttons: [{ label: 'Cerrar', variant: 'primary', value: true }],
      });
    },
  },
  'view.togglePanels': {
    label: 'Ocultar/mostrar paneles', icon: 'i-layers', key: 'Tab',
    run: () => {
      const hidden = document.body.classList.toggle('hide-dock');
      document.body.classList.toggle('hide-toolbox', hidden);
      if (view) requestAnimationFrame(() => view._resize());
    },
  },
  'view.toggleDock': {
    label: 'Panel derecho', icon: 'i-layers',
    run: () => {
      document.body.classList.toggle('hide-dock');
      if (view) requestAnimationFrame(() => view._resize());
    },
  },

  /* ---- filters ---- */
  'filter.repeat': {
    label: 'Repetir el último filtro', icon: 'i-fx', key: `${modKey}+F`,
    run: () => repeatLastFilter(app.doc, false),
  },
  'filter.repeatDialog': {
    label: 'Repetir con ajustes…', icon: 'i-fx', key: `${modKey}+Shift+F`,
    run: () => repeatLastFilter(app.doc, true),
  },

  /* ---- texture ---- */
  'texture.tilePreview': {
    label: 'Vista de mosaico 3×3', icon: 'i-tile',
    run: () => {
      const tab = document.querySelector('[data-tabs="nav"] [data-tab="tile"]');
      if (tab) tab.click();
      document.body.classList.remove('hide-dock');
      if (view) requestAnimationFrame(() => view._resize());
    },
  },
  'texture.quickSeamless': {
    label: 'Hacer sin costuras (rápido)', icon: 'i-tile',
    run: () => {
      const doc = need();
      if (!doc) return;
      applyFilter('make-seamless', { band: 22, mode: 'mirror' }, doc);
      ok('Textura hecha sin costuras — revisa la vista de mosaico');
    },
  },
  'texture.offsetHalf': {
    label: 'Desplazar media imagen', icon: 'i-swap',
    run: () => { const d = need(); if (d) applyFilter('offset', { x: 50, y: 50 }, d); },
  },

  /* ---- help ---- */
  'help.shortcuts': { label: 'Atajos de teclado', icon: 'i-help', key: 'F1', run: () => shortcutsDialog() },
  'help.about': { label: 'Acerca de Veladura', icon: 'i-cube', run: () => aboutDialog() },
};

function rotateImage(angle) {
  const doc = need();
  if (!doc) return;
  const before = doc.captureState();
  doc.rotateImage(angle);
  doc.history.pushState(`Rotar ${angle}°`, before, 'i-reset');
  if (view) view.fit();
}

function flipImage(axis) {
  const doc = need();
  if (!doc) return;
  const before = doc.captureState();
  doc.flipImage(axis);
  doc.history.pushState(axis === 'h' ? 'Voltear horizontal' : 'Voltear vertical', before, 'i-swap');
}

function runCommand(id) {
  const cmd = COMMANDS[id];
  if (!cmd) {
    // Filter ids are routed through the same entry point as commands.
    if (FILTERS.has(id)) { openFilter(id, app.doc); return true; }
    console.warn(`Comando desconocido: ${id}`);
    return false;
  }
  try {
    cmd.run();
  } catch (error) {
    console.error(`[cmd:${id}]`, error);
    err(`Error en "${cmd.label}": ${error.message}`);
  }
  return true;
}

app.bus.on('cmd', (id) => runCommand(id));

/* ================================================================== EXPORTS */

export {
  COMMANDS,
  bindView,
  runCommand,
};
