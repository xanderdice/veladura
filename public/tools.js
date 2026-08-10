/**
 * Veladura — Las 24 herramientas y el motor de pincel
 *
 * Secciones (en orden):
 *   brush-engine
 *   stroke
 *   paint
 *   retouch
 *   select
 *   transform
 *   misc
 *   text
 *   index
 */

import { BLEND_MODES, LAYER_TYPES, SELECT_MODE, app, clamp, clamp01, cloneCanvas, createCanvas, createLayer, ctx2d, deg2rad, luma, magicWandMask, rectAlign, rectFromPoints, rectUnion, rgb, snapToGuides, targetCanvas, toCss } from './core.js';
import { button, checkbox, el, err, numberField, segmented, select, select as selectCtl, sep, slider, toast } from './ui.js';

/* ============================================================== BRUSH-ENGINE */

/**
 * Brush engine.
 *
 * A stroke is a run of *dabs* stamped along the pointer path at a fixed
 * spacing, which is what makes a brush feel like a brush instead of a polyline:
 * spacing, hardness, flow, scatter and pressure all act per dab.
 *
 * Tips are rendered once into a small canvas and cached — stamping is then a
 * plain drawImage, so a 300px soft brush costs the same as a 3px one.
 */

const tipCache = new Map();
const MAX_CACHE = 48;

const BRUSH_SHAPES = [
  { id: 'round', name: 'Redondo' },
  { id: 'square', name: 'Cuadrado' },
  { id: 'spray', name: 'Aerógrafo' },
  { id: 'chalk', name: 'Tiza' },
  { id: 'bristle', name: 'Cerdas' },
];

/**
 * @param {object} spec { size, hardness 0..1, shape, angle deg, roundness 0..1, color css }
 * @returns {HTMLCanvasElement} tip bitmap, dab centre at its middle
 */
function getTip(spec) {
  const size = Math.max(1, Math.round(spec.size));
  const hardness = clamp01(spec.hardness ?? 1);
  const shape = spec.shape || 'round';
  const angle = spec.angle || 0;
  const roundness = clamp(spec.roundness ?? 1, 0.05, 1);
  const color = spec.color || '#000';

  const key = `${size}|${hardness.toFixed(3)}|${shape}|${angle}|${roundness.toFixed(3)}|${color}`;
  const hit = tipCache.get(key);
  if (hit) return hit;

  // Padding leaves room for the soft falloff so the tip never clips.
  const pad = 2;
  const dim = size + pad * 2;
  const c = createCanvas(dim, dim);
  const g = ctx2d(c);
  const cx = dim / 2;
  const cy = dim / 2;
  const r = size / 2;

  g.translate(cx, cy);
  g.rotate((angle * Math.PI) / 180);
  g.scale(1, roundness);

  switch (shape) {
    case 'square': {
      g.fillStyle = color;
      if (hardness >= 0.99) {
        g.fillRect(-r, -r, size, size);
      } else {
        // Soft square: blur the edge with a shrinking stack of rects.
        const steps = Math.max(2, Math.round((1 - hardness) * 10));
        for (let i = steps; i >= 1; i--) {
          g.globalAlpha = 1 / steps;
          const rr = r * (i / steps);
          g.fillRect(-rr, -rr, rr * 2, rr * 2);
        }
        g.globalAlpha = 1;
      }
      break;
    }
    case 'spray': {
      const dots = Math.max(12, Math.round(size * size * 0.10));
      g.fillStyle = color;
      for (let i = 0; i < dots; i++) {
        const a = Math.random() * Math.PI * 2;
        // sqrt keeps the density uniform rather than centre-heavy
        const d = Math.sqrt(Math.random()) * r;
        const px = Math.cos(a) * d;
        const py = Math.sin(a) * d;
        g.globalAlpha = 0.25 + 0.75 * (1 - d / r) * hardness;
        g.beginPath();
        g.arc(px, py, Math.max(0.5, size * 0.035), 0, Math.PI * 2);
        g.fill();
      }
      g.globalAlpha = 1;
      break;
    }
    case 'chalk': {
      const grad = g.createRadialGradient(0, 0, 0, 0, 0, r);
      grad.addColorStop(0, color);
      grad.addColorStop(clamp01(hardness * 0.7), color);
      grad.addColorStop(1, 'transparent');
      g.fillStyle = grad;
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.fill();
      // Punch out speckles for a dry-media look.
      g.globalCompositeOperation = 'destination-out';
      const holes = Math.max(8, Math.round(size * 1.2));
      for (let i = 0; i < holes; i++) {
        const a = Math.random() * Math.PI * 2;
        const d = Math.sqrt(Math.random()) * r;
        g.globalAlpha = 0.25 + Math.random() * 0.5;
        g.beginPath();
        g.arc(Math.cos(a) * d, Math.sin(a) * d, Math.max(0.4, size * 0.05 * Math.random()), 0, Math.PI * 2);
        g.fill();
      }
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      break;
    }
    case 'bristle': {
      const hairs = Math.max(6, Math.round(size * 0.55));
      g.strokeStyle = color;
      g.lineCap = 'round';
      for (let i = 0; i < hairs; i++) {
        const a = Math.random() * Math.PI * 2;
        const d = Math.sqrt(Math.random()) * r;
        const px = Math.cos(a) * d;
        const py = Math.sin(a) * d;
        g.globalAlpha = (0.18 + Math.random() * 0.5) * (0.4 + hardness * 0.6);
        g.lineWidth = Math.max(0.6, size * 0.035);
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(px + (Math.random() - 0.5) * size * 0.22, py + (Math.random() - 0.5) * size * 0.22);
        g.stroke();
      }
      g.globalAlpha = 1;
      break;
    }
    default: {
      if (hardness >= 0.995) {
        g.fillStyle = color;
        g.beginPath();
        g.arc(0, 0, r, 0, Math.PI * 2);
        g.fill();
      } else {
        const grad = g.createRadialGradient(0, 0, 0, 0, 0, r);
        const solid = clamp01(hardness);
        grad.addColorStop(0, color);
        // Two intermediate stops approximate a Gaussian much better than a
        // straight ramp; a linear falloff looks like a cheap airbrush.
        grad.addColorStop(solid, color);
        grad.addColorStop(solid + (1 - solid) * 0.5, fade(color, 0.42));
        grad.addColorStop(1, fade(color, 0));
        g.fillStyle = grad;
        g.beginPath();
        g.arc(0, 0, r, 0, Math.PI * 2);
        g.fill();
      }
      break;
    }
  }

  if (tipCache.size > MAX_CACHE) {
    // Drop the oldest handful; brushes churn on size sliders.
    const keys = [...tipCache.keys()].slice(0, 12);
    for (const k of keys) tipCache.delete(k);
  }
  tipCache.set(key, c);
  return c;
}

function fade(css, alpha) {
  const m = /^#([0-9a-f]{6})$/i.exec(css);
  if (m) {
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const rgba = /^rgba?\(([^)]+)\)$/i.exec(css);
  if (rgba) {
    const parts = rgba[1].split(',').map((s) => s.trim());
    return `rgba(${parts[0]},${parts[1]},${parts[2]},${alpha})`;
  }
  return `rgba(0,0,0,${alpha})`;
}

function clearTipCache() {
  tipCache.clear();
}

/**
 * Stamps dabs along a path. One instance per stroke.
 */
class DabStamper {
  /**
   * @param {CanvasRenderingContext2D} ctx target (usually the stroke scratch)
   * @param {object} opts brush options bag
   */
  constructor(ctx, opts) {
    this.ctx = ctx;
    this.o = opts;
    this.last = null;
    this.carry = 0;          // leftover distance from the previous segment
    this.dirty = null;
    this.dabCount = 0;
  }

  spacingPx(size) {
    return Math.max(0.6, (this.o.spacing ?? 0.12) * size);
  }

  sizeAt(pressure) {
    const base = this.o.size || 1;
    if (!this.o.pressureSize) return base;
    // Never collapse to zero: a 0-pressure sample would drop the dab entirely.
    return Math.max(1, base * (0.15 + 0.85 * pressure));
  }

  alphaAt(pressure) {
    const flow = clamp01(this.o.flow ?? 1);
    return this.o.pressureFlow ? flow * pressure : flow;
  }

  stamp(x, y, pressure, angleOverride) {
    const o = this.o;
    const size = this.sizeAt(pressure);
    const alpha = this.alphaAt(pressure);
    if (alpha <= 0) return;

    let px = x;
    let py = y;
    if (o.scatter) {
      const s = o.scatter * size;
      px += (Math.random() - 0.5) * s;
      py += (Math.random() - 0.5) * s;
    }

    const jitter = o.sizeJitter ? 1 - Math.random() * o.sizeJitter : 1;
    const finalSize = Math.max(1, size * jitter);

    const tip = getTip({
      size: finalSize,
      hardness: o.hardness,
      shape: o.shape,
      angle: angleOverride !== undefined ? angleOverride : (o.angle || 0),
      roundness: o.roundness,
      color: o.color,
    });

    const g = this.ctx;
    g.globalAlpha = alpha;
    g.globalCompositeOperation = 'source-over';
    const dx = px - tip.width / 2;
    const dy = py - tip.height / 2;
    g.drawImage(tip, dx, dy);
    g.globalAlpha = 1;
    this.dabCount += 1;
    this._markDirty(dx, dy, tip.width, tip.height);
  }

  /** Stamp along the segment from the previous point, respecting spacing. */
  to(x, y, pressure) {
    if (!this.last) {
      this.stamp(x, y, pressure);
      this.last = { x, y, p: pressure };
      this.carry = 0;
      return;
    }
    const { x: lx, y: ly, p: lp } = this.last;
    const dx = x - lx;
    const dy = y - ly;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-3) return;

    const angle = this.o.followPath ? (Math.atan2(dy, dx) * 180) / Math.PI + (this.o.angle || 0) : undefined;
    const nx = dx / dist;
    const ny = dy / dist;

    let travelled = -this.carry;
    while (travelled + this._spacingFor(pressure) <= dist) {
      travelled += this._spacingFor(pressure);
      const t = travelled / dist;
      const p = lp + (pressure - lp) * t;
      this.stamp(lx + nx * travelled, ly + ny * travelled, p, angle);
    }
    this.carry = dist - travelled;
    this.last = { x, y, p: pressure };
  }

  _spacingFor(pressure) {
    return this.spacingPx(this.sizeAt(pressure));
  }

  _markDirty(x, y, w, h) {
    const r = { x, y, w, h };
    if (!this.dirty) this.dirty = r;
    else {
      const x0 = Math.min(this.dirty.x, r.x);
      const y0 = Math.min(this.dirty.y, r.y);
      const x1 = Math.max(this.dirty.x + this.dirty.w, r.x + r.w);
      const y1 = Math.max(this.dirty.y + this.dirty.h, r.y + r.h);
      this.dirty = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    this.segment = this.segment
      ? unionRect(this.segment, r)
      : r;
  }

  /** Dirty rect accumulated since the last call, then reset. */
  takeSegment() {
    const s = this.segment;
    this.segment = null;
    return s;
  }
}

