const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { WRAPPER, finishTest, releaseBrowsers } = require('./support.cjs');
const { commandOf } = require('../lib/procs');

const BUDGET_MS = 45000;
const INSTALLED = [process.env.PWP_TEST_BROWSER, '/data/cache/bin/chromium', '/usr/lib/chromium/chromium.real'].filter(Boolean).find((file) => fs.existsSync(file))
  ?? (process.env.PATH || '').split(path.delimiter).filter(Boolean).flatMap((dir) => ['chromium', 'chromium-browser', 'google-chrome'].map((name) => path.join(dir, name))).find((file) => fs.existsSync(file));

(async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-browser-path-'));
  const missing = path.join(proj, 'no-such-chromium');
  try {
    assert.ok(INSTALLED, 'this host has an installed Chromium to fall back to');
    const env = { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0', PLAYWRITER_BROWSER_PATH: missing };
    const began = Date.now();
    const result = spawnSync(process.execPath, [WRAPPER, 'start'], { cwd: proj, env, encoding: 'utf8', timeout: 90000 });
    const elapsed = Date.now() - began;
    assert.equal(result.status, 0, `start with a missing PLAYWRITER_BROWSER_PATH succeeds: ${result.stdout}${result.stderr}`);
    assert.ok(result.stderr.includes(`PLAYWRITER_BROWSER_PATH ${missing} does not exist; using an installed Chromium`), `start says it ignores the missing path: ${result.stderr.slice(0, 400)}`);
    assert.ok(elapsed < BUDGET_MS, `start returns in ${elapsed} ms, within ${BUDGET_MS} ms`);
    const state = path.join(proj, '.playwriter');
    const pid = Number(fs.readFileSync(path.join(state, 'browser.pid'), 'utf8'));
    const command = commandOf(pid);
    const launcher = fs.readFileSync(INSTALLED).subarray(0, 2).toString() === '#!';
    assert.ok(command.startsWith(INSTALLED) || (launcher && /chrom/.test(command.split(' ')[0])), `browser pid ${pid} runs the installed ${INSTALLED}: ${command.slice(0, 200)}`);
    assert.ok(fs.readFileSync(path.join(state, 'browser.fingerprint'), 'utf8').startsWith(`${INSTALLED}|`), 'the gate records the installed browser, not the missing path');
    const gateLog = fs.readFileSync(path.join(state, 'gate.log'), 'utf8');
    assert.ok(!gateLog.includes('browser install'), 'the gate did not download a browser');
    console.log(`browser-path: ok: a missing PLAYWRITER_BROWSER_PATH was ignored; start returned in ${elapsed} ms with browser pid ${pid} on ${INSTALLED}, no download`);
  } catch (error) {
    console.error(`browser-path: FAILED: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await releaseBrowsers(proj);
    fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    await finishTest('browser-path').catch((error) => {
      console.error(`browser-path: FAILED: ${error.message}`);
      process.exitCode = 1;
    });
  }
})();
