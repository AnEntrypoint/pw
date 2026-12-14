# CI for pw

The test suite runs on GitHub Actions: `.github/workflows/test.yml`.

- Four shards on ubuntu-24.04, each running two to nine suite steps through `node test/run.cjs`. The shard lists are in the matrix.
- Chromium is the snapshot build r1771304, cached by revision. The runner links it at `/usr/lib/chromium/chromium.real`, which the launcher lists, and the tests take it from `PWP_TEST_BROWSER`.
- npm dependencies are cached by the lockfile (`setup-node` with `cache: npm`).
- Superseded runs on the same ref are cancelled. Each shard uploads its logs and per-step timings (`logs-shard-N`, kept three days).

## Run times

| | wall time | per shard |
|---|---|---|
| host, the same 31 steps in series | about 12 min | not split |
| workflow, first green run (before rebalancing) | 5 min 14 s | 133 s to 293 s |
| workflow, green run 49236007930 (after rebalancing) | 3 min 35 s | 146 s to 165 s (job 179 s to 212 s with setup) |

## What stays on the host

- `test/webgpu.cjs` needs `/dev/dri` and a hardware adapter, so it runs only on the host.
- `test/live-browser.cjs`, `test/giveup.cjs` and `test/orphan.cjs` are red on main and are left out of the workflow until they are fixed.

## Host-only witnesses

These run on the host with the NVIDIA driver pinned, because the browser needs the hardware adapter:

- `test/webgpu.cjs` passes with `GPU_CHROME_ICD=/usr/share/vulkan/icd.d/nvidia_icd.json` (RTX 3060, ampere, hardware adapter) and with the AMD driver (Radeon 680M, rdna-2). Without the variable it reports a software adapter and fails.
- The bevy two-page wireweave witness (`bevy/scripts/check-lobby-wireweave.cjs`) passes with `PLAYWRITER_BROWSER_PATH=/data/cache/bin/chromium`, `GPU_CHROME_ICD` set to the NVIDIA driver and `EXPECT_GPU=nvidia`: `LOBBY_WIRE_PASS 11`.
