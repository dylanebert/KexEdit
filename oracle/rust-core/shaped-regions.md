# Stage 2: v5 shaped regions (native)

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

The shaped check compares every region and intent, including all 650 first-drop ticks and both sides of the tick-325 seam. The shorter fixture covers source order, adjacent transitions, leading/interior/trailing holds, equal-valued boundaries, signed zero and driven dispatch. Diagnostics cover overlap tie order, overlap before joint lane checks, missing seeds without transitions, and unsupported v5 quantities. This stage does not run the physical march, qualify release/WASM, change production callers, or exercise the CLI.
