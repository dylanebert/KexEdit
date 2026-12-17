# V5 shaped region qualification

`shaped-region-reference.txt` was captured before the Rust port from inventory pin `bcadf86277e53c6a4e93072bcd96c33810129f5c`:

```sh
bun oracle/rust-core/capture-shaped-regions.ts /absolute/pin/src/authoring/document.ts
```

The fixture's first-drop file is byte-identical to the pin's `src/authoring/first-drop.kex`. The native driver takes decoded seeds, spans, built-in parameters and ride-wide energy, not region samples. The decoder contract supplies finite values, valid bounds and matching transition quantities; the stage checks overlap precedence and the v5 joint lane restriction, not JSON or other decoder errors.

## Comparison rules

Region edges, quantity names, scalar/transition tags, intent dispatch and diagnostics are exact. Holds and driven fields are copied, including negative zero. The seam fixture's centers, easing and mixes use small dyadic operands and are exact. The first-drop comparison is also exact for **parity**: both implementations use the same rounded f64 inputs, center division and ordered de Casteljau multiply/add sequence, with no fused multiply-add or transcendental operations. This does not claim exact arithmetic relative to the real cubic. The shape endpoint tolerance is not used for either comparison.

## Checks

- Before porting, remove `+ 0.5` from the tick-center expression in a temporary copy of the pin. Under `timeout 5s`, diffing `one-tick-center` failed in 0.128 s: pitch tick 0 was `2` instead of `3` in both the region and the intent. Independently, the intended sample is `2 + (6 − 2)(1/2)^2 = 3`.
- Replacing only the final Rust hold with the preceding transition's last sampled value failed `unsorted-seams` in 0.295 s: pitch `[7,8)` held `1` instead of `-2`. Restored before the final runs.
- `timeout 5s bun test ./oracle/rust-core/shaped-regions-native.check.ts -t 'one-tick-center|unsorted-seams'` passed in 0.293 s.
- Under `timeout 20s`, the native shape tests (`cargo test --locked --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib --test shapes`) and both native region files (`bun test ./oracle/rust-core/shaped-regions-native.check.ts ./oracle/rust-core/regions-native.check.ts`) passed in 0.370 s combined (3 Rust and 17 Bun tests; warm debug build cache).

The shaped check compares every region and intent, including all 650 first-drop ticks and both sides of the tick-325 seam. The shorter fixture covers source order, adjacent transitions, leading/interior/trailing holds, equal-valued boundaries, signed zero and driven dispatch. Diagnostics cover overlap tie order, overlap before joint lane checks, missing seeds without transitions, and unsupported v5 quantities. These stage 2 checks did not run the physical march.

## Stage 3: release native and WASM

Bun loads the release native cdylib via FFI and instantiates the release `wasm32-unknown-unknown` oracle module. The host supplies decoded v5 seeds, transitions (not samples), energy, and initial motion fields. Each target builds the regions, resolves the full set of intents, then marches that same set with the Rust policy. There is no TypeScript sampler or motion fallback on this path.

`shaped-motion-reference.json` records the same pin's unpacked policy verdict, accepted tick count and structured refusal or resolution diagnostic. Capture with `bun oracle/rust-core/capture-shaped-motion.ts /absolute/pin/src`. The additional region rows come from the original region capture command. The two sine samples and the corresponding pitch intents use the stage 1 `2^-44` bound: they have the same endpoints and quarter-tick fractions as the [shape fixtures](shapes.md). All other region and intent fields remain exact.

The composed checks compare pin outcomes on all cases, not all state rows. Two analytic controls check composition independently: a one-tick force sample gives pitch rate `2g/6.7` (a `2^-44` allowance covers the small number of rounded operations), and a straight braked tick travels `(5 + 4.75)/200` m (`2^-53` covers the rounded timestep and arithmetic). In the latter case the march refuses at tick 1; the shaped pitch sample at tick 3 and the hold at ticks 4–7 must still resolve. Changing that transition from quad-in to linear changes the suffix sample and intent from `2` to `3`, without changing the motion trace.

```sh
timeout 10s bun test ./oracle/rust-core/shaped-targets.check.ts -t 'interior perturbation'
timeout 60s bun test ./oracle/rust-core/shaped-targets.check.ts \
  ./oracle/rust-core/shaped-regions-native.check.ts ./oracle/rust-core/regions-targets.check.ts \
  ./oracle/rust-core/policy-targets.check.ts
```

A temporary Rust sampler mutation added `1` only to the quad-in sample at tick 3. The narrow command failed on both targets in 3.135 s, naming `pitch tick 3 sample` and `2` vs `3`. Restoring the sampler and rebuilding both release targets passed the wide command (160 tests in 3.541 s); the final corpus with nonzero yaw sampling passed the narrow and wide runs in 0.105 s and 0.215 s with cached artifacts. Host: Linux x86-64, Bun 1.4.5 and standalone WASM in Bun.

This is qualification of the oracle-only feature, not the shipped browser module. It does not change production consumers or qualify document parsing, legacy sampling, packed publication, CLI behavior, or browser execution.
