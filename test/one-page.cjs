const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { finishTest, mcpSession, sleep } = require('./support.cjs');

const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-one-page-'));
const STATE = path.join(PROJ, '.playwriter');
const SESSIONS = 5;
const DYING_SESSION = 3;
const SETTLE_MS = 45000;
const OPEN_ATTEMPTS = 3;

const readPort = (name) => Number(fs.readFileSync(path.join(STATE, name), 'utf8'));
const getJson = (port, urlPath) => new Promise((resolve, reject) => {
  const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: 5000 }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      body += chunk;
    });
    res.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
  });
  req.on('error', reject);
  req.on('timeout', () => req.destroy(new Error(`${urlPath} timed out on port ${port}`)));
});
const openLease = (port) => new Promise((resolve, reject) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/__pwp/lease' }, (res) => {
    res.resume();
    resolve(req);
  });
  req.on('error', reject);
});
const serve = (name) => new Promise((resolve) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<title>${name}</title><h1>${name}</h1>`);
  });
  server.listen(0, '127.0.0.1', () => resolve({ name, server, url: `http://127.0.0.1:${server.address().port}/` }));
});
const stopServer = (site) => new Promise((resolve) => {
  site.server.closeAllConnections();
  site.server.close(() => resolve());
});
const notBlank = (pages) => pages.filter((target) => target.type === 'page' && target.url !== 'about:blank');
const describe = (pages) => pages.map((page) => page.url).join(', ') || 'none';
const settle = async (debug, done) => {
  const end = Date.now() + SETTLE_MS;
  let pages = notBlank(await getJson(debug, '/json/list'));
  while (!done(pages) && Date.now() < end) {
    await sleep(1000);
    pages = notBlank(await getJson(debug, '/json/list'));
  }
  return pages;
};

(async () => {
  const sites = await Promise.all(Array.from({ length: SESSIONS }, (_, index) => serve(`site-${index + 1}`)));
  let lease = null;
  let session = null;
  try {
    for (const [index, site] of sites.entries()) {
      session = mcpSession(PROJ);
      await session.initialize();
      let reply = '';
      for (let attempt = 1; attempt <= OPEN_ATTEMPTS && !reply.includes(site.name); attempt++) {
        reply = await session.exec(`state.page = await context.newPage(); await state.page.goto('${site.url}'); return await state.page.title()`);
      }
      assert.match(reply, new RegExp(site.name), `session ${index + 1} opened ${site.url}: ${reply.slice(0, 300)}`);
      if (lease === null) lease = await openLease(readPort('port'));
      await session.end();
      session = null;
      if (index + 1 === DYING_SESSION) await stopServer(site);
      console.log(`one-page: session ${index + 1} opened ${site.url}${index + 1 === DYING_SESSION ? ' and its server then stopped' : ''}`);
    }
    const debug = readPort('debug-port');
    const after = await settle(debug, (pages) => pages.length <= 1);
    console.log(`one-page: /json/list on debug port ${debug} after ${SESSIONS} sessions: ${after.length} page(s) besides about:blank: ${describe(after)}`);
    assert.ok(after.length <= 1, `at most one page besides about:blank after ${SESSIONS} sessions, found ${after.length}: ${describe(after)}`);

    const last = sites[SESSIONS - 1];
    await stopServer(last);
    const dead = await settle(debug, (pages) => !pages.some((page) => page.url.startsWith(last.url)));
    console.log(`one-page: after ${last.url} stopped: ${dead.length} page(s) besides about:blank: ${describe(dead)}`);
    assert.ok(!dead.some((page) => page.url.startsWith(last.url)), `the page of ${last.url} is closed once its server stops answering`);

    for (const line of fs.readFileSync(path.join(STATE, 'gate.log'), 'utf8').split('\n').filter((entry) => entry.includes('closed page'))) console.log(`one-page: gate: ${line}`);
    lease.destroy();
    await finishTest('one-page');
    fs.rmSync(PROJ, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    console.log('one-page: all checks passed');
    process.exit(0);
  } catch (error) {
    lease?.destroy();
    session?.stop();
    await finishTest('one-page').catch(() => {});
    console.error(`one-page: FAILED: ${error.message}`);
    console.error(`project kept for inspection: ${PROJ}`);
    process.exit(1);
  } finally {
    for (const site of sites) site.server.close();
  }
})();
