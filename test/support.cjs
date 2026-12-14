const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { processRows } = require('../lib/procs');

const ROOT = path.resolve(__dirname, '..');
const WRAPPER = path.join(ROOT, 'bin', 'playwriter-project');

const TOKEN = randomUUID();
process.env.PWP_TEST_TOKEN = TOKEN;
process.env.PLAYWRITER_NO_SANDBOX = '1';
process.env.PLAYWRITER_HEADLESS = '1';
const TOKEN_MARK = `PWP_TEST_TOKEN=${TOKEN}\0`;
const TEST_TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-test-')));
process.env.TMPDIR = TEST_TMP;
process.env.PLAYWRITER_BROWSER_PATH = process.env.PWP_TEST_BROWSER || '/data/cache/bin/chromium';
delete process.env.PLAYWRITER_CHROMIUM_ARGS;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const GONE_AFTER_PROBES = 3;
const PROBE_GAP_MS = 1000;
const confirmedGone = async (probe, gapMs = PROBE_GAP_MS) => {
  for (let miss = 1; miss <= GONE_AFTER_PROBES; miss += 1) {
    if (await probe()) return false;
    if (miss < GONE_AFTER_PROBES) await sleep(gapMs);
  }
  return true;
};
function processTable() {
  return processRows();
}

function holdersOf(roots) {
  const rows = processRows();
  const tree = new Map();
  for (const root of roots) {
    const row = rows.find((candidate) => candidate.pid === root.pid && candidate.pid !== process.pid && root.cmd.test(candidate.cmd));
    if (row) tree.set(row.pid, { cmd: row.cmd, now: root.now === true });
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) {
      if (tree.has(row.ppid) && !tree.has(row.pid) && row.pid !== process.pid) {
        tree.set(row.pid, { cmd: row.cmd, now: false });
        grew = true;
      }
    }
  }
  return tree;
}

function liveIn(tree, selected = () => true) {
  const now = new Map(processRows().map((row) => [row.pid, row.cmd]));
  return [...tree].filter(([pid, holder]) => selected(holder) && now.get(pid) === holder.cmd).map(([pid]) => pid);
}

const describeHolders = (tree, pids) => pids.map((pid) => `${pid} ${tree.get(pid).cmd}`).join('; ') || 'none';

async function releaseDirectory(dir, roots, { graceMs = 30000 } = {}) {
  const tree = holdersOf(roots);
  const closed = liveIn(tree, (holder) => holder.now);
  if (closed.length > 0) await stopPids(closed);
  const end = Date.now() + graceMs;
  let running = liveIn(tree);
  while (running.length > 0 && Date.now() < end) {
    await sleep(500);
    running = liveIn(tree);
  }
  const stopped = [...closed];
  if (running.length > 0) {
    stopped.push(...running);
    await stopPids(running);
    running = liveIn(tree);
  }
  if (running.length > 0) throw new Error(`${dir} is still held: ${describeHolders(tree, running)} survived the stop`);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  } catch (error) {
    throw new Error(`${dir} is still held after every recorded process stopped (${error.code ?? error.message}); recorded: ${describeHolders(tree, [...tree.keys()])}`);
  }
  return { stopped };
}

function projectProcs(proj) {
  const marker = `PLAYWRITER_PROJECT_DIR=${proj}\0`;
  return processTable().filter((row) => row.state !== 'Z' && row.pid !== process.pid && (row.cmd.includes(proj) || row.env.includes(marker)));
}

function label(row) {
  if (row.cmd.includes('playwriter-ws-server')) return 'relay';
  if (row.cmd.includes('--gate')) return 'gate';
  const type = /--type=(\S+)/.exec(row.cmd)?.[1];
  if (type) {
    const sub = /--utility-sub-type=(\S+)/.exec(row.cmd)?.[1];
    return sub ? `browser-${type}:${sub.split('.').pop()}` : `browser-${type}`;
  }
  if (row.cmd.includes('--user-data-dir=')) return 'browser';
  if (row.cmd.includes('playwriter-project')) return 'launcher';
  return 'playwriter-mcp';
}