function unionRect(a, b) {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Small preview of the current tip for the toolbox. */
function renderTipPreview(canvas, opts, maxSize = 42) {
  const g = ctx2d(canvas);
  g.clearRect(0, 0, canvas.width, canvas.height);
  const size = Math.min(maxSize, Math.max(2, opts.size || 10));
  const tip = getTip({
    size,
    hardness: opts.hardness,
    shape: opts.shape,
    angle: opts.angle,
    roundness: opts.roundness,
    color: '#e8f4f8',
  });
  g.drawImage(tip, (canvas.width - tip.width) / 2, (canvas.height - tip.height) / 2);
}

/* ==================================================================== STROKE */

/**
 * Stroke sessions.
 *
 * Paint goes into a full-size scratch canvas rather than straight onto the
 * layer. That buys three things at once:
 *
 *   - overlapping dabs inside one stroke don't darken each other (stroke
 *     opacity is applied once, at commit — the Photoshop opacity/flow split);
 *   - erasing and blend-mode painting preview correctly, because the
 *     compositor is handed the scratch as a live overlay;
 *   - feathered selections and "lock transparency" clip the *result*, which is
 *     the only way to get soft edges right.
 */

class Stroke {
  /**
   * @param {Doc} doc
   * @param {object} opts { mode, opacity, label, icon }
   */
  constructor(doc, opts = {}) {
    this.doc = doc;
    this.mode = opts.mode || 'source-over';
    this.opacity = opts.opacity ?? 1;
    this.label = opts.label || 'Trazo';
    this.icon = opts.icon || 'i-brush';
    this.layer = null;
    this.targetKey = 'canvas';
    this.scratch = null;
    this.ctx = null;
    this.dirty = null;
    this.pending = null;
    this.open = false;
  }

  begin() {
    const check = this.doc.canEditActive();
    if (!check.ok) return { ok: false, reason: check.reason };

    const layer = check.layer;
    this.layer = layer;
    this.targetKey = layer.editingMask && layer.mask ? 'mask' : 'canvas';
    const target = targetCanvas(layer);
    if (!target) return { ok: false, reason: 'Esta capa no admite pintura.' };

    this.scratch = createCanvas(this.doc.width, this.doc.height);
    this.ctx = ctx2d(this.scratch);
    this.dirty = null;
    this.pending = null;
    this.open = true;

    this.doc.overlay = {
      layerId: layer.id,
      canvas: this.scratch,
      mode: this.mode,
      alpha: this.opacity,
      targetKey: this.targetKey,
    };
    this.doc.history.beginStroke(layer, this.targetKey);
    return { ok: true, layer, ctx: this.ctx };
  }

  /**
   * Apply selection and lock-alpha clipping to the region just painted.
   * Called once per pointer move so the live preview matches the commit.
   */
  clipRegion(r) {
    if (!r || !this.open) return;
    const region = rectAlign(r, this.doc.width, this.doc.height, 2);
    if (!region) return;

    const sel = this.doc.selection;
    const needsSel = sel.active;
    const needsLock = this.layer.lockAlpha && this.targetKey === 'canvas';
    if (!needsSel && !needsLock) {
      this.dirty = rectUnion(this.dirty, region);
      return;
    }

    const g = this.ctx;
    g.save();
    g.beginPath();
    g.rect(region.x, region.y, region.w, region.h);
    g.clip();
    g.globalCompositeOperation = 'destination-in';
    if (needsSel) g.drawImage(sel.canvas, 0, 0);
    if (needsLock) g.drawImage(this.layer.canvas, 0, 0);
    g.restore();
    g.globalCompositeOperation = 'source-over';
    this.dirty = rectUnion(this.dirty, region);
  }

  /** Track a painted region without clipping it yet. */
  markPending(r) {
    if (!r) return;
    this.pending = rectUnion(this.pending, r);
  }

  flushPending() {
    if (this.pending) {
      this.clipRegion(this.pending);
      this.pending = null;
    }
  }

  /** Merge the scratch into the layer and push one history entry. */
  commit() {
    if (!this.open) return null;
    this.flushPending();
    this.open = false;
    this.doc.overlay = null;

    const region = rectAlign(this.dirty, this.doc.width, this.doc.height, 2);
    if (!region) {
      this.doc.history.cancelStroke();
      this.doc.invalidate();
      return null;
    }

    const target = this.layer[this.targetKey];
    const g = ctx2d(target);
    g.save();
    g.globalAlpha = this.opacity;
    // "Lock alpha" is source-atop: paint only where the layer already has ink.
    g.globalCompositeOperation =
      this.layer.lockAlpha && this.mode === 'source-over' && this.targetKey === 'canvas'
        ? 'source-atop'
        : this.mode;
    g.drawImage(this.scratch, region.x, region.y, region.w, region.h, region.x, region.y, region.w, region.h);
    g.restore();

    this.layer.thumbDirty = true;
    const entry = this.doc.history.endStroke(region, this.label, this.icon);
    this.doc.invalidate(region);
    this.doc.touch();
    this.scratch = null;
    this.ctx = null;
    return entry;
  }

  cancel() {
    if (!this.open) return;
    this.open = false;
    this.doc.overlay = null;
    this.doc.history.cancelStroke();
    this.doc.invalidate(this.dirty || null);
    this.scratch = null;
    this.ctx = null;
  }
}

/**
 * Direct-edit session for tools that read and write the layer pixels in place
 * (smudge, clone, blur, dodge/burn). No scratch: they need the live surface.
 */
class DirectEdit {
  constructor(doc, opts = {}) {
    this.doc = doc;
    this.label = opts.label || 'Editar';
    this.icon = opts.icon || 'i-brush';
    this.layer = null;
    this.targetKey = 'canvas';
    this.dirty = null;
    this.open = false;
    this.selectionBackup = null;
  }

  begin() {
    const check = this.doc.canEditActive();
    if (!check.ok) return { ok: false, reason: check.reason };
    this.layer = check.layer;
    this.targetKey = this.layer.editingMask && this.layer.mask ? 'mask' : 'canvas';
    const target = this.layer[this.targetKey];
    if (!target) return { ok: false, reason: 'Esta capa no admite pintura.' };
    this.doc.history.beginStroke(this.layer, this.targetKey);
    this.dirty = null;
    this.open = true;
    return { ok: true, layer: this.layer, canvas: target, ctx: ctx2d(target) };
  }

  mark(r) {
    this.dirty = rectUnion(this.dirty, r);
  }

  /** Selection coverage for in-place tools: 1 outside a selection. */
  coverage(x, y) {
    return this.doc.selection.active ? this.doc.selection.coverageAt(x, y) : 1;
  }

  commit() {
    if (!this.open) return null;
    this.open = false;
    const region = rectAlign(this.dirty, this.doc.width, this.doc.height, 2);
    if (!region) {
      this.doc.history.cancelStroke();
      return null;
    }
    this.layer.thumbDirty = true;
    const entry = this.doc.history.endStroke(region, this.label, this.icon);
    this.doc.invalidate(region);
    this.doc.touch();
    return entry;
  }

  cancel() {
    if (!this.open) return;
    this.open = false;
    this.doc.history.cancelStroke();
  }
}

/* ===================================================================== PAINT */

/**
 * Painting tools: brush, pencil, airbrush, eraser.
 *
 * All four share one code path (Stroke + DabStamper) and differ only in their
 * option defaults and composite mode, which is exactly how they differ in a
 * real editor too.
 */

/* ----------------------------------------------------------- options UI -- */

function brushOptionsUI(toolId, { showFlow = true, showShape = true, showDynamics = true } = {}) {
  const o = app.opts(toolId);
  const nodes = [];

  nodes.push(slider({
    label: 'Tamaño', min: 1, max: 800, step: 1, value: o.size, unit: 'px',
    onInput: (v) => { app.setOpt('size', v, toolId); app.bus.emit('brush'); },
  }));

  nodes.push(slider({
    label: 'Dureza', min: 0, max: 100, step: 1, value: Math.round((o.hardness ?? 1) * 100), unit: '%',
    onInput: (v) => { app.setOpt('hardness', v / 100, toolId); app.bus.emit('brush'); },
  }));

  nodes.push(slider({
    label: 'Opacidad', min: 0, max: 100, step: 1, value: Math.round((o.opacity ?? 1) * 100), unit: '%',
    onInput: (v) => app.setOpt('opacity', v / 100, toolId),
  }));

  if (showFlow) {
    nodes.push(slider({
      label: 'Flujo', min: 1, max: 100, step: 1, value: Math.round((o.flow ?? 1) * 100), unit: '%',
      onInput: (v) => app.setOpt('flow', v / 100, toolId),
    }));
  }

  nodes.push(sep());

  if (showShape) {
    nodes.push(el('div.field', {}, [
      el('span.lbl', { text: 'Punta' }),
      select({
        options: BRUSH_SHAPES.map((s) => ({ value: s.id, label: s.name })),
        value: o.shape || 'round',
        onChange: (v) => { app.setOpt('shape', v, toolId); app.bus.emit('brush'); },
      }),
    ]));
  }

  nodes.push(slider({
    label: 'Espaciado', min: 1, max: 200, step: 1, value: Math.round((o.spacing ?? 0.12) * 100), unit: '%', width: 70,
    onInput: (v) => app.setOpt('spacing', v / 100, toolId),
  }));

  nodes.push(slider({
    label: 'Suavizado', min: 0, max: 95, step: 5, value: Math.round((o.smoothing ?? 0) * 100), unit: '%', width: 66,
    onInput: (v) => app.setOpt('smoothing', v / 100, toolId),
  }));

  if (showDynamics) {
    nodes.push(sep());
    nodes.push(checkbox({
      label: 'Presión → tamaño', checked: !!o.pressureSize,
      onChange: (v) => app.setOpt('pressureSize', v, toolId),
    }));
    nodes.push(checkbox({
      label: 'Presión → flujo', checked: !!o.pressureFlow,
      onChange: (v) => app.setOpt('pressureFlow', v, toolId),
    }));
    nodes.push(slider({
      label: 'Dispersión', min: 0, max: 200, step: 5, value: Math.round((o.scatter ?? 0) * 100), unit: '%', width: 66,
      onInput: (v) => app.setOpt('scatter', v / 100, toolId),
    }));
  }

  return nodes;
}

/* --------------------------------------------------------- base painter -- */

function makePainter(config) {
  return {
    id: config.id,
    name: config.name,
    icon: config.icon,
    shortcut: config.shortcut,
    group: 'paint',
    cursor: 'none',
    usesBrushCursor: true,
    defaults: config.defaults,

    options() {
      return config.options ? config.options() : brushOptionsUI(config.id);
    },

    onDown(ev, doc) {
      const o = app.opts(config.id);
      const stroke = new Stroke(doc, {
        mode: config.mode || 'source-over',
        opacity: clamp01(o.opacity ?? 1),
        label: config.name,
        icon: config.icon,
      });
      const started = stroke.begin();
      if (!started.ok) {
        err(started.reason);
        return;
      }
      this.stroke = stroke;
      // Erasing paints alpha, so the dab colour is irrelevant — but a solid
      // colour keeps the tip cache from exploding across foreground changes.
      const color = config.mode === 'destination-out' ? '#000000' : toCss(app.fg);
      this.stamper = new DabStamper(started.ctx, {
        size: o.size,
        hardness: o.hardness,
        shape: o.shape,
        spacing: o.spacing,
        flow: config.constantFlow ? 1 : clamp01(o.flow ?? 1),
        angle: o.angle,
        roundness: o.roundness,
        scatter: o.scatter,
        sizeJitter: o.sizeJitter,
        pressureSize: o.pressureSize,
        pressureFlow: o.pressureFlow,
        followPath: o.followPath,
        color,
      });
      this.smoothing = clamp01(o.smoothing ?? 0);
      this.smoothed = { x: ev.x, y: ev.y };
      this.downPoint = { x: ev.x, y: ev.y };
      this.lastEv = ev;

      if (ev.shift && this.lastPoint) {
        // Shift-click continues the previous stroke as a straight line.
        this.stamper.last = { ...this.lastPoint, p: ev.pressure };
        this.stamper.to(ev.x, ev.y, ev.pressure);
      } else {
        this.stamper.to(ev.x, ev.y, ev.pressure);
      }
      stroke.markPending(this.stamper.takeSegment());
      stroke.flushPending();
      doc.invalidate(stroke.dirty);

      if (config.airbrush) this._startAirbrush(doc, ev);
    },

    onMove(ev, doc) {
      if (!this.stroke || !this.stroke.open) return;
      let { x, y } = ev;
      if (this.smoothing > 0) {
        const k = 1 - this.smoothing * 0.92;
        this.smoothed.x += (x - this.smoothed.x) * k;
        this.smoothed.y += (y - this.smoothed.y) * k;
        x = this.smoothed.x;
        y = this.smoothed.y;
      }
      if (ev.shift && this.downPoint) {
        // Constrain to horizontal/vertical/45° while shift is held.
        const dx = x - this.downPoint.x;
        const dy = y - this.downPoint.y;
        if (Math.abs(dx) > Math.abs(dy) * 2) y = this.downPoint.y;
        else if (Math.abs(dy) > Math.abs(dx) * 2) x = this.downPoint.x;
      }
      this.lastEv = ev;
      this.airPoint = { x, y, p: ev.pressure };
      this.stamper.to(x, y, ev.pressure);
      const seg = this.stamper.takeSegment();
      if (seg) {
        this.stroke.clipRegion(seg);
        doc.invalidate(seg);
      }
    },

    onUp(ev, doc) {
      this._stopAirbrush();
      if (!this.stroke) return;
      this.lastPoint = this.stamper && this.stamper.last ? { x: this.stamper.last.x, y: this.stamper.last.y } : null;
      this.stroke.commit();
      this.stroke = null;
      this.stamper = null;
      this.downPoint = null;
    },

    onActivate() {
      this.lastPoint = null;
    },

    _startAirbrush(doc) {
      this._stopAirbrush();
      const o = app.opts(config.id);
      const rate = Math.max(16, 220 - (o.rate ?? 50) * 2);
      this._timer = setInterval(() => {
        if (!this.stroke || !this.stroke.open || !this.airPoint) return;
        // Re-stamp in place so holding still keeps building density.
        this.stamper.stamp(this.airPoint.x, this.airPoint.y, this.airPoint.p);
        const seg = this.stamper.takeSegment();
        if (seg) {
          this.stroke.clipRegion(seg);
          doc.invalidate(seg);
        }
      }, rate);
    },

    _stopAirbrush() {
      if (this._timer) {
        clearInterval(this._timer);
        this._timer = null;
      }
      this.airPoint = null;
    },

    onDeactivate() {
      this._stopAirbrush();
      if (this.stroke) this.stroke.cancel();
      this.stroke = null;
    },
  };
}

/* ------------------------------------------------------------- exports -- */

const brushTool = makePainter({
  id: 'brush',
  name: 'Pincel',
  icon: 'i-brush',
  shortcut: 'B',
  defaults: {
    size: 24, hardness: 0.7, opacity: 1, flow: 1, spacing: 0.1,
    shape: 'round', angle: 0, roundness: 1, scatter: 0, sizeJitter: 0,
    smoothing: 0.25, pressureSize: true, pressureFlow: false, followPath: false,
  },
});

const pencilTool = makePainter({
  id: 'pencil',
  name: 'Lápiz',
  icon: 'i-pencil',
  shortcut: 'N',
  defaults: {
    size: 3, hardness: 1, opacity: 1, flow: 1, spacing: 0.06,
    shape: 'round', angle: 0, roundness: 1, scatter: 0, sizeJitter: 0,
    smoothing: 0, pressureSize: false, pressureFlow: false,
  },
  options: () => brushOptionsUI('pencil', { showFlow: false, showDynamics: false }),
});

const airbrushTool = makePainter({
  id: 'airbrush',
  name: 'Aerógrafo',
  icon: 'i-airbrush',
  shortcut: 'A',
  airbrush: true,
  defaults: {
    size: 60, hardness: 0.05, opacity: 1, flow: 0.12, spacing: 0.05,
    shape: 'round', angle: 0, roundness: 1, scatter: 0.1, sizeJitter: 0,
    smoothing: 0.3, pressureSize: false, pressureFlow: true, rate: 60,
  },
  options: () => [
    ...brushOptionsUI('airbrush'),
    sep(),
    slider({
      label: 'Ritmo', min: 1, max: 100, step: 1, value: app.opts('airbrush').rate ?? 60, width: 70,
      onInput: (v) => app.setOpt('rate', v, 'airbrush'),
    }),
  ],
});

const eraserTool = makePainter({
  id: 'eraser',
  name: 'Goma',
  icon: 'i-eraser',
  shortcut: 'E',
  mode: 'destination-out',
  defaults: {
    size: 40, hardness: 0.85, opacity: 1, flow: 1, spacing: 0.08,
    shape: 'round', angle: 0, roundness: 1, scatter: 0, sizeJitter: 0,
    smoothing: 0.2, pressureSize: true, pressureFlow: false,
  },
  options: () => brushOptionsUI('eraser', { showFlow: true, showDynamics: true }),
});

const PAINT_TOOLS = [brushTool, pencilTool, airbrushTool, eraserTool];

/* =================================================================== RETOUCH */

/**
 * Retouch tools that read the layer and write it back in place:
 * clone stamp, healing, smudge, blur/sharpen, dodge/burn.
 *
 * They all follow the same shape — grab a square patch under the dab, run a
 * per-tool transform on it, mask it with a soft radial falloff, and composite
 * it back at the dab's strength. That one pattern is why the whole file is
 * short despite covering five tools.
 */

/* ------------------------------------------------------------- helpers -- */

let patchCanvas = null;
let maskCanvas = null;

function patch(size) {
  if (!patchCanvas || patchCanvas.width < size) {
    patchCanvas = createCanvas(Math.max(size, 64), Math.max(size, 64));
  }
  const g = ctx2d(patchCanvas);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  g.clearRect(0, 0, patchCanvas.width, patchCanvas.height);
  return { canvas: patchCanvas, ctx: g };
}

/** Soft circular alpha mask, cached by size+hardness. */
function softMask(size, hardness) {
  const key = `${size}|${hardness.toFixed(2)}`;
  if (maskCanvas && maskCanvas.__key === key) return maskCanvas;
  const c = createCanvas(size, size);
  const g = ctx2d(c);
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  const solid = clamp01(hardness);
  grad.addColorStop(0, 'rgba(0,0,0,1)');
  grad.addColorStop(solid, 'rgba(0,0,0,1)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  c.__key = key;
  maskCanvas = c;
  return c;
}

/**
 * Composite `src` (already the size of the dab) onto the layer at (x,y) with a
 * soft edge and the given strength.
 */
function stampPatch(targetCtx, src, size, x, y, hardness, alpha) {
  const g = ctx2d(src);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(softMask(size, hardness), 0, 0, size, size);
  g.globalCompositeOperation = 'source-over';

  targetCtx.save();
  targetCtx.globalAlpha = clamp01(alpha);
  targetCtx.drawImage(src, 0, 0, size, size, Math.round(x - size / 2), Math.round(y - size / 2), size, size);
  targetCtx.restore();
}

function dabRect(x, y, size) {
  return { x: Math.round(x - size / 2) - 1, y: Math.round(y - size / 2) - 1, w: size + 2, h: size + 2 };
}

function commonOptions(toolId, extra = []) {
  const o = app.opts(toolId);
  return [
    slider({
      label: 'Tamaño', min: 1, max: 600, step: 1, value: o.size, unit: 'px',
      onInput: (v) => { app.setOpt('size', v, toolId); app.bus.emit('brush'); },
    }),
    slider({
      label: 'Dureza', min: 0, max: 100, step: 1, value: Math.round((o.hardness ?? 0.5) * 100), unit: '%',
      onInput: (v) => { app.setOpt('hardness', v / 100, toolId); app.bus.emit('brush'); },
    }),
    slider({
      label: 'Fuerza', min: 1, max: 100, step: 1, value: Math.round((o.strength ?? 0.5) * 100), unit: '%',
      onInput: (v) => app.setOpt('strength', v / 100, toolId),
    }),
    ...extra,
  ];
}

/**
 * Shared plumbing: a DirectEdit session that walks the pointer path at a fixed
 * spacing and calls `applyDab` for each step.
 */
function makeRetouchTool(config) {
  return {
    id: config.id,
    name: config.name,
    icon: config.icon,
    shortcut: config.shortcut,
    group: 'retouch',
    cursor: 'none',
    usesBrushCursor: true,
    defaults: config.defaults,
    options: () => (config.options ? config.options() : commonOptions(config.id)),

    onDown(ev, doc) {
      const o = app.opts(config.id);
      if (config.onBeforeStroke) {
        const veto = config.onBeforeStroke.call(this, ev, doc, o);
        if (veto === false) return;
      }
      const session = new DirectEdit(doc, { label: config.name, icon: config.icon });
      const started = session.begin();
      if (!started.ok) {
        err(started.reason);
        return;
      }
      this.session = session;
      this.target = started.canvas;
      this.ctx = started.ctx;
      this.o = o;
      this.snapshot = config.needsSnapshot ? cloneCanvas(started.canvas) : null;
      this.prev = { x: ev.x, y: ev.y };
      this.carry = 0;
      if (config.onStrokeStart) config.onStrokeStart.call(this, ev, doc, o);
      this._dab(ev.x, ev.y, ev, doc);
    },

    onMove(ev, doc) {
      if (!this.session || !this.session.open) return;
      const size = Math.max(1, this.o.size);
      const spacing = Math.max(1, size * (this.o.spacing ?? 0.2));
      let { x, y } = ev;
      const dx = x - this.prev.x;
      const dy = y - this.prev.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.01) return;

      let travelled = -this.carry;
      while (travelled + spacing <= dist) {
        travelled += spacing;
        const t = travelled / dist;
        this._dab(this.prev.x + dx * t, this.prev.y + dy * t, ev, doc);
      }
      this.carry = dist - travelled;
      this.prevBefore = { ...this.prev };
      this.prev = { x, y };
    },

    onUp(ev, doc) {
      if (!this.session) return;
      this.session.commit();
      this.session = null;
      this.snapshot = null;
    },

    onDeactivate() {
      if (this.session) this.session.cancel();
      this.session = null;
    },

    _dab(x, y, ev, doc) {
      const size = Math.max(2, Math.round(this.o.size));
      if (x < -size || y < -size || x > doc.width + size || y > doc.height + size) return;
      const strength = clamp01(this.o.strength ?? 0.5) * (this.o.pressureStrength ? ev.pressure : 1);
      if (strength <= 0) return;
      const cover = doc.selection.active ? doc.selection.coverageAt(x, y) : 1;
      if (cover <= 0.01) return;

      config.applyDab.call(this, {
        x, y, size, strength: strength * cover, doc, ev,
        ctx: this.ctx, target: this.target, snapshot: this.snapshot,
        hardness: clamp01(this.o.hardness ?? 0.5),
      });
      this.session.mark(dabRect(x, y, size));
      doc.invalidate(dabRect(x, y, size));
    },

    drawOverlay: config.drawOverlay,
  };
}

/* -------------------------------------------------------------- smudge -- */

const smudgeTool = makeRetouchTool({
  id: 'smudge',
  name: 'Emborronar',
  icon: 'i-smudge',
  shortcut: 'K',
  defaults: { size: 40, hardness: 0.5, strength: 0.5, spacing: 0.08, pressureStrength: true },
  onStrokeStart(ev) {
    this.smudgeFrom = { x: ev.x, y: ev.y };
  },
  applyDab({ x, y, size, strength, ctx, target, hardness }) {
    const from = this.smudgeFrom || { x, y };
    const p = patch(size);
    // Pick up the pixels the brush was last over and drop them here.
    p.ctx.drawImage(
      target,
      Math.round(from.x - size / 2), Math.round(from.y - size / 2), size, size,
      0, 0, size, size,
    );
    stampPatch(ctx, p.canvas, size, x, y, hardness, strength);
    this.smudgeFrom = { x, y };
  },
});

/* --------------------------------------------------------- clone stamp -- */

const cloneTool = makeRetouchTool({
  id: 'clone',
  name: 'Clonar',
  icon: 'i-clone',
  shortcut: 'S',
  needsSnapshot: true,
  defaults: { size: 60, hardness: 0.6, strength: 1, spacing: 0.1, aligned: true, sampleAll: false },
  options: () => {
    const o = app.opts('clone');
    return commonOptions('clone', [
      sep(),
      checkbox({ label: 'Alineado', checked: !!o.aligned, onChange: (v) => app.setOpt('aligned', v, 'clone') }),
      el('span.lbl', { text: 'Alt+clic define el origen', style: { opacity: '.75' } }),
    ]);
  },
  onBeforeStroke(ev, doc, o) {
    if (ev.alt) {
      this.source = { x: ev.x, y: ev.y };
      this.offset = null;
      app.status(`Origen de clonado: ${Math.round(ev.x)}, ${Math.round(ev.y)}`);
      return false;
    }
    if (!this.source) {
      err('Alt+clic primero para definir el origen de clonado.');
      return false;
    }
    return true;
  },
  onStrokeStart(ev, doc, o) {
    if (!o.aligned || !this.offset) {
      this.offset = { dx: this.source.x - ev.x, dy: this.source.y - ev.y };
    }
  },
  applyDab({ x, y, size, strength, ctx, snapshot, hardness }) {
    const sx = x + this.offset.dx;
    const sy = y + this.offset.dy;
    const p = patch(size);
    p.ctx.drawImage(
      snapshot,
      Math.round(sx - size / 2), Math.round(sy - size / 2), size, size,
      0, 0, size, size,
    );
    stampPatch(ctx, p.canvas, size, x, y, hardness, strength);
    this.lastSource = { x: sx, y: sy };
  },
  drawOverlay(g, { app: a }) {
    const tool = a.tools.get('clone');
    if (!tool || !tool.source) return;
    const z = a.doc ? a.doc.view.zoom : 1;
    g.strokeStyle = 'rgba(143,216,232,.9)';
    g.lineWidth = 1 / z;
    g.beginPath();
    g.arc(tool.source.x, tool.source.y, 6 / z, 0, Math.PI * 2);
    g.moveTo(tool.source.x - 9 / z, tool.source.y);
    g.lineTo(tool.source.x + 9 / z, tool.source.y);
    g.moveTo(tool.source.x, tool.source.y - 9 / z);
    g.lineTo(tool.source.x, tool.source.y + 9 / z);
    g.stroke();
  },
});

/* ------------------------------------------------------------- healing -- */

const healTool = makeRetouchTool({
  id: 'heal',
  name: 'Sanear',
  icon: 'i-heal',
  shortcut: 'J',
  needsSnapshot: true,
  defaults: { size: 50, hardness: 0.4, strength: 1, spacing: 0.08, aligned: true },
  options: () => commonOptions('heal', [
    sep(),
    el('span.lbl', { text: 'Alt+clic define el origen; el tono se adapta al destino', style: { opacity: '.75' } }),
  ]),
  onBeforeStroke(ev) {
    if (ev.alt) {
      this.source = { x: ev.x, y: ev.y };
      this.offset = null;
      app.status(`Origen de saneado: ${Math.round(ev.x)}, ${Math.round(ev.y)}`);
      return false;
    }
    if (!this.source) {
      err('Alt+clic primero para definir el origen de saneado.');
      return false;
    }
    return true;
  },
  onStrokeStart(ev, doc, o) {
    if (!o.aligned || !this.offset) {
      this.offset = { dx: this.source.x - ev.x, dy: this.source.y - ev.y };
    }
  },
  applyDab({ x, y, size, strength, ctx, target, snapshot, hardness }) {
    const sx = Math.round(x + this.offset.dx - size / 2);
    const sy = Math.round(y + this.offset.dy - size / 2);
    const dx = Math.round(x - size / 2);
    const dy = Math.round(y - size / 2);

    const srcCtx = ctx2d(snapshot);
    const src = srcCtx.getImageData(clamp(sx, 0, snapshot.width - 1), clamp(sy, 0, snapshot.height - 1), size, size);
    const dst = ctx.getImageData(clamp(dx, 0, target.width - 1), clamp(dy, 0, target.height - 1), size, size);

    // Match the source patch's average to the destination's: that is what makes
    // healing blend into surrounding skin/texture instead of pasting a disc.
    let sr = 0; let sg = 0; let sb = 0; let dr = 0; let dg = 0; let db = 0; let n = 0;
    for (let i = 0; i < src.data.length; i += 4) {
      sr += src.data[i]; sg += src.data[i + 1]; sb += src.data[i + 2];
      dr += dst.data[i]; dg += dst.data[i + 1]; db += dst.data[i + 2];
      n += 1;
    }
    const or = dr / n - sr / n;
    const og = dg / n - sg / n;
    const ob = db / n - sb / n;

    const out = new ImageData(size, size);
    for (let i = 0; i < src.data.length; i += 4) {
      out.data[i] = clamp(src.data[i] + or, 0, 255);
      out.data[i + 1] = clamp(src.data[i + 1] + og, 0, 255);
      out.data[i + 2] = clamp(src.data[i + 2] + ob, 0, 255);
      out.data[i + 3] = src.data[i + 3];
    }
    const p = patch(size);
    p.ctx.putImageData(out, 0, 0);
    stampPatch(ctx, p.canvas, size, x, y, hardness, strength);
  },
});

/* -------------------------------------------------------- blur/sharpen -- */

const blurTool = makeRetouchTool({
  id: 'blurtool',
  name: 'Desenfocar / Enfocar',
  icon: 'i-blur',
  shortcut: 'R',
  defaults: { size: 50, hardness: 0.5, strength: 0.5, spacing: 0.12, mode: 'blur', radius: 3 },
  options: () => {
    const o = app.opts('blurtool');
    return commonOptions('blurtool', [
      sep(),
      el('div.field', {}, [
        el('span.lbl', { text: 'Modo' }),
        select({
          options: [{ value: 'blur', label: 'Desenfocar' }, { value: 'sharpen', label: 'Enfocar' }],
          value: o.mode,
          onChange: (v) => app.setOpt('mode', v, 'blurtool'),
        }),
      ]),
      slider({
        label: 'Radio', min: 1, max: 20, step: 1, value: o.radius ?? 3, unit: 'px', width: 66,
        onInput: (v) => app.setOpt('radius', v, 'blurtool'),
      }),
    ]);
  },
  applyDab({ x, y, size, strength, ctx, target, hardness }) {
    const sx = Math.round(x - size / 2);
    const sy = Math.round(y - size / 2);
    const p = patch(size);
    const radius = this.o.radius ?? 3;

    if (this.o.mode === 'sharpen') {
      const blurred = createCanvas(size, size);
      const bg = ctx2d(blurred);
      bg.filter = `blur(${radius}px)`;
      bg.drawImage(target, sx, sy, size, size, 0, 0, size, size);
      bg.filter = 'none';

      p.ctx.drawImage(target, sx, sy, size, size, 0, 0, size, size);
      const orig = p.ctx.getImageData(0, 0, size, size);
      const soft = bg.getImageData(0, 0, size, size);
      // Unsharp mask: original + (original - blurred) * amount.
      for (let i = 0; i < orig.data.length; i += 4) {
        for (let k = 0; k < 3; k++) {
          const v = orig.data[i + k] + (orig.data[i + k] - soft.data[i + k]) * 1.6;
          orig.data[i + k] = clamp(v, 0, 255);
        }
      }
      p.ctx.putImageData(orig, 0, 0);
    } else {
      p.ctx.filter = `blur(${radius}px)`;
      // Sample a margin around the dab so the blur has real neighbours.
      const m = radius * 2;
      p.ctx.drawImage(target, sx - m, sy - m, size + m * 2, size + m * 2, -m, -m, size + m * 2, size + m * 2);
      p.ctx.filter = 'none';
    }
    stampPatch(ctx, p.canvas, size, x, y, hardness, strength);
  },
});

/* --------------------------------------------------------- dodge/burn --- */

const dodgeTool = makeRetouchTool({
  id: 'dodge',
  name: 'Blanquear / Ennegrecer',
  icon: 'i-dodge',
  shortcut: 'O',
  defaults: { size: 60, hardness: 0.4, strength: 0.25, spacing: 0.1, mode: 'dodge', range: 'mid' },
  options: () => {
    const o = app.opts('dodge');
    return commonOptions('dodge', [
      sep(),
      el('div.field', {}, [
        el('span.lbl', { text: 'Modo' }),
        select({
          options: [{ value: 'dodge', label: 'Blanquear' }, { value: 'burn', label: 'Ennegrecer' }],
          value: o.mode,
          onChange: (v) => app.setOpt('mode', v, 'dodge'),
        }),
      ]),
      el('div.field', {}, [
        el('span.lbl', { text: 'Rango' }),
        select({
          options: [
            { value: 'shadow', label: 'Sombras' },
            { value: 'mid', label: 'Medios tonos' },
            { value: 'high', label: 'Luces' },
          ],
          value: o.range,
          onChange: (v) => app.setOpt('range', v, 'dodge'),
        }),
      ]),
    ]);
  },
  applyDab({ x, y, size, strength, ctx, target, hardness }) {
    const sx = clamp(Math.round(x - size / 2), -size, target.width);
    const sy = clamp(Math.round(y - size / 2), -size, target.height);
    const p = patch(size);
    p.ctx.drawImage(target, sx, sy, size, size, 0, 0, size, size);
    const img = p.ctx.getImageData(0, 0, size, size);
    const d = img.data;
    const burn = this.o.mode === 'burn';
    const range = this.o.range || 'mid';
    const amount = strength * 0.6;

    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      const l = luma(d[i], d[i + 1], d[i + 2]) / 255;
      // Weight the effect by tonal range, the way Photoshop's dodge/burn does.
      let w = 1;
      if (range === 'shadow') w = Math.max(0, 1 - l * 1.6);
      else if (range === 'high') w = Math.max(0, (l - 0.35) * 1.6);
      else w = 1 - Math.abs(l - 0.5) * 1.7;
      w = clamp01(w) * amount;
      if (w <= 0) continue;
      for (let k = 0; k < 3; k++) {
        const v = d[i + k] / 255;
        const out = burn ? v * (1 - w) : v + (1 - v) * w;
        d[i + k] = clamp(out * 255, 0, 255);
      }
    }
    p.ctx.putImageData(img, 0, 0);
    stampPatch(ctx, p.canvas, size, x, y, hardness, strength > 0 ? 1 : 0);
  },
});

