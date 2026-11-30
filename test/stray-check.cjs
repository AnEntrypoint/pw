const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { ROOT, TEST_TMP, browsersUnder, stopPids, sleep } = require('./support.cjs');
const { isAlive } = require('../lib/procs');

const MODE = process.argv[2];

async function child() {
  const { resolveBrowserExecutablePath } = await import(pathToFileURL(path.join(ROOT, 'node_modules', 'playwriter', 'dist', 'browser-config.js')).href);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-stray-profile-'));
  const browser = spawn(resolveBrowserExecutablePath(), [
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--headless=new',
    '--disable-gpu',
    ...(process.env.PLAYWRITER_NO_SANDBOX ? ['--no-sandbox'] : []),
    'about:blank',
  ], { detached: true, stdio: 'ignore' });
  browser.unref();
  for (let waited = 0; waited < 30000 && browsersUnder(profile).length === 0; waited += 200) await sleep(200);
  process.stdout.write(`${browser.pid} ${profile}\n`);
  if (MODE === 'child-exit') process.exit(0);
  if (MODE === 'child-throw') throw new Error('a test that throws');
  setInterval(() => {}, 1000);
}

const runChild = (mode, ending) => new Promise((resolve, reject) => {
  const proc = spawn(process.execPath, [__filename, mode], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  proc.stdout.on('data', (chunk) => {
    out += chunk;
    if (ending && out.includes('\n')) process.kill(proc.pid, ending);
  });
  proc.stderr.on('data', (chunk) => {
    err += chunk;
  });
  const timer = setTimeout(() => {
    proc.kill('SIGKILL');
    reject(new Error(`${mode} did not end within 60 s`));
  }, 60000);
  proc.once('exit', (code, signal) => {
    clearTimeout(timer);
    const [pid, profile] = out.trim().split(' ');
    resolve({ code, signal, err, pid: Number(pid), profile });
  });
});

async function parent() {
  const seen = [];
  try {
    for (const [mode, ending] of [['child-exit', null], ['child-throw', null], ['child-wait', 'SIGTERM'], ['child-wait', 'SIGINT'], ['child-wait', 'SIGHUP']]) {
      const run = await runChild(mode, ending);
      assert.ok(run.pid > 0, `${mode} ${ending ?? ''} reported its browser: ${run.err.slice(0, 300)}`);
      seen.push(run.pid);
      assert.notEqual(run.code, 0, `${mode} ${ending ?? ''} fails when it leaves a browser`);
      assert.match(run.err, /FAILED: left \d+ browser process\(es\) under/, `${mode} ${ending ?? ''} names the browser it left`);
      for (let waited = 0; waited < 5000 && isAlive(run.pid); waited += 100) await sleep(100);
      assert.equal(isAlive(run.pid), false, `${mode} ${ending ?? ''}: browser pid ${run.pid} was stopped on the exit path`);
      console.log(`stray-check: ok: ${mode}${ending ? ` ${ending}` : ''} stopped its browser pid ${run.pid} and exited ${run.code}`);
    }
    const killed = await runChild('child-wait', 'SIGKILL');
    seen.push(killed.pid);
    assert.equal(killed.signal, 'SIGKILL', 'the SIGKILL child is killed');
    assert.equal(isAlive(killed.pid), true, `a SIGKILLed test cannot stop its browser pid ${killed.pid}`);
    const found = browsersUnder(TEST_TMP).map((row) => row.pid);
    assert.ok(found.includes(killed.pid), `the run check finds browser pid ${killed.pid} under ${TEST_TMP}`);
    await stopPids(found);
    assert.equal(isAlive(killed.pid), false, `the run check stopped browser pid ${killed.pid}`);
    console.log(`stray-check: ok: a SIGKILLed test left browser pid ${killed.pid}; the run check found it under the run's temp dir and stopped it`);
    console.log('stray-check: all checks passed');
  } finally {
    await stopPids(seen.filter(isAlive));
  }
}

(MODE && MODE.startsWith('child') ? child() : parent()).catch((error) => {
  console.error(`stray-check: FAILED: ${error.message}`);
  process.exitCode = 1;
});
