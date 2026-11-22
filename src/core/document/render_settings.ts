import { nstructjs, Vector3, type DataAPI, type DataStruct, type StructReader } from "../../pathux_core.js";

export enum RenderMode {
  PREVIEW = 0,
  PATH_TRACE = 1,
}

export enum DebugView {
  NONE = 0,
  STEPS = 1,
  NORMALS = 2,
}

export enum Tonemap {
  AGX = 0,
  ACES = 1,
  NONE = 2,
}

/** Per-file render settings. Cameras live in each render editor, not here. */
export class RenderSettings {
  mode = RenderMode.PREVIEW;
  /** Samples per pixel the preview accumulates before it stops. */
  previewSamples = 32;
  targetSamples = 256;
  maxBounces = 4;
  denoise = true;
  exposure = 0.0;
  tonemap = Tonemap.AGX;

  sunDirection = new Vector3([0.45, 0.8, 0.35]);
  sunColor = new Vector3([1.0, 0.95, 0.88]);
  sunStrength = 3.0;
  /** Angular radius in degrees; sets the softness of sun shadows. */
  sunAngle = 1.0;

  skyColor = new Vector3([0.45, 0.6, 0.85]);
  skyStrength = 1.0;
  aoStrength = 1.0;
  debugView = DebugView.NONE;

  static STRUCT = nstructjs.inlineRegister(
    this,
    `
implicit.RenderSettings {
  mode          : int;
  targetSamples : int;
  maxBounces    : int;
  denoise       : bool;
  exposure      : float;
  tonemap       : int;
  sunDirection  : vec3;
  sunColor      : vec3;
  sunStrength   : float;
  sunAngle      : float;
  skyColor      : vec3;
  skyStrength   : float;
  aoStrength    : float;
  previewSamples: int;
  debugView     : int;
}`,
  );

  loadSTRUCT(reader: StructReader<this>) {
    reader(this);
  }

  static defineAPI(api: DataAPI): DataStruct {
    const st = api.mapStruct(RenderSettings, true);

    st.enum("mode", "mode", RenderMode, "Mode", "Preview is fast direct lighting; Path Trace is full global illumination")
      .uiNames({ PREVIEW: "Preview", PATH_TRACE: "Path Trace" });
    st.int("previewSamples", "previewSamples", "Preview Samples", "Samples per pixel the preview accumulates before it stops")
      .range(1, 4096)
      .noUnits();
    st.int("targetSamples", "targetSamples", "Path Trace Samples", "Samples per pixel the path tracer accumulates before the image is final")
      .range(1, 65536)
      .noUnits();
    st.int("maxBounces", "maxBounces", "Max Bounces", "Maximum number of light bounces in path trace mode")
      .range(1, 64)
      .noUnits();
    st.bool("denoise", "denoise", "Denoise", "Denoise the image once the sample target is reached");
    st.float("exposure", "exposure", "Exposure", "Exposure adjustment in stops")
      .range(-16, 16)
      .noUnits();
    st.enum("tonemap", "tonemap", Tonemap, "Tonemap", "How HDR radiance is mapped to display colors")
      .uiNames({ AGX: "AgX", ACES: "ACES", NONE: "None (clamp)" });

    st.vec3("sunDirection", "sunDirection", "Sun Direction", "Direction toward the sun (normalized when rendering)")
      .range(-1, 1)
      .decimalPlaces(3)
      .noUnits();
    st.color3("sunColor", "sunColor", "Sun Color", "Color of the sun light");
    st.float("sunStrength", "sunStrength", "Sun Strength", "Intensity of the sun light")
      .range(0, 1000)
      .noUnits();
    st.float("sunAngle", "sunAngle", "Sun Size", "Angular radius of the sun in degrees; larger values give softer shadows")
      .range(0, 45)
      .noUnits();
    st.color3("skyColor", "skyColor", "Sky Color", "Color of the sky / ambient light");
    st.float("skyStrength", "skyStrength", "Sky Strength", "Intensity of the sky / ambient light")
      .range(0, 1000)
      .noUnits();
    st.enum("debugView", "debugView", DebugView, "Debug View", "Show a diagnostic image instead of the shaded one")
      .uiNames({ NONE: "None", STEPS: "Steps (march cost)", NORMALS: "Normals" });
    st.float("aoStrength", "aoStrength", "AO Strength", "Strength of ambient occlusion in preview mode")
      .range(0, 4)
      .noUnits();
    return st;
  }
}
