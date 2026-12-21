/**
 * The path tracer's checks. Each has a name, run(patches), which returns failure messages,
 * and `broken`: patches that must make it fail. A patch is { path, preview, denoise }, each
 * an edit of that kernel's text.
 */
import { edit, error, job, mean, run } from "./gpu.mjs";
import { DENOISE_SCENES, FLOOR_AND_BALL, INSIDE, OPEN, PARAM_SURFACE, PLANE, SPHERE, TWIST, matte, scene, shell } from "./scenes.mjs";

const NO_SUN = { sunStrength: 0 };
const WHITE_SKY = "vec3f(1.0)";
const DARK = { skyStrength: 0 };
const pct = (x) => `${(x * 100).toFixed(2)}%`;
const replace = (from, to) => (k) => edit(k, from, to);

/** Says what was measured, and remembers it as a failure if it's out of range. */
class Report {
  failures = [];
  constructor(verbose) {
    this.verbose = verbose;
  }
  near(what, got, want, tolerance) {
    const ok = Math.abs(got - want) <= tolerance;
    this.say(ok, `${what}: ${got.toFixed(4)}, expected ${want.toFixed(4)} within ${tolerance}`);
  }
  below(what, got, limit) {
    this.say(got <= limit, `${what}: ${got.toPrecision(3)}, at most ${limit}`);
  }
  say(ok, text) {
    if (!ok) {
      this.failures.push(text);
    }
    if (this.verbose) {
      console.log(`     ${ok ? " " : "X"} ${text}`);
    }
  }
}

async function images(jobs) {
  return run(jobs.map(job));
}

