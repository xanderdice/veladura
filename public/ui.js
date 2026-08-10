/**
 * Veladura — Primitivas de interfaz: DOM, avisos, menús, diálogos, curva
 *
 * Secciones (en orden):
 *   dom
 *   toast
 *   menu
 *   dialog
 *   curve-widget
 */

import { BLEND_MODES, clamp01, curveLUT, roundToStep } from './core.js';

/* ======================================================================= DOM */

/**
 * DOM helpers. Everything the UI builds goes through `el()` so the panels stay
 * declarative and there is exactly one place that knows about event binding.
 */

const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => [...root.querySelectorAll(sel)];

/**
 * el('div.class#id', { attrs }, [children])
 * - `on*` props bind listeners, everything else becomes an attribute
 *   (except `style`, `dataset`, `html` and `text` which are special-cased).
 */
function el(spec, props = {}, children = []) {
  const [tagPart, ...rest] = String(spec).split(/(?=[.#])/);
  const node = document.createElement(tagPart || 'div');

  for (const token of rest) {
    if (token.startsWith('.')) node.classList.add(token.slice(1));
    else if (token.startsWith('#')) node.id = token.slice(1);
  }

  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'text') node.textContent = value;
      else if (key === 'html') node.innerHTML = value;
      else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key === 'class') node.className += (node.className ? ' ' : '') + value;
      else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected') {
        node[key] = value;
      } else node.setAttribute(key, value === true ? '' : String(value));
    }
  }

  append(node, children);
  return node;
}

function append(node, children) {
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    else if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else node.appendChild(child);
  }
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/** <svg class="ico"><use href="#i-name"></use></svg> */
function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `ico ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${name}`);
  svg.appendChild(use);
  return svg;
}

function setIcon(svg, name) {
  const use = svg.querySelector('use');
  if (use) use.setAttribute('href', `#${name}`);
}

/* ------------------------------------------------------------ controls -- */

/**
 * Slider with a numeric field. Returns the row element; `onInput` fires with
 * the numeric value while dragging.
 */
function slider({ label, min = 0, max = 100, step = 1, value = 0, unit = '', onInput, width }) {
  const range = el('input', { type: 'range', min, max, step, value });
  const num = el('input.val', { type: 'number', min, max, step, value: roundToStep(value, step) });
  if (width) range.style.width = `${width}px`;

  const push = (v, fromRange) => {
    const n = clampStep(v, min, max, step);
    range.value = String(n);
    if (!fromRange || document.activeElement !== num) num.value = String(roundToStep(n, step));
    if (onInput) onInput(n);
  };
  range.addEventListener('input', () => push(+range.value, true));
  num.addEventListener('input', () => {
    const v = parseFloat(num.value);
    if (Number.isFinite(v)) push(v, false);
  });
  num.addEventListener('blur', () => { num.value = String(roundToStep(+range.value, step)); });

  const row = el('div.slider', {}, [
    label ? el('span.lbl.scrub', { text: label, title: 'Arrastra para ajustar' }) : null,
    range,
    num,
    unit ? el('span.lbl', { text: unit }) : null,
  ]);

  // Photoshop-style scrubbing on the label.
  const lbl = row.querySelector('.scrub');
  if (lbl) makeScrubbable(lbl, () => +range.value, (v) => push(v, false), step, min, max);

  row.setValue = (v) => push(v, false);
  row.getValue = () => +range.value;
  row.input = range;
  row.number = num;
  return row;
}

function clampStep(v, min, max, step) {
  let n = Math.min(max, Math.max(min, v));
  if (step) n = Math.round(n / step) * step;
  return +n.toFixed(6);
}

function makeScrubbable(node, get, set, step = 1, min = -Infinity, max = Infinity) {
  node.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    node.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startValue = get();
    const move = (ev) => {
      const delta = (ev.clientX - startX) * (ev.shiftKey ? step * 0.1 : step);
      set(Math.min(max, Math.max(min, startValue + delta)));
    };
    const up = () => {
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', up);
    };
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
  });
}

