const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { finishTest } = require('./support.cjs');

const LIB = path.join(__dirname, '..', 'lib', 'ws-frames.js');

const CHILD = `
const { wsMessages } = require(process.argv[1]);
const frame = (payload) => {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x81, n])
    : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255])
    : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); return b; })();
  return Buffer.concat([head, Buffer.from(payload)]);
};
const cut = (buf, sizes) => {
  const out = [];
  let at = 0;
  for (const size of sizes) { out.push(buf.subarray(at, at + size)); at += size; }
  out.push(buf.subarray(at));
  return out;
};
const run = (chunks, wanted) => {
  const delivered = [];
  const feed = wsMessages((text) => delivered.push(text.length), wanted);
  for (const chunk of chunks) feed(chunk);
  return delivered;
};
const big = frame(Buffer.from('x'.repeat(70000)));
const small = frame(Buffer.from('{"id":1}'));
const cases = {
  skippedFrameSpanningChunks: run([...cut(big, [4, 996]), small], () => true),
  skippedFrameHeaderOnlyChunk: run([big.subarray(0, 10), big.subarray(10), small], () => true),
  tappedFrame: run([frame(Buffer.from('y'.repeat(2000)))], () => true),
  untappedFrame: run([frame(Buffer.from('z'.repeat(100))), small], () => false),
  emptyTappedFrame: run([frame(Buffer.alloc(0)), small], () => true),
  tappedFrameSplitInHead: run(cut(small, [3, 2]), () => true),
};
process.stdout.write(JSON.stringify(cases));
`;

const child = spawnSync(process.execPath, ['-e', CHILD, LIB], { encoding: 'utf8', timeout: 10000 });

(async () => {
  assert.notEqual(child.error?.code, 'ETIMEDOUT', 'the frame parser returns on a skipped frame that spans chunks (it spun forever before)');
  assert.equal(child.status, 0, `the frame parser child exits 0: ${child.stderr}`);
  const cases = JSON.parse(child.stdout);
  assert.deepEqual(cases.skippedFrameSpanningChunks, [8], 'a skipped frame that spans chunks delivers only the frame after it');
  assert.deepEqual(cases.skippedFrameHeaderOnlyChunk, [8], 'a skipped frame whose header ends a chunk delivers only the frame after it');
  assert.deepEqual(cases.tappedFrame, [2000], 'a tapped frame is delivered whole');
  assert.deepEqual(cases.untappedFrame, [], 'a frame the filter refuses is not delivered');
  assert.deepEqual(cases.emptyTappedFrame, [0, 8], 'an empty tapped frame is delivered');
  assert.deepEqual(cases.tappedFrameSplitInHead, [8], 'a frame split inside its header is delivered once');
  console.log('ok: skipped, tapped, empty and split frames are parsed and the parser returns');

  await finishTest('ws-frames');
  console.log('ws-frames: all checks passed');
})().catch(async (error) => {
  console.error(`ws-frames: FAILED: ${error.message}`);
  await finishTest('ws-frames').catch(() => {});
  process.exitCode = 1;
});
