/**
 * GIMPX — Vista, paneles, menús, atajos y arranque
 *
 * Secciones (en orden):
 *   view
 *   toolbox
 *   options-bar
 *   color-panel
 *   navigator
 *   layers-panel
 *   history-panel
 *   statusbar
 *   doctabs
 *   menubar
 *   shortcuts
 *   main
 */

import { COMMANDS, bindView, runCommand } from './commands.js';
import { BLEND_MODES, Doc, LAYER_TYPES, app, clamp, clamp01, createCanvas, ctx2d, debounce, drawScaled, formatBytes, fromHex, histogram, hsvToRgb, isGroup, layerThumbnail, maskThumbnail, parseColor, raf, readFileAsText, rgb, rgbToHsv, toCss, toHex, zoomClamp } from './core.js';
import { FILTER_GROUPS, filtersInGroup, lastFilterName } from './filters.js';
import { api, deserializeDoc, initFileDrop, openFiles, placeAsLayer } from './io.js';
import { TOOL_KEYS, TOOL_ORDER, moveTool, registerTools, renderTipPreview } from './tools.js';
import { clear, closeMenus, el, err, groupedBlendOptions, icon, iconButton, openDialog, openMenu, select as selectCtl, slider, toast } from './ui.js';

/* ====================================================================== VIEW */

/**
 * The viewport: one screen canvas that draws the composited document under a
 * pan/zoom/rotate/flip transform, plus every on-canvas decoration (checker,
 * marching ants, guides, grid, pixel grid, tool overlays, brush cursor).
 *
 * Coordinates
 * -----------
 * The transform is built around the *document centre*, so rotation and flips
 * behave the way a user expects and zoom-to-cursor is a two-line correction:
 *
 *   M = translate(pan) · rotate(θ) · scale(±z, ±z) · translate(-w/2, -h/2)
 *
 * `pan` is where the document's centre lands, in CSS pixels inside the
 * viewport. Tools only ever see document coordinates.
 */

const CHECKER_LIGHT = '#3a4149';
const CHECKER_DARK = '#2b3138';

class View {
  constructor() {
    this.viewport = document.getElementById('viewport');
    this.canvas = document.getElementById('view');
    this.ctx = ctx2d(this.canvas);
    this.rulerH = document.getElementById('ruler-h');
    this.rulerV = document.getElementById('ruler-v');
    this.overlayHost = document.getElementById('overlay');

    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = 0;
    this.h = 0;

    this.antsOffset = 0;
    this.needsDraw = true;
    this.pointer = { x: 0, y: 0, inside: false, screenX: 0, screenY: 0 };
    this.spaceDown = false;
    this.panning = null;
    this.activeGesture = null;
    this.checkerPattern = null;

    this._buildChecker();
    this._bindResize();
    this._bindPointer();
    this._bindWheel();
    this._bindRulers();
    this._loop();
  }

  /* ------------------------------------------------------------- setup -- */

  _buildChecker() {
    const size = app.settings.checkerSize || 8;
    const c = createCanvas(size * 2, size * 2);
    const g = ctx2d(c);
    g.fillStyle = CHECKER_DARK;
    g.fillRect(0, 0, size * 2, size * 2);
    g.fillStyle = CHECKER_LIGHT;
    g.fillRect(0, 0, size, size);
    g.fillRect(size, size, size, size);
    this.checkerPattern = this.ctx.createPattern(c, 'repeat');
  }