const RETOUCH_TOOLS = [cloneTool, healTool, smudgeTool, blurTool, dodgeTool];

/* ==================================================================== SELECT */

/**
 * Selection tools: rectangle, ellipse, free lasso, polygonal lasso, magic wand
 * and select-by-colour.
 *
 * Modifier keys follow the convention every editor shares, so muscle memory
 * carries over: Shift adds, Alt subtracts, Shift+Alt intersects. Whatever the
 * options bar says is the default when no modifier is held.
 */

function modeFromEvent(ev, fallback) {
  if (ev.shift && ev.alt) return SELECT_MODE.INTERSECT;
  if (ev.shift) return SELECT_MODE.ADD;
  if (ev.alt) return SELECT_MODE.SUBTRACT;
  return fallback || SELECT_MODE.REPLACE;
}

function modeOptions(toolId) {
  const o = app.opts(toolId);
  return [
    segmented({
      items: [
        { value: SELECT_MODE.REPLACE, icon: 'i-marquee', title: 'Reemplazar selección' },
        { value: SELECT_MODE.ADD, icon: 'i-plus', title: 'Añadir (Shift)' },
        { value: SELECT_MODE.SUBTRACT, icon: 'i-minus', title: 'Restar (Alt)' },
        { value: SELECT_MODE.INTERSECT, icon: 'i-tile', title: 'Intersecar (Shift+Alt)' },
      ],
      value: o.mode || SELECT_MODE.REPLACE,
      onChange: (v) => app.setOpt('mode', v, toolId),
    }),
    sep(),
    slider({
      label: 'Difuminar', min: 0, max: 100, step: 1, value: o.feather ?? 0, unit: 'px', width: 76,
      onInput: (v) => app.setOpt('feather', v, toolId),
    }),
    checkbox({
      label: 'Suavizar bordes', checked: o.antialias !== false,
      onChange: (v) => app.setOpt('antialias', v, toolId),
    }),
  ];
}

