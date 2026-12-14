const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { finishTest, mcpSession, sleep } = require('./support.cjs');

const GRACE_MS = 5000;
const BUDGET_MS = GRACE_MS + 20000;
process.env.PLAYWRITER_CLIENTLESS_MS = String(GRACE_MS);
process.env.PLAYWRITER_IDLE_MS = '600000';
process.env.PLAYWRITER_HEADLESS = '1';
process.env.PLAYWRITER_START_HOLD_MS = '1000';
const BIN = path.join(__dirname, '..', 'bin', 'playwriter-project');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readPid = (file) => Number(fs.readFileSync(file, 'utf8').trim());
const gatePidOf = (state) => Number([...fs.readFileSync(path.join(state, 'gate.log'), 'utf8').matchAll(/gate pid=(\d+)/g)].at(-1)[1]);

async function waitGone(pids, budgetMs) {
  const began = Date.now();
  while (Date.now() - began < budgetMs) {
    if (!pids.some(alive)) return Date.now() - began;
    await sleep(250);
  }
  return null;
}

(async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-clientless-'));
  fs.mkdirSync(path.join(proj, '.git'));
  const state = path.join(proj, '.playwriter');
  const env = { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0' };

  const mcp = spawn(process.execPath, [BIN], { cwd: proj, env, stdio: ['pipe', 'pipe', 'pipe'] });
  mcp.stdout.on('data', () => {});
  mcp.stderr.on('data', () => {});
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'clientless', version: '0' } } }) + '\n');
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  await sleep(500);
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'execute', arguments: { code: "return 'up'" } } }) + '\n');
  for (let i = 0; i < 120 && !fs.existsSync(path.join(state, 'browser.pid')); i++) await sleep(500);
  await sleep(1000);
  const gate = gatePidOf(state);
  const browser = readPid(path.join(state, 'browser.pid'));
  assert.ok(alive(gate) && alive(browser), 'a gate and its browser run while the MCP client is connected');
  const headless = fs.readFileSync(path.join(state, 'gate.log'), 'utf8').includes('browser headless: --headless=new');
  assert.ok(headless, 'the browser of a test runs headless (the gate log names --headless=new)');
  mcp.kill('SIGKILL');
  const mcpGone = await waitGone([gate, browser], BUDGET_MS);
  assert.notEqual(mcpGone, null, `the MCP client was killed: gate ${gate} and browser ${browser} are gone within ${BUDGET_MS} ms`);
  console.log(`clientless-exit: MCP client killed; gate ${gate} and browser ${browser} gone in ${mcpGone} ms (grace ${GRACE_MS} ms)`);

  spawnSync(process.execPath, [BIN, 'start'], { cwd: proj, env, encoding: 'utf8', timeout: 120000 });
  const gate2 = gatePidOf(state);
  const browser2 = readPid(path.join(state, 'browser.pid'));
  const version = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: Number(fs.readFileSync(path.join(state, 'port'), 'utf8')), path: '/json/version', timeout: 5000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(JSON.parse(body)));
    }).on('error', reject);
  });
  const client = spawn(process.execPath, ['-e', `
    const ws = new WebSocket(process.argv[1]);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }));
    setInterval(() => {}, 1000);
  `, version.webSocketDebuggerUrl], { stdio: 'ignore' });
  await sleep(2000);
  assert.ok(alive(gate2) && alive(browser2), 'a gate and its browser run while a CDP client is connected');
  client.kill('SIGKILL');
  const cdpGone = await waitGone([gate2, browser2], BUDGET_MS);
  assert.notEqual(cdpGone, null, `the CDP client was killed: gate ${gate2} and browser ${browser2} are gone within ${BUDGET_MS} ms`);
  console.log(`clientless-exit: CDP client killed; gate ${gate2} and browser ${browser2} gone in ${cdpGone} ms (grace ${GRACE_MS} ms)`);
  const dirGone = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-clientless-dir-'));
  fs.mkdirSync(path.join(dirGone, '.git'));
  spawnSync(process.execPath, [BIN, 'start'], { cwd: dirGone, env: { ...env, PLAYWRITER_PROJECT_DIR: dirGone }, encoding: 'utf8', timeout: 120000 });
  const gate3 = gatePidOf(path.join(dirGone, '.playwriter'));
  const browser3 = readPid(path.join(dirGone, '.playwriter', 'browser.pid'));
  assert.ok(alive(gate3) && alive(browser3), 'a gate and its browser run before their project directory is removed');
  fs.rmSync(dirGone, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  const dirGoneMs = await waitGone([gate3, browser3], BUDGET_MS);
  assert.notEqual(dirGoneMs, null, `with the project directory removed, gate ${gate3} and browser ${browser3} are gone within ${BUDGET_MS} ms`);
  console.log(`clientless-exit: project directory removed; gate ${gate3} and browser ${browser3} gone in ${dirGoneMs} ms`);
  fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  await finishTest('clientless-exit', { graceMs: 40000 });
  console.log('clientless-exit: all checks passed');
})().catch(async (error) => {
  console.error(`clientless-exit: FAILED: ${error.message}`);
  await finishTest('clientless-exit').catch(() => {});
  process.exitCode = 1;
});