  _bindResize() {
    const resize = () => {
      const rect = this.viewport.getBoundingClientRect();
      // A tab that has never been painted measures 0. Accepting that would
      // clamp the canvas to 1x1 and let `fit()` compute a 1% zoom that then
      // sticks, because the document would already be marked as fitted.
      if (rect.width < 2 || rect.height < 2) return;
      this.w = Math.round(rect.width);
      this.h = Math.round(rect.height);
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(this.w * this.dpr);
      this.canvas.height = Math.round(this.h * this.dpr);
      this._sizeRulers();
      const doc = app.doc;
      if (doc && !doc.view.fitted) this.fit();
      this.invalidate();
    };
    this._resize = resize;
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(resize).observe(this.viewport);
    }
    window.addEventListener('resize', resize);
    // Size once, now. ResizeObserver and rAF are both part of the rendering
    // steps, which a browser suspends while the tab is hidden — without this
    // the canvas would stay at its 300x150 default until the tab is shown.
    resize();
    requestAnimationFrame(resize);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) resize();
    });
  }

  _sizeRulers() {
    if (!this.rulerH) return;
    const rh = this.rulerH.getBoundingClientRect();
    const rv = this.rulerV.getBoundingClientRect();
    this.rulerH.width = Math.max(1, Math.round(rh.width * this.dpr));
    this.rulerH.height = Math.max(1, Math.round(rh.height * this.dpr));
    this.rulerV.width = Math.max(1, Math.round(rv.width * this.dpr));
    this.rulerV.height = Math.max(1, Math.round(rv.height * this.dpr));
  }

  invalidate = raf(() => { this.needsDraw = true; });

  /* --------------------------------------------------------- transform -- */

  get doc() { return app.doc; }

  matrix() {
    const doc = this.doc;
    if (!doc) return new DOMMatrix();
    const v = doc.view;
    return new DOMMatrix()
      .translate(v.panX, v.panY)
      .rotate(v.rotation || 0)
      .scale(v.zoom * (v.flipH ? -1 : 1), v.zoom * (v.flipV ? -1 : 1))
      .translate(-doc.width / 2, -doc.height / 2);
  }

  /** Client (page) coordinates -> document coordinates. */
  toDoc(clientX, clientY) {
    const rect = this.viewport.getBoundingClientRect();
    const inv = this.matrix().inverse();
    const p = inv.transformPoint(new DOMPoint(clientX - rect.left, clientY - rect.top));
    return { x: p.x, y: p.y };
  }

  /** Document coordinates -> viewport-local CSS pixels. */
  toScreen(x, y) {
    const p = this.matrix().transformPoint(new DOMPoint(x, y));
    return { x: p.x, y: p.y };
  }

  /** Axis-aligned document region currently visible (for tick ranges). */
  visibleDocRect() {
    const inv = this.matrix().inverse();
    const pts = [
      inv.transformPoint(new DOMPoint(0, 0)),
      inv.transformPoint(new DOMPoint(this.w, 0)),
      inv.transformPoint(new DOMPoint(0, this.h)),
      inv.transformPoint(new DOMPoint(this.w, this.h)),
    ];
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    return {
      x: Math.min(...xs), y: Math.min(...ys),
      w: Math.max(...xs) - Math.min(...xs),
      h: Math.max(...ys) - Math.min(...ys),
    };
  }

  /* ------------------------------------------------------ view control -- */

  fit(padding = 32) {
    const doc = this.doc;
    if (!doc || !this.w) return;
    const z = Math.min((this.w - padding) / doc.width, (this.h - padding) / doc.height);
    doc.view.zoom = zoomClamp(z > 1 ? Math.min(z, 1) : z);
    doc.view.panX = this.w / 2;
    doc.view.panY = this.h / 2;
    doc.view.rotation = 0;
    doc.view.fitted = true;
    this.invalidate();
    app.bus.emit('view', doc.view);
  }

  fillScreen() {
    const doc = this.doc;
    if (!doc || !this.w) return;
    doc.view.zoom = zoomClamp(Math.max(this.w / doc.width, this.h / doc.height));
    doc.view.panX = this.w / 2;
    doc.view.panY = this.h / 2;
    doc.view.fitted = true;
    this.invalidate();
    app.bus.emit('view', doc.view);
  }

  setZoom(z, anchorClientX, anchorClientY) {
    const doc = this.doc;
    if (!doc) return;
    const next = zoomClamp(z);
    if (Math.abs(next - doc.view.zoom) < 1e-6) return;

    const rect = this.viewport.getBoundingClientRect();
    const ax = anchorClientX === undefined ? this.w / 2 : anchorClientX - rect.left;
    const ay = anchorClientY === undefined ? this.h / 2 : anchorClientY - rect.top;

    const before = this.matrix().inverse().transformPoint(new DOMPoint(ax, ay));
    doc.view.zoom = next;
    doc.view.fitted = true;
    const after = this.matrix().transformPoint(before);
    doc.view.panX += ax - after.x;
    doc.view.panY += ay - after.y;

    this.invalidate();
    app.bus.emit('view', doc.view);
  }

  zoomBy(factor, cx, cy) {
    const doc = this.doc;
    if (!doc) return;
    this.setZoom(doc.view.zoom * factor, cx, cy);
  }

  zoomTo100() { this.setZoom(1); }

  panBy(dx, dy) {
    const doc = this.doc;
    if (!doc) return;
    doc.view.panX += dx;
    doc.view.panY += dy;
    this.invalidate();
    app.bus.emit('view', doc.view);
  }

  centerOn(x, y) {
    const doc = this.doc;
    if (!doc) return;
    const p = this.matrix().transformPoint(new DOMPoint(x, y));
    this.panBy(this.w / 2 - p.x, this.h / 2 - p.y);
  }

  rotate(deg) {
    const doc = this.doc;
    if (!doc) return;
    doc.view.rotation = (doc.view.rotation + deg) % 360;
    this.invalidate();
    app.bus.emit('view', doc.view);
  }

  resetRotation() {
    const doc = this.doc;
    if (!doc) return;
    doc.view.rotation = 0;
    this.invalidate();
    app.bus.emit('view', doc.view);
  }

  /* ------------------------------------------------------------ events -- */

  _toolEvent(e) {
    const p = this.toDoc(e.clientX, e.clientY);
    return {
      x: p.x,
      y: p.y,
      ix: Math.floor(p.x),
      iy: Math.floor(p.y),
      clientX: e.clientX,
      clientY: e.clientY,
      pressure: e.pressure && e.pressure > 0 && e.pointerType !== 'mouse' ? e.pressure : 1,
      pointerType: e.pointerType,
      buttons: e.buttons,
      button: e.button,
      shift: e.shiftKey,
      alt: e.altKey,
      ctrl: e.ctrlKey,
      meta: e.metaKey,
      native: e,
      view: this,
    };
  }

  _bindPointer() {
    const vp = this.viewport;

    vp.addEventListener('pointerdown', (e) => {
      vp.focus({ preventScroll: true });
      const doc = this.doc;
      if (!doc) return;

      // Middle button or space = pan, regardless of the active tool.
      if (e.button === 1 || (this.spaceDown && e.button === 0)) {
        e.preventDefault();
        vp.setPointerCapture(e.pointerId);
        this.panning = { x: e.clientX, y: e.clientY };
        vp.dataset.cursor = 'grabbing';
        return;
      }
      if (e.button === 2) return; // context menu handled separately

      const tool = app.tool;
      if (!tool) return;
      vp.setPointerCapture(e.pointerId);
      this.activeGesture = { pointerId: e.pointerId, tool };
      const ev = this._toolEvent(e);
      this.pointer = { x: ev.x, y: ev.y, inside: true, screenX: e.clientX, screenY: e.clientY };
      if (tool.onDown) tool.onDown(ev, doc, app);
      this.invalidate();
    });

    vp.addEventListener('pointermove', (e) => {
      const doc = this.doc;
      if (this.panning) {
        this.panBy(e.clientX - this.panning.x, e.clientY - this.panning.y);
        this.panning = { x: e.clientX, y: e.clientY };
        return;
      }
      if (!doc) return;
      const ev = this._toolEvent(e);
      this.pointer = { x: ev.x, y: ev.y, inside: true, screenX: e.clientX, screenY: e.clientY };
      app.bus.emit('pointer', this.pointer);

      const gesture = this.activeGesture;
      if (gesture && gesture.pointerId === e.pointerId) {
        if (gesture.tool.onMove) gesture.tool.onMove(ev, doc, app);
      } else {
        const tool = app.tool;
        if (tool && tool.onHover) tool.onHover(ev, doc, app);
      }
      this.invalidate();
    });

    const endGesture = (e) => {
      const doc = this.doc;
      if (this.panning) {
        this.panning = null;
        this._applyToolCursor();
        return;
      }
      const gesture = this.activeGesture;
      if (!gesture || (e.pointerId !== undefined && gesture.pointerId !== e.pointerId)) return;
      this.activeGesture = null;
      if (doc && gesture.tool.onUp) gesture.tool.onUp(this._toolEvent(e), doc, app);
      this.invalidate();
    };

    vp.addEventListener('pointerup', endGesture);
    vp.addEventListener('pointercancel', endGesture);

    vp.addEventListener('pointerleave', () => {
      this.pointer.inside = false;
      this.invalidate();
      app.bus.emit('pointer', this.pointer);
    });
    vp.addEventListener('pointerenter', () => {
      this.pointer.inside = true;
    });

    vp.addEventListener('contextmenu', (e) => e.preventDefault());

    vp.addEventListener('dblclick', (e) => {
      const tool = app.tool;
      const doc = this.doc;
      if (tool && tool.onDoubleClick && doc) {
        tool.onDoubleClick(this._toolEvent(e), doc, app);
        this.invalidate();
      }
    });
  }

  _bindWheel() {
    this.viewport.addEventListener('wheel', (e) => {
      const doc = this.doc;
      if (!doc) return;
      e.preventDefault();
      if (e.shiftKey) {
        this.panBy(-e.deltaY * 0.7, 0);
      } else if (e.altKey) {
        this.panBy(0, -e.deltaY * 0.7);
      } else {
        // Trackpads emit many small deltas; normalise so both feel the same.
        const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        const factor = Math.exp(-step * 0.0022);
        this.zoomBy(factor, e.clientX, e.clientY);
      }
    }, { passive: false });
  }

  _bindRulers() {
    const startGuide = (axis) => (e) => {
      const doc = this.doc;
      if (!doc) return;
      e.preventDefault();
      const move = (ev) => {
        const p = this.toDoc(ev.clientX, ev.clientY);
        this._pendingGuide = { axis, pos: axis === 'h' ? p.y : p.x };
        this.invalidate();
      };
      const up = (ev) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        const p = this.toDoc(ev.clientX, ev.clientY);
        const pos = Math.round(axis === 'h' ? p.y : p.x);
        const limit = axis === 'h' ? doc.height : doc.width;
        if (pos >= 0 && pos <= limit) {
          doc.guides[axis].push(pos);
          app.status(`Guía ${axis === 'h' ? 'horizontal' : 'vertical'} en ${pos} px`);
        }
        this._pendingGuide = null;
        this.invalidate();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    if (this.rulerH) this.rulerH.addEventListener('pointerdown', startGuide('h'));
    if (this.rulerV) this.rulerV.addEventListener('pointerdown', startGuide('v'));

    const corner = document.getElementById('ruler-corner');
    if (corner) {
      corner.addEventListener('click', () => {
        app.set('showRulers', !app.settings.showRulers);
        document.body.classList.toggle('no-rulers', !app.settings.showRulers);
        requestAnimationFrame(() => this._resize());
      });
    }
  }

  setSpace(down) {
    if (this.spaceDown === down) return;
    this.spaceDown = down;
    this._applyToolCursor();
  }

  _applyToolCursor() {
    const tool = app.tool;
    if (this.spaceDown) this.viewport.dataset.cursor = 'grab';
    else if (tool && tool.cursor) {
      this.viewport.dataset.cursor = typeof tool.cursor === 'function' ? tool.cursor(app) : tool.cursor;
    } else this.viewport.dataset.cursor = 'default';
  }

  /* ------------------------------------------------------------- draw --- */

  _loop() {
    const tick = () => {
      const doc = this.doc;
      if (doc) {
        if (doc.dirty) { doc.render(); this.needsDraw = true; }
        if (doc.selection.active) {
          this.antsOffset = (this.antsOffset + 0.35) % 8;
          this.needsDraw = true;
        }
      }
      if (this.needsDraw) {
        this.needsDraw = false;
        this.draw();
        this.drawRulers();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  draw() {
    const g = this.ctx;
    const doc = this.doc;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);

    if (!doc) {
      this._drawEmptyState(g);
      return;
    }

    const m = this.matrix();
    const dpr = this.dpr;

    // ---- checkerboard, in screen space but clipped to the document quad ----
    g.save();
    g.scale(dpr, dpr);
    g.beginPath();
    const corners = [[0, 0], [doc.width, 0], [doc.width, doc.height], [0, doc.height]]
      .map(([x, y]) => m.transformPoint(new DOMPoint(x, y)));
    g.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < corners.length; i++) g.lineTo(corners[i].x, corners[i].y);
    g.closePath();
    g.save();
    g.clip();
    g.fillStyle = this.checkerPattern || '#333';
    g.fillRect(0, 0, this.w, this.h);
    g.restore();
    // canvas border
    g.strokeStyle = 'rgba(0,0,0,.85)';
    g.lineWidth = 1;
    g.stroke();
    g.restore();

    // ---- the image itself ----
    g.save();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const t = m;
    g.transform(t.a, t.b, t.c, t.d, t.e, t.f);
    const zoom = doc.view.zoom;
    g.imageSmoothingEnabled = zoom < 1 ? app.settings.highQualityZoom : zoom < 2;
    g.imageSmoothingQuality = 'high';
    g.drawImage(doc.canvas, 0, 0);
    g.imageSmoothingEnabled = true;

    // ---- decorations that live in document space ----
    this._drawGrid(g, doc);
    this._drawGuides(g, doc);
    this._drawAnts(g, doc);
    const tool = app.tool;
    if (tool && tool.drawOverlay) {
      g.save();
      tool.drawOverlay(g, { doc, view: this, zoom, app });
      g.restore();
    }
    g.restore();

    // ---- screen-space decorations ----
    g.save();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._drawBrushCursor(g, doc);
    g.restore();
  }

  _drawEmptyState(g) {
    g.save();
    g.scale(this.dpr, this.dpr);
    g.fillStyle = '#0d1013';
    g.fillRect(0, 0, this.w, this.h);
    g.fillStyle = '#4a555f';
    g.font = '13px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText('Sin documento — Archivo ▸ Nuevo (Ctrl+N) o arrastra una imagen aquí', this.w / 2, this.h / 2);
    g.restore();
  }

  _drawGrid(g, doc) {
    if (!app.settings.showGrid || !doc.grid.size) return;
    const zoom = doc.view.zoom;
    const step = doc.grid.size;
    if (step * zoom < 4) return;
    const sub = Math.max(1, doc.grid.subdiv | 0);

    g.save();
    g.lineWidth = 1 / zoom;
    for (let i = 0, x = 0; x <= doc.width; i++, x = i * (step / sub)) {
      const major = i % sub === 0;
      g.strokeStyle = major ? 'rgba(143,216,232,.32)' : 'rgba(143,216,232,.13)';
      if (!major && step * zoom / sub < 7) continue;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, doc.height);
      g.stroke();
    }
    for (let i = 0, y = 0; y <= doc.height; i++, y = i * (step / sub)) {
      const major = i % sub === 0;
      g.strokeStyle = major ? 'rgba(143,216,232,.32)' : 'rgba(143,216,232,.13)';
      if (!major && step * zoom / sub < 7) continue;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(doc.width, y);
      g.stroke();
    }
    g.restore();

    // pixel grid at extreme zoom
    if (zoom * 100 >= app.settings.pixelGridAt) {
      const vis = this.visibleDocRect();
      const x0 = Math.max(0, Math.floor(vis.x));
      const x1 = Math.min(doc.width, Math.ceil(vis.x + vis.w));
      const y0 = Math.max(0, Math.floor(vis.y));
      const y1 = Math.min(doc.height, Math.ceil(vis.y + vis.h));
      g.save();
      g.strokeStyle = 'rgba(255,255,255,.09)';
      g.lineWidth = 1 / zoom;
      g.beginPath();
      for (let x = x0; x <= x1; x++) { g.moveTo(x, y0); g.lineTo(x, y1); }
      for (let y = y0; y <= y1; y++) { g.moveTo(x0, y); g.lineTo(x1, y); }
      g.stroke();
      g.restore();
    }
  }

  _drawGuides(g, doc) {
    if (!app.settings.showGuides) return;
    const zoom = doc.view.zoom;
    g.save();
    g.lineWidth = 1 / zoom;
    g.strokeStyle = 'rgba(90,180,255,.85)';
    g.setLineDash([]);
    for (const y of doc.guides.h) {
      g.beginPath(); g.moveTo(-9999, y + 0.5 / zoom); g.lineTo(doc.width + 9999, y + 0.5 / zoom); g.stroke();
    }
    for (const x of doc.guides.v) {
      g.beginPath(); g.moveTo(x + 0.5 / zoom, -9999); g.lineTo(x + 0.5 / zoom, doc.height + 9999); g.stroke();
    }
    if (this._pendingGuide) {
      g.strokeStyle = 'rgba(255,200,90,.9)';
      const p = this._pendingGuide;
      g.beginPath();
      if (p.axis === 'h') { g.moveTo(-9999, p.pos); g.lineTo(doc.width + 9999, p.pos); }
      else { g.moveTo(p.pos, -9999); g.lineTo(p.pos, doc.height + 9999); }
      g.stroke();
    }
    g.restore();
  }

  /**
   * Marching ants.
   *
   * The outline is a set of independent one-pixel segments, and `setLineDash`
   * restarts its pattern at every subpath — so a dashed stroke would blink the
   * whole selection on and off instead of marching. Stroking with a scrolling
   * black/white striped pattern is immune to that, and it stays legible over
   * any image because both colours are always present.
   */
  _antsPattern() {
    if (!this._ants) {
      const size = 8;
      const c = createCanvas(size, size);
      const g = ctx2d(c);
      g.fillStyle = '#000';
      g.fillRect(0, 0, size, size);
      g.fillStyle = '#fff';
      g.beginPath();
      for (let i = -size; i <= size; i += size) {
        g.moveTo(i, 0);
        g.lineTo(i + size / 2, 0);
        g.lineTo(i + size, size);
        g.lineTo(i + size / 2, size);
      }
      g.fill();
      this._ants = this.ctx.createPattern(c, 'repeat');
    }
    return this._ants;
  }

  _drawAnts(g, doc) {
    const sel = doc.selection;
    if (!sel.active) return;
    const path = sel.outlinePath();
    if (!path) return;
    const zoom = doc.view.zoom;
    const pattern = this._antsPattern();
    g.save();
    g.setLineDash([]);
    g.lineWidth = 1 / zoom;
    if (pattern && pattern.setTransform) {
      // Counter-scale so the stripes stay 8 screen pixels at any zoom.
      pattern.setTransform(new DOMMatrix().scale(1 / zoom).translate(this.antsOffset * 2, 0));
      g.strokeStyle = pattern;
      g.stroke(path);
    } else {
      g.strokeStyle = 'rgba(0,0,0,.9)';
      g.stroke(path);
      g.setLineDash([4 / zoom, 4 / zoom]);
      g.strokeStyle = '#fff';
      g.stroke(path);
    }
    g.restore();
  }

  _drawBrushCursor(g, doc) {
    const tool = app.tool;
    if (!tool || !this.pointer.inside || this.panning) return;
    if (!app.settings.brushCursor || !tool.usesBrushCursor) return;
    const opts = app.opts();
    const size = (opts.size || 1) * doc.view.zoom;
    if (size < 3 || size > Math.max(this.w, this.h) * 2) return;
    const p = this.toScreen(this.pointer.x, this.pointer.y);
    g.save();
    g.lineWidth = 1;
    g.strokeStyle = 'rgba(0,0,0,.85)';
    g.beginPath();
    g.arc(p.x, p.y, size / 2 + 0.5, 0, Math.PI * 2);
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.9)';
    g.beginPath();
    g.arc(p.x, p.y, size / 2 - 0.5, 0, Math.PI * 2);
    g.stroke();
    g.restore();
  }

  /* ------------------------------------------------------------ rulers -- */

  drawRulers() {
    if (!this.rulerH || !app.settings.showRulers) return;
    const doc = this.doc;
    const dpr = this.dpr;

    for (const [canvas, axis] of [[this.rulerH, 'x'], [this.rulerV, 'y']]) {
      const g = ctx2d(canvas);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.scale(dpr, dpr);
      const cw = canvas.width / dpr;
      const ch = canvas.height / dpr;
      g.fillStyle = '#171c21';
      g.fillRect(0, 0, cw, ch);
      if (!doc) continue;

      const vis = this.visibleDocRect();
      const zoom = doc.view.zoom;
      const stepDoc = niceStep(80 / zoom);
      const from = Math.floor((axis === 'x' ? vis.x : vis.y) / stepDoc) * stepDoc;
      const to = (axis === 'x' ? vis.x + vis.w : vis.y + vis.h);

      g.strokeStyle = '#4a555f';
      g.fillStyle = '#8fa0ac';
      g.font = '9px ui-monospace, monospace';
      g.lineWidth = 1;
      g.textBaseline = 'top';

      for (let v = from; v <= to; v += stepDoc) {
        const p = axis === 'x' ? this.toScreen(v, 0) : this.toScreen(0, v);
        const pos = Math.round(axis === 'x' ? p.x : p.y) + 0.5;
        if (pos < -20 || pos > (axis === 'x' ? cw : ch) + 20) continue;
        g.beginPath();
        if (axis === 'x') { g.moveTo(pos, ch * 0.45); g.lineTo(pos, ch); }
        else { g.moveTo(cw * 0.45, pos); g.lineTo(cw, pos); }
        g.stroke();

        const label = String(Math.round(v));
        if (axis === 'x') g.fillText(label, pos + 2, 1);
        else {
          g.save();
          g.translate(1, pos + 2);
          g.rotate(Math.PI / 2);
          g.fillText(label, 0, -1);
          g.restore();
        }

        // minor ticks
        g.strokeStyle = '#333c45';
        for (let k = 1; k < 5; k++) {
          const mv = v + (stepDoc / 5) * k;
          const mp = axis === 'x' ? this.toScreen(mv, 0) : this.toScreen(0, mv);
          const mpos = Math.round(axis === 'x' ? mp.x : mp.y) + 0.5;
          g.beginPath();
          if (axis === 'x') { g.moveTo(mpos, ch * 0.72); g.lineTo(mpos, ch); }
          else { g.moveTo(cw * 0.72, mpos); g.lineTo(cw, mpos); }
          g.stroke();
        }
        g.strokeStyle = '#4a555f';
      }

      // pointer marker
      if (this.pointer.inside) {
        const p = axis === 'x' ? this.toScreen(this.pointer.x, 0) : this.toScreen(0, this.pointer.y);
        const pos = Math.round(axis === 'x' ? p.x : p.y) + 0.5;
        g.strokeStyle = 'rgba(143,216,232,.9)';
        g.beginPath();
        if (axis === 'x') { g.moveTo(pos, 0); g.lineTo(pos, ch); }
        else { g.moveTo(0, pos); g.lineTo(cw, pos); }
        g.stroke();
      }
    }
  }
}