function pushSelectionHistory(doc, before, label) {
  doc.history.pushSelection(label, before);
  doc.emit('selection');
  doc.invalidate();
}

/* ------------------------------------------------------ marquee tools --- */

function makeMarquee(config) {
  return {
    id: config.id,
    name: config.name,
    icon: config.icon,
    shortcut: config.shortcut,
    group: 'select',
    cursor: 'crosshair',
    defaults: { mode: SELECT_MODE.REPLACE, feather: 0, antialias: true, fixedRatio: 0, fromCenter: false },
    options() {
      const o = app.opts(config.id);
      return [
        ...modeOptions(config.id),
        sep(),
        checkbox({
          label: 'Desde el centro', checked: !!o.fromCenter,
          onChange: (v) => app.setOpt('fromCenter', v, config.id),
        }),
        el('div.field', {}, [
          el('span.lbl', { text: 'Proporción' }),
          selectCtl({
            options: [
              { value: '0', label: 'Libre' },
              { value: '1', label: '1:1' },
              { value: '1.3333', label: '4:3' },
              { value: '1.7778', label: '16:9' },
              { value: '0.5625', label: '9:16' },
            ],
            value: String(o.fixedRatio || 0),
            onChange: (v) => app.setOpt('fixedRatio', parseFloat(v), config.id),
          }),
        ]),
      ];
    },

    onDown(ev, doc) {
      this.before = doc.history.captureSelection();
      this.mode = modeFromEvent(ev, app.opts(config.id).mode);
      this.start = { x: ev.x, y: ev.y };
      this.current = { x: ev.x, y: ev.y };
      this.dragging = true;
    },

    onMove(ev, doc) {
      if (!this.dragging) return;
      const o = app.opts(config.id);
      let x = ev.x;
      let y = ev.y;
      const ratio = o.fixedRatio || (ev.shift && !this.mode ? 1 : 0);
      if (ratio) {
        const w = x - this.start.x;
        const h = Math.sign(y - this.start.y || 1) * Math.abs(w) / ratio;
        y = this.start.y + h;
      }
      this.current = { x, y };
      doc.invalidate();
    },

    onUp(ev, doc) {
      if (!this.dragging) return;
      this.dragging = false;
      const o = app.opts(config.id);
      const r = this._rect(o);
      if (r.w < 0.5 || r.h < 0.5) {
        // A click with no drag clears the selection, like every editor does.
        if (this.mode === SELECT_MODE.REPLACE && doc.selection.active) {
          doc.selection.clear();
          pushSelectionHistory(doc, this.before, 'Deseleccionar');
        }
        this.start = null;
        doc.invalidate();
        return;
      }
      doc.selection.applyShape((g) => config.draw(g, r, o), this.mode, o.feather || 0);
      pushSelectionHistory(doc, this.before, `Selección ${config.name.toLowerCase()}`);
      this.start = null;
      app.status(`Selección ${Math.round(r.w)} × ${Math.round(r.h)} px`);
    },

    _rect(o) {
      if (!this.start) return { x: 0, y: 0, w: 0, h: 0 };
      if (o.fromCenter) {
        const dx = Math.abs(this.current.x - this.start.x);
        const dy = Math.abs(this.current.y - this.start.y);
        return { x: this.start.x - dx, y: this.start.y - dy, w: dx * 2, h: dy * 2 };
      }
      return rectFromPoints(this.start.x, this.start.y, this.current.x, this.current.y);
    },

    drawOverlay(g, { zoom }) {
      if (!this.dragging || !this.start) return;
      const r = this._rect(app.opts(config.id));
      g.lineWidth = 1 / zoom;
      g.strokeStyle = 'rgba(255,255,255,.95)';
      g.setLineDash([4 / zoom, 3 / zoom]);
      config.draw(g, r, {}, true);
      g.stroke();
      g.setLineDash([]);
    },
  };
}

const rectSelectTool = makeMarquee({
  id: 'select-rect',
  name: 'Marco rectangular',
  icon: 'i-marquee',
  shortcut: 'M',
  draw(g, r, o, outline) {
    g.beginPath();
    g.rect(r.x, r.y, r.w, r.h);
    if (!outline) g.fill();
  },
});

const ellipseSelectTool = makeMarquee({
  id: 'select-ellipse',
  name: 'Marco elíptico',
  icon: 'i-ellipse',
  shortcut: 'Shift+M',
  draw(g, r, o, outline) {
    g.beginPath();
    g.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.abs(r.w / 2), Math.abs(r.h / 2), 0, 0, Math.PI * 2);
    if (!outline) g.fill();
  },
});

/* --------------------------------------------------------------- lasso -- */

const lassoTool = {
  id: 'lasso',
  name: 'Lazo',
  icon: 'i-lasso',
  shortcut: 'L',
  group: 'select',
  cursor: 'crosshair',
  defaults: { mode: SELECT_MODE.REPLACE, feather: 0, antialias: true },
  options() { return modeOptions('lasso'); },

  onDown(ev, doc) {
    this.before = doc.history.captureSelection();
    this.mode = modeFromEvent(ev, app.opts('lasso').mode);
    this.points = [{ x: ev.x, y: ev.y }];
    this.dragging = true;
  },

  onMove(ev, doc) {
    if (!this.dragging) return;
    const last = this.points[this.points.length - 1];
    // Drop samples closer than a pixel — they add nothing but cost.
    if (Math.hypot(ev.x - last.x, ev.y - last.y) < 1) return;
    this.points.push({ x: ev.x, y: ev.y });
    doc.invalidate();
  },

  onUp(ev, doc) {
    if (!this.dragging) return;
    this.dragging = false;
    const pts = this.points;
    if (pts.length < 3) {
      if (this.mode === SELECT_MODE.REPLACE && doc.selection.active) {
        doc.selection.clear();
        pushSelectionHistory(doc, this.before, 'Deseleccionar');
      }
      this.points = [];
      doc.invalidate();
      return;
    }
    const o = app.opts('lasso');
    doc.selection.applyShape((g) => {
      g.beginPath();
      g.moveTo(pts[0].x, pts[0].y);
      for (const p of pts.slice(1)) g.lineTo(p.x, p.y);
      g.closePath();
      g.fill();
    }, this.mode, o.feather || 0);
    pushSelectionHistory(doc, this.before, 'Selección a mano alzada');
    this.points = [];
  },

  drawOverlay(g, { zoom }) {
    if (!this.dragging || !this.points || this.points.length < 2) return;
    g.lineWidth = 1 / zoom;
    g.strokeStyle = 'rgba(255,255,255,.95)';
    g.setLineDash([4 / zoom, 3 / zoom]);
    g.beginPath();
    g.moveTo(this.points[0].x, this.points[0].y);
    for (const p of this.points.slice(1)) g.lineTo(p.x, p.y);
    g.stroke();
    g.setLineDash([]);
  },
};

/* ------------------------------------------------------ polygon lasso --- */

const polyLassoTool = {
  id: 'poly-lasso',
  name: 'Lazo poligonal',
  icon: 'i-poly',
  shortcut: 'Shift+L',
  group: 'select',
  cursor: 'crosshair',
  defaults: { mode: SELECT_MODE.REPLACE, feather: 0, antialias: true },
  options() {
    return [
      ...modeOptions('poly-lasso'),
      sep(),
      el('span.lbl', { text: 'Clic para añadir vértices · doble clic o Enter para cerrar · Esc cancela' }),
    ];
  },

  onActivate() { this.points = []; this.hover = null; },
  onDeactivate() { this.points = []; },

  onDown(ev, doc) {
    if (!this.points || !this.points.length) {
      this.before = doc.history.captureSelection();
      this.mode = modeFromEvent(ev, app.opts('poly-lasso').mode);
      this.points = [];
    }
    let { x, y } = ev;
    if (ev.shift && this.points.length) {
      const last = this.points[this.points.length - 1];
      if (Math.abs(x - last.x) > Math.abs(y - last.y)) y = last.y; else x = last.x;
    }
    this.points.push({ x, y });
    doc.invalidate();
  },

  onHover(ev, doc) {
    if (this.points && this.points.length) {
      this.hover = { x: ev.x, y: ev.y };
      doc.invalidate();
    }
  },

  onDoubleClick(ev, doc) { this.close(doc); },

  onKey(e, doc) {
    if (e.key === 'Enter') { this.close(doc); return true; }
    if (e.key === 'Escape') { this.points = []; doc.invalidate(); return true; }
    if (e.key === 'Backspace' && this.points && this.points.length) {
      this.points.pop();
      doc.invalidate();
      return true;
    }
    return false;
  },

  close(doc) {
    const pts = this.points || [];
    if (pts.length < 3) { this.points = []; doc.invalidate(); return; }
    const o = app.opts('poly-lasso');
    doc.selection.applyShape((g) => {
      g.beginPath();
      g.moveTo(pts[0].x, pts[0].y);
      for (const p of pts.slice(1)) g.lineTo(p.x, p.y);
      g.closePath();
      g.fill();
    }, this.mode, o.feather || 0);
    pushSelectionHistory(doc, this.before, 'Selección poligonal');
    this.points = [];
    this.hover = null;
  },

  drawOverlay(g, { zoom }) {
    const pts = this.points;
    if (!pts || !pts.length) return;
    g.lineWidth = 1 / zoom;
    g.strokeStyle = 'rgba(255,255,255,.95)';
    g.setLineDash([4 / zoom, 3 / zoom]);
    g.beginPath();
    g.moveTo(pts[0].x, pts[0].y);
    for (const p of pts.slice(1)) g.lineTo(p.x, p.y);
    if (this.hover) g.lineTo(this.hover.x, this.hover.y);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = 'rgba(143,216,232,.95)';
    for (const p of pts) g.fillRect(p.x - 2 / zoom, p.y - 2 / zoom, 4 / zoom, 4 / zoom);
  },
};

/* ---------------------------------------------------------- magic wand -- */

const wandTool = {
  id: 'wand',
  name: 'Varita mágica',
  icon: 'i-wand',
  shortcut: 'W',
  group: 'select',
  cursor: 'crosshair',
  defaults: {
    mode: SELECT_MODE.REPLACE, tolerance: 32, contiguous: true,
    sampleMerged: false, antialias: true, feather: 0, grow: 0,
  },
  options() {
    const o = app.opts('wand');
    return [
      ...modeOptions('wand'),
      sep(),
      slider({
        label: 'Tolerancia', min: 0, max: 255, step: 1, value: o.tolerance, width: 88,
        onInput: (v) => app.setOpt('tolerance', v, 'wand'),
      }),
      checkbox({
        label: 'Contiguo', checked: o.contiguous !== false,
        onChange: (v) => app.setOpt('contiguous', v, 'wand'),
      }),
      checkbox({
        label: 'Muestrear todas las capas', checked: !!o.sampleMerged,
        onChange: (v) => app.setOpt('sampleMerged', v, 'wand'),
      }),
      slider({
        label: 'Expandir', min: -30, max: 30, step: 1, value: o.grow ?? 0, unit: 'px', width: 70,
        onInput: (v) => app.setOpt('grow', v, 'wand'),
      }),
    ];
  },

  onDown(ev, doc) {
    const o = app.opts('wand');
    const x = clamp(Math.floor(ev.x), 0, doc.width - 1);
    const y = clamp(Math.floor(ev.y), 0, doc.height - 1);
    if (ev.x < 0 || ev.y < 0 || ev.x >= doc.width || ev.y >= doc.height) return;

    const source = o.sampleMerged ? (doc.render(true), doc.canvas) : (doc.activeLayer && doc.activeLayer.canvas);
    if (!source) {
      toast('Esta capa no tiene píxeles que muestrear.', 'warn');
      return;
    }
    const before = doc.history.captureSelection();
    const img = ctx2d(source).getImageData(0, 0, doc.width, doc.height);
    const mask = magicWandMask(img, x, y, {
      tolerance: o.tolerance,
      contiguous: o.contiguous !== false,
      antialias: o.antialias !== false,
    });

    const mode = modeFromEvent(ev, o.mode);
    doc.selection.applyMaskCanvas(mask, mode);
    if (o.grow) doc.selection.grow(o.grow);
    if (o.feather) doc.selection.feather(o.feather);
    pushSelectionHistory(doc, before, 'Varita mágica');

    const b = doc.selection.getBounds();
    app.status(b ? `Selección ${b.w} × ${b.h} px` : 'Selección vacía');
  },
};

/** Build a selection from a layer's alpha (Layer ▸ Alpha to selection). */
function selectionFromLayerAlpha(doc, layer, mode = SELECT_MODE.REPLACE) {
  if (!layer || !layer.canvas) return false;
  const before = doc.history.captureSelection();
  const mask = createCanvas(doc.width, doc.height);
  const g = ctx2d(mask);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, doc.width, doc.height);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(layer.canvas, 0, 0);
  doc.selection.applyMaskCanvas(mask, mode);
  pushSelectionHistory(doc, before, 'Alfa a selección');
  return true;
}

const SELECT_TOOLS = [rectSelectTool, ellipseSelectTool, lassoTool, polyLassoTool, wandTool];

/* ================================================================= TRANSFORM */

/**
 * Move, crop and free transform.
 *
 * Move and transform both work on a *floating* buffer: the affected pixels are
 * lifted out of the layer once, then drawn back on commit. That keeps repeated
 * dragging lossless (no resample-on-every-frame) and makes cancelling free.
 */

/* ---------------------------------------------------------------- move -- */

