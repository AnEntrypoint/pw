const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WRAPPER, finishTest, projectProcs, releaseBrowsers, sleep, stopPids } = require('./support.cjs');

const IDLE_MS = 9000;
const SETTLE_MS = 12000;
const EXIT_MS = 25000;
const START_TIMEOUT_MS = 90000;
const BLANK_WAIT_MS = 15000;

const readPort = (proj, name) => Number(fs.readFileSync(path.join(proj, '.playwriter', name), 'utf8'));
const readFile = (proj, name) => fs.readFileSync(path.join(proj, '.playwriter', name), 'utf8').trim();
const getJson = async (port, urlPath, method = 'GET') => {
  try {
    const res = await fetch('http://127.0.0.1:' + port + urlPath, { method, signal: AbortSignal.timeout(3000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
};
const pagesOf = async (port) => ((await getJson(port, '/json/list')) ?? []).filter((target) => target.type === 'page');
const blankOf = (pages) => pages.filter((target) => target.url === 'about:blank');
const alive = (pid) => {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};

function start(proj) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WRAPPER, 'start'], {
      cwd: proj,
      env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0' },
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

function closeThroughGateCdp(gate, targetId) {
  return new Promise(async (resolve, reject) => {
    const info = await getJson(gate, '/json/version');
    assert.ok(info?.webSocketDebuggerUrl, 'the gate gives a browser websocket address');
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    const timer = setTimeout(() => reject(new Error('the gate did not answer Target.closeTarget')), 10000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Target.closeTarget', params: { targetId } }));
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error('Target.closeTarget failed: ' + JSON.stringify(msg.error)));
      else resolve(msg.result);
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('the gate websocket failed'));
    };
  });
}

async function waitForNoBlank(port) {
  const end = Date.now() + BLANK_WAIT_MS;
  while (Date.now() < end) {
    if (blankOf(await pagesOf(port)).length === 0) return;
    await sleep(500);
  }
  throw new Error('a blank page was still open after ' + BLANK_WAIT_MS + ' ms, so the last page is not the only one left');
}

(async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-last-window-'));
  let lease = null;
  try {
    process.env.PLAYWRITER_IDLE_MS = String(IDLE_MS);
    process.env.PLAYWRITER_START_HOLD_MS = String(IDLE_MS);
    const started = await start(proj);
    assert.equal(started.code, 0, 'the launcher starts: ' + started.stderr.slice(0, 400));
    const gate = readPort(proj, 'port');
    const gatePid = Number(/gate pid=(\d+)/.exec(fs.readFileSync(path.join(proj, '.playwriter', 'gate.log'), 'utf8'))?.[1]);
    assert.ok(gatePid > 0, 'the gate log names the gate pid');
    const debug = readPort(proj, 'debug-port');
    const pid = readFile(proj, 'browser.pid');
    lease = http.get({ host: '127.0.0.1', port: gate, path: '/__pwp/lease', headers: { 'x-pwp-pid': String(process.pid) } }, () => {});
    lease.on('error', () => {});
    await sleep(SETTLE_MS);
    assert.ok(alive(pid), 'the browser process is still alive after the launch sweep closed its empty new tab');

    if (process.platform === 'linux') {
      const allowed = /--disable-extensions-except=([^\0 ]+)/.exec(fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8'))?.[1];
      assert.ok(allowed && fs.existsSync(path.join(allowed, 'manifest.json')), 'the allowed extension directory holds a manifest, so no "Error Loading Extension" dialog appears: ' + allowed);
    }

    const own = await getJson(gate, '/json/new?data:text/html,<title>own</title>', 'PUT');
    assert.ok(own?.id, 'the client opened its own page through the gate');
    for (const blank of blankOf(await pagesOf(debug))) await closeThroughGateCdp(gate, blank.id);
    await closeThroughGateCdp(gate, own.id);
    await sleep(SETTLE_MS);
    assert.ok(alive(pid), 'the browser process is alive after the client closed its last page through the gate CDP, lease held');
    assert.ok((await getJson(debug, '/json/version')) !== null, 'the browser still answers on its debug port after the CDP close of the last page');

    console.log('last-window: CDP close of the last page left the browser up');
    assert.deepEqual((await pagesOf(debug)).map((page) => page.url), [], 'no page is left behind after the last page closed, so no about:blank window stays on screen');
    const chromium = require('@xmorse/playwright-core').chromium;
    const browser = await chromium.connectOverCDP('http://127.0.0.1:' + gate);
    const fromEmpty = await browser.contexts()[0].newPage();
    await fromEmpty.goto('data:text/html,<title>from-empty</title>');
    assert.equal(await fromEmpty.title(), 'from-empty', 'a client opens a page in a browser that has none');
    await fromEmpty.close();
    await browser.close();
    console.log('last-window: a client opened a page in the empty browser');

    const previous = lease;
    lease = http.get({ host: '127.0.0.1', port: gate, path: '/__pwp/lease', headers: { 'x-pwp-pid': String(process.pid) } }, () => {});
    lease.on('error', () => {});
    await sleep(1500);
    if (previous) previous.destroy();
    await sleep(1500);
    const second = await getJson(gate, '/json/new?data:text/html,<title>second</title>', 'PUT');
    assert.ok(second?.id, 'the client opened a second page through the gate');
    for (const blank of blankOf(await pagesOf(debug))) await closeThroughGateCdp(gate, blank.id);
    const closed = await fetch('http://127.0.0.1:' + gate + '/json/close/' + second.id, { signal: AbortSignal.timeout(5000) });
    assert.equal(closed.status, 200, 'the gate forwards the HTTP close of the last page');
    await sleep(SETTLE_MS);
    assert.ok(alive(pid), 'the browser process is alive after the client closed its last page through the gate HTTP, lease held');
    assert.ok((await getJson(debug, '/json/version')) !== null, 'the browser still answers on its debug port after the HTTP close of the last page');
    console.log('last-window: HTTP close of the last page left the browser up');
    if (lease) lease.destroy();
    lease = null;
    const released = Date.now();
    while (alive(gatePid) && Date.now() - released < EXIT_MS) await sleep(500);
    assert.ok(!alive(gatePid), 'the gate exits within ' + EXIT_MS + ' ms after the client released its lease (start hold ' + IDLE_MS + ' ms)');
    console.log('last-window: the gate exited after the last lease was released');
  } finally {
    if (lease) lease.destroy();
    await releaseBrowsers(proj);
    await stopPids(projectProcs(proj).map((row) => row.pid));
    fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  }
  await finishTest('last-window');
})().catch(async (error) => {
  console.error('last-window: FAILED: ' + error.message);
  await finishTest('last-window').catch(() => {});
  process.exitCode = 1;
});
