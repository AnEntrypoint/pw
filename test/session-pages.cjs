const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { finishTest, mcpSession, sleep } = require('./support.cjs');

const PAGE_IDLE_MS = 3000;
const SETTLE_MS = 9000;
process.env.PLAYWRITER_PAGE_IDLE_MS = String(PAGE_IDLE_MS);

const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-session-pages-'));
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

(async () => {
  const sites = [];
  for (const name of ['first', 'second']) {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<title>${name}</title><h1>${name}</h1>`);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    sites.push({ name, server, url: `http://127.0.0.1:${server.address().port}/` });
  }
  let session = null;
  let connection = null;
  try {
    session = mcpSession(PROJ);
    await session.initialize();
    const reply = await session.exec(`state.page = await context.newPage(); await state.page.goto('${sites[0].url}'); return await state.page.title()`);
    assert.match(reply, /first/, `the session opened a page: ${reply.slice(0, 300)}`);
    await session.end();
    session = null;

    const gate = readPort('port');
    const debug = readPort('debug-port');
    const version = JSON.parse(await request(gate, 'GET', '/json/version'));
    connection = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      connection.onopen = resolve;
      connection.onerror = () => reject(new Error('the gate refused the websocket'));
    });
    const answered = new Promise((resolve) => { connection.onmessage = () => resolve(); });
    connection.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }));
    await answered;
    await sleep(PAGE_IDLE_MS + 2000);

    for (const site of sites) await request(gate, 'PUT', `/json/new?${site.url}`);
    await sleep(SETTLE_MS);
    const pages = JSON.parse(await request(debug, 'GET', '/json/list'));
    const open = sites.map((site) => site.name).filter((name) => pages.some((page) => page.url === `http://127.0.0.1:${sites.find((s) => s.name === name).server.address().port}/`));
    console.log(`session-pages: with a connected session idle for ${PAGE_IDLE_MS + 2000} ms, ${open.length} of 2 pages it did not own are kept: ${open.join(', ')}`);
    assert.deepEqual(open, ['first', 'second'], 'both pages stay open while a session is connected, even one that has gone idle');

    connection.close();
    connection = null;
    for (const page of pages.filter((target) => target.type === 'page' && sites.some((site) => site.url === target.url))) await request(debug, 'GET', `/json/close/${page.id}`);
    await finishTest('session-pages', { graceMs: 40000 });
    fs.rmSync(PROJ, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    console.log('session-pages: all checks passed');
    for (const site of sites) site.server.close();
    process.exit(0);
  } catch (error) {
    connection?.close();
    session?.stop();
    await finishTest('session-pages').catch(() => {});
    console.error(`session-pages: FAILED: ${error.message}`);
    console.error(`project kept for inspection: ${PROJ}`);
    for (const site of sites) site.server.close();
    process.exit(1);
  }
})();
