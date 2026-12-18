# KexEdit reference release spike

Stage 2 baseline for `bcadf86277e53c6a4e93072bcd96c33810129f5c`. Reference source and dependency lockfile are unchanged from that pin. This is an external driver, not a change to the CLI or solver.

## Workloads and boundaries

- **Short full:** `src/authoring/first-drop.kex`, 650 ticks. **Short late edit:** add 0.001 to the first Bézier control of the second normal-G transition. Accepted inputs first change at row 325; the march restarts at chunk 0.
- **Long full:** 5,000 ticks of the analytic execution-test angular rates as v6 sampled lanes, with a driven 20 m/s hold and a 1 m/s² limit. **Long late edit:** change pitch-rate sample 3500 to 0.4 rad/s. Accepted inputs first change at row 3500; restart chunk 3.
- For each late edit, `*-edited-full` solves edited document text afresh. Both full variants time in-memory `.kex` text decoding, validation, resolution, the policy march, WASM execution allocation, the second march and path publication. They exclude disk I/O, CLI startup/rendering and edit transaction construction. Each iteration calls `solveRide(openSavedRide(text))` and checks completion; only the WASM module, not ride results, is reused.
- `*-incremental` measures **execution only**: an existing ride receives the accepted input suffix and calls `pass`. Document resolution and the policy march used to obtain those suffixes are untimed setup; the reference document API has no incremental solve. Each iteration alternates edited and original inputs and checks restart and a new publication generation. These numbers are not document-edit latency.
- `long-direct` is the separate execution-test control with varying acceleration and a one-row replacement at 3500. Row 2047 is a correctness-only boundary control: restart at chunk 1, not 2.

## Reproduce

From the candidate repository root, extract the pinned tree and overlay only
the original driver. Install from the pin's lockfile; do not link `src` or
`node_modules` from the candidate. The pin predates the driver, which is taken
from the baseline commit. The following runs only the reference equivalence check:

```bash
(
    set -eu
    tree=$(mktemp -d)
    trap 'rm -rf "$tree"' EXIT
    git archive bcadf86277e53c6a4e93072bcd96c33810129f5c | tar -x -C "$tree"
    driver=benchmarks/rust-core/reference.ts
    mkdir -p "$tree/$(dirname "$driver")"
    git show b89323b:"$driver" > "$tree/$driver"
    cd "$tree"
    bun install --frozen-lockfile
    bun build "$driver" --target=bun --minify --outfile=reference.js
    timeout 10s env NODE_ENV=production bun reference.js check
)
```

For a baseline measurement, replace the last two commands in the subshell
with the block below (omit its fences). Use an idle equivalent Linux host and
choose a CPU whose SMT sibling is idle. CPU 2 was used here.

```bash
set -eu
out=$(mktemp -d)
bun build benchmarks/rust-core/reference.ts --target=bun --minify --outfile="$out/reference.js"
timeout 10s env NODE_ENV=production taskset -c 2 bun "$out/reference.js" check
status=0
timeout 10s env NODE_ENV=production taskset -c 2 bun "$out/reference.js" check-no-op > "$out/no-op.log" 2>&1 || status=$?
test "$status" = 1
grep -q 'short incremental edit: no-op, published poses did not change' "$out/no-op.log"
timeout 180s bash -ec '
    for round in {1..5}; do
        for case in short-full short-edited-full short-incremental long-full long-edited-full long-incremental long-direct; do
            NODE_ENV=production taskset -c 2 bun "$1" "$case"
        done
    done
' _ "$out/reference.js" > "$out/samples.jsonl"
```

The positive check compares published headers and the bytes of ticks, boundary states and poses to a fresh execution of the same edited inputs, then also checks restoration. It requires changes in the published poses themselves, not just an edited input or a bumped generation. The negative control writes the original suffix and calls `pass`; even though publication advances, the no-op gate must fail.

## Check the Rust release workloads

From the repository root, with Bun dependencies installed and Rust's
`wasm32-unknown-unknown` target available:

```bash
bash benchmarks/rust-core/check-release.sh
```

Local and hosted checks run this as `bash checks.sh run release-benchmark`,
without a sample. The separate `benchmark` check exercises the TypeScript
driver in the current tree; it does not reproduce the pinned baseline.

