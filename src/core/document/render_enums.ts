export enum RenderMode {
  PREVIEW = 0,
  PATH_TRACE = 1,
}

/** Diagnostic images, drawn by the preview kernel. */
export enum DebugView {
  NONE = 0,
  STEPS = 1,
  NORMALS = 2,
  MATERIAL = 3,
  ALBEDO = 4,
  DEPTH = 5,
  SLOPE = 6,
}

/** How Use Blue makes the pixels' random numbers blue. */
export enum BlueMethod {
  ROTATION = 0,
  HIERARCHICAL = 1,
}

export enum Tonemap {
  AGX = 0,
  ACES = 1,
  NONE = 2,
}
