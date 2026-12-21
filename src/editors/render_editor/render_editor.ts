import { nstructjs, simple, UIBase, PanelFlags, type IAreaDef, type PanelManager, type Container } from "../../pathux.js";
import { ViewDollyOp, ViewOrbitOp, ViewPanOp, type CameraHost } from "../../core/ops/view_ops.js";
import { OrbitCamera } from "../../render/camera.js";
import type { DenoiseState } from "../../render/denoise.js";
import { kernelKind, type KernelKind } from "../../render/kernel_kind.js";
import { getRenderer } from "../../render/renderer.js";
import { RenderView } from "../../render/view.js";

/** How often the Stats panel refreshes, in ms. */
const STATS_MS = 250;

/** Follows the sample count in the Stats panel. */
const DENOISE_TEXT: Record<DenoiseState, string> = {
  off: "",
  running: ", denoising",
  done: ", denoised",
  failed: ", not enough memory to denoise",
};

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
  private stopListening: (() => void) | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private statsBox: Container | undefined;
  private statusLabel: HTMLElement | undefined;
  /** Widgets that only apply to one kernel. */
  private kindWidgets: { kind: KernelKind; widget: HTMLElement }[] = [];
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
    this.view = new RenderView(this, () => getRenderer().kick());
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
        c.prop(`${rs}.resolution`);
        this.kindProp(c, "preview", `${rs}.previewSamples`);
        this.kindProp(c, "path", `${rs}.targetSamples`);
        this.kindProp(c, "path", `${rs}.maxBounces`);
        this.kindProp(c, "path", `${rs}.clampIndirect`);
        this.kindProp(c, "path", `${rs}.denoise`);
        this.kindProp(c, "path", `${rs}.useBlue`);
        this.kindProp(c, "path", `${rs}.blueMethod`);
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
        this.kindProp(c, "preview", `${rs}.aoStrength`);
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
      const reset = header.button("Reset view", () => this.resetCamera());
      reset.description = "Put the camera back where a new file starts it";
      this.statusLabel = header.label("");
      this.statusLabel.style.marginLeft = "8px";
    }

    this.resizeObserver = new ResizeObserver((entries) => this.onCanvasResize(entries));
    this.resizeObserver.observe(this.canvas, { box: "device-pixel-content-box" });

    this.stopListening = window._appstate.onOpened((e) => {
      if (e.resetCameras) {
        this.resetCamera();
      }
    });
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

  private resetCamera() {
    this.camera = new OrbitCamera();
    const rs = window._appstate?.document.renderSettings;
    if (rs !== undefined) {
      this.camera.target.load(rs.homeTarget);
      this.camera.distance = rs.homeDistance;
      this.camera.yaw = rs.homeYaw;
      this.camera.pitch = rs.homePitch;
    }
    this.cameraChanged();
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
    this.stopListening?.();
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

  /** Adds a setting that only applies to one kernel, in a column that updateKindWidgets can hide. */
  private kindProp(c: Container, kind: KernelKind, path: string) {
    const widget = c.col();
    // the labels copy their parent's display, so that can't be the one that's hidden
    widget.col().prop(path);
    this.kindWidgets.push({ kind, widget });
  }

  /** Shows only the settings that are in effect. */
  private updateKindWidgets() {
    const rs = window._appstate?.document.renderSettings;
    if (rs === undefined) {
      return;
    }
    const kind = kernelKind(rs);
    for (const k of this.kindWidgets) {
      const display = k.kind === kind ? "flex" : "none";
      if (k.widget.style.display !== display) {
        k.widget.style.display = display;
      }
    }
  }

  override update() {
    super.update();
    this.updateKindWidgets();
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
    this.rebuildStats(stats);
  }

  private rebuildStats(stats: ReturnType<ReturnType<typeof getRenderer>["stats"]>) {
    const box = this.statsBox;
    if (box === undefined) {
      return;
    }
    const v = this.view;
    const lines = [
      v.stage === "full" ? `Samples: ${v.samples} of ${v.target}${DENOISE_TEXT[v.denoiseState]}` : `Interactive${v.lowKind !== v.kind ? " preview" : ""}, 1/${v.scale * v.pixelScale} resolution`,
      `Traced at ${v.width} x ${v.height}${v.pixelScale > 1 ? " (half resolution)" : ""}`,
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
