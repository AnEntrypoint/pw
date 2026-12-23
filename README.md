# pw

playwriter with one Chrome profile per project. The browser starts on first use and stops after 5 minutes with no traffic.

pw installs playwriter 0.9.0 and gives each project its own Chrome profile, kept at `.playwriter/browser-profile`.

Requirements: git, Node 22 or later, and a Chrome or Chromium. If no browser is found on first use, playwriter downloads Chrome for Testing.

Install, once. It needs only add-mcp, run through npx:

    npx -y add-mcp "npx -y github:AnEntrypoint/pw" -n playwriter --all -g -y

`-g` is user level. `--all` writes every agent add-mcp supports. Use `-a claude-code` for one agent.

Each agent gets an MCP entry named `playwriter`. Listing tools starts nothing; the first call to a browser tool starts a gate for the project and takes a lease on it. The gate listens on 127.0.0.1 and starts Chrome when a request arrives. Each launcher holds one lease, released when its launcher exits, including when it is killed. When the last lease is released, the gate stops the browser it started, waits 5 seconds for a new lease, and exits. A gate that never had a lease exits after the idle time.

The project is the first of these that applies: `PLAYWRITER_PROJECT_DIR`; the nearest folder that holds `.playwriter`, searched upwards from the current directory; the nearest folder that holds `.git`; the current directory. A command run from a subdirectory therefore uses the same gate and profile as one run from the root. A gate that answers for another project is refused, and never adopted.

An execute reply is the snippet's value. It adds one line about this project's browser (pid, debug port, gate pid, pages) only when the browser is new or stopped, or when the call failed. `playwriter-project status` prints this project's gate, browser and pages; `status --all` also lists every Chromium on the machine; `status --json` prints one flat JSON object (gatePid, gatePort, debugPort, browserPid, browserRunning, browserSource, leases, and pages as a count). Status does not start the browser and does not count as traffic for the idle timer.

The gate records the pid of each browser it starts in `.playwriter/browser.pid`. A browser that answers on the project's debug port but has another pid is reported as `adopted: true` with a warning, and the gate logs the same warning. The gate does not stop an adopted browser. The pid check runs on Linux and macOS only; where the listener's pid cannot be read, the browser counts as adopted and is never stopped. A browser counts as gone after three failed probes in a row. While its profile's `SingletonLock` names a live browser, the gate does not start another one on that profile.

In a Linux container, add `--env PLAYWRITER_NO_SANDBOX=1` to the install command. Tabs close on an idle stop, and session cookies do not survive it.

Add `.playwriter/` to each project's `.gitignore`.

The manual is `docs/index.html`. It covers the install options, the modes, the files, the environment, the limits and the troubleshooting messages.

## One page per project

A project keeps one page. `context.newPage()` in a session hands back a page no live session holds, when the project has one, and opens a new page only when it has none. The gate follows each session's CDP connection: a page the session created, or attached to while no other live session held it, is that session's page. When a session's connection closes, or it sends nothing for `PLAYWRITER_PAGE_IDLE_MS` (default 600000), its pages are no longer held. The gate keeps the newest page no session holds and closes the others; a page no session ever held is closed only while no session is active. A page whose origin refuses three probes in a row, or that shows a Chrome error page, is closed once its session has been quiet for 30 seconds. `about:blank` pages follow the blank-tab grace and the anchor page. `GET /__pwp/pages` on the gate lists the pages no session holds, newest first.

A browser the gate starts carries `--keep-alive-for-test`, so it stays up with no window and no page, and the gate keeps no `about:blank` page in it: on every tidy it closes each `about:blank` page that no live session holds, and at launch the empty new-tab page. A browser without that flag (adopted, or started by an older launcher) still gets one `about:blank` page while no other page exists, because closing its last page would end it. `test/blank-tabs.cjs` restarts the browser with restore three times and fails on a second blank page.

## Browsers on this machine

A process counts as a browser when its program is Chromium or Chrome and it has no `--type=` argument. That leaves out renderer, GPU and helper processes. Linux reads `/proc`; macOS runs `ps`. Each browser line gives:

- the pid and the owner: this project's gate, another project's gate with its project path, or none when no pw profile is in use;
- the profile directory, or `default` when the browser has no `--user-data-dir`;
- the debug port, when `--remote-debugging-port` is in its arguments;
- the page count from `/json/list`, when that port answers;
- the window count from `xdotool search --pid`, when `DISPLAY` is set and xdotool is installed. Without xdotool the line has no window count. A busy X server can make a count read 0.

The scan is cached for 2 seconds in each MCP process. Each probe waits at most 700 ms and the probes run in parallel, so a tool call waits about one second at most for the block.

## The browsers tool

Each MCP session lists a `browsers` tool next to `execute` and `reset`. It takes `action`, `target` and `force`.

- `action: "list"` returns every browser as JSON.
- `action: "close"` with `target: "project"` closes this project's browser through its gate, the same way the idle stop does. It is refused while another lease is held, unless `force` is true. The refusal lists the lease pids. The calling session's own lease does not count. An adopted browser is refused.
- `action: "close"` with `target: "pid:<n>"` closes a browser only when its pid is the one this project's gate started, the pid in `.playwriter/browser.pid`. Any other pid is refused, and the refusal names its owner: another project's gate with its path, a default or other browser, or an adopted browser. The lease rule applies here too.

The reply is JSON: `closed` true with the `pid`, or `closed` false with the `pid` and a `reason`. The tool never closes a page. Closing a browser ends its tabs.

A gate that runs code from before the browsers tool does not report `closeVerb` in its status, so `browsers close` is refused on it until it goes idle and exits.

Limits: Windows is not covered by the browser scan or the browsers tool. The block says so, and close is refused. macOS is scanned with ps and is not tested. The default browser is listed with owner none and is never closed by the tool.

## GPU

The browser renders on the GPU when the host has one; `PLAYWRITER_DISABLE_GPU=1` turns it off. `GPU_CHROME_ICD` (a Vulkan ICD file) picks the GPU, and changing it restarts the browser. `npm run webgpu` proves a hardware WebGPU adapter by running a compute shader and reading the result back; `PWP_EXPECT_VENDOR` also checks the vendor.