function summarize(proj) {
  const rows = projectProcs(proj);
  const byLabel = {};
  for (const row of rows) {
    const key = label(row);
    byLabel[key] ??= { processes: 0, rssMB: 0 };
    byLabel[key].processes += 1;
    byLabel[key].rssMB += Math.round(row.rssKb / 1024);
  }
  return { processes: rows.length, rssMB: Math.round(rows.reduce((sum, row) => sum + row.rssKb, 0) / 1024), byLabel };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function stopPids(pids) {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
  await sleep(1500);
  for (const pid of pids.filter(alive)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

function ownedRows() {
  return processTable().filter((row) => row.pid !== process.pid && row.state !== 'Z' && row.env.includes(TOKEN_MARK));
}

async function finishTest(name, { graceMs = 15000, keep = [] } = {}) {
  const end = Date.now() + graceMs;
  const mine = () => ownedRows().filter((row) => !keep.includes(row.pid));
  let rows = mine();
  while (rows.length > 0 && Date.now() < end) {
    await sleep(200);
    rows = mine();
  }
  const leftovers = rows.map((row) => `${row.pid} ${label(row)}`);
  await stopPids(rows.map((row) => row.pid));
  if (leftovers.length > 0) throw new Error(`${name} left its own processes behind: ${leftovers.join(', ')}`);
  return { leftovers };
}

function mcpSession(proj, env = {}) {
  const child = spawn(process.execPath, [WRAPPER], {
    cwd: proj,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0', ...env },
  });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const waiters = new Map();
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiters.has(msg.id)) {
        waiters.get(msg.id)(msg);
        waiters.delete(msg.id);
      }
    }
  });
  let nextId = 1;
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 90000);
    waiters.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  return {
    pid: child.pid,
    exited,
    stderr: () => stderr,
    async initialize() {
      await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'witness', version: '0' } });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      return call('tools/list', {});
    },
    async initializeOnly() {
      const msg = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'witness', version: '0' } });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      return msg.result;
    },
    async toolsList() {
      return (await call('tools/list', {})).result;
    },
    async exec(code) {
      const msg = await call('tools/call', { name: 'execute', arguments: { code } });
      return (msg.result?.content ?? []).map((part) => part.text).join('') || JSON.stringify(msg);
    },
    async end(ms = 15000) {
      child.stdin.end();
      await Promise.race([exited, sleep(ms)]);
    },
    stop() {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    },
  };
}

const within = (file, dir) => typeof file === 'string' && (file === dir || file.startsWith(dir + path.sep));
const profileOf = (cmd) => /--user-data-dir=(\S+)/.exec(cmd)?.[1] ?? null;
const projectOf = (env) => /(?:^|\0)PLAYWRITER_PROJECT_DIR=([^\0]*)/.exec(env)?.[1] ?? null;

function browsersUnder(dir) {
  return processRows().filter((row) => row.pid !== process.pid && row.state !== 'Z' && within(profileOf(row.cmd), dir));
}

function gatesUnder(dir) {
  return processRows().filter((row) => row.pid !== process.pid && row.state !== 'Z' && row.cmd.includes('--gate') && within(projectOf(row.env), dir));
}

function recordedUnder(dir) {
  const states = [];
  const visit = (at, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'browser-profile') continue;
      const next = path.join(at, entry.name);
      if (entry.name === '.playwriter') states.push(next);
      else if (depth > 0) visit(next, depth - 1);
    }
  };
  visit(dir, 3);
  const pids = [];
  for (const state of states) {
    const read = (name) => {
      try {
        return fs.readFileSync(path.join(state, name), 'utf8');
      } catch {
        return '';
      }
    };
    const profile = path.join(state, 'browser-profile');
    const browser = Number(read('browser.pid'));
    if (browser && profileOf(processRows().find((row) => row.pid === browser)?.cmd ?? '') === profile) pids.push(browser);
    for (const match of read('gate.log').matchAll(/gate pid=(\d+)/g)) {
      const gate = Number(match[1]);
      const row = processRows().find((candidate) => candidate.pid === gate);
      if (row && row.cmd.includes('--gate') && projectOf(row.env) === path.dirname(state)) pids.push(gate);
    }
  }
  return [...new Set(pids)];
}

async function releaseBrowsers(dir) {
  const pids = [...new Set([...recordedUnder(dir), ...browsersUnder(dir).map((row) => row.pid), ...gatesUnder(dir).map((row) => row.pid)])];
  if (pids.length > 0) await stopPids(pids);
  return pids;
}

const killNow = (pids) => {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
};

process.on('exit', (code) => {
  const browsers = browsersUnder(TEST_TMP);
  killNow([...browsers, ...gatesUnder(TEST_TMP)].map((row) => row.pid));
  if (browsers.length > 0) {
    process.stderr.write(`${path.basename(process.argv[1] ?? 'test')}: FAILED: left ${browsers.length} browser process(es) under ${TEST_TMP}, stopped by pid: ${browsers.map((row) => `${row.pid} ${row.cmd.slice(0, 160)}`).join('; ')}\n`);
    process.exitCode = 1;
    return;
  }
  if ((process.exitCode ?? code) === 0) fs.rmSync(TEST_TMP, { recursive: true, force: true });
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(128 + os.constants.signals[signal]));

module.exports = { TEST_TMP, browsersUnder, gatesUnder, recordedUnder, releaseBrowsers, ROOT, WRAPPER, TOKEN, sleep, GONE_AFTER_PROBES, PROBE_GAP_MS, confirmedGone, processTable, projectProcs, label, summarize, stopPids, alive, finishTest, ownedRows, releaseDirectory, mcpSession };
