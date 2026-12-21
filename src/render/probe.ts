import type { Document } from "../core/document/document.js";
import { compileDocument, writeParams } from "../graph/codegen/index.js";
import { PARAMS_DECL, WAVELET_DECL } from "../graph/codegen/prelude.js";
import { waveletTile } from "../graph/nodes/noise/wavelet.js";
import { getGpu } from "./gpu/device.js";
import { SceneError } from "./offscreen.js";

export interface PointInfo {
  /** The shape's distance there, negative inside. */
  distance: number;
  /** The id of the nearest surface's material. */
  material: number;
}

const KERNEL = `
@group(0) @binding(1) var<storage, read> probe_in: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> probe_out: array<vec4f>;

@compute @workgroup_size(1) fn probe(@builtin(global_invocation_id) id: vec3u) {
  // keeps both in the layout for a scene that uses neither
  _ = params[0];
  _ = wavelet_tile[0];
  let h = sdf_root(probe_in[id.x].xyz);
  probe_out[id.x] = vec4f(h.d, f32(h.mat), 0.0, 0.0);
}`;

/** Evaluates a document's shape at some points on the GPU. */
export async function probe(doc: Document, points: readonly (readonly number[])[]): Promise<PointInfo[]> {
  const scene = compileDocument(doc);
  const errors = scene.messages.filter((m) => !m.warning);
  if (errors.length > 0) {
    throw new SceneError(errors);
  }
  const { device } = await getGpu();
  const module = device.createShaderModule({ label: "probe", code: `${PARAMS_DECL}\n${WAVELET_DECL}\n${scene.wgsl}${KERNEL}` });
  const pipeline = await device.createComputePipelineAsync({ label: "probe", layout: "auto", compute: { module, entryPoint: "probe" } });

  const U = GPUBufferUsage;
  const filled = (data: Float32Array<ArrayBuffer>) => {
    const b = device.createBuffer({ size: data.byteLength, usage: U.STORAGE | U.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  const params = new Float32Array(Math.max(1, scene.paramCount) * 4);
  writeParams(scene, params);
  const bytes = points.length * 16;
  const out = device.createBuffer({ size: bytes, usage: U.STORAGE | U.COPY_SRC });
  const read = device.createBuffer({ size: bytes, usage: U.MAP_READ | U.COPY_DST });
  const buffers: [number, GPUBuffer][] = [
    [0, filled(params)],
    [1, filled(new Float32Array(points.flatMap((p) => [p[0], p[1], p[2], 0])))],
    [2, out],
    [8, filled(waveletTile())],
  ];
  try {
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: buffers.map(([binding, buffer]) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(points.length);
    pass.end();
    enc.copyBufferToBuffer(out, 0, read, 0, bytes);
    device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const v = new Float32Array(read.getMappedRange());
    return points.map((_, i) => ({ distance: v[i * 4], material: v[i * 4 + 1] }));
  } finally {
    read.destroy();
    buffers.forEach(([, b]) => b.destroy());
  }
}
