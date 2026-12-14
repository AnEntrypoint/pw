const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { finishTest } = require('./support.cjs');

const BIN = path.join(__dirname, '..', 'bin', 'playwriter-project');
const READ_BUDGET_MS = 3000;
const POINTER_BUDGET_MS = 9500;
const SETUP = "state.page = await context.newPage(); await state.page.goto('data:text/html,<button id=b>go</button><input id=i value=v><div style=\"position:fixed;inset:0;background:rgba(0,0,0,.5)\"></div>'); return 'ready'";
const READS = [
  ['textContent', "return await state.page.locator('#b').textContent()", /go/],
  ['innerText', "return await state.page.locator('#b').innerText()", /go/],
  ['inputValue', "return await state.page.locator('#i').inputValue()", /v/],
  ['getAttribute', "return await state.page.locator('#b').getAttribute('id')", /b/],
  ['isVisible', "return await state.page.locator('#b').isVisible()", /true/],
  ['boundingBox', "return JSON.stringify(await state.page.locator('#b').boundingBox())", /width/],
  ['allInnerTexts', "return JSON.stringify(await state.page.locator('#b').allInnerTexts())", /go/],
  ['ariaSnapshot', "return (await state.page.locator('#b').ariaSnapshot()).slice(0, 40)", /button/],
  ['waitForVisible', "await state.page.locator('#b').waitFor({ state: 'visible' }); return 'visible'", /visible/],
];

(async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-overlay-reads-'));
  fs.mkdirSync(path.join(proj, '.git'));
  const child = spawn(process.execPath, [BIN], { cwd: proj, env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0' }, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.on('data', () => {});
  let buf = '';
  let nid = 1;
  const waiting = new Map();
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let at;
    while ((at = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, at);
      buf = buf.slice(at + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nid++;
    const timer = setTimeout(() => reject(new Error(method + ' timed out')), 120000);
    waiting.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const timed = async (code) => {
    const began = Date.now();
    const reply = await call('tools/call', { name: 'execute', arguments: { code } });
    return { reply, took: Date.now() - began, text: reply.result.content.map((block) => block.text).join(' ') };
  };
  try {
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'overlay-reads', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    assert.match((await timed(SETUP)).text, /ready/, 'the page with an overlay is open');
    for (const [name, code, expect] of READS) {
      const { reply, took, text } = await timed(code);
      assert.notEqual(reply.result.isError, true, name + ' returns a value over an overlay: ' + text.slice(0, 200));
      assert.match(text, expect, name + ' returns its value: ' + text.slice(0, 200));
      assert.ok(took < READ_BUDGET_MS, name + ' does not wait on the overlay: took ' + took + ' ms');
    }
    const pointer = await timed("await state.page.locator('#b').hover(); return 'hovered'");
    assert.equal(pointer.reply.result.isError, true, 'a pointer action blocked by an overlay is an error');
    assert.match(pointer.text, /intercepts pointer events/, 'the blocked hover gives the reason: ' + pointer.text.slice(0, 200));
    assert.ok(pointer.took < POINTER_BUDGET_MS, 'the blocked hover fails inside the snippet budget, took ' + pointer.took + ' ms');
    console.log(`overlay-reads: ${READS.length} reads over an overlay returned at once; the blocked hover failed in ${pointer.took} ms with the reason`);
  } finally {
    child.kill('SIGTERM');
  }
  await finishTest('overlay-reads', { graceMs: 40000 });
  fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  console.log('overlay-reads: all checks passed');
})().catch(async (error) => {
  console.error(`overlay-reads: FAILED: ${error.message}`);
  await finishTest('overlay-reads').catch(() => {});
  process.exitCode = 1;
});
