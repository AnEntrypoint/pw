const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const FILE = path.join(__dirname, 'mcp-tools.json');
const CHILD = path.join(__dirname, '..', 'node_modules', 'playwriter', 'bin.js');
const RELAY_LOG_TOKEN = '<playwriter relay log>';
const REPLY_WAIT_MS = 30000;

const relayLogPath = (env = process.env) => env.PLAYWRITER_LOG_FILE_PATH || path.join(os.homedir(), '.playwriter', 'relay-server.log');
const inJsonString = (text) => JSON.stringify(text).slice(1, -1);
const swap = (text, from, to) => text.split(inJsonString(from)).join(inJsonString(to));

const loadMcpTools = (env) => JSON.parse(swap(fs.readFileSync(FILE, 'utf8'), RELAY_LOG_TOKEN, relayLogPath(env)));
const saveMcpTools = (value, env) => fs.writeFileSync(FILE, `${swap(JSON.stringify(value, null, 2), relayLogPath(env), RELAY_LOG_TOKEN)}\n`);

async function childReplies() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-tools-'));
  const child = spawn(process.execPath, [CHILD], {
    cwd: dir,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PLAYWRITER_TELEMETRY: '0', PLAYWRITER_DIRECT: 'ws://127.0.0.1:9/devtools/browser/unused' },
  });
  const replies = new Map();
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) {
        const msg = JSON.parse(line);
        replies.set(msg.id, msg);
      }
    }
  });
  const ask = async (id, method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    const end = Date.now() + REPLY_WAIT_MS;
    while (!replies.has(id) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 100));
    if (!replies.has(id)) throw new Error(`the real playwriter child did not answer ${method} within ${REPLY_WAIT_MS} ms`);
    return replies.get(id).result;
  };
  try {
    const initialize = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'drift', version: '0' } });
    const list = await ask(2, 'tools/list', {});
    return { initialize, tools: list.tools };
  } finally {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { RELAY_LOG_TOKEN, relayLogPath, loadMcpTools, saveMcpTools, childReplies };