const moveTool = {
  id: 'move',
  name: 'Mover',
  icon: 'i-move',
  shortcut: 'V',
  group: 'transform',
  cursor: 'move',
  defaults: { target: 'layer', snap: true },

  options() {
    const o = app.opts('move');
    return [
      segmented({
        items: [
          { value: 'layer', label: 'Capa', title: 'Mover los píxeles de la capa' },
          { value: 'selection', label: 'Selección', title: 'Mover sólo el contorno de selección' },
        ],
        value: o.target,
        onChange: (v) => app.setOpt('target', v, 'move'),
      }),
      sep(),
      checkbox({ label: 'Ajustar a guías', checked: o.snap !== false, onChange: (v) => app.setOpt('snap', v, 'move') }),
      sep(),
      el('span.lbl', { text: 'Flechas: 1 px · Shift+flechas: 10 px' }),
    ];
  },

  onDown(ev, doc) {
    const o = app.opts('move');
    this.start = { x: ev.x, y: ev.y };
    this.offset = { x: 0, y: 0 };

    if (o.target === 'selection') {
      this.mode = 'selection';
      this.selBefore = doc.history.captureSelection();
      return;
    }

    const check = doc.canEditActive();
    if (!check.ok) { err(check.reason); return; }
    const layer = check.layer;
    this.layer = layer;
    this.targetKey = layer.editingMask && layer.mask ? 'mask' : 'canvas';
    const target = layer[this.targetKey];
    if (!target) { err('Esta capa no tiene píxeles que mover.'); return; }

    doc.history.beginStroke(layer, this.targetKey);
    this.mode = 'pixels';

    if (doc.selection.active) {
      const b = doc.selection.getBounds();
      if (!b) { doc.history.cancelStroke(); this.mode = null; return; }
      // Lift the selected pixels out of the layer into a floating buffer.
      const float = createCanvas(doc.width, doc.height);
      const fg = ctx2d(float);
      fg.drawImage(target, 0, 0);
      fg.globalCompositeOperation = 'destination-in';
      fg.drawImage(doc.selection.canvas, 0, 0);
      fg.globalCompositeOperation = 'source-over';

      const tg = ctx2d(target);
      tg.globalCompositeOperation = 'destination-out';
      tg.drawImage(doc.selection.canvas, 0, 0);
      tg.globalCompositeOperation = 'source-over';

      this.floating = float;
      this.origin = b;
      this.moveSelection = true;
    } else {
      this.floating = cloneCanvas(target);
      ctx2d(target).clearRect(0, 0, doc.width, doc.height);
      this.origin = { x: 0, y: 0, w: doc.width, h: doc.height };
      this.moveSelection = false;
    }
    this._paint(doc);
  },

  onMove(ev, doc) {
    if (!this.mode) return;
    let dx = ev.x - this.start.x;
    let dy = ev.y - this.start.y;
    if (ev.shift) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0;
    }
    if (app.opts('move').snap !== false) {
      const snapped = snapToGuides(doc, this.origin.x + dx, this.origin.y + dy);
      dx = snapped.x - this.origin.x;
      dy = snapped.y - this.origin.y;
    }
    this.offset = { x: Math.round(dx), y: Math.round(dy) };

    if (this.mode === 'selection') {
      const d = { x: this.offset.x - (this.lastApplied?.x || 0), y: this.offset.y - (this.lastApplied?.y || 0) };
      if (d.x || d.y) {
        doc.selection.translate(d.x, d.y);
        this.lastApplied = { ...this.offset };
        doc.invalidate();
      }
      return;
    }
    this._paint(doc);
  },

  onUp(ev, doc) {
    if (!this.mode) return;
    if (this.mode === 'selection') {
      if (this.offset.x || this.offset.y) {
        doc.history.pushSelection('Mover selección', this.selBefore);
      }
      this.mode = null;
      this.lastApplied = null;
      return;
    }

    const target = this.layer[this.targetKey];
    const from = this.origin;
    const to = { x: from.x + this.offset.x, y: from.y + this.offset.y, w: from.w, h: from.h };
    const dirty = rectUnion(from, to);
    this.layer.thumbDirty = true;

    if (this.moveSelection) {
      // Selection follows its pixels — that is what "move" means to a user.
      doc.selection.translate(this.offset.x, this.offset.y);
      doc.emit('selection');
    }

    doc.history.endStroke(rectAlign(dirty, doc.width, doc.height, 2) || { x: 0, y: 0, w: doc.width, h: doc.height }, 'Mover', 'i-move');
    doc.touch();
    doc.invalidate();
    this.mode = null;
    this.floating = null;
  },

  /** Redraw the layer as "erased original + floating at offset". */
  _paint(doc) {
    const target = this.layer[this.targetKey];
    const g = ctx2d(target);
    if (this.moveSelection) {
      // Restore the erased state, then stamp the floating buffer.
      if (!this.erased) this.erased = cloneCanvas(target);
      g.globalCompositeOperation = 'copy';
      g.drawImage(this.erased, 0, 0);
      g.globalCompositeOperation = 'source-over';
    } else {
      g.clearRect(0, 0, doc.width, doc.height);
    }
    g.drawImage(this.floating, this.offset.x, this.offset.y);
    this.layer.thumbDirty = true;
    doc.invalidate();
  },

  onDeactivate() {
    this.mode = null;
    this.floating = null;
    this.erased = null;
  },

  /** Arrow-key nudging, wired from the shortcut handler. */
  nudge(doc, dx, dy) {
    const check = doc.canEditActive();
    if (!check.ok) { err(check.reason); return; }
    const layer = check.layer;
    const targetKey = layer.editingMask && layer.mask ? 'mask' : 'canvas';
    const target = layer[targetKey];
    if (!target) return;
    doc.history.beginStroke(layer, targetKey);
    const tmp = cloneCanvas(target);
    const g = ctx2d(target);
    if (doc.selection.active) {
      const float = createCanvas(doc.width, doc.height);
      const fg = ctx2d(float);
      fg.drawImage(tmp, 0, 0);
      fg.globalCompositeOperation = 'destination-in';
      fg.drawImage(doc.selection.canvas, 0, 0);
      fg.globalCompositeOperation = 'source-over';
      g.globalCompositeOperation = 'destination-out';
      g.drawImage(doc.selection.canvas, 0, 0);
      g.globalCompositeOperation = 'source-over';
      g.drawImage(float, dx, dy);
      doc.selection.translate(dx, dy);
    } else {
      g.clearRect(0, 0, doc.width, doc.height);
      g.drawImage(tmp, dx, dy);
    }
    layer.thumbDirty = true;
    doc.history.endStroke({ x: 0, y: 0, w: doc.width, h: doc.height }, 'Desplazar', 'i-move');
    doc.touch();
    doc.invalidate();
  },
};

/* ---------------------------------------------------------------- crop -- */

const HANDLE = 8;

const cropTool = {
  id: 'crop',
  name: 'Recortar',
  icon: 'i-crop',
  shortcut: 'C',
  group: 'transform',
  cursor: 'crosshair',
  defaults: { ratio: 0, deleteCropped: true, guides: 'thirds' },

  options() {
    const o = app.opts('crop');
    const self = this;
    return [
      el('div.field', {}, [
        el('span.lbl', { text: 'Proporción' }),
        selectCtl({
          options: [
            { value: '0', label: 'Libre' },
            { value: '1', label: '1:1' },
            { value: '1.3333', label: '4:3' },
            { value: '1.5', label: '3:2' },
            { value: '1.7778', label: '16:9' },
            { value: '0.5625', label: '9:16' },
          ],
          value: String(o.ratio || 0),
          onChange: (v) => app.setOpt('ratio', parseFloat(v), 'crop'),
        }),
      ]),
      el('div.field', {}, [
        el('span.lbl', { text: 'Guías' }),
        selectCtl({
          options: [
            { value: 'thirds', label: 'Tercios' },
            { value: 'golden', label: 'Áurea' },
            { value: 'none', label: 'Ninguna' },
          ],
          value: o.guides,
          onChange: (v) => app.setOpt('guides', v, 'crop'),
        }),
      ]),
      sep(),
      button({ label: 'Aplicar', variant: 'btn--primary', onClick: () => self.apply(app.doc) }),
      button({ label: 'Cancelar', onClick: () => self.cancel(app.doc) }),
      el('span.lbl', { text: 'Enter aplica · Esc cancela' }),
    ];
  },

  onActivate() { this.rect = null; this.drag = null; },
  onDeactivate() { this.rect = null; this.drag = null; },

  onDown(ev, doc) {
    const zoom = doc.view.zoom;
    const grab = HANDLE / zoom;
    if (this.rect) {
      const handle = hitHandle(this.rect, ev.x, ev.y, grab);
      if (handle) {
        this.drag = { type: 'resize', handle, start: { ...this.rect }, from: { x: ev.x, y: ev.y } };
        return;
      }
      if (insideRect(this.rect, ev.x, ev.y)) {
        this.drag = { type: 'move', start: { ...this.rect }, from: { x: ev.x, y: ev.y } };
        return;
      }
    }
    this.drag = { type: 'new', from: { x: ev.x, y: ev.y } };
    this.rect = { x: ev.x, y: ev.y, w: 0, h: 0 };
  },

  onMove(ev, doc) {
    if (!this.drag) return;
    const ratio = app.opts('crop').ratio || 0;
    if (this.drag.type === 'new') {
      let r = rectFromPoints(this.drag.from.x, this.drag.from.y, ev.x, ev.y);
      if (ratio) r = applyRatio(r, ratio, ev.x >= this.drag.from.x, ev.y >= this.drag.from.y);
      this.rect = r;
    } else if (this.drag.type === 'move') {
      const dx = ev.x - this.drag.from.x;
      const dy = ev.y - this.drag.from.y;
      this.rect = { ...this.drag.start, x: this.drag.start.x + dx, y: this.drag.start.y + dy };
    } else {
      this.rect = resizeRect(this.drag.start, this.drag.handle, ev.x, ev.y, ratio);
    }
    doc.invalidate();
  },

  onUp() { this.drag = null; },

  onDoubleClick(ev, doc) { this.apply(doc); },

  onKey(e, doc) {
    if (e.key === 'Enter') { this.apply(doc); return true; }
    if (e.key === 'Escape') { this.cancel(doc); return true; }
    return false;
  },

  apply(doc) {
    if (!doc || !this.rect) return;
    const r = rectAlign(this.rect, doc.width, doc.height);
    if (!r || r.w < 1 || r.h < 1) { toast('El área de recorte está vacía.', 'warn'); return; }
    const before = doc.captureState();
    doc.crop(r);
    doc.history.pushState('Recortar', before, 'i-crop');
    this.rect = null;
    app.status(`Recortado a ${r.w} × ${r.h} px`);
  },

  cancel(doc) {
    this.rect = null;
    if (doc) doc.invalidate();
  },

  drawOverlay(g, { doc, zoom }) {
    if (!this.rect) return;
    const r = this.rect;
    g.save();
    // Darken everything outside the crop box.
    g.fillStyle = 'rgba(4,7,10,.62)';
    g.beginPath();
    g.rect(0, 0, doc.width, doc.height);
    g.rect(r.x, r.y, r.w, r.h);
    g.fill('evenodd');

    g.strokeStyle = 'rgba(255,255,255,.95)';
    g.lineWidth = 1 / zoom;
    g.strokeRect(r.x, r.y, r.w, r.h);

    const guides = app.opts('crop').guides;
    if (guides !== 'none' && r.w > 8 && r.h > 8) {
      const fs = guides === 'golden' ? [0.382, 0.618] : [1 / 3, 2 / 3];
      g.strokeStyle = 'rgba(255,255,255,.35)';
      g.beginPath();
      for (const f of fs) {
        g.moveTo(r.x + r.w * f, r.y); g.lineTo(r.x + r.w * f, r.y + r.h);
        g.moveTo(r.x, r.y + r.h * f); g.lineTo(r.x + r.w, r.y + r.h * f);
      }
      g.stroke();
    }

    g.fillStyle = '#fff';
    g.strokeStyle = 'rgba(0,0,0,.8)';
    for (const [hx, hy] of handlePoints(r)) {
      const s = HANDLE / zoom;
      g.fillRect(hx - s / 2, hy - s / 2, s, s);
      g.strokeRect(hx - s / 2, hy - s / 2, s, s);
    }
    g.restore();
  },
};

/* ------------------------------------------------------ free transform -- */