/** 1, 2, 5, 10, 20, 50 … — ruler steps that read cleanly at any zoom. */
function niceStep(target) {
  const pow = 10 ** Math.floor(Math.log10(Math.max(1e-6, target)));
  const n = target / pow;
  const mult = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return Math.max(1, mult * pow);
}

/* =================================================================== TOOLBOX */

/** Tool grid, foreground/background swatches and the live brush tip preview. */

function initToolbox() {
  const grid = document.getElementById('tool-grid');
  const fg = document.getElementById('swatch-fg');
  const bg = document.getElementById('swatch-bg');
  const preview = document.getElementById('brush-preview');

  clear(grid);
  for (const tool of TOOL_ORDER) {
    const btn = el('button.tool-btn', {
      title: `${tool.name}${tool.shortcut ? `  (${tool.shortcut})` : ''}`,
      dataset: { tool: tool.id },
      onclick: () => app.setTool(tool.id),
    }, [icon(tool.icon)]);
    grid.appendChild(btn);
  }

  const syncTool = () => {
    grid.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === app.toolId);
    });
  };

  const syncColors = () => {
    fg.style.background = toCss(app.fg);
    bg.style.background = toCss(app.bg);
    fg.title = `Color frontal ${toHex(app.fg)} — clic para elegir`;
    bg.title = `Color de fondo ${toHex(app.bg)} — clic para elegir`;
  };

  const tipCanvas = el('canvas', { width: 44, height: 44 });
  preview.appendChild(tipCanvas);
  const syncBrush = () => {
    const opts = app.opts();
    if (!('size' in opts)) {
      tipCanvas.getContext('2d').clearRect(0, 0, 44, 44);
      preview.title = 'Sin punta de pincel para esta herramienta';
      return;
    }
    renderTipPreview(tipCanvas, opts, 40);
    preview.title = `${Math.round(opts.size)} px · dureza ${Math.round((opts.hardness ?? 1) * 100)} %`;
  };

  fg.addEventListener('click', () => openColorDialog('fg'));
  bg.addEventListener('click', () => openColorDialog('bg'));
  document.getElementById('swatch-swap').addEventListener('click', () => app.swapColors());
  document.getElementById('swatch-reset').addEventListener('click', () => app.resetColors());

  app.bus.on('tool', () => { syncTool(); syncBrush(); });
  app.bus.on('color', syncColors);
  app.bus.on('brush', syncBrush);
  app.bus.on('toolopt', syncBrush);

  syncTool();
  syncColors();
  syncBrush();
}

/* =============================================================== OPTIONS-BAR */

/**
 * The contextual options bar. Rebuilt whenever the active tool changes or the
 * tool itself asks for a refresh (e.g. the shape tool showing a radius slider
 * only for rounded rectangles).
 */

function initOptionsBar() {
  const bar = document.getElementById('optionsbar');

  const render = () => {
    clear(bar);
    const tool = app.tool;
    if (!tool) return;

    bar.appendChild(el('div.opt-title', {}, [icon(tool.icon, 'ico--sm'), tool.name]));
    if (!tool.options) return;
    let nodes;
    try {
      nodes = tool.options.call(tool, app) || [];
    } catch (error) {
      console.error(`[options:${tool.id}]`, error);
      return;
    }
    for (const node of nodes) if (node) bar.appendChild(node);
  };

  app.bus.on('tool', render);
  app.bus.on('doc', render);
  render();
  return { render };
}

/* =============================================================== COLOR-PANEL */

/**
 * Colour dock: HSV picker, palettes and gradient presets.
 */

/* ----------------------------------------------------------- SV picker --- */

