const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { finishTest, mcpSession } = require('./support.cjs');

const hasGpu = process.platform === 'linux' && fs.existsSync('/dev/dri');
if (!hasGpu) {
  console.log('webgpu: skipped, this host has no /dev/dri');
  process.exit(0);
}

const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-webgpu-'));
const EXPECT = process.env.PWP_EXPECT_VENDOR || '';

const PROBE = async () => {
  const run = async () => {
    if (!navigator.gpu) return { error: 'no navigator.gpu' };
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { error: 'no adapter' };
    const device = await adapter.requestDevice();
    const storage = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const module = device.createShaderModule({ code: '@group(0) @binding(0) var<storage, read_write> o: array<u32>; @compute @workgroup_size(1) fn main() { o[0] = 1234u; }' });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: storage } }] });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(storage, 0, readback, 0, 4);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const value = new Uint32Array(readback.getMappedRange())[0];
    const info = adapter.info;
    return { vendor: info.vendor, architecture: info.architecture, description: info.description, fallback: Boolean(info.isFallbackAdapter), value };
  };
  return run().catch((error) => ({ error: error.message }));
};

(async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><title>webgpu</title>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const session = mcpSession(PROJ, { PLAYWRITER_WEBGPU: '1', PLAYWRITER_CHROMIUM_ARGS: '--enable-unsafe-webgpu --enable-features=Vulkan' });
  try {
    await session.initialize();
    await session.exec(`state.page = await context.newPage(); await state.page.goto('${url}'); return 'open'`);
    const text = await session.exec(`return 'GPU=' + JSON.stringify(await state.page.evaluate(${PROBE.toString()}))`);
    const found = /GPU=(\{[^\n]*\})/.exec(text);
    assert.ok(found, `the probe returned no result: ${text.slice(0, 600)}`);
    const gpu = JSON.parse(found[1]);
    console.log(`webgpu: ${found[1]}`);
    assert.equal(gpu.error, undefined, `WebGPU is not usable through playwriter: ${gpu.error}`);
    assert.equal(gpu.fallback, false, 'the adapter is hardware, not a software fallback');
    assert.notEqual(gpu.architecture, 'swiftshader', 'the adapter is not SwiftShader');
    assert.equal(gpu.value, 1234, 'a compute shader ran and its result was read back');
    if (EXPECT) assert.equal(gpu.vendor, EXPECT, 'the selected GPU is the one asked for');
    await session.exec('await state.page.close(); return 1');
    await session.end();
    await finishTest('webgpu', { graceMs: 30000 });
    server.close();
    fs.rmSync(PROJ, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    console.log('webgpu: ok');
    process.exit(0);
  } catch (error) {
    session.stop();
    await finishTest('webgpu').catch(() => {});
    server.close();
    console.error(`webgpu: FAILED: ${error.message}`);
    console.error(`project kept for inspection: ${PROJ}`);
    process.exit(1);
  }
})();
