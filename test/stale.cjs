const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { mcpSession, projectProcs, stopPids, finishTest, WRAPPER } = require('./support.cjs');

const IDLE_MS = '60000';
const OPEN = "return 'opened'";
const CHROME = ['/data/cache/bin/chromium', '/usr/lib/chromium/chromium.real'].find((candidate) => fs.existsSync(candidate));

const mkProject = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `pw-stale-${name}-`));

const gateStatus = (proj) => JSON.parse(execFileSync(process.execPath, [WRAPPER, 'status', '--json'], {
  cwd: proj,
  env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0' },
  encoding: 'utf8',
  timeout: 20000,
}));

function alternateBrowser() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-stale-browser-'));
  const link = path.join(dir, 'chromium');
  fs.symlinkSync(CHROME, link);
  return { dir, link };
}

function start(proj, extra = {}) {
  const env = { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0', PLAYWRITER_IDLE_MS: IDLE_MS, PLAYWRITER_BROWSER_PATH: CHROME };
  return spawnSync(process.execPath, [WRAPPER, 'start'], { cwd: proj, env: { ...env, ...extra }, encoding: 'utf8', timeout: 90000 });
}

async function kept() {
  assert.ok(CHROME, 'a Chrome or Chromium binary is installed');
  const proj = mkProject('kept');
  const alt = alternateBrowser();
  try {
    const first = start(proj);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stderr, /browser ready/);
    const before = gateStatus(proj);
    assert.ok(before.gate && before.gate.pid, 'a gate answers after the first start');
    assert.ok(before.browser && before.browser.pid, 'a browser runs after the first start');
    assert.equal(before.leases, 0, 'the first start leaves no lease');
    const second = start(proj, { PLAYWRITER_BROWSER_PATH: alt.link });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stderr, /the browser was started as .*, this caller computes .*; the running gate and browser are kept/, 'the start prints the note that the gate and browser are kept');
    assert.match(second.stderr, /browser ready/);
    const after = gateStatus(proj);
    assert.equal(after.gate.pid, before.gate.pid, 'a different fingerprint keeps the gate');
    assert.equal(after.browser.pid, before.browser.pid, 'a different fingerprint keeps the browser');
    console.log(`ok: a different fingerprint and no lease keeps gate ${before.gate.pid} and browser ${before.browser.pid}, and the note prints`);
  } finally {
    await stopPids(projectProcs(proj).map((row) => row.pid));
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(alt.dir, { recursive: true, force: true });
  }
}

async function held() {
  assert.ok(CHROME, 'a Chrome or Chromium binary is installed');
  const proj = mkProject('held');
  const alt = alternateBrowser();
  const launcher = mcpSession(proj, { PLAYWRITER_BROWSER_PATH: CHROME });
  try {
    await launcher.initialize();
    assert.match(await launcher.exec(OPEN), /opened/);
    const before = gateStatus(proj);
    assert.ok(before.leases >= 1, 'the MCP session holds a lease on the gate');
    const second = start(proj, { PLAYWRITER_BROWSER_PATH: alt.link });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stderr, /the browser was started as .*, this caller computes .*; the running gate and browser are kept/, 'the start prints the note that the gate and browser are kept');
    assert.match(second.stderr, /browser ready/);
    const after = gateStatus(proj);
    assert.equal(after.gate.pid, before.gate.pid, 'the leased gate is kept');
    assert.equal(after.browser.pid, before.browser.pid, 'the leased browser is kept');
    console.log(`ok: a leased gate ${before.gate.pid} and browser ${before.browser.pid} are kept, and the note prints`);
  } finally {
    await launcher.end(5000);
    await stopPids(projectProcs(proj).map((row) => row.pid));
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(alt.dir, { recursive: true, force: true });
  }
}

async function reused() {
  assert.ok(CHROME, 'a Chrome or Chromium binary is installed');
  const proj = mkProject('reused');
  const profile = path.join(proj, 'profile');
  fs.mkdirSync(profile);
  fs.symlinkSync(`${os.hostname()}-${process.pid}`, path.join(profile, 'SingletonLock'));
  try {
    const began = Date.now();
    const result = start(proj, { PLAYWRITER_PROFILE_DIR: profile });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /held by live pid/, 'a lock naming a live pid that is not this profile\'s browser is stale');
    assert.match(result.stderr, /browser ready/);
    console.log(`ok: a lock naming live pid ${process.pid}, which is not a browser on the profile, is stale; the browser started in ${Date.now() - began} ms`);
  } finally {
    await stopPids(projectProcs(proj).map((row) => row.pid));
    fs.rmSync(proj, { recursive: true, force: true });
  }
}

const MODES = { kept, held, reused };
const DEFAULT_MODES = ['kept', 'held', 'reused'];

(async () => {
  const requested = process.argv[2];
  if (requested !== undefined && !(requested in MODES)) throw new Error(`unknown mode ${requested}; use one of ${Object.keys(MODES).join(', ')}`);
  for (const mode of requested ? [requested] : DEFAULT_MODES) await MODES[mode]();
  await finishTest('stale');
  console.log('stale: all checks passed');
})().catch(async (error) => {
  console.error(`stale: FAILED: ${error.message}`);
  await finishTest('stale').catch(() => {});
  process.exitCode = 1;
});
