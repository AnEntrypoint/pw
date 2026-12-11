const { childReplies, saveMcpTools, RELAY_LOG_TOKEN } = require('../lib/mcp-tools.cjs');

childReplies().then((replies) => {
  saveMcpTools(replies);
  console.log(`lib/mcp-tools.json: ${replies.tools.length} tools from the pinned playwriter; the relay log path is stored as ${RELAY_LOG_TOKEN}`);
}, (error) => {
  console.error(`mcp-tools: FAILED: ${error.message}`);
  process.exitCode = 1;
});
