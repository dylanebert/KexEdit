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

### Release core results

Run manually on the baseline Linux host, from the candidate root:

```bash
timeout 360s taskset -c 2 bash benchmarks/rust-core/check-release.sh measure > release.jsonl
python3 benchmarks/rust-core/budgets.py release.jsonl
```

This builds both release artifacts, then runs five rounds in case order, native
then WASM in separate sequential processes per case. Each process warms up 60
operations and measures 240. Per-call latency preserves the sample boundary
above; throughput includes the measured loop's checks and result disposal.
Native reports Linux `VmHWM`; WASM reports Bun process peak RSS and, separately,
the module's linear-memory size after the batch. Neither is live heap size.
The offline evaluator reports every miss and exits 1 on budget misses or 2 on
invalid data. Its negative control changed one baseline `long-direct` throughput
to 1796 ops/s: exit 1, with only `MISS reference long-direct opsPerSec: 1796 < 1797`.
Routine checks do not measure or apply budgets.

On 2026-12-17, the Ryzen 9 5900X baseline host used Linux `7.3.6-17-omarchy`,
Bun 1.4.5, Rust 1.99.1 for the candidate, and CPU 2 with the `powersave`
governor. Affinity was not exclusive; CPU 14 was non-idle for about 16% of the
final candidate run. The initial candidate run took 44.8 s, the fresh pinned
reference rerun 108.3 s, and the candidate repeat 46.6 s. The pinned reference
was rebuilt from the archive and frozen lockfile as above, not from the candidate.
Raw summaries: [initial candidate](release-initial.jsonl),
[candidate repeat](release-pinned.jsonl), [reference rerun](reference-rerun.jsonl).

Each tuple is worst p50 ms / p95 ms / ops/s / peak RSS MiB across five processes
from the candidate repeat or the reference rerun. Bold metrics missed the
unchanged budgets; verdicts use unrounded values.

| Case | Native | Standalone WASM | Reference rerun |
|---|---:|---:|---:|
| Short full | 0.243 / 0.310 / 3735 / 3.04 | 0.480 / 1.641 / 1627 / 74.54 | **6.419** / **13.151** / **139** / 130.19 |
| Short edit, fresh | 0.266 / 0.327 / 3478 / 3.04 | 0.469 / 1.568 / 1639 / 74.33 | **6.580** / **15.150** / **135** / 131.13 |
| Short edit, incremental | 0.062 / 0.077 / 15482 / 3.13 | **0.145** / **0.185** / 6119 / 70.78 | 0.125 / **0.164** / **5008** / 131.12 |
| Long full | 4.713 / 6.519 / 206 / 5.28 | 6.884 / 7.849 / 145 / 75.28 | **21.452** / **26.166** / **47** / **149.46** |
| Long edit, fresh | 4.651 / 6.059 / 206 / 5.12 | 7.052 / 8.183 / 141 / 75.27 | **21.154** / **27.065** / **46** / 138.49 |
| Long edit, incremental | 0.266 / 0.320 / 3586 / 6.75 | **0.576** / **0.709** / **1646** / 76.10 | 0.467 / **0.575** / 1945 / 139.49 |
| Long direct control | 0.307 / 0.364 / 3118 / 3.38 | **0.616** / **0.749** / **1582** / 71.70 | 0.502 / **0.679** / **1782** / 128.78 |

Native met every budget. Both candidate runs missed the same eight WASM
metrics. The reference rerun also missed several budgets, but its worst p50 and
p95 were lower than the candidate's on all three execution-only cases. Its
long incremental and direct throughput were also higher. The rerun does not
clear the WASM misses or isolate their cause.

Standalone WASM linear-memory capacity reached 2.50 MiB for either short full
case, 2.69 MiB for short incremental, 4.75 MiB for either long full case,
6.44 MiB for long incremental, and 3.69 MiB for long direct. WASM memory does not
shrink, so the end-of-batch size is the high-water capacity, not live or resident
bytes. The shipped reference kernel's 256 MiB shared-memory layout ceiling is an
upper bound, not memory committed by these workloads; reference linear-memory
usage was not measured.

### Square root in the release march and resample