export function makeChecks({ full }) {
  return [
    {
      name: "a white surface reflects all light, at every angle and roughness",
      broken: [
        { path: replace("let multi = 1.0 + f0 * (1.0 / e.x - 1.0);", "let multi = vec3f(1.0);") },
        { path: (k) => edit(edit(k, "const LATER_MARCH = 384u;", "const LATER_MARCH = 256u;"), "const RELAX = 1.6;", "const RELAX = 0.9;") },
      ],
      async run(rep, p) {
        const s = scene(PLANE, PARAM_SURFACE);
        const kinds = [
          ["metal", 1, 0.5],
          ["dielectric", 0, 0.5],
          ["strong dielectric", 0, 1],
          ["no specular", 0, 0],
        ];
        const cases = [];
        for (const [kind, metal, spec] of kinds) {
          for (const rough of full ? [0.03, 0.1, 0.2, 0.35, 0.5, 0.7, 0.85, 1] : [0.1, 0.5, 1]) {
            for (const pitch of [1, 2, 4, 20, 89]) {
              cases.push({ kind, metal, spec, rough, pitch });
            }
          }
        }
        const r = await images(
          cases.map((c) => ({
            scene: s,
            params: [1, 1, 1, c.rough, c.metal, c.spec, 0, 0],
            cam: { pitch: c.pitch, distance: 2, fov: 0.2 },
            rs: { ...NO_SUN, maxBounces: 1 },
            sky: WHITE_SKY,
            w: 16,
            h: 16,
            spp: full ? 512 : 128,
            patch: p.path,
          }))
        );
        // the closest to grazing, reflections run along the plane until they're out of steps
        cases.forEach((c, i) => rep.near(`${c.kind}, roughness ${c.rough}, ${c.pitch} degrees`, mean(r[i].rgb), 1, c.pitch === 1 && c.rough <= 0.1 ? 0.12 : c.pitch <= 4 ? 0.05 : 0.02));
      },
    },
    {
      name: "white scenes disappear in a white sky",
      broken: [{ path: replace("through *= e.f / e.pdf;", "through *= 0.98 * e.f / e.pdf;") }],
      async run(rep, p) {
        const o = { rs: { ...NO_SUN, maxBounces: 64 }, sky: WHITE_SKY, w: 160, h: 120, spp: 128, patch: p.path };
        const white = (metal, rough) => `Surface(vec3f(1.0), ${rough}, ${metal}, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))`;
        const r = await images([
          { ...o, scene: scene(FLOOR_AND_BALL, matte("1.0")) },
          { ...o, scene: scene(FLOOR_AND_BALL, white("1.0", "0.6")) },
          { ...o, scene: scene(FLOOR_AND_BALL, white("0.0", "0.3")) },
          { ...o, scene: scene(TWIST, matte("1.0")), cam: { distance: 8 } },
        ]);
        rep.near("matte", mean(r[0].rgb), 1, 0.004);
        rep.near("metal", mean(r[1].rgb), 1, 0.015);
        rep.near("plastic", mean(r[2].rgb), 1, 0.01);
        rep.near("twisted box", mean(r[3].rgb), 1, 0.01);
      },
    },
    {
      name: "a plane under the sun is exactly its color",
      broken: [{ path: replace("return frame.sun_color.rgb / frame.sun_color.w;", "return frame.sun_color.rgb / (PI * frame.sun_color.w);") }],
      async run(rep, p) {
        for (const sunAngle of [0.05, 1, 10]) {
          const rs = { ...DARK, sunDirection: [0, 1, 0], sunColor: [1, 1, 1], sunStrength: 1, sunAngle, maxBounces: 1 };
          const [r] = await images([{ scene: scene(PLANE, matte("0.6")), rs, cam: { pitch: 89 }, w: 32, h: 32, spp: 256, patch: p.path }]);
          rep.near(`sun of ${sunAngle} degrees`, mean(r.rgb), 0.6, 0.001);
        }
      },
    },
    {
      name: "subsurface scattering returns the color of a plane under the sun",
      broken: [{ path: replace("through *= walk_albedo;", "through *= 0.9 * walk_albedo;") }],
      async run(rep, p) {
        const rs = { ...DARK, sunDirection: [0, 1, 0], sunColor: [1, 1, 1], sunStrength: 1, sunAngle: 1, maxBounces: 1 };
        for (const radius of [0.02, 0.2]) {
          for (const a of [0.3, 0.6, 0.9]) {
            const s = scene(PLANE, `Surface(vec3f(${a}), 1.0, 0.0, vec3f(0.0), 0.0, si.N, 1.0, vec3f(${radius}))`, true);
            const [r] = await images([{ scene: s, rs, cam: { pitch: 89 }, w: 32, h: 32, spp: 256, patch: p.path }]);
            rep.near(`color ${a}, radius ${radius}`, mean(r.rgb), a, 0.015);
          }
        }
        // the radii differ by channel; each channel still returns its own color
        const mixed = scene(PLANE, "Surface(vec3f(0.9, 0.6, 0.3), 1.0, 0.0, vec3f(0.0), 0.0, si.N, 1.0, vec3f(0.02, 0.2, 1.0))", true);
        const [m] = await images([{ scene: mixed, rs, cam: { pitch: 89 }, w: 32, h: 32, spp: 512, patch: p.path }]);
        [0.9, 0.6, 0.3].forEach((want, c) => {
          const ch = m.rgb.filter((_, i) => i % 3 === c);
          rep.near(`radii 0.02, 0.2, 1: channel ${c}`, ch.reduce((x, y) => x + y, 0) / ch.length, want, 0.03);
        });
      },
    },
    {
      name: "a white surface with subsurface scattering reflects all light",
      broken: [{ path: replace("through *= walk_albedo;", "through *= 0.97 * walk_albedo;") }],
      async run(rep, p) {
        const o = { rs: { ...NO_SUN, maxBounces: 64 }, sky: WHITE_SKY, w: 160, h: 120, spp: 128, patch: p.path };
        const white = (radius) => `Surface(vec3f(1.0), 1.0, 0.0, vec3f(0.0), 0.0, si.N, 1.0, vec3f(${radius}))`;
        const cases = [
          ["ball, radius 0.02", scene(FLOOR_AND_BALL, white(0.02), true)],
          ["ball, radius 0.2", scene(FLOOR_AND_BALL, white(0.2), true)],
          ["ball, radius 1", scene(FLOOR_AND_BALL, white(1), true)],
          ["twisted box, radius 0.2", scene(TWIST, white(0.2), true), { distance: 8 }],
        ];
        const split = `Surface(vec3f(1.0), 1.0, 0.0, vec3f(0.0), 0.0, si.N, 1.0, vec3f(0.02, 0.2, 1.0))`;
        cases.push(["ball, radii 0.02, 0.2 and 1", scene(FLOOR_AND_BALL, split, true)]);
        const r = await images(cases.map(([, s, cam]) => ({ ...o, scene: s, cam })));
        cases.forEach(([name], i) => rep.near(name, mean(r[i].rgb), 1, 0.01));
      },
    },
    {
      name: "the sun by light sampling, by chance and by both",
      broken: [{ path: replace("power_weight(sun_pdf, e.pdf), SUN_BY_CHANCE)", "0.5, SUN_BY_CHANCE)") }],
      async run(rep, p) {
        const only = (name) => (k) => edit(k, `const ${name} = true;`, `const ${name} = false;`);
        const base = p.path ?? ((k) => k);
        for (const sunAngle of [0.05, 1, 10, 45]) {
          for (const rough of [0.1, 0.4, 1]) {
            // below a degree, chance hits are too rare to compare with
            const chance = sunAngle >= 10;
            const o = {
              scene: scene(FLOOR_AND_BALL, PARAM_SURFACE),
              params: [0.8, 0.8, 0.8, rough, 0, 0.5, 0, 0],
              rs: { ...DARK, sunAngle, maxBounces: 2 },
              w: 96,
              h: 72,
              spp: chance ? 1024 : 256,
            };
            const jobs = [{ ...o, patch: base }, { ...o, patch: only("SUN_BY_CHANCE") }];
            if (chance) {
              jobs.push({ ...o, patch: only("SUN_BY_LIGHT") });
            }
            const [both, light, byChance] = (await images(jobs)).map((r) => {
              // without the sky: the disk seen directly is the same in all three
              let s = 0;
              for (let i = r.w * 3 * Math.floor(r.h / 2); i < r.rgb.length; i++) {
                s += r.rgb[i];
              }
              return s / (r.rgb.length / 2);
            });
            rep.near(`${sunAngle} degrees, roughness ${rough}: both / light`, both / light, 1, 0.015);
            if (chance) {
              rep.near(`${sunAngle} degrees, roughness ${rough}: both / chance`, both / byChance, 1, 0.02);
            }
          }
        }
      },
    },
    {
      name: "a closed room is as bright at every resolution, and dark without a lamp",
      broken: [{ path: replace("const NEAR_NORMAL = 4e-4;", "const NEAR_NORMAL = 3e-2;") }],
      async run(rep, p) {
        const lamp = "Surface(vec3f(0.8), 1.0, 0.0, select(vec3f(0.0), vec3f(5.0), si.P.y > 3.5 && length(si.P.xz) < 1.5), 0.0, si.N, 0.0, vec3f(0.2))";
        const cam = { distance: 3.7, fov: 60 };
        const sizes = [
          [64, 48, 512],
          [256, 192, 128],
          [640, 480, full ? 64 : 24],
        ];
        const lit = (await images(sizes.map(([w, h, spp]) => ({ scene: scene(INSIDE, lamp), cam, rs: { ...NO_SUN, ...DARK, maxBounces: 32 }, w, h, spp, patch: p.path })))).map((r) =>
          mean(r.rgb)
        );
        rep.near("height 48 / 480", lit[0] / lit[2], 1, 0.015);
        rep.near("height 192 / 480", lit[1] / lit[2], 1, 0.015);
        const leak = await images(
          [
            [80, 60, 0.1],
            [180, 135, 0.1],
            [80, 60, 0.2],
          ].map(([w, h, t]) => ({ scene: scene(shell(t), "surface_default(si.N)"), cam, rs: { maxBounces: 8, skyColor: [1, 1, 1] }, w, h, spp: 64, patch: p.path }))
        );
        leak.forEach((r, i) => rep.below(`unlit room ${i}`, mean(r.rgb), 1e-7));
      },
    },
    {
      name: "a lamp's light scales with its strength",
      broken: [{ path: replace("if (scatterings == 1u || frame.pt.y <= 0.0) {", "if (false) {") }, { path: replace("if (scatterings == 0u) {", "if (scatterings < 3u) {") }],
      async run(rep, p) {
        const at = (n) => scene(dist2(), `Surface(vec3f(0.6), 1.0, 0.0, select(vec3f(0.0), vec3f(${n}.0), id == 1u), 0.0, si.N, 0.0, vec3f(0.2))`);
        const o = { rs: { ...NO_SUN, ...DARK, maxBounces: 4 }, cam: { pitch: 60 }, w: 96, h: 72, spp: 256, patch: p.path };
        const r = await images([1, 10, 40, 400].map((n) => ({ ...o, scene: at(n) })));
        // what the camera sees directly is clamped, so pixels with any lamp in them are left out
        const [lamp] = await images([{ ...o, scene: scene(dist2(), "Surface(vec3f(0.0), 1.0, 0.0, select(vec3f(0.0), vec3f(1.0), id == 1u), 0.0, si.N, 0.0, vec3f(0.2))") }]);
        const floor = r.map((x) => {
          let s = 0;
          for (let i = 0; i < x.rgb.length; i += 3) {
            s += lamp.rgb[i] > 0 ? 0 : x.rgb[i];
          }
          return s;
        });
        [10, 40, 400].forEach((n, i) => rep.near(`x${n}`, floor[i + 1] / floor[0] / n, 1, 0.002));
      },
    },
    {
      name: "preview and path agree in direct sunlight",
      broken: [{ preview: replace("* PI * frame.sun_color.rgb * sh", "* frame.sun_color.rgb * sh") }, { preview: replace("bsdf_make(s, v.z, 0.0)", "bsdf_make(s, v.z, 0.7)") }],
      async run(rep, p) {
        for (const [what, rough, metal] of [
          ["matte", 1, 0],
          ["plastic", 0.5, 0],
          ["glossy plastic", 0.3, 0],
          ["metal", 0.5, 1],
          ["rough metal", 1, 1],
        ]) {
          const o = {
            scene: scene(SPHERE, PARAM_SURFACE),
            params: [0.8, 0.6, 0.4, rough, metal, 0.5, 0, 0],
            rs: { ...DARK, sunAngle: 0.5, maxBounces: 1 },
            w: 96,
            h: 72,
          };
          const [a, b] = await images([
            { ...o, kind: "preview", spp: 64, patch: p.preview },
            { ...o, spp: 256, patch: p.path },
          ]);
          rep.near(what, mean(a.rgb) / mean(b.rgb), 1, 0.02);
        }
      },
    },
    {
      name: "odd inputs stay finite and keep their samples",
      broken: [{ path: replace("if (!finite_surface(s)) {", "if (false) {") }],
      async run(rep, p) {
        const o = { w: 32, h: 24, spp: 16, denoise: true, patch: p.path };
        const inf = "bitcast<f32>(0x7f800000u + u32(params[0].x))";
        const cases = [
          ["camera inside a shape", { scene: scene(SPHERE, "surface_default(si.N)"), cam: { distance: 0.5 } }],
          ["infinite emission", { scene: scene(FLOOR_AND_BALL, `Surface(vec3f(0.8), 0.5, 0.0, vec3f(select(0.0, ${inf}, si.P.y > 0.0)), 0.5, si.N, 0.0, vec3f(0.2))`) }],
          ["infinite color", { scene: scene(FLOOR_AND_BALL, `Surface(vec3f(select(0.5, ${inf}, si.P.y > 0.0)), 0.5, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))`) }],
          ["huge emission", { scene: scene(FLOOR_AND_BALL, "Surface(vec3f(0.8), 0.5, 0.0, vec3f(select(0.0, 1e30, si.P.y > 0.0)), 0.5, si.N, 0.0, vec3f(0.2))") }],
          ["black", { scene: scene(FLOOR_AND_BALL, "Surface(vec3f(0.0), 0.5, 0.0, vec3f(0.0), 0.0, si.N, 0.0, vec3f(0.2))") }],
          ["nothing", { scene: scene("sdf_empty(p)", "surface_default(si.N)") }],
          ["no sun, no sky", { scene: OPEN, rs: { ...NO_SUN, ...DARK } }],
          ["sun below the horizon", { scene: OPEN, rs: { sunDirection: [0.3, -0.8, 0.2] } }],
          ["64 bounces", { scene: OPEN, rs: { maxBounces: 64 } }],
        ];
        const r = await images(cases.map(([, c]) => ({ ...o, ...c })));
        cases.forEach(([what], i) => {
          const finite = [...r[i].rgb, ...r[i].denoised].every(Number.isFinite);
          const kept = [...r[i].count].filter((c) => c === o.spp).length / r[i].count.length;
          rep.say(finite, `${what}: finite`);
          rep.below(`${what}: evaluations per sample`, r[i].iters, 300);
          rep.say(kept > 0.999, `${what}: ${pct(kept)} of pixels kept every sample`);
        });
      },
    },
    {
      name: "the denoiser beats the noisy image",
      broken: [{ denoise: (k) => edit(edit(k, "const LIMIT = 1.0;", "const LIMIT = 1e6;"), "const LUMINANCE_SIGMA = 2.0;", "const LUMINANCE_SIGMA = 40.0;") }, { denoise: replace("const LIMIT = 1.0;", "const LIMIT = 0.02;") }],
      async run(rep, p) {
        const size = { w: 200, h: 150 };
        const counts = full ? [1, 2, 4, 16, 64, 256, 1024] : [1, 16, 256];
        for (const [name, s] of Object.entries(DENOISE_SCENES)) {
          const ref = (this.refs[name] ??= (await images([{ ...s, ...size, spp: full ? 8192 : 2048, seed: 99 }]))[0].rgb);
          const r = await images(counts.map((spp) => ({ ...s, ...size, spp, denoise: true, denoisePatch: p.denoise })));
          counts.forEach((spp, i) => {
            const noisy = error(r[i].rgb, ref);
            const ratio = error(r[i].denoised, ref) / noisy;
            rep.below(`${name} at ${spp} (noisy ${noisy.toFixed(4)})`, ratio, name === "mirror" ? 1.5 : spp === 16 ? 0.8 : 1);
          });
        }
      },
      refs: {},
    },
  ];
}

function dist2() {
  return "return sdf_min(sdf_hit(p.y + 1.0, p), as_mat(length(p - vec3f(0.0, 0.6, 0.0)) - 0.5, 1u, p));";
}

export { Report };
