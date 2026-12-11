const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sleep, projectProcs, mcpSession, finishTest } = require('./support.cjs');

const { loadMcpTools, childReplies } = require('../lib/mcp-tools.cjs');

const MCP_TOOLS = loadMcpTools();

(async () => {
  const real = await childReplies();
  assert.deepEqual(real.initialize, MCP_TOOLS.initialize, 'lib/mcp-tools.json initialize matches the real child');
  assert.deepEqual(real.tools, MCP_TOOLS.tools, 'lib/mcp-tools.json tools match the real child; regenerate it when the pinned playwriter changes');
  console.log(`ok 1: static tool list matches the real child (${real.tools.map((tool) => tool.name).join(', ')})`);

  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-tools-proj-'));
  const session = mcpSession(proj);
  try {
    const initialize = await session.initializeOnly();
    assert.deepEqual(initialize, MCP_TOOLS.initialize);
    const listed = await session.toolsList();
    assert.deepEqual(listed.tools.slice(0, MCP_TOOLS.tools.length), MCP_TOOLS.tools);
    assert.equal(listed.tools.at(-1).name, 'browsers');
    await sleep(500);
    const procs = projectProcs(proj);
    assert.equal(procs.length, 1, `only the launcher runs before a tool call, found ${procs.map((row) => row.cmd).join(' | ')}`);
    console.log('ok 2: the launcher answers initialize and tools/list alone; no child, gate or lease yet');
  } finally {
    session.stop();
    await finishTest('tools');
    fs.rmSync(proj, { recursive: true, force: true });
  }
  await finishTest('tools');
  console.log('tools: all checks passed');
  process.exit(0);
})().catch(async (error) => {
  console.error(`tools: FAILED: ${error.message}`);
  process.exit(1);
});
