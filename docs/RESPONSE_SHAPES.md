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
