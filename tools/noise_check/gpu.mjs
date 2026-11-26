/**
 * Runs tools/noise_check.mjs's shaders in the app over CDP. The page keeps a device, the
 * wavelet tile and the uploaded cases in one global between calls, so each case goes up once;
 * close() destroys them. Buffers travel as base64.
 */
import { connectApp } from "../cdp.mjs";

/** Runs in the app's page. */
async function page(op, payload) {
  const U = GPUBufferUsage;
  const fromBase64 = (s) => {
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  };
  const toBase64 = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(s);
  };
  if (op === "close") {
    globalThis.__noiseCheck?.device.destroy();
    delete globalThis.__noiseCheck;
    return null;
  }
  if (op === "open") {
    globalThis.__noiseCheck?.device.destroy();
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();
    const tileBytes = fromBase64(payload.tile);
    const tile = device.createBuffer({ size: tileBytes.length, usage: U.STORAGE | U.COPY_DST });
    device.queue.writeBuffer(tile, 0, tileBytes);
    globalThis.__noiseCheck = { device, tile, cases: new Map() };
    return null;
  }
  const S = globalThis.__noiseCheck;
  const device = S.device;
  if (op === "upload") {
    for (const c of payload) {
      const bytes = fromBase64(c.data);
      const buf = device.createBuffer({ size: bytes.length, usage: U.STORAGE | U.COPY_DST });
      device.queue.writeBuffer(buf, 0, bytes);
      S.cases.set(c.id, { buf, count: c.count });
    }
    return null;
  }
  // "run": one shader over some cases
  const mod = device.createShaderModule({ code: payload.code });
  const errs = (await mod.getCompilationInfo()).messages.filter((m) => m.type === "error");
  if (errs.length > 0) {
    const lines = payload.code.split("\n");
    throw new Error(errs.map((m) => `${m.lineNum}: ${m.message} | ${lines[m.lineNum - 1]}`).join("\n"));
  }
  const pipe = await device.createComputePipelineAsync({ layout: "auto", compute: { module: mod, entryPoint: "main" } });
  const tileGroup = device.createBindGroup({ layout: pipe.getBindGroupLayout(1), entries: [{ binding: 8, resource: { buffer: S.tile } }] });
  const out = [];
  for (const id of payload.cases) {
    const c = S.cases.get(id);
    const size = c.count * payload.outFloats * 4;
    const res = device.createBuffer({ size, usage: U.STORAGE | U.COPY_SRC });
    const back = device.createBuffer({ size, usage: U.MAP_READ | U.COPY_DST });
    const bg = device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: c.buf } },
        { binding: 1, resource: { buffer: res } },
      ],
    });
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.setBindGroup(1, tileGroup);
    pass.dispatchWorkgroups(Math.ceil(c.count / 64));
    pass.end();
    enc.copyBufferToBuffer(res, 0, back, 0, size);
    device.queue.submit([enc.finish()]);
    await back.mapAsync(GPUMapMode.READ);
    out.push(toBase64(new Uint8Array(back.getMappedRange().slice(0))));
    back.destroy();
    res.destroy();
  }
  return out;
}

const toB64 = (f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString("base64");
const fromB64 = (s) => {
  const b = Buffer.from(s, "base64");
  return new Float32Array(new Uint8Array(b).buffer);
};

/** A session on the app's GPU. */
export async function openGpu(cdpArgs, tile) {
  const cdp = await connectApp(cdpArgs);
  const call = async (op, payload) => {
    const r = await cdp.send("Runtime.evaluate", {
      expression: `(${page.toString()})(${JSON.stringify(op)}, ${JSON.stringify(payload)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  };
  await call("open", { tile: toB64(tile) });
  const uploaded = new Set();
  return {
    /** Runs `code` over the cases and returns each case's results. */
    async run(code, cases, outFloats) {
      const fresh = cases.filter((c) => !uploaded.has(c.id));
      // a few cases per call keeps each message small
      for (let i = 0; i < fresh.length; i += 4) {
        await call("upload", fresh.slice(i, i + 4).map((c) => ({ id: c.id, count: c.count, data: toB64(c.items) })));
      }
      fresh.forEach((c) => uploaded.add(c.id));
      return (await call("run", { code, cases: cases.map((c) => c.id), outFloats })).map(fromB64);
    },
    async close() {
      try {
        await call("close", null);
      } finally {
        cdp.close();
      }
    },
  };
}
