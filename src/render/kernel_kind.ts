import { DebugView, RenderMode } from "../core/document/render_enums.js";
import type { RenderSettings } from "../core/document/render_settings.js";

/** Which trace kernel renders a scene. */
export type KernelKind = "preview" | "path";

/** The kernel the settings ask for. Debug views are always drawn by the preview kernel. */
export function kernelKind(rs: RenderSettings): KernelKind {
  return rs.mode === RenderMode.PATH_TRACE && rs.debugView === DebugView.NONE ? "path" : "preview";
}

/** Samples per pixel the kernel stops at. */
export function sampleTarget(rs: RenderSettings, kind: KernelKind): number {
  return Math.max(1, kind === "path" ? rs.targetSamples : rs.previewSamples);
}