function select({ options, value, onChange, title }) {
  const node = el('select', { title: title || '' });
  for (const opt of options) {
    if (opt.group) {
      const group = el('optgroup', { label: opt.group });
      for (const child of opt.options) {
        group.appendChild(el('option', { value: child.value, text: child.label, selected: child.value === value }));
      }
      node.appendChild(group);
    } else {
      node.appendChild(el('option', { value: opt.value, text: opt.label, selected: opt.value === value }));
    }
  }
  node.value = value;
  if (onChange) node.addEventListener('change', () => onChange(node.value));
  return node;
}

function checkbox({ label, checked, onChange, title }) {
  const input = el('input', { type: 'checkbox', checked: !!checked });
  if (onChange) input.addEventListener('change', () => onChange(input.checked));
  return el('label.check', { title: title || '' }, [input, label]);
}

function numberField({ label, value, min, max, step = 1, width = 56, onChange, suffix }) {
  const input = el('input', { type: 'number', value, min, max, step, style: { width: `${width}px` } });
  const commit = () => {
    let v = parseFloat(input.value);
    if (!Number.isFinite(v)) v = min ?? 0;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    input.value = String(v);
    if (onChange) onChange(v);
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commit(); input.blur(); } });
  const row = el('div.field', {}, [label ? el('span.lbl', { text: label }) : null, input, suffix ? el('span.lbl', { text: suffix }) : null]);
  row.input = input;
  return row;
}

function segmented({ items, value, onChange }) {
  const node = el('div.seg');
  for (const item of items) {
    const btn = el('button', {
      title: item.title || item.label || '',
      dataset: { value: item.value },
      onclick: () => {
        node.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === item.value));
        if (onChange) onChange(item.value);
      },
    }, item.icon ? [icon(item.icon, 'ico--sm')] : [item.label]);
    if (item.value === value) btn.classList.add('active');
    node.appendChild(btn);
  }
  node.setValue = (v) => node.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === v));
  return node;
}

function iconButton({ name, title, onClick, active, disabled }) {
  const btn = el('button.icon-btn', { title: title || '', disabled: !!disabled, onclick: onClick }, [icon(name, 'ico--sm')]);
  if (active) btn.classList.add('active');
  return btn;
}

function button({ label, name, title, onClick, variant = '', disabled }) {
  return el(`button.btn${variant ? `.${variant}` : ''}`, { title: title || '', disabled: !!disabled, onclick: onClick }, [
    name ? icon(name, 'ico--sm') : null,
    label,
  ]);
}

function sep() {
  return el('div.opt-sep');
}

/**
 * Blend modes grouped for a <select>. Lives here because it turns the model's
 * BLEND_MODES into option groups for the `select()` primitive above, and both
 * the layers panel and the layer-properties dialog need exactly this shape.
 */
function groupedBlendOptions() {
  const groups = [];
  const seen = new Map();
  for (const mode of BLEND_MODES) {
    if (!seen.has(mode.group)) {
      const entry = { group: mode.group, options: [] };
      seen.set(mode.group, entry);
      groups.push(entry);
    }
    seen.get(mode.group).options.push({ value: mode.id, label: mode.name });
  }
  return groups;
}

function formRow(label, ...controls) {
  return el('div.form-row', {}, [el('label', { text: label }), el('div.ctl', {}, controls)]);
}

/* ===================================================================== TOAST */

/** Transient messages. Errors stay longer than confirmations. */

const root = () => document.getElementById('toast-root');
const ICONS = { good: 'i-check', bad: 'i-close', warn: 'i-help', '': 'i-cloud' };

function toast(message, kind = '', ms) {
  const host = root();
  if (!host) return;
  const node = el(`div.toast${kind ? `.${kind}` : ''}`, {}, [
    icon(ICONS[kind] || ICONS[''], 'ico--sm'),
    el('span', { text: String(message) }),
  ]);
  host.appendChild(node);

  const life = ms ?? (kind === 'bad' ? 5200 : 2400);
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 200);
  }, life);
  return node;
}

const ok = (m, ms) => toast(m, 'good', ms);
const err = (m, ms) => toast(m, 'bad', ms);
const warn = (m, ms) => toast(m, 'warn', ms);

