import { nstructjs, simple, UIBase, PanelFlags, type IAreaDef, type PanelManager, type Container } from "../../pathux.js";
import { RenderMode } from "../../core/document/render_settings.js";
import { ViewDollyOp, ViewOrbitOp, ViewPanOp, type CameraHost } from "../../core/ops/view_ops.js";
import { OrbitCamera } from "../../render/camera.js";
import { getRenderer } from "../../render/renderer.js";
import { RenderView } from "../../render/view.js";

/** How often the Stats panel refreshes, in ms. */
const STATS_MS = 250;

/**
 * The render canvas: a live preview of the implicit surface. The camera is this editor's
 * own view state, saved with the screen. Drawing is done by the shared Renderer, which
 * this editor registers a RenderView with.
 */
export class RenderEditor extends simple.Editor implements CameraHost {
  canvas: HTMLCanvasElement;
  camera = new OrbitCamera();
  headerRow: Container | undefined;
  private view: RenderView;
  private registered = false;
  private resizeObserver: ResizeObserver | undefined;
  private statsBox: Container | undefined;
  private statusLabel: HTMLElement | undefined;
  private modeNote: HTMLElement | undefined;
  private lastStats = 0;

  static STRUCT =
    nstructjs.inherit(RenderEditor, simple.Editor, "RenderEditor") +
    `
  camera : implicit.OrbitCamera;
}`;

  constructor() {
    super();
    this.canvas = document.createElement("canvas");
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.display = "block";
    this.canvas.style.touchAction = "none";
    this.view = new RenderView(this);
  }

  static define(): IAreaDef {
    return {
      tagname: "render-editor-x",
      areaname: "render_editor",
      uiname: "Render",
      description: "Real-time render of the implicit surface",
    };
  }

  override makeHeader(container: Container, addNoteArea = true) {
    const row = super.makeHeader(container, addNoteArea);
    this.headerRow = row;
    return row;
  }

  definePanels(panels: PanelManager) {
    panels.panel({
      id: "render_settings",
      title: "Render",
      dock: "right",
      flags: PanelFlags.NO_CLOSE,
      minSize: [200, undefined],
      build: (c) => {
        c.useDataPathUndo = true;
        const rs = "document.renderSettings";
        c.prop(`${rs}.mode`);
        const note = c.label("Path tracing comes in a later version; Path Trace mode shows the preview for now.");
        note.style.whiteSpace = "normal";
        note.style.opacity = "0.7";
        this.modeNote = note;
        c.prop(`${rs}.previewSamples`);
        c.prop(`${rs}.targetSamples`);
        c.prop(`${rs}.maxBounces`);
        c.prop(`${rs}.denoise`);
        c.prop(`${rs}.exposure`);
        c.prop(`${rs}.tonemap`);
        c.prop(`${rs}.debugView`);
      },
    });
    panels.panel({
      id: "lighting",
      title: "Lighting",
      dock: "right",
      minSize: [200, undefined],
      build: (c) => {
        c.useDataPathUndo = true;
        const rs = "document.renderSettings";
        c.prop(`${rs}.sunDirection`);
        c.prop(`${rs}.sunColor`);
        c.prop(`${rs}.sunStrength`);
        c.prop(`${rs}.sunAngle`);
        c.prop(`${rs}.skyColor`);
        c.prop(`${rs}.skyStrength`);
        c.prop(`${rs}.aoStrength`);
      },
    });
    panels.panel({
      id: "stats",
      title: "Stats",
      dock: "right",
      minSize: [200, undefined],
      build: (c) => {
        this.statsBox = c.col();
        this.lastStats = 0;
      },
    });
  }

  init() {
    super.init();
    const center = this.makePanels(this.container);
    // The dock frame pins height: 100% (stylesheet !important), which overflows by the
    // header's height in simple.Editor's column; an inline !important wins.
    const outer = this.panels?.outer;
    outer?.style.setProperty("height", "auto", "important");
    outer?.style.setProperty("flex", "1 1 0", "important");
    outer?.style.setProperty("min-height", "0", "important");
    center.style.flexGrow = "1";
    center.style.minHeight = "0";
    center.shadow.appendChild(this.canvas);

    const header = this.headerRow;
    if (header !== undefined) {
      const reset = header.button("Reset view", () => {
        this.camera = new OrbitCamera();
        this.cameraChanged();
      });
      reset.description = "Put the camera back where a new file starts it";
      this.statusLabel = header.label("");
      this.statusLabel.style.marginLeft = "8px";
    }

    this.resizeObserver = new ResizeObserver((entries) => this.onCanvasResize(entries));
    this.resizeObserver.observe(this.canvas, { box: "device-pixel-content-box" });

    this.canvas.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    // keeps Chromium from starting middle-click autoscroll
    this.canvas.addEventListener("mousedown", (e) => {
      if (e.button === 1) {
        e.preventDefault();
      }
    });
    this.canvas.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    this.register();
  }

