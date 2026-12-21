/** Reads the command line of scene.mjs: options, cameras and cuts. */
import { ToolError } from "./scene_app.mjs";

/** Options with a value, and whether they can be given more than once. */
const VALUES = { set: true, only: true, views: false, debug: false, section: false, sweep: false, size: false, samples: false, zoom: false, target: false, out: false, port: false, profile: false };
const SWITCHES = new Set(["path", "force"]);

/** Splits arguments into plain ones and options. A repeatable option gives a list. */
export function parseArgs(args, allowed) {
  const plain = [];
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = args[i].startsWith("--") ? [args[i].slice(2).replace(/=.*/s, ""), /=(.*)/s.exec(args[i])?.[1]] : [];
    if (flag === undefined) {
      plain.push(args[i]);
    } else if (!allowed.includes(flag)) {
      throw new ToolError(`There's no option --${flag} here. There's ${allowed.map((a) => `--${a}`).join(", ")}`);
    } else if (SWITCHES.has(flag)) {
      options[flag] = true;
    } else {
      const value = inline ?? args[++i];
      if (value === undefined) {
        throw new ToolError(`--${flag} needs a value`);
      }
      if (options[flag] !== undefined && !VALUES[flag]) {
        throw new ToolError(`--${flag} is given twice`);
      }
      options[flag] = VALUES[flag] ? [...(options[flag] ?? []), value] : value;
    }
  }
  return { plain, options };
}

export function number(text, what, min = -Infinity) {
  const n = text.trim() === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(n) || n < min) {
    throw new ToolError(`${what} should be a number${min > -Infinity ? ` of at least ${min}` : ""}, not "${text}"`);
  }
  return n;
}

export function point(text, what) {
  const p = text.split(",");
  if (p.length !== 3) {
    throw new ToolError(`${what} is written as x,y,z, not "${text}"`);
  }
  return p.map((c) => number(c, what));
}

/** name=value */
export function assignment(text, flag) {
  const m = /^\s*([A-Za-z_]\w*)\s*=(.*)$/s.exec(text);
  if (m === null) {
    throw new ToolError(`--${flag} is written as name=value, not "${text}"`);
  }
  return [m[1], m[2]];
}

/** Yaw and pitch. The camera can't look straight up or down. */
const VIEWS = { front: [0, 0], back: [180, 0], right: [90, 0], left: [-90, 0], top: [0, 89], bottom: [0, -89] };

/** The cameras for --views, from the scene's home view. */
export function cameras(rs, { views = "home", zoom, target }) {
  const at = target !== undefined ? point(target, "--target") : Array.from(rs.homeTarget);
  const distance = rs.homeDistance / (zoom !== undefined ? number(zoom, "--zoom", 1e-3) : 1);
  return views.split(",").map((v) => {
    const label = v.trim();
    const turned = /^(-?[\d.]+)\/(-?[\d.]+)$/.exec(label);
    const angles = label === "home" ? [rs.homeYaw, rs.homePitch] : turned !== null ? [Number(turned[1]), Math.max(-89, Math.min(89, Number(turned[2])))] : Object.hasOwn(VIEWS, label) ? VIEWS[label] : undefined;
    if (angles === undefined) {
      throw new ToolError(`There's no view "${label}". There's home, ${Object.keys(VIEWS).join(", ")}, or yaw/pitch in degrees, as in 30/20`);
    }
    return { label, target: at, distance, yaw: angles[0], pitch: angles[1] };
  });
}

/** The cut for --section: x=0.5, or x<0.5 and x>0.5 to say which side stays. */
export function section(text, camera) {
  const m = /^\s*([xyz])\s*([=<>])(.*)$/.exec(text);
  if (m === null) {
    throw new ToolError(`--section is written as x=0, x<0 or x>0, not "${text}"`);
  }
  const axis = "xyz".indexOf(m[1]);
  const at = number(m[3], "--section");
  const [yaw, pitch] = [camera.yaw, camera.pitch].map((a) => (a * Math.PI) / 180);
  const eye = camera.target[axis] + camera.distance * [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)][axis];
  // the half away from the camera, so that the cut is in sight
  return { axis, at, keep: m[2] === "=" ? (eye > at ? -1 : 1) : m[2] === "<" ? -1 : 1 };
}