/* ====================================================================== MENU */

/**
 * Dropdown / context menus with submenus.
 *
 * One open menu chain at a time; clicking anywhere else or pressing Escape
 * closes it. Positions are flipped when they would overflow the window, which
 * matters for the right-most menubar entries and for context menus near an edge.
 */

let openChain = [];
let outsideHandler = null;

function closeMenus() {
  for (const node of openChain) node.remove();
  openChain = [];
  document.querySelectorAll('.menu-btn.open').forEach((b) => b.classList.remove('open'));
  if (outsideHandler) {
    document.removeEventListener('pointerdown', outsideHandler, true);
    document.removeEventListener('keydown', keyHandler, true);
    outsideHandler = null;
  }
}

function keyHandler(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeMenus();
  }
}

/**
 * @param {Array} items
 * @param {{x:number,y:number,anchor?:HTMLElement,level?:number}} pos
 */
function openMenu(items, pos = {}) {
  const level = pos.level || 0;
  // Opening at a given level closes anything deeper.
  while (openChain.length > level) openChain.pop().remove();

  const node = el('div.dropdown');
  buildInto(node, items, level);
  document.getElementById('menu-root').appendChild(node);

  // Measure, then place.
  const rect = node.getBoundingClientRect();
  let x = pos.x ?? 0;
  let y = pos.y ?? 0;
  if (pos.anchor) {
    const a = pos.anchor.getBoundingClientRect();
    x = a.left;
    y = a.bottom + 2;
  }
  if (x + rect.width > window.innerWidth - 6) {
    x = pos.submenuFlip ? x - rect.width - (pos.anchorWidth || 0) : window.innerWidth - rect.width - 6;
  }
  if (y + rect.height > window.innerHeight - 6) {
    y = Math.max(6, window.innerHeight - rect.height - 6);
  }
  node.style.left = `${Math.max(4, x)}px`;
  node.style.top = `${Math.max(4, y)}px`;

  openChain[level] = node;
  openChain.length = level + 1;

  if (!outsideHandler) {
    outsideHandler = (e) => {
      if (openChain.some((n) => n.contains(e.target))) return;
      if (e.target.closest && e.target.closest('.menu-btn')) return;
      closeMenus();
    };
    // Capture phase: close before the click reaches whatever is underneath.
    setTimeout(() => {
      document.addEventListener('pointerdown', outsideHandler, true);
      document.addEventListener('keydown', keyHandler, true);
    }, 0);
  }
  return node;
}

function buildInto(node, items, level) {
  clear(node);
  for (const item of items) {
    if (!item) continue;
    if (item.sep) { node.appendChild(el('div.mi-sep')); continue; }
    if (item.title) { node.appendChild(el('div.mi-title', { text: item.title })); continue; }

    const row = el(`button.mi${item.disabled ? '.disabled' : ''}${item.submenu ? '.has-sub' : ''}`, {
      type: 'button',
    }, [
      item.checked !== undefined
        ? el('span.mi-check', { text: item.checked ? '✓' : '' })
        : (item.icon ? icon(item.icon, 'ico--sm') : el('span.mi-check')),
      el('span.mi-label', { text: item.label }),
      item.key ? el('span.mi-key', { text: item.key }) : null,
    ]);

    if (item.disabled) {
      node.appendChild(row);
      continue;
    }

    if (item.submenu) {
      const open = () => {
        const r = row.getBoundingClientRect();
        const sub = typeof item.submenu === 'function' ? item.submenu() : item.submenu;
        openMenu(sub, {
          x: r.right - 3,
          y: r.top - 4,
          level: level + 1,
          submenuFlip: true,
          anchorWidth: r.width,
        });
      };
      row.addEventListener('pointerenter', open);
      row.addEventListener('click', open);
    } else {
      row.addEventListener('pointerenter', () => {
        while (openChain.length > level + 1) openChain.pop().remove();
      });
      row.addEventListener('click', () => {
        closeMenus();
        if (item.onSelect) item.onSelect();
      });
    }
    node.appendChild(row);
  }
}

