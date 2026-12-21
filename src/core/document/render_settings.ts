import { nstructjs, Vector3, type DataAPI, type DataStruct, type StructReader } from "../../pathux_core.js";
import { BlueMethod, DebugView, RenderMode, RenderResolution, Tonemap } from "./render_enums.js";

/** Per-file render settings. Cameras live in each render editor, not here. */
export class RenderSettings {
  mode = RenderMode.PREVIEW;
  resolution = RenderResolution.FULL;
  /** Samples per pixel the preview accumulates before it stops. */
  previewSamples = 32;
  targetSamples = 256;
  maxBounces = 4;
  /** Most light a path traced sample may bring from its second bounce on; 0 is no limit. */
  clampIndirect = 0.0;
  useBlue = false;
  blueMethod = BlueMethod.HIERARCHICAL;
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
  /**
   * The view that opening the file and Reset view give the render editor's camera. The defaults
   * are OrbitCamera's. A model that isn't near the origin, or isn't 2 m or so across, sets its own.
   */
  homeTarget = new Vector3([0, 0, 0]);
  homeDistance = 6;
  homeYaw = -40;
  homePitch = 15;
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
  clampIndirect : float;
  useBlue       : bool;
  blueMethod    : int;
  resolution    : int;
  homeTarget    : vec3;
  homeDistance  : float;
  homeYaw       : float;
  homePitch     : float;
}`,
  );

  loadSTRUCT(reader: StructReader<this>) {
    reader(this);
  }

  copy(): RenderSettings {
    const c = Object.assign(new RenderSettings(), this);
    c.sunDirection = new Vector3(this.sunDirection);
    c.sunColor = new Vector3(this.sunColor);
    c.skyColor = new Vector3(this.skyColor);
    c.homeTarget = new Vector3(this.homeTarget);
    return c;
  }

  static defineAPI(api: DataAPI): DataStruct {
    const st = api.mapStruct(RenderSettings, true);

    st.enum("mode", "mode", RenderMode, "Mode", "Preview is fast direct lighting. Path Trace is full global illumination, and shows the preview while the view changes")
      .uiNames({ PREVIEW: "Preview", PATH_TRACE: "Path Trace" });
    st.enum("resolution", "resolution", RenderResolution, "Resolution", "How many pixels are traced. Half traces a quarter of them and stretches the image to fill the canvas")
      .uiNames({ FULL: "Full", HALF: "Half" })
      .descriptions({
        FULL: "One sample per canvas pixel",
        HALF: "Traces half the canvas's width and height, a quarter of the pixels. Each sample takes about a quarter of the time, and the image is softer",
      });
    st.int("previewSamples", "previewSamples", "Preview Samples", "Samples per pixel the preview accumulates before it stops")
      .range(1, 4096)
      .noUnits();
    st.int("targetSamples", "targetSamples", "Path Trace Samples", "Samples per pixel the path tracer accumulates before the image is final")
      .range(1, 65536)
      .noUnits();
    st.int("maxBounces", "maxBounces", "Max Bounces", "How many times light may bounce. 1 is direct light, and each one more adds a bounce of indirect light")
      .range(1, 64)
      .noUnits();
    st.float("clampIndirect", "clampIndirect", "Clamp Indirect", "Limits light from the second bounce on, to remove bright specks. Darkens the image a little; 0 turns it off")
      .range(0, 1000)
      .noUnits();
    st.bool("useBlue", "useBlue", "Use Blue", "Makes the noise from the path tracer's random numbers blue, so it has fewer clumps and denoises better");
    st.enum("blueMethod", "blueMethod", BlueMethod, "Blue Method", "How Use Blue makes the noise blue")
      .uiNames({ ROTATION: "Rotation", HIERARCHICAL: "Hierarchical" })
      .descriptions({
        ROTATION: "Every pixel gets the same random numbers, shifted by a value from a blue noise tile (Georgiev and Fajardo). Works at any sample count, but an image with too few samples shows a pattern",
        HIERARCHICAL: "Gives each pixel its own block of one shared sequence, along a shuffled Z-order curve (Ahmed and Wonka). Is blue only once the pixel has all of the Path Trace Samples",
      });
    st.bool("denoise", "denoise", "Denoise", "Remove the remaining noise once the sample target is reached");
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
      .uiNames({
        NONE: "None",
        STEPS: "Steps (march cost)",
        NORMALS: "Normals",
        MATERIAL: "Material",
        ALBEDO: "Albedo",
        DEPTH: "Depth",
        SLOPE: "Distance slope",
      })
      .descriptions({
        NONE: "Show the shaded image",
        STEPS: "How many times the shape was evaluated for each pixel, from blue to red",
        NORMALS: "Which way the surface faces",
        MATERIAL: "A color for each material",
        ALBEDO: "The share of light each surface reflects",
        DEPTH: "Distance from the camera; nearer is brighter",
        SLOPE: "How fast the shape's distance changes at the surface. Red is 1, the ideal. Less means that a node scales distances down, which costs steps. Edges also read less",
      });
    st.float("aoStrength", "aoStrength", "AO Strength", "Strength of ambient occlusion in preview mode")
      .range(0, 4)
      .noUnits();
    return st;
  }
}