function buildPicker({ initial, onChange, planeW = 128, planeH = 108, withAlpha = true }) {
  let color = { ...initial };
  let hsv = rgbToHsv(color);

  const plane = el('canvas#sv-plane', { width: planeW * 2, height: planeH * 2 });
  plane.style.width = `${planeW}px`;
  plane.style.height = `${planeH}px`;
  const hue = el('canvas#hue-strip', { width: 30, height: planeH * 2 });
  hue.style.width = '15px';
  hue.style.height = `${planeH}px`;
  const alpha = el('canvas#alpha-strip', { width: 30, height: planeH * 2 });
  alpha.style.width = '15px';
  alpha.style.height = `${planeH}px`;

  const fields = {};
  const hex = el('input', { type: 'text', value: toHex(color), spellcheck: 'false' });

  function drawPlane() {
    const g = ctx2d(plane);
    const { width: w, height: h } = plane;
    const base = hsvToRgb(hsv.h, 1, 1);
    g.fillStyle = toCss(base);
    g.fillRect(0, 0, w, h);
    const white = g.createLinearGradient(0, 0, w, 0);
    white.addColorStop(0, 'rgba(255,255,255,1)');
    white.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = white;
    g.fillRect(0, 0, w, h);
    const black = g.createLinearGradient(0, 0, 0, h);
    black.addColorStop(0, 'rgba(0,0,0,0)');
    black.addColorStop(1, 'rgba(0,0,0,1)');
    g.fillStyle = black;
    g.fillRect(0, 0, w, h);

    const cx = hsv.s * w;
    const cy = (1 - hsv.v) * h;
    g.strokeStyle = 'rgba(0,0,0,.85)';
    g.lineWidth = 3;
    g.beginPath(); g.arc(cx, cy, 9, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.beginPath(); g.arc(cx, cy, 9, 0, Math.PI * 2); g.stroke();
  }

  function drawHue() {
    const g = ctx2d(hue);
    const { width: w, height: h } = hue;
    const grad = g.createLinearGradient(0, 0, 0, h);
    for (let i = 0; i <= 6; i++) grad.addColorStop(i / 6, toCss(hsvToRgb(i * 60, 1, 1)));
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    const y = (hsv.h / 360) * h;
    g.fillStyle = '#fff';
    g.strokeStyle = 'rgba(0,0,0,.8)';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, y - 5); g.lineTo(w, y - 5); g.lineTo(w, y + 5); g.lineTo(0, y + 5); g.closePath();
    g.globalAlpha = .001; g.fill(); g.globalAlpha = 1;
    g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
    g.strokeStyle = '#fff'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
  }

  function drawAlpha() {
    const g = ctx2d(alpha);
    const { width: w, height: h } = alpha;
    // checkerboard behind so partial alpha is legible
    const cell = 8;
    for (let y = 0; y < h; y += cell) {
      for (let x = 0; x < w; x += cell) {
        g.fillStyle = ((x / cell + y / cell) & 1) ? '#2b3138' : '#3a4149';
        g.fillRect(x, y, cell, cell);
      }
    }
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, `rgba(${color.r},${color.g},${color.b},1)`);
    grad.addColorStop(1, `rgba(${color.r},${color.g},${color.b},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    const y = (1 - color.a) * h;
    g.strokeStyle = 'rgba(0,0,0,.8)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
    g.strokeStyle = '#fff'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
  }

  function syncFields(skipHex) {
    if (fields.r) {
      fields.r.value = color.r;
      fields.g.value = color.g;
      fields.b.value = color.b;
      fields.h.value = Math.round(hsv.h);
      fields.s.value = Math.round(hsv.s * 100);
      fields.v.value = Math.round(hsv.v * 100);
    }
    if (!skipHex) hex.value = toHex(color);
  }

  function emit() {
    drawPlane(); drawHue(); drawAlpha();
    if (onChange) onChange(color);
  }

  function setColor(next, keepHsv) {
    color = { ...next };
    if (!keepHsv) {
      const h = rgbToHsv(color);
      // Preserve hue when the colour goes fully grey, or the strip jumps to 0.
      hsv = { h: h.s === 0 ? hsv.h : h.h, s: h.s, v: h.v };
    }
    syncFields();
    emit();
  }

  function dragOn(canvas, handler) {
    const run = (e) => {
      const r = canvas.getBoundingClientRect();
      handler(clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height));
    };
    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      run(e);
      const move = (ev) => run(ev);
      const up = () => {
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
    });
  }

  dragOn(plane, (x, y) => {
    hsv.s = x;
    hsv.v = 1 - y;
    color = hsvToRgb(hsv.h, hsv.s, hsv.v, color.a);
    syncFields();
    emit();
  });
  dragOn(hue, (x, y) => {
    hsv.h = y * 360;
    color = hsvToRgb(hsv.h, hsv.s, hsv.v, color.a);
    syncFields();
    emit();
  });
  dragOn(alpha, (x, y) => {
    color.a = 1 - y;
    syncFields();
    emit();
  });

  const numField = (key, label, max, fromFields) => {
    const input = el('input', { type: 'number', min: 0, max, value: 0 });
    input.addEventListener('input', () => {
      const v = clamp(parseFloat(input.value) || 0, 0, max);
      fromFields(v);
      syncFields(false);
      emit();
    });
    fields[key] = input;
    return el('div.field', {}, [el('span.lbl', { text: label }), input]);
  };

  const rgbRow = el('div.color-fields', {}, [
    numField('r', 'R', 255, (v) => { color = rgb(v, color.g, color.b, color.a); hsv = rgbToHsv(color); }),
    numField('g', 'G', 255, (v) => { color = rgb(color.r, v, color.b, color.a); hsv = rgbToHsv(color); }),
    numField('b', 'B', 255, (v) => { color = rgb(color.r, color.g, v, color.a); hsv = rgbToHsv(color); }),
  ]);
  const hsvRow = el('div.color-fields', {}, [
    numField('h', 'H', 360, (v) => { hsv.h = v; color = hsvToRgb(hsv.h, hsv.s, hsv.v, color.a); }),
    numField('s', 'S', 100, (v) => { hsv.s = v / 100; color = hsvToRgb(hsv.h, hsv.s, hsv.v, color.a); }),
    numField('v', 'V', 100, (v) => { hsv.v = v / 100; color = hsvToRgb(hsv.h, hsv.s, hsv.v, color.a); }),
  ]);

  hex.addEventListener('input', () => {
    const parsed = fromHex(hex.value);
    if (parsed) {
      parsed.a = color.a;
      setColor(parsed);
      syncFields(true);
    }
  });

  const root = el('div', {}, [
    el('div.picker-wrap', {}, [plane, hue, withAlpha ? alpha : null]),
    rgbRow,
    hsvRow,
    el('div.hex-row', {}, [el('span.lbl', { text: 'HEX' }), hex]),
  ]);

  syncFields();
  emit();

  return {
    root,
    setColor,
    getColor: () => ({ ...color }),
  };
}

/* -------------------------------------------------------------- panel ---- */

function initColorPanel() {
  const host = document.getElementById('panel-color');
  const tabsHost = document.querySelector('[data-tabs="color"]');
  let tab = 'picker';
  let picker = null;
  let editing = 'fg';

  tabsHost.addEventListener('click', (e) => {
    const btn = e.target.closest('.dock-tab');
    if (!btn) return;
    tab = btn.dataset.tab;
    tabsHost.querySelectorAll('.dock-tab').forEach((b) => b.classList.toggle('active', b === btn));
    render();
  });

  function render() {
    clear(host);
    if (tab === 'picker') renderPicker();
    else if (tab === 'swatches') renderSwatches();
    else renderGradients();
  }

  function renderPicker() {
    const targetRow = el('div.seg', { style: { marginBottom: '7px' } }, [
      el('button', {
        text: 'Frente', class: editing === 'fg' ? 'active' : '',
        onclick: () => { editing = 'fg'; render(); },
      }),
      el('button', {
        text: 'Fondo', class: editing === 'bg' ? 'active' : '',
        onclick: () => { editing = 'bg'; render(); },
      }),
    ]);
    host.appendChild(targetRow);

    picker = buildPicker({
      initial: editing === 'fg' ? app.fg : app.bg,
      onChange: (c) => {
        if (editing === 'fg') app.fg = c; else app.bg = c;
        app.bus.emit('color', { fg: app.fg, bg: app.bg });
      },
    });
    host.appendChild(picker.root);

    if (app.recentColors.length) {
      host.appendChild(el('div.form-title', { text: 'Recientes' }));
      host.appendChild(swatchGrid(app.recentColors));
    }
  }

  function renderSwatches() {
    if (!app.palettes.length) {
      host.appendChild(el('div.list-empty', { text: 'Cargando paletas…' }));
      return;
    }
    for (const palette of app.palettes) {
      host.appendChild(el('div.form-title', { text: palette.name }));
      host.appendChild(swatchGrid(palette.colors));
    }
    host.appendChild(el('div.form-title', { text: 'Recientes' }));
    host.appendChild(swatchGrid(app.recentColors.length ? app.recentColors : ['#000000', '#ffffff']));
  }

  function renderGradients() {
    const list = el('div.gradient-list');
    for (const gr of app.gradients) {
      const swatch = el('div.gradient-swatch');
      swatch.style.background = gradientCss(gr);
      const item = el(`div.gradient-item${gr.id === app.activeGradient ? '.active' : ''}`, {
        onclick: () => {
          app.activeGradient = gr.id;
          app.saveSettings();
          render();
          toast(`Degradado: ${gr.name}`);
        },
      }, [swatch, el('span', { text: gr.name })]);
      list.appendChild(item);
    }
    host.appendChild(list);
    host.appendChild(el('div.form-note', {
      text: 'El degradado activo lo usan la herramienta Degradado y el bote de pintura.',
    }));
  }

  function swatchGrid(colors) {
    const grid = el('div.swatch-grid');
    for (const hexColor of colors) {
      const cell = el('button.swatch-cell', {
        title: `${hexColor} — clic: frente · Alt+clic: fondo`,
        style: { background: hexColor },
        onclick: (e) => {
          if (e.altKey) app.setBg(hexColor); else app.setFg(hexColor);
          if (picker) picker.setColor(parseColor(editing === 'fg' ? app.fg : app.bg));
        },
      });
      grid.appendChild(cell);
    }
    return grid;
  }

  app.bus.on('color', () => {
    if (tab === 'picker' && picker) {
      const current = editing === 'fg' ? app.fg : app.bg;
      const shown = picker.getColor();
      if (toHex(shown) !== toHex(current) || Math.abs(shown.a - current.a) > 0.004) {
        picker.setColor(current);
      }
    }
  });
  app.bus.on('palettes', render);

  render();
  return { render };
}

function gradientCss(gr) {
  const stops = gr.stops || (gr.id === 'fg-transparent'
    ? [{ at: 0, color: toCss(app.fg) }, { at: 1, color: `rgba(${app.fg.r},${app.fg.g},${app.fg.b},0)` }]
    : [{ at: 0, color: toCss(app.fg) }, { at: 1, color: toCss(app.bg) }]);
  return `linear-gradient(90deg, ${stops.map((s) => `${s.color} ${Math.round(s.at * 100)}%`).join(', ')})`;
}

/* ------------------------------------------------------- modal picker ---- */

function openColorDialog(target = 'fg') {
  const initial = target === 'fg' ? app.fg : app.bg;
  let picked = { ...initial };
  let picker;

  openDialog({
    title: target === 'fg' ? 'Color frontal' : 'Color de fondo',
    size: 'sm',
    body: () => {
      picker = buildPicker({
        initial,
        planeW: 240,
        planeH: 180,
        onChange: (c) => { picked = c; },
      });
      const quick = el('div.swatch-grid', { style: { marginTop: '10px' } });
      const base = ['#000000', '#ffffff', '#ff0000', '#ff8000', '#ffff00', '#00ff00',
        '#00ffff', '#0080ff', '#0000ff', '#8000ff', '#ff00ff', '#808080'];
      for (const c of base) {
        quick.appendChild(el('button.swatch-cell', {
          style: { background: c },
          onclick: () => picker.setColor(fromHex(c)),
        }));
      }
      return el('div', {}, [picker.root, el('div.form-title', { text: 'Rápidos' }), quick]);
    },
    buttons: [
      { label: 'Cancelar', value: null },
      {
        label: 'Aceptar',
        variant: 'primary',
        action: () => {
          if (target === 'fg') app.setFg(picked); else app.setBg(picked);
          return picked;
        },
      },
    ],
  });
}

/* ================================================================= NAVIGATOR */

/**
 * Navigator dock: thumbnail + viewport rectangle, histogram, and a 3×3 tiling
 * preview (the fastest way to spot a seam while working on a texture).
 */

function initNavigator(view) {
  const host = document.getElementById('panel-nav');
  const tabsHost = document.querySelector('[data-tabs="nav"]');
  let tab = 'navigator';

  tabsHost.addEventListener('click', (e) => {
    const btn = e.target.closest('.dock-tab');
    if (!btn) return;
    tab = btn.dataset.tab;
    tabsHost.querySelectorAll('.dock-tab').forEach((b) => b.classList.toggle('active', b === btn));
    build();
  });

  let refresh = () => {};

  function build() {
    clear(host);
    refresh = () => {};
    const doc = app.doc;
    if (!doc) {
      host.appendChild(el('div.list-empty', { text: 'Sin documento' }));
      return;
    }
    if (tab === 'navigator') buildNavigator(doc);
    else if (tab === 'histogram') buildHistogram(doc);
    else buildTile(doc);
  }

  /* ------------------------------------------------------------ navigator */

  function buildNavigator(doc) {
    const wrap = el('div.nav-preview');
    const canvas = el('canvas');
    const rect = el('div.nav-view-rect');
    wrap.appendChild(canvas);
    wrap.appendChild(rect);

    const zoomRow = el('div.nav-zoom');
    const range = el('input', { type: 'range', min: 0, max: 1000, step: 1, value: 500 });
    const label = el('span.val', { text: '100 %' });
    zoomRow.appendChild(el('button.icon-btn', { title: 'Alejar', onclick: () => view.zoomBy(1 / 1.25) }, ['−']));
    zoomRow.appendChild(range);
    zoomRow.appendChild(el('button.icon-btn', { title: 'Acercar', onclick: () => view.zoomBy(1.25) }, ['+']));
    zoomRow.appendChild(label);

    // Log scale: 0.01x .. 64x mapped onto the slider.
    const toSlider = (z) => ((Math.log2(z) + 6.64) / 12.64) * 1000;
    const fromSlider = (v) => 2 ** ((v / 1000) * 12.64 - 6.64);
    range.addEventListener('input', () => view.setZoom(fromSlider(+range.value)));

    host.appendChild(wrap);
    host.appendChild(zoomRow);
    host.appendChild(el('div.form-note', {
      text: 'Arrastra dentro de la miniatura para desplazar la vista.',
      style: { marginTop: '6px' },
    }));

    const drawThumb = () => {
      const d = app.doc;
      if (!d) return;
      const box = wrap.getBoundingClientRect();
      const cw = Math.max(1, Math.round(box.width));
      const ch = Math.max(1, Math.round(box.height));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      const g = ctx2d(canvas);
      g.clearRect(0, 0, cw, ch);
      const scale = Math.min(cw / d.width, ch / d.height);
      const dw = d.width * scale;
      const dh = d.height * scale;
      const ox = (cw - dw) / 2;
      const oy = (ch - dh) / 2;
      g.fillStyle = '#12161a';
      g.fillRect(ox, oy, dw, dh);
      d.render();
      drawScaledInto(g, d.canvas, ox, oy, dw, dh);

      // viewport rectangle
      const inv = view.matrix().inverse();
      const corners = [
        inv.transformPoint(new DOMPoint(0, 0)),
        inv.transformPoint(new DOMPoint(view.w, 0)),
        inv.transformPoint(new DOMPoint(view.w, view.h)),
        inv.transformPoint(new DOMPoint(0, view.h)),
      ];
      const xs = corners.map((p) => p.x);
      const ys = corners.map((p) => p.y);
      const rx = clamp(Math.min(...xs), 0, d.width);
      const ry = clamp(Math.min(...ys), 0, d.height);
      const rw = clamp(Math.max(...xs), 0, d.width) - rx;
      const rh = clamp(Math.max(...ys), 0, d.height) - ry;
      rect.style.left = `${ox + rx * scale}px`;
      rect.style.top = `${oy + ry * scale}px`;
      rect.style.width = `${Math.max(2, rw * scale)}px`;
      rect.style.height = `${Math.max(2, rh * scale)}px`;

      range.value = String(clamp(toSlider(d.view.zoom), 0, 1000));
      label.textContent = `${Math.round(d.view.zoom * 100)} %`;
      wrap._geom = { ox, oy, scale };
    };

    const panTo = (e) => {
      const d = app.doc;
      const geom = wrap._geom;
      if (!d || !geom) return;
      const box = wrap.getBoundingClientRect();
      const x = (e.clientX - box.left - geom.ox) / geom.scale;
      const y = (e.clientY - box.top - geom.oy) / geom.scale;
      view.centerOn(clamp(x, 0, d.width), clamp(y, 0, d.height));
    };
    wrap.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      wrap.setPointerCapture(e.pointerId);
      panTo(e);
      const move = (ev) => panTo(ev);
      const up = () => {
        wrap.removeEventListener('pointermove', move);
        wrap.removeEventListener('pointerup', up);
      };
      wrap.addEventListener('pointermove', move);
      wrap.addEventListener('pointerup', up);
    });

    refresh = drawThumb;
    requestAnimationFrame(drawThumb);
  }

  /* ------------------------------------------------------------ histogram */

  function buildHistogram(doc) {
    const canvas = el('canvas#histogram-canvas', { width: 540, height: 240 });
    const stats = el('div.hist-stats');
    const channelSeg = el('div.seg', { style: { marginBottom: '6px' } });
    let channel = 'l';
    for (const [value, name] of [['l', 'Luma'], ['r', 'R'], ['g', 'G'], ['b', 'B'], ['rgb', 'RGB']]) {
      channelSeg.appendChild(el('button', {
        text: name,
        class: value === channel ? 'active' : '',
        onclick: (e) => {
          channel = value;
          channelSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === e.target));
          draw();
        },
      }));
    }
    host.appendChild(channelSeg);
    host.appendChild(canvas);
    host.appendChild(stats);

    let cached = null;
    const compute = () => {
      const d = app.doc;
      if (!d) return null;
      d.render();
      cached = histogram(ctx2d(d.canvas).getImageData(0, 0, d.width, d.height));
      return cached;
    };

    function draw() {
      const h = cached || compute();
      if (!h) return;
      const g = ctx2d(canvas);
      const { width: w, height: ch } = canvas;
      g.clearRect(0, 0, w, ch);
      g.fillStyle = '#0a0d10';
      g.fillRect(0, 0, w, ch);

      const series = channel === 'rgb'
        ? [[h.r, 'rgba(255,90,80,.6)'], [h.g, 'rgba(110,230,150,.6)'], [h.b, 'rgba(120,160,255,.6)']]
        : [[channel === 'r' ? h.r : channel === 'g' ? h.g : channel === 'b' ? h.b : h.l,
            channel === 'r' ? 'rgba(255,90,80,.8)' : channel === 'g' ? 'rgba(110,230,150,.8)'
              : channel === 'b' ? 'rgba(120,160,255,.8)' : 'rgba(200,215,225,.75)']];

      let max = 0;
      for (const [data] of series) for (let i = 0; i < 256; i++) if (data[i] > max) max = data[i];
      if (max <= 0) return;

      for (const [data, color] of series) {
        g.fillStyle = color;
        for (let i = 0; i < 256; i++) {
          const v = Math.sqrt(data[i] / max) * (ch - 6);
          g.fillRect((i / 256) * w, ch - v, w / 256 + 0.7, v);
        }
      }

      clear(stats);
      const total = h.count || 1;
      let median = 0;
      let acc = 0;
      for (let i = 0; i < 256; i++) { acc += h.l[i]; if (acc >= total / 2) { median = i; break; } }
      let variance = 0;
      for (let i = 0; i < 256; i++) variance += h.l[i] * (i - h.mean) ** 2;
      const std = Math.sqrt(variance / total);
      for (const [k, v] of [
        ['Píxeles', total.toLocaleString()],
        ['Media', h.mean.toFixed(1)],
        ['Mediana', String(median)],
        ['Desv. típ.', std.toFixed(1)],
      ]) {
        stats.appendChild(el('div', {}, [`${k}: `, el('b', { text: v })]));
      }
    }

    refresh = debounce(() => { compute(); draw(); }, 400);
    draw();
  }

  /* ----------------------------------------------------------------- tile */

  function buildTile(doc) {
    const canvas = el('canvas.tile-preview', { width: 512, height: 512 });
    host.appendChild(canvas);
    const info = el('div.form-note', {
      text: 'Vista 3×3: las costuras aparecen como líneas rectas entre baldosas. Usa Textura ▸ Hacer sin costuras.',
    });
    host.appendChild(info);

    const draw = () => {
      const d = app.doc;
      if (!d) return;
      d.render();
      const g = ctx2d(canvas);
      const size = canvas.width / 3;
      g.clearRect(0, 0, canvas.width, canvas.height);
      const tile = createCanvas(Math.round(size), Math.round(size));
      drawScaled(ctx2d(tile), d.canvas, tile.width, tile.height);
      for (let y = 0; y < 3; y++) {
        for (let x = 0; x < 3; x++) g.drawImage(tile, x * size, y * size, size, size);
      }
      g.strokeStyle = 'rgba(143,216,232,.35)';
      g.lineWidth = 1;
      g.strokeRect(size + 0.5, size + 0.5, size - 1, size - 1);
    };

    refresh = debounce(draw, 260);
    requestAnimationFrame(draw);
  }

  const onChange = () => refresh();
  app.bus.on('doc', build);
  app.bus.on('doc:render', onChange);
  app.bus.on('doc:resize', build);
  app.bus.on('view', onChange);
  window.addEventListener('resize', onChange);

  build();
  return { build, refresh: () => refresh() };
}

function drawScaledInto(g, src, x, y, w, h) {
  const tmp = createCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  drawScaled(ctx2d(tmp), src, tmp.width, tmp.height);
  g.drawImage(tmp, x, y);
}

/* ============================================================== LAYERS-PANEL */

/**
 * Layers panel: blend/opacity/locks, the layer tree with drag-reorder, masks,
 * clipping and the usual footer actions.
 */

function initLayersPanel() {
  const root = document.getElementById('panel-layers');

  const blendSelect = selectCtl({
    options: groupedBlendOptions(),
    value: 'source-over',
    onChange: (v) => {
      const doc = app.doc;
      const layer = doc && doc.activeLayer;
      if (!layer) return;
      const before = doc.captureState();
      layer.blend = v;
      doc.history.pushState('Modo de fusión', before);
      doc.invalidate();
      doc.touch();
    },
  });

  const opacityRow = slider({
    label: 'Opac.', min: 0, max: 100, step: 1, value: 100, unit: '%', width: 74,
    onInput: (v) => {
      const doc = app.doc;
      const layer = doc && doc.activeLayer;
      if (!layer) return;
      layer.opacity = v / 100;
      doc.invalidate();
      opacityPending = true;
    },
  });
  // Opacity drags emit continuously; only record history when the drag ends.
  let opacityPending = false;
  let opacityBefore = null;
  opacityRow.input.addEventListener('pointerdown', () => {
    const doc = app.doc;
    if (doc) opacityBefore = doc.captureState();
  });
  const commitOpacity = () => {
    if (!opacityPending) return;
    opacityPending = false;
    const doc = app.doc;
    if (doc && opacityBefore) {
      doc.history.pushState('Opacidad de capa', opacityBefore);
      doc.touch();
    }
    opacityBefore = null;
  };
  opacityRow.input.addEventListener('change', commitOpacity);
  window.addEventListener('pointerup', commitOpacity);

  const lockAll = iconButton({
    name: 'i-lock', title: 'Bloquear la capa por completo',
    onClick: () => toggleLock('locked'),
  });
  const lockAlpha = iconButton({
    name: 'i-mask', title: 'Bloquear transparencia (pintar sólo sobre píxeles existentes)',
    onClick: () => toggleLock('lockAlpha'),
  });

  function toggleLock(key) {
    const doc = app.doc;
    const layer = doc && doc.activeLayer;
    if (!layer) return;
    layer[key] = !layer[key];
    doc.emit('layers');
    doc.touch();
  }

  const toolbar = el('div.layer-toolbar', {}, [
    el('div.field', { style: { flex: '1 1 auto', minWidth: '0' } }, [blendSelect]),
    el('div.layer-locks', {}, [lockAll, lockAlpha]),
    opacityRow,
  ]);

  const list = el('div.layer-list');

  const footer = el('div.layer-footer', {}, [
    iconButton({ name: 'i-new', title: 'Nueva capa (Ctrl+Shift+N)', onClick: () => app.bus.emit('cmd', 'layer.new') }),
    iconButton({ name: 'i-folder', title: 'Nuevo grupo', onClick: () => app.bus.emit('cmd', 'layer.group') }),
    iconButton({ name: 'i-copy', title: 'Duplicar capa (Ctrl+J)', onClick: () => app.bus.emit('cmd', 'layer.duplicate') }),
    iconButton({ name: 'i-mask', title: 'Añadir máscara de capa', onClick: () => app.bus.emit('cmd', 'layer.mask.add') }),
    el('div.flex-spacer'),
    iconButton({ name: 'i-up', title: 'Subir capa', onClick: () => app.bus.emit('cmd', 'layer.raise') }),
    iconButton({ name: 'i-down', title: 'Bajar capa', onClick: () => app.bus.emit('cmd', 'layer.lower') }),
    iconButton({ name: 'i-merge', title: 'Combinar hacia abajo (Ctrl+E)', onClick: () => app.bus.emit('cmd', 'layer.mergeDown') }),
    iconButton({ name: 'i-trash', title: 'Eliminar capa', onClick: () => app.bus.emit('cmd', 'layer.delete') }),
  ]);

  clear(root);
  root.appendChild(toolbar);
  root.appendChild(list);
  root.appendChild(footer);

  /* ----------------------------------------------------------- rendering -- */

  let dragId = null;

  function render() {
    const doc = app.doc;
    clear(list);
    if (!doc) {
      list.appendChild(el('div.list-empty', { text: 'Sin documento' }));
      return;
    }

    const active = doc.activeLayer;
    blendSelect.value = active ? active.blend : 'source-over';
    opacityRow.setValue(active ? Math.round(active.opacity * 100) : 100);
    lockAll.classList.toggle('active', !!(active && active.locked));
    lockAlpha.classList.toggle('active', !!(active && active.lockAlpha));

    for (const entry of doc.flatLayers()) {
      list.appendChild(renderRow(entry, doc));
    }
  }

  function renderRow({ layer, depth }, doc) {
    const isActive = layer.id === doc.activeLayerId;
    const row = el('div.layer-row', {
      dataset: { id: layer.id },
      draggable: 'true',
      style: depth ? { paddingLeft: `${4 + depth * 12}px` } : null,
    });
    if (isActive) row.classList.add('active');
    if (!layer.visible) row.classList.add('hidden-layer');

    const vis = el('button.layer-vis', {
      title: layer.visible ? 'Ocultar capa' : 'Mostrar capa',
      onclick: (e) => {
        e.stopPropagation();
        layer.visible = !layer.visible;
        doc.emit('layers');
        doc.invalidate();
        doc.touch();
      },
    }, [icon(layer.visible ? 'i-eye' : 'i-eye-off', 'ico--sm')]);
    row.appendChild(vis);

    if (isGroup(layer)) {
      const toggle = el(`button.layer-group-toggle${layer.collapsed ? '' : '.open'}`, {
        onclick: (e) => {
          e.stopPropagation();
          layer.collapsed = !layer.collapsed;
          doc.emit('layers');
        },
      }, [icon('i-chev-r', 'ico--xs')]);
      row.appendChild(toggle);
      row.appendChild(el('div.layer-thumb.checker', {
        style: { display: 'grid', placeItems: 'center', background: 'var(--bg-3)' },
      }, [icon('i-folder', 'ico--sm')]));
    } else {
      const thumb = el('img.layer-thumb.checker', {
        src: layerThumbnail(layer, doc.width, doc.height),
        alt: '',
        onclick: (e) => {
          e.stopPropagation();
          doc.setActive(layer.id);
          layer.editingMask = false;
          doc.emit('layers');
        },
      });
      if (isActive && !layer.editingMask) thumb.classList.add('selected');
      row.appendChild(thumb);
    }

    if (layer.mask) {
      const mthumb = el('img.layer-mask-thumb', {
        src: maskThumbnail(layer, doc.width, doc.height),
        alt: '',
        title: 'Máscara de capa — clic para editarla',
        onclick: (e) => {
          e.stopPropagation();
          doc.setActive(layer.id);
          layer.editingMask = true;
          doc.emit('layers');
        },
      });
      if (isActive && layer.editingMask) mthumb.classList.add('selected');
      if (!layer.maskEnabled) mthumb.style.opacity = '.35';
      row.appendChild(mthumb);
    }

    const sub = [];
    if (layer.blend !== 'source-over') sub.push(BLEND_MODES.find((b) => b.id === layer.blend)?.name);
    if (layer.opacity < 1) sub.push(`${Math.round(layer.opacity * 100)}%`);
    if (layer.editingMask && layer.mask) sub.push('editando máscara');

    const nameNode = el('div.layer-name', { text: layer.name });
    const meta = el('div.layer-meta', {}, [
      nameNode,
      sub.length ? el('div.layer-sub', { text: sub.filter(Boolean).join(' · ') }) : null,
    ]);
    row.appendChild(meta);

    const badges = el('div.layer-badges');
    if (layer.type === LAYER_TYPES.TEXT) badges.appendChild(icon('i-text', 'ico--xs'));
    if (layer.clipping) badges.appendChild(icon('i-chev-d', 'ico--xs'));
    if (layer.lockAlpha) badges.appendChild(icon('i-mask', 'ico--xs'));
    if (layer.locked) badges.appendChild(icon('i-lock', 'ico--xs'));
    row.appendChild(badges);

    row.addEventListener('click', () => {
      doc.setActive(layer.id);
      doc.emit('layers');
    });

    row.addEventListener('dblclick', (e) => {
      if (e.target.closest('.layer-vis, .layer-thumb, .layer-mask-thumb')) return;
      startRename(nameNode, layer, doc);
    });

    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      doc.setActive(layer.id);
      openLayerMenu(e, layer, doc);
    });

    /* drag to reorder */
    row.addEventListener('dragstart', (e) => {
      dragId = layer.id;
      row.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', layer.id);
    });
    row.addEventListener('dragend', () => {
      dragId = null;
      row.classList.remove('dragging');
      list.querySelectorAll('.layer-row').forEach((r) => r.classList.remove('drag-over-top', 'drag-over-bottom'));
    });
    row.addEventListener('dragover', (e) => {
      if (!dragId || dragId === layer.id) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      const top = e.clientY < r.top + r.height / 2;
      row.classList.toggle('drag-over-top', top);
      row.classList.toggle('drag-over-bottom', !top);
    });
    row.addEventListener('dragleave', () => {
      row.classList.remove('drag-over-top', 'drag-over-bottom');
    });
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      const id = dragId || e.dataTransfer.getData('text/plain');
      if (!id || id === layer.id) return;
      const r = row.getBoundingClientRect();
      const top = e.clientY < r.top + r.height / 2;
      const slot = doc.findSlot(layer.id);
      if (!slot) return;
      const before = doc.captureState();
      const index = top ? slot.index : slot.index + 1;
      if (doc.reorderLayer(id, slot.parent, index)) {
        doc.history.pushState('Reordenar capas', before);
      }
      row.classList.remove('drag-over-top', 'drag-over-bottom');
    });

    return row;
  }

  function startRename(nameNode, layer, doc) {
    const input = el('input.layer-name-input', { type: 'text', value: layer.name });
    nameNode.replaceWith(input);
    input.focus();
    input.select();
    const finish = (commit) => {
      const value = input.value.trim();
      if (commit && value && value !== layer.name) {
        layer.name = value;
        doc.touch();
      }
      doc.emit('layers');
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
  }

  app.bus.on('doc', render);
  app.bus.on('doc:layers', render);
  app.bus.on('doc:active', render);
  app.bus.on('doc:render', throttleThumbs(render));
  app.bus.on('layers', render);
  render();

  return { render };
}

/** Thumbnails only need refreshing a few times a second, not every frame. */
function throttleThumbs(fn) {
  let last = 0;
  let timer = 0;
  return (...args) => {
    const now = performance.now();
    clearTimeout(timer);
    if (now - last > 420) {
      last = now;
      fn(...args);
    } else {
      timer = setTimeout(() => { last = performance.now(); fn(...args); }, 260);
    }
  };
}


/* ------------------------------------------------------------ context menu */

function openLayerMenu(e, layer, doc) {
  const items = [
    { label: 'Duplicar capa', icon: 'i-copy', cmd: 'layer.duplicate' },
    { label: 'Eliminar capa', icon: 'i-trash', cmd: 'layer.delete' },
    { sep: true },
    { label: 'Combinar hacia abajo', icon: 'i-merge', cmd: 'layer.mergeDown' },
    { label: 'Combinar visibles', icon: 'i-merge', cmd: 'layer.mergeVisible' },
    { label: 'Aplanar imagen', icon: 'i-layers', cmd: 'layer.flatten' },
    { sep: true },
    layer.mask
      ? { label: 'Aplicar máscara', icon: 'i-mask', cmd: 'layer.mask.apply' }
      : { label: 'Añadir máscara de capa', icon: 'i-mask', cmd: 'layer.mask.add' },
    layer.mask ? { label: 'Eliminar máscara', icon: 'i-close', cmd: 'layer.mask.remove' } : null,
    layer.mask ? {
      label: layer.maskEnabled ? 'Desactivar máscara' : 'Activar máscara',
      icon: 'i-eye',
      cmd: 'layer.mask.toggle',
    } : null,
    { sep: true },
    { label: layer.clipping ? 'Quitar máscara de recorte' : 'Crear máscara de recorte', icon: 'i-link', cmd: 'layer.clip' },
    { label: 'Alfa a selección', icon: 'i-marquee', cmd: 'layer.alphaToSelection' },
    { sep: true },
    { label: 'Agrupar capa', icon: 'i-folder', cmd: 'layer.group' },
    isGroup(layer) ? { label: 'Desagrupar', icon: 'i-folder', cmd: 'layer.ungroup' } : null,
    layer.type === LAYER_TYPES.TEXT ? { label: 'Rasterizar texto', icon: 'i-text', cmd: 'layer.rasterize' } : null,
    { sep: true },
    { label: 'Propiedades de la capa…', icon: 'i-fx', cmd: 'layer.properties' },
  ].filter(Boolean);

  openMenu(items.map((i) => (i.sep ? { sep: true } : {
    label: i.label,
    icon: i.icon,
    onSelect: () => app.bus.emit('cmd', i.cmd),
  })), { x: e.clientX, y: e.clientY });
}

/* ============================================================= HISTORY-PANEL */

/**
 * History panel: click any entry to jump to that point in time.
 */

function initHistoryPanel() {
  const host = document.getElementById('panel-history');
  let unsubscribe = null;

  function render() {
    const doc = app.doc;
    clear(host);
    if (!doc) {
      host.appendChild(el('div.list-empty', { text: 'Sin documento' }));
      return;
    }
    const history = doc.history;

    host.appendChild(el(`div.hist-row${history.index < 0 ? '.current' : ''}`, {
      onclick: () => history.goto(-1),
    }, [icon('i-new', 'ico--sm'), el('span.hist-label', { text: history.baseLabel })]));

    history.entries.forEach((entry, i) => {
      const row = el(`div.hist-row${i === history.index ? '.current' : ''}${i > history.index ? '.undone' : ''}`, {
        title: entry.bytes ? `${entry.label} · ${formatBytes(entry.bytes)}` : entry.label,
        onclick: () => history.goto(i),
      }, [
        icon(entry.icon || 'i-fx', 'ico--sm'),
        el('span.hist-label', { text: entry.label }),
        el('span.hist-n', { text: String(i + 1) }),
      ]);
      host.appendChild(row);
    });

    host.scrollTop = host.scrollHeight;
  }

  function attach() {
    if (unsubscribe) unsubscribe();
    const doc = app.doc;
    unsubscribe = doc ? doc.history.onChange(render) : null;
    render();
  }

  app.bus.on('doc', attach);
  attach();
  return { render };
}

/* ================================================================= STATUSBAR */

/**
 * Status bar: document size, zoom, pointer position, selection info, memory,
 * plus a transient message slot fed by `app.status()`.
 */

function initStatusbar(view) {
  const bar = document.getElementById('statusbar');

  const zoomNode = el('b', { text: '100 %' });
  const sizeNode = el('b', { text: '—' });
  const posNode = el('b', { text: '—' });
  const selNode = el('b', { text: 'ninguna' });
  const memNode = el('b', { text: '—' });
  const layerNode = el('b', { text: '—' });
  const msgNode = el('div.status-msg', { text: 'Listo.' });

  clear(bar);
  bar.appendChild(el('div.status-item', {}, [icon('i-zoom', 'ico--xs'), zoomNode]));
  bar.appendChild(el('div.status-sep'));
  bar.appendChild(el('div.status-item', {}, ['Lienzo ', sizeNode]));
  bar.appendChild(el('div.status-sep'));
  bar.appendChild(el('div.status-item', {}, ['XY ', posNode]));
  bar.appendChild(el('div.status-sep'));
  bar.appendChild(el('div.status-item', {}, ['Sel. ', selNode]));
  bar.appendChild(el('div.status-sep'));
  bar.appendChild(el('div.status-item', {}, [icon('i-layers', 'ico--xs'), layerNode]));
  bar.appendChild(el('div.status-sep'));
  bar.appendChild(msgNode);
  bar.appendChild(el('div.status-item', {}, ['Historial ', memNode]));

  let msgTimer = 0;

  function syncDoc() {
    const doc = app.doc;
    if (!doc) {
      sizeNode.textContent = '—';
      selNode.textContent = 'ninguna';
      layerNode.textContent = '—';
      memNode.textContent = '—';
      zoomNode.textContent = '—';
      return;
    }
    sizeNode.textContent = `${doc.width} × ${doc.height}`;
    zoomNode.textContent = `${(doc.view.zoom * 100).toFixed(doc.view.zoom < 0.1 ? 1 : 0)} %`;
    const b = doc.selection.active ? doc.selection.getBounds() : null;
    selNode.textContent = b ? `${b.w} × ${b.h} @ ${b.x},${b.y}` : 'ninguna';
    const layer = doc.activeLayer;
    layerNode.textContent = layer ? `${layer.name}${layer.editingMask && layer.mask ? ' (máscara)' : ''}` : '—';
    memNode.textContent = formatBytes(doc.history.bytes);
  }

  app.bus.on('pointer', (p) => {
    posNode.textContent = p.inside ? `${Math.floor(p.x)}, ${Math.floor(p.y)}` : '—';
  });
  app.bus.on('view', syncDoc);
  app.bus.on('doc', syncDoc);
  app.bus.on('doc:layers', syncDoc);
  app.bus.on('doc:selection', syncDoc);
  app.bus.on('doc:resize', syncDoc);
  app.bus.on('doc:render', syncDoc);

  app.bus.on('status', ({ message, kind }) => {
    msgNode.textContent = message;
    msgNode.className = `status-msg${kind ? ` ${kind}` : ''}`;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => {
      msgNode.textContent = 'Listo.';
      msgNode.className = 'status-msg';
    }, 6000);
  });

  syncDoc();
  return { syncDoc };
}

/* =================================================================== DOCTABS */

/** Open-document tabs. */

function initDocTabs() {
  const host = document.getElementById('doctabs');

  function render() {
    clear(host);
    for (const doc of app.docs) {
      const tab = el(`div.doctab${doc.id === app.activeDocId ? '.active' : ''}`, {
        title: `${doc.name} — ${doc.width} × ${doc.height}`,
        onclick: () => app.setActiveDoc(doc.id),
        onauxclick: (e) => { if (e.button === 1) closeDoc(doc); },
      }, [
        doc.modified ? el('span.dirty') : null,
        el('span.name', { text: doc.name }),
        el('button.close', {
          title: 'Cerrar',
          onclick: (e) => { e.stopPropagation(); closeDoc(doc); },
        }, [icon('i-close', 'ico--xs')]),
      ]);
      host.appendChild(tab);
    }
    host.appendChild(el('button.doctab-new', {
      title: 'Nueva imagen (Ctrl+N)',
      onclick: () => runCommand('file.new'),
    }, [icon('i-plus', 'ico--sm')]));
  }

  function closeDoc(doc) {
    app.setActiveDoc(doc.id);
    runCommand('file.close');
  }

  app.bus.on('docs', render);
  app.bus.on('doc', render);
  app.bus.on('doc:modified', render);
  render();
  return { render };
}

/* =================================================================== MENUBAR */

/**
 * Menu bar. The structure is data; every leaf points at a command id (or a
 * filter id, which `runCommand` routes to the filter dialog).
 */

const cmd = (id, overrides = {}) => {
  const c = COMMANDS[id];
  if (!c) return null;
  return {
    label: overrides.label || c.label,
    icon: c.icon,
    key: c.key,
    checked: c.checkable ? c.checkable() : undefined,
    onSelect: () => runCommand(id),
    ...overrides,
  };
};

const SEP = { sep: true };

function filterItems(groupId) {
  return filtersInGroup(groupId).map((f) => ({
    label: f.params && f.params.length && !f.instant ? `${f.name}…` : f.name,
    icon: 'i-fx',
    onSelect: () => runCommand(f.id),
  }));
}

const MENUS = [
  {
    label: 'Archivo',
    items: () => [
      cmd('file.new'), cmd('file.open'), cmd('file.openProjectFile'), cmd('file.openProject'),
      SEP,
      cmd('file.place'),
      SEP,
      cmd('file.save'), cmd('file.saveAs'), cmd('file.download'),
      SEP,
      cmd('file.export'), cmd('file.exportPbr'),
      SEP,
      cmd('file.close'),
    ],
  },
  {
    label: 'Editar',
    items: () => {
      const doc = app.doc;
      const undoLabel = doc && doc.history.undoLabel ? `Deshacer: ${doc.history.undoLabel}` : 'Deshacer';
      const redoLabel = doc && doc.history.redoLabel ? `Rehacer: ${doc.history.redoLabel}` : 'Rehacer';
      return [
        { ...cmd('edit.undo'), label: undoLabel, disabled: !doc || !doc.history.canUndo },
        { ...cmd('edit.redo'), label: redoLabel, disabled: !doc || !doc.history.canRedo },
        SEP,
        cmd('edit.cut'), cmd('edit.copy'), cmd('edit.copyMerged'), cmd('edit.paste'),
        SEP,
        cmd('edit.clear'), cmd('edit.fillFg'), cmd('edit.fillBg'), cmd('edit.stroke'),
        SEP,
        cmd('edit.preferences'),
      ];
    },
  },
  {
    label: 'Imagen',
    items: () => [
      cmd('image.canvasSize'), cmd('image.scale'),
      SEP,
      cmd('image.cropToSelection'), cmd('image.trim'),
      SEP,
      {
        label: 'Transformar',
        icon: 'i-transform',
        submenu: () => [
          cmd('image.rotate90'), cmd('image.rotate270'), cmd('image.rotate180'),
          SEP,
          cmd('image.flipH'), cmd('image.flipV'),
        ],
      },
      SEP,
      cmd('image.duplicate'), cmd('image.flatten'),
    ],
  },
  {
    label: 'Capa',
    items: () => {
      const doc = app.doc;
      const layer = doc && doc.activeLayer;
      return [
        cmd('layer.new'), cmd('layer.duplicate'), cmd('layer.delete'),
        SEP,
        cmd('layer.raise'), cmd('layer.lower'),
        SEP,
        {
          label: 'Máscara',
          icon: 'i-mask',
          submenu: () => [
            cmd('layer.mask.add', { disabled: !layer || !!layer.mask }),
            cmd('layer.mask.apply', { disabled: !layer || !layer.mask }),
            cmd('layer.mask.remove', { disabled: !layer || !layer.mask }),
            { ...cmd('layer.mask.toggle'), disabled: !layer || !layer.mask, checked: !!(layer && layer.mask && layer.maskEnabled) },
          ],
        },
        { ...cmd('layer.clip'), checked: !!(layer && layer.clipping) },
        cmd('layer.alphaToSelection'),
        SEP,
        cmd('layer.group'), cmd('layer.ungroup'),
        SEP,
        cmd('layer.mergeDown'), cmd('layer.mergeVisible'), cmd('layer.flatten'),
        SEP,
        cmd('layer.rasterize', { disabled: !layer || layer.type !== 'text' }),
        cmd('layer.properties'),
      ];
    },
  },
  {
    label: 'Selección',
    items: () => [
      cmd('select.all'), cmd('select.none'), cmd('select.invert'),
      SEP,
      cmd('select.feather'), cmd('select.grow'), cmd('select.shrink'), cmd('select.border'),
      SEP,
      cmd('select.fromAlpha'),
    ],
  },
  {
    label: 'Colores',
    items: () => filterItems('adjust'),
  },
  {
    label: 'Filtros',
    items: () => {
      const last = lastFilterName();
      const items = [
        { ...cmd('filter.repeat'), label: last ? `Repetir "${last}"` : 'Repetir el último filtro', disabled: !last },
        { ...cmd('filter.repeatDialog'), disabled: !last },
        SEP,
      ];
      for (const group of FILTER_GROUPS) {
        if (group.id === 'adjust' || group.id === 'texture') continue;
        items.push({ label: group.name, icon: 'i-fx', submenu: () => filterItems(group.id) });
      }
      return items;
    },
  },
  {
    label: 'Textura',
    items: () => [
      cmd('texture.tilePreview'),
      cmd('texture.quickSeamless'),
      cmd('texture.offsetHalf'),
      SEP,
      { title: 'Mapas y utilidades' },
      ...filterItems('texture'),
      SEP,
      cmd('file.exportPbr'),
    ],
  },
  {
    label: 'Vista',
    items: () => [
      cmd('view.zoomIn'), cmd('view.zoomOut'), cmd('view.fit'), cmd('view.actual'), cmd('view.fill'),
      SEP,
      cmd('view.rotateCW'), cmd('view.rotateReset'),
      SEP,
      cmd('view.rulers'), cmd('view.grid'), cmd('view.gridSettings'), cmd('view.snapGrid'),
      SEP,
      cmd('view.guides'), cmd('view.snapGuides'), cmd('view.clearGuides'),
      SEP,
      cmd('view.togglePanels'), cmd('view.toggleDock'),
    ],
  },
  {
    label: 'Ayuda',
    items: () => [cmd('help.shortcuts'), cmd('help.about')],
  },
];

function initMenubar() {
  const host = document.getElementById('menus');
  clear(host);
  let openBtn = null;

  for (const menu of MENUS) {
    const btn = el('button.menu-btn', { text: menu.label, type: 'button' });

    const show = () => {
      closeMenus();
      btn.classList.add('open');
      openBtn = btn;
      openMenu(menu.items().filter(Boolean), { anchor: btn });
    };

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.classList.contains('open')) { closeMenus(); openBtn = null; return; }
      show();
    });
    // Once a menu is open, hovering the others switches between them.
    btn.addEventListener('pointerenter', () => {
      if (openBtn && openBtn !== btn) show();
    });
    host.appendChild(btn);
  }

  buildQuickbar();
}

function buildQuickbar() {
  const bar = document.getElementById('quickbar');
  clear(bar);

  const quick = [
    ['file.new', 'i-new'],
    ['file.open', 'i-open'],
    ['file.save', 'i-save'],
    ['file.export', 'i-export'],
    null,
    ['edit.undo', 'i-undo'],
    ['edit.redo', 'i-redo'],
    null,
    ['view.fit', 'i-nav'],
    ['texture.tilePreview', 'i-tile'],
    ['file.exportPbr', 'i-cube'],
    null,
    ['help.shortcuts', 'i-help'],
  ];

  for (const entry of quick) {
    if (!entry) { bar.appendChild(el('div.opt-sep')); continue; }
    const [id, iconName] = entry;
    const c = COMMANDS[id];
    const btn = el('button.icon-btn', {
      title: `${c.label}${c.key ? ` (${c.key})` : ''}`,
      onclick: () => runCommand(id),
      dataset: { cmd: id },
    }, [icon(iconName, 'ico--sm')]);
    bar.appendChild(btn);
  }

  const syncUndo = () => {
    const doc = app.doc;
    const undo = bar.querySelector('[data-cmd="edit.undo"]');
    const redo = bar.querySelector('[data-cmd="edit.redo"]');
    if (undo) undo.disabled = !doc || !doc.history.canUndo;
    if (redo) redo.disabled = !doc || !doc.history.canRedo;
  };
  app.bus.on('doc', syncUndo);
  app.bus.on('doc:render', syncUndo);
  app.bus.on('doc:layers', syncUndo);
  setInterval(syncUndo, 700);
  syncUndo();
}

/* ================================================================= SHORTCUTS */

/**
 * Global keyboard handling.
 *
 * Order of precedence: text fields win (never steal typing), then the active
 * tool (so Enter commits a crop instead of triggering a dialog default), then
 * the global table.
 */

const KEY_MAP = {
  'mod+n': 'file.new',
  'mod+o': 'file.open',
  'mod+shift+o': 'file.openProject',
  'mod+s': 'file.save',
  'mod+shift+s': 'file.download',
  'mod+e': 'file.export',
  'mod+shift+p': 'file.exportPbr',
  'mod+w': 'file.close',

  'mod+z': 'edit.undo',
  'mod+shift+z': 'edit.redo',
  'mod+y': 'edit.redo',
  'mod+x': 'edit.cut',
  'mod+c': 'edit.copy',
  'mod+shift+c': 'edit.copyMerged',
  'mod+v': 'edit.paste',
  delete: 'edit.clear',
  backspace: 'edit.clear',
  'alt+backspace': 'edit.fillFg',
  'alt+delete': 'edit.fillFg',
  'mod+backspace': 'edit.fillBg',
  'mod+delete': 'edit.fillBg',
  'mod+,': 'edit.preferences',

  'mod+a': 'select.all',
  'mod+d': 'select.none',
  'mod+shift+i': 'select.invert',

  'mod+shift+n': 'layer.new',
  'mod+j': 'layer.duplicate',
  'mod+g': 'layer.group',
  'mod+shift+g': 'layer.ungroup',
  'mod+shift+e': 'layer.mergeDown',
  'mod+]': 'layer.raise',
  'mod+[': 'layer.lower',

  'mod+alt+c': 'image.canvasSize',
  'mod+alt+i': 'image.scale',

  'mod+=': 'view.zoomIn',
  'mod++': 'view.zoomIn',
  'mod+-': 'view.zoomOut',
  'mod+0': 'view.fit',
  'mod+1': 'view.actual',
  'mod+r': 'view.rulers',
  "'": 'view.grid',
  ';': 'view.snapGrid',
  'alt+r': 'view.rotateCW',
  'alt+shift+r': 'view.rotateReset',
  tab: 'view.togglePanels',

  'mod+f': 'filter.repeat',
  'mod+shift+f': 'filter.repeatDialog',

  f1: 'help.shortcuts',
};

function normalize(e) {
  const parts = [];
  const mod = /mac/i.test(navigator.platform || navigator.userAgent) ? e.metaKey : e.ctrlKey;
  if (mod) parts.push('mod');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  let key = e.key;
  if (key === ' ') key = 'space';
  else if (key.length === 1) key = key.toLowerCase();
  else key = key.toLowerCase();
  parts.push(key);
  return parts.join('+');
}

function isTyping(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function initShortcuts(view) {
  window.addEventListener('keydown', (e) => {
    if (isTyping(e.target)) return;

    // Space held = temporary hand tool, on every tool.
    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      view.setSpace(true);
      return;
    }

    const doc = app.doc;
    const tool = app.tool;
    if (tool && tool.onKey && doc && tool.onKey(e, doc, app)) {
      e.preventDefault();
      return;
    }

    const combo = normalize(e);

    // Arrow keys nudge the layer / selection.
    if (doc && ['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      if (app.toolId === 'move' || e.ctrlKey || e.metaKey) moveTool.nudge(doc, dx, dy);
      else view.panBy(-dx * 12, -dy * 12);
      return;
    }

    const command = KEY_MAP[combo];
    if (command) {
      e.preventDefault();
      runCommand(command);
      return;
    }

    // Unmodified keys: tools and brush size.
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const bare = e.shiftKey ? `shift+${e.key.toLowerCase()}` : e.key.toLowerCase();

    if (bare === '[' || bare === ']') {
      const opts = app.opts();
      if ('size' in opts) {
        e.preventDefault();
        const current = opts.size;
        const step = Math.max(1, Math.round(current * 0.12));
        const next = Math.max(1, Math.min(800, current + (bare === ']' ? step : -step)));
        app.setOpt('size', next);
        app.bus.emit('brush');
        app.status(`Tamaño del pincel: ${next} px`);
      }
      return;
    }

    if (bare === 'x') { e.preventDefault(); app.swapColors(); return; }
    if (bare === 'd') { e.preventDefault(); app.resetColors(); return; }
    if (bare === 'enter' && app.toolId === 'transform') { e.preventDefault(); return; }

    const toolId = TOOL_KEYS[bare];
    if (toolId) {
      e.preventDefault();
      app.setTool(toolId);
      const tool = app.tools.get(toolId);
      if (tool) app.status(`Herramienta: ${tool.name}`);
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') view.setSpace(false);
  });

  // Releasing focus (alt-tab) must not leave the pan mode stuck on.
  window.addEventListener('blur', () => view.setSpace(false));
}

/* ====================================================================== MAIN */

/**
 * Entry point: register tools, build the UI, wire everything to state.
 *
 * Load order matters in exactly one way — tools must be registered before the
 * toolbox and options bar render, because both read from the registry.
 */

async function boot() {
  app.loadSettings();
  registerTools();
  if (app._restoreToolId && app.tools.has(app._restoreToolId)) {
    app.toolId = app._restoreToolId;
  }

  document.body.classList.toggle('no-rulers', !app.settings.showRulers);

  const view = new View();
  app._view = view;
  bindView(view);

  initMenubar();
  initToolbox();
  initOptionsBar();
  initDocTabs();
  initColorPanel();
  initNavigator(view);
  initLayersPanel();
  initHistoryPanel();
  initStatusbar(view);
  initShortcuts(view);
  initFileDrop(view);
  wireFileInputs();
  wireDockCollapse();
  wireUnloadGuard();

  // The view has to follow the active tool's cursor and refit on doc switch.
  app.bus.on('tool', () => view._applyToolCursor());
  app.bus.on('doc', (doc) => {
    if (doc && !doc.view.fitted) view.fit();
    view.invalidate();
    view._applyToolCursor();
  });
  app.bus.on('doc:resize', () => view.invalidate());
  app.bus.on('doc:selection', () => view.invalidate());
  app.bus.on('doc:layers', () => view.invalidate());
  app.bus.on('color', () => view.invalidate());

  await loadServerAssets();

  // Start with something on screen rather than an empty shell.
  const startDoc = new Doc({ width: 1024, height: 1024, name: 'Sin título', background: '#ffffff' });
  app.addDoc(startDoc);
  view.fit();
  app.bus.emit('tool', app.tool);

  app.status('GIMPX listo — F1 muestra los atajos de teclado.');
  console.log('%cGIMPX 1.0', 'color:#8fd8e8;font-weight:600', '— editor de imágenes y texturas');
}

async function loadServerAssets() {
  const fallbackGradients = [
    { id: 'fg-bg', name: 'De frente a fondo', stops: null },
    { id: 'fg-transparent', name: 'De frente a transparente', stops: null },
  ];
  try {
    const [palettes, gradients] = await Promise.all([api.palettes(), api.gradients()]);
    app.palettes = palettes;
    app.gradients = gradients.length ? gradients : fallbackGradients;
  } catch (error) {
    // Running the page straight off the filesystem is still usable, just
    // without server-side palettes, projects and exports.
    console.warn('Servidor no disponible:', error.message);
    app.palettes = [{
      id: 'basic',
      name: 'Básica',
      colors: ['#000000', '#404040', '#808080', '#c0c0c0', '#ffffff', '#ff0000',
        '#ff8000', '#ffff00', '#00ff00', '#00ffff', '#0080ff', '#0000ff', '#8000ff', '#ff00ff'],
    }];
    app.gradients = fallbackGradients;
    toast('Servidor no disponible: guardar y exportar al disco están desactivados.', 'warn', 6000);
  }
  app.bus.emit('palettes', app.palettes);
}

function wireFileInputs() {
  const fileInput = document.getElementById('file-input');
  fileInput.addEventListener('change', async () => {
    if (!fileInput.files.length) return;
    const mode = fileInput.dataset.mode;
    fileInput.dataset.mode = '';
    try {
      if (mode === 'place' && app.doc) {
        for (const file of fileInput.files) await placeAsLayer(file);
      } else {
        await openFiles(fileInput.files);
      }
    } finally {
      fileInput.value = '';
    }
  });

  const projectInput = document.getElementById('project-input');
  projectInput.addEventListener('change', async () => {
    const file = projectInput.files[0];
    projectInput.value = '';
    if (!file) return;
    try {
      const doc = await deserializeDoc(JSON.parse(await readFileAsText(file)));
      app.addDoc(doc);
      toast(`Proyecto "${doc.name}" abierto`, 'good');
    } catch (error) {
      console.error(error);
      err(`No se pudo abrir el proyecto: ${error.message}`);
    }
  });
}

function wireDockCollapse() {
  document.querySelectorAll('.dock-collapse').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.closest('.dock-panel').classList.toggle('collapsed');
    });
  });
  document.querySelectorAll('.dock-head').forEach((head) => {
    head.addEventListener('dblclick', () => head.closest('.dock-panel').classList.toggle('collapsed'));
  });
}

function wireUnloadGuard() {
  window.addEventListener('beforeunload', (e) => {
    if (app.docs.some((d) => d.modified)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

boot().catch((error) => {
  console.error('Fallo al arrancar GIMPX:', error);
  document.body.innerHTML =
    `<div style="padding:40px;font-family:system-ui;color:#e0e6ea;background:#0a0d10;height:100%">
       <h1 style="font-size:20px;margin-bottom:12px">GIMPX no pudo arrancar</h1>
       <pre style="color:#f06e64;white-space:pre-wrap">${String(error && error.stack || error)}</pre>
     </div>`;
});