function isMenuOpen() {
  return openChain.length > 0;
}

/* ==================================================================== DIALOG */

/**
 * Modal and modeless dialogs.
 *
 * `passive: true` gives a modeless panel (used by filter previews) — the
 * backdrop stops catching pointer events so the canvas underneath stays live
 * while the dialog is open.
 */

const stack = [];

function openDialog({
  title = '',
  size = '',
  body,
  buttons = [],
  onClose,
  passive = false,
  closeOnBackdrop = !passive,
  draggable = true,
  width,
}) {
  const root = document.getElementById('dialog-root');
  const bodyNode = el('div.dialog-body');

  const dialog = el(`div.dialog${size ? `.dialog--${size}` : ''}`, {}, [
    el('div.dialog-head', {}, [
      icon('i-fx', 'ico--sm'),
      el('span', { text: title }),
      el('button.icon-btn', { title: 'Cerrar (Esc)', onclick: () => handle.close(null) }, [icon('i-close', 'ico--sm')]),
    ]),
    bodyNode,
  ]);
  if (width) dialog.style.width = typeof width === 'number' ? `${width}px` : width;

  const backdrop = el(`div.backdrop${passive ? '.backdrop--passive' : ''}`, {}, [dialog]);

  let resolveFn = null;
  const handle = {
    el: dialog,
    body: bodyNode,
    backdrop,
    result: null,
    setTitle(t) { dialog.querySelector('.dialog-head span').textContent = t; },
    setBody(node) { clear(bodyNode); bodyNode.appendChild(node); },
    close(result) {
      if (!stack.includes(handle)) return;
      stack.splice(stack.indexOf(handle), 1);
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      if (onClose) onClose(result);
      if (resolveFn) resolveFn(result);
    },
    promise: null,
  };
  handle.promise = new Promise((resolve) => { resolveFn = resolve; });

  const content = typeof body === 'function' ? body(handle) : body;
  if (content) bodyNode.appendChild(content);

  if (buttons.length) {
    const foot = el('div.dialog-foot');
    let spacerAdded = false;
    for (const btn of buttons) {
      if (btn.spacer) { foot.appendChild(el('div.flex-spacer')); spacerAdded = true; continue; }
      if (!spacerAdded && btn.align !== 'left') { foot.appendChild(el('div.flex-spacer')); spacerAdded = true; }
      const node = el(`button.btn${btn.variant ? `.btn--${btn.variant}` : ''}`, {
        text: btn.label,
        disabled: !!btn.disabled,
        onclick: () => {
          const r = btn.action ? btn.action(handle) : btn.value;
          if (btn.keepOpen) return;
          handle.close(r === undefined ? btn.value : r);
        },
      });
      btn.ref = node;
      foot.appendChild(node);
    }
    dialog.appendChild(foot);
  }

  function onKey(e) {
    if (stack[stack.length - 1] !== handle) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      handle.close(null);
    } else if (e.key === 'Enter' && !e.shiftKey && e.target.tagName !== 'TEXTAREA') {
      const primary = buttons.find((b) => b.variant === 'primary');
      if (primary && !primary.ref?.disabled) {
        e.preventDefault();
        e.stopPropagation();
        const r = primary.action ? primary.action(handle) : primary.value;
        if (!primary.keepOpen) handle.close(r === undefined ? primary.value : r);
      }
    }
  }
  document.addEventListener('keydown', onKey, true);

  if (closeOnBackdrop) {
    backdrop.addEventListener('pointerdown', (e) => {
      if (e.target === backdrop) handle.close(null);
    });
  }

  if (draggable) makeDraggable(dialog, dialog.querySelector('.dialog-head'));

  root.appendChild(backdrop);
  stack.push(handle);

  // Autofocus the first sensible control.
  requestAnimationFrame(() => {
    const focusable = dialog.querySelector('input:not([type=range]):not([type=checkbox]), select, textarea, .btn--primary');
    if (focusable) focusable.focus();
    if (focusable && focusable.select) focusable.select();
  });

  return handle;
}

