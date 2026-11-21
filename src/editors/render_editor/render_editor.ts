import { simple, UIBase, PanelFlags, type IAreaDef, type PanelManager, type Container } from "../../pathux.js";
import { getGpu, type GpuInfo } from "../../render/gpu/device.js";

/**
 * The render canvas. Phase 1 only clears the canvas through WebGPU and reports adapter
 * info, which doubles as the probe of NW.js's WebGPU support.
 */
export class RenderEditor extends simple.Editor {
  canvas: HTMLCanvasElement;
  gpuContext: GPUCanvasContext | undefined;
  gpuInfo: GpuInfo | undefined;
  gpuError: string | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private infoBox: Container | undefined;

  constructor() {
    super();
    this.canvas = document.createElement("canvas");
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.display = "block";
  }

  static define(): IAreaDef {
    return {
      tagname: "render-editor-x",
      areaname: "render_editor",
      uiname: "Render",
      description: "Real-time render of the implicit surface",
    };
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
        c.prop(`${rs}.targetSamples`);
        c.prop(`${rs}.maxBounces`);
        c.prop(`${rs}.denoise`);
        c.prop(`${rs}.exposure`);
        c.prop(`${rs}.tonemap`);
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
      id: "gpu_info",
      title: "GPU",
      dock: "right",
      minSize: [200, undefined],
      build: (c) => {
        this.infoBox = c.col();
        this.rebuildInfo();
      },
    });
  }

  init() {
    super.init();
    const center = this.makePanels(this.container);
    center.style.flexGrow = "1";
    center.style.minHeight = "0";
    center.shadow.appendChild(this.canvas);

    this.resizeObserver = new ResizeObserver((entries) => this.onCanvasResize(entries));
    this.resizeObserver.observe(this.canvas, { box: "device-pixel-content-box" });

    void this.initGpu();
  }

  private onCanvasResize(entries: ResizeObserverEntry[]) {
    for (const e of entries) {
      const box = e.devicePixelContentBoxSize?.[0];
      const w = box ? box.inlineSize : Math.round(e.contentRect.width * devicePixelRatio);
      const h = box ? box.blockSize : Math.round(e.contentRect.height * devicePixelRatio);
      this.canvas.width = Math.max(1, w);
      this.canvas.height = Math.max(1, h);
    }
    this.drawFrame();
  }

  private async initGpu() {
    try {
      const gpu = await getGpu();
      const ctx = this.canvas.getContext("webgpu");
      if (!ctx) {
        throw new Error("canvas.getContext('webgpu') returned null");
      }
      ctx.configure({ device: gpu.device, format: gpu.format, alphaMode: "opaque" });
      this.gpuContext = ctx;
      this.gpuInfo = gpu.info;
    } catch (error) {
      this.gpuError = (error as Error).message;
      console.error(error);
    }
    this.rebuildInfo();
    this.drawFrame();
  }

  private rebuildInfo() {
    const box = this.infoBox;
    if (!box) {
      return;
    }
    box.clear();
    if (this.gpuError) {
      box.label(`WebGPU error: ${this.gpuError}`);
      return;
    }
    if (!this.gpuInfo) {
      box.label("Initializing WebGPU…");
      return;
    }
    box.label(`Adapter: ${this.gpuInfo.adapter}`);
    box.label(`Arch: ${this.gpuInfo.architecture}`);
    for (const [k, v] of Object.entries(this.gpuInfo.limits)) {
      box.label(`${k}: ${v}`);
    }
  }

  drawFrame() {
    const ctx = this.gpuContext;
    if (!ctx) {
      return;
    }
    void getGpu().then(({ device }) => {
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.getCurrentTexture().createView(),
            clearValue: { r: 0.07, g: 0.08, b: 0.1, a: 1 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      pass.end();
      device.queue.submit([enc.finish()]);
    });
  }

  copy() {
    return UIBase.createElement(RenderEditor.define().tagname);
  }
}
simple.Editor.register(RenderEditor);
