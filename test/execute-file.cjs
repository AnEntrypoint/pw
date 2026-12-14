const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { finishTest } = require('./support.cjs');

const BIN = path.join(__dirname, '..', 'bin', 'playwriter-project');

(async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-execute-file-'));
  fs.mkdirSync(path.join(proj, '.git'));
  fs.writeFileSync(path.join(proj, 'page-script.js'), "return 'file-script-' + (40 + 2);");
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
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'execute-file', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const fromFile = await call('tools/call', { name: 'execute', arguments: { code: 'page-script.js' } });
    assert.match(fromFile.result.content[0].text, /\[return value\] file-script-42/, 'execute runs the file named by code and returns its value: ' + JSON.stringify(fromFile.result).slice(0, 300));
    const raw = await call('tools/call', { name: 'execute', arguments: { code: "return 'raw-' + (1 + 2)" } });
    assert.match(raw.result.content[0].text, /\[return value\] raw-3/, 'a raw snippet still runs as code');
    const missing = await call('tools/call', { name: 'execute', arguments: { code: 'no-such-file.js' } });
    assert.equal(missing.result.isError, true, 'a name with no file behind it runs as code and fails');
    console.log('execute-file: ok: a one-line code naming a file in the working directory runs that file; raw code is unchanged; a missing file runs as code');
  } finally {
    child.kill('SIGTERM');
  }
  await finishTest('execute-file', { graceMs: 40000 });
  fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  console.log('execute-file: all checks passed');
})().catch(async (error) => {
  console.error(`execute-file: FAILED: ${error.message}`);
  await finishTest('execute-file').catch(() => {});
  process.exitCode = 1;
});