function makeDraggable(dialog, handleEl) {
  if (!handleEl) return;
  handleEl.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const rect = dialog.getBoundingClientRect();
    dialog.style.position = 'fixed';
    dialog.style.margin = '0';
    dialog.style.left = `${rect.left}px`;
    dialog.style.top = `${rect.top}px`;
    const ox = e.clientX - rect.left;
    const oy = e.clientY - rect.top;
    handleEl.setPointerCapture(e.pointerId);

    const move = (ev) => {
      const x = Math.max(0, Math.min(window.innerWidth - 80, ev.clientX - ox));
      const y = Math.max(0, Math.min(window.innerHeight - 40, ev.clientY - oy));
      dialog.style.left = `${x}px`;
      dialog.style.top = `${y}px`;
    };
    const up = () => {
      handleEl.removeEventListener('pointermove', move);
      handleEl.removeEventListener('pointerup', up);
    };
    handleEl.addEventListener('pointermove', move);
    handleEl.addEventListener('pointerup', up);
  });
}

/* ------------------------------------------------------------ shortcuts -- */

function confirmDialog({ title = 'Confirmar', message, confirmLabel = 'Aceptar', cancelLabel = 'Cancelar', danger = false }) {
  return openDialog({
    title,
    size: 'sm',
    body: el('div', { style: { fontSize: '12px', lineHeight: '1.6' }, text: message }),
    buttons: [
      { label: cancelLabel, value: false },
      { label: confirmLabel, variant: danger ? 'danger' : 'primary', value: true },
    ],
  }).promise;
}

function alertDialog({ title = 'Aviso', message }) {
  return openDialog({
    title,
    size: 'sm',
    body: el('div', { style: { fontSize: '12px', lineHeight: '1.6' }, text: message }),
    buttons: [{ label: 'Cerrar', variant: 'primary', value: true }],
  }).promise;
}

function promptDialog({ title = 'Nombre', label = 'Nombre', value = '', placeholder = '' }) {
  let input;
  return openDialog({
    title,
    size: 'sm',
    body: () => {
      input = el('input', { type: 'text', value, placeholder, style: { width: '100%' } });
      return el('div.form-row.full', {}, [el('label', { text: label }), el('div.ctl', {}, [input])]);
    },
    buttons: [
      { label: 'Cancelar', value: null },
      { label: 'Aceptar', variant: 'primary', action: () => input.value.trim() || null },
    ],
  }).promise;
}

function topDialog() {
  return stack[stack.length - 1] || null;
}

function closeAllDialogs() {
  while (stack.length) stack[stack.length - 1].close(null);
}

/* ============================================================== CURVE-WIDGET */

/**
 * Interactive tone-curve editor: drag points, double-click to remove, click on
 * empty space to add. Draws the source histogram behind the curve so you can
 * see which tones you are actually moving.
 */

const SIZE = 256;