The release check builds the native and import-free standalone WASM drivers with
`motion`, not `policy-test`. Both receive the documents and binary64 direct
inputs generated from the same workload definitions as `reference.ts`. The
check first submits the original suffix in place of the short edit on both
targets. The pass must still restart and publish, but unchanged poses must
fail the check. The positive run checks completion of all four fresh solves,
then verifies the three execution edits, restoration, and the row-2047 control
against fresh same-target headers, packed ticks, checkpoints and poses.

To inspect one sample per target without running the baseline measurement loop:

```bash
taskset -c 2 bash benchmarks/rust-core/check-release.sh sample short-incremental
```

Choose an available CPU if CPU 2 is not usable. For `*-full`, the timed call
opens the in-memory text, solves, and retains the published result. For edits,
setup resolves the accepted suffixes and creates the base execution before the
clock starts; the timed call only replaces inputs and runs `pass`. Native times
that call inside the release process. WASM times a single call with a scalar
argument, without copying or serializing the results across the host boundary.
Both check the retained result after the clock stops. These single samples do
not qualify a budget.

## Measurements and budgets

2026-12-17, Ryzen 9 5900X (x86-64, 12 cores / 24 threads), ~64 GiB RAM, Linux `7.3.6-17-omarchy`, `amd-pstate` powersave governor, Bun 1.4.5, one logical CPU pinned (2, sibling 14; affinity is not exclusive reservation). Scene-free, minified production bundle; checked-in SIMD128/shared-memory kernel from Cargo release (`rustc 1.100.0-nightly a36d05efa`). No frontend, GPU, native Rust port, or worker threads for the march. Positive check took 0.792 s, negative control failed as intended, and the sequential isolated run took 83.077 s. See [raw per-process summaries](baseline.jsonl).

Five processes per case, run sequentially in five rounds. Each process warms up 60 operations and measures 240. Latencies are nearest-rank percentiles of individual timed calls; throughput is operations divided by measured batch wall time. Peak RSS is Linux process high-water RSS (including runtime, setup, warmup and WASM resident pages), not live heap, linear-memory capacity, or incremental allocations in isolation.

Cells are median [min–max] across process summaries. Budgets are maximum p50/p95 latency, minimum throughput, maximum RSS, in the same units.

| Case | p50 ms | p95 ms | ops/s | Peak RSS MiB | Budget (p50 / p95 / ops/s / MiB) |
|---|---:|---:|---:|---:|---:|
| Short full | 4.226 [4.013–4.852] | 6.428 [5.550–8.672] | 234.7 [191.7–249.0] | 127.7 [127.3–128.8] | 5.4 / 9.6 / 172 / 136 |
| Short edit, fresh | 4.652 [4.241–5.549] | 8.335 [5.571–9.251] | 210.8 [174.8–236.8] | 127.3 [126.6–129.0] | 6.2 / 10.2 / 157 / 136 |
| Short edit, incremental | 0.113 [0.111–0.113] | 0.127 [0.126–0.129] | 7859.6 [5672.4–7993.7] | 128.1 [128.1–129.4] | 0.125 / 0.143 / 5100 / 136 |
| Long full | 12.912 [11.954–16.000] | 17.008 [13.574–23.030] | 71.8 [59.5–78.7] | 137.9 [137.1–138.5] | 17.6 / 25.4 / 53 / 146 |
| Long edit, fresh | 14.284 [12.670–15.851] | 18.310 [14.906–22.613] | 62.2 [59.9–75.2] | 137.7 [136.8–140.1] | 17.5 / 24.9 / 53 / 148 |
| Long edit, incremental | 0.456 [0.451–0.463] | 0.464 [0.460–0.510] | 2109.3 [2043.9–2136.1] | 136.5 [135.5–138.7] | 0.510 / 0.562 / 1839 / 146 |
| Long direct control | 0.481 [0.479–0.482] | 0.499 [0.490–0.513] | 2012.8 [1996.7–2028.1] | 127.3 [124.7–129.9] | 0.531 / 0.565 / 1797 / 137 |

Apply the budgets to the worst of five equivalent process summaries. Set them from the worst observed value in each metric, with ~10% extra room for latency and ~10% below the lowest observed throughput, rounded out; this retains the observed variability, including the short incremental throughput tail not reflected in its p95. RSS varied by at most 5.3 MiB across runs; allow 5% beyond each observed maximum, rounded up to MiB. These are same-host migration guardrails, not cross-machine targets. Investigate a miss against a rerun of the pinned reference on the same host before widening a budget. Compare like boundaries, not fresh document solves against pre-resolved edits.