  private register() {
    if (!this.registered) {
      this.registered = true;
      getRenderer().addView(this.view);
    }
  }

  private unregister() {
    if (this.registered) {
      this.registered = false;
      getRenderer().removeView(this.view);
    }
  }

  override on_area_active() {
    super.on_area_active();
    if (this.canvas.isConnected) {
      this.register();
    }
  }

  override on_area_inactive() {
    super.on_area_inactive();
    this.unregister();
  }

  override remove() {
    this.unregister();
    this.resizeObserver?.disconnect();
    super.remove();
  }

  viewHeight(): number {
    return this.canvas.clientHeight;
  }

  cameraChanged() {
    getRenderer().kick();
  }

  private onPointerDown(e: PointerEvent) {
    const orbit = e.button === 1 || (e.button === 0 && e.altKey);
    if (!orbit) {
      return;
    }
    e.preventDefault();
    const op = e.shiftKey ? new ViewPanOp(this, e) : e.ctrlKey ? new ViewDollyOp(this, e) : new ViewOrbitOp(this, e);
    void this.ctx.toolstack.execTool(this.ctx, op, e);
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    this.camera.dolly(Math.pow(1.1, Math.sign(e.deltaY)));
    this.cameraChanged();
  }

  private onCanvasResize(entries: ResizeObserverEntry[]) {
    for (const e of entries) {
      const box = e.devicePixelContentBoxSize?.[0];
      const w = box ? box.inlineSize : Math.round(e.contentRect.width * devicePixelRatio);
      const h = box ? box.blockSize : Math.round(e.contentRect.height * devicePixelRatio);
      this.canvas.width = Math.max(1, w);
      this.canvas.height = Math.max(1, h);
    }
    getRenderer().kick();
  }

  override update() {
    super.update();
    const now = performance.now();
    if (now - this.lastStats < STATS_MS) {
      return;
    }
    this.lastStats = now;
    const r = getRenderer();
    const stats = r.stats();

    if (this.statusLabel !== undefined) {
      const text =
        stats.gpu === "failed" || stats.gpu === "lost"
          ? (stats.gpuError ?? "The GPU isn't available")
          : stats.compile === "compiling"
            ? "Compiling…"
            : stats.compile === "error"
              ? "Shader error: showing the last version that compiled"
              : "";
      if (this.statusLabel.textContent !== text) {
        this.statusLabel.textContent = text;
      }
    }
    if (this.modeNote !== undefined) {
      const show = window._appstate?.document.renderSettings.mode === RenderMode.PATH_TRACE;
      this.modeNote.style.display = show ? "" : "none";
    }
    this.rebuildStats(stats);
  }

  private rebuildStats(stats: ReturnType<ReturnType<typeof getRenderer>["stats"]>) {
    const box = this.statsBox;
    if (box === undefined) {
      return;
    }
    const v = this.view;
    const lines = [
      v.stage === "full" ? `Samples: ${v.samples} of ${v.target}` : `Interactive, 1/${v.scale} resolution`,
      `GPU time per frame: ${v.lastFrameMs.toFixed(2)} ms`,
      `Cost: ${v.est.msPerMpx !== undefined ? v.est.msPerMpx.toFixed(1) + " ms per megapixel" : "measuring"}`,
      `Shape size: ${stats.expandedSize} steps; materials: ${stats.materialSize}`,
      `Codegen: ${stats.compileMs.toFixed(2)} ms; shader build: ${(stats.buildMs / 1000).toFixed(2)} s`,
      `Adapter: ${getRenderer().gpuInfo?.adapter ?? "starting"}`,
    ];
    const key = lines.join("\n") + stats.gpu;
    if (box.dataset.key === key) {
      return;
    }
    box.dataset.key = key;
    box.clear();
    for (const l of lines) {
      box.label(l);
    }
    if (stats.gpu === "failed") {
      const b = box.button("Retry", () => getRenderer().retry());
      b.description = "Try to start the GPU again";
    }
  }

  copy() {
    return UIBase.createElement(RenderEditor.define().tagname);
  }
}
simple.Editor.register(RenderEditor);