function createCurveWidget({ points, channel = 'rgb', histogram, onChange }) {
  const canvas = el('canvas.curve-canvas', { width: SIZE, height: SIZE });
  const g = canvas.getContext('2d');
  const state = {
    points: JSON.parse(JSON.stringify(points || { rgb: [[0, 0], [1, 1]] })),
    channel,
    dragging: -1,
    histogram,
  };

  const list = () => {
    if (!state.points[state.channel]) state.points[state.channel] = [[0, 0], [1, 1]];
    return state.points[state.channel];
  };

  function toCanvas(p) {
    return [p[0] * (SIZE - 1), (1 - p[1]) * (SIZE - 1)];
  }
  function fromEvent(e) {
    const r = canvas.getBoundingClientRect();
    const x = clamp01((e.clientX - r.left) / r.width);
    const y = clamp01(1 - (e.clientY - r.top) / r.height);
    return [x, y];
  }

  function draw() {
    g.clearRect(0, 0, SIZE, SIZE);
    g.fillStyle = '#0a0d10';
    g.fillRect(0, 0, SIZE, SIZE);

    if (state.histogram) {
      const h = state.channel === 'r' ? state.histogram.r
        : state.channel === 'g' ? state.histogram.g
        : state.channel === 'b' ? state.histogram.b
        : state.histogram.l;
      let max = 0;
      for (let i = 0; i < 256; i++) if (h[i] > max) max = h[i];
      if (max > 0) {
        g.fillStyle = 'rgba(143,216,232,.18)';
        for (let i = 0; i < 256; i++) {
          // sqrt keeps low-count bins visible next to a huge spike
          const v = Math.sqrt(h[i] / max) * SIZE;
          g.fillRect(i, SIZE - v, 1, v);
        }
      }
    }

    g.strokeStyle = 'rgba(255,255,255,.09)';
    g.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const p = (i / 4) * SIZE;
      g.beginPath();
      g.moveTo(p, 0); g.lineTo(p, SIZE);
      g.moveTo(0, p); g.lineTo(SIZE, p);
      g.stroke();
    }
    g.strokeStyle = 'rgba(255,255,255,.14)';
    g.beginPath();
    g.moveTo(0, SIZE); g.lineTo(SIZE, 0);
    g.stroke();

    const lut = curveLUT(list());
    g.strokeStyle = { r: '#ff7b6e', g: '#7ed69a', b: '#8fb0ff', rgb: '#eef6fa' }[state.channel];
    g.lineWidth = 1.6;
    g.beginPath();
    for (let i = 0; i < SIZE; i++) {
      const y = SIZE - 1 - (lut[Math.round((i / (SIZE - 1)) * 255)] / 255) * (SIZE - 1);
      if (i === 0) g.moveTo(i, y); else g.lineTo(i, y);
    }
    g.stroke();

    for (const p of list()) {
      const [cx, cy] = toCanvas(p);
      g.fillStyle = '#fff';
      g.strokeStyle = '#0a0d10';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(cx, cy, 4.5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
  }

  function hitIndex(pt) {
    const pts = list();
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(pts[i][0] - pt[0], pts[i][1] - pt[1]) < 0.045) return i;
    }
    return -1;
  }

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const pt = fromEvent(e);
    const idx = hitIndex(pt);
    if (idx >= 0) {
      state.dragging = idx;
    } else {
      const pts = list();
      pts.push(pt);
      pts.sort((a, b) => a[0] - b[0]);
      state.dragging = pts.indexOf(pt);
    }
    draw();
    if (onChange) onChange(state.points);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.dragging < 0) return;
    const pts = list();
    const pt = fromEvent(e);
    // End points stay pinned to their edge so the curve always spans 0..1.
    if (state.dragging === 0) pt[0] = 0;
    else if (state.dragging === pts.length - 1) pt[0] = 1;
    else {
      const lo = pts[state.dragging - 1][0] + 0.004;
      const hi = pts[state.dragging + 1][0] - 0.004;
      pt[0] = Math.min(hi, Math.max(lo, pt[0]));
    }
    pts[state.dragging] = pt;
    draw();
    if (onChange) onChange(state.points);
  });

  const stop = () => { state.dragging = -1; };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);

  canvas.addEventListener('dblclick', (e) => {
    const pts = list();
    const idx = hitIndex(fromEvent(e));
    if (idx > 0 && idx < pts.length - 1) {
      pts.splice(idx, 1);
      draw();
      if (onChange) onChange(state.points);
    }
  });

  draw();

  return {
    canvas,
    setChannel(ch) { state.channel = ch; draw(); },
    setHistogram(h) { state.histogram = h; draw(); },
    reset() {
      state.points[state.channel] = [[0, 0], [1, 1]];
      draw();
      if (onChange) onChange(state.points);
    },
    resetAll() {
      state.points = { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] };
      draw();
      if (onChange) onChange(state.points);
    },
    getPoints() { return state.points; },
    redraw: draw,
  };
}

/* ================================================================== EXPORTS */

export {
  button,
  checkbox,
  clear,
  closeMenus,
  confirmDialog,
  createCurveWidget,
  el,
  err,
  formRow,
  groupedBlendOptions,
  icon,
  iconButton,
  numberField,
  ok,
  openDialog,
  openMenu,
  promptDialog,
  segmented,
  select,
  sep,
  slider,
  toast,
};
