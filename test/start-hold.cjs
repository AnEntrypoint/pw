const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { finishTest, sleep } = require('./support.cjs');

const BIN = path.join(__dirname, '..', 'bin', 'playwriter-project');
const HOLD_MS = 20000;
const GRACE_MS = 3000;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

(async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-start-hold-'));
  fs.mkdirSync(path.join(proj, '.git'));
  const env = { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0', PLAYWRITER_HEADLESS: '1', PLAYWRITER_START_HOLD_MS: String(HOLD_MS), PLAYWRITER_CLIENTLESS_MS: String(GRACE_MS) };
  const started = spawnSync(process.execPath, [BIN, 'start'], { cwd: proj, env, encoding: 'utf8', timeout: 120000 });
  assert.equal(started.status, 0, 'start exits 0: ' + started.stderr.slice(0, 300));
  const browser = Number(fs.readFileSync(path.join(proj, '.playwriter', 'browser.pid'), 'utf8'));
  const began = Date.now();
  await sleep(HOLD_MS - 6000);
  assert.ok(alive(browser), 'the browser started by start survives a caller that has not connected yet, ' + (Date.now() - began) + ' ms after start');
  console.log('start-hold: the browser of start is up with no client ' + (Date.now() - began) + ' ms after start (start hold ' + HOLD_MS + ' ms)');
  let goneAt = null;
  while (Date.now() - began < HOLD_MS + GRACE_MS + 20000) {
    if (!alive(browser)) { goneAt = Date.now() - began; break; }
    await sleep(250);
  }
  assert.notEqual(goneAt, null, 'with no client the browser goes once the start hold and the grace have passed');
  assert.ok(goneAt >= HOLD_MS, 'the browser is not gone before the start hold ends: gone at ' + goneAt + ' ms');
  console.log('start-hold: no client, the browser went ' + goneAt + ' ms after start');
  fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  await finishTest('start-hold', { graceMs: 40000 });
  console.log('start-hold: all checks passed');
})().catch(async (error) => {
  console.error('start-hold: FAILED: ' + error.message);
  await finishTest('start-hold').catch(() => {});
  process.exitCode = 1;
});