const transformTool = {
  id: 'transform',
  name: 'Transformar',
  icon: 'i-transform',
  shortcut: 'Ctrl+T',
  group: 'transform',
  cursor: 'move',
  defaults: { interpolation: 'high', keepRatio: true },

  options() {
    const o = app.opts('transform');
    const self = this;
    const t = this.state;
    const nodes = [
      checkbox({ label: 'Mantener proporción', checked: o.keepRatio !== false, onChange: (v) => app.setOpt('keepRatio', v, 'transform') }),
      sep(),
    ];
    if (t) {
      nodes.push(numberField({
        label: 'Ángulo', value: Math.round(t.angle), min: -360, max: 360, width: 60, suffix: '°',
        onChange: (v) => { t.angle = v; app.doc && app.doc.invalidate(); },
      }));
      nodes.push(slider({
        label: 'Escala', min: 5, max: 400, step: 1, value: Math.round(t.sx * 100), unit: '%', width: 76,
        onInput: (v) => { t.sx = v / 100; t.sy = v / 100; app.doc && app.doc.invalidate(); },
      }));
      nodes.push(sep());
      nodes.push(button({ label: 'Aplicar', variant: 'btn--primary', onClick: () => self.commit(app.doc) }));
      nodes.push(button({ label: 'Cancelar', onClick: () => self.cancel(app.doc) }));
    } else {
      nodes.push(el('span.lbl', { text: 'Haz clic en el lienzo para empezar a transformar la capa o la selección.' }));
    }
    return nodes;
  },

  onActivate() { this.state = null; },
  onDeactivate() { if (this.state) this.cancel(app.doc); },

  onDown(ev, doc) {
    if (!this.state) {
      if (!this.begin(doc)) return;
    }
    const t = this.state;
    const zoom = doc.view.zoom;
    const grab = 10 / zoom;
    const corners = transformedCorners(t);

    for (let i = 0; i < corners.length; i++) {
      if (Math.hypot(corners[i].x - ev.x, corners[i].y - ev.y) < grab) {
        this.drag = { type: 'scale', corner: i, start: { ...t }, from: { x: ev.x, y: ev.y } };
        return;
      }
    }
    if (pointInQuad(ev.x, ev.y, corners)) {
      this.drag = { type: 'move', start: { ...t }, from: { x: ev.x, y: ev.y } };
    } else {
      this.drag = { type: 'rotate', start: { ...t }, from: { x: ev.x, y: ev.y } };
    }
  },

  onMove(ev, doc) {
    const t = this.state;
    if (!t || !this.drag) return;
    const d = this.drag;
    if (d.type === 'move') {
      t.tx = d.start.tx + (ev.x - d.from.x);
      t.ty = d.start.ty + (ev.y - d.from.y);
    } else if (d.type === 'rotate') {
      const a0 = Math.atan2(d.from.y - t.cy - t.ty, d.from.x - t.cx - t.tx);
      const a1 = Math.atan2(ev.y - t.cy - t.ty, ev.x - t.cx - t.tx);
      let deg = d.start.angle + ((a1 - a0) * 180) / Math.PI;
      if (ev.shift) deg = Math.round(deg / 15) * 15;
      t.angle = deg;
    } else {
      // Scale about the centre, in the box's own rotated frame.
      const rad = deg2rad(-t.angle);
      const dx = ev.x - (t.cx + t.tx);
      const dy = ev.y - (t.cy + t.ty);
      const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
      const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
      const halfW = t.w / 2;
      const halfH = t.h / 2;
      let sx = Math.abs(lx) / halfW;
      let sy = Math.abs(ly) / halfH;
      if (app.opts('transform').keepRatio !== false || ev.shift) {
        const s = Math.max(sx, sy);
        sx = s; sy = s;
      }
      t.sx = clamp(sx, 0.02, 20);
      t.sy = clamp(sy, 0.02, 20);
    }
    doc.invalidate();
  },

  onUp() { this.drag = null; },

  onKey(e, doc) {
    if (!this.state) return false;
    if (e.key === 'Enter') { this.commit(doc); return true; }
    if (e.key === 'Escape') { this.cancel(doc); return true; }
    return false;
  },

  /** Lift the layer (or selection contents) into a floating buffer. */
  begin(doc) {
    const check = doc.canEditActive();
    if (!check.ok) { err(check.reason); return false; }
    const layer = check.layer;
    const targetKey = layer.editingMask && layer.mask ? 'mask' : 'canvas';
    const target = layer[targetKey];
    if (!target) { err('Esta capa no se puede transformar.'); return false; }

    const bounds = doc.selection.active ? doc.selection.getBounds() : { x: 0, y: 0, w: doc.width, h: doc.height };
    if (!bounds) { err('La selección está vacía.'); return false; }

    const float = createCanvas(doc.width, doc.height);
    const fg = ctx2d(float);
    fg.drawImage(target, 0, 0);
    if (doc.selection.active) {
      fg.globalCompositeOperation = 'destination-in';
      fg.drawImage(doc.selection.canvas, 0, 0);
      fg.globalCompositeOperation = 'source-over';
    }

    this.beforeState = doc.captureState();
    const tg = ctx2d(target);
    if (doc.selection.active) {
      tg.globalCompositeOperation = 'destination-out';
      tg.drawImage(doc.selection.canvas, 0, 0);
      tg.globalCompositeOperation = 'source-over';
    } else {
      tg.clearRect(0, 0, doc.width, doc.height);
    }

    this.state = {
      layer, targetKey, float,
      x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h,
      cx: bounds.x + bounds.w / 2,
      cy: bounds.y + bounds.h / 2,
      tx: 0, ty: 0, sx: 1, sy: 1, angle: 0,
    };
    layer.thumbDirty = true;
    doc.invalidate();
    app.bus.emit('tool', this);
    return true;
  },

  commit(doc) {
    const t = this.state;
    if (!t || !doc) return;
    const g = ctx2d(t.layer[t.targetKey]);
    g.save();
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.translate(t.cx + t.tx, t.cy + t.ty);
    g.rotate(deg2rad(t.angle));
    g.scale(t.sx, t.sy);
    g.translate(-t.cx, -t.cy);
    g.drawImage(t.float, 0, 0);
    g.restore();
    t.layer.thumbDirty = true;

    doc.history.pushState('Transformar', this.beforeState, 'i-transform');
    this.state = null;
    this.beforeState = null;
    doc.touch();
    doc.invalidate();
    app.bus.emit('tool', this);
  },

  cancel(doc) {
    const t = this.state;
    if (!t || !doc) return;
    doc.restoreState(this.beforeState);
    this.state = null;
    this.beforeState = null;
    doc.invalidate();
    app.bus.emit('tool', this);
  },

  drawOverlay(g, { zoom }) {
    const t = this.state;
    if (!t) return;
    g.save();
    g.translate(t.cx + t.tx, t.cy + t.ty);
    g.rotate(deg2rad(t.angle));
    g.scale(t.sx, t.sy);
    g.translate(-t.cx, -t.cy);
    g.imageSmoothingEnabled = true;
    g.drawImage(t.float, 0, 0);
    g.restore();

    const corners = transformedCorners(t);
    g.save();
    g.strokeStyle = 'rgba(143,216,232,.95)';
    g.lineWidth = 1 / zoom;
    g.beginPath();
    g.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < 4; i++) g.lineTo(corners[i].x, corners[i].y);
    g.closePath();
    g.stroke();
    g.fillStyle = '#fff';
    for (const c of corners) {
      const s = 8 / zoom;
      g.fillRect(c.x - s / 2, c.y - s / 2, s, s);
      g.strokeRect(c.x - s / 2, c.y - s / 2, s, s);
    }
    g.restore();
  },
};

/* -------------------------------------------------------------- helpers -- */

function transformedCorners(t) {
  const pts = [
    { x: t.x, y: t.y },
    { x: t.x + t.w, y: t.y },
    { x: t.x + t.w, y: t.y + t.h },
    { x: t.x, y: t.y + t.h },
  ];
  const rad = deg2rad(t.angle);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return pts.map((p) => {
    const lx = (p.x - t.cx) * t.sx;
    const ly = (p.y - t.cy) * t.sy;
    return {
      x: t.cx + t.tx + lx * cos - ly * sin,
      y: t.cy + t.ty + lx * sin + ly * cos,
    };
  });
}

function pointInQuad(px, py, q) {
  let inside = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const xi = q[i].x;
    const yi = q[i].y;
    const xj = q[j].x;
    const yj = q[j].y;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function handlePoints(r) {
  return [
    [r.x, r.y], [r.x + r.w / 2, r.y], [r.x + r.w, r.y],
    [r.x + r.w, r.y + r.h / 2], [r.x + r.w, r.y + r.h],
    [r.x + r.w / 2, r.y + r.h], [r.x, r.y + r.h], [r.x, r.y + r.h / 2],
  ];
}

const HANDLE_NAMES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

function hitHandle(r, x, y, grab) {
  const pts = handlePoints(r);
  for (let i = 0; i < pts.length; i++) {
    if (Math.abs(pts[i][0] - x) <= grab && Math.abs(pts[i][1] - y) <= grab) return HANDLE_NAMES[i];
  }
  return null;
}

function insideRect(r, x, y) {
  return x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h;
}

function resizeRect(start, handle, x, y, ratio) {
  let { x: rx, y: ry, w, h } = start;
  let x2 = rx + w;
  let y2 = ry + h;
  if (handle.includes('w')) rx = x;
  if (handle.includes('e')) x2 = x;
  if (handle.includes('n')) ry = y;
  if (handle.includes('s')) y2 = y;
  let r = rectFromPoints(rx, ry, x2, y2);
  if (ratio) r = applyRatio(r, ratio, true, true);
  return r;
}

function applyRatio(r, ratio, growRight, growDown) {
  const w = Math.abs(r.w);
  const h = w / ratio;
  return {
    x: r.x,
    y: growDown ? r.y : r.y + r.h - h,
    w,
    h,
  };
}

const TRANSFORM_TOOLS = [moveTool, cropTool, transformTool];

/* ====================================================================== MISC */

/**
 * Bucket fill, gradient, shapes, eyedropper, zoom and hand.
 *
 * Fill/gradient/shape all route through a Stroke session, so they inherit
 * selection clipping, lock-alpha and single-entry undo without repeating any
 * of that logic.
 */

/* ---------------------------------------------------------- eyedropper -- */

const pickerTool = {
  id: 'picker',
  name: 'Cuentagotas',
  icon: 'i-picker',
  shortcut: 'I',
  group: 'util',
  cursor: 'crosshair',
  defaults: { sampleMerged: true, radius: 1, toBackground: false },

  options() {
    const o = app.opts('picker');
    return [
      checkbox({
        label: 'Muestrear todas las capas', checked: o.sampleMerged !== false,
        onChange: (v) => app.setOpt('sampleMerged', v, 'picker'),
      }),
      el('div.field', {}, [
        el('span.lbl', { text: 'Radio' }),
        selectCtl({
          options: [
            { value: '1', label: '1 px' },
            { value: '3', label: '3 × 3' },
            { value: '5', label: '5 × 5' },
            { value: '9', label: '9 × 9' },
          ],
          value: String(o.radius || 1),
          onChange: (v) => app.setOpt('radius', parseInt(v, 10), 'picker'),
        }),
      ]),
      sep(),
      el('span.lbl', { text: 'Alt+clic asigna el color de fondo' }),
    ];
  },

  onDown(ev, doc) { this._pick(ev, doc); },
  onMove(ev, doc) { this._pick(ev, doc); },

  _pick(ev, doc) {
    const o = app.opts('picker');
    const x = Math.floor(ev.x);
    const y = Math.floor(ev.y);
    if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) return;

    let source;
    if (o.sampleMerged !== false) {
      doc.render(true);
      source = doc.canvas;
    } else {
      source = doc.activeLayer && doc.activeLayer.canvas;
    }
    if (!source) return;

    const r = Math.max(1, o.radius || 1);
    const half = Math.floor(r / 2);
    const sx = clamp(x - half, 0, doc.width - 1);
    const sy = clamp(y - half, 0, doc.height - 1);
    const w = Math.min(r, doc.width - sx);
    const h = Math.min(r, doc.height - sy);
    const data = ctx2d(source).getImageData(sx, sy, w, h).data;

    let rr = 0; let gg = 0; let bb = 0; let aa = 0; let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      rr += data[i]; gg += data[i + 1]; bb += data[i + 2]; aa += data[i + 3];
      n += 1;
    }
    const color = rgb(rr / n, gg / n, bb / n, aa / n / 255);
    if (ev.alt) app.setBg(color); else app.setFg(color);
  },
};

/* -------------------------------------------------------------- bucket -- */

const bucketTool = {
  id: 'bucket',
  name: 'Bote de pintura',
  icon: 'i-bucket',
  shortcut: 'Shift+G / F',
  group: 'paint',
  cursor: 'cell',
  defaults: {
    tolerance: 32, contiguous: true, sampleMerged: false, antialias: true,
    opacity: 1, blend: 'source-over', expand: 1, fillWith: 'fg',
  },

  options() {
    const o = app.opts('bucket');
    return [
      el('div.field', {}, [
        el('span.lbl', { text: 'Rellenar con' }),
        selectCtl({
          options: [
            { value: 'fg', label: 'Color frontal' },
            { value: 'bg', label: 'Color de fondo' },
            { value: 'gradient', label: 'Degradado activo' },
          ],
          value: o.fillWith,
          onChange: (v) => app.setOpt('fillWith', v, 'bucket'),
        }),
      ]),
      slider({
        label: 'Tolerancia', min: 0, max: 255, step: 1, value: o.tolerance, width: 84,
        onInput: (v) => app.setOpt('tolerance', v, 'bucket'),
      }),
      slider({
        label: 'Opacidad', min: 0, max: 100, step: 1, value: Math.round(o.opacity * 100), unit: '%', width: 72,
        onInput: (v) => app.setOpt('opacity', v / 100, 'bucket'),
      }),
      slider({
        label: 'Expandir', min: 0, max: 12, step: 1, value: o.expand ?? 1, unit: 'px', width: 62,
        onInput: (v) => app.setOpt('expand', v, 'bucket'),
      }),
      sep(),
      checkbox({ label: 'Contiguo', checked: o.contiguous !== false, onChange: (v) => app.setOpt('contiguous', v, 'bucket') }),
      checkbox({ label: 'Muestrear todas las capas', checked: !!o.sampleMerged, onChange: (v) => app.setOpt('sampleMerged', v, 'bucket') }),
      el('div.field', {}, [
        el('span.lbl', { text: 'Modo' }),
        selectCtl({
          options: BLEND_MODES.map((b) => ({ value: b.id, label: b.name })),
          value: o.blend,
          onChange: (v) => app.setOpt('blend', v, 'bucket'),
        }),
      ]),
    ];
  },

  onDown(ev, doc) {
    const o = app.opts('bucket');
    const x = Math.floor(ev.x);
    const y = Math.floor(ev.y);
    if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) return;

    const stroke = new Stroke(doc, { mode: o.blend, opacity: clamp01(o.opacity), label: 'Rellenar', icon: 'i-bucket' });
    const started = stroke.begin();
    if (!started.ok) { err(started.reason); return; }

    let source;
    if (o.sampleMerged) { doc.render(true); source = doc.canvas; }
    else source = doc.activeLayer.canvas;

    const img = ctx2d(source).getImageData(0, 0, doc.width, doc.height);
    const mask = magicWandMask(img, x, y, {
      tolerance: o.tolerance,
      contiguous: o.contiguous !== false,
      antialias: o.antialias !== false,
    });

    if (o.expand > 0) {
      // Grow slightly so antialiased edges of the target region get covered.
      const grown = createCanvas(doc.width, doc.height);
      const gg = ctx2d(grown);
      gg.filter = `blur(${o.expand * 0.6}px)`;
      gg.drawImage(mask, 0, 0);
      gg.filter = 'none';
      const data = gg.getImageData(0, 0, doc.width, doc.height);
      for (let i = 3; i < data.data.length; i += 4) {
        data.data[i] = data.data[i] > 30 ? 255 : data.data[i] * 2;
      }
      gg.putImageData(data, 0, 0);
      ctx2d(mask).globalCompositeOperation = 'source-over';
      const mg = ctx2d(mask);
      mg.globalCompositeOperation = 'copy';
      mg.drawImage(grown, 0, 0);
      mg.globalCompositeOperation = 'source-over';
    }

    const g = started.ctx;
    paintFillSource(g, doc, o.fillWith);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(mask, 0, 0);
    g.globalCompositeOperation = 'source-over';

    stroke.markPending({ x: 0, y: 0, w: doc.width, h: doc.height });
    stroke.commit();
  },
};

function paintFillSource(g, doc, fillWith) {
  if (fillWith === 'gradient') {
    const grad = g.createLinearGradient(0, 0, doc.width, doc.height);
    for (const stop of gradientStops()) grad.addColorStop(stop.at, stop.color);
    g.fillStyle = grad;
  } else {
    g.fillStyle = toCss(fillWith === 'bg' ? app.bg : app.fg);
  }
  g.fillRect(0, 0, doc.width, doc.height);
}

/* ------------------------------------------------------------ gradient -- */

function gradientStops() {
  const preset = app.gradients.find((gr) => gr.id === app.activeGradient);
  if (preset && preset.stops) return preset.stops;
  if (app.activeGradient === 'fg-transparent') {
    const c = app.fg;
    return [
      { at: 0, color: toCss(c) },
      { at: 1, color: `rgba(${c.r},${c.g},${c.b},0)` },
    ];
  }
  return [{ at: 0, color: toCss(app.fg) }, { at: 1, color: toCss(app.bg) }];
}

