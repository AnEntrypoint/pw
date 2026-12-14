const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { finishTest } = require('./support.cjs');

const BIN = path.join(__dirname, '..', 'bin', 'playwriter-project');
const EXEC_BUDGET_MS = 10000;

(async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-overlay-'));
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
  try {
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'overlay', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const page = "state.page = await context.newPage(); await state.page.goto('data:text/html,<button id=b>go</button><div style=\"position:fixed;inset:0;background:rgba(0,0,0,.5)\"></div>'); return 'ready'";
    const ready = await call('tools/call', { name: 'execute', arguments: { code: page } });
    assert.match(ready.result.content[0].text, /ready/, 'the page with an overlay is open');
    const began = Date.now();
    const blocked = await call('tools/call', { name: 'execute', arguments: { code: "await state.page.locator('#b').click(); return 'clicked'" } });
    const took = Date.now() - began;
    const text = blocked.result.content.map((block) => block.text).join(' ');
    assert.equal(blocked.result.isError, true, 'a click blocked by an overlay is an error');
    assert.match(text, /intercepts pointer events/, 'the reply gives the reason: ' + text.slice(0, 300));
    assert.ok(took < EXEC_BUDGET_MS, `the reply comes back inside the ${EXEC_BUDGET_MS} ms snippet budget, took ${took} ms`);
    console.log(`overlay-fail-fast: blocked click failed in ${took} ms with the reason \"intercepts pointer events\"`);
  } finally {
    child.kill('SIGTERM');
  }
  await finishTest('overlay-fail-fast', { graceMs: 40000 });
  console.log(fs.readFileSync(path.join(proj, '.playwriter', 'gate.log'), 'utf8').split('\n').slice(-12).join('\n'));
  fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  console.log('overlay-fail-fast: all checks passed');
})().catch(async (error) => {
  console.error(`overlay-fail-fast: FAILED: ${error.message}`);
  await finishTest('overlay-fail-fast').catch(() => {});
  process.exitCode = 1;
});
