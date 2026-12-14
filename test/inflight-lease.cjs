const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { finishTest, sleep } = require('./support.cjs');

const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'playwriter-project');
const PAGE_IDLE_MS = 8000;
const CALL_MS = 60000;

const mcp = (proj) => {
  const child = spawn(process.execPath, [BIN], { cwd: proj, env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0', PLAYWRITER_PAGE_IDLE_MS: String(PAGE_IDLE_MS), PLAYWRITER_IDLE_MS: '120000' }, stdio: ['pipe', 'pipe', 'pipe'] });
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
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    }
  });
  child.stderr.on('data', () => {});
  const call = (method, params, timeout = 240000) => new Promise((resolve, reject) => {
    const id = nid++;
    const timer = setTimeout(() => reject(new Error(method + ' timed out')), timeout);
    waiting.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { child, call };
};

const request = (port, method, urlPath) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, timeout: 5000 }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve(body));
  });
  req.on('error', reject);
  req.on('timeout', () => req.destroy(new Error(urlPath + ' timed out')));
  req.end();
});
const pageUrls = async (port) => JSON.parse(await request(port, 'GET', '/json/list')).filter((target) => target.type === 'page').map((target) => target.url);

(async () => {
  const sites = [];
  for (const name of ['owned', 'other']) {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<title>${name}</title><h1>${name}</h1>`);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    sites.push({ name, server, url: `http://127.0.0.1:${server.address().port}/` });
  }
  const [owned, other] = sites;
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-inflight-'));
  fs.mkdirSync(path.join(proj, '.git'));
  const m = mcp(proj);
  try {
    await m.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'inflight', version: '0' } });
    m.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const opened = await m.call('tools/call', { name: 'execute', arguments: { code: `state.page = await context.newPage(); await state.page.goto('${owned.url}'); return 'opened'` } });
    assert.match(opened.result.content[0].text, /opened/, 'the session opened its page');
    const debug = Number(fs.readFileSync(path.join(proj, '.playwriter', 'debug-port'), 'utf8'));
    await request(debug, 'PUT', '/json/new?' + other.url);
    const before = await pageUrls(debug);
    assert.ok(before.includes(owned.url) && before.includes(other.url), 'both pages are open before the call: ' + JSON.stringify(before));

    const longCall = m.call('tools/call', { name: 'execute', arguments: { code: `await new Promise((resolve) => setTimeout(resolve, ${CALL_MS})); return 'waited'`, timeout: CALL_MS + 30000 } }, CALL_MS + 90000);
    const samples = [];
    const began = Date.now();
    while (Date.now() - began < CALL_MS - 4000) {
      await sleep(2000);
      const urls = await pageUrls(debug);
      samples.push({ at: Date.now() - began, owned: urls.includes(owned.url) });
    }
    const answer = await longCall;
    assert.match(answer.result.content[0].text, /waited/, 'the long call returns its value: ' + JSON.stringify(answer.result).slice(0, 300));
    const lost = samples.filter((sample) => !sample.owned);
    assert.equal(lost.length, 0, `the page of the session with a call in flight stays open for the ${CALL_MS / 1000} s call (page idle ${PAGE_IDLE_MS} ms); first lost at ${lost[0] ? lost[0].at : '-'} ms`);
    console.log(`inflight-lease: the owned page stayed open in ${samples.length} samples over a ${CALL_MS / 1000} s call with ${PAGE_IDLE_MS} ms page idle`);
  } finally {
    m.child.kill('SIGTERM');
  }
  for (const site of sites) site.server.close();
  await finishTest('inflight-lease', { graceMs: 40000 });
  fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  console.log('inflight-lease: all checks passed');
})().catch(async (error) => {
  console.error(`inflight-lease: FAILED: ${error.message}`);
  await finishTest('inflight-lease').catch(() => {});
  process.exitCode = 1;
});
