const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { finishTest, mcpSession, sleep } = require('./support.cjs');

const IDLE_MS = 4000;
const HOLD_MS = 4 * IDLE_MS + 4000;
process.env.PLAYWRITER_IDLE_MS = String(IDLE_MS);

const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-idle-page-'));
const STATE = path.join(PROJ, '.playwriter');
const readPort = (name) => Number(fs.readFileSync(path.join(STATE, name), 'utf8'));

const request = (port, method, urlPath) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, timeout: 5000 }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve(body));
  });
  req.on('error', reject);
  req.on('timeout', () => req.destroy(new Error(`${urlPath} timed out on port ${port}`)));
  req.end();
});
const answers = (port) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: 3000 }, (res) => {
    res.resume();
    resolve(res.statusCode === 200);
  });
  req.on('error', () => resolve(false));
  req.on('timeout', () => {
    req.destroy();
    resolve(false);
  });
});

(async () => {
  const site = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>idle-page</title><h1>idle-page</h1>');
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${site.address().port}/`;
  let session = null;
  let connection = null;
  try {
    session = mcpSession(PROJ);
    await session.initialize();
    const reply = await session.exec("return 'started'");
    assert.match(reply, /started/, `the session started the browser: ${reply.slice(0, 300)}`);

    const gate = readPort('port');
    const debug = readPort('debug-port');
    const version = JSON.parse(await request(gate, 'GET', '/json/version'));
    connection = new WebSocket(version.webSocketDebuggerUrl);
    const answered = new Promise((resolve) => { connection.onmessage = () => resolve(); });
    await new Promise((resolve, reject) => {
      connection.onopen = resolve;
      connection.onerror = () => reject(new Error('the gate refused the websocket'));
    });
    connection.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url } }));
    await answered;
    await session.end();
    session = null;

    const began = Date.now();
    let up = true;
    while (up && Date.now() - began < HOLD_MS) {
      await sleep(1000);
      up = await answers(debug);
    }
    assert.ok(up, `the browser stays up for ${HOLD_MS} ms (idle ${IDLE_MS} ms) while a connected session is active; it stopped after ${Date.now() - began} ms`);
    console.log(`idle-page: the browser on debug port ${debug} answered for ${Date.now() - began} ms with ${IDLE_MS} ms idle and a connected session`);

    connection.close();
    connection = null;
    await finishTest('idle-page', { graceMs: 40000 });
    fs.rmSync(PROJ, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    console.log('idle-page: all checks passed');
    site.close();
    process.exit(0);
  } catch (error) {
    connection?.close();
    session?.stop();
    await finishTest('idle-page').catch(() => {});
    console.error(`idle-page: FAILED: ${error.message}`);
    console.error(`project kept for inspection: ${PROJ}`);
    site.close();
    process.exit(1);
  }
})();
