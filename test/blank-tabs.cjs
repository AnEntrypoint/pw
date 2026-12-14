const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WRAPPER, finishTest, projectProcs, releaseBrowsers, sleep, stopPids } = require('./support.cjs');

const RESTARTS = 3;
const TIDY_WAIT_MS = 15000;
const START_TIMEOUT_MS = 90000;
const CLOSE_TIMEOUT_MS = 15000;

const readPort = (proj, name) => Number(fs.readFileSync(path.join(proj, '.playwriter', name), 'utf8'));
const getJson = async (port, urlPath, method = 'GET') => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, { method, signal: AbortSignal.timeout(3000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
};
const pagesOf = async (port) => ((await getJson(port, '/json/list')) ?? []).filter((target) => target.type === 'page');
const blankOf = (pages) => pages.filter((target) => target.url === 'about:blank');
const answers = async (port) => (await getJson(port, '/json/version')) !== null;

function start(proj) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WRAPPER, 'start'], {
      cwd: proj,
      env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0', PLAYWRITER_CLIENTLESS_MS: '120000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), START_TIMEOUT_MS);
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });
}

async function closeBrowser(port) {
  const info = await getJson(port, '/json/version');
  assert.ok(info?.webSocketDebuggerUrl, `browser on port ${port} answers /json/version before the restart`);
  await new Promise((resolve) => {
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    ws.onclose = resolve;
    ws.onerror = resolve;
    setTimeout(resolve, 5000).unref();
  });
  const end = Date.now() + CLOSE_TIMEOUT_MS;
  while (await answers(port) && Date.now() < end) await sleep(300);
  assert.equal(await answers(port), false, `browser on port ${port} stops after Browser.close`);
}

(async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-blank-tabs-'));
  const site = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>blank-tabs site</title><h1>blank-tabs site</h1>');
  });
  try {
    await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
    for (let run = 0; run <= RESTARTS; run++) {
      if (run > 0) await closeBrowser(readPort(proj, 'debug-port'));
      const started = await start(proj);
      assert.equal(started.code, 0, `start ${run}: exits 0: ${started.stderr.slice(0, 400)}`);
      const port = readPort(proj, 'debug-port');
      await sleep(TIDY_WAIT_MS);
      const blank = blankOf(await pagesOf(port));
      console.log(`blank-tabs: launch ${run}: ${blank.length} about:blank page(s)`);
      assert.ok(blank.length <= 1, `after launch ${run} at most one about:blank page exists, found ${blank.length}`);
    }

    const runPort = readPort(proj, 'debug-port');
    const made = await getJson(runPort, '/json/new?about:blank', 'PUT');
    assert.ok(made?.id, 'a run opened a blank page while the browser was up');
    await sleep(3000);
    const siteUrl = `http://127.0.0.1:${site.address().port}/`;
    const before = (await pagesOf(runPort)).find((page) => page.id === made.id);
    assert.ok(before, 'the blank page a run opened is still open 3 s later, before its navigation starts');
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(before.webSocketDebuggerUrl);
      const timer = setTimeout(() => reject(new Error('the navigation did not answer')), 10000);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Page.navigate', params: { url: siteUrl } }));
      ws.onmessage = (event) => {
        if (JSON.parse(event.data).id !== 1) return;
        clearTimeout(timer);
        ws.close();
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('the page websocket failed'));
      };
    });
    await sleep(TIDY_WAIT_MS);
    const after = (await pagesOf(runPort)).find((page) => page.id === made.id);
    assert.ok(after && after.url === siteUrl, `the run's page navigated to the site and stayed open, found ${after ? after.url : 'closed'}`);
    console.log('blank-tabs: a page a run opened navigated to the site after a delay');

    const port = readPort(proj, 'debug-port');
    const opened = await getJson(port, `/json/new?http://127.0.0.1:${site.address().port}/`, 'PUT');
    assert.ok(opened?.id, 'a page opened on the site');
    await sleep(TIDY_WAIT_MS);
    const pages = await pagesOf(port);
    const blank = blankOf(pages);
    console.log(`blank-tabs: with the site open: ${pages.length} page(s), ${blank.length} about:blank`);
    assert.equal(blank.length, 0, `with a page open no about:blank page is kept, found ${blank.length}`);
    console.log('blank-tabs: all checks passed');
  } finally {
    site.close();
    await releaseBrowsers(proj);
    await stopPids(projectProcs(proj).map((row) => row.pid));
    fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  }
  await finishTest('blank-tabs');
})().catch(async (error) => {
  console.error(`blank-tabs: FAILED: ${error.message}`);
  await finishTest('blank-tabs').catch(() => {});
  process.exitCode = 1;
});
