const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { envOf, isAlive, processRows } = require('../lib/procs');
const { ROOT, sleep, stopPids } = require('./support.cjs');

const RELAY = /start-relay-server|playwriter-ws-server/;
const RELAY_SCRIPT = path.join(ROOT, 'node_modules', 'playwriter', 'dist', 'start-relay-server.js');
const LIFECYCLE = path.join(__dirname, 'lifecycle.cjs');
const HOOK = pathToFileURL(path.join(__dirname, 'relay-port.mjs')).href;
const NODE_OPTIONS = [process.env.NODE_OPTIONS, `--import ${HOOK}`].filter(Boolean).join(' ');
const LIFECYCLE_TIMEOUT_MS = 300000;
const POLL_MS = 500;

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const answers = (port) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/version', timeout: 2000 }, (res) => {
    res.resume();
    resolve(res.statusCode === 200);
  });
  req.on('error', () => resolve(false));
  req.on('timeout', () => {
    req.destroy();
    resolve(false);
  });
});

const until = async (check, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(300);
  }
  return false;
};

const relaysAll = () => processRows().filter((row) => RELAY.test(row.cmd)).map((row) => row.pid);
const relaysOn = (port) => processRows()
  .filter((row) => RELAY.test(row.cmd) && envOf(row.pid).includes(`PWP_TEST_RELAY_PORT=${port}\0`))
  .map((row) => row.pid);

(async () => {
  const lifecyclePort = await freePort();
  const foreignPort = await freePort();
  assert.notEqual(lifecyclePort, 19988, 'the lifecycle relay runs on a free port, not the one on 19988');
  assert.notEqual(foreignPort, lifecyclePort, 'the two relays run on two different ports');
  const before = relaysAll();

  const foreign = spawn(process.execPath, [RELAY_SCRIPT], { cwd: ROOT, env: { ...process.env, NODE_OPTIONS, PWP_TEST_RELAY_PORT: String(foreignPort) }, stdio: 'ignore' });
  const seen = new Set();
  let poll = null;
  try {
    assert.equal(await until(() => answers(foreignPort), 15000), true, 'the foreign relay answers on its own port');
    assert.ok(processRows().some((row) => row.pid === foreign.pid && RELAY.test(row.cmd)), 'the foreign relay has the relay command line the lifecycle looks for');
    console.log(`relay-stop: ok: a relay the lifecycle did not start (pid ${foreign.pid}) answers on port ${foreignPort}`);

    poll = setInterval(() => relaysOn(lifecyclePort).forEach((pid) => seen.add(pid)), POLL_MS);
    const child = spawn(process.execPath, [LIFECYCLE], { cwd: ROOT, env: { ...process.env, NODE_OPTIONS, PLAYWRITER_PORT: String(lifecyclePort), PWP_TEST_RELAY_PORT: String(lifecyclePort) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    const exit = await new Promise((resolve) => {
      const timer = setTimeout(() => child.kill('SIGKILL'), LIFECYCLE_TIMEOUT_MS);
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    clearInterval(poll);
    poll = null;

    assert.equal(exit.code, 0, `lifecycle exited with ${exit.code ?? exit.signal}; tail: ${output.slice(-800)}`);
    assert.match(output, /lifecycle: 12 checks passed/, 'the lifecycle ran all its checks');
    const teardown = /teardown: stopped (\[[^\]]*\])/.exec(output);
    assert.ok(teardown, 'the lifecycle teardown printed the pids releaseDirectory stopped');
    const stopped = JSON.parse(teardown[1]);
    assert.ok(seen.size >= 1, 'the lifecycle started its own relay on the free port');
    assert.ok(stopped.length >= 1, 'releaseDirectory stopped the relay the lifecycle started');
    assert.ok(stopped.every((pid) => seen.has(pid)), 'every pid releaseDirectory stopped is a relay on the test port');
    for (const pid of seen) {
      if (!stopped.includes(pid)) assert.equal(isAlive(pid), false, `relay ${pid} that was not stopped had already exited`);
    }
    console.log(`relay-stop: ok: the lifecycle started ${seen.size} relay process(es) on port ${lifecyclePort}; releaseDirectory stopped ${JSON.stringify(stopped)} by pid`);

    for (const pid of stopped) assert.equal(isAlive(pid), false, `relay ${pid} is gone after the teardown`);
    assert.equal(await answers(lifecyclePort), false, 'the test port no longer answers');
    assert.deepEqual(relaysOn(lifecyclePort), [], 'no relay started on the test port is left');
    console.log('relay-stop: ok: the relay the lifecycle started is gone and its port stopped answering');

    assert.equal(stopped.includes(foreign.pid), false, 'the foreign relay was not stopped');
    assert.equal(isAlive(foreign.pid), true, 'the foreign relay is still running');
    assert.equal(await answers(foreignPort), true, 'the foreign relay still answers on its port');
    for (const pid of before) {
      assert.equal(stopped.includes(pid), false, `relay ${pid} from before the run was not stopped`);
      assert.equal(isAlive(pid), true, `relay ${pid} from before the run is still running`);
    }
    console.log('relay-stop: ok: a relay the lifecycle did not start is left alone');
  } finally {
    if (poll) clearInterval(poll);
    const mine = [...new Set([...relaysOn(lifecyclePort), ...relaysOn(foreignPort), foreign.pid])].filter((pid) => isAlive(pid));
    if (mine.length > 0) await stopPids(mine);
  }
  console.log('relay-stop: all checks passed');
  process.exit(0);
})().catch((error) => {
  console.error(`relay-stop: FAILED: ${error.message}`);
  process.exit(1);
});
