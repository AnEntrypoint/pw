const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { finishTest, sleep } = require('./support.cjs');

const BIN = path.join(__dirname, '..', 'bin', 'playwriter-project');

const session = (proj, env, name) => {
  const child = spawn(process.execPath, [BIN], { cwd: proj, env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {}); child.stderr.on('data', () => {});
  let nid = 1; const replies = new Map(); let buf = '';
  child.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); if (m.id !== undefined) replies.set(m.id, m); } catch {} } });
  const call = async (method, params) => { const id = nid++; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); for (let i = 0; i < 900 && !replies.has(id); i++) await sleep(200); return replies.get(id); };
  return { name, child, async init() { await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '0' } }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'); }, run: (code) => call('tools/call', { name: 'execute', arguments: { code } }), kill() { child.kill('SIGKILL'); } };
};

(async () => {
  const site = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>' + req.url + '</title>x'); });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + site.address().port;
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-restored-tabs-'));
  fs.mkdirSync(path.join(proj, '.git'));
  const env = { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0', PLAYWRITER_HEADLESS: '1', PLAYWRITER_NO_SANDBOX: '1', PLAYWRITER_IDLE_MS: '600000', PLAYWRITER_CLIENTLESS_MS: '3000' };
  delete env.PLAYWRITER_RESTORE_SESSION;
  const state = path.join(proj, '.playwriter');
  const a = session(proj, env, 'first');
  const b = session(proj, env, 'second');
  try {
    await a.init();
    const opened = await a.run("state.page = await context.newPage(); await state.page.goto('" + base + "/old-run'); return 'opened'");
    assert.match(opened.result.content[0].text, /opened/, 'the first run opened its page');
    const port = Number(fs.readFileSync(path.join(state, 'port'), 'utf8'));
    a.child.kill('SIGTERM');
    let gone = false;
    for (let i = 0; i < 80 && !gone; i++) { await sleep(500); gone = await new Promise((resolve) => { http.get({ host: '127.0.0.1', port, path: '/__pwp/ping', timeout: 2000 }, (res) => { res.resume(); resolve(false); }).on('error', () => resolve(true)).on('timeout', function () { this.destroy(); resolve(false); }); }); }
    assert.ok(gone, 'the first run ended and its gate stopped its browser');
    await b.init();
    const listed = await b.run("return JSON.stringify((await context.pages()).map((p) => p.url()))");
    const urls = listed.result.content.map((c) => c.text).join(' ');
    assert.match(listed.result.isError ? '' : urls, /\[/, 'the next run lists the pages it found: ' + urls.slice(0, 200));
    assert.ok(!urls.includes('/old-run'), 'after the browser was killed, a new run finds no restored tab from the killed run: ' + urls.slice(0, 300));
    console.log('restored-tabs: the next run sees ' + JSON.stringify(urls.slice(0, 160)) + ' and no restored tab');
  } finally {
    a.kill(); b.kill();
    site.close();
    await sleep(500);
  }
  fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  await finishTest('restored-tabs', { graceMs: 40000 });
  console.log('restored-tabs: all checks passed');
})().catch(async (error) => {
  console.error('restored-tabs: FAILED: ' + error.message);
  await finishTest('restored-tabs').catch(() => {});
  process.exitCode = 1;
});
