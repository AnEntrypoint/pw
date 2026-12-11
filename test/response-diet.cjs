const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SHAPES = ['execute.value', 'execute.status', 'execute.reply', 'browsers.list', 'browsers.list.status', 'browsers.close', 'status.text', 'status.json', 'tools.list'];

(async () => {
  const table = fs.readFileSync(path.join(ROOT, 'docs', 'RESPONSE_SHAPES.md'), 'utf8');
  for (const shape of SHAPES) {
    assert.ok(table.split('\n').some((row) => row.startsWith(`| ${shape} |`)), `docs/RESPONSE_SHAPES.md has a row for ${shape}`);
  }
  console.log(`ok: the inventory has a row for each of ${SHAPES.length} reply shapes`);
  console.log('response-diet: all checks passed');
})().catch((error) => {
  console.error(`response-diet: FAILED: ${error.message}`);
  process.exitCode = 1;
});
