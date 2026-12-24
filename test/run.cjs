const path = require('node:path');
const { spawn } = require('node:child_process');
const { TEST_TMP, browsersUnder, gatesUnder, stopPids } = require('./support.cjs');

const STEPS = [
  ['patch.cjs'], ['tools.cjs'], ['lifecycle.cjs'], ['leases.cjs'], ['signals.cjs'], ['fallback.cjs'], ['ready.cjs'], ['stale.cjs'],
  ['start.cjs'], ['browser-path.cjs'], ['signal.cjs'], ['callprobe.cjs'], ['negative-control.cjs'], ['live-browser.cjs'],
  ['executor.cjs', 'direct'], ['executor.cjs', 'headless'], ['giveup.cjs'], ['close-noop.cjs'], ['close-refusals.cjs'],
  ['platform-listing.cjs'], ['adopted-refusal.cjs'], ['commandof-win32.cjs'], ['teardown-hold.cjs'], ['chromium-args.cjs'],
  ['chromium-args-red.cjs'], ['one-page.cjs'], ['blank-tabs.cjs'], ['idle-page.cjs'], ['session-pages.cjs'], ['last-window.cjs'], ['stray-check.cjs'], ['orphan.cjs'], ['clientless-exit.cjs'], ['execute-file.cjs'], ['overlay-fail-fast.cjs'], ['overlay-reads.cjs'], ['orphan-child.cjs'], ['restored-tabs.cjs'], ['start-hold.cjs'],
  ['response-diet.cjs'], ['inflight-lease.cjs'], ['webgpu.cjs'], ['ws-frames.cjs'],
];
const only = process.argv.slice(2);
const steps = only.length > 0 ? STEPS.filter(([file]) => only.includes(file) || only.includes(path.basename(file, '.cjs'))) : STEPS;

let current = null;
let interrupted = null;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.removeAllListeners(signal);
  process.on(signal, () => {
    interrupted = signal;
    if (current) current.kill('SIGTERM');
  });
}

const runStep = ([file, ...args]) => new Promise((resolve) => {
  current = spawn(process.execPath, [path.join(__dirname, file), ...args], { stdio: 'inherit', env: { ...process.env, TMPDIR: TEST_TMP } });
  current.once('exit', (code, signal) => {
    current = null;
    resolve(code ?? 128 + (signal ? require('node:os').constants.signals[signal] : 0));
  });
});

(async () => {
  let failed = null;
  for (const step of steps) {
    if (interrupted) {
      failed = `interrupted by ${interrupted}`;
      break;
    }
    const code = await runStep(step);
    if (code !== 0) {
      failed = `${step.join(' ')} exited ${code}`;
      break;
    }
  }
  const browsers = browsersUnder(TEST_TMP);
  const gates = gatesUnder(TEST_TMP);
  if (browsers.length > 0 || gates.length > 0) {
    await stopPids([...browsers, ...gates].map((row) => row.pid));
    console.error(`npm test: FAILED: ${browsers.length} browser and ${gates.length} gate process(es) were still alive under ${TEST_TMP} after the run, stopped by pid: ${[...browsers, ...gates].map((row) => `${row.pid} ${row.cmd.slice(0, 200)}`).join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log(`npm test: no browser or gate is alive under ${TEST_TMP} after ${steps.length} steps`);
  }
  if (failed) {
    console.error(`npm test: FAILED: ${failed}`);
    process.exitCode = 1;
  }
})();
