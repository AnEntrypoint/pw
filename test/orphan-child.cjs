const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { finishTest, sleep } = require('./support.cjs');

const BIN = path.join(__dirname, '..', 'bin', 'playwriter-project');
const CHILD_EXIT_MS = 3000;
const GATE_EXIT_MS = 30000;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const childrenOf = (pid) => { try { return execFileSync('pgrep', ['-P', String(pid)]).toString().trim().split('\n').filter(Boolean).map(Number); } catch { return []; } };
const gateUp = (port) => new Promise((resolve) => { http.get({ host: '127.0.0.1', port, path: '/__pwp/ping', timeout: 2000 }, (res) => { res.resume(); resolve(res.statusCode === 200); }).on('error', () => resolve(false)).on('timeout', function () { this.destroy(); resolve(false); }); });
const pagesOf = (port) => new Promise((resolve) => { http.get({ host: '127.0.0.1', port, path: '/json/list', timeout: 4000 }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { try { resolve(JSON.parse(b).filter((t) => t.type === 'page')); } catch { resolve(null); } }); }).on('error', () => resolve(null)); });

(async () => {
  const site = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>orphan-child</title>x'); });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + site.address().port + '/';
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-orphan-child-'));
  fs.mkdirSync(path.join(proj, '.git'));
  const env = { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0', PLAYWRITER_HEADLESS: '1', PLAYWRITER_CLIENTLESS_MS: '3000', PLAYWRITER_START_HOLD_MS: '1000', PLAYWRITER_IDLE_MS: '600000' };
  const state = path.join(proj, '.playwriter');
  const proxy = spawn(process.execPath, [BIN], { cwd: proj, env, stdio: ['pipe', 'pipe', 'pipe'] });
  proxy.stdout.on('data', () => {}); proxy.stderr.on('data', () => {});
  let nid = 1;
  const send = (m) => proxy.stdin.write(JSON.stringify(m) + '\n');
  const replies = new Map();
  proxy.stdout.on('data', (c) => { for (const line of String(c).split('\n')) { if (!line) continue; try { const m = JSON.parse(line); if (m.id !== undefined) replies.set(m.id, m); } catch {} } });
  const call = async (method, params, id) => { send({ jsonrpc: '2.0', id, method, params }); for (let i = 0; i < 600 && !replies.has(id); i++) await sleep(200); return replies.get(id); };
  let gate = 0, browser = 0, child = 0;
  try {
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'orphan-child', version: '0' } }, nid++);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const opened = await call('tools/call', { name: 'execute', arguments: { code: "state.page = await context.newPage(); await state.page.goto('" + url + "'); return 'opened'" } }, nid++);
    assert.match(opened.result.content[0].text, /opened/, 'the session opened its page');
    const gatePort = Number(fs.readFileSync(path.join(state, 'port'), 'utf8'));
    const debug = Number(fs.readFileSync(path.join(state, 'debug-port'), 'utf8'));
    gate = Number([...fs.readFileSync(path.join(state, 'gate.log'), 'utf8').matchAll(/gate pid=(\d+)/g)].at(-1)[1]);
    browser = Number(fs.readFileSync(path.join(state, 'browser.pid'), 'utf8'));
    child = childrenOf(proxy.pid).find((pid) => pid !== gate) ?? 0;
    assert.ok(child > 0, 'the launcher has a playwriter child');
    const before = await pagesOf(debug);
    assert.ok(before && before.some((p) => p.url === url), 'the page is open before the launcher dies');

    proxy.kill('SIGKILL');
    const killedAt = Date.now();
    let childGone = null;
    while (Date.now() - killedAt < CHILD_EXIT_MS) { if (!alive(child)) { childGone = Date.now() - killedAt; break; } await sleep(100); }
    assert.notEqual(childGone, null, 'the playwriter child of a SIGKILLed launcher exits within ' + CHILD_EXIT_MS + ' ms (it stays alive and keeps its tabs otherwise)');
    console.log('orphan-child: child ' + child + ' exited ' + childGone + ' ms after its launcher was SIGKILLed');

    let gateGone = null;
    while (Date.now() - killedAt < GATE_EXIT_MS) { if (!(await gateUp(gatePort))) { gateGone = Date.now() - killedAt; break; } await sleep(500); }
    assert.notEqual(gateGone, null, 'with no client left, gate ' + gate + ' and its browser exit within ' + GATE_EXIT_MS + ' ms');
    const after = await pagesOf(debug);
    assert.ok(after === null || !after.some((p) => p.url === url), 'the killed run leaves no page behind');
    console.log('orphan-child: gate and browser gone ' + gateGone + ' ms after the SIGKILL; killed run pages left: ' + (after ? after.filter((p) => p.url === url).length : 0));
  } finally {
    if (alive(proxy.pid)) proxy.kill('SIGKILL');
    for (const pid of [child, gate, browser]) if (pid && alive(pid)) { try { process.kill(pid, 'SIGTERM'); } catch {} }
    site.close();
  }
  fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  await finishTest('orphan-child', { graceMs: 40000 });
  console.log('orphan-child: all checks passed');
})().catch(async (error) => {
  console.error('orphan-child: FAILED: ' + error.message);
  await finishTest('orphan-child').catch(() => {});
  process.exitCode = 1;
});
