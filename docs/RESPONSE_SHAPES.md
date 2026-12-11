# pw reply shapes: inventory

Stage 2 of specs/response-diet.md (hyperagent). Measured on 2026-12-11 from real calls through the launcher's MCP server (no-arg mode) and its CLI, in a fresh project with one browser of this project open and no other browser on the machine. Sizes are bytes of the whole JSON-RPC reply or CLI stdout. Depth counts object and array levels: a flat object is 1, an object holding an array of flat records is 3.

| shape id | transport | size now (bytes) | depth now | what is in it | readers |
|---|---|---|---|---|---|
| execute.value | playwriter_execute, content[0] | 36 | text | the snippet's value, as `[return value] …` | gm checks (browser_feedback.cpp, lazy_browser.cpp, idle_cpu.cpp); agents |
| execute.status | playwriter_execute, content[1], appended to every call | 201 (523 on a cold call) | text, one header line then one line per browser on the machine, then page lines | gate header (project, gate pid, port, debug port, browser pid, leases); every browser on the machine with owner and page count | gm checks (browser_feedback.cpp asserts `browsers:` and `gate pid`; browser_scope.cpp); agents |
| execute.reply | playwriter_execute, whole JSON-RPC reply | 643 cold, 336 warm | envelope 2 (result.content[] objects) | value block plus status block | gm, agents |
| browsers.list | playwriter_browsers action list, content[0] | 764 | 6 (browsers{} → browsers[] → pageList[] → record) | every browser on the machine with owner, profile, ports, windows, scan time, and this project's page list | test/lifecycle.cjs (browsers.supported); gm browser_scope.cpp; agents |
| browsers.list.status | playwriter_browsers, content[1] | 201 | text | the same status block as execute.status | gm checks |
| browsers.close | playwriter_browsers action close, content[0] | 58 (error case) | 1 (error); success adds closed[] and refused[] arrays and a machine list | outcome arrays and the machine list after the close | test/lifecycle.cjs (closed.closed.length) |
| status.text | playwriter-project status | 602 | text | gate header, every browser on the machine, this project's page lines | humans; gm checks that match `browsers:` and `gate pid` |
| status.json | playwriter-project status --json | 1701 | 6 (browsers.browsers[].pageList[]) | project, gate{pid,port}, debugPort, profile, browser{pid,running,source,adopted,warning,lastStartFailure}, leases, leaseHolders[], closeVerb, pages[], browsers{} | test/orphan.cjs, test/stale.cjs, test/signals.cjs, test/firstpage.cjs, test/lifecycle.cjs |
| tools.list | tools/list, once per session | 55817 | 2 | the three tools (execute, reset, browsers) with their schemas | gm mcp-tools drift check (lib/mcp-tools.json); test/tools.cjs |

## Findings

- Every execute call returns the status block, and it lists every Chromium on the machine, not only this project's. The block repeats the machine list unless the machine list changed since the last call of the same proxy.
- A browsers.list reply nests six levels deep, and the project's page list sits at the bottom of it.
- status.json repeats project and profile inside browsers[] and repeats the browser's own fields at the top level.
- leaseHolders and closeVerb appear in status.json with no reader in the repo outside the launcher's own internal status route.

## After stage 4 (current shapes, measured 2026-12-11)

Ceilings: each shape stays at or under its size here. A change that makes a reply larger or deeper than its row fails the review.

| shape id | transport | size after (bytes) | depth after | what is in it | readers |
|---|---|---|---|---|---|
| after.execute.value | playwriter_execute, every call | 109 (value only, warm) | text (no nesting) | the snippet's value, nothing else | agents; gm checks still expect the old status block until gm stage 5 |
| after.execute.browserFact | playwriter_execute, only on the first call that sees a new browser, on an error, or when the browser is not running | 61 | text, one line | browser pid, debug port, gate pid, pages (this project only) | agents |
| after.browsers.list | playwriter_browsers action list | 594 (one browser, this project; each further browser adds one line) | text (depth 1: one flat line per browser) | every browser on the machine (asked for), one line each: pid, owner, debug port, pages; gate pid when owned; profile for other owners; ADOPTED when adopted | agents; test/lifecycle.cjs; test/response-diet.cjs |
| after.browsers.close | playwriter_browsers action close | 153 (error case) | 1 | closed and pid, or closed false with pid and reason, or error | test/lifecycle.cjs |
| after.status.text | playwriter-project status | 345 | text | this project gate header and its pages; --all adds the machine list | humans; test/response-diet.cjs |
| after.status.json | playwriter-project status --json | 245 | 1 (flat) | gatePid, gatePort, debugPort, browserPid, browserRunning, browserSource, leases, pages as a count; browserAdopted, browserWarning, lastStartFailure only when set | test/orphan.cjs, test/stale.cjs, test/signals.cjs, test/firstpage.cjs |

Removed as unread: the machine-wide status block on every execute and browsers reply, the browsers list in close replies, scanMs, windows, supported (when true), leaseHolders and closeVerb in the CLI JSON, the pageList of other projects, and the page-line dedupe state.

browsers.list is now depth 1 as text, one line per browser, so every reply in the table is depth 1 except status.json, which is one flat object, and the text status.