On the same host and CPU, three alternating `long-direct` process pairs at
`a183339` gave WASM p50 ranges of 0.568–0.611 ms with the default build and
0.578–0.606 ms with `RUSTFLAGS='-C target-feature=+simd128'`. SIMD alone did
not recover the budget. On stable WASM, libm 0.2.16 selects generic software
`sqrt` without `intrinsics_enabled`. The march takes square roots for angular
magnitude and quaternion normalization; resampling also normalizes each pose.
In three more alternating pairs, changing only those roots to `f64::sqrt` in
`motion` reduced p50 from 0.571–0.578 to 0.345–0.350 ms. Allocation, restart
and publication were unchanged.

The [five-round run](release-sqrt.jsonl) on 2026-12-17 took 41.7 s. Both
targets met every budget. Worst WASM p50 / p95 ms and minimum ops/s were
0.076 / 0.113 / 10599 for short incremental, 0.331 / 0.431 / 2883 for long
incremental and 0.358 / 0.492 / 2560 for long direct.

## Independent ride jobs

This opt-in probe compares one thread with four persistent workers. Each
batch solves 16 independent saved rides (four copies each of the short, long
and edited variants). Each job runs a full solve and path publication; ticks
within a ride keep their normal sequential dependency. All routes encode the
same headers, packed ticks, checkpoints and poses and deliver 3,492,288 ordered
bytes per batch. The job requests carry IDs, not copies of the embedded fixtures.
The caller compares every result in order against that target's single-thread
bytes outside the timer. Chromium also compares the ordered SHA-256 across its
isolated and fallback pages. This is a concurrency check, not a physics oracle.

Shallot `d5e951f8`, `src/standard/physics/kernel/kernel.ts` (`host`, `resolve`,
`boot`), checks for shared-memory support on standalone hosts, checks COOP/COEP
isolation in a browser, and uses the single kernel when the host cannot start a
pool. This probe follows the browser gate and start-or-fallback behavior, not
Shallot's shared-memory implementation or thread count. Here native workers move
owned buffers over channels, and Chromium dedicated workers instantiate the same
import-free WASM module as the page and return transferable buffers. The caller
only dispatches and collects while the pool runs. An unisolated page and an
isolated page with `worker-src 'none'` exercise real browser fallback; a
one-CPU affinity exercises native insufficient-capacity fallback.

```bash
out=$(mktemp -d)
bash benchmarks/rust-core/check-workers.sh build "$out"
timeout 15s taskset -c 4-7 bash benchmarks/rust-core/check-workers.sh corrupt "$out"
timeout 180s taskset -c 4-7 bash benchmarks/rust-core/check-workers.sh measure "$out"
```

Use four available physical cores and Playwright's installed Chromium. On the
Ryzen 9 5900X / Linux `7.3.6-17-omarchy`, Rust 1.99.1, Bun 1.4.5 and headless
Chromium 156.0.8078.4, the corruption check took 0.54 s and rejected both worker
replies with `job 1: tick speed differs at byte 44`. The full check took 2.21 s.
Both browser fallbacks produced the isolated route's ordered digest
`18c9c34f9d39801dca7c00f1cbe6b04a668309afe11ef8002dd7a718f8eae5df`;
native fallback used zero workers and passed the ordered byte check.

| Target | Pool startup (ms) | First single / pool batch (ms) | Steady single median [min, max] (ms) | Steady pool median [min, max] (ms) |
| --- | ---: | ---: | ---: | ---: |
| Native | 0.41 | 33.68 / 10.06 | 31.71 [30.46, 34.14] | 11.85 [9.23, 15.43] |
| Chromium WASM | 14.97 | 57.26 / 23.67 | 39.40 [38.26, 45.39] | 23.36 [21.31, 32.71] |

Nine alternating steady pairs include encode, dispatch, delivery and ordering,
not verification. Pool startup runs after the first single batch; browser
startup includes module handoff and worker instantiation, not the common
14.26 ms fetch/compile or 0.99 ms page instantiation. The first pool batch is not
an independent cold-process comparison. Native wall time minus the slowest
worker's local time was 0.022 ms median (up to 0.868 ms), a dispatch/handoff
residual, not buffer copy time. In Chromium, the sum of WASM-to-buffer copies
was 1.61 ms median across workers (page: 1.37 ms). The slowest reply's
transfer-list post-to-handler interval was 0.30 ms median (up to 5.54 ms),
including event-loop scheduling. These costs overlap and should not be added.

On this host, reusable workers reduced the measured steady batch median by
2.68× native and 1.69× in Chromium. Keep the pool in the benchmark only. These
results don't justify a shipped pool, an edit or single-ride speedup, a cold
one-shot win, or the same scaling on other hosts. No timing assertion runs in CI.