const gradientTool = {
  id: 'gradient',
  name: 'Degradado',
  icon: 'i-gradient',
  shortcut: 'G',
  group: 'paint',
  cursor: 'crosshair',
  defaults: { type: 'linear', opacity: 1, blend: 'source-over', reverse: false, dither: true, repeat: 'none' },

  options() {
    const o = app.opts('gradient');
    return [
      segmented({
        items: [
          { value: 'linear', label: 'Lineal' },
          { value: 'radial', label: 'Radial' },
          { value: 'angular', label: 'Angular' },
          { value: 'reflected', label: 'Reflejado' },
          { value: 'diamond', label: 'Rombo' },
        ],
        value: o.type,
        onChange: (v) => app.setOpt('type', v, 'gradient'),
      }),
      sep(),
      slider({
        label: 'Opacidad', min: 0, max: 100, step: 1, value: Math.round(o.opacity * 100), unit: '%', width: 72,
        onInput: (v) => app.setOpt('opacity', v / 100, 'gradient'),
      }),
      el('div.field', {}, [
        el('span.lbl', { text: 'Modo' }),
        selectCtl({
          options: BLEND_MODES.map((b) => ({ value: b.id, label: b.name })),
          value: o.blend,
          onChange: (v) => app.setOpt('blend', v, 'gradient'),
        }),
      ]),
      sep(),
      checkbox({ label: 'Invertir', checked: !!o.reverse, onChange: (v) => app.setOpt('reverse', v, 'gradient') }),
      checkbox({ label: 'Tramado', checked: o.dither !== false, onChange: (v) => app.setOpt('dither', v, 'gradient') }),
    ];
  },

  onDown(ev, doc) {
    const o = app.opts('gradient');
    const stroke = new Stroke(doc, { mode: o.blend, opacity: clamp01(o.opacity), label: 'Degradado', icon: 'i-gradient' });
    const started = stroke.begin();
    if (!started.ok) { err(started.reason); return; }
    this.stroke = stroke;
    this.from = { x: ev.x, y: ev.y };
    this.to = { x: ev.x, y: ev.y };
    this._render(doc);
  },

  onMove(ev, doc) {
    if (!this.stroke) return;
    let { x, y } = ev;
    if (ev.shift) {
      const dx = x - this.from.x;
      const dy = y - this.from.y;
      const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(dx, dy);
      x = this.from.x + Math.cos(a) * len;
      y = this.from.y + Math.sin(a) * len;
    }
    this.to = { x, y };
    this._render(doc);
  },

  onUp(ev, doc) {
    if (!this.stroke) return;
    const dist = Math.hypot(this.to.x - this.from.x, this.to.y - this.from.y);
    if (dist < 1) { this.stroke.cancel(); this.stroke = null; return; }
    this.stroke.markPending({ x: 0, y: 0, w: doc.width, h: doc.height });
    this.stroke.commit();
    this.stroke = null;
  },

  onDeactivate() {
    if (this.stroke) this.stroke.cancel();
    this.stroke = null;
  },

  _render(doc) {
    const o = app.opts('gradient');
    const g = this.stroke.ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'copy';
    g.clearRect(0, 0, doc.width, doc.height);
    g.globalCompositeOperation = 'source-over';

    const stops = gradientStops();
    const ordered = o.reverse
      ? stops.map((s) => ({ at: 1 - s.at, color: s.color })).reverse()
      : stops;

    const { from, to } = this;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.max(0.001, Math.hypot(dx, dy));

    let paint;
    if (o.type === 'radial') {
      paint = g.createRadialGradient(from.x, from.y, 0, from.x, from.y, len);
    } else if (o.type === 'angular') {
      paint = g.createConicGradient(Math.atan2(dy, dx), from.x, from.y);
    } else if (o.type === 'reflected') {
      paint = g.createLinearGradient(from.x - dx, from.y - dy, to.x, to.y);
      // Mirror the ramp around the centre.
      const mirrored = [];
      for (const s of ordered) mirrored.push({ at: 0.5 - s.at * 0.5, color: s.color });
      mirrored.reverse();
      for (const s of ordered) mirrored.push({ at: 0.5 + s.at * 0.5, color: s.color });
      for (const s of mirrored) paint.addColorStop(clamp01(s.at), s.color);
      g.fillStyle = paint;
      g.fillRect(0, 0, doc.width, doc.height);
      this._finish(doc, g, o);
      return;
    } else if (o.type === 'diamond') {
      this._diamond(g, doc, ordered, from, len, Math.atan2(dy, dx));
      this._finish(doc, g, o);
      return;
    } else {
      paint = g.createLinearGradient(from.x, from.y, to.x, to.y);
    }

    for (const s of ordered) paint.addColorStop(clamp01(s.at), s.color);
    g.fillStyle = paint;
    g.fillRect(0, 0, doc.width, doc.height);
    this._finish(doc, g, o);
  },

  _diamond(g, doc, stops, from, len, angle) {
    // Chebyshev distance in the gradient's rotated frame gives a diamond.
    const img = g.createImageData(doc.width, doc.height);
    const ramp = buildRamp(stops);
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    for (let y = 0; y < doc.height; y++) {
      for (let x = 0; x < doc.width; x++) {
        const px = x - from.x;
        const py = y - from.y;
        const lx = px * cos - py * sin;
        const ly = px * sin + py * cos;
        const t = clamp01((Math.abs(lx) + Math.abs(ly)) / len);
        const c = ramp[Math.round(t * 255)];
        const i = (y * doc.width + x) * 4;
        img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2]; img.data[i + 3] = c[3];
      }
    }
    g.putImageData(img, 0, 0);
  },

  _finish(doc, g, o) {
    if (o.dither) applyDither(g, doc.width, doc.height);
    this.stroke.dirty = { x: 0, y: 0, w: doc.width, h: doc.height };
    this.stroke.clipRegion({ x: 0, y: 0, w: doc.width, h: doc.height });
    doc.invalidate();
  },

  drawOverlay(g, { zoom }) {
    if (!this.stroke || !this.from) return;
    g.save();
    g.strokeStyle = 'rgba(255,255,255,.9)';
    g.lineWidth = 1.5 / zoom;
    g.beginPath();
    g.moveTo(this.from.x, this.from.y);
    g.lineTo(this.to.x, this.to.y);
    g.stroke();
    g.fillStyle = 'rgba(143,216,232,.95)';
    for (const p of [this.from, this.to]) {
      g.beginPath();
      g.arc(p.x, p.y, 4 / zoom, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  },
};

function buildRamp(stops) {
  const c = createCanvas(256, 1);
  const g = ctx2d(c);
  const grad = g.createLinearGradient(0, 0, 256, 0);
  for (const s of stops) grad.addColorStop(clamp01(s.at), s.color);
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 1);
  const data = g.getImageData(0, 0, 256, 1).data;
  const ramp = [];
  for (let i = 0; i < 256; i++) ramp.push([data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]]);
  return ramp;
}

/** ±1 LSB noise: kills the banding that 8-bit gradients show on flat areas. */
function applyDither(g, w, h) {
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const n = (Math.random() * 2 - 1) * 1.4;
    d[i] = clamp(d[i] + n, 0, 255);
    d[i + 1] = clamp(d[i + 1] + n, 0, 255);
    d[i + 2] = clamp(d[i + 2] + n, 0, 255);
  }
  g.putImageData(img, 0, 0);
}

/* -------------------------------------------------------------- shapes -- */

const SHAPE_KINDS = [
  { id: 'rect', name: 'Rectángulo' },
  { id: 'round-rect', name: 'Rect. redondeado' },
  { id: 'ellipse', name: 'Elipse' },
  { id: 'line', name: 'Línea' },
  { id: 'arrow', name: 'Flecha' },
  { id: 'polygon', name: 'Polígono' },
  { id: 'star', name: 'Estrella' },
];

const shapeTool = {
  id: 'shape',
  name: 'Formas',
  icon: 'i-shape',
  shortcut: 'U',
  group: 'paint',
  cursor: 'crosshair',
  defaults: {
    kind: 'rect', fill: true, stroke: false, strokeWidth: 3, radius: 12,
    sides: 6, opacity: 1, blend: 'source-over', fromCenter: false,
  },

  options() {
    const o = app.opts('shape');
    const nodes = [
      el('div.field', {}, [
        el('span.lbl', { text: 'Forma' }),
        selectCtl({
          options: SHAPE_KINDS.map((s) => ({ value: s.id, label: s.name })),
          value: o.kind,
          onChange: (v) => { app.setOpt('kind', v, 'shape'); app.bus.emit('tool', shapeTool); },
        }),
      ]),
      sep(),
      checkbox({ label: 'Relleno', checked: !!o.fill, onChange: (v) => app.setOpt('fill', v, 'shape') }),
      checkbox({ label: 'Contorno', checked: !!o.stroke, onChange: (v) => app.setOpt('stroke', v, 'shape') }),
      slider({
        label: 'Grosor', min: 1, max: 100, step: 1, value: o.strokeWidth, unit: 'px', width: 66,
        onInput: (v) => app.setOpt('strokeWidth', v, 'shape'),
      }),
    ];
    if (o.kind === 'round-rect') {
      nodes.push(slider({
        label: 'Radio', min: 0, max: 200, step: 1, value: o.radius, unit: 'px', width: 66,
        onInput: (v) => app.setOpt('radius', v, 'shape'),
      }));
    }
    if (o.kind === 'polygon' || o.kind === 'star') {
      nodes.push(slider({
        label: 'Lados', min: 3, max: 24, step: 1, value: o.sides, width: 60,
        onInput: (v) => app.setOpt('sides', v, 'shape'),
      }));
    }
    nodes.push(sep());
    nodes.push(slider({
      label: 'Opacidad', min: 0, max: 100, step: 1, value: Math.round(o.opacity * 100), unit: '%', width: 70,
      onInput: (v) => app.setOpt('opacity', v / 100, 'shape'),
    }));
    nodes.push(checkbox({ label: 'Desde el centro', checked: !!o.fromCenter, onChange: (v) => app.setOpt('fromCenter', v, 'shape') }));
    return nodes;
  },

  onDown(ev, doc) {
    const o = app.opts('shape');
    const stroke = new Stroke(doc, { mode: o.blend, opacity: clamp01(o.opacity), label: 'Forma', icon: 'i-shape' });
    const started = stroke.begin();
    if (!started.ok) { err(started.reason); return; }
    this.stroke = stroke;
    this.from = { x: ev.x, y: ev.y };
    this.to = { x: ev.x, y: ev.y };
  },

  onMove(ev, doc) {
    if (!this.stroke) return;
    let { x, y } = ev;
    if (ev.shift) {
      const dx = x - this.from.x;
      const dy = y - this.from.y;
      const s = Math.max(Math.abs(dx), Math.abs(dy));
      x = this.from.x + Math.sign(dx || 1) * s;
      y = this.from.y + Math.sign(dy || 1) * s;
    }
    this.to = { x, y };
    this._render(doc);
  },

  onUp(ev, doc) {
    if (!this.stroke) return;
    const r = this._bounds();
    if (r.w < 0.5 && r.h < 0.5) { this.stroke.cancel(); this.stroke = null; doc.invalidate(); return; }
    this._render(doc);
    this.stroke.markPending({ x: 0, y: 0, w: doc.width, h: doc.height });
    this.stroke.commit();
    this.stroke = null;
  },

  onDeactivate() {
    if (this.stroke) this.stroke.cancel();
    this.stroke = null;
  },

  _bounds() {
    const o = app.opts('shape');
    if (o.fromCenter) {
      const dx = Math.abs(this.to.x - this.from.x);
      const dy = Math.abs(this.to.y - this.from.y);
      return { x: this.from.x - dx, y: this.from.y - dy, w: dx * 2, h: dy * 2 };
    }
    return rectFromPoints(this.from.x, this.from.y, this.to.x, this.to.y);
  },

  _render(doc) {
    const o = app.opts('shape');
    const g = this.stroke.ctx;
    g.globalCompositeOperation = 'copy';
    g.clearRect(0, 0, doc.width, doc.height);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = toCss(app.fg);
    g.strokeStyle = toCss(app.bg);
    g.lineWidth = o.strokeWidth;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    drawShape(g, o, this._bounds(), this.from, this.to);
    if (o.fill) g.fill();
    if (o.stroke || (!o.fill && o.kind !== 'line' && o.kind !== 'arrow')) g.stroke();
    this.stroke.dirty = { x: 0, y: 0, w: doc.width, h: doc.height };
    this.stroke.clipRegion({ x: 0, y: 0, w: doc.width, h: doc.height });
    doc.invalidate();
  },

  drawOverlay(g, { zoom }) {
    if (!this.stroke || !this.from) return;
    const r = this._bounds();
    g.save();
    g.strokeStyle = 'rgba(143,216,232,.7)';
    g.setLineDash([3 / zoom, 3 / zoom]);
    g.lineWidth = 1 / zoom;
    g.strokeRect(r.x, r.y, r.w, r.h);
    g.restore();
  },
};

function drawShape(g, o, r, from, to) {
  g.beginPath();
  switch (o.kind) {
    case 'ellipse':
      g.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
      break;
    case 'round-rect': {
      const rad = Math.min(o.radius, r.w / 2, r.h / 2);
      g.roundRect(r.x, r.y, r.w, r.h, rad);
      break;
    }
    case 'line':
      g.moveTo(from.x, from.y);
      g.lineTo(to.x, to.y);
      break;
    case 'arrow': {
      const angle = Math.atan2(to.y - from.y, to.x - from.x);
      const head = Math.max(8, o.strokeWidth * 3.2);
      g.moveTo(from.x, from.y);
      g.lineTo(to.x, to.y);
      g.moveTo(to.x, to.y);
      g.lineTo(to.x - head * Math.cos(angle - 0.4), to.y - head * Math.sin(angle - 0.4));
      g.moveTo(to.x, to.y);
      g.lineTo(to.x - head * Math.cos(angle + 0.4), to.y - head * Math.sin(angle + 0.4));
      break;
    }
    case 'polygon':
    case 'star': {
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      const rx = r.w / 2;
      const ry = r.h / 2;
      const n = Math.max(3, o.sides);
      const star = o.kind === 'star';
      const steps = star ? n * 2 : n;
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2 - Math.PI / 2;
        const f = star && i % 2 ? 0.44 : 1;
        const px = cx + Math.cos(a) * rx * f;
        const py = cy + Math.sin(a) * ry * f;
        if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      g.closePath();
      break;
    }
    default:
      g.rect(r.x, r.y, r.w, r.h);
      break;
  }
}

/* ---------------------------------------------------------- zoom / hand -- */

const zoomTool = {
  id: 'zoom',
  name: 'Zoom',
  icon: 'i-zoom',
  shortcut: 'Z',
  group: 'util',
  cursor: (a) => (a.opts('zoom').out ? 'zoom-out' : 'zoom-in'),
  defaults: { out: false },

  options() {
    const o = app.opts('zoom');
    return [
      segmented({
        items: [{ value: 'in', label: 'Acercar' }, { value: 'out', label: 'Alejar' }],
        value: o.out ? 'out' : 'in',
        onChange: (v) => app.setOpt('out', v === 'out', 'zoom'),
      }),
      sep(),
      button({ label: 'Ajustar', onClick: () => app.bus.emit('cmd', 'view.fit') }),
      button({ label: '100 %', onClick: () => app.bus.emit('cmd', 'view.actual') }),
    ];
  },

  onDown(ev) {
    const out = app.opts('zoom').out !== ev.alt;
    ev.view.zoomBy(out ? 1 / 1.6 : 1.6, ev.clientX, ev.clientY);
  },
};

