const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { finishTest } = require('./support.cjs');

const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'playwriter-project');
const SHAPES = ['execute.value', 'execute.status', 'execute.reply', 'browsers.list', 'browsers.list.status', 'browsers.close', 'status.text', 'status.json', 'tools.list', 'after.execute.value', 'after.execute.browserFact', 'after.browsers.list', 'after.browsers.close', 'after.status.text', 'after.status.json'];

const depth = (value) => (value && typeof value === 'object' ? 1 + Math.max(0, ...Object.values(value).map(depth)) : 0);

const mcp = (proj) => {
  const child = spawn(process.execPath, [BIN], { cwd: proj, env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let nid = 1;
  const waiting = new Map();
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let at;
    while ((at = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, at);
      buf = buf.slice(at + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    }
  });
  child.stderr.on('data', () => {});
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nid++;
    const timer = setTimeout(() => reject(new Error(method + ' timed out')), 180000);
    waiting.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { child, call };
};

const STATUS_KEYS = ['project', 'gatePid', 'gatePort', 'debugPort', 'browserPid', 'browserRunning', 'browserSource', 'browserAdopted', 'browserWarning', 'lastStartFailure', 'leases', 'pages'];
const BROWSER_KEYS = ['pid', 'owner', 'project', 'gatePid', 'debugPort', 'profile', 'adopted', 'pages'];

(async () => {
  const table = fs.readFileSync(path.join(ROOT, 'docs', 'RESPONSE_SHAPES.md'), 'utf8');
  for (const shape of SHAPES) {
    assert.ok(table.split('\n').some((row) => row.startsWith(`| ${shape} |`)), `docs/RESPONSE_SHAPES.md has a row for ${shape}`);
  }
  console.log(`ok: the inventory has a row for each of ${SHAPES.length} reply shapes`);

  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-response-diet-'));
  fs.mkdirSync(path.join(proj, '.git'));
  const m = mcp(proj);
  try {
    await m.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'response-diet', version: '0' } });
    m.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const first = await m.call('tools/call', { name: 'execute', arguments: { code: 'return 1 + 1' } });
    assert.ok(first.result.content.some((block) => /browser pid \d+/.test(block.text)), 'the first call names the browser it started');
    const second = await m.call('tools/call', { name: 'execute', arguments: { code: 'return 2 + 2' } });
    assert.equal(second.result.content.length, 1, 'a call that leaves the browser as it was returns the value only, got ' + second.result.content.length + ' blocks');
    assert.match(second.result.content[0].text, /\[return value\] 4/, 'the value block is the snippet value');
    const boom = await m.call('tools/call', { name: 'execute', arguments: { code: "throw new Error('boom-diet')" } });
    assert.equal(boom.result.isError, true, 'a throwing snippet is an error');
    assert.ok(boom.result.content.some((block) => /browser pid \d+/.test(block.text)), 'an error reply names the browser');
    assert.ok(boom.result.content.every((block) => !/browsers:/.test(block.text)), 'no machine-wide list in an execute reply');
    console.log('response-diet: ok: execute returns the value alone when the browser is as it was, and names it on the first call and on an error');

    const listed = await m.call('tools/call', { name: 'browsers', arguments: { action: 'list' } });
    const listText = listed.result.content;
    assert.equal(listText.length, 1, 'browsers list: one content block, no status block: ' + listText.length);
    const body = JSON.parse(listText[0].text);
    assert.ok(depth(body) <= 3, 'browsers list body is at most depth 3 (object, array, record), got ' + depth(body));
    assert.deepEqual(Object.keys(body).filter((key) => key !== 'browsers'), [], 'browsers list has no field beside browsers while the browsers are scanned: ' + Object.keys(body));
    assert.ok(Array.isArray(body.browsers), 'browsers list body names an array of browsers');
    const mine = body.browsers.find((browser) => browser.owner === 'this project');
    assert.ok(mine, 'browsers list names this project browser: ' + JSON.stringify(body).slice(0, 300));
    for (const key of Object.keys(mine)) assert.ok(BROWSER_KEYS.includes(key), 'browser record field ' + key + ' is one a caller reads');
    assert.ok(listText[0].text.length < 1200, 'browsers list reply stays under 1200 bytes: ' + listText[0].text.length);
    console.log('response-diet: ok: browsers list is one block of depth ' + depth(body) + ', ' + listText[0].text.length + ' bytes');

    const statusText = spawnSync(process.execPath, [BIN, 'status'], { cwd: proj, env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0' }, encoding: 'utf8', timeout: 60000 });
    assert.equal(statusText.status, 0, statusText.stderr);
    assert.ok(!/^browsers:/m.test(statusText.stdout), 'status prints no machine-wide list unless asked with --all');
    assert.match(statusText.stdout, /gate pid \d+/, 'status names this project gate');
    assert.ok(statusText.stdout.length < 900, 'status text stays under 900 bytes: ' + statusText.stdout.length);
    const statusAll = spawnSync(process.execPath, [BIN, 'status', '--all'], { cwd: proj, env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0' }, encoding: 'utf8', timeout: 60000 });
    assert.match(statusAll.stdout, /^browsers: /m, 'status --all adds the machine list');
    const statusJson = JSON.parse(spawnSync(process.execPath, [BIN, 'status', '--json'], { cwd: proj, env: { ...process.env, PLAYWRITER_PROJECT_DIR: proj, PLAYWRITER_TELEMETRY: '0' }, encoding: 'utf8', timeout: 60000 }).stdout);
    assert.equal(depth(statusJson), 1, 'status --json is one flat object, got depth ' + depth(statusJson));
    assert.ok(Object.keys(statusJson).every((key) => STATUS_KEYS.includes(key)), 'status --json names only fields a caller reads: ' + Object.keys(statusJson));
    assert.equal(statusJson.browserRunning, true, 'status --json reports this project browser running');
    assert.ok(!('browsers' in statusJson), 'status --json has no machine list without --all');
    console.log('response-diet: ok: status is this project only, --all adds the machine list, --json is one flat object of ' + Object.keys(statusJson).length + ' fields');

    const refused = await m.call('tools/call', { name: 'browsers', arguments: { action: 'close', target: 'nope' } });
    assert.equal(refused.result.isError, true, 'a bad close target is an error');
    assert.equal(refused.result.content.length, 1, 'a bad close target has one block');
    assert.deepEqual(Object.keys(JSON.parse(refused.result.content[0].text)), ['error'], 'a bad close target replies with error only');

    const closed = await m.call('tools/call', { name: 'browsers', arguments: { action: 'close', target: 'project' } });
    const closedBody = JSON.parse(closed.result.content[0].text);
    assert.equal(closed.result.content.length, 1, 'a close has one block');
    assert.equal(closedBody.closed, true, 'closing this project browser reports closed');
    assert.ok(Object.keys(closedBody).every((key) => ['closed', 'pid', 'reason'].includes(key)), 'a close reply names only closed, pid and reason: ' + Object.keys(closedBody));
    console.log('response-diet: ok: a close reply is ' + JSON.stringify(closedBody));
  } finally {
    m.child.kill('SIGTERM');
  }
  await finishTest('response-diet', { graceMs: 40000 });
  fs.rmSync(proj, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  console.log('response-diet: all checks passed');
})().catch(async (error) => {
  console.error(`response-diet: FAILED: ${error.message}`);
  await finishTest('response-diet').catch(() => {});
  process.exitCode = 1;
});