const handTool = {
  id: 'hand',
  name: 'Mano',
  icon: 'i-hand',
  shortcut: 'H',
  group: 'util',
  cursor: 'grab',
  defaults: {},

  options() {
    return [
      button({ label: 'Ajustar a ventana', onClick: () => app.bus.emit('cmd', 'view.fit') }),
      button({ label: 'Tamaño real', onClick: () => app.bus.emit('cmd', 'view.actual') }),
      sep(),
      el('span.lbl', { text: 'Barra espaciadora: panorámica temporal con cualquier herramienta' }),
    ];
  },

  onDown(ev) {
    this.last = { x: ev.clientX, y: ev.clientY };
    ev.view.viewport.dataset.cursor = 'grabbing';
  },
  onMove(ev) {
    if (!this.last) return;
    ev.view.panBy(ev.clientX - this.last.x, ev.clientY - this.last.y);
    this.last = { x: ev.clientX, y: ev.clientY };
  },
  onUp(ev) {
    this.last = null;
    ev.view.viewport.dataset.cursor = 'grab';
  },
};

const MISC_TOOLS = [pickerTool, bucketTool, gradientTool, shapeTool, zoomTool, handTool];

/* ====================================================================== TEXT */

/**
 * Text tool with re-editable text layers.
 *
 * A text layer keeps its parameters in `layer.text` and re-renders its bitmap
 * whenever they change, so the type stays editable for the life of the
 * document (until the user deliberately rasterises it).
 *
 * Editing happens in a real <textarea> positioned over the canvas and scaled
 * to the current zoom — that gives caret handling, IME, selection and clipboard
 * for free, which is not worth reimplementing on a canvas.
 */

const FONT_STACKS = [
  { value: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', label: 'Sistema (Sans)' },
  { value: 'Georgia, "Times New Roman", serif', label: 'Serif' },
  { value: 'ui-monospace, Consolas, "Cascadia Mono", monospace', label: 'Monoespaciada' },
  { value: '"Segoe UI", Tahoma, sans-serif', label: 'Segoe UI' },
  { value: 'Impact, "Arial Black", sans-serif', label: 'Impact' },
  { value: '"Comic Sans MS", "Segoe Print", cursive', label: 'Manuscrita' },
  { value: 'Arial, Helvetica, sans-serif', label: 'Arial' },
  { value: '"Trebuchet MS", sans-serif', label: 'Trebuchet' },
  { value: '"Courier New", monospace', label: 'Courier' },
];

const DEFAULT_TEXT = {
  content: 'Texto',
  family: FONT_STACKS[0].value,
  size: 64,
  bold: false,
  italic: false,
  align: 'left',
  lineHeight: 1.2,
  letterSpacing: 0,
  color: '#ffffff',
  x: 0,
  y: 0,
  outline: false,
  outlineWidth: 2,
  outlineColor: '#000000',
  shadow: false,
  shadowBlur: 8,
  shadowColor: 'rgba(0,0,0,.7)',
  shadowX: 2,
  shadowY: 2,
};

/** Rebuild a text layer's bitmap from its parameters. */
function renderTextLayer(layer, doc) {
  if (!layer || !layer.text || !layer.canvas) return;
  const t = layer.text;
  const g = ctx2d(layer.canvas);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, layer.canvas.width, layer.canvas.height);

  g.font = fontString(t);
  g.textAlign = t.align;
  g.textBaseline = 'alphabetic';
  if ('letterSpacing' in g) g.letterSpacing = `${t.letterSpacing || 0}px`;

  const lines = String(t.content ?? '').split('\n');
  const lh = t.size * (t.lineHeight || 1.2);

  if (t.shadow) {
    g.shadowColor = t.shadowColor;
    g.shadowBlur = t.shadowBlur;
    g.shadowOffsetX = t.shadowX;
    g.shadowOffsetY = t.shadowY;
  }

  lines.forEach((line, i) => {
    const y = t.y + t.size + i * lh;
    if (t.outline) {
      g.lineWidth = t.outlineWidth * 2;
      g.strokeStyle = t.outlineColor;
      g.lineJoin = 'round';
      g.strokeText(line, t.x, y);
    }
    g.fillStyle = t.color;
    g.fillText(line, t.x, y);
  });

  g.shadowColor = 'transparent';
  g.shadowBlur = 0;
  g.shadowOffsetX = 0;
  g.shadowOffsetY = 0;
  if ('letterSpacing' in g) g.letterSpacing = '0px';
  layer.thumbDirty = true;
  if (doc) doc.invalidate();
}

function fontString(t) {
  return `${t.italic ? 'italic ' : ''}${t.bold ? '700 ' : '400 '}${t.size}px ${t.family}`;
}

/** Approximate on-canvas bounds — good enough for hit-testing. */
function textBounds(layer) {
  const t = layer.text;
  if (!t) return null;
  const probe = ctx2d(layer.canvas);
  probe.font = fontString(t);
  const lines = String(t.content ?? '').split('\n');
  let maxW = 0;
  for (const line of lines) maxW = Math.max(maxW, probe.measureText(line).width);
  const lh = t.size * (t.lineHeight || 1.2);
  const h = lines.length * lh;
  let x = t.x;
  if (t.align === 'center') x -= maxW / 2;
  else if (t.align === 'right') x -= maxW;
  return { x, y: t.y, w: maxW, h };
}

const textTool = {
  id: 'text',
  name: 'Texto',
  icon: 'i-text',
  shortcut: 'T',
  group: 'paint',
  cursor: 'text',
  defaults: { ...DEFAULT_TEXT },

  options() {
    const o = app.opts('text');
    const layer = this.editing ? this.editing.layer : activeTextLayer();
    const t = layer ? layer.text : o;
    const update = (key, value) => {
      o[key] = value;
      app.setOpt(key, value, 'text');
      if (layer && layer.text) {
        layer.text[key] = value;
        renderTextLayer(layer, app.doc);
        this._syncBox();
      }
    };

    return [
      el('div.field', {}, [
        selectCtl({
          options: FONT_STACKS,
          value: t.family,
          onChange: (v) => update('family', v),
          title: 'Tipografía',
        }),
      ]),
      slider({
        label: 'Tamaño', min: 6, max: 400, step: 1, value: t.size, unit: 'px', width: 78,
        onInput: (v) => update('size', v),
      }),
      segmented({
        items: [{ value: 'left', label: 'I≡' }, { value: 'center', label: '≡' }, { value: 'right', label: '≡I' }],
        value: t.align,
        onChange: (v) => update('align', v),
      }),
      sep(),
      checkbox({ label: 'Negrita', checked: !!t.bold, onChange: (v) => update('bold', v) }),
      checkbox({ label: 'Cursiva', checked: !!t.italic, onChange: (v) => update('italic', v) }),
      sep(),
      slider({
        label: 'Interlineado', min: 50, max: 300, step: 5, value: Math.round((t.lineHeight || 1.2) * 100), unit: '%', width: 66,
        onInput: (v) => update('lineHeight', v / 100),
      }),
      slider({
        label: 'Espaciado', min: -20, max: 60, step: 1, value: t.letterSpacing || 0, unit: 'px', width: 62,
        onInput: (v) => update('letterSpacing', v),
      }),
      sep(),
      checkbox({ label: 'Contorno', checked: !!t.outline, onChange: (v) => update('outline', v) }),
      checkbox({ label: 'Sombra', checked: !!t.shadow, onChange: (v) => update('shadow', v) }),
      sep(),
      button({
        label: 'Rasterizar', title: 'Convertir la capa de texto en píxeles',
        onClick: () => rasterizeText(app.doc),
      }),
    ];
  },

  onDown(ev, doc) {
    if (this.editing) {
      const b = textBounds(this.editing.layer);
      if (b && ev.x >= b.x - 4 && ev.x <= b.x + b.w + 4 && ev.y >= b.y - 4 && ev.y <= b.y + b.h + 4) return;
      this.commit(doc);
    }

    // Clicking an existing text layer re-opens it for editing.
    const hit = doc.allLayers().find((l) => {
      if (l.type !== LAYER_TYPES.TEXT || !l.visible) return false;
      const b = textBounds(l);
      return b && ev.x >= b.x && ev.x <= b.x + b.w && ev.y >= b.y && ev.y <= b.y + b.h;
    });

    if (hit) {
      doc.setActive(hit.id);
      this.startEditing(hit, doc);
      return;
    }

    const o = app.opts('text');
    const layer = createLayer({ width: doc.width, height: doc.height, name: 'Texto', type: LAYER_TYPES.TEXT });
    layer.text = {
      ...DEFAULT_TEXT,
      ...o,
      content: '',
      color: toCss(app.fg),
      x: Math.round(ev.x),
      y: Math.round(ev.y),
    };
    const before = doc.captureState();
    doc.addLayer(layer);
    doc.history.pushState('Nueva capa de texto', before, 'i-text');
    this.startEditing(layer, doc, true);
  },

  onDeactivate() {
    if (this.editing) this.commit(app.doc);
  },

  startEditing(layer, doc, isNew = false) {
    this.commit(doc);
    const overlay = document.getElementById('overlay');
    const view = app._view;
    const t = layer.text;

    const box = el('textarea.text-edit-box', {
      spellcheck: 'false',
      value: t.content,
    });
    box.value = t.content;
    overlay.appendChild(box);

    this.editing = { layer, doc, box, isNew, beforeContent: t.content };
    layer.visible = false;
    doc.emit('layers');
    doc.invalidate();

    const sync = () => this._syncBox();
    this._unsubView = app.bus.on('view', sync);
    this._syncBox();

    box.addEventListener('input', () => {
      layer.text.content = box.value;
      this._syncBox();
    });
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.cancel(doc);
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.commit(doc);
      }
    });
    box.addEventListener('blur', () => {
      // Give clicks on the options bar a chance to land first.
      setTimeout(() => { if (this.editing && this.editing.box === box) this.commit(doc); }, 140);
    });

    requestAnimationFrame(() => {
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
    app.bus.emit('tool', this);
  },

  _syncBox() {
    const ed = this.editing;
    if (!ed) return;
    const view = app._view;
    const doc = ed.doc;
    const t = ed.layer.text;
    const zoom = doc.view.zoom;
    const p = view.toScreen(t.x, t.y);

    const lines = String(t.content || '').split('\n');
    const probe = ctx2d(ed.layer.canvas);
    probe.font = fontString(t);
    let maxW = 0;
    for (const line of lines) maxW = Math.max(maxW, probe.measureText(line || ' ').width);

    const style = ed.box.style;
    style.left = `${p.x}px`;
    style.top = `${p.y}px`;
    style.transform = `scale(${zoom}) ${doc.view.rotation ? `rotate(${doc.view.rotation}deg)` : ''}`;
    style.transformOrigin = '0 0';
    style.font = fontString(t);
    style.lineHeight = String(t.lineHeight || 1.2);
    style.letterSpacing = `${t.letterSpacing || 0}px`;
    style.color = t.color;
    style.textAlign = t.align;
    style.width = `${Math.max(40, maxW + t.size * 0.6)}px`;
    style.height = `${Math.max(t.size * 1.4, lines.length * t.size * (t.lineHeight || 1.2) + t.size * 0.35)}px`;
    if (t.align === 'center') style.marginLeft = `${-(maxW / 2)}px`;
    else if (t.align === 'right') style.marginLeft = `${-maxW}px`;
    else style.marginLeft = '0px';
  },

  commit(doc) {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    if (this._unsubView) { this._unsubView(); this._unsubView = null; }
    ed.box.remove();

    const layer = ed.layer;
    layer.visible = true;
    layer.text.content = ed.box.value;

    if (!layer.text.content.trim()) {
      // An empty text layer is noise; drop it and its creation entry.
      doc.removeLayer(layer.id);
      if (ed.isNew) doc.history.undo();
      doc.invalidate();
      app.bus.emit('tool', this);
      return;
    }

    layer.name = layer.text.content.split('\n')[0].slice(0, 28) || 'Texto';
    renderTextLayer(layer, doc);
    if (!ed.isNew && ed.beforeContent !== layer.text.content) {
      doc.touch();
    }
    doc.emit('layers');
    doc.invalidate();
    app.bus.emit('tool', this);
  },

  cancel(doc) {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    if (this._unsubView) { this._unsubView(); this._unsubView = null; }
    ed.box.remove();
    ed.layer.visible = true;
    ed.layer.text.content = ed.beforeContent;
    if (ed.isNew) {
      doc.removeLayer(ed.layer.id);
      doc.history.undo();
    } else {
      renderTextLayer(ed.layer, doc);
    }
    doc.emit('layers');
    doc.invalidate();
    app.bus.emit('tool', this);
  },

  drawOverlay(g, { zoom }) {
    const layer = this.editing ? this.editing.layer : activeTextLayer();
    if (!layer) return;
    const b = textBounds(layer);
    if (!b) return;
    g.save();
    g.strokeStyle = 'rgba(143,216,232,.5)';
    g.setLineDash([4 / zoom, 3 / zoom]);
    g.lineWidth = 1 / zoom;
    g.strokeRect(b.x - 2 / zoom, b.y - 2 / zoom, b.w + 4 / zoom, b.h + 4 / zoom);
    g.restore();
  },
};

function activeTextLayer() {
  const doc = app.doc;
  const layer = doc && doc.activeLayer;
  return layer && layer.type === LAYER_TYPES.TEXT ? layer : null;
}

function rasterizeText(doc) {
  if (!doc) return false;
  const layer = doc.activeLayer;
  if (!layer || layer.type !== LAYER_TYPES.TEXT) {
    err('La capa activa no es una capa de texto.');
    return false;
  }
  const before = doc.captureState();
  layer.type = LAYER_TYPES.RASTER;
  layer.text = null;
  doc.history.pushState('Rasterizar texto', before, 'i-text');
  doc.emit('layers');
  doc.invalidate();
  return true;
}

/* ===================================================================== INDEX */

/**
 * Tool registry. The order here is the order of the toolbox grid.
 */

/** Toolbox layout, two per row. */
const TOOL_ORDER = [
  moveTool, rectSelectTool,
  ellipseSelectTool, lassoTool,
  polyLassoTool, wandTool,
  cropTool, transformTool,
  pickerTool, bucketTool,
  gradientTool, brushTool,
  pencilTool, airbrushTool,
  eraserTool, cloneTool,
  healTool, smudgeTool,
  blurTool, dodgeTool,
  shapeTool, textTool,
  zoomTool, handTool,
];

function registerTools() {
  for (const tool of TOOL_ORDER) app.registerTool(tool);
  return TOOL_ORDER;
}

/**
 * Keyboard letters -> tool id, including the Shift-cycled pairs.
 * Photoshop's layout, because that is the one most people already have in
 * their fingers. D and X are reserved for the colour swatches.
 */
const TOOL_KEYS = {
  v: 'move',
  m: 'select-rect',
  'shift+m': 'select-ellipse',
  l: 'lasso',
  'shift+l': 'poly-lasso',
  w: 'wand',
  c: 'crop',
  i: 'picker',
  g: 'gradient',
  'shift+g': 'bucket',
  f: 'bucket',
  b: 'brush',
  n: 'pencil',
  a: 'airbrush',
  e: 'eraser',
  s: 'clone',
  j: 'heal',
  k: 'smudge',
  r: 'blurtool',
  o: 'dodge',
  u: 'shape',
  t: 'text',
  z: 'zoom',
  h: 'hand',
};

/* ================================================================== EXPORTS */

export {
  TOOL_KEYS,
  TOOL_ORDER,
  moveTool,
  rasterizeText,
  registerTools,
  renderTipPreview,
  selectionFromLayerAlpha,
};
